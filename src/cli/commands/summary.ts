import { Command } from 'commander';
import { withStore } from './storeHelper.js';
import { startOfLocalDay } from './today.js';
import { startOfLocalWeek } from './week.js';

export function registerSummaryCommand(program: Command): void {
  program
    .command('summary')
    .description('Show development summary.')
    .option('--weekly', 'Show weekly summary.')
    .action(async (options: { weekly?: boolean }) => {
      withStore((store) => {
        const from = (options.weekly ? startOfLocalWeek() : startOfLocalDay()).toISOString();
        const range = options.weekly ? 'WEEK' : 'DAY';
        const events = store.listEvents({ from, limit: 1000 });
        const projects = new Set(events.map((event) => String(event.project_id || '')).filter(Boolean));
        const prs = store.listPullRequests();
        console.log('DEVELOPMENT SUMMARY (' + range + ')');
        console.log('Projects worked on: ' + projects.size);
        console.log('Recorded events: ' + events.length);
        console.log('Commits: ' + store.listCommits(undefined, 500).filter((commit) => String(commit.committed_at) >= from).length);
        console.log('Pull requests: ' + prs.length);
        console.log('Merged PRs: ' + prs.filter((pr) => pr.state === 'merged').length);
        console.log('Failing-check PRs: ' + prs.filter((pr) => pr.failedChecks > 0).length);
        console.log('Awaiting-review PRs: ' + prs.filter((pr) => !pr.reviewDecision || pr.reviewDecision === 'REVIEW_REQUIRED').length);
      });
    });
}
