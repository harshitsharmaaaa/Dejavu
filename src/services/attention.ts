/**
 * The single attention engine used by the CLI, the briefing service and the
 * TUI. Every rule is explicit and documented; unknown state is never reported
 * as failure, and no severity is invented.
 */

import type { ServiceContext } from './context.js';
import { classifyFreshness, type Freshness } from './time.js';

export type Priority = 'critical' | 'needs-attention' | 'informational';
export type AttentionKind =
  | 'failed-ci'
  | 'changes-requested'
  | 'awaiting-review'
  | 'pending-ci'
  | 'stale-sync'
  | 'git-sync-failure'
  | 'collector-failure'
  | 'database-warning'
  | 'stale-project';

export interface AttentionItem {
  id: string;
  kind: AttentionKind;
  priority: Priority;
  title: string;
  detail: string;
  repository: string | null;
  prNumber: number | null;
  projectName: string | null;
  lastSyncAt: string | null;
  freshness: Freshness;
  freshnessLabel: string;
  evidence: string;
}

export interface AttentionReport {
  generatedAt: string;
  items: AttentionItem[];
  counts: Record<Priority, number>;
  notes: string[];
}

export const ATTENTION_RULES: ReadonlyArray<{ kind: AttentionKind; priority: Priority; rule: string }> = [
  { kind: 'failed-ci', priority: 'critical', rule: 'Open PR with at least one check run whose conclusion is failure, cancelled, timed_out or action_required.' },
  { kind: 'changes-requested', priority: 'needs-attention', rule: 'Open PR whose latest review decision is CHANGES_REQUESTED.' },
  { kind: 'awaiting-review', priority: 'informational', rule: 'Open PR whose review decision is REVIEW_REQUIRED or is unknown. Unknown never means blocked.' },
  { kind: 'pending-ci', priority: 'informational', rule: 'Open PR with at least one queued or in-progress check run.' },
  { kind: 'stale-sync', priority: 'needs-attention', rule: 'GitHub data exists but the last successful sync is older than the stale threshold, or was never recorded.' },
  { kind: 'git-sync-failure', priority: 'needs-attention', rule: 'A Git sync checkpoint with status=error was recorded.' },
  { kind: 'collector-failure', priority: 'needs-attention', rule: 'A collector checkpoint with status=error was recorded.' },
  { kind: 'database-warning', priority: 'critical', rule: 'SQLite quick_check did not return ok.' },
  { kind: 'stale-project', priority: 'informational', rule: 'Project has no observed activity within the configured stale-project window. Inactivity is not a delete recommendation.' },
];

const PRIORITY_ORDER: Record<Priority, number> = { critical: 0, 'needs-attention': 1, informational: 2 };

function evidenceFor(kind: AttentionKind): string {
  return ATTENTION_RULES.find((rule) => rule.kind === kind)?.rule ?? 'Documented attention rule.';
}

export interface AttentionOptions {
  now?: Date;
  staleHours?: number;
  staleProjectDays?: number;
  includeProjects?: boolean;
  includeDatabaseCheck?: boolean;
}

