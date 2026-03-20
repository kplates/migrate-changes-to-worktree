import * as vscode from 'vscode';
import { hasLocalChanges, hasTrackedChanges, getUntrackedFiles } from './git.js';
import { listWorktrees, identifyCurrentWorktree } from './worktree.js';
import {
  makeStashMessage,
  stashSourceChanges,
  findStashByMessage,
  applyStashInTarget,
  copyUntrackedFiles,
  removeUntrackedFromSource,
  keepInSource,
  dropStash,
  rollback,
} from './migration.js';
import type {
  Worktree,
  PostMigrationAction,
  OpenTargetAction,
} from './types.js';

const log = vscode.window.createOutputChannel('Migrate Changes to Worktree');

export function activate(context: vscode.ExtensionContext): void {
  const disposable = vscode.commands.registerCommand(
    'migrate-changes-to-worktree.migrate',
    migrateCommand
  );
  context.subscriptions.push(disposable);
}

export function deactivate(): void {}

async function migrateCommand(): Promise<void> {
  // 1. Get workspace folder
  const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
  if (!workspaceFolder) {
    vscode.window.showErrorMessage(
      'Migrate Changes: No workspace folder open.'
    );
    return;
  }

  const sourcePath = workspaceFolder.uri.fsPath;
  log.appendLine(`[migrate] sourcePath = ${sourcePath}`);
  log.show(true);

  // 2. List worktrees
  let allWorktrees: Worktree[];
  try {
    allWorktrees = await listWorktrees(sourcePath);
  } catch (e) {
    log.appendLine(`[migrate] listWorktrees error: ${e}`);
    vscode.window.showErrorMessage(
      'Migrate Changes: This folder does not appear to be a git repository, or git is not available.'
    );
    return;
  }

  log.appendLine(`[migrate] worktrees: ${JSON.stringify(allWorktrees, null, 2)}`);
  const currentWorktree = identifyCurrentWorktree(sourcePath, allWorktrees);
  log.appendLine(`[migrate] currentWorktree: ${currentWorktree?.path ?? 'NOT FOUND'}`);
  const targetWorktrees = allWorktrees.filter(
    (wt) => !wt.isBare && wt.path !== currentWorktree?.path
  );
  log.appendLine(`[migrate] targetWorktrees: ${targetWorktrees.map(w => w.path).join(', ')}`);

  if (targetWorktrees.length === 0) {
    vscode.window.showInformationMessage(
      'Migrate Changes: No other worktrees found. Create a worktree first with "git worktree add".'
    );
    return;
  }

  // 3. Check for local changes
  const hasChanges = await hasLocalChanges(sourcePath);
  log.appendLine(`[migrate] hasLocalChanges = ${hasChanges}`);
  if (!hasChanges) {
    vscode.window.showInformationMessage(
      'Migrate Changes: No local changes to migrate.'
    );
    return;
  }

  // 4. Pick target worktree
  const items = targetWorktrees.map((wt) => ({
    label: wt.branchName || wt.head.slice(0, 8),
    description: wt.path,
    detail: wt.isDetached
      ? `Detached HEAD at ${wt.head.slice(0, 8)}`
      : undefined,
    worktree: wt,
  }));

  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: 'Select target worktree to migrate changes to',
  });
  if (!picked) {
    return;
  }

  const targetPath = picked.worktree.path;

  // 5. Collect untracked files BEFORE stashing (stash only covers tracked changes)
  const untrackedFiles = await getUntrackedFiles(sourcePath);

  // 6. Perform migration with progress
  const result = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'Migrating changes...',
      cancellable: false,
    },
    async (progress) => {
      // 6a. Stash tracked changes only (no --include-untracked)
      const hasTracked = await hasTrackedChanges(sourcePath);

      let stashRef: string | undefined;
      const stashMessage = makeStashMessage();

      if (hasTracked) {
        progress.report({ message: 'Stashing tracked changes...' });
        try {
          await stashSourceChanges(sourcePath, stashMessage);
        } catch (err) {
          const error = err as Error;
          return {
            success: false as const,
            error: `Failed to stash changes: ${error.message}`,
          };
        }

        // Verify stash by message (race condition guard)
        progress.report({ message: 'Verifying stash...' });
        stashRef = await findStashByMessage(sourcePath, stashMessage);
        if (!stashRef) {
          return {
            success: false as const,
            error:
              'Could not find the stash entry. Another process may have modified the stash. Check "git stash list".',
          };
        }

        // Apply tracked changes in target
        progress.report({
          message: `Applying tracked changes in ${picked.label}...`,
        });
        const migrationResult = await applyStashInTarget(targetPath, stashRef);

        if (!migrationResult.success) {
          progress.report({ message: 'Rolling back...' });
          const rollbackResult = await rollback(sourcePath, stashRef);
          if (!rollbackResult.success) {
            return {
              success: false as const,
              error: `${migrationResult.error}\n\n${rollbackResult.error}`,
            };
          }
          return { success: false as const, error: migrationResult.error! };
        }

        if (migrationResult.hasConflicts) {
          return {
            success: true as const,
            stashRef,
            untrackedFiles,
            hasConflicts: true,
            conflictMessage: migrationResult.error,
          };
        }
      }

      // 6b. Copy untracked files to target
      if (untrackedFiles.length > 0) {
        progress.report({
          message: `Copying ${untrackedFiles.length} untracked file(s)...`,
        });
        try {
          const copyResult = await copyUntrackedFiles(
            sourcePath,
            targetPath,
            untrackedFiles
          );
          if (copyResult.overwritten.length > 0) {
            vscode.window.showWarningMessage(
              `Migrate Changes: Overwrote ${copyResult.overwritten.length} existing file(s) in target: ${copyResult.overwritten.slice(0, 5).join(', ')}${copyResult.overwritten.length > 5 ? '...' : ''}`
            );
          }
        } catch (err) {
          const error = err as Error;
          // If stash was applied, we still partially succeeded — don't rollback tracked changes
          return {
            success: false as const,
            error: `Failed to copy untracked files: ${error.message}${stashRef ? '. Tracked changes were applied to target but untracked files were not.' : ''}`,
          };
        }
      }

      return {
        success: true as const,
        stashRef,
        untrackedFiles,
        hasConflicts: false,
        conflictMessage: undefined,
      };
    }
  );

  if (!result.success) {
    vscode.window.showErrorMessage(`Migrate Changes: ${result.error}`);
    return;
  }

  // 7. Warn about conflicts
  if (result.hasConflicts) {
    vscode.window.showWarningMessage(
      `Migrate Changes: ${result.conflictMessage}`
    );
  }

  // 8. Post-migration action — remove from source or keep
  const config = vscode.workspace.getConfiguration('migrateChangesToWorktree');
  const defaultPostAction =
    config.get<PostMigrationAction>('defaultPostAction') ?? 'ask';

  let postAction: 'remove' | 'keep' | undefined;

  if (defaultPostAction === 'ask') {
    const postPick = await vscode.window.showQuickPick(
      [
        {
          label: 'Remove from source',
          description: 'Source worktree stays clean',
          value: 'remove' as const,
        },
        {
          label: 'Keep in source',
          description: 'Restore changes in source worktree too',
          value: 'keep' as const,
        },
      ],
      {
        placeHolder: 'What should happen to changes in the source worktree?',
      }
    );
    postAction = postPick?.value;
  } else {
    postAction = defaultPostAction;
  }

  if (postAction === 'remove') {
    // Drop the stash (tracked changes already removed by stash push)
    if (result.stashRef) {
      try {
        await dropStash(sourcePath, result.stashRef);
      } catch (err) {
        const error = err as Error;
        vscode.window.showWarningMessage(
          `Migrate Changes: Could not drop stash: ${error.message}`
        );
      }
    }
    // Delete untracked files from source
    if (result.untrackedFiles.length > 0) {
      try {
        await removeUntrackedFromSource(sourcePath, result.untrackedFiles);
      } catch (err) {
        const error = err as Error;
        vscode.window.showWarningMessage(
          `Migrate Changes: Could not remove some untracked files from source: ${error.message}`
        );
      }
    }
  } else if (postAction === 'keep') {
    // Pop stash back to source (restores tracked changes)
    if (result.stashRef) {
      try {
        await keepInSource(sourcePath, result.stashRef);
      } catch (err) {
        const error = err as Error;
        vscode.window.showWarningMessage(
          `Migrate Changes: Could not restore tracked changes in source: ${error.message}`
        );
      }
    }
    // Untracked files are still in source — nothing to do
  }

  // 9. Open target worktree
  const defaultOpenAction =
    config.get<OpenTargetAction>('defaultOpenAction') ?? 'ask';

  let openAction: 'newWindow' | 'currentWindow' | 'none' | undefined;

  if (defaultOpenAction === 'ask') {
    const openPick = await vscode.window.showQuickPick(
      [
        {
          label: 'Open in New Window',
          value: 'newWindow' as const,
        },
        {
          label: 'Open in Current Window',
          value: 'currentWindow' as const,
        },
        {
          label: 'Do Nothing',
          value: 'none' as const,
        },
      ],
      {
        placeHolder: 'Open the target worktree?',
      }
    );
    openAction = openPick?.value;
  } else {
    openAction = defaultOpenAction;
  }

  if (openAction === 'newWindow') {
    await vscode.commands.executeCommand(
      'vscode.openFolder',
      vscode.Uri.file(targetPath),
      { forceNewWindow: true }
    );
  } else if (openAction === 'currentWindow') {
    await vscode.commands.executeCommand(
      'vscode.openFolder',
      vscode.Uri.file(targetPath),
      { forceNewWindow: false }
    );
  }

  // 10. Success message
  vscode.window.showInformationMessage(
    `Migrate Changes: Successfully migrated changes to ${picked.label}.`
  );
}

