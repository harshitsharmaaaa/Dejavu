import { Command } from 'commander';
import { withStore } from './storeHelper.js';
import { formatLocalTimestamp } from '../../core/time/time.js';

export function registerSearchCommand(program: Command): void {
  program
    .command('search')
    .description('Search local development history.')
    .argument('<query>', 'Search query.')
    .action(async (query: string) => {
      withStore((store) => {
        const results = store.search(query);
        if (results.length === 0) {
          console.log('No results for: ' + query);
          return;
        }
        console.log('RESULTS FOR: ' + query);
        for (const row of results) {
          console.log(
            formatLocalTimestamp(new Date(String(row.occurred_at))) + '\t' +
            String(row.type) + '\t' + String(row.branch || '') + '\t' +
            String(row.source) + ' (' + String(row.association) + '/' + Number(row.confidence).toFixed(2) + ')',
          );
        }
      });
    });
}
