import { Command } from 'commander';
import { withStore } from './storeHelper.js';

export function startOfLocalWeek(date: Date = new Date()): Date {
  const d = new Date(date.getTime());
  const day = d.getDay();
  const diff = day === 0 ? 6 : day - 1;
  d.setDate(d.getDate() - diff);
  d.setHours(0, 0, 0, 0);
  return d;
}

export function registerWeekCommand(program: Command): void {
  program
    .command('week')
    .description('Show current week summary.')
    .action(async () => {
      withStore((store) => {
        const from = startOfLocalWeek().toISOString();
        const events = store.listEvents({ from, limit: 1000 });
        const projects = new Set(events.map((event) => String(event.project_id || '')).filter(Boolean));
        const prs = store.listPullRequests();
        console.log('YOUR DEVELOPMENT WEEK');
        console.log('Projects worked on: ' + projects.size);
        console.log('Recorded events: ' + events.length);
        console.log('Commits: ' + store.listCommits(undefined, 500).filter((commit) => String(commit.committed_at) >= from).length);
        console.log('Pull requests raised: ' + prs.length);
        console.log('Pull requests merged: ' + prs.filter((pr) => pr.state === 'merged').length);
        const failed = prs.filter((pr) => pr.failedChecks > 0).length;
        const awaiting = prs.filter((pr) => !pr.reviewDecision || pr.reviewDecision === 'REVIEW_REQUIRED').length;
        if (failed > 0 || awaiting > 0) {
          console.log('NEEDS ATTENTION');
          if (failed > 0) console.log('- ' + failed + ' PR(s) have failing checks.');
          if (awaiting > 0) console.log('- ' + awaiting + ' PR(s) are awaiting review.');
        }
      });
    });
}
