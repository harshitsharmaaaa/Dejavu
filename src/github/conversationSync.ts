/**
 * PR conversation synchronization.
 *
 * Discovers PRs the authenticated user authored, commented on, reviewed, or
 * was mentioned in, then incrementally fetches issue comments, inline review
 * comments, review submissions (as review-body comments) and GraphQL review
 * threads. Re-runs are idempotent (deterministic ids + upserts), honor the
 * same privacy suppression as PR sync, and never delete previously stored
 * data on failure — partial syncs preserve old rows and report warnings.
 *
 * Incremental mode passes `since` (last successful sync minus a small overlap)
 * to the REST comment endpoints. Deletions and edits older than the cursor
 * are only reconciled on a full fetch (`full: true` or the first sync),
 * because GitHub's `since` filter cannot report deletes.
 */

import { Store } from '../core/db/store.js';
import { GitHubClient, PrComment, PullRequest } from './types.js';
import { isRateLimitError } from './normalize.js';
import { isSuppressed } from '../services/privacyControl.js';
import { redactSecrets } from '../core/secrets/redaction.js';

export interface ConversationSyncOptions {
  login?: string | null;
  limit?: number;
  full?: boolean;
  since?: string | null;
  checkpointSource?: string;
}

export interface ConversationSyncResult {
  login: string | null;
  prsDiscovered: number;
  prsSynced: number;
  commentsSynced: number;
  threadsSynced: number;
  skipped: number;
  partial: boolean;
  full: boolean;
  errors: string[];
}

const OVERLAP_MS = 5 * 60_000;

function overlapSince(iso: string): string {
  const parsed = new Date(iso).getTime();
  return Number.isFinite(parsed) ? new Date(Math.max(0, parsed - OVERLAP_MS)).toISOString() : iso;
}

