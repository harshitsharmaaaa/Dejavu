/**
 * Evidence-based project lifecycle classification. This is not a productivity
 * tracker: every state is derived from observations DEJAVU was permitted to
 * make, and insufficient evidence produces `unknown` rather than a guess.
 */

import type { ServiceContext } from './context.js';
import type { ProjectMatch } from './projects.js';
import { classifyFreshness, type Freshness } from './time.js';
import { generateId } from '../core/ids/ids.js';
import { redactSecrets } from '../core/secrets/redaction.js';
import { isSuppressed } from './privacyControl.js';

export type LifecycleState = 'active' | 'paused' | 'waiting' | 'dormant' | 'unknown';
export type LifecycleConfidence = 'high' | 'medium' | 'low' | 'unknown';

/** Documented, intentionally simple thresholds (days). */
export const LIFECYCLE_THRESHOLDS = {
  activeDays: 3,
  dormantDays: 30,
} as const;

export interface LifecycleEvidence {
  source: string;
  at: string;
  detail: string;
}

export interface ProjectStateReport {
  project: ProjectMatch;
  state: LifecycleState;
  reason: string;
  evidence: LifecycleEvidence[];
  confidence: LifecycleConfidence;
  freshness: Freshness;
  missingSources: string[];
  classifiedAt: string;
}

export interface LifecycleOptions {
  now?: Date;
  activeDays?: number;
  dormantDays?: number;
}

function latest(values: Array<string | null | undefined>): string | null {
  const valid = values.filter((value): value is string => Boolean(value && !Number.isNaN(new Date(value).getTime())));
  if (valid.length === 0) return null;
  return valid.sort((a, b) => b.localeCompare(a))[0];
}

function ago(at: string, now: Date): number {
  return (now.getTime() - new Date(at).getTime()) / 86_400_000;
}

