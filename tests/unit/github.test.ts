import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../../src/core/db/migrations.js';
import { Store } from '../../src/core/db/store.js';
import { MockGitHubClient } from '../../src/github/mock.js';
import { syncGitHub } from '../../src/github/sync.js';

describe('GitHub client and synchronization', () => {
  let db: InstanceType<typeof Database>;
  let store: Store;

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    store = new Store(db);
  });

  afterEach(() => {
    db.close();
  });

  it('returns pull request records with expected fields', async () => {
    const client = new MockGitHubClient();
    const prs = await client.listPRs({ state: 'open' });
    expect(prs.length).toBeGreaterThan(0);
    expect(prs[0].number).toBeGreaterThan(0);
    expect(prs[0].state).toBe('open');
    expect(prs[0].repositoryFullName).toContain('/');
    expect(prs[0].failedChecks).toBe(1);
    expect(prs[0].pendingChecks).toBe(1);
    expect(prs[0].reviewDecision).toBe('CHANGES_REQUESTED');
  });

  it('synchronizes PRs, reviews, and check runs into SQLite store', async () => {
    const client = new MockGitHubClient();
    const res = await syncGitHub(client, store);

    expect(res.prsDiscovered).toBe(1);
    expect(res.reviewsSynced).toBe(1);
    expect(res.checksSynced).toBe(3);
    expect(res.errors.length).toBe(0);

    // Verify stored PR
    const prs = store.listPullRequests();
    expect(prs.length).toBe(1);
    expect(prs[0].number).toBe(36966);
    expect(prs[0].failedChecks).toBe(1);
    expect(prs[0].pendingChecks).toBe(1);
    expect(prs[0].reviewDecision).toBe('CHANGES_REQUESTED');

    // Verify stored reviews
    const reviews = store.listReviews();
    expect(reviews.length).toBe(1);
    expect(reviews[0].author).toBe('lead-reviewer');
    expect(reviews[0].state).toBe('CHANGES_REQUESTED');

    // Verify stored check runs
    const checks = store.listCheckRuns();
    expect(checks.length).toBe(3);
    const failedCheck = checks.find((c) => c.conclusion === 'failure');
    expect(failedCheck).toBeDefined();
    expect(failedCheck?.name).toBe('integration-tests');

    // Verify sync metadata
    const syncMeta = store.getSyncMetadata('github_last_sync');
    expect(syncMeta).not.toBeNull();
    expect(syncMeta?.value).toBeTruthy();

    // Verify activity events generated
    const events = store.listEvents({ type: 'pr_review' });
    expect(events.length).toBe(1);
    expect(events[0].source).toBe('github');
  });

  it('is idempotent when re-synchronizing without duplicating data', async () => {
    const client = new MockGitHubClient();
    await syncGitHub(client, store);
    await syncGitHub(client, store);

    expect(store.count('pull_requests')).toBe(1);
    expect(store.count('reviews')).toBe(1);
    expect(store.count('check_runs')).toBe(3);
  });
});
