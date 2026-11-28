import { CheckRun, GitHubClient, ListPRsOptions, PullRequest } from './types.js';

export class MockGitHubClient implements GitHubClient {
  async listPRs(_options: ListPRsOptions): Promise<PullRequest[]> {
    return [
      {
        repositoryId: 'acme/backstage',
        repositoryFullName: 'acme/backstage',
        number: 36966,
        title: 'Fix drawer state regression',
        state: 'open',
        author: 'dev@example.com',
        sourceBranch: 'fix/36966-drawer',
        targetBranch: 'main',
        url: 'https://github.com/acme/backstage/pull/36966',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        mergedAt: null,
        closedAt: null,
        reviewDecision: null,
        failedChecks: 0,
        pendingChecks: 0,
      },
    ];
  }

  async getPR(_number: number, _repositoryFullName: string): Promise<PullRequest> {
    throw new Error('MockGitHubClient.getPR not implemented');
  }
}