export function buildAttention(context: ServiceContext, options: AttentionOptions = {}): AttentionReport {
  const now = options.now || context.now;
  const staleHours = options.staleHours ?? 24;
  const staleProjectDays = options.staleProjectDays ?? 14;
  const includeProjects = options.includeProjects ?? true;
  const includeDatabaseCheck = options.includeDatabaseCheck ?? true;
  const items: AttentionItem[] = [];
  const notes: string[] = [];

  const syncMeta = context.store.getSyncMetadata('github_last_sync');
  const lastSyncAt = syncMeta?.value ?? null;
  const storedFreshness = classifyFreshness(lastSyncAt, now, staleHours);
  const syncCheckpoint = context.store.getSyncCheckpoint('github_sync');
  const syncIncomplete = syncCheckpoint !== null && syncCheckpoint.status !== 'ok';
  const freshness = syncIncomplete
    ? {
      ...storedFreshness,
      freshness: 'stale' as const,
      label: `latest synchronization attempt is ${String(syncCheckpoint.status)}; last successful sync ${storedFreshness.label}`,
    }
    : storedFreshness;
  const prCount = context.store.count('pull_requests');

  const prRows = context.db.prepare(
    `SELECT pr.id, pr.number, pr.title, pr.state, pr.failed_checks, pr.pending_checks,
            pr.review_decision, pr.last_sync_at, r.full_name AS repository_name
       FROM pull_requests pr
       LEFT JOIN repositories r ON r.id = pr.repository_id
      WHERE pr.state = 'open'
      ORDER BY pr.updated_at DESC LIMIT 500`,
  ).all() as Array<Record<string, unknown>>;

  for (const row of prRows) {
    const repository = row.repository_name ? String(row.repository_name) : null;
    const prNumber = Number(row.number);
    const prLastSync = row.last_sync_at ? String(row.last_sync_at) : null;
    const recordFreshness = classifyFreshness(prLastSync, now, staleHours);
    const prFreshness = freshness.freshness === 'stale' || recordFreshness.freshness === 'stale'
      ? freshness.freshness === 'stale' ? freshness : recordFreshness
      : freshness.freshness === 'unknown' || recordFreshness.freshness === 'unknown'
        ? freshness.freshness === 'unknown' ? freshness : recordFreshness
        : recordFreshness;
    const base = {
      repository,
      prNumber,
      projectName: null,
      lastSyncAt: freshness.freshness === 'stale' ? lastSyncAt : prLastSync,
      freshness: prFreshness.freshness,
      freshnessLabel: prFreshness.label,
    };

    const failed = Number(row.failed_checks || 0);
    if (failed > 0) {
      items.push({
        ...base, id: `failed-ci:${String(row.id)}`, kind: 'failed-ci', priority: 'critical',
        title: `#${prNumber} ${String(row.title)}`,
        detail: `${failed} failed check${failed === 1 ? '' : 's'} in ${repository || 'unknown repository'}`,
        evidence: evidenceFor('failed-ci'),
      });
    }

    const decision = row.review_decision ? String(row.review_decision).toUpperCase() : '';
    if (decision === 'CHANGES_REQUESTED') {
      items.push({
        ...base, id: `changes:${String(row.id)}`, kind: 'changes-requested', priority: 'needs-attention',
        title: `#${prNumber} ${String(row.title)}`,
        detail: 'Changes requested by a reviewer',
        evidence: evidenceFor('changes-requested'),
      });
    }
    if (decision === 'REVIEW_REQUIRED' || decision === '') {
      items.push({
        ...base, id: `awaiting:${String(row.id)}`, kind: 'awaiting-review', priority: 'informational',
        title: `#${prNumber} ${String(row.title)}`,
        detail: decision === '' ? 'Review state unknown; not assumed to be blocked' : 'Awaiting review',
        evidence: evidenceFor('awaiting-review'),
      });
    }

    const pending = Number(row.pending_checks || 0);
    if (pending > 0) {
      items.push({
        ...base, id: `pending:${String(row.id)}`, kind: 'pending-ci', priority: 'informational',
        title: `#${prNumber} ${String(row.title)}`,
        detail: `${pending} check${pending === 1 ? '' : 's'} queued or in progress`,
        evidence: evidenceFor('pending-ci'),
      });
    }
  }

  if (prCount > 0 && freshness.freshness !== 'fresh') {
    items.push({
      id: 'stale-sync:github', kind: 'stale-sync', priority: 'needs-attention',
      title: 'GitHub synchronization is stale',
      detail: `${prCount} synchronized PR${prCount === 1 ? '' : 's'} · ${freshness.label}`,
      repository: null, prNumber: null, projectName: null,
      lastSyncAt, freshness: freshness.freshness, freshnessLabel: freshness.label,
      evidence: evidenceFor('stale-sync'),
    });
  } else if (prCount === 0) {
    notes.push('No GitHub data has been synchronized; PR attention signals are unavailable, not empty successes.');
  }

  const checkpoints = context.db.prepare('SELECT * FROM sync_checkpoints ORDER BY updated_at DESC LIMIT 100').all() as Array<Record<string, unknown>>;
  for (const cp of checkpoints) {
    if (String(cp.status) !== 'error') continue;
    const source = String(cp.source);
    const kind: AttentionKind = source.startsWith('collector') ? 'collector-failure' : 'git-sync-failure';
    const cpFreshness = classifyFreshness(cp.last_attempt_at ? String(cp.last_attempt_at) : null, now, staleHours);
    items.push({
      id: `${kind}:${source}`, kind, priority: 'needs-attention',
      title: source + ' reported a failure',
      detail: String(cp.message || 'No detail recorded'),
      repository: null, prNumber: null, projectName: null,
      lastSyncAt: cp.last_attempt_at ? String(cp.last_attempt_at) : null,
      freshness: cpFreshness.freshness, freshnessLabel: cpFreshness.label,
      evidence: evidenceFor(kind),
    });
  }

  if (includeDatabaseCheck) {
    try {
      const result = context.db.prepare('PRAGMA quick_check').get() as { quick_check?: string } | undefined;
      if (result?.quick_check && result.quick_check !== 'ok') {
        items.push({
          id: 'database-warning:integrity', kind: 'database-warning', priority: 'critical',
          title: 'Database integrity warning',
          detail: result.quick_check,
          repository: null, prNumber: null, projectName: null,
          lastSyncAt: null, freshness: 'unknown', freshnessLabel: 'not time-bound',
          evidence: evidenceFor('database-warning'),
        });
      }
    } catch {
      notes.push('Database integrity check could not be performed; no result is claimed.');
    }
  }

  if (includeProjects) {
    const cutoff = new Date(now.getTime() - staleProjectDays * 86_400_000).toISOString();
    const staleRows = context.db.prepare(
      'SELECT id, name, last_activity_at FROM projects WHERE last_activity_at IS NOT NULL AND last_activity_at < ? ORDER BY last_activity_at ASC LIMIT 50',
    ).all(cutoff) as Array<Record<string, unknown>>;
    for (const row of staleRows) {
      items.push({
        id: `stale-project:${String(row.id)}`, kind: 'stale-project', priority: 'informational',
        title: String(row.name),
        detail: `No observed activity since ${String(row.last_activity_at)}. Inactivity is not a deletion recommendation.`,
        repository: null, prNumber: null, projectName: String(row.name),
        lastSyncAt: null, freshness: 'unknown', freshnessLabel: 'not time-bound',
        evidence: evidenceFor('stale-project'),
      });
    }
  }

  items.sort((a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority]);
  return {
    generatedAt: now.toISOString(),
    items,
    counts: {
      critical: items.filter((item) => item.priority === 'critical').length,
      'needs-attention': items.filter((item) => item.priority === 'needs-attention').length,
      informational: items.filter((item) => item.priority === 'informational').length,
    },
    notes,
  };
}
