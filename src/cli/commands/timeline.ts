import { Command } from 'commander';
import { withStore } from './storeHelper.js';
import { formatLocalTimestamp } from '../../core/time/time.js';

export function registerTimelineCommand(program: Command): void {
  program
    .command('timeline')
    .description('Show chronological development events.')
    .option('--from <date>', 'Filter events from date (UTC ISO).')
    .option('--to <date>', 'Filter events to date (UTC ISO).')
    .option('--project <name>', 'Filter by project.')
    .option('--branch <name>', 'Filter by branch.')
    .option('--type <type>', 'Filter by event type.')
    .option('--session <id>', 'Filter by session id.')
    .option('--pr <number>', 'Filter by pull request number.')
    .action(async (options: Record<string, string>) => {
      withStore((store) => {
        const events = store.listEvents({
          from: options.from,
          to: options.to,
          branch: options.branch,
          sessionId: options.session,
          type: options.type,
          prId: options.pr,
          limit: 300,
        });
        const filtered = options.project
          ? events.filter((event) => String(event.project_id || '') === options.project)
          : events;
        if (filtered.length === 0) {
          console.log('No activity events found. Run `dejavu init` first.');
          return;
        }
        for (const event of filtered) {
          const when = formatLocalTimestamp(new Date(String(event.occurred_at)));
          const association = String(event.association || 'none');
          const confidence = Number(event.confidence || 0).toFixed(2);
          console.log(
            when + '\t' + String(event.type) + '\t' + String(event.branch || '') +
            '\t' + String(event.source) + ' (' + association + '/' + confidence + ')',
          );
        }
      });
    });
}
