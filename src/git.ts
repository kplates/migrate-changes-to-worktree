import { execFile } from 'node:child_process';

export interface GitExecResult {
  stdout: string;
  stderr: string;
}

export function gitExec(args: string[], cwd: string): Promise<GitExecResult> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      {
        cwd,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        maxBuffer: 10 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) {
          const err = new Error(
            `git ${args.join(' ')} failed: ${stderr || error.message}`
          ) as Error & { stderr: string; exitCode: number | null };
          err.stderr = stderr;
          err.exitCode = typeof error.code === 'number' ? error.code : null;
          reject(err);
        } else {
          resolve({ stdout, stderr });
        }
      }
    );
  });
}

export async function hasLocalChanges(cwd: string): Promise<boolean> {
  const { stdout } = await gitExec(['status', '--porcelain'], cwd);
  return stdout.trim().length > 0;
}

/**
 * Check if there are tracked modifications (staged or unstaged on tracked files).
 * Returns false if only untracked files exist — git stash push (without
 * --include-untracked) would error with "No local changes to save" in that case.
 */
export async function hasTrackedChanges(cwd: string): Promise<boolean> {
  const { stdout } = await gitExec(['status', '--porcelain'], cwd);
  const lines = stdout.trim().split('\n').filter(Boolean);
  // Porcelain: first two columns are XY status. '??' = untracked.
  return lines.some((line) => !line.startsWith('??'));
}

/**
 * Get list of untracked files (relative paths), respecting .gitignore.
 */
export async function getUntrackedFiles(cwd: string): Promise<string[]> {
  const { stdout } = await gitExec(
    ['ls-files', '--others', '--exclude-standard'],
    cwd
  );
  const trimmed = stdout.trim();
  if (trimmed.length === 0) {
    return [];
  }
  return trimmed.split('\n');
}
