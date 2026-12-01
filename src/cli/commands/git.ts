import { Command } from 'commander';
import { withServices } from '../../services/context.js';
import { analyzeBranches, buildGitOverview, collectRepositoryStatus } from '../../services/gitIntel.js';
import { formatLocalTimestamp } from '../../core/time/time.js';

export function registerGitCommand(program: Command): void {
  const gitCommand = program
    .command('git')
    .description('Show Git overview for indexed repositories; use subcommands for detailed observation.')
    .action(async () => {
      await withServices(async (context) => {
        console.log('Indexed repositories: ' + context.store.count('repositories'));
        console.log('Commits: ' + context.store.count('commits'));
        console.log('Branch observations: ' + context.store.count('branch_observations'));
        for (const project of context.store.listProjects()) {
          console.log(project.name + '\t' + project.path);
        }
      });
    });

  gitCommand
    .command('status')
    .description('Observe the working-tree state of a repository (read-only).')
    .argument('[path]', 'Repository path; defaults to the most recently active project.')
    .action(async (path: string | undefined) => {
      await withServices(async (context) => {
        const target = path || context.store.listProjects()[0]?.path;
        if (!target) {
          console.log('No project path available. Run `dejavu init` or supply a path.');
          return;
        }
        try {
          const probe = await collectRepositoryStatus(context, target);
          console.log(`REPOSITORY: ${target}`);
          console.log(`  Branch:    ${probe.branch || (probe.detached ? 'detached HEAD' : 'unavailable')}`);
          console.log(`  HEAD:      ${probe.head || 'unavailable'}`);
          console.log(`  Remote:    ${probe.remote || 'not configured'}`);
          console.log(`  Upstream:  ${probe.status.upstream || 'not configured'}`);
          console.log(`  Ahead/behind: ${probe.status.ahead}/${probe.status.behind}`);
          console.log(`  Staged:    ${probe.status.staged}`);
          console.log(`  Unstaged:  ${probe.status.unstaged}`);
          console.log(`  Untracked: ${probe.status.untracked}`);
          console.log(`  Observed:  ${probe.observedAt}`);
        } catch (error) {
          console.log('Git observation unavailable: ' + String(error));
        }
      });
    });

  gitCommand
    .command('overview')
    .description('Show read-only repository state for all indexed repositories.')
    .action(async () => {
      await withServices(async (context) => {
        const report = await buildGitOverview(context);
        if (report.repositories.length === 0) {
          console.log('No repositories indexed. Run `dejavu init` first.');
          return;
        }
        for (const repo of report.repositories) {
          console.log(`${repo.fullName}\t${repo.localPath}`);
          console.log(`  Availability: ${repo.availability}`);
          console.log(`  Branch:       ${repo.probe?.branch || (repo.probe?.detached ? 'detached HEAD' : repo.indexedBranch || 'unavailable')}`);
          console.log(`  HEAD:         ${repo.probe?.head || 'unavailable'}`);
          console.log(`  Indexed commits: ${repo.indexedCommits}`);
        }
        console.log('\n' + report.notes.join('\n'));
      });
    });

  gitCommand
    .command('changes')
    .description('Show the most recent working-tree observations (read-only).')
    .action(async () => {
      await withServices(async ({ store }) => {
        const observations = store.listGitStatusObservations(undefined, 50);
        if (observations.length === 0) {
          console.log('No working-tree observations. Run `dejavu git status` or `dejavu git overview` first.');
          return;
        }
        console.log('REPOSITORY\tBRANCH\tSTAGED\tUNSTAGED\tUNTRACKED\tAHEAD/BEHIND\tOBSERVED');
        for (const row of observations) {
          const repo = store.getDb().prepare('SELECT full_name FROM repositories WHERE id = ?').get(row.repository_id) as { full_name: string } | undefined;
          console.log([
            repo?.full_name || String(row.repository_id), String(row.branch || (row.is_detached ? 'detached' : '-')),
            String(row.staged_count), String(row.unstaged_count), String(row.untracked_count),
            `${row.ahead}/${row.behind}`, String(row.observed_at),
          ].join('\t'));
        }
      });
    });

  program
    .command('branches')
    .description('List observed or analyzed branches.')
    .option('--all', 'Include all branches (default).')
    .option('--stale', 'Only branches beyond the inactivity threshold.')
    .option('--unmerged', 'Only branches with unmerged work.')
    .option('--diverged', 'Only branches with both upstream-ahead and upstream-behind commits.')
    .action(async (options: { all?: boolean; stale?: boolean; unmerged?: boolean; diverged?: boolean }) => {
      await withServices(async (context) => {
        if (!options.stale && !options.unmerged && !options.diverged) {
          const branches = context.store.listBranches();
          if (branches.length === 0) {
            console.log('No branches discovered. Run `dejavu init` first.');
            return;
          }
          console.log('BRANCH\t\t\tLAST SEEN');
          for (const branch of branches) {
            console.log(String(branch.branch).padEnd(24) + 'last seen ' + String(branch.last_seen_at));
          }
          return;
        }
        const report = await analyzeBranches(context);
        const filtered = report.branches.filter((branch) => {
          if (options.stale && !branch.stale) return false;
          if (options.unmerged && !branch.unmerged) return false;
          if (options.diverged && !(branch.ahead > 0 && branch.behind > 0)) return false;
          return true;
        });
        if (!report.trackingAvailable) {
          console.log('Warning: upstream tracking metadata was unavailable; 0/0 does not prove branches are in sync.');
        }
        if (filtered.length === 0) {
          console.log('No branches matched. Note: stale does not mean safe to delete.');
          return;
        }
        console.log(`BRANCH\tREPOSITORY\tLAST COMMIT\tSTALE\tUNMERGED\tPR\tUPSTREAM\tAHEAD/BEHIND`);
        for (const branch of filtered.slice(0, 200)) {
          console.log([
            branch.name, branch.repository, branch.lastCommitAt || 'unknown',
            branch.stale ? 'yes (' + branch.staleReason + ')' : 'no', branch.unmerged ? 'yes' : 'no',
            branch.prNumber ? '#' + branch.prNumber + ' ' + (branch.prState || '') : '-',
            branch.upstream || '-',
            branch.ahead + '/' + branch.behind,
          ].join('\t'));
        }
        console.log('\n' + report.notes.join('\n'));
      });
    });

  program
    .command('commits')
    .description('Show indexed commits.')
    .option('--last <days>', 'Show commits from the last N days.', (value: string) => parseInt(value, 10))
    .option('--project <name>', 'Filter commits by project name or path.')
    .action(async (options: { last?: number; project?: string }) => {
      await withServices(async ({ store }) => {
        let repoId: string | undefined;
        if (options.project) {
          const needle = options.project.toLowerCase();
          const proj = store.listProjects().find((p) => p.name.toLowerCase() === needle || p.path.toLowerCase().includes(needle));
          if (proj) repoId = store.findRepositoryForPath(proj.path)?.id;
        }
        let commits = store.listCommits(repoId, 100);
        if (options.last && Number.isFinite(options.last)) {
          const cutoff = new Date(Date.now() - options.last * 86_400_000).toISOString();
          commits = commits.filter((commit) => String(commit.committed_at) >= cutoff);
        }
        if (commits.length === 0) {
          console.log('No commits found matching criteria. Run `dejavu init` or `dejavu sync`.');
          return;
        }
        console.log('COMMIT\t\tDATE\t\t\tMESSAGE');
        for (const commit of commits) {
          console.log(String(commit.hash).slice(0, 10) + '\t' + formatLocalTimestamp(new Date(String(commit.committed_at))) + '\t' + String(commit.message));
        }
      });
    });

  program
    .command('activity')
    .description('Show cross-project Git activity.')
    .action(async () => {
      await withServices(async ({ store }) => {
        const events = store.listEvents({ limit: 100 }).filter((event) => event.source === 'git');
        if (events.length === 0) {
          console.log('No Git activity recorded. Run `dejavu init` first.');
          return;
        }
        console.log('TIME\t\t\tTYPE\t\tBRANCH');
        for (const event of events) {
          console.log(formatLocalTimestamp(new Date(String(event.occurred_at))) + '\t' + String(event.type).padEnd(16) + '\t' + String(event.branch || ''));
        }
      });
    });
}
