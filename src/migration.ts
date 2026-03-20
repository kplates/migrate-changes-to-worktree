import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { gitExec } from './git.js';
import type { MigrationResult } from './types.js';

const STASH_MESSAGE_PREFIX = 'migrate-changes-to-worktree:';

export function makeStashMessage(): string {
  return `${STASH_MESSAGE_PREFIX} ${new Date().toISOString()}`;
}

/**
 * Stash only tracked changes (staged + unstaged modifications to tracked files).
 * Does NOT use --include-untracked — untracked files are handled separately
 * to avoid "already exists, no checkout" errors in the target worktree.
 */
export async function stashSourceChanges(
  sourcePath: string,
  message: string
): Promise<void> {
  await gitExec(['stash', 'push', '-m', message], sourcePath);
}

export async function findStashByMessage(
  cwd: string,
  message: string
): Promise<string | undefined> {
  const { stdout } = await gitExec(['stash', 'list', '--format=%gd: %s'], cwd);
  const lines = stdout.trim().split('\n');

  for (const line of lines) {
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

/**
 * Copy untracked files from source worktree to target worktree.
 * Creates parent directories as needed. Overwrites existing files in target.
 *
 * @returns List of files that already existed in target and were overwritten.
 */
export async function copyUntrackedFiles(
  sourcePath: string,
  targetPath: string,
  untrackedFiles: string[]
): Promise<{ copied: string[]; overwritten: string[] }> {
  const copied: string[] = [];
  const overwritten: string[] = [];

  for (const relPath of untrackedFiles) {
    const src = path.join(sourcePath, relPath);
    const dest = path.join(targetPath, relPath);

    // Create parent directory in target
    await fs.mkdir(path.dirname(dest), { recursive: true });

    // Check if file already exists in target
    let exists = false;
    try {
      await fs.access(dest);
      exists = true;
    } catch {
      // Does not exist — fine
    }

    await fs.copyFile(src, dest);
    copied.push(relPath);
    if (exists) {
      overwritten.push(relPath);
    }
  }

  return { copied, overwritten };
}

/**
 * Remove untracked files from the source worktree.
 * Cleans up empty parent directories afterwards.
 */
export async function removeUntrackedFromSource(
  sourcePath: string,
  untrackedFiles: string[]
): Promise<void> {
  for (const relPath of untrackedFiles) {
    const fullPath = path.join(sourcePath, relPath);
    try {
      await fs.unlink(fullPath);
    } catch {
      // File may already be gone — skip
    }

    // Try to remove empty parent directories (best-effort, stop on failure)
    let dir = path.dirname(fullPath);
    while (dir !== sourcePath && dir.startsWith(sourcePath)) {
      try {
        await fs.rmdir(dir);
        dir = path.dirname(dir);
      } catch {
        break; // Directory not empty or other error
      }
    }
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
