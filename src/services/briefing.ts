/**
 * Developer briefing: reconstruct a report only from observed/attributable
 * data. Counts are never equated with productivity and missing data is
 * reported explicitly.
 */

import type { ServiceContext } from './context.js';
import { buildAttention, type AttentionItem } from './attention.js';
import { buildFollowUps } from './followups.js';
import { dayWindow, weekWindow } from './time.js';

export type BriefingRange = 'day' | 'week';

export interface BriefingMilestone {
  at: string;
  kind: 'commit' | 'pr-opened' | 'pr-merged' | 'review' | 'branch' | 'project-activity';
  label: string;
  detail: string;
  source: string;
  association: string;
  confidence: number;
}

export interface BriefingProject {
  id: string;
  name: string;
  path: string;
  repository: string | null;
  lastActiveAt: string | null;
  branch: string | null;
  branchIsObserved: boolean;
  commits: number;
  prs: number;
  sessions: number;
  commands: number;
  filesChanged: number | null;
}

export interface BriefingTimelineItem {
  at: string;
  type: string;
  label: string;
  detail: string;
  source: string;
  association: string;
  confidence: number;
}

export interface Briefing {
  range: BriefingRange;
  from: string;
  to: string;
  generatedAt: string;
  overview: {
    projectsWorkedOn: number;
    repositoriesObserved: number;
    commits: number;
    prsOpened: number;
    prsMerged: number;
    reviewsSubmitted: number;
    sessionsObserved: number;
    filesChanged: number | null;
    commandsRecorded: number;
    activityDistribution: { git: number; github: number; terminal: number; files: number; other: number };
  };
  projects: BriefingProject[];
  milestones: BriefingMilestone[];
  attention: AttentionItem[];
  prFollowUps: {
    actionable: number;
    actionRequired: number;
    repliesReceived: number;
    awaitingResponse: number;
    unresolvedThreads: number;
    currentUnresolvedThreads: number;
    outdatedUnresolvedThreads: number;
    lastSyncAt: string | null;
    loginKnown: boolean;
  };
  timeline: BriefingTimelineItem[];
  notes: string[];
}

export interface BriefingOptions {
  range?: BriefingRange;
  from?: string;
  to?: string;
  now?: Date;
  detailed?: boolean;
}

const MAX_EVENTS = 1000;
const MAX_TIMELINE = 200;

function countRows(db: ServiceContext['db'], sql: string, params: unknown[]): number {
  const row = db.prepare(sql).get(...params) as { total: number } | undefined;
  return Number(row?.total || 0);
}

