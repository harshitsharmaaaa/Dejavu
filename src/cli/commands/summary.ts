import { Command } from 'commander';
import { withServices } from '../../services/context.js';
import { buildBriefing } from '../../services/briefing.js';
import { formatBriefing } from './briefing.js';

export function registerSummaryCommand(program: Command): void {
  program
    .command('summary')
    .description('Show a concise development summary (use --weekly for the full week).')
    .option('--weekly', 'Summarize the current local week.')
    .option('--detailed', 'Include extended milestones and timeline.')
    .action(async (options: { weekly?: boolean; detailed?: boolean }) => {
      await withServices(async (context) => {
        const briefing = buildBriefing(context, { range: options.weekly ? 'week' : 'day', detailed: options.detailed });
        console.log(formatBriefing(briefing, options));
      });
    });
}
