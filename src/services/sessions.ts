/** Session reconstruction from observed session IDs and attributable events. */

import type { ServiceContext } from './context.js';
import { availableOr, UNAVAILABLE } from './provenance.js';
import { resolveProject } from './projects.js';
import { inferredDurationFromCommands, observedDuration, startOfLocalDay } from './time.js';

export interface SessionSummary {
  id: string;
  shell: string;
  startedAt: string;
  endedAt: string | null;
  boundary: 'observed' | 'inferred';
  duration: { kind: string; label: string };
  project: string | null;
  repository: string | null;
  branch: string | null;
  commands: number;
  commits: number;
  files: number;
  prs: number;
}

export interface SessionTimelineItem {
  at: string;
  kind: 'command' | 'event' | 'file' | 'commit' | 'review';
  label: string;
  detail: string;
  association: string;
  confidence: number;
}

export interface SessionDetail extends Omit<SessionSummary, 'commands' | 'commits' | 'files' | 'prs'> {
  commands: Array<{ at: string; command: string; cwd: string | null; exitStatus: number | null }>;
  commits: Array<{ at: string; hash: string; message: string }>;
  files: Array<{ at: string; path: string; type: string }>;
  prs: Array<{ number: number; title: string; state: string }>;
  timeline: SessionTimelineItem[];
  notes: string[];
}

export interface SessionsReport {
  sessions: SessionSummary[];
  notes: string[];
}

function sessionContext(context: ServiceContext, sessionId: string) {
  const events = context.store.listEvents({ sessionId, limit: 200 });
  const projectId = events.find((event) => event.project_id)?.project_id;
  const repositoryId = events.find((event) => event.repository_id)?.repository_id;
  const branchValue = events.find((event) => event.branch)?.branch;
  const branch: string | null = branchValue ? String(branchValue) : null;
  let project: string | null = projectId
    ? (context.db.prepare('SELECT name FROM projects WHERE id = ?').get(projectId) as { name: string } | undefined)?.name ?? null
    : null;
  let repository: string | null = repositoryId
    ? (context.db.prepare('SELECT full_name FROM repositories WHERE id = ?').get(repositoryId) as { full_name: string } | undefined)?.full_name ?? null
    : null;
  const commands = context.store.listCommands(sessionId, 200);
  const cwd = commands.find((row) => row.cwd)?.cwd;
  if (!project && cwd) {
    project = context.store.findProjectForPath(String(cwd))?.name ?? null;
  }
  if (!repository && cwd) {
    repository = context.store.findRepositoryForPath(String(cwd))?.fullName ?? null;
  }
  const commitIds = new Set(events.filter((event) => event.commit_id).map((event) => String(event.commit_id)));
  const prIds = new Set(events.filter((event) => event.pr_id).map((event) => String(event.pr_id)));
  const files = context.store.listFileEvents(undefined, 500).filter((row) => row.session_id === sessionId);
  return { events, project, repository, branch, commands, commitIds, prIds, files };
}

function summarize(context: ServiceContext, row: Record<string, unknown>): SessionSummary {
  const id = String(row.id);
  const related = sessionContext(context, id);
  const startedAt = String(row.started_at);
  const endedAt = row.ended_at ? String(row.ended_at) : null;
  const duration = endedAt
    ? observedDuration(startedAt, endedAt)
    : inferredDurationFromCommands(startedAt, related.commands[0] ? String(related.commands[0].executed_at) : null);
  return {
    id,
    shell: String(row.shell || 'unknown'),
    startedAt,
    endedAt,
    boundary: endedAt ? 'observed' : 'inferred',
    duration: { kind: duration.kind, label: duration.label },
    project: related.project,
    repository: related.repository,
    branch: related.branch,
    commands: Number(row.command_count || related.commands.length || 0),
    commits: related.commitIds.size,
    files: related.files.length,
    prs: related.prIds.size,
  };
}

