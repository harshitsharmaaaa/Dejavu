import { Command } from 'commander';
import { withServices } from '../../services/context.js';
import { buildContributions } from '../../services/contributions.js';

export function registerContributionsCommand(program: Command): void {
  program
    .command('contributions')
    .description('Show contribution intelligence from observed GitHub and local Git data.')
    .option('--year <year>', 'Select a calendar year.', (value: string) => parseInt(value, 10))
    .option('--repo <repository>', 'Filter by repository name.')
    .option('--weekly', 'Bucket the timeline by week.')
    .option('--definitions', 'Print the exact metric definitions.')
    .action(async (options: { year?: number; repo?: string; weekly?: boolean; definitions?: boolean }) => {
      await withServices(async (context) => {
        const report = buildContributions(context, options);
        console.log(`DEJAVU CONTRIBUTIONS — ${report.from} → ${report.to}${report.year ? ' (year ' + report.year + ')' : ''}`);
        console.log(`  PRs opened: ${report.overview.prsOpened} · merged: ${report.overview.prsMerged} · closed: ${report.overview.prsClosed}`);
        console.log(`  Reviews submitted: ${report.overview.reviews} · review comments: ${report.overview.reviewComments === null ? 'unavailable' : report.overview.reviewComments}`);
        console.log(`  Local commits: ${report.overview.commits} · repositories: ${report.overview.repositories}`);
        console.log('\nREPOSITORY BREAKDOWN');
        if (report.byRepository.length === 0) console.log('  No observed contributions in this period.');
        else for (const repo of report.byRepository.slice(0, 50)) {
          console.log(`  ${repo.repository}\topened ${repo.prsOpened}\tmerged ${repo.prsMerged}\treviews ${repo.reviews}\tlocal commits ${repo.commits}`);
        }
        console.log('\nTIMELINE');
        if (report.timeline.length === 0) console.log('  No observed contribution activity.');
        else for (const bucket of report.timeline.slice(0, 100)) {
          console.log(`  ${bucket.key}\tPR+${bucket.prsOpened}\tPR~${bucket.prsMerged}\treviews ${bucket.reviews}\tcommits ${bucket.commits}\ttotal ${bucket.total}`);
        }
        if (!report.weekly && report.heatmap.length > 0) {
          console.log('\nHEATMAP DATA (observed activity only)');
          for (const cell of report.heatmap.slice(0, 100)) console.log(`  ${cell.date}\t${cell.count}`);
        }
        if (options.definitions) {
          console.log('\nDEFINITIONS');
          for (const definition of report.definitions) console.log(`  ${definition.metric} [${definition.source}]: ${definition.definition}`);
        }
        console.log('\n' + report.notes.join('\n'));
      });
    });
}
