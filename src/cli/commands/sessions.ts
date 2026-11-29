import { Command } from 'commander';
import { withServices } from '../../services/context.js';
import { buildSessionDetail, buildSessionsReport } from '../../services/sessions.js';

function formatDetail(detail: ReturnType<typeof buildSessionDetail>): string {
  if (!detail) return 'Session not found in local data.';
  const lines: string[] = [];
  lines.push(`SESSION ${detail.id}`);
  lines.push(`  Shell:     ${detail.shell}`);
  lines.push(`  Started:   ${detail.startedAt}`);
  lines.push(`  Ended:     ${detail.endedAt || 'not observed'}`);
  lines.push(`  Boundary:  ${detail.boundary}`);
  lines.push(`  Duration:  ${detail.duration.label}`);
  lines.push(`  Project:   ${detail.project || 'unavailable'}`);
  lines.push(`  Repository:${detail.repository ? ' ' + detail.repository : ' unavailable'}`);
  lines.push(`  Branch:    ${detail.branch || 'unavailable'}`);
  lines.push(`  Commands:  ${detail.commands.length} · Commits: ${detail.commits.length} · Files: ${detail.files.length} · PRs: ${detail.prs.length}`);
  if (detail.prs.length > 0) lines.push('  PR refs:   ' + detail.prs.map((pr) => '#' + pr.number + ' (' + pr.state + ')').join(', '));
  lines.push('');
  lines.push('CHRONOLOGICAL TIMELINE');
  if (detail.timeline.length === 0) lines.push('  No observed events in this session.');
  else for (const item of detail.timeline) lines.push(`  ${item.at}  ${item.kind}  ${item.label} — ${item.detail} (${item.association}/${item.confidence.toFixed(2)})`);
  lines.push('');
  lines.push('NOTES');
  for (const note of detail.notes) lines.push('  - ' + note);
  return lines.join('\n');
}

export function registerSessionsCommand(program: Command): void {
  program
    .command('sessions')
    .description('List reconstructed terminal sessions.')
    .option('--today', 'Only sessions observed today.')
    .option('--project <name>', 'Only sessions associated with a project.')
    .option('--detailed', 'Show all matching sessions.')
    .action(async (options: { today?: boolean; project?: string; detailed?: boolean }) => {
      await withServices(async (context) => {
        const report = buildSessionsReport(context, options);
        if (report.sessions.length === 0) {
          console.log('No sessions found. Enable tracking with `dejavu shell enable` or import history with `dejavu init`.');
          return;
        }
        console.log('ID\tSTARTED\tENDED\tBOUNDARY\tDURATION\tPROJECT\tBRANCH\tCOMMANDS\tCOMMITS\tFILES');
        for (const session of report.sessions.slice(0, options.detailed ? 200 : 30)) {
          console.log([
            session.id, session.startedAt, session.endedAt || '-', session.boundary,
            session.duration.label, session.project || '-', session.branch || '-',
            String(session.commands), String(session.commits), String(session.files),
          ].join('\t'));
        }
        console.log('\n' + report.notes.join('\n'));
      });
    });

  program
    .command('session')
    .description('Inspect a single session and its chronological timeline.')
    .argument('[id]', 'Session id, or "last" for the most recent session.')
    .action(async (id: string | undefined) => {
      await withServices(async (context) => {
        let target = id;
        if (!target || target === 'last') {
          target = (context.store.listSessions(1)[0] as Record<string, unknown> | undefined)?.id as string | undefined;
        }
        if (!target) {
          console.log('No sessions available. Enable tracking with `dejavu shell enable`.');
          return;
        }
        console.log(formatDetail(buildSessionDetail(context, target)));
      });
    });
}
