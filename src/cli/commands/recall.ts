import { Command } from 'commander';
import { withServices } from '../../services/context.js';
import { buildRecall } from '../../services/recall.js';
import { resolveProject } from '../../services/projects.js';
import { runResumeAction, type ResumeActionKind } from '../../services/resume.js';

/** Commander maps --no-fresh to `fresh: false`; accept both shapes. */
export function shouldCollectFresh(options: { fresh?: boolean; noFresh?: boolean }): boolean {
  return options.fresh !== false && options.noFresh !== true;
}

const ACTION_KINDS: ResumeActionKind[] = [
  'open-directory', 'open-terminal', 'open-vscode', 'open-repository',
  'open-pr', 'copy-path', 'copy-command',
];

function formatRecall(report: ReturnType<typeof buildRecall>, detailed: boolean): string {
  const lines: string[] = [];
  lines.push(`DEJAVU RECALL — ${report.project.name}`);
  lines.push(`Resolution: ${report.resolutionReason}`);
  lines.push('');
  lines.push('IDENTITY');
  lines.push(`  Name:       ${report.identity.name}`);
  lines.push(`  Directory:  ${report.identity.path}`);
  lines.push(`  Repository: ${report.identity.repository || 'unavailable'}`);
  lines.push(`  Remote:     ${report.identity.remoteUrl || 'unavailable'}`);
  lines.push(`  Last active:${report.identity.lastObservedActivity ? ' ' + report.identity.lastObservedActivity : ' not observed'}`);
  lines.push('');
  lines.push('GIT CONTEXT');
  lines.push(`  Last observed branch: ${report.gitHistorical.branch || 'not observed'} (${report.gitHistorical.branchSource})`);
  lines.push(`  Last indexed commit:  ${report.gitHistorical.head || 'unavailable'}${report.gitHistorical.commitMessage ? ' — ' + report.gitHistorical.commitMessage : ''}`);
  lines.push(`  Working tree:         ${report.gitHistorical.workingTreeStatus}`);
  lines.push(`  Fresh observation:    ${report.gitFresh.observed ? 'yes' : 'no'} — ${report.gitFresh.reason}`);
  lines.push('');
  lines.push('LAST SESSION');
  if (!report.lastSession) lines.push('  No observed session for this project.');
  else {
    lines.push(`  Session:  ${report.lastSession.id}`);
    lines.push(`  Started:  ${report.lastSession.startedAt}`);
    lines.push(`  Duration: ${report.lastSession.duration.label}`);
    lines.push(`  Commands: ${report.lastSession.commands.length}`);
    lines.push(`  Branch:   ${report.lastSession.branch || 'not observed'}`);
    lines.push(`  Commits:  ${report.lastSession.commits.length} · Files: ${report.lastSession.files.length}`);
    if (detailed) for (const command of report.lastSession.commands.slice(0, 30)) lines.push(`    ${command.at}  ${command.command}`);
  }
  lines.push('');
  lines.push(`RECENT ACTIVITY (${report.recentActivity.length} events)`);
  for (const item of report.recentActivity.slice(0, detailed ? 60 : 12)) {
    lines.push(`  ${item.at}  ${item.type}  ${item.detail}  (${item.association}/${item.confidence.toFixed(2)})`);
  }
  lines.push('');
  lines.push('OUTSTANDING SIGNALS');
  if (report.outstanding.length === 0) lines.push('  No supported outstanding signals from available data.');
  else for (const item of report.outstanding.slice(0, detailed ? 50 : 12)) {
    lines.push(`  [${item.priority.toUpperCase()}] ${item.title} — ${item.detail} (${item.freshnessLabel})`);
  }
  lines.push('');
  lines.push('PROVENANCE');
  for (const section of ['historical', 'fresh', 'inferred', 'unavailable'] as const) {
    lines.push(`  ${section.toUpperCase()}:`);
    const items = report.sections[section];
    if (items.length === 0) lines.push('    (none)');
    else for (const item of items) lines.push('    - ' + item);
  }
  lines.push('');
  lines.push('SAFE RESUME OPTIONS');
  lines.push(`  Suggested command: ${report.resume.suggestedCommand}`);
  lines.push(`  ${report.resume.note}`);
  return lines.join('\n');
}