export async function syncPrConversations(
  client: GitHubClient,
  store: Store,
  options: ConversationSyncOptions = {},
): Promise<ConversationSyncResult> {
  const checkpointSource = options.checkpointSource || 'pr_conversations';
  const nowIso = new Date().toISOString();
  const result: ConversationSyncResult = {
    login: null, prsDiscovered: 0, prsSynced: 0, commentsSynced: 0,
    threadsSynced: 0, skipped: 0, partial: false, full: false, errors: [],
  };
  store.setSyncCheckpoint({
    source: checkpointSource, lastAttemptAt: nowIso, status: 'running',
    message: 'PR conversation synchronization started', itemCount: 0,
  });

  let login = options.login ?? null;
  if (!login && client.getAuthenticatedUser) {
    try {
      login = await client.getAuthenticatedUser();
    } catch (error) {
      result.partial = true;
      result.errors.push('Failed to resolve the authenticated GitHub user: ' + String(error));
    }
  }
  result.login = login;
  if (!login) {
    if (result.errors.length === 0) result.errors.push('Authenticated GitHub user is unknown; run `gh auth login` or pass a login explicitly.');
    result.partial = true;
    store.setSyncCheckpoint({
      source: checkpointSource, lastAttemptAt: nowIso, status: 'error',
      message: result.errors[0], itemCount: 0,
    });
    return result;
  }
  if (login) store.setSyncMetadata('github_user', login);

  const hasCursor = Boolean(store.getSyncMetadata('prconv_last_sync')?.value);
  const full = options.full === true || !hasCursor;
  result.full = full;
  const since = options.since !== undefined
    ? options.since
    : full
      ? null
      : overlapSince(store.getSyncMetadata('prconv_last_sync')?.value as string);

  let prs: PullRequest[] = [];
  try {
    if (!client.discoverConversationPRs) throw new Error('This GitHub client does not support conversation discovery.');
    // Undefined/0 limit = comprehensive discovery (client safety page caps
    // still apply); callers pass a positive limit only when configured.
    prs = await client.discoverConversationPRs(login, options.limit ?? 0);
  } catch (error) {
    result.partial = true;
    result.errors.push('Failed to discover conversation pull requests: ' + String(error));
    if (isRateLimitError(error)) result.errors.push('Rate limit detected; previously synchronized conversations were preserved.');
    store.setSyncCheckpoint({
      source: checkpointSource, lastAttemptAt: nowIso, status: 'error',
      message: result.errors[0], cursor: since, itemCount: 0,
    });
    return result;
  }
  result.prsDiscovered = prs.length;

  // Bounded-concurrency pool: each PR needs several sequential gh calls
  // (~1s each), so a 100-PR full sync took ~10 minutes serially. Four workers
  // keep the GitHub API comfortable while cutting wall-clock roughly 4x.
  // Store writes are synchronous between awaits, so workers cannot interleave
  // inside a single PR's persistence steps.
  const processPr = async (pr: PullRequest): Promise<void> => {
    let localRepositoryPaths: string[];
    try {
      localRepositoryPaths = store.findLocalRepositoryPathsForPullRequest(pr);
    } catch (error) {
      result.partial = true;
      result.errors.push(`Error checking privacy settings for PR #${pr.number}: ${String(error)}`);
      return;
    }
    if (localRepositoryPaths.some((path) => isSuppressed(store, path))) {
      result.skipped++;
      return;
    }
    try {
      const persistedId = store.upsertPullRequest(pr, { preserveEnrichment: true });
      const repoPrefix = pr.repositoryFullName;

      const upsertAll = (comments: PrComment[]): number => {
        let count = 0;
        for (const comment of comments) {
          store.upsertPrComment({
            ...comment,
            id: comment.id || `ghc:${repoPrefix}:${comment.githubId}`,
            pullRequestId: persistedId,
            body: comment.body ? redactSecrets(comment.body) : comment.body,
          });
          count++;
        }
        return count;
      };

      // Incremental runs skip REST comment/review fetches for PRs whose
      // updated_at predates the cursor (any comment/review activity bumps
      // it). GraphQL threads are still refreshed every run because thread
      // resolution is the classification source of truth. A full fetch
      // (first run or --full) never skips.
      const untouched = !full && Boolean(since) && Boolean(pr.updatedAt)
        && new Date(pr.updatedAt as string).getTime() <= new Date(since as string).getTime();

      // Issue + inline comments.
      const fetchedByKind = new Map<string, string[]>();
      if (client.getIssueComments && !untouched) {
        try {
          const comments = await client.getIssueComments(pr.number, pr.repositoryFullName, since);
          result.commentsSynced += upsertAll(comments);
          fetchedByKind.set('issue_comment', comments.map((c) => c.githubId));
        } catch (error) {
          result.partial = true;
          result.errors.push(`Error fetching issue comments for PR #${pr.number}: ${String(error)}`);
        }
      }
      if (client.getReviewComments && !untouched) {
        try {
          const comments = await client.getReviewComments(pr.number, pr.repositoryFullName, since);
          result.commentsSynced += upsertAll(comments);
          fetchedByKind.set('review_comment', comments.map((c) => c.githubId));
        } catch (error) {
          result.partial = true;
          result.errors.push(`Error fetching review comments for PR #${pr.number}: ${String(error)}`);
        }
      }

      // Review submissions also surface as review-body comments so my reviews
      // and reviewers' bodies participate in the issue conversation timeline.
      if (client.getReviews && !untouched) {
        try {
          const reviews = await client.getReviews(pr.number, pr.repositoryFullName);
          const reviewComments: PrComment[] = reviews
            .filter((review) => Boolean(review.body && review.body.trim()))
            .map((review) => ({
              id: `ghc:${repoPrefix}:${review.id}`,
              githubId: review.id,
              pullRequestId: persistedId,
              kind: 'review_body' as const,
              author: review.author,
              body: review.body ?? null,
              createdAt: review.submittedAt,
              updatedAt: review.submittedAt,
              url: review.url || (pr.url ? `${pr.url}#pullrequestreview-${review.id}` : null),
              inReplyToId: null,
              reviewId: review.id,
              threadId: null,
              path: null,
              line: null,
              commitId: review.commitSha || null,
            }));
          result.commentsSynced += upsertAll(reviewComments);
          fetchedByKind.set('review_body', reviewComments.map((c) => c.githubId));
          // Keep the canonical reviews table in sync too (idempotent).
          for (const review of reviews) {
            store.upsertReview({
              ...review,
              pullRequestId: persistedId,
              state: review.state,
              body: review.body ? redactSecrets(review.body) : review.body,
            });
          }
        } catch (error) {
          result.partial = true;
          result.errors.push(`Error fetching reviews for PR #${pr.number}: ${String(error)}`);
        }
      }

      // Review threads (GraphQL resolution state). REST fallback grouping is
      // handled at read time; a GraphQL failure is partial, never fatal.
      if (client.getReviewThreads) {
        try {
          const threads = await client.getReviewThreads(pr.number, pr.repositoryFullName);
          for (const thread of threads) {
            store.upsertReviewThread({ ...thread, pullRequestId: persistedId });
            result.threadsSynced++;
            for (const githubId of thread.commentGithubIds) {
              const existing = store.getPrComment(`ghc:${repoPrefix}:${githubId}`);
              if (existing) {
                store.assignPrCommentThread(existing.id, thread.id);
              }
            }
          }
        } catch (error) {
          result.partial = true;
          result.errors.push(`Error fetching review threads for PR #${pr.number}: ${String(error)}`);
        }
      }

      // Deletion reconciliation only on full fetches.
      if (full) {
        for (const [kind, keepIds] of fetchedByKind) {
          store.markMissingPrCommentsDeleted(persistedId, kind, keepIds);
        }
      }
      result.prsSynced++;
    } catch (error) {
      result.partial = true;
      result.errors.push(`Error persisting conversations for PR #${pr.number}: ${String(error)}`);
    }
  };

  let nextIndex = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(4, prs.length)) }, async () => {
    while (nextIndex < prs.length) {
      const pr = prs[nextIndex++] as PullRequest;
      await processPr(pr);
    }
  });
  await Promise.all(workers);

  const successAt = new Date().toISOString();
  const ok = result.errors.length === 0;
  if (ok) store.setSyncMetadata('prconv_last_sync', successAt);
  store.setSyncCheckpoint({
    source: checkpointSource,
    lastAttemptAt: nowIso,
    lastSuccessAt: ok ? successAt : null,
    status: ok ? 'ok' : 'partial',
    message: ok
      ? 'PR conversation synchronization complete'
      : `${result.errors.length} warning(s); previous conversations preserved`,
    cursor: ok ? successAt : null,
    itemCount: result.prsSynced,
  });
  return result;
}
