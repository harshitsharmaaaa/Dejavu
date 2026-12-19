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

/** Conversation comment kinds distinguished by GitHub's API surface. */
export type PrCommentKind = 'issue_comment' | 'review_comment' | 'review_body';

export interface PrComment {
  /** Local persistence id, e.g. `ghc:owner/repo:12345`. */
  id: string;
  /** GitHub's numeric object id as a string. */
  githubId: string;
  pullRequestId: string;
  kind: PrCommentKind;
  author: string | null;
  body: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  url: string | null;
  /** GitHub id of the comment this one replies to, when GitHub records one. */
  inReplyToId: string | null;
  reviewId: string | null;
  threadId: string | null;
  path: string | null;
  line: number | null;
  commitId: string | null;
  /** True when a full-fetch reconciliation found the comment gone on GitHub. */
  deleted?: boolean;
}

export interface ReviewThread {
  /** Local persistence id, e.g. `prt:owner/repo:42:<nodeId>`. */
  id: string;
  pullRequestId: string;
  /** GraphQL node id; null when derived from REST comments without GraphQL. */
  githubId: string | null;
  isResolved: boolean | null;
  isOutdated: boolean | null;
  path: string | null;
  line: number | null;
  commentGithubIds: string[];
}

export type ReviewEvent = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';

export interface GitHubClient {
  listPRs(options: ListPRsOptions): Promise<PullRequest[]>;
  listPRsAcrossRepositories(state?: 'open' | 'closed' | 'merged' | 'all', limit?: number): Promise<PullRequest[]>;
  getPR(number: number, repositoryFullName: string): Promise<PullRequest>;
  getReviews(number: number, repositoryFullName: string): Promise<Review[]>;
  getCheckRuns(number: number, repositoryFullName: string, headSha?: string | null): Promise<CheckRun[]>;
  // ---- PR conversation tracking (optional so existing adapters stay valid) ----
  getAuthenticatedUser?(): Promise<string | null>;
  /** PRs where the user authored, commented, reviewed, or was mentioned. */
  discoverConversationPRs?(login: string, limit?: number): Promise<PullRequest[]>;
  getIssueComments?(number: number, repositoryFullName: string, since?: string | null): Promise<PrComment[]>;
  getReviewComments?(number: number, repositoryFullName: string, since?: string | null): Promise<PrComment[]>;
  getReviewThreads?(number: number, repositoryFullName: string): Promise<ReviewThread[]>;
  postIssueComment?(repositoryFullName: string, number: number, body: string): Promise<PrComment>;
  postReviewCommentReply?(repositoryFullName: string, number: number, inReplyToGithubId: string, body: string): Promise<PrComment>;
  submitReview?(repositoryFullName: string, number: number, event: ReviewEvent, body: string): Promise<Review>;
}