async function printRecall(query: string | undefined, options: { detailed?: boolean; noFresh?: boolean }): Promise<void> {
  await withServices(async (context) => {
    const resolution = resolveProject(context, query);
    if (!resolution.selected) {
      console.log(resolution.reason);
      if (resolution.matches.length > 0) {
        console.log('\nMatching projects (choose one explicitly):');
        for (const match of resolution.matches) console.log(`  ${match.name}\t${match.path}`);
      } else {
        console.log('Run `dejavu init` to discover projects, or `dejavu projects` to list known projects.');
      }
      return;
    }
    console.log(formatRecall(buildRecall(context, query, { collectFresh: !options.noFresh }), Boolean(options.detailed)));
  });
}

export function registerRecallCommand(program: Command): void {
  program
    .command('recall')
    .description('Reconstruct the last known context of a project.')
    .argument('[project]', 'Project name, path fragment, or omitted for the last active project.')
    .option('--project <name>', 'Explicit project name.')
    .option('--last', 'Use the most recently active project.')
    // Commander maps --no-fresh to options.fresh = false (not options.noFresh).
    .option('--no-fresh', 'Do not perform a fresh read-only Git observation.')
    .option('--detailed', 'Show expanded sections.')
    .action(async (project: string | undefined, options: { project?: string; last?: boolean; fresh?: boolean; detailed?: boolean }) => {
      const query = options.project || (options.last ? undefined : project);
      await printRecall(query, { detailed: options.detailed, noFresh: !shouldCollectFresh(options) });
    });
}

export function registerResumeCommand(program: Command): void {
  program
    .command('resume')
    .description('Show a safe, explicit workflow to resume a project.')
    .argument('[project]', 'Project name, path fragment, or omitted for the last active project.')
    .option('--project <name>', 'Explicit project name.')
    .option('--last', 'Use the most recently active project.')
    .option('--action <kind>', 'Explicitly choose an action: ' + ACTION_KINDS.join(', '))
    .option('--yes', 'Confirm launching the chosen action.')
    .action(async (project: string | undefined, options: { project?: string; last?: boolean; action?: string; yes?: boolean }) => {
      await withServices(async (context) => {
        const query = options.project || (options.last ? undefined : project);
        const resolution = resolveProject(context, query);
        if (!resolution.selected) {
          console.log(resolution.reason);
          for (const match of resolution.matches) console.log(`  ${match.name}\t${match.path}`);
          return;
        }
        const report = buildRecall(context, query, { collectFresh: false });
        console.log(`RESUME — ${report.project.name}`);
        console.log(`  Path:   ${report.project.path}`);
        console.log(`  Branch: ${report.gitFresh.data?.branch || report.gitHistorical.branch || 'not observed'}`);
        console.log(`  Commit: ${report.gitHistorical.head || 'unavailable'}`);
        console.log(`  Recent activity: ${report.recentActivity.length} observed event(s)`);
        console.log(`  Outstanding signals: ${report.outstanding.length}`);
        console.log('\nACTIONS (explicit choice required):');
        for (const action of report.resume.actions) {
          console.log(`  ${action.kind.padEnd(16)} ${action.label}${action.available ? '' : '  [unavailable: ' + (action.reason || '') + ']'}`);
        }
        console.log('\nNo action is launched unless you pass --action <kind> --yes.');
        if (options.action) {
          if (!ACTION_KINDS.includes(options.action as ResumeActionKind)) {
            console.log('\nUnknown action: ' + options.action);
            return;
          }
          const action = report.resume.actions.find((item) => item.kind === options.action);
          if (!action) {
            console.log('\nAction is not available for this project.');
            return;
          }
          const result = await runResumeAction(action, Boolean(options.yes));
          console.log('\n' + result.reason);
        }
      });
    });
}
