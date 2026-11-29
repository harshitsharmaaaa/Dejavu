import { Command } from 'commander';
import { withServices } from '../../services/context.js';
import { buildBriefing } from '../../services/briefing.js';
import { formatBriefing } from './briefing.js';
import { startOfLocalDay as dayStart } from '../../services/time.js';

/** Kept for backwards compatibility with existing imports. */
export function startOfLocalDay(date: Date = new Date()): Date {
  return dayStart(date);
}

export function registerTodayCommand(program: Command): void {
  program
    .command('today')
    .description('Show today\'s developer briefing.')
    .option('--detailed', 'Include extended milestones and timeline.')
    .action(async (options: { detailed?: boolean }) => {
      await withServices(async (context) => {
        const briefing = buildBriefing(context, { range: 'day', detailed: options.detailed });
        console.log(formatBriefing(briefing, options));
      });
    });
}