export function buildBriefing(context: ServiceContext, options: BriefingOptions = {}): Briefing {
  const now = options.now || context.now;
  const range = options.range || 'day';
  const window = options.from && options.to
    ? { from: options.from, to: options.to }
    : range === 'week' ? weekWindow(now) : dayWindow(now);
  const { from, to } = window;
  const { store, db } = context;
  const notes: string[] = [];

  const events = store.listEvents({ from, to, limit: MAX_EVENTS });
  const distribution = { git: 0, github: 0, terminal: 0, files: 0, other: 0 };
  for (const event of events) {
    const source = String(event.source || 'other');
    if (source === 'git') distribution.git++;
    else if (source === 'github') distribution.github++;
    else if (source === 'terminal') distribution.terminal++;
    else if (source === 'file_system' || source === 'files') distribution.files++;
    else distribution.other++;
  }

  const commits = store.countInRange('commits', 'committed_at', from, to);
  const sessions = store.countInRange('sessions', 'started_at', from, to);
  const commands = store.countInRange('terminal_commands', 'executed_at', from, to);
  const filesChanged = store.countInRange('file_events', 'occurred_at', from, to);
  const prsOpened = countRows(db, 'SELECT COUNT(*) AS total FROM pull_requests WHERE created_at >= ? AND created_at <= ?', [from, to]);
  const prsMerged = countRows(db, 'SELECT COUNT(*) AS total FROM pull_requests WHERE merged_at >= ? AND merged_at <= ?', [from, to]);
  const reviewsSubmitted = countRows(db, 'SELECT COUNT(*) AS total FROM reviews WHERE submitted_at >= ? AND submitted_at <= ?', [from, to]);
  const repositoriesObserved = countRows(db, 'SELECT COUNT(DISTINCT repository_id) AS total FROM activity_events WHERE repository_id IS NOT NULL AND occurred_at >= ? AND occurred_at <= ?', [from, to]);

  if (filesChanged === 0) {
    notes.push('File activity is unavailable or incomplete; zero recorded file events does not mean no files changed.');
  }
  if (commands === 0) {
    notes.push('No terminal commands were recorded in this window; command counts are not a productivity measure.');
  }

  // Project breakdown, built only from attributable observations.
  const projectIds = new Set<string>();
  for (const event of events) {
    if (event.project_id) projectIds.add(String(event.project_id));
  }
  const projectRows = projectIds.size > 0
    ? db.prepare(
      `SELECT id, name, path, last_activity_at FROM projects WHERE id IN (${Array.from(projectIds).map(() => '?').join(',')}) LIMIT 200`,
    ).all(...Array.from(projectIds)) as Array<Record<string, unknown>>
    : [];

  const projects: BriefingProject[] = [];
  const milestones: BriefingMilestone[] = [];
  for (const row of projectRows) {
    const projectId = String(row.id);
    const repo = store.findRepositoryForPath(String(row.path));
    const branchRows = repo
      ? db.prepare('SELECT branch, last_seen_at FROM branch_observations WHERE repository_id = ? ORDER BY last_seen_at DESC LIMIT 1').all(repo.id) as Array<{ branch: string; last_seen_at: string }>
      : [];
    const branch = branchRows[0]?.branch ?? null;
    const projectCommits = repo
      ? countRows(db, 'SELECT COUNT(*) AS total FROM commits WHERE repository_id = ? AND committed_at >= ? AND committed_at <= ?', [repo.id, from, to])
      : 0;
    // A branch name alone is not project identity: two projects can both use
    // `main`. Scope PRs to the resolved repository before any branch match.
    const projectPrs = repo
      ? countRows(
        db,
        `SELECT COUNT(*) AS total FROM pull_requests p LEFT JOIN repositories r ON r.id = p.repository_id
          WHERE p.repository_id = ?
            AND (r.local_path = ? OR p.source_branch = ?)
            AND (p.created_at >= ? AND p.created_at <= ? OR p.updated_at >= ? AND p.updated_at <= ?)`,
        [repo.id, String(row.path), branch, from, to, from, to],
      )
      : 0;
    const projectSessionIds = new Set(
      events.filter((event) => event.project_id === projectId && event.session_id).map((event) => String(event.session_id)),
    );
    // Attribute commands by working directory, never by session membership:
    // one session can visit several projects.
    const normalizedPath = String(row.path).replace(/\\/g, '/').toLowerCase();
    const projectCommands = countRows(
      db,
      `SELECT COUNT(*) AS total FROM (
         SELECT executed_at, lower(replace(COALESCE(cwd,''), '\\', '/')) AS norm FROM terminal_commands
       )
        WHERE executed_at >= ? AND executed_at <= ?
          AND (norm = ? OR (substr(?, 1, length(norm)) = norm AND substr(?, length(norm) + 1, 1) = '/'))`,
      [from, to, normalizedPath, normalizedPath, normalizedPath],
    );
    const projectFiles = countRows(db, 'SELECT COUNT(*) AS total FROM file_events WHERE project_id = ? AND occurred_at >= ? AND occurred_at <= ?', [projectId, from, to]);

    projects.push({
      id: projectId,
      name: String(row.name),
      path: String(row.path),
      repository: repo?.fullName ?? null,
      lastActiveAt: row.last_activity_at ? String(row.last_activity_at) : null,
      branch,
      branchIsObserved: branch !== null,
      commits: projectCommits,
      prs: projectPrs,
      sessions: projectSessionIds.size,
      commands: projectCommands,
      filesChanged: projectFiles,
    });

    if (projectCommits > 0) {
      milestones.push({
        at: to, kind: 'project-activity', label: `Activity in ${String(row.name)}`,
        detail: `${projectCommits} commit${projectCommits === 1 ? '' : 's'} observed in this window`,
        source: 'git', association: 'verified', confidence: 1,
      });
    }
  }

  // Milestones from attributable events, commits, PRs and reviews.
  const commitRows = db.prepare(
    `SELECT c.hash, c.message, c.committed_at, r.full_name AS repository_name
       FROM commits c LEFT JOIN repositories r ON r.id = c.repository_id
      WHERE c.committed_at >= ? AND c.committed_at <= ?
      ORDER BY c.committed_at DESC LIMIT 100`,
  ).all(from, to) as Array<Record<string, unknown>>;
  for (const commit of commitRows) {
    milestones.push({
      at: String(commit.committed_at), kind: 'commit',
      label: `Commit ${String(commit.hash).slice(0, 8)}`,
      detail: `${String(commit.message)} — ${String(commit.repository_name || 'unknown repository')}`,
      source: 'git', association: 'verified', confidence: 1,
    });
  }

  const prRows = db.prepare(
    `SELECT p.number, p.title, p.state, p.created_at, p.merged_at, r.full_name AS repository_name
       FROM pull_requests p LEFT JOIN repositories r ON r.id = p.repository_id
      WHERE (p.created_at >= ? AND p.created_at <= ?) OR (p.merged_at >= ? AND p.merged_at <= ?)
      ORDER BY COALESCE(p.merged_at, p.created_at) DESC LIMIT 100`,
  ).all(from, to, from, to) as Array<Record<string, unknown>>;
  for (const pr of prRows) {
    const detail = `${String(pr.title)} — ${String(pr.repository_name || 'unknown repository')}`;
    // Evaluate each lifecycle event independently: a PR opened in January and
    // merged in February must produce only the milestone inside this window.
    if (pr.created_at && String(pr.created_at) >= from && String(pr.created_at) <= to) {
      milestones.push({
        at: String(pr.created_at), kind: 'pr-opened',
        label: `Opened PR #${String(pr.number)}`, detail,
        source: 'github', association: 'verified', confidence: 1,
      });
    }
    if (pr.merged_at && String(pr.merged_at) >= from && String(pr.merged_at) <= to) {
      milestones.push({
        at: String(pr.merged_at), kind: 'pr-merged',
        label: `Merged PR #${String(pr.number)}`, detail,
        source: 'github', association: 'verified', confidence: 1,
      });
    }
  }

  const reviewRows = store.listReviewsSince(from).filter((review) => {
    const at = review.submitted_at ? String(review.submitted_at) : '';
    return at >= from && at <= to;
  }).slice(0, 100);
  for (const review of reviewRows) {
    milestones.push({
      at: String(review.submitted_at), kind: 'review',
      label: `Review by ${review.author ? String(review.author) : 'unknown reviewer'}`,
      detail: String(review.state || 'unknown review state'),
      source: 'github', association: 'verified', confidence: 1,
    });
  }

  const newBranches = db.prepare(
    `SELECT b.branch, b.first_seen_at, r.full_name AS repository_name
       FROM branch_observations b LEFT JOIN repositories r ON r.id = b.repository_id
      WHERE b.first_seen_at >= ? AND b.first_seen_at <= ?
      ORDER BY b.first_seen_at DESC LIMIT 50`,
  ).all(from, to) as Array<Record<string, unknown>>;
  for (const branch of newBranches) {
    milestones.push({
      at: String(branch.first_seen_at), kind: 'branch', label: `Branch ${String(branch.branch)} first observed`,
      detail: String(branch.repository_name || 'unknown repository'),
      source: 'git', association: 'verified', confidence: 1,
    });
  }

  milestones.sort((a, b) => b.at.localeCompare(a.at));

  const timeline: BriefingTimelineItem[] = events.slice(0, MAX_TIMELINE).map((event) => ({
    at: String(event.occurred_at),
    type: String(event.type),
    label: String(event.type).replace(/_/g, ' '),
    detail: [event.project_name, event.repository_name, event.branch].filter(Boolean).join(' · ') || 'no association recorded',
    source: String(event.source),
    association: String(event.association),
    confidence: Number(event.confidence || 0),
  }));

  const attentionReport = buildAttention(context, { now, staleHours: 24 });
  const attention = attentionReport.items;
  notes.push(...attentionReport.notes);

  // PR conversation follow-ups (local sync only; identity comes from the
  // recorded sync metadata so briefings never spawn network probes).
  let prFollowUps: Briefing['prFollowUps'] = {
    actionable: 0, actionRequired: 0, repliesReceived: 0, awaitingResponse: 0,
    unresolvedThreads: 0, currentUnresolvedThreads: 0, outdatedUnresolvedThreads: 0,
    lastSyncAt: null, loginKnown: false,
  };
  try {
    const followUps = buildFollowUps(context, { now, login: store.getSyncMetadata('github_user')?.value ?? null });
    prFollowUps = {
      actionable: followUps.actionableCount,
      actionRequired: followUps.counts.action_required + followUps.counts.my_reply_pending,
      repliesReceived: followUps.counts.reply_received + followUps.counts.needs_review,
      awaitingResponse: followUps.counts.awaiting_response,
      unresolvedThreads: followUps.unresolvedThreads,
      currentUnresolvedThreads: followUps.currentUnresolvedThreads,
      outdatedUnresolvedThreads: followUps.outdatedUnresolvedThreads,
      lastSyncAt: followUps.lastSyncAt,
      loginKnown: followUps.login !== null,
    };
    if (!followUps.login && followUps.conversations.length > 0) {
      notes.push('PR follow-up statuses need a recorded GitHub identity; run `dejavu sync --github` to attribute comments.');
    }
  } catch {
    notes.push('PR follow-up summary unavailable from local data; other briefing sections are unaffected.');
  }

  return {
    range, from, to, generatedAt: now.toISOString(),
    overview: {
      projectsWorkedOn: projects.length,
      repositoriesObserved,
      commits,
      prsOpened,
      prsMerged,
      reviewsSubmitted,
      sessionsObserved: sessions,
      filesChanged,
      commandsRecorded: commands,
      activityDistribution: distribution,
    },
    projects,
    milestones: milestones.slice(0, options.detailed ? 200 : 40),
    attention: attention.slice(0, options.detailed ? 100 : 20),
    prFollowUps,
    timeline,
    notes,
  };
}