export function classifyProject(
  context: ServiceContext,
  project: ProjectMatch,
  options: LifecycleOptions = {},
): ProjectStateReport {
  const now = options.now || context.now;
  if (isSuppressed(context.store, project.path)) {
    return {
      project, state: 'unknown',
      reason: 'Project is excluded or opted out of tracking; no classification was inferred.',
      evidence: [], confidence: 'unknown', freshness: 'unknown',
      missingSources: ['all: project is suppressed by privacy controls'], classifiedAt: now.toISOString(),
    };
  }
  const activeDays = options.activeDays ?? LIFECYCLE_THRESHOLDS.activeDays;
  const dormantDays = options.dormantDays ?? LIFECYCLE_THRESHOLDS.dormantDays;
  const evidence: LifecycleEvidence[] = [];
  const missingSources: string[] = [];
  const add = (source: string, at: string | null | undefined, detail: string): void => {
    if (at) evidence.push({ source, at, detail: redactSecrets(detail) });
  };

  const syncMeta = context.store.getSyncMetadata('github_last_sync');
  const syncCheckpoint = context.store.getSyncCheckpoint('github_sync');
  const latestSyncIncomplete = syncCheckpoint !== null && syncCheckpoint.status !== 'ok';
  const repo = context.store.findRepositoryForPath(project.path);
  add('project-metadata', project.lastActivityAt, 'Last observed project activity.');

  if (repo) {
    const branch = context.db.prepare(
      'SELECT last_seen_at FROM branch_observations WHERE repository_id = ? ORDER BY last_seen_at DESC LIMIT 1',
    ).get(repo.id) as { last_seen_at: string } | undefined;
    const commit = context.db.prepare(
      'SELECT committed_at FROM commits WHERE repository_id = ? ORDER BY committed_at DESC LIMIT 1',
    ).get(repo.id) as { committed_at: string } | undefined;
    const status = context.db.prepare(
      'SELECT observed_at FROM git_status_observations WHERE repository_id = ? ORDER BY observed_at DESC LIMIT 1',
    ).get(repo.id) as { observed_at: string } | undefined;
    add('local-git', branch?.last_seen_at, 'Last observed branch.');
    add('local-git', commit?.committed_at, 'Last indexed commit.');
    add('local-git', status?.observed_at, 'Last working-tree observation.');

    const waitingRows = context.db.prepare(
      `SELECT number, review_decision, failed_checks, updated_at, title, last_sync_at
         FROM pull_requests
        WHERE repository_id = ? AND state = 'open'
          AND (review_decision = 'CHANGES_REQUESTED' OR failed_checks > 0)
        ORDER BY updated_at DESC LIMIT 20`,
    ).all(repo.id) as Array<Record<string, unknown>>;
    const githubFreshness = classifyFreshness(syncMeta?.value, now);
    const githubEvidenceFresh = !latestSyncIncomplete && githubFreshness.freshness === 'fresh';
    let staleGitHubEvidence = false;
    for (const row of waitingRows) {
      const reasons: string[] = [];
      if (row.review_decision === 'CHANGES_REQUESTED') reasons.push('changes requested');
      if (Number(row.failed_checks || 0) > 0) reasons.push(`${row.failed_checks} failed check(s)`);
      const prLastSyncAt = row.last_sync_at ? String(row.last_sync_at) : null;
      const prFreshness = classifyFreshness(prLastSyncAt, now);
      if (githubEvidenceFresh && prFreshness.freshness === 'fresh') {
        add('github-sync', prLastSyncAt, `PR #${Number(row.number)}: ${reasons.join(' and ')}`);
      } else {
        staleGitHubEvidence = true;
      }
    }
    if (staleGitHubEvidence) {
      missingSources.push('github-sync: associated PR observations are stale or unavailable');
    }
  } else {
    missingSources.push('local-git: no repository identity matched by path');
  }

  const lastEvent = context.db.prepare(
    'SELECT occurred_at, type FROM activity_events WHERE project_id = ? ORDER BY occurred_at DESC LIMIT 1',
  ).get(project.id) as { occurred_at: string; type: string } | undefined;
  add('activity-events', lastEvent?.occurred_at, `Last activity event (${lastEvent?.type || 'unknown type'}).`);

  // Literal, separator-bounded match: no LIKE wildcards and no sibling paths.
  const projectPath = project.path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const session = context.db.prepare(
    `SELECT s.started_at FROM sessions s
       JOIN terminal_commands c ON c.session_id = s.id
      WHERE lower(replace(c.cwd, '\\', '/')) = ?
          OR substr(lower(replace(c.cwd, '\\', '/')), 1, length(?) + 1) = ? || '/'
      ORDER BY s.started_at DESC LIMIT 1`,
  ).get(projectPath, projectPath, projectPath) as { started_at: string } | undefined;
  add('session-history', session?.started_at, 'Last observed session with activity in the project directory.');

  if (!syncMeta) missingSources.push('github-sync: no successful synchronization recorded');

  evidence.sort((a, b) => b.at.localeCompare(a.at));
  const mostRecent = evidence[0]?.at ?? null;
  const freshness = classifyFreshness(mostRecent, now, activeDays * 24);
  const waitingEvidence = evidence.filter((item) => item.source === 'github-sync');
  const activityEvidence = evidence.filter((item) => item.source !== 'github-sync');

  let state: LifecycleState;
  let reason: string;
  if (waitingEvidence.length > 0) {
    state = 'waiting';
    reason = `${waitingEvidence.length} associated pull request(s) have an observable review or check dependency. An open PR alone is not sufficient.`;
  } else if (mostRecent && ago(mostRecent, now) <= activeDays) {
    state = 'active';
    reason = `Meaningful observed activity within the ${activeDays}-day active window (${mostRecent}).`;
  } else if (activityEvidence.length > 0 && mostRecent) {
    const days = Math.floor(ago(mostRecent, now));
    if (ago(mostRecent, now) > dormantDays) {
      state = 'dormant';
      reason = `No meaningful recorded activity for ${days} days (dormant threshold ${dormantDays} days). This does not mean abandoned.`;
    } else {
      state = 'paused';
      reason = `Previous activity exists but none within the ${activeDays}-day active window (${days} days ago). This does not mean abandoned.`;
    }
  } else {
    state = 'unknown';
    reason = 'Insufficient evidence to classify this project; no source reported meaningful activity or a pending dependency.';
  }

  const sourceCount = new Set(activityEvidence.map((item) => item.source)).size;
  let confidence: LifecycleConfidence;
  if (activityEvidence.length === 0 && waitingEvidence.length === 0) confidence = 'unknown';
  else if (freshness.freshness === 'fresh' && (sourceCount >= 2 || waitingEvidence.length > 0)) confidence = 'high';
  else if (freshness.freshness === 'stale' && sourceCount >= 2) confidence = 'medium';
  else if (freshness.freshness === 'unknown') confidence = 'low';
  else confidence = 'medium';

  if (activityEvidence.length === 0) missingSources.push('activity: no observed commits, sessions, branch or working-tree records');

  return {
    project,
    state,
    reason,
    evidence: evidence.slice(0, 30),
    confidence,
    freshness: freshness.freshness,
    missingSources,
    classifiedAt: now.toISOString(),
  };
}

