import { Store } from '../core/db/store.js';
import { GitHubClient, PullRequest, Review, CheckRun } from './types.js';
import { isRateLimitError, normalizeCheck } from './normalize.js';

export interface GitHubSyncResult {
  prsDiscovered: number;
  reviewsSynced: number;
  checksSynced: number;
  skipped: number;
  partial: boolean;
  errors: string[];
}

export interface SyncOptions {
  state?: 'open' | 'closed' | 'merged' | 'all';
  limit?: number;
  /** Incremental cursor. Only PRs updated after this ISO timestamp are re-enriched. */
  since?: string | null;
  checkpointSource?: string;
}

export async function syncGitHub(
  client: GitHubClient,
  store: Store,
  options: SyncOptions = {},
): Promise<GitHubSyncResult> {
  const result: GitHubSyncResult = {
    prsDiscovered: 0, reviewsSynced: 0, checksSynced: 0,
    skipped: 0, partial: false, errors: [],
  };
  const checkpointSource = options.checkpointSource || 'github_sync';
  const nowIso = new Date().toISOString();
  store.setSyncCheckpoint({
    source: checkpointSource, lastAttemptAt: nowIso, status: 'running',
    message: 'Synchronization started', itemCount: 0,
  });

  const state = options.state || 'all';
  const limit = options.limit || 100;
  let since = options.since ?? null;
  if (!since) {
    const cursor = store.getSyncCheckpoint(checkpointSource)?.cursor;
    since = cursor && cursor !== 'running' ? String(cursor) : null;
  }

  let prs: PullRequest[] = [];
  try {
    prs = await client.listPRsAcrossRepositories(state, limit);
  } catch (error) {
    const message = 'Failed to discover pull requests across repositories: ' + String(error);
    result.errors.push(message);
    if (isRateLimitError(error)) result.errors.push('Rate limit detected; retry was bounded. Previously synchronized data was preserved.');
    result.partial = true;
    store.setSyncCheckpoint({
      source: checkpointSource, lastAttemptAt: nowIso, status: 'error',
      message, cursor: since, itemCount: 0,
    });
    return result;
  }

  for (const pr of prs) {
    result.prsDiscovered++;
    try {
      const prIdRow = store.getDb().prepare(
        `SELECT pr.id, pr.last_sync_at FROM pull_requests pr
          JOIN repositories r ON r.id = pr.repository_id
         WHERE r.full_name = ? AND pr.number = ? LIMIT 1`,
      ).get(pr.repositoryFullName, pr.number) as { id: string; last_sync_at: string | null } | undefined;
      const unchanged = Boolean(
        since && prIdRow?.last_sync_at && pr.updatedAt && pr.updatedAt <= since && prIdRow.last_sync_at >= since,
      );

      const persistedId = store.upsertPullRequest(pr);

      if (unchanged) {
        result.skipped++;
        continue;
      }

      try {
        const reviews: Review[] = await client.getReviews(pr.number, pr.repositoryFullName);
        for (const review of reviews) {
          review.pullRequestId = persistedId;
          store.upsertReview(review);
          result.reviewsSynced++;
          if (review.submittedAt) {
            store.insertEvent({
              id: 'evt:rev:' + review.id,
              type: 'pr_review',
              occurredAt: review.submittedAt,
              projectId: null,
              repositoryId: pr.repositoryId,
              branch: pr.sourceBranch,
              commitId: review.commitSha || null,
              prId: String(pr.number),
              sessionId: null,
              source: 'github',
              association: 'verified',
              confidence: 1.0,
            });
          }
        }
      } catch (err) {
        result.partial = true;
        result.errors.push('Error fetching reviews for PR #' + pr.number + ': ' + String(err));
      }

      try {
        const checkRuns: CheckRun[] = await client.getCheckRuns(pr.number, pr.repositoryFullName, pr.headSha);
        let failed = 0;
        let pending = 0;
        for (const check of checkRuns) {
          const normalized = normalizeCheck(check.status, check.conclusion);
          if (normalized === 'failure' || normalized === 'cancelled') failed++;
          else if (normalized === 'pending' || normalized === 'in_progress') pending++;
          check.pullRequestId = persistedId;
          store.upsertCheckRun(check);
          result.checksSynced++;
        }
        // Only replace the counters when the lookup actually returned checks.
        // An empty result also means "unavailable" for the gh-based client,
        // and must not silently erase a failed-check signal from discovery.
        if (checkRuns.length > 0) {
          store.getDb().prepare('UPDATE pull_requests SET failed_checks = ?, pending_checks = ? WHERE id = ?').run(failed, pending, persistedId);
          pr.failedChecks = failed;
          pr.pendingChecks = pending;
        } else if (pr.failedChecks > 0 || pr.pendingChecks > 0) {
          result.errors.push('Check runs for PR #' + pr.number + ' were unavailable; existing check counts were preserved.');
        }

        if (failed > 0 && pr.updatedAt) {
          store.insertEvent({
            id: 'evt:check:' + persistedId + ':' + pr.updatedAt,
            type: 'pr_checks_failed',
            occurredAt: pr.updatedAt,
            projectId: null,
            repositoryId: pr.repositoryId,
            branch: pr.sourceBranch,
            commitId: pr.headSha || null,
            prId: String(pr.number),
            sessionId: null,
            source: 'github',
            association: 'verified',
            confidence: 1.0,
          });
        }
      } catch (err) {
        result.partial = true;
        result.errors.push('Error fetching checks for PR #' + pr.number + ': ' + String(err));
      }
    } catch (err) {
      result.partial = true;
      result.errors.push('Error persisting PR #' + pr.number + ': ' + String(err));
    }
  }

  // A checkpoint is only recorded as a success when discovery succeeded.
  // Per-PR failures are reported as partial sync and never delete old data.
  const successAt = new Date().toISOString();
  if (result.errors.length === 0) {
    store.setSyncMetadata('github_last_sync', successAt);
  }
  store.setSyncCheckpoint({
    source: checkpointSource,
    lastAttemptAt: nowIso,
    lastSuccessAt: result.errors.length === 0 ? successAt : null,
    status: result.errors.length === 0 ? 'ok' : 'partial',
    message: result.errors.length === 0 ? 'Synchronization complete' : `${result.errors.length} warning(s); previous data preserved`,
    cursor: successAt,
    itemCount: result.prsDiscovered,
  });
  return result;
}
