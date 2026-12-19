import { CheckRun, GitHubClient, ListPRsOptions, PrComment, PullRequest, Review, ReviewEvent, ReviewThread } from './types.js';

export class MockGitHubClient implements GitHubClient {
  public prs: PullRequest[] = [
    {
      repositoryId: 'acme/backstage',
      repositoryFullName: 'acme/backstage',
      number: 36966,
      title: 'Fix drawer state regression',
      state: 'open',
      author: 'dev@example.com',
      sourceBranch: 'fix/36966-drawer',
      targetBranch: 'main',
      headSha: 'abc1234',
      url: 'https://github.com/acme/backstage/pull/36966',
      createdAt: '2026-11-28T09:00:00.000Z',
      updatedAt: '2026-11-28T09:30:00.000Z',
      mergedAt: null,
      closedAt: null,
      reviewDecision: 'CHANGES_REQUESTED',
      failedChecks: 1,
      pendingChecks: 1,
    },
  ];

  public reviews: Review[] = [
    {
      id: 'rev_1',
      pullRequestId: 'acme/backstage:36966',
      author: 'lead-reviewer',
      state: 'CHANGES_REQUESTED',
      submittedAt: '2026-11-28T09:20:00.000Z',
      commitSha: 'abc1234',
    },
  ];

  public checkRuns: CheckRun[] = [
    {
      id: 'check_1',
      pullRequestId: 'acme/backstage:36966',
      name: 'unit-tests',
      status: 'completed',
      conclusion: 'success',
      startedAt: '2026-11-28T09:10:00.000Z',
      completedAt: '2026-11-28T09:15:00.000Z',
    },
    {
      id: 'check_2',
      pullRequestId: 'acme/backstage:36966',
      name: 'integration-tests',
      status: 'completed',
      conclusion: 'failure',
      startedAt: '2026-11-28T09:10:00.000Z',
      completedAt: '2026-11-28T09:18:00.000Z',
    },
    {
      id: 'check_3',
      pullRequestId: 'acme/backstage:36966',
      name: 'e2e-tests',
      status: 'in_progress',
      conclusion: null,
      startedAt: '2026-11-28T09:20:00.000Z',
      completedAt: null,
    },
  ];

  async listPRs(options: ListPRsOptions): Promise<PullRequest[]> {
    let result = [...this.prs];
    if (options.state && options.state !== 'all') {
      result = result.filter((p) => p.state === options.state);
    }
    if (options.repositoryFullName) {
      result = result.filter((p) => p.repositoryFullName === options.repositoryFullName);
    }
    return result;
  }

  async listPRsAcrossRepositories(state?: 'open' | 'closed' | 'merged' | 'all', limit?: number): Promise<PullRequest[]> {
    let result = [...this.prs];
    if (state && state !== 'all') {
      result = result.filter((p) => p.state === state);
    }
    if (limit) {
      result = result.slice(0, limit);
    }
    return result;
  }

  async getPR(number: number, repositoryFullName: string): Promise<PullRequest> {
    const pr = this.prs.find((p) => p.number === number && p.repositoryFullName === repositoryFullName);
    if (!pr) throw new Error('PR not found');
    return pr;
  }

  async getReviews(number: number, repositoryFullName: string): Promise<Review[]> {
    this.reviewRequests.push({ number, repositoryFullName });
    const prId = repositoryFullName + ':' + number;
    return this.reviews.filter((r) => r.pullRequestId === prId);
  }

  async getCheckRuns(number: number, repositoryFullName: string, _headSha?: string | null): Promise<CheckRun[]> {
    const prId = repositoryFullName + ':' + number;
    return this.checkRuns.filter((c) => c.pullRequestId === prId);
  }

