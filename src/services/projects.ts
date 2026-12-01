/**
 * Project resolution, context and history reconstruction.
 *
 * Association rules (in priority order): explicit repository/project id,
 * working directory, Git repository root, branch, session context. Temporal
 * proximity alone is never used to associate an event with a project.
 */

import type { ServiceContext } from './context.js';
import { availableOr, UNAVAILABLE } from './provenance.js';

export interface ProjectMatch {
  id: string;
  name: string;
  path: string;
  lastActivityAt: string | null;
  matchType: 'exact-name' | 'path' | 'partial-name';
}

export interface ProjectResolution {
  query: string;
  matches: ProjectMatch[];
  selected: ProjectMatch | null;
  ambiguous: boolean;
  reason: string;
}

export function resolveProject(context: ServiceContext, query: string | undefined): ProjectResolution {
  if (!query || query.trim() === '') {
    const rows = context.store.listProjects();
    const latest = rows[0];
    return {
      query: query || '',
      matches: [],
      selected: latest ? {
        id: latest.id, name: latest.name, path: latest.path,
        lastActivityAt: latest.last_activity_at, matchType: 'exact-name',
      } : null,
      ambiguous: false,
      reason: latest ? 'Selected most recently active project (no query supplied).' : 'No projects are indexed.',
    };
  }
  const needle = query.trim().toLowerCase();
  const rows = context.store.findProjectsByName(query.trim(), 25);
  const matches: ProjectMatch[] = rows.map((row) => {
    const name = String(row.name).toLowerCase();
    const path = String(row.path).toLowerCase();
    const matchType: ProjectMatch['matchType'] = name === needle ? 'exact-name'
      : path.includes(needle) ? 'path' : 'partial-name';
    return {
      id: String(row.id), name: String(row.name), path: String(row.path),
      lastActivityAt: row.last_activity_at ? String(row.last_activity_at) : null, matchType,
    };
  });
  const exact = matches.filter((match) => match.matchType === 'exact-name' || match.matchType === 'path');
  if (exact.length === 1) {
    return { query, matches, selected: exact[0], ambiguous: false, reason: 'Unique exact match.' };
  }
  if (exact.length > 1) {
    return { query, matches, selected: null, ambiguous: true, reason: 'Multiple projects match; select one explicitly.' };
  }
  if (matches.length === 1) {
    return { query, matches, selected: matches[0], ambiguous: false, reason: 'Unique partial name match.' };
  }
  return {
    query, matches, selected: null, ambiguous: matches.length > 1,
    reason: matches.length === 0 ? 'No project matched the query.' : 'Multiple projects match; select one explicitly.',
  };
}

export interface ProjectContextData {
  identity: {
    name: string; path: string; repository: string | null; remoteUrl: string | null;
    lastObservedActivity: string | null;
  };
  git: {
    branch: string | null; branchSource: string; head: string | null;
    commitMessage: string | null; commitAt: string | null; workingTreeStatus: string;
  };
  recentActivity: Array<{ at: string; type: string; detail: string; association: string; confidence: number }>;
  sessions: Array<{ id: string; startedAt: string; endedAt: string | null; commands: number }>;
  commits: Array<{ hash: string; message: string; at: string }>;
  prs: Array<{
    number: number; title: string; state: string; branch: string | null; url: string | null;
    createdAt: string | null; mergedAt: string | null; closedAt: string | null;
  }>;
  fileActivity: { count: number; sample: string[]; coverageNote: string };
  lastObservedStatus: string;
  syncStatus: { lastSyncAt: string | null; freshness: string };
}

