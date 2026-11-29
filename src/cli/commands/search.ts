import { Command } from 'commander';
import { withServices } from '../../services/context.js';
import { parseSearchQuery, unifiedSearch } from '../../services/search.js';
import { formatLocalTimestamp } from '../../core/time/time.js';

export function registerSearchCommand(program: Command): void {
  program
    .command('search')
    .description('Search projects, commands, sessions, branches, commits, PRs, reviews, files and events.')
    // Structured filters are parsed by parseSearchQuery, not by Commander.
    .allowUnknownOption()
    .argument('<terms...>', 'Search terms and optional filters: --project --repo --type --after --before --branch --session --pr --limit')
    .action(async (terms: string[]) => {
      await withServices(async (context) => {
        const parsed = parseSearchQuery(terms);
        const results = unifiedSearch(context, parsed);
        if (parsed.unknown.length > 0) console.log('Ignored unknown flags: ' + parsed.unknown.join(', '));
        if (results.length === 0) {
          console.log('No results. Try broader terms or remove filters.');
          return;
        }
        console.log(`RESULTS (${results.length})`);
        for (const result of results) {
          const when = result.timestamp ? formatLocalTimestamp(new Date(result.timestamp)) : 'not time-bound';
          console.log([
            when, result.category, result.title, result.subtitle, result.context,
            result.projectName || '-', result.repositoryName || '-',
            result.association || '-', result.confidence === null ? '-' : result.confidence.toFixed(2),
          ].join('\t'));
        }
      });
    });
}