export function buildSessionsReport(context: ServiceContext, options: {
  today?: boolean; project?: string; limit?: number; now?: Date;
} = {}): SessionsReport {
  const limit = Math.max(1, Math.min(200, options.limit || 100));
  const now = options.now || context.now;
  const projectMatch = options.project ? resolveProject(context, options.project).selected : null;
  const since = options.today ? startOfLocalDay(now).toISOString() : null;
  const rows = context.store.listSessions(Math.max(limit * 3, 300)) as Array<Record<string, unknown>>;
  const sessions: SessionSummary[] = [];
  for (const row of rows) {
    if (since && String(row.started_at) < since) continue;
    const summary = summarize(context, row);
    if (projectMatch && summary.project !== projectMatch.name) continue;
    sessions.push(summary);
    if (sessions.length >= limit) break;
  }
  return {
    sessions,
    notes: [
      'A session represents observed activity, not a guaranteed continuous interval.',
      'Duration is an observed or inferred span and is not a measure of productive time.',
      'Sessions without an explicit end observation are labelled inferred.',
    ],
  };
}

export function buildSessionDetail(context: ServiceContext, id: string): SessionDetail | null {
  const row = context.store.getSession(id) as Record<string, unknown> | null;
  if (!row) return null;
  const base = summarize(context, row);
  const related = sessionContext(context, id);
  const commands = related.commands.map((cmd) => ({
    at: String(cmd.executed_at), command: String(cmd.command),
    cwd: cmd.cwd ? String(cmd.cwd) : null,
    exitStatus: cmd.exit_status === null || cmd.exit_status === undefined ? null : Number(cmd.exit_status),
  }));
  const commits = Array.from(related.commitIds).slice(0, 50).map((commitId) => {
    const rowCommit = context.db.prepare('SELECT hash, message, committed_at FROM commits WHERE id = ? OR hash = ? LIMIT 1').get(commitId, commitId) as { hash: string; message: string; committed_at: string } | undefined;
    return rowCommit
      ? { at: rowCommit.committed_at, hash: rowCommit.hash, message: rowCommit.message }
      : { at: UNAVAILABLE, hash: commitId, message: 'commit id observed; details not indexed' };
  });
  const files = related.files.slice(0, 50).map((file) => ({
    at: String(file.occurred_at), path: String(file.path), type: String(file.event_type),
  }));
  const prs = Array.from(related.prIds).slice(0, 50).map((prId) => {
    const pr = context.db.prepare(
      `SELECT p.number, p.title, p.state FROM pull_requests p
        WHERE CAST(p.number AS TEXT) = ? OR p.id LIKE ? LIMIT 1`,
    ).get(prId, '%:' + prId) as { number: number; title: string; state: string } | undefined;
    return pr ? { number: pr.number, title: pr.title, state: pr.state } : { number: Number(prId) || 0, title: 'PR reference observed; details not indexed', state: 'unknown' };
  });

  const timeline: SessionTimelineItem[] = [
    ...commands.map((cmd) => ({ at: cmd.at, kind: 'command' as const, label: 'Command', detail: cmd.command, association: 'verified', confidence: 1 })),
    ...commits.map((commit) => ({ at: commit.at, kind: 'commit' as const, label: 'Commit', detail: `${commit.hash.slice(0, 10)} ${commit.message}`, association: 'verified', confidence: 1 })),
    ...files.map((file) => ({ at: file.at, kind: 'file' as const, label: file.type, detail: file.path, association: 'verified', confidence: 0.9 })),
    ...related.events.map((event) => ({ at: String(event.occurred_at), kind: 'event' as const, label: String(event.type), detail: availableOr(event.branch ? String(event.branch) : event.repository_name ? String(event.repository_name) : null, 'no detail'), association: String(event.association), confidence: Number(event.confidence || 0) })),
  ].sort((a, b) => a.at.localeCompare(b.at)).slice(0, 300);

  const notes = [
    base.boundary === 'inferred' ? 'Session end was not observed; the boundary is inferred.' : 'Session end was observed.',
    'Idle time and missing activity are not subtracted from the duration.',
    `Repository: ${availableOr(base.repository, UNAVAILABLE)} · Branch: ${availableOr(base.branch, UNAVAILABLE)}`,
  ];

  return { ...base, commands, commits, files, prs, timeline, notes };
}
