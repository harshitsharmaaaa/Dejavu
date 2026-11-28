import { Store } from '../core/db/store.js';
import { GitHubClient, PullRequest, Review, CheckRun } from './types.js';

export interface GitHubSyncResult {
  prsDiscovered: number;
  reviewsSynced: number;
  checksSynced: number;
  errors: string[];
}

export async function syncGitHub(
  client: GitHubClient,
  store: Store,
  options: { state?: 'open' | 'closed' | 'merged' | 'all'; limit?: number } = {},
): Promise<GitHubSyncResult> {
  const result: GitHubSyncResult = {
    prsDiscovered: 0,
    reviewsSynced: 0,
    checksSynced: 0,
    errors: [],
  };

  const state = options.state || 'all';
  const limit = options.limit || 100;

  let prs: PullRequest[] = [];
  try {
    prs = await client.listPRsAcrossRepositories(state, limit);
  } catch (error) {
    result.errors.push('Failed to discover pull requests across repositories: ' + String(error));
    return result;
  }

  for (const pr of prs) {
    result.prsDiscovered++;
    try {
      const prId = store.upsertPullRequest(pr);

      // Fetch and save reviews
      try {
        const reviews = await client.getReviews(pr.number, pr.repositoryFullName);
        for (const review of reviews) {
          review.pullRequestId = prId;
          store.upsertReview(review);
          result.reviewsSynced++;

          // Record review event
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
        result.errors.push('Error fetching reviews for PR #' + pr.number + ': ' + String(err));
      }

      // Fetch and save check runs
      try {
        const checkRuns = await client.getCheckRuns(pr.number, pr.repositoryFullName, pr.headSha);
        for (const check of checkRuns) {
          check.pullRequestId = prId;
          store.upsertCheckRun(check);
          result.checksSynced++;
        }

        // Record check update event if there are failing checks
        if (pr.failedChecks > 0 && pr.updatedAt) {
          store.insertEvent({
            id: 'evt:check:' + prId + ':' + pr.updatedAt,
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
        result.errors.push('Error fetching checks for PR #' + pr.number + ': ' + String(err));
      }
    } catch (err) {
      result.errors.push('Error persisting PR #' + pr.number + ': ' + String(err));
    }
  }

  store.setSyncMetadata('github_last_sync', new Date().toISOString());
  return result;
}
