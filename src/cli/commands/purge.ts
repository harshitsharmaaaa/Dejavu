import { Command, InvalidArgumentError } from 'commander';
import { existsSync, mkdirSync, unlinkSync } from 'fs';
import { dirname } from 'path';
import { withServices } from '../../services/context.js';
import { databaseStats, runCleanup } from '../../services/database.js';
import { PURGE_TABLES } from '../../core/db/store.js';
import { getPlatformAdapter } from '../../platform/index.js';
import { withSpoolLockSync } from '../../shell/spoolLock.js';

/** Commander parser for --days: a positive integer is the only valid value. */
export function parsePurgeDays(value: string): number {
  if (!/^\d+$/.test(value)) {
    throw new InvalidArgumentError('Expected a positive integer number of days.');
  }
  const days = Number(value);
  if (!Number.isSafeInteger(days) || days <= 0) {
    throw new InvalidArgumentError('Expected a positive integer number of days.');
  }
  return days;
}

function clearSpool(): boolean {
  const { logPath } = getPlatformAdapter().shellPaths;
  if (!existsSync(logPath)) return false;
  try {
    unlinkSync(logPath);
    return true;
  } catch {
    return false;
  }
}

export function registerPurgeCommand(program: Command): void {
  program
    .command('purge')
    .description('Hard-purge collected activity data. Requires explicit confirmation.')
    .option('--days <days>', 'Only purge events older than N days.', parsePurgeDays)
    .option('--dry-run', 'Show what would be removed without deleting anything.')
    .option('--yes', 'Confirm the destructive purge.')
    .action(async (options: { days?: number; dryRun?: boolean; yes?: boolean }) => {
      await withServices(async (context) => {
        const stats = databaseStats(context);
        const olderThan = options.days === undefined
          ? null
          : new Date(Date.now() - options.days * 86_400_000).toISOString();
        if (!options.yes || options.dryRun) {
          console.log('PURGE PREVIEW — nothing will be deleted.');
          console.log('Scope: ' + (olderThan ? 'rows older than ' + olderThan : 'all collected activity, including the raw shell spool'));
          for (const table of PURGE_TABLES) {
            console.log(`  ${table}: ${stats.counts[table] ?? 0} row(s) would be removed`);
          }
          console.log('Preserved: projects, repositories, config and migration history.');
          console.log('Pass --yes to confirm. Prefer `dejavu cleanup --dry-run` for retention-based deletion.');
          return;
        }
        if (olderThan) {
          // Reuse the explicit cleanup path with an override window and no
          // preserved Git/PR data, as requested by the hard purge.
          const result = runCleanup(context, { confirm: true, olderThanDays: options.days, includeGit: true });
          for (const [table, count] of Object.entries(result.removed)) console.log(`  ${table}: ${count} row(s) removed`);
        } else {
          // Join the spool lock used by the hook helper, scrubber and
          // ingester so deletion and checkpoint clearing form one completion
          // boundary: a concurrent privacy scrub cannot rename a filtered copy
          // back after purge returns, and ingestion cannot repopulate between
          // table clearing and spool removal.
          const { logPath } = getPlatformAdapter().shellPaths;
          mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
          let spoolCleared = false;
          withSpoolLockSync(logPath, () => {
            context.store.purge(null);
            spoolCleared = clearSpool();
            context.store.resetIngestionCheckpointsForFile(logPath);
          });
          console.log('Collected activity purged explicitly: ' + PURGE_TABLES.join(', ') + '.');
          console.log(spoolCleared ? 'Raw shell spool removed.' : 'Raw shell spool was absent or could not be removed.');
          console.log('Preserved: projects, repositories, config and migration history.');
        }
      });
    });
}
