import { Command } from 'commander';
import { join } from 'path';
import { mkdirSync } from 'fs';
import { withServices } from '../../services/context.js';
import {
  backupDatabase, checkIntegrity, databaseStats, optimizeDatabase,
  restoreBackup, retentionDryRun, runCleanup,
} from '../../services/database.js';
import { getAppDataDir, getDatabasePath } from '../../core/paths/paths.js';

export function registerDatabaseCommands(program: Command): void {
  program
    .command('cleanup')
    .description('Apply retention rules explicitly, or preview with --dry-run.')
    .option('--dry-run', 'Preview deletions without deleting anything.')
    .option('--confirm', 'Explicitly apply the cleanup.')
    .option('--days <days>', 'Override the retention window for this run.', (value: string) => parseInt(value, 10))
    .option('--include-git', 'Also remove old Git/PR data (not recommended by default).')
    .action(async (options: { dryRun?: boolean; confirm?: boolean; days?: number; includeGit?: boolean }) => {
      await withServices(async (context) => {
        if (options.dryRun || !options.confirm) {
          const plan = retentionDryRun(context, undefined, {
            olderThanDays: options.days, includeGit: options.includeGit,
          });
          console.log('CLEANUP DRY RUN — nothing will be deleted.');
          console.log(`Boundary: ${plan.boundary}`);
          for (const [table, count] of Object.entries(plan.wouldRemove)) console.log(`  ${table}: ${count} row(s)`);
          console.log(`Estimated removable payload: ${plan.estimatedBytes} bytes`);
          console.log('Preserved by default: ' + plan.preserved.join(', '));
          console.log('Pass --confirm to apply, --include-git to also remove old Git/PR rows.');
          return;
        }
        const result = runCleanup(context, {
          confirm: true, olderThanDays: options.days, includeGit: options.includeGit,
        });
        console.log(result.reason);
        for (const [table, count] of Object.entries(result.removed)) console.log(`  ${table}: ${count} row(s) removed`);
      });
    });

  const dbCommand = program
    .command('db')
    .description('Database statistics and maintenance commands.')
    .action(async () => {
      await withServices(async (context) => {
        const stats = databaseStats(context);
        console.log(`DATABASE: ${stats.dbPath}`);
        console.log(`Size: ${stats.sizeBytes} bytes · WAL: ${stats.walBytes} bytes`);
      });
    });

  dbCommand
    .command('stats')
    .description('Show database size, table counts, indexes and retention settings.')
    .action(async () => {
      await withServices(async (context) => {
        const stats = databaseStats(context);
        console.log(`DATABASE: ${stats.dbPath}`);
        console.log(`Size: ${stats.sizeBytes} bytes · WAL: ${stats.walBytes} bytes · journal_mode: ${stats.journalMode}`);
        console.log('\nTABLE COUNTS');
        for (const [table, count] of Object.entries(stats.counts)) console.log(`  ${table.padEnd(24)} ${count}`);
        console.log('\nINDEXES (' + stats.indexes.length + ')');
        for (const index of stats.indexes) console.log('  ' + index);
        console.log('\nRETENTION');
        for (const [key, value] of Object.entries(stats.retention)) console.log(`  ${key}: ${value === null ? 'forever' : value + ' days'}`);
        console.log('\nMIGRATIONS');
        for (const migration of stats.migrations) console.log('  ' + migration);
      });
    });

  dbCommand
    .command('optimize')
    .description('Run safe SQLite maintenance (checkpoint + ANALYZE).')
    .action(async () => {
      await withServices(async (context) => {
        for (const message of optimizeDatabase(context)) console.log(message);
      });
    });

  dbCommand
    .command('integrity')
    .description('Run SQLite integrity checks.')
    .action(async () => {
      await withServices(async (context) => {
        const result = checkIntegrity(context);
        console.log('quick_check: ' + result.quick);
        console.log('integrity_check: ' + result.full);
        console.log(result.ok ? 'Database integrity: OK.' : 'Database integrity: FAILED.');
      });
    });

  program
    .command('backup')
    .description('Create a WAL-safe database backup with validation metadata.')
    .option('--output <path>', 'Backup database path.')
    .action(async (options: { output?: string }) => {
      await withServices(async (context) => {
        const output = options.output || join(getAppDataDir(), 'backups', `dejavu-${Date.now()}.db`);
        mkdirSync(join(output, '..'), { recursive: true });
        const result = await backupDatabase(context.db, output, context);
        console.log('Backup database: ' + result.databasePath);
        console.log('Backup metadata: ' + result.metadataPath);
        console.log(`Schema version: ${result.envelope.schemaVersion} · sha256: ${result.envelope.sha256.slice(0, 16)}…`);
        console.log('Integrity: ' + result.envelope.integrity);
      });
    });

  program
    .command('restore')
    .description('Validate and restore a backup. Requires explicit --yes to replace the database.')
    .argument('<backup-file>', 'Path to the backup database file.')
    .option('--yes', 'Confirm replacing the current database.')
    .action(async (backupFile: string, options: { yes?: boolean }) => {
      const result = restoreBackup(backupFile, getDatabasePath(), Boolean(options.yes));
      for (const reason of result.reasons) console.log(reason);
      if (result.safetyBackupPath) console.log('Previous database saved to: ' + result.safetyBackupPath);
      console.log(result.applied ? 'Restore completed.' : 'Database was not modified.');
    });
}
