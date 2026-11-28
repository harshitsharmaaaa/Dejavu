import { CheckRun, GitHubClient, ListPRsOptions, PullRequest, Review } from './types.js';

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
    const prId = repositoryFullName + ':' + number;
    return this.reviews.filter((r) => r.pullRequestId === prId);
  }

  async getCheckRuns(number: number, repositoryFullName: string, _headSha?: string | null): Promise<CheckRun[]> {
    const prId = repositoryFullName + ':' + number;
    return this.checkRuns.filter((c) => c.pullRequestId === prId);
  }
}
