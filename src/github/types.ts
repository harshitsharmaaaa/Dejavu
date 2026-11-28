export type PullRequestState = 'open' | 'closed' | 'merged';

export interface PullRequest {
  repositoryId: string;
  repositoryFullName: string;
  number: number;
  title: string;
  state: PullRequestState;
  author: string | null;
  sourceBranch: string | null;
  targetBranch: string | null;
  url: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  mergedAt: string | null;
  closedAt: string | null;
  reviewDecision: string | null;
  failedChecks: number;
  pendingChecks: number;
}

export interface Review {
  id: string;
  pullRequestId: string;
  author: string | null;
  state: string;
  submittedAt: string | null;
}

export interface CheckRun {
  id: string;
  pullRequestId: string;
  name: string | null;
  status: string | null;
  conclusion: string | null;
  startedAt: string | null;
  completedAt: string | null;
}

export interface ListPRsOptions {
  repositoryFullName?: string;
  state?: 'open' | 'closed' | 'merged' | 'all';
  author?: string;
  limit?: number;
}

export interface GitHubClient {
  listPRs(options: ListPRsOptions): Promise<PullRequest[]>;
  getPR(number: number, repositoryFullName: string): Promise<PullRequest>;
}