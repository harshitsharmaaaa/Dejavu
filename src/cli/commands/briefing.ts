import { Command } from 'commander';
import { withServices } from '../../services/context.js';
import { buildBriefing, type Briefing, type BriefingRange } from '../../services/briefing.js';

export function formatBriefing(briefing: Briefing, options: { detailed?: boolean; markdown?: boolean } = {}): string {
  const lines: string[] = [];
  const md = options.markdown === true;
  const heading = (text: string, level = 2): void => {
    lines.push(md ? `${'#'.repeat(level)} ${text}` : text);
  };
  const bullet = (text: string): void => {
    lines.push(md ? `- ${text}` : '  - ' + text);
  };

  heading(`DEJAVU BRIEFING — ${briefing.range.toUpperCase()}`, 1);
  lines.push(`Window: ${briefing.from} → ${briefing.to}`);
  lines.push('');

  heading('Activity overview');
  const o = briefing.overview;
  bullet(`Projects worked on: ${o.projectsWorkedOn}`);
  bullet(`Repositories observed: ${o.repositoriesObserved}`);
  bullet(`Commits: ${o.commits}`);
  bullet(`PRs opened: ${o.prsOpened} · merged: ${o.prsMerged}`);
  bullet(`Reviews submitted: ${o.reviewsSubmitted}`);
  bullet(`Sessions observed: ${o.sessionsObserved}`);
  bullet(`Files changed: ${o.filesChanged === null ? 'unavailable' : o.filesChanged} (coverage may be incomplete)`);
  bullet(`Terminal commands recorded: ${o.commandsRecorded} (not a productivity measure)`);
  bullet(`Observed event distribution: git ${o.activityDistribution.git}, github ${o.activityDistribution.github}, terminal ${o.activityDistribution.terminal}, files ${o.activityDistribution.files}, other ${o.activityDistribution.other}`);
  lines.push('');

  heading('Project breakdown');
  if (briefing.projects.length === 0) {
    bullet('No project activity observed in this window.');
  } else {
    for (const project of briefing.projects) {
      bullet(`${project.name} — ${project.repository || 'repository unavailable'} (${project.path})`);
      bullet(`  last active ${project.lastActiveAt || 'not observed'} · branch ${project.branch || 'not observed'}${project.branchIsObserved ? '' : ' (inferred/unavailable)'}`);
      bullet(`  commits ${project.commits} · PRs ${project.prs} · sessions ${project.sessions} · commands ${project.commands} · files ${project.filesChanged === null ? 'unavailable' : project.filesChanged}`);
    }
  }
  lines.push('');

  heading('Milestones');
  const milestones = options.detailed ? briefing.milestones : briefing.milestones.slice(0, 12);
  if (milestones.length === 0) bullet('No observable milestones in this window.');
  else for (const item of milestones) bullet(`${item.at} · ${item.label} — ${item.detail}`);
  lines.push('');

  heading('Attention');
  const attention = options.detailed ? briefing.attention : briefing.attention.slice(0, 10);
  if (attention.length === 0) bullet('No attention signals from available data.');
  else for (const item of attention) bullet(`[${item.priority.toUpperCase()}] ${item.title} — ${item.detail} (${item.freshnessLabel})`);
  lines.push('');

  heading('PR follow-ups');
  const fu = briefing.prFollowUps ?? {
    actionable: 0, actionRequired: 0, repliesReceived: 0, awaitingResponse: 0,
    unresolvedThreads: 0, currentUnresolvedThreads: 0, outdatedUnresolvedThreads: 0,
    lastSyncAt: null, loginKnown: false,
  };
  if (!fu.loginKnown) {
    bullet('GitHub identity not recorded locally; PR follow-up attribution unavailable until `dejavu sync --github` runs.');
  } else if (fu.actionable === 0 && fu.awaitingResponse === 0) {
    bullet('No PR conversations need your attention in synchronized data.');
  } else {
    bullet(`${fu.actionable} conversation${fu.actionable === 1 ? '' : 's'} need your attention.`);
    if (fu.actionRequired > 0) bullet(`${fu.actionRequired} ACTION REQUIRED (mentions, direct replies, or requested changes on your PRs).`);
    if (fu.repliesReceived > 0) bullet(`${fu.repliesReceived} repl${fu.repliesReceived === 1 ? 'y' : 'ies'} received or needs review.`);
    if (fu.unresolvedThreads > 0) bullet(`${fu.currentUnresolvedThreads} current unresolved review thread${fu.currentUnresolvedThreads === 1 ? '' : 's'} · ${fu.outdatedUnresolvedThreads} outdated.`);
    if (fu.awaitingResponse > 0) bullet(`${fu.awaitingResponse} awaiting someone else's response.`);
    bullet(`Last conversation sync: ${fu.lastSyncAt || 'never'} · open with \`dejavu pr followups\``);
  }
  lines.push('');

  heading('Activity timeline');
  const timeline = options.detailed ? briefing.timeline : briefing.timeline.slice(0, 20);
  if (timeline.length === 0) bullet('No activity events observed in this window.');
  else for (const item of timeline) bullet(`${item.at} · ${item.label} — ${item.detail} (${item.source}, ${item.association}, confidence ${item.confidence.toFixed(2)})`);
  lines.push('');

  if (briefing.notes.length > 0) {
    heading('Data limitations');
    for (const note of briefing.notes) bullet(note);
  }

  return lines.join('\n');
}

async function printBriefing(range: BriefingRange, options: { detailed?: boolean; markdown?: boolean } = {}): Promise<void> {
  await withServices(async (context) => {
    const briefing = buildBriefing(context, { range, detailed: options.detailed });
    console.log(formatBriefing(briefing, options));
  });
}

export function registerBriefingCommand(program: Command): void {
  program
    .command('briefing')
    .description('Reconstruct a developer activity briefing from observed data.')
    .option('--weekly', 'Use the current local week instead of today.')
    .option('--detailed', 'Show more milestones, attention items and timeline events.')
    .option('--markdown', 'Render Markdown instead of plain text.')
    .action(async (options: { weekly?: boolean; detailed?: boolean; markdown?: boolean }) => {
      await printBriefing(options.weekly ? 'week' : 'day', options);
    });
}
