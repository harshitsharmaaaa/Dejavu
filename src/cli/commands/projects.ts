import { Command } from 'commander';
import { withServices } from '../../services/context.js';
import { buildProjectContext, buildProjectHistory, resolveProject } from '../../services/projects.js';
import {
  classifyAllProjects, classifyProject, formatProjectState, getProjectStateHistory, recordProjectState,
  type LifecycleState,
} from '../../services/lifecycle.js';
import { formatLocalTimestamp } from '../../core/time/time.js';

export function registerProjectsCommand(program: Command): void {
  program
    .command('projects')
    .description('List discovered projects.')
    .option('--search <query>', 'Filter projects by name.')
    .option('--attention', 'Prioritize projects with evidence-based attention signals and show lifecycle state.')
    .action(async (options: { search?: string; attention?: boolean }) => {
      await withServices(async (context) => {
        let rows = context.store.listProjects();
        if (options.search) {
          const needle = options.search.toLowerCase();
          rows = rows.filter((row) => row.name.toLowerCase().includes(needle) || row.path.toLowerCase().includes(needle));
        }
        if (rows.length === 0) {
          console.log('No projects discovered. Run `dejavu init` first.');
          return;
        }
        if (options.attention) {
          const priority: Record<LifecycleState, number> = { waiting: 0, active: 1, paused: 2, dormant: 3, unknown: 4 };
          const selectedIds = new Set(rows.map((row) => row.id));
          const states = classifyAllProjects(context, { now: context.now })
            .filter((report) => selectedIds.has(report.project.id))
            .sort((a, b) => priority[a.state] - priority[b.state] || b.classifiedAt.localeCompare(a.classifiedAt));
          console.log('PROJECT\tSTATE\tLAST ACTIVITY\tCONFIDENCE\tREASON');
          for (const item of states) {
            const last = item.project.lastActivityAt ? formatLocalTimestamp(new Date(item.project.lastActivityAt)) : 'unknown';
            console.log(`${item.project.name}\t${item.state}\t${last}\t${item.confidence}\t${item.reason}`);
          }
          return;
        }
        console.log('PROJECT\tPATH\tLAST ACTIVITY');
        for (const row of rows) {
          const last = row.last_activity_at ? formatLocalTimestamp(new Date(row.last_activity_at)) : 'unknown';
          console.log(row.name + '\t' + row.path + '\t' + last);
        }
      });
    });

  program
    .command('project')
    .description('Show project context, history, sessions, PRs or timeline.')
    .argument('<name>', 'Project name or path fragment.')
    .option('--history', 'Show project history, milestones and recorded lifecycle state changes.')
    .option('--state', 'Show the evidence-based lifecycle state and why it was selected.')
    .option('--sessions', 'Show sessions associated with the project.')
    .option('--prs', 'Show pull requests associated with the project.')
    .option('--timeline', 'Show the full project activity timeline.')
    .action(async (name: string, options: { history?: boolean; state?: boolean; sessions?: boolean; prs?: boolean; timeline?: boolean }) => {
      await withServices(async (context) => {
        const resolution = resolveProject(context, name);
        if (!resolution.selected) {
          console.log(resolution.reason);
          for (const match of resolution.matches) console.log(`  ${match.name}\t${match.path}`);
          return;
        }
        const project = resolution.selected;
        const data = buildProjectContext(context, project);
        console.log(`PROJECT: ${data.identity.name}`);
        console.log(`Path: ${data.identity.path}`);
        console.log(`Repository: ${data.identity.repository || 'unavailable'}`);
        console.log(`Remote: ${data.identity.remoteUrl || 'unavailable'}`);
        console.log(`Last observed activity: ${data.identity.lastObservedActivity || 'not observed'}`);
        console.log(`Observed branch: ${data.git.branch || 'not observed'} (${data.git.branchSource})`);
        console.log(`Working tree: ${data.git.workingTreeStatus}`);
        console.log(`Sync status: ${data.syncStatus.lastSyncAt || 'never synchronized'}`);

        if (options.state) {
          const report = classifyProject(context, project, { now: context.now });
          recordProjectState(context, report);
          console.log('\n' + formatProjectState(report));
        }

        if (options.history || options.timeline) {
          const history = buildProjectHistory(context, project);
          console.log('\nMILESTONES');
          if (history.milestones.length === 0) console.log('  No artificial milestones created from unavailable data.');
          else for (const milestone of history.milestones) console.log(`  ${milestone.at}  ${milestone.kind}  ${milestone.label} — ${milestone.detail}`);
          const states = getProjectStateHistory(context, project.id, 30);
          console.log('\nRECORDED LIFECYCLE STATES');
          if (states.length === 0) console.log('  No state observations recorded yet; run `dejavu project <name> --state` to record one.');
          else for (const item of states) {
            console.log(`  ${item.createdAt}  ${item.state}  ${item.reason}`);
            for (const evidence of item.evidence.slice(0, 5)) console.log(`    ${evidence.at}  ${evidence.source}  ${evidence.detail}`);
          }
        }
        if (options.timeline) {
          const history = buildProjectHistory(context, project);
          console.log('\nTIMELINE');
          if (history.timeline.length === 0) console.log('  No observed activity events.');
          else for (const item of history.timeline) console.log(`  ${item.at}  ${item.type}  ${item.detail} (${item.association}/${item.confidence.toFixed(2)})`);
        }
        if (options.sessions) {
          console.log('\nSESSIONS');
          if (data.sessions.length === 0) console.log('  No observed sessions.');
          else for (const session of data.sessions) console.log(`  ${session.id}\t${session.startedAt}\t${session.endedAt || 'active'}\t${session.commands} commands`);
        }
        if (options.prs) {
          console.log('\nASSOCIATED PULL REQUESTS');
          if (data.prs.length === 0) console.log('  No associated PRs observed.');
          else for (const pr of data.prs) console.log(`  #${pr.number}\t${pr.state}\t${pr.branch || 'no branch'}\t${pr.title}`);
        }
        if (!options.history && !options.sessions && !options.prs && !options.timeline) {
          console.log('\nRECENT ACTIVITY');
          if (data.recentActivity.length === 0) console.log('  No observed activity.');
          else for (const item of data.recentActivity.slice(0, 20)) console.log(`  ${item.at}  ${item.type}  ${item.detail}`);
        }
      });
    });
}
