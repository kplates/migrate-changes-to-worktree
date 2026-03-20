import { gitExec } from './git.js';
import type { MigrationResult } from './types.js';

const STASH_MESSAGE_PREFIX = 'migrate-changes-to-worktree:';

export function makeStashMessage(): string {
  return `${STASH_MESSAGE_PREFIX} ${new Date().toISOString()}`;
}

export async function stashSourceChanges(
  sourcePath: string,
  message: string
): Promise<void> {
  await gitExec(
    ['stash', 'push', '--include-untracked', '-m', message],
    sourcePath
  );
}

export async function findStashByMessage(
  cwd: string,
  message: string
): Promise<string | undefined> {
  const { stdout } = await gitExec(['stash', 'list', '--format=%gd: %s'], cwd);
  const lines = stdout.trim().split('\n');

  for (const line of lines) {
    // Format: "stash@{N}: On <branch>: <message>" or "stash@{N}: <message>"
    const match = line.match(/^(stash@\{\d+\}):/);
    if (match && line.includes(message)) {
      return match[1];
    }
  }

  return undefined;
}

export async function applyStashInTarget(
  targetPath: string,
  stashRef: string
): Promise<MigrationResult> {
  try {
    await gitExec(['-C', targetPath, 'stash', 'apply', stashRef], targetPath);
    return { success: true, stashRef, hasConflicts: false };
  } catch (err) {
    const error = err as Error & { stderr?: string; exitCode?: number | null };
    const stderr = error.stderr ?? error.message;

    // Exit code 1 with conflict markers means partial apply with conflicts
    if (stderr.includes('CONFLICT') || stderr.includes('conflict')) {
      return {
        success: true,
        stashRef,
        hasConflicts: true,
        error: 'Changes applied with merge conflicts. Please resolve them manually.',
      };
    }

    return {
      success: false,
      stashRef,
      hasConflicts: false,
      error: `Failed to apply stash in target: ${stderr}`,
    };
  }
}

export async function keepInSource(
  sourcePath: string,
  stashRef: string
): Promise<void> {
  await gitExec(['stash', 'pop', stashRef], sourcePath);
}

export async function dropStash(
  cwd: string,
  stashRef: string
): Promise<void> {
  await gitExec(['stash', 'drop', stashRef], cwd);
}

export async function rollback(
  sourcePath: string,
  stashRef: string
): Promise<{ success: boolean; error?: string }> {
  try {
    await gitExec(['stash', 'pop', stashRef], sourcePath);
    return { success: true };
  } catch (err) {
    const error = err as Error;
    return {
      success: false,
      error: `Rollback failed: ${error.message}. Your changes are still saved in the stash — run "git stash list" to find them.`,
    };
  }
}
