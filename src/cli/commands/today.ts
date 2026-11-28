import { Command } from 'commander';
import { withStore } from './storeHelper.js';

export function startOfLocalDay(date: Date = new Date()): Date {
  const d = new Date(date.getTime());
  d.setHours(0, 0, 0, 0);
  return d;
}

export function registerTodayCommand(program: Command): void {
  program
    .command('today')
    .description('Show today summary.')
    .action(async () => {
      withStore((store) => {
        const from = startOfLocalDay().toISOString();
        const events = store.listEvents({ from, limit: 1000 });
        const projects = new Set(events.map((event) => String(event.project_id || '')).filter(Boolean));
        console.log('YOUR DEVELOPMENT DAY');
        console.log('Projects worked on: ' + projects.size);
        console.log('Recorded events: ' + events.length);
        console.log('Commits: ' + store.listCommits(undefined, 500).filter((commit) => String(commit.committed_at) >= from).length);
        console.log('Terminal commands: ' + store.count('terminal_commands'));
      });
    });
}