export function classifyAllProjects(context: ServiceContext, options: LifecycleOptions = {}): ProjectStateReport[] {
  return context.store.listProjects().map((row) => classifyProject(context, {
    id: row.id, name: row.name, path: row.path,
    lastActivityAt: row.last_activity_at, matchType: 'exact-name',
  }, options));
}

/** Persist a classification in one transaction so history stays consistent. */
export function recordProjectState(context: ServiceContext, report: ProjectStateReport): string {
  const id = generateId('pstate');
  context.db.transaction(() => {
    context.store.insertProjectState({
      id,
      projectId: report.project.id,
      state: report.state,
      reason: report.reason,
      evidenceJson: JSON.stringify(report.evidence),
      confidence: report.confidence,
      freshness: report.freshness,
      missingSourcesJson: JSON.stringify(report.missingSources),
      observedAt: report.evidence[0]?.at ?? report.classifiedAt,
      createdAt: report.classifiedAt,
    });
  })();
  return id;
}

export interface StoredProjectState {
  id: string;
  state: LifecycleState;
  reason: string;
  evidence: LifecycleEvidence[];
  confidence: LifecycleConfidence;
  freshness: Freshness;
  missingSources: string[];
  observedAt: string;
  createdAt: string;
}

function parse(row: Record<string, unknown>): StoredProjectState | null {
  try {
    return {
      id: String(row.id),
      state: String(row.state) as LifecycleState,
      reason: String(row.reason),
      evidence: JSON.parse(String(row.evidence_json)) as LifecycleEvidence[],
      confidence: String(row.confidence) as LifecycleConfidence,
      freshness: String(row.freshness) as Freshness,
      missingSources: JSON.parse(String(row.missing_sources_json)) as string[],
      observedAt: String(row.observed_at),
      createdAt: String(row.created_at),
    };
  } catch {
    return null;
  }
}

/** Only genuinely persisted states are shown; no history is invented. */
export function getProjectStateHistory(context: ServiceContext, projectId: string, limit = 50): StoredProjectState[] {
  return context.store.listProjectStates(projectId, limit).map(parse).filter((item): item is StoredProjectState => item !== null);
}

export function formatProjectState(report: ProjectStateReport): string {
  const lines: string[] = [
    `PROJECT LIFECYCLE — ${report.project.name}`,
    `State: ${report.state}`,
    `Reason: ${report.reason}`,
    `Confidence: ${report.confidence} · Freshness: ${report.freshness}`,
    '',
    'EVIDENCE',
  ];
  if (report.evidence.length === 0) lines.push('  No evidence recorded.');
  else for (const item of report.evidence) lines.push(`  ${item.at}  ${item.source}  ${item.detail}`);
  if (report.missingSources.length > 0) {
    lines.push('', 'MISSING SOURCES');
    for (const source of report.missingSources) lines.push(`  - ${source}`);
  }
  return lines.join('\n');
}
