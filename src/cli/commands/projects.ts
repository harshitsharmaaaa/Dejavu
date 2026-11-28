import { Command } from 'commander';
import { withStore } from './storeHelper.js';
import { formatLocalTimestamp } from '../../core/time/time.js';

export function registerProjectsCommand(program: Command): void {
  program
    .command('projects')
    .description('List discovered projects.')
    .option('--all', 'Show all projects.')
    .option('--search <query>', 'Filter projects by name.')
    .action(async (options: { all?: boolean; search?: string }) => {
      withStore((store) => {
        let rows = store.listProjects();
        if (options.search) {
          const needle = options.search.toLowerCase();
          rows = rows.filter((row) => row.name.toLowerCase().includes(needle) || row.path.toLowerCase().includes(needle));
        }
        if (rows.length === 0) {
          console.log('No projects discovered. Run `dejavu init` first.');
          return;
        }
        console.log('PROJECT\tPATH\tLAST ACTIVITY');
        for (const row of rows) {
          const last = row.last_activity_at
            ? formatLocalTimestamp(new Date(row.last_activity_at))
            : 'unknown';
          console.log(row.name + '\t' + row.path + '\t' + last);
        }
      });
    });

  program
    .command('project')
    .description('Show project detail.')
    .argument('<name>', 'Project name or path fragment.')
    .action(async (name: string) => {
      withStore((store) => {
        const needle = name.toLowerCase();
        const project = store.listProjects().find(
          (row) => row.name.toLowerCase() === needle || row.path.toLowerCase().includes(needle),
        );
        if (!project) {
          console.log('Project not found: ' + name);
          return;
        }
        console.log('PROJECT: ' + project.name);
        console.log('Path: ' + project.path);
        console.log('Last activity: ' + (project.last_activity_at || 'unknown'));
        const events = store.listEvents({ projectId: project.id, limit: 20 });
        console.log('Recent activity (' + events.length + ' events):');
        for (const event of events) {
          console.log('  ' + String(event.occurred_at) + '  ' + String(event.type) + '  ' + String(event.branch || ''));
        }
      });
    });
}
