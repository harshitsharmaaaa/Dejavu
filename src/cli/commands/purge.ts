import { Command } from 'commander';
import { withStore } from './storeHelper.js';

export function registerPurgeCommand(program: Command): void {
  program
    .command('purge')
    .description('Purge collected activity data.')
    .option('--days <days>', 'Only purge events older than N days.', (value: string) => parseInt(value, 10))
    .action(async (options: { days?: number }) => {
      withStore((store) => {
        const olderThan = options.days && Number.isFinite(options.days)
          ? new Date(Date.now() - options.days * 86400000).toISOString()
          : null;
        store.purge(olderThan);
        console.log(olderThan ? 'Purged data older than ' + olderThan : 'Purged all collected activity data.');
      });
    });
}
