import { Command } from 'commander';
import { withStore } from './storeHelper.js';
import { formatLocalTimestamp } from '../../core/time/time.js';

export function registerTimelineCommand(program: Command): void {
  program
    .command('timeline')
    .description('Show chronological development events across terminal, Git, GitHub, and filesystem.')
    .option('--from <date>', 'Filter events from date (UTC ISO or YYYY-MM-DD).')
    .option('--to <date>', 'Filter events to date (UTC ISO or YYYY-MM-DD).')
    .option('--project <name>', 'Filter by project name or ID.')
    .option('--branch <name>', 'Filter by branch.')
    .option('--type <type>', 'Filter by event type (e.g. command, branch_observed, pr_review, file_modified).')
    .option('--session <id>', 'Filter by session ID.')
    .option('--pr <number>', 'Filter by pull request number.')
    .action(async (options: Record<string, string>) => {
      await withStore((store) => {
        let projectIdFilter: string | undefined = undefined;
        if (options.project) {
          const needle = options.project.toLowerCase();
          const found = store.listProjects().find((p) => p.name.toLowerCase() === needle || p.id === options.project);
          projectIdFilter = found ? found.id : options.project;
        }

        const events = store.listEvents({
          from: options.from,
          to: options.to,
          projectId: projectIdFilter,
          branch: options.branch,
          sessionId: options.session,
          type: options.type,
          prId: options.pr,
          limit: 300,
        });

        if (events.length === 0) {
          console.log('No activity events found matching criteria. Run `dejavu init` or `dejavu sync`.');
          return;
        }

        const projectMap = new Map<string, string>();
        for (const p of store.listProjects()) {
          projectMap.set(p.id, p.name);
        }

        console.log('TIME\t\t\tTYPE\t\tPROJECT\t\tSOURCE\tDETAIL');
        for (const event of events) {
          const when = formatLocalTimestamp(new Date(String(event.occurred_at)));
          const projName = event.project_id ? (projectMap.get(String(event.project_id)) || 'project') : '-';
          const typeStr = String(event.type);
          const sourceStr = String(event.source);
          const detail = event.branch ? `branch: ${event.branch}` : event.pr_id ? `PR #${event.pr_id}` : '';

          console.log(`${when}\t${typeStr.padEnd(16)}\t${projName.padEnd(14)}\t${sourceStr.padEnd(10)}\t${detail}`);
        }
      });
    });
}