  // ---- PR conversation fixtures (mocked; tests never touch the network) ----
  public login: string | null = 'me';
  public discoverablePrs: PullRequest[] = [];
  public issueComments: PrComment[] = [];
  public reviewComments: PrComment[] = [];
  public threads: ReviewThread[] = [];
  public postedIssueComments: Array<{ repositoryFullName: string; number: number; body: string }> = [];
  public postedReviewReplies: Array<{ repositoryFullName: string; number: number; inReplyToGithubId: string; body: string }> = [];
  public submittedReviews: Array<{ repositoryFullName: string; number: number; event: ReviewEvent; body: string }> = [];
  public reviewRequests: Array<{ number: number; repositoryFullName: string }> = [];
  public issueCommentRequests: Array<{ number: number; repositoryFullName: string; since: string | null }> = [];
  public reviewCommentRequests: Array<{ number: number; repositoryFullName: string; since: string | null }> = [];
  private nextGithubId = 9000;

  async getAuthenticatedUser(): Promise<string | null> {
    return this.login;
  }

  async discoverConversationPRs(_login: string, limit?: number): Promise<PullRequest[]> {
    const all = [...this.prs, ...this.discoverablePrs];
    return limit ? all.slice(0, limit) : all;
  }

  async getIssueComments(number: number, repositoryFullName: string, since?: string | null): Promise<PrComment[]> {
    this.issueCommentRequests.push({ number, repositoryFullName, since: since ?? null });
    const prId = repositoryFullName + ':' + number;
    return this.issueComments.filter((c) => c.pullRequestId === prId && (!since || String(c.updatedAt || c.createdAt || '') >= since));
  }

  async getReviewComments(number: number, repositoryFullName: string, since?: string | null): Promise<PrComment[]> {
    this.reviewCommentRequests.push({ number, repositoryFullName, since: since ?? null });
    const prId = repositoryFullName + ':' + number;
    return this.reviewComments.filter((c) => c.pullRequestId === prId && (!since || String(c.updatedAt || c.createdAt || '') >= since));
  }

  async getReviewThreads(number: number, repositoryFullName: string): Promise<ReviewThread[]> {
    const prId = repositoryFullName + ':' + number;
    return this.threads.filter((t) => t.pullRequestId === prId);
  }

  async postIssueComment(repositoryFullName: string, number: number, body: string): Promise<PrComment> {
    this.postedIssueComments.push({ repositoryFullName, number, body });
    const githubId = String(this.nextGithubId++);
    const comment: PrComment = {
      id: 'ghc:' + repositoryFullName + ':' + githubId,
      githubId,
      pullRequestId: repositoryFullName + ':' + number,
      kind: 'issue_comment',
      author: this.login,
      body,
      createdAt: '2026-12-01T12:00:00.000Z',
      updatedAt: '2026-12-01T12:00:00.000Z',
      url: null,
      inReplyToId: null,
      reviewId: null,
      threadId: null,
      path: null,
      line: null,
      commitId: null,
    };
    this.issueComments.push(comment);
    return comment;
  }

  async postReviewCommentReply(repositoryFullName: string, number: number, inReplyToGithubId: string, body: string): Promise<PrComment> {
    this.postedReviewReplies.push({ repositoryFullName, number, inReplyToGithubId, body });
    const githubId = String(this.nextGithubId++);
    const parent = this.reviewComments.find((c) => c.githubId === inReplyToGithubId);
    const comment: PrComment = {
      id: 'ghc:' + repositoryFullName + ':' + githubId,
      githubId,
      pullRequestId: repositoryFullName + ':' + number,
      kind: 'review_comment',
      author: this.login,
      body,
      createdAt: '2026-12-01T12:00:00.000Z',
      updatedAt: '2026-12-01T12:00:00.000Z',
      url: null,
      inReplyToId: inReplyToGithubId,
      reviewId: parent?.reviewId ?? null,
      threadId: parent?.threadId ?? null,
      path: parent?.path ?? null,
      line: parent?.line ?? null,
      commitId: parent?.commitId ?? null,
    };
    this.reviewComments.push(comment);
    return comment;
  }

  async submitReview(repositoryFullName: string, number: number, event: ReviewEvent, body: string): Promise<Review> {
    this.submittedReviews.push({ repositoryFullName, number, event, body });
    const review: Review = {
      id: 'rev_' + String(this.nextGithubId++),
      pullRequestId: repositoryFullName + ':' + number,
      author: this.login,
      state: event,
      submittedAt: '2026-12-01T12:00:00.000Z',
      commitSha: null,
      body,
      url: null,
    };
    this.reviews.push(review);
    return review;
  }
}
