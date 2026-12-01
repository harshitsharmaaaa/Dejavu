import type { GitCliClient, GitBranchInfo, GitCommitInfo } from './client.js';

export interface GitHistoryFailure {
  operation: 'branches' | 'commits';
  message: string;
}

export interface GitHistoryReadResult {
  branches: GitBranchInfo[];
  commits: GitCommitInfo[];
  failures: GitHistoryFailure[];
}

export async function readGitRepositoryHistory(
  git: Pick<GitCliClient, 'getBranches' | 'getCommits'>,
  repoPath: string,
  commitLimit: number,
): Promise<GitHistoryReadResult> {
  const [branchesResult, commitsResult] = await Promise.allSettled([
    git.getBranches(repoPath),
    git.getCommits(repoPath, commitLimit),
  ]);
  const failures: GitHistoryFailure[] = [];

  if (branchesResult.status === 'rejected') {
    failures.push({ operation: 'branches', message: String(branchesResult.reason) });
  }
  if (commitsResult.status === 'rejected') {
    failures.push({ operation: 'commits', message: String(commitsResult.reason) });
  }

  return {
    branches: branchesResult.status === 'fulfilled' ? branchesResult.value : [],
    commits: commitsResult.status === 'fulfilled' ? commitsResult.value : [],
    failures,
  };
}
