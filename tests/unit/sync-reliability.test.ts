import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, type TestHarness } from '../support/context.js';
import { buildSyncStatus, formatSyncStatus } from '../../src/services/syncStatus.js';
import { syncGitHub } from '../../src/github/sync.js';
import { MockGitHubClient } from '../../src/github/mock.js';
import { gitHubSlugFromRemoteUrl } from '../../src/core/repositories/remote.js';
import { buildProgram } from '../../src/cli/program.js';

const NOW = new Date('2026-11-29T12:00:00.000Z');

function environment() {
  return {
    gitAvailable: true, ghAvailable: true, ghAuthenticated: false,
    powershell: { pwshAvailable: true, powershell5Available: false },
  } as never;
}

describe('v0.4 synchronization and data reliability', () => {
  let h: TestHarness;
  beforeEach(() => { h = createHarness(NOW); });
  afterEach(() => h.cleanup());

  it('reports status honestly on an empty database', () => {
    const status = buildSyncStatus(h.context, { now: NOW, environment: environment() });
    expect(status.lastSuccessfulSync).toBeNull();
    expect(status.lastAttemptedSync).toBeNull();
    expect(status.partial).toBe(false);
    expect(status.unavailableSources).toContain('GitHub authentication');
    expect(formatSyncStatus(status)).toContain('No checkpoints recorded.');
  });

  it('reports a completed GitHub sync as a source with success time', () => {
    h.store.setSyncCheckpoint({
      source: 'github_sync', status: 'ok', lastAttemptAt: NOW.toISOString(),
      lastSuccessAt: NOW.toISOString(), cursor: NOW.toISOString(), itemCount: 1,
    });
    const status = buildSyncStatus(h.context, { now: NOW, environment: environment() });
    expect(status.sources[0].status).toBe('ok');
    expect(status.lastSuccessfulSync).toBe(NOW.toISOString());
    expect(status.partial).toBe(false);
  });

  it('never reports a partial checkpoint as a successful sync', async () => {
    const client = new MockGitHubClient();
    client.getReviews = async () => { throw new Error('API connection failed'); };
    await syncGitHub(client, h.store);
    const checkpoint = h.store.getSyncCheckpoint('github_sync');
    expect(checkpoint?.status).toBe('partial');
    expect(checkpoint?.last_success_at).toBeNull();
    const status = buildSyncStatus(h.context, { now: NOW, environment: environment() });
    expect(status.partial).toBe(true);
    expect(formatSyncStatus(status)).toContain('PARTIAL / INCOMPLETE');
  });

  it('does not advance the checkpoint cursor when enrichment fails', async () => {
    const oldCursor = '2026-01-01T00:00:00.000Z';
    h.store.setSyncCheckpoint({
      source: 'github_sync', status: 'ok', cursor: oldCursor,
      lastSuccessAt: oldCursor, lastAttemptAt: oldCursor,
    });
    const client = new MockGitHubClient();
    client.getReviews = async () => { throw new Error('API connection failed'); };
    await syncGitHub(client, h.store);
    expect(h.store.getSyncCheckpoint('github_sync')?.cursor).toBe(oldCursor);
  });

  it('advances the cursor only after a fully successful sync', async () => {
    const oldCursor = '2026-01-01T00:00:00.000Z';
    h.store.setSyncCheckpoint({ source: 'github_sync', status: 'ok', cursor: oldCursor, lastSuccessAt: oldCursor });
    await syncGitHub(new MockGitHubClient(), h.store);
    const cursor = String(h.store.getSyncCheckpoint('github_sync')?.cursor);
    expect(cursor > oldCursor).toBe(true);
    expect(Number.isFinite(new Date(cursor).getTime())).toBe(true);
  });

  it('classifies rate-limit failures and preserves prior data', async () => {
    const original = new MockGitHubClient();
    await syncGitHub(original, h.store);
    const failing = {
      ...original,
      listPRsAcrossRepositories: async () => { throw new Error('API rate limit exceeded'); },
    } as unknown as MockGitHubClient;
    const result = await syncGitHub(failing, h.store);
    expect(result.partial).toBe(true);
    const status = buildSyncStatus(h.context, { now: NOW, environment: environment() });
    expect(status.retryInfo.join(' ')).toContain('rate limit');
    expect(h.store.count('pull_requests')).toBe(1);
    expect(h.store.getSyncCheckpoint('github_sync')?.last_success_at).toBeTruthy();
  });

  it('never exposes secrets in sync status messages', () => {
    const masked = 'Bearer ' + 'abcdefghijklmnopqrstuvwxyz123456';
    h.store.setSyncCheckpoint({ source: 'github_sync', status: 'error', message: masked });
    const text = formatSyncStatus(buildSyncStatus(h.context, { now: NOW, environment: environment() }));
    expect(text).not.toContain(masked);
    expect(text).toContain('[REDACTED]');
  });

  it('keeps reviews and checks attached to the correct PR across repeated syncs', async () => {
    const client = new MockGitHubClient();
    await syncGitHub(client, h.store);
    const prId = String((h.db.prepare('SELECT id FROM pull_requests LIMIT 1').get() as { id: string }).id);
    expect(h.store.listReviews().every((review) => review.pull_request_id === prId)).toBe(true);
    expect(h.store.listCheckRuns().every((check) => check.pull_request_id === prId)).toBe(true);
    await syncGitHub(client, h.store);
    expect(h.store.count('reviews')).toBe(1);
    expect(h.store.count('check_runs')).toBe(3);
  });

  it('normalizes HTTPS and SSH GitHub identities and rejects non-GitHub hosts', () => {
    expect(gitHubSlugFromRemoteUrl('https://github.com/acme/alpha.git')).toBe('acme/alpha');
    expect(gitHubSlugFromRemoteUrl('git@github.com:acme/alpha.git')).toBe('acme/alpha');
    expect(gitHubSlugFromRemoteUrl('ssh://git@github.com/acme/alpha')).toBe('acme/alpha');
    expect(gitHubSlugFromRemoteUrl('https://gitlab.com/acme/alpha.git')).toBeNull();
  });

  it('reconciles legacy synthetic repositories and duplicate project paths', () => {
    const localId = h.store.upsertRepository('C:/dev/alpha', 'local/alpha', 'https://github.com/acme/alpha');
    const legacyId = h.store.upsertRepository('remote:acme/alpha', 'acme/alpha');
    const pr = {
      repositoryId: legacyId, repositoryFullName: 'acme/alpha', number: 7, title: 'PR',
      state: 'open' as const, author: 'dev', sourceBranch: 'feature/a', targetBranch: 'main', url: null,
      createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), mergedAt: null, closedAt: null,
      reviewDecision: null, failedChecks: 0, pendingChecks: 0,
    };
    const persistedId = h.store.upsertPullRequest(pr);
    expect(persistedId).toContain(localId);
    expect(h.store.listPullRequests()[0].repositoryId).toBe(localId);
    h.store.upsertRepository('C:/dev/alpha', 'renamed/alpha', 'https://github.com/acme/alpha.git');
    expect(h.store.findRepositoryForPath('C:/dev/alpha')?.fullName).toBe('renamed/alpha');
    expect(h.store.listPullRequests()[0].repositoryFullName).toBe('renamed/alpha');
  });

  it('associates worktrees sharing a repository identity through the local repository only', () => {
    const repoId = h.store.upsertRepository('C:/dev/alpha', 'acme/alpha', 'https://github.com/acme/alpha');
    h.store.upsertWorktree({
      id: repoId + ':c:/dev/alpha', repositoryId: repoId, path: 'C:/dev/alpha',
      branch: 'feature/a', headSha: 'hash1', isMain: true, isDetached: false,
      available: true, lastObservedAt: NOW.toISOString(),
    });
    h.store.upsertWorktree({
      id: repoId + ':c:/dev/alpha-ft', repositoryId: repoId, path: 'C:/dev/alpha-ft',
      branch: 'feature/b', headSha: 'hash2', isMain: false, isDetached: false,
      available: true, lastObservedAt: NOW.toISOString(),
    });
    const rows = h.store.listWorktrees({ repositoryId: repoId });
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.repository_id === repoId)).toBe(true);
  });

  it('registers sync --status', () => {
    const sync = buildProgram().commands.find((item) => item.name() === 'sync');
    expect(sync?.options.map((item) => item.flags)).toContain('--status');
  });
});
