import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, type TestHarness } from '../support/context.js';
import { GhCliGitHubClient } from '../../src/github/client.js';
import { syncGitHub } from '../../src/github/sync.js';
import type { PullRequest } from '../../src/github/types.js';

const now = '2026-11-29T12:00:00.000Z';

function pullRequest(): PullRequest {
  return {
    repositoryId: 'acme/alpha',
    repositoryFullName: 'acme/alpha',
    number: 42,
    title: 'Update feature',
    state: 'open',
    author: 'dev',
    sourceBranch: 'feature/update',
    targetBranch: 'main',
    headSha: 'abc123',
    url: 'https://github.com/acme/alpha/pull/42',
    createdAt: now,
    updatedAt: now,
    mergedAt: null,
    closedAt: null,
    reviewDecision: null,
    failedChecks: 0,
    pendingChecks: 0,
  };
}

describe('GitHub CLI enrichment', () => {
  let h: TestHarness;

  beforeEach(() => { h = createHarness(new Date(now)); });
  afterEach(() => h.cleanup());

  it('distinguishes failed reviews and checks from legitimate empty results', async () => {
    const failingClient = new GhCliGitHubClient(async () => {
      throw new Error('permission denied');
    });

    await expect(failingClient.getReviews(42, 'acme/alpha')).rejects.toThrow('Failed to fetch reviews');
    await expect(failingClient.getCheckRuns(42, 'acme/alpha', 'abc123')).rejects.toThrow('check-runs API fallback failed');

    const failedFallbackClient = new GhCliGitHubClient(async (args) => {
      if (args[0] === 'pr') return { stdout: '[]', stderr: '' };
      throw new Error('check-runs endpoint unavailable');
    });
    await expect(failedFallbackClient.getCheckRuns(42, 'acme/alpha', 'abc123'))
      .rejects.toThrow('check-runs API fallback failed');

    const emptyReviewsClient = new GhCliGitHubClient(async () => ({ stdout: '[]', stderr: '' }));
    await expect(emptyReviewsClient.getReviews(42, 'acme/alpha')).resolves.toEqual([]);

    const fallbackClient = new GhCliGitHubClient(async (args) => {
      if (args[0] === 'pr') throw new Error('legacy check lookup unavailable');
      return { stdout: '{"check_runs":[]}', stderr: '' };
    });
    await expect(fallbackClient.getCheckRuns(42, 'acme/alpha', 'abc123')).resolves.toEqual([]);
  });

  it('surfaces enrichment failures from PR listing and lookup APIs', async () => {
    const record = {
      number: 42, title: 'Update feature', state: 'OPEN', author: 'dev',
      headRefName: 'feature/update', baseRefName: 'main', createdAt: now,
      updatedAt: now, closedAt: null, mergedAt: null, reviewDecision: null,
      url: 'https://github.com/acme/alpha/pull/42',
    };
    const listClient = new GhCliGitHubClient(async (args) => {
      if (args[0] === 'pr' && args[1] === 'list') return { stdout: JSON.stringify([record]), stderr: '' };
      throw new Error('permission denied');
    });
    await expect(listClient.listPRs({ repositoryFullName: 'acme/alpha' }))
      .rejects.toThrow('Failed to list pull requests');

    const detail = {
      number: 42, title: 'Update feature', state: 'open', merged_at: null,
      closed_at: null, created_at: now, updated_at: now,
      html_url: 'https://github.com/acme/alpha/pull/42',
      head: { ref: 'feature/update', sha: 'abc123' }, base: { ref: 'main' },
      user: { login: 'dev' },
    };
    const getClient = new GhCliGitHubClient(async (args) => {
      if (args[0] === 'api' && args[1] === 'repos/acme/alpha/pulls/42') {
        return { stdout: JSON.stringify(detail), stderr: '' };
      }
      throw new Error('permission denied');
    });
    await expect(getClient.getPR(42, 'acme/alpha')).rejects.toThrow('Failed to enrich PR #42');
  });

  it('marks sync partial and preserves the successful-sync marker when CLI enrichment fails', async () => {
    const previousSuccess = '2026-01-01T00:00:00.000Z';
    const existing = pullRequest();
    existing.reviewDecision = 'CHANGES_REQUESTED';
    existing.failedChecks = 2;
    existing.pendingChecks = 1;
    const existingId = h.store.upsertPullRequest(existing);
    h.store.upsertReview({
      id: 'existing-review', pullRequestId: existingId, author: 'reviewer',
      state: 'CHANGES_REQUESTED', submittedAt: previousSuccess,
    });
    h.store.upsertCheckRun({
      id: 'existing-check', pullRequestId: existingId, name: 'integration',
      status: 'completed', conclusion: 'failure', startedAt: previousSuccess,
      completedAt: previousSuccess,
    });
    h.store.setSyncCheckpoint({
      source: 'github_sync', status: 'ok', lastAttemptAt: previousSuccess,
      lastSuccessAt: previousSuccess, cursor: previousSuccess, itemCount: 1,
    });
    h.store.setSyncMetadata('github_last_sync', previousSuccess);
    const previousCheckpoint = h.store.getSyncCheckpoint('github_sync');
    const previousSyncAt = h.store.getSyncMetadata('github_last_sync')?.value;
    const previousReviewCount = h.store.count('reviews');
    const previousCheckCount = h.store.count('check_runs');
    const calls: string[] = [];
    const client = new GhCliGitHubClient(async (args) => {
      calls.push(args.join(' '));
      throw new Error('permission denied');
    });
    client.listPRsAcrossRepositories = async () => [pullRequest()];

    const result = await syncGitHub(client, h.store);
    const checkpoint = h.store.getSyncCheckpoint('github_sync');

    expect(result.partial).toBe(true);
    expect(result.errors).toHaveLength(2);
    expect(result.errors.join(' ')).toContain('reviews');
    expect(result.errors.join(' ')).toContain('checks');
    expect(checkpoint?.status).toBe('partial');
    expect(checkpoint?.last_success_at).toBe(previousCheckpoint?.last_success_at);
    expect(checkpoint?.cursor).toBe(previousCheckpoint?.cursor);
    expect(h.store.getSyncMetadata('github_last_sync')?.value).toBe(previousSyncAt);
    expect(h.store.count('reviews')).toBe(previousReviewCount);
    expect(h.store.count('check_runs')).toBe(previousCheckCount);
    const storedPR = h.store.listPullRequests().find((item) => item.number === 42);
    expect(storedPR?.reviewDecision).toBe('CHANGES_REQUESTED');
    expect(storedPR?.failedChecks).toBe(2);
    expect(storedPR?.pendingChecks).toBe(1);
    expect(calls).toEqual([
      'api repos/acme/alpha/pulls/42/reviews',
      'pr checks 42 --repo acme/alpha --json name,state,bucket,startedAt,completedAt,link',
      'api repos/acme/alpha/commits/abc123/check-runs',
    ]);
  });
});
