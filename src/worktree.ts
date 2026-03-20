import * as path from 'node:path';
import { gitExec } from './git.js';
import type { Worktree } from './types.js';

export async function listWorktrees(cwd: string): Promise<Worktree[]> {
  const { stdout } = await gitExec(['worktree', 'list', '--porcelain'], cwd);
  return parseWorktreeListOutput(stdout);
}

export function parseWorktreeListOutput(output: string): Worktree[] {
  const worktrees: Worktree[] = [];
  const blocks = output.trim().split('\n\n');

  for (const block of blocks) {
    if (!block.trim()) {
      continue;
    }

    const lines = block.trim().split('\n');
    let wtPath = '';
    let head = '';
    let branch = '';
    let isBare = false;
    let isDetached = false;
    let isLocked = false;

    for (const line of lines) {
      if (line.startsWith('worktree ')) {
        wtPath = line.slice('worktree '.length);
      } else if (line.startsWith('HEAD ')) {
        head = line.slice('HEAD '.length);
      } else if (line.startsWith('branch ')) {
        branch = line.slice('branch '.length);
      } else if (line === 'bare') {
        isBare = true;
      } else if (line === 'detached') {
        isDetached = true;
      } else if (line.startsWith('locked')) {
        isLocked = true;
      }
    }

    if (wtPath) {
      const branchName = branch.startsWith('refs/heads/')
        ? branch.slice('refs/heads/'.length)
        : branch;

      worktrees.push({
        path: wtPath,
        head,
        branch,
        branchName,
        isBare,
        isDetached,
        isLocked,
      });
    }
  }

  return worktrees;
}

export function identifyCurrentWorktree(
  workspacePath: string,
  worktrees: Worktree[]
): Worktree | undefined {
  const normalized = path.resolve(workspacePath);
  return worktrees.find((wt) => path.resolve(wt.path) === normalized);
}
