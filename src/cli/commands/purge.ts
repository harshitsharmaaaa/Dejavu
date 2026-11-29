import { Command } from 'commander';
import { withServices } from '../../services/context.js';
import { databaseStats, runCleanup } from '../../services/database.js';

export function registerPurgeCommand(program: Command): void {
  program
    .command('purge')
    .description('Hard-purge collected activity data. Requires explicit confirmation.')
    .option('--days <days>', 'Only purge events older than N days.', (value: string) => parseInt(value, 10))
    .option('--dry-run', 'Show what would be removed without deleting anything.')
    .option('--yes', 'Confirm the destructive purge.')
    .action(async (options: { days?: number; dryRun?: boolean; yes?: boolean }) => {
      await withServices(async (context) => {
        const stats = databaseStats(context);
        const olderThan = options.days && Number.isFinite(options.days)
          ? new Date(Date.now() - options.days * 86_400_000).toISOString()
          : null;
        if (!options.yes || options.dryRun) {
          console.log('PURGE PREVIEW — nothing will be deleted.');
          console.log('Scope: ' + (olderThan ? 'rows older than ' + olderThan : 'all activity data'));
          for (const table of ['terminal_commands', 'activity_events', 'file_events', 'commits', 'pull_requests', 'reviews', 'check_runs', 'sessions']) {
            console.log(`  ${table}: ${stats.counts[table]} row(s) would be removed`);
          }
          console.log('Pass --yes to confirm. Prefer `dejavu cleanup --dry-run` for retention-based deletion.');
          return;
        }
        if (olderThan) {
          // Reuse the explicit cleanup path with an override window and no
          // preserved Git/PR data, as requested by the hard purge.
          const result = runCleanup(context, { confirm: true, olderThanDays: options.days, includeGit: true });
          for (const [table, count] of Object.entries(result.removed)) console.log(`  ${table}: ${count} row(s) removed`);
        } else {
          context.store.purge(null);
          console.log('All collected activity data was purged explicitly.');
        }
      });
    });
}
