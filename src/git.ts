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
