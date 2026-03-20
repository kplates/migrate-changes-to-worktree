export interface Worktree {
  path: string;
  head: string;
  branch: string;
  branchName: string;
  isBare: boolean;
  isDetached: boolean;
  isLocked: boolean;
}

export interface MigrationResult {
  success: boolean;
  stashRef: string;
  error?: string;
  hasConflicts: boolean;
}

export type PostMigrationAction = 'ask' | 'remove' | 'keep';
export type OpenTargetAction = 'ask' | 'newWindow' | 'currentWindow' | 'none';
