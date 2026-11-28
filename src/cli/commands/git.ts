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
        console.log('BRANCH\t\t\tLAST SEEN');
        for (const branch of branches) {
          console.log(String(branch.branch).padEnd(24) + 'last seen ' + String(branch.last_seen_at));
        }
      });
    });

  program
    .command('commits')
    .description('Show indexed commits.')
    .option('--last <days>', 'Show commits from the last N days.', (value: string) => parseInt(value, 10))
    .option('--project <name>', 'Filter commits by project name or path.')
    .action(async (options: { last?: number; project?: string }) => {
      withStore((store) => {
        let repoId: string | undefined = undefined;
        if (options.project) {
          const needle = options.project.toLowerCase();
          const proj = store.listProjects().find((p) => p.name.toLowerCase() === needle || p.path.toLowerCase().includes(needle));
          if (proj) {
            const repo = store.findRepositoryForPath(proj.path);
            if (repo) repoId = repo.id;
          }
        }

        let commits = store.listCommits(repoId, 100);
        if (options.last && Number.isFinite(options.last)) {
          const cutoff = new Date(Date.now() - options.last * 86400000).toISOString();
          commits = commits.filter((commit) => String(commit.committed_at) >= cutoff);
        }
        if (commits.length === 0) {
          console.log('No commits found matching criteria. Run `dejavu init` or `dejavu sync`.');
          return;
        }
        console.log('COMMIT\t\tDATE\t\t\tMESSAGE');
        for (const commit of commits) {
          const dt = formatLocalTimestamp(new Date(String(commit.committed_at)));
          console.log(String(commit.hash).slice(0, 10) + '\t' + dt + '\t' + String(commit.message));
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
        console.log('TIME\t\t\tTYPE\t\tBRANCH');
        for (const event of gitEvents) {
          const when = formatLocalTimestamp(new Date(String(event.occurred_at)));
          console.log(when + '\t' + String(event.type).padEnd(16) + '\t' + String(event.branch || ''));
        }
      });
    });
}
