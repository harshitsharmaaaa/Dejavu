import { Command } from 'commander';
import { withStore } from './storeHelper.js';
import { formatLocalTimestamp } from '../../core/time/time.js';

export function registerGitCommand(program: Command): void {
  program
    .command('git')
    .description('Show Git overview for indexed repositories.')
    .action(async () => {
      withStore((store) => {
        const repos = store.count('repositories');
        console.log('Indexed repositories: ' + repos);
        console.log('Commits: ' + store.count('commits'));
        console.log('Branch observations: ' + store.count('branch_observations'));
        for (const project of store.listProjects()) {
          console.log(project.name + '\t' + project.path);
        }
      });
    });

  program
    .command('branches')
    .description('List observed branches.')
    .option('--all', 'Include all branches.')
    .action(async () => {
      withStore((store) => {
        const branches = store.listBranches();
        if (branches.length === 0) {
          console.log('No branches discovered. Run `dejavu init` first.');
          return;
        }
        for (const branch of branches) {
          console.log(String(branch.branch) + '\tlast seen ' + String(branch.last_seen_at));
        }
      });
    });

  program
    .command('commits')
    .description('Show indexed commits.')
    .option('--last <days>', 'Show commits from the last N days.', (value: string) => parseInt(value, 10))
    .action(async (options: { last?: number }) => {
      withStore((store) => {
        let commits = store.listCommits(undefined, 100);
        if (options.last && Number.isFinite(options.last)) {
          const cutoff = new Date(Date.now() - options.last * 86400000).toISOString();
          commits = commits.filter((commit) => String(commit.committed_at) >= cutoff);
        }
        if (commits.length === 0) {
          console.log('No commits indexed. Run `dejavu init` first.');
          return;
        }
        for (const commit of commits) {
          console.log(String(commit.hash).slice(0, 12) + '\t' + String(commit.message) + '\t' + formatLocalTimestamp(new Date(String(commit.committed_at))));
        }
      });
    });

  program
    .command('activity')
    .description('Show cross-project Git activity.')
    .action(async () => {
      withStore((store) => {
        const events = store.listEvents({ limit: 100 });
        const gitEvents = events.filter((event) => event.source === 'git');
        if (gitEvents.length === 0) {
          console.log('No Git activity recorded. Run `dejavu init` first.');
          return;
        }
        for (const event of gitEvents) {
          console.log(String(event.occurred_at) + '\t' + String(event.type) + '\t' + String(event.branch || ''));
        }
      });
    });
}
