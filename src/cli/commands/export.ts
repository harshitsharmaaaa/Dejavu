import { Command } from 'commander';
import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { withServices } from '../../services/context.js';
import { buildReportData, renderReport, type ReportFormat } from '../../services/reports.js';
import { backupDatabase } from '../../services/database.js';
import { getAppDataDir } from '../../core/paths/paths.js';

const FORMATS: ReportFormat[] = ['markdown', 'json', 'csv'];

export function registerExportCommand(program: Command): void {
  program
    .command('export')
    .description('Export a redacted report, or a WAL-safe database backup.')
    .option('--format <format>', 'markdown, json or csv (default: markdown).')
    .option('--output <path>', 'Output file path.')
    .option('--weekly', 'Use the current week for reports.')
    .option('--backup', 'Create a WAL-safe database backup with metadata instead of a report.')
    .action(async (options: { format?: string; output?: string; weekly?: boolean; backup?: boolean }) => {
      await withServices(async (context) => {
        if (options.backup) {
          const output = options.output || join(getAppDataDir(), 'backups', `dejavu-${Date.now()}.db`);
          mkdirSync(join(output, '..'), { recursive: true });
          const result = await backupDatabase(context.db, output, context);
          console.log(`Backup: ${result.databasePath}`);
          console.log(`Metadata: ${result.metadataPath}`);
          console.log('Use `dejavu restore <file>` to validate and restore it.');
          return;
        }
        const format = (FORMATS.includes((options.format || 'markdown') as ReportFormat) ? options.format : 'markdown') as ReportFormat;
        const output = options.output || join(getAppDataDir(), 'exports', `dejavu-report-${Date.now()}.${format === 'markdown' ? 'md' : format}`);
        mkdirSync(join(output, '..'), { recursive: true });
        const data = buildReportData(context, { range: options.weekly ? 'week' : 'day' });
        writeFileSync(output, renderReport(data, format), 'utf-8');
        console.log(`Export written to ${output} (${format}, redacted).`);
      });
    });
}
