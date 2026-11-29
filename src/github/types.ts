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
  headSha?: string | null;
  url: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  mergedAt: string | null;
  closedAt: string | null;
  reviewDecision: string | null;
  failedChecks: number;
  pendingChecks: number;
  lastSyncAt?: string | null;
}

export interface Review {
  id: string;
  pullRequestId: string;
  author: string | null;
  state: string; // APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED, PENDING
  submittedAt: string | null;
  commitSha?: string | null;
  body?: string | null;
  url?: string | null;
}

export interface CheckRun {
  id: string;
  pullRequestId: string;
  name: string | null;
  status: string | null; // queued, in_progress, completed
  conclusion: string | null; // success, failure, cancelled, timed_out, neutral, skipped, action_required
  startedAt: string | null;
  completedAt: string | null;
  url?: string | null;
  commitSha?: string | null;
}

export interface ListPRsOptions {
  repositoryFullName?: string;
  state?: 'open' | 'closed' | 'merged' | 'all';
  author?: string;
  limit?: number;
}

export interface GitHubClient {
  listPRs(options: ListPRsOptions): Promise<PullRequest[]>;
  listPRsAcrossRepositories(state?: 'open' | 'closed' | 'merged' | 'all', limit?: number): Promise<PullRequest[]>;
  getPR(number: number, repositoryFullName: string): Promise<PullRequest>;
  getReviews(number: number, repositoryFullName: string): Promise<Review[]>;
  getCheckRuns(number: number, repositoryFullName: string, headSha?: string | null): Promise<CheckRun[]>;
}