export function buildProjectContext(context: ServiceContext, project: ProjectMatch): ProjectContextData {
  const { db, store } = context;
  const repo = store.findRepositoryForPath(project.path);
  const branchRow = repo
    ? db.prepare('SELECT branch, last_seen_at FROM branch_observations WHERE repository_id = ? ORDER BY last_seen_at DESC LIMIT 1').get(repo.id) as { branch: string; last_seen_at: string } | undefined
    : undefined;
  const commitRow = repo
    ? db.prepare('SELECT hash, message, committed_at FROM commits WHERE repository_id = ? ORDER BY committed_at DESC LIMIT 1').get(repo.id) as { hash: string; message: string; committed_at: string } | undefined
    : undefined;
  const statusRow = repo
    ? db.prepare('SELECT * FROM git_status_observations WHERE repository_id = ? ORDER BY observed_at DESC LIMIT 1').get(repo.id) as Record<string, unknown> | undefined
    : undefined;

  const events = store.listEvents({ projectId: project.id, limit: 100 });
  const sessionIds = new Set(events.filter((event) => event.session_id).map((event) => String(event.session_id)));
  const sessions = Array.from(sessionIds).slice(0, 20).map((id) => {
    const row = store.getSession(id) as Record<string, unknown> | null;
    return {
      id,
      startedAt: row ? String(row.started_at) : UNAVAILABLE,
      endedAt: row?.ended_at ? String(row.ended_at) : null,
      commands: row ? Number(row.command_count || 0) : 0,
    };
  });

  const commits = repo
    ? (db.prepare('SELECT hash, message, committed_at FROM commits WHERE repository_id = ? ORDER BY committed_at DESC LIMIT 30').all(repo.id) as Array<{ hash: string; message: string; committed_at: string }>)
      .map((row) => ({ hash: row.hash, message: row.message, at: row.committed_at }))
    : [];

  const prRows = db.prepare(
    `SELECT p.number, p.title, p.state, p.source_branch, p.url,
            p.created_at, p.merged_at, p.closed_at, p.last_sync_at
       FROM pull_requests p LEFT JOIN repositories r ON r.id = p.repository_id
      WHERE r.local_path = ? OR p.source_branch = ?
      ORDER BY p.updated_at DESC LIMIT 30`,
  ).all(project.path, branchRow?.branch || '') as Array<Record<string, unknown>>;
  const prs = prRows.map((row) => ({
    number: Number(row.number), title: String(row.title), state: String(row.state),
    branch: row.source_branch ? String(row.source_branch) : null,
    url: row.url ? String(row.url) : null,
    createdAt: row.created_at ? String(row.created_at) : null,
    mergedAt: row.merged_at ? String(row.merged_at) : null,
    closedAt: row.closed_at ? String(row.closed_at) : null,
  }));

  const fileRows = store.listFileEvents(project.id, 100);
  const fileCount = Number(
    (db.prepare('SELECT COUNT(*) AS total FROM file_events WHERE project_id = ?').get(project.id) as { total: number }).total || 0,
  );

  const syncMeta = store.getSyncMetadata('github_last_sync');

  return {
    identity: {
      name: project.name,
      path: project.path,
      repository: repo?.fullName ?? null,
      remoteUrl: repo?.remoteUrl ?? null,
      lastObservedActivity: project.lastActivityAt,
    },
    git: {
      branch: branchRow?.branch ?? null,
      branchSource: branchRow ? 'branch_observation' : 'unavailable',
      head: statusRow?.head_sha ? String(statusRow.head_sha) : commitRow?.hash ?? null,
      commitMessage: commitRow?.message ?? null,
      commitAt: commitRow?.committed_at ?? null,
      workingTreeStatus: statusRow
        ? `${Number(statusRow.staged_count || 0)} staged, ${Number(statusRow.unstaged_count || 0)} unstaged, ${Number(statusRow.untracked_count || 0)} untracked (observed ${String(statusRow.observed_at)})`
        : 'unavailable (no fresh or indexed working-tree observation)',
    },
    recentActivity: events.map((event) => ({
      at: String(event.occurred_at), type: String(event.type),
      detail: [event.repository_name, event.branch, event.pr_id ? '#' + String(event.pr_id) : ''].filter(Boolean).join(' · ') || 'no association',
      association: String(event.association), confidence: Number(event.confidence || 0),
    })),
    sessions,
    commits,
    prs,
    fileActivity: {
      count: fileCount,
      sample: fileRows.slice(0, 10).map((row) => String(row.path)),
      coverageNote: 'File monitoring is opt-in and may have been disabled; absence of events is not evidence that no files changed.',
    },
    lastObservedStatus: statusRow ? 'freshly observed' : 'historical observation only',
    syncStatus: { lastSyncAt: syncMeta?.value ?? null, freshness: syncMeta?.value ? 'recorded' : 'unknown' },
  };
}

export interface ProjectMilestone {
  at: string;
  kind: 'first-activity' | 'branch' | 'commit' | 'pr' | 'session';
  label: string;
  detail: string;
}

export function buildProjectHistory(context: ServiceContext, project: ProjectMatch): {
  timeline: Array<{ at: string; type: string; detail: string; source: string; association: string; confidence: number }>;
  milestones: ProjectMilestone[];
} {
  const data = buildProjectContext(context, project);
  const timeline = data.recentActivity.map((item) => ({
    at: item.at, type: item.type, detail: item.detail, source: 'activity_events',
    association: item.association, confidence: item.confidence,
  }));

  const milestones: ProjectMilestone[] = [];
  const sorted = [...timeline].sort((a, b) => a.at.localeCompare(b.at));
  if (sorted.length > 0) {
    milestones.push({ at: sorted[0].at, kind: 'first-activity', label: 'First indexed activity', detail: sorted[0].type });
  }
  for (const commit of data.commits.slice(0, 5)) {
    milestones.push({ at: commit.at, kind: 'commit', label: `Commit ${commit.hash.slice(0, 8)}`, detail: commit.message });
  }
  for (const pr of data.prs.slice(0, 5)) {
    const milestoneAt = pr.state === 'merged' ? pr.mergedAt
      : pr.state === 'closed' ? pr.closedAt : pr.createdAt;
    milestones.push({ at: availableOr(milestoneAt, 'unknown time'), kind: 'pr', label: `PR #${pr.number}`, detail: `${pr.title} (${pr.state})` });
  }
  if (data.sessions.length > 0) {
    const last = data.sessions[0];
    milestones.push({ at: last.startedAt, kind: 'session', label: 'Last recorded session', detail: last.id });
  }
  return { timeline, milestones: milestones.slice(0, 30) };
}
