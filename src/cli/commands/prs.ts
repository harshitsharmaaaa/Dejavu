import { Command } from 'commander';
import { withStore } from './storeHelper.js';
import type { PullRequest } from '../../github/types.js';

export function registerPrsCommand(program: Command): void {
  program
    .command('prs')
    .description('List pull requests.')
    .option('--all', 'List all pull requests.')
    .option('--open', 'List open pull requests.')
    .option('--merged', 'List merged pull requests.')
    .option('--closed', 'List closed pull requests.')
    .option('--failed-checks', 'List pull requests with failing checks.')
    .option('--awaiting-review', 'List pull requests awaiting review.')
    .action(async (options: Record<string, unknown>) => {
      withStore((store) => {
        let state: string | undefined;
        if (options.merged) state = 'merged';
        else if (options.closed) state = 'closed';
        else if (options.open) state = 'open';
        let prs = store.listPullRequests(state);
        if (options.failedChecks) prs = prs.filter((pr) => pr.failedChecks > 0);
        if (options.awaitingReview) {
          prs = prs.filter((pr) => !pr.reviewDecision || pr.reviewDecision === 'REVIEW_REQUIRED');
        }
        if (prs.length === 0) {
          console.log('No pull requests found.');
          return;
        }
        console.log('NUMBER\tSTATE\tREVIEW\tCHECKS\tTITLE\tREPOSITORY');
        for (const pr of prs) {
          const review = pr.reviewDecision || 'none';
          const checks = pr.failedChecks > 0 ? 'failed:' + pr.failedChecks : 'ok';
          console.log('#' + pr.number + '\t' + pr.state + '\t' + review + '\t' + checks + '\t' + pr.title + '\t' + pr.repositoryFullName);
        }
      });
    });

  program
    .command('pr')
    .description('Show pull request detail.')
    .argument('<number>', 'Pull request number.')
    .action(async (numberValue: string) => {
      const number = parseInt(numberValue, 10);
      withStore((store) => {
        const pr: PullRequest | undefined = store.listPullRequests().find((candidate) => candidate.number === number);
        if (!pr) {
          console.log('Pull request #' + numberValue + ' not found in local data. Run `dejavu init` to synchronize.');
          return;
        }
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
      });
    });
}
