import { Command } from 'commander';
import { writeFileSync } from 'fs';
import { withServices } from '../../services/context.js';
import { buildReportData, renderReport, type ReportFormat } from '../../services/reports.js';

const FORMATS: ReportFormat[] = ['markdown', 'json', 'csv'];

export function registerReportCommand(program: Command): void {
  program
    .command('report')
    .description('Generate an exportable developer report (Markdown, JSON or CSV).')
    .option('--weekly', 'Use the current week.')
    .option('--monthly', 'Use the current month.')
    .option('--project <name>', 'Filter projects by name or path.')
    .option('--format <format>', 'markdown, json or csv (default: markdown).')
    .option('--output <path>', 'Write the report to a file instead of stdout.')
    .action(async (options: { weekly?: boolean; monthly?: boolean; project?: string; format?: string; output?: string }) => {
      await withServices(async (context) => {
        const format = (FORMATS.includes((options.format || 'markdown') as ReportFormat) ? options.format : 'markdown') as ReportFormat;
        const range = options.monthly ? 'month' : options.weekly ? 'week' : 'day';
        const data = buildReportData(context, { range, project: options.project });
        const rendered = renderReport(data, format);
        if (options.output) {
          writeFileSync(options.output, rendered, 'utf-8');
          console.log(`Report written to ${options.output} (${format}).`);
        } else {
          console.log(rendered);
        }
      });
    });
}
