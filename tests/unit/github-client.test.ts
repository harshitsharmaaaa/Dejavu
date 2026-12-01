import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, type TestHarness } from '../support/context.js';
import { GhCliGitHubClient } from '../../src/github/client.js';
import { MockGitHubClient } from '../../src/github/mock.js';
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

  it('marks sync partial and preserves the successful-sync marker when CLI enrichment fails', async () => {
    await syncGitHub(new MockGitHubClient(), h.store);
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
    expect(calls).toEqual([
      'api repos/acme/alpha/pulls/42/reviews',
      'pr checks 42 --repo acme/alpha --json name,state,bucket,startedAt,completedAt,link',
      'api repos/acme/alpha/commits/abc123/check-runs',
    ]);
  });
});
