import { Command } from 'commander';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { getAppDataDir, getDatabasePath } from '../../core/paths/paths.js';

export function registerExportCommand(program: Command): void {
  program
    .command('export')
    .description('Export local database to a JSON snapshot.')
    .option('--output <path>', 'Output file path.')
    .action(async (options: { output?: string }) => {
      const dbPath = getDatabasePath();
      if (!existsSync(dbPath)) {
        console.log('No local database found. Run `dejavu init` first.');
        return;
      }
      const output = options.output || join(getAppDataDir(), 'dejavu-export.json');
      mkdirSync(join(output, '..'), { recursive: true });
      const snapshot = {
        exportedAt: new Date().toISOString(),
        note: 'Local DEJAVU snapshot. Contains sensitive development history; store securely.',
        database: readFileSync(dbPath).toString('base64'),
      };
      writeFileSync(output, JSON.stringify(snapshot, null, 2), 'utf-8');
      console.log('Exported snapshot to ' + output);
    });
}
