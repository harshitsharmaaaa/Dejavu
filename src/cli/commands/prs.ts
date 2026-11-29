import { Command } from 'commander';
import { withServices } from '../../services/context.js';
import { buildAttention } from '../../services/attention.js';
import { classifyFreshness } from '../../services/time.js';
import { detectEnvironment } from '../../core/env/detect.js';
import type { PullRequest } from '../../github/types.js';

export function registerPrsCommand(program: Command): void {
  program
    .command('prs')
    .description('List pull requests with lifecycle, attention and freshness signals.')
    .option('--all', 'List all pull requests.')
    .option('--open', 'List open pull requests.')
    .option('--merged', 'List merged pull requests.')
    .option('--closed', 'List closed pull requests.')
    .option('--mine', 'Only PRs authored by the authenticated GitHub user (when known).')
    .option('--failed-checks', 'Only PRs with failing checks.')
    .option('--awaiting-review', 'Only PRs awaiting review.')
    .option('--review-requested', 'Only PRs with REVIEW_REQUIRED.')
    .option('--attention', 'Only PRs with an explicit attention signal.')
    .option('--stale', 'Only PRs whose synchronization is stale or unknown.')
    .action(async (options: Record<string, unknown>) => {
      await withServices(async (context) => {
        let state: string | undefined;
        if (options.merged) state = 'merged';
        else if (options.closed) state = 'closed';
        else if (options.open) state = 'open';
        let prs = context.store.listPullRequests(state);

        if (options.mine) {
          const user = detectEnvironment().ghUser;
          if (!user) {
            console.log('Authenticated GitHub user is unknown. Run `gh auth status` and `dejavu sync --github`.');
            return;
          }
          prs = prs.filter((pr) => pr.author?.toLowerCase() === user.toLowerCase());
        }
        if (options.failedChecks) prs = prs.filter((pr) => pr.failedChecks > 0);
        if (options.awaitingReview) prs = prs.filter((pr) => !pr.reviewDecision || pr.reviewDecision === 'REVIEW_REQUIRED');
        if (options.reviewRequested) prs = prs.filter((pr) => pr.reviewDecision === 'REVIEW_REQUIRED');
        if (options.stale) prs = prs.filter((pr) => classifyFreshness(pr.lastSyncAt, context.now).freshness !== 'fresh');
        if (options.attention) {
          const attention = buildAttention(context, { now: context.now });
          const flagged = new Set(attention.items.filter((item) => item.prNumber !== null).map((item) => item.prNumber));
          prs = prs.filter((pr) => flagged.has(pr.number));
        }

        if (prs.length === 0) {
          console.log('No pull requests matched. Run `dejavu sync --github` to synchronize GitHub data.');
          return;
        }
        console.log('NUMBER\tSTATE\tREVIEW\tCHECKS\tFRESHNESS\tTITLE\tREPOSITORY');
        for (const pr of prs.slice(0, 300)) {
          const checks = pr.failedChecks > 0 ? 'failed:' + pr.failedChecks : pr.pendingChecks > 0 ? 'pending:' + pr.pendingChecks : 'ok/unknown';
          console.log([
            '#' + pr.number, pr.state, pr.reviewDecision || 'unknown', checks,
            classifyFreshness(pr.lastSyncAt, context.now).label, pr.title, pr.repositoryFullName,
          ].join('\t'));
        }
      });
    });

  program
    .command('pr')
    .description('Show pull request detail, reviews and checks.')
    .argument('<number>', 'Pull request number.')
    .action(async (numberValue: string) => {
      await withServices(async ({ store, db }) => {
        const number = parseInt(numberValue, 10);
        const pr: PullRequest | undefined = store.listPullRequests().find((candidate) => candidate.number === number);
        if (!pr) {
          console.log('Pull request #' + numberValue + ' not found in local data. Run `dejavu sync --github`.');
          return;
        }
        const idRow = db.prepare(
          `SELECT pr.id FROM pull_requests pr JOIN repositories r ON r.id = pr.repository_id
            WHERE r.full_name = ? AND pr.number = ? LIMIT 1`,
        ).get(pr.repositoryFullName, number) as { id: string } | undefined;
        const id = idRow?.id || '';
        const reviews = id ? store.listReviews(id) : [];
        const checks = id ? store.listCheckRuns(id) : [];
        console.log('PULL REQUEST #' + pr.number + '  ' + pr.title);
        console.log('Repository: ' + pr.repositoryFullName);
        console.log('State: ' + pr.state);
        console.log('Review decision: ' + (pr.reviewDecision || 'unknown'));
        console.log('Checks: ' + (pr.failedChecks > 0 ? pr.failedChecks + ' failed' : 'no failures recorded') + ', ' + pr.pendingChecks + ' pending');
        console.log('Source branch: ' + (pr.sourceBranch || 'unknown'));
        console.log('Target branch: ' + (pr.targetBranch || 'unknown'));
        console.log('Created: ' + (pr.createdAt || 'unknown'));
        console.log('Updated: ' + (pr.updatedAt || 'unknown'));
        console.log('Merged: ' + (pr.mergedAt || 'no'));
        console.log('Closed: ' + (pr.closedAt || 'no'));
        console.log('URL: ' + (pr.url || 'unknown'));
        console.log('Last sync: ' + classifyFreshness(pr.lastSyncAt).label);
        console.log('\nREVIEWS (' + reviews.length + ')');
        for (const review of reviews) {
          console.log(`  ${review.author || 'unknown'}\t${review.state}\t${review.submitted_at || 'no timestamp'}`);
        }
        console.log('\nCHECK RUNS (' + checks.length + ')');
        for (const check of checks) {
          console.log(`  ${check.name || 'unnamed'}\t${check.status || 'unknown'}/${check.conclusion || 'unknown'}\tsha ${check.commit_sha || 'not recorded'}\t${check.url || 'no URL'}`);
        }
      });
    });
}
