import { Command } from 'commander';
import { withServices } from '../../services/context.js';
import { resolveProject } from '../../services/projects.js';
import { buildHandoff, formatHandoff, persistHandoff } from '../../services/handoff.js';

async function printHandoff(query: string | undefined, noStore: boolean): Promise<void> {
  await withServices(async (context) => {
    // Resolve first so an empty database or an ambiguous name is reported
    // explicitly instead of selecting an unsupported project silently.
    const resolution = resolveProject(context, query);
    if (!resolution.selected) {
      console.log(resolution.reason);
      for (const match of resolution.matches) console.log(`  ${match.name}\t${match.path}`);
      if (resolution.matches.length === 0) {
        console.log('Run `dejavu init` to discover projects, or `dejavu projects` to list known projects.');
      }
      return;
    }
    const report = await buildHandoff(context, query);
    const text = formatHandoff(report);
    console.log(text);
    if (!noStore && report.snapshot) {
      const id = persistHandoff(context, report);
      console.log(`\nHandoff saved locally: ${id}`);
    }
  });
}

export function registerHandoffCommand(program: Command): void {
  program
    .command('handoff')
    .description('Reconstruct a contextual handoff for the current or requested project.')
    .argument('[project]', 'Project name, path fragment, or omitted for the last active project.')
    .option('--project <name>', 'Explicit project name.')
    .option('--no-store', 'Display the handoff without persisting it.')
    .action(async (project: string | undefined, options: { project?: string; store?: boolean }) => {
      await printHandoff(options.project || project, options.store === false);
    });
}
