import { Command } from 'commander';
import { withServices } from '../../services/context.js';
import { buildBriefing } from '../../services/briefing.js';
import { formatBriefing } from './briefing.js';
import { startOfLocalWeek as weekStart } from '../../services/time.js';

/** Kept for backwards compatibility with existing imports. */
export function startOfLocalWeek(date: Date = new Date()): Date {
  return weekStart(date);
}

export function registerWeekCommand(program: Command): void {
  program
    .command('week')
    .description('Show this week\'s developer briefing.')
    .option('--detailed', 'Include extended milestones and timeline.')
    .action(async (options: { detailed?: boolean }) => {
      await withServices(async (context) => {
        const briefing = buildBriefing(context, { range: 'week', detailed: options.detailed });
        console.log(formatBriefing(briefing, options));
      });
    });
}
