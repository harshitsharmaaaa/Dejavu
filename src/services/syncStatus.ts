/**
 * Read-only synchronization status. Combines checkpoint records with actual
 * collector availability; a partial sync is never presented as fully complete.
 */

import type { ServiceContext } from './context.js';
import { classifyFreshness } from './time.js';
import { detectEnvironment, type DetectedEnvironment } from '../core/env/detect.js';
import { getPlatformAdapter } from '../platform/index.js';
import { redactSecrets } from '../core/secrets/redaction.js';

export interface SyncSourceStatus {
  source: string;
  status: string;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  freshness: string;
  message: string;
  itemCount: number;
  checkpointCursor: string | null;
}

export interface SyncStatusReport {
  generatedAt: string;
  lastSuccessfulSync: string | null;
  lastAttemptedSync: string | null;
  sources: SyncSourceStatus[];
  unavailableSources: string[];
  partial: boolean;
  authentication: { githubCli: boolean; authenticated: boolean; git: boolean; powershell: boolean };
  retryInfo: string[];
  pendingWork: string[];
  notes: string[];
}

export interface SyncStatusOptions {
  now?: Date;
  environment?: DetectedEnvironment;
}

function maxTimestamp(values: Array<string | null>): string | null {
  const valid = values.filter((value): value is string => Boolean(value));
  return valid.length > 0 ? valid.sort((a, b) => b.localeCompare(a))[0] : null;
}

export function buildSyncStatus(context: ServiceContext, options: SyncStatusOptions = {}): SyncStatusReport {
  const now = options.now || context.now;
  const env = options.environment ?? detectEnvironment();
  const rows = context.db.prepare('SELECT * FROM sync_checkpoints ORDER BY updated_at DESC LIMIT 50').all() as Array<Record<string, unknown>>;
  const sources: SyncSourceStatus[] = rows.map((row) => {
    const lastSuccess = row.last_success_at ? String(row.last_success_at) : null;
    // A failed first attempt is not a successful synchronization: freshness
    // is derived only from last_success_at. Attempts are reported separately.
    const freshness = classifyFreshness(lastSuccess, now);
    return {
      source: String(row.source),
      status: String(row.status),
      lastAttemptAt: row.last_attempt_at ? String(row.last_attempt_at) : null,
      lastSuccessAt: lastSuccess,
      freshness: freshness.freshness,
      message: redactSecrets(row.message ? String(row.message) : ''),
      itemCount: Number(row.item_count || 0),
      checkpointCursor: row.cursor ? String(row.cursor) : null,
    };
  });
  const syncMeta = context.store.getSyncMetadata('github_last_sync')?.value ?? null;
  const lastSuccess = maxTimestamp([syncMeta, ...sources.map((source) => source.lastSuccessAt)]);
  const lastAttempt = maxTimestamp(sources.map((source) => source.lastAttemptAt));
  const unavailableSources: string[] = [];
  if (!env.gitAvailable) unavailableSources.push('git executable');
  if (!env.ghAvailable) unavailableSources.push('GitHub CLI');
  else if (!env.ghAuthenticated) unavailableSources.push('GitHub authentication');
  const adapter = getPlatformAdapter();
  const windowsPowerShell = Boolean(env.powershell?.pwshAvailable || env.powershell?.powershell5Available);
  const shellAvailable = env.shells && env.shells.length > 0
    ? env.shells.some((item) => item.available)
    : windowsPowerShell;
  if (!shellAvailable) {
    unavailableSources.push(adapter.capabilities.family === 'windows' ? 'PowerShell tracking' : `${adapter.capabilities.shellLabel} tracking`);
  }

  const retryInfo: string[] = [];
  const pendingWork: string[] = [];
  for (const source of sources) {
    if (/rate limit/i.test(source.message)) retryInfo.push(`${source.source}: rate limit recorded; retry was bounded.`);
    if (source.status === 'partial' || source.status === 'error') {
      pendingWork.push(`${source.source}: ${source.status} — ${source.message || 'no detail recorded'}`);
    }
  }
  const staleEvents = Number(
    (context.db.prepare("SELECT COUNT(*) AS total FROM activity_events WHERE sync_status IN ('stale','error')").get() as { total: number }).total || 0,
  );
  if (staleEvents > 0) pendingWork.push(`${staleEvents} activity event(s) carry stale/error sync status.`);
  if (sources.length === 0) pendingWork.push('No synchronization checkpoint has been recorded yet.');
  if (!syncMeta && context.store.count('pull_requests') > 0) {
    pendingWork.push('Pull requests exist without a recorded successful GitHub synchronization timestamp.');
  }

  return {
    generatedAt: now.toISOString(),
    lastSuccessfulSync: lastSuccess,
    lastAttemptedSync: lastAttempt,
    sources,
    unavailableSources,
    partial: sources.some((source) => source.status !== 'ok' && source.status !== 'unknown'),
    authentication: {
      githubCli: env.ghAvailable,
      authenticated: env.ghAuthenticated,
      git: env.gitAvailable,
      // Legacy field name preserved for API compatibility; on macOS this
      // reflects native Zsh/Bash/Fish shell availability.
      powershell: shellAvailable,
    },
    retryInfo,
    pendingWork,
    notes: [
      'A partial checkpoint is reported as partial; it is never rendered as a successful sync.',
      'Checkpoint cursors are freshness markers and never skip review or check enrichment.',
      'No credential or token value is displayed by this status report.',
      'Attempt/success history covers checkpointed sources only; Git and ingestion runs without a checkpoint are not inferred from its absence.',
    ],
  };
}

export function formatSyncStatus(report: SyncStatusReport): string {
  const lines: string[] = ['DEJAVU SYNC STATUS', `Generated: ${report.generatedAt}`];
  lines.push('', `Last successful sync (checkpointed sources): ${report.lastSuccessfulSync || 'not recorded for checkpointed sources'}`);
  lines.push(`Last attempted sync (checkpointed sources):  ${report.lastAttemptedSync || 'no checkpointed attempt recorded'}`);
  lines.push(`Overall:              ${report.partial ? 'PARTIAL / INCOMPLETE' : 'complete or not yet run'}`);
  lines.push('', 'SOURCES');
  if (report.sources.length === 0) lines.push('  No checkpoints recorded.');
  for (const source of report.sources) {
    lines.push(`  ${source.source}: ${source.status} · freshness ${source.freshness} · items ${source.itemCount}`);
    lines.push(`    attempted ${source.lastAttemptAt || 'unknown'} · succeeded ${source.lastSuccessAt || 'never'}`);
    if (source.message) lines.push(`    ${source.message}`);
  }
  lines.push('', 'AUTHENTICATION / COLLECTORS');
  const adapter = getPlatformAdapter();
  const shellLine = adapter.capabilities.family === 'windows'
    ? `PowerShell: ${report.authentication.powershell}`
    : `${adapter.capabilities.shellLabel}: ${report.authentication.powershell}`;
  lines.push(`  Git: ${report.authentication.git} · GitHub CLI: ${report.authentication.githubCli} · authenticated: ${report.authentication.authenticated} · ${shellLine}`);
  if (report.unavailableSources.length > 0) lines.push(`  Unavailable: ${report.unavailableSources.join(', ')}`);
  if (report.retryInfo.length > 0) {
    lines.push('', 'RETRY / RATE LIMIT');
    for (const item of report.retryInfo) lines.push('  - ' + item);
  }
  if (report.pendingWork.length > 0) {
    lines.push('', 'PENDING WORK');
    for (const item of report.pendingWork) lines.push('  - ' + item);
  }
  lines.push('', 'NOTES');
  for (const note of report.notes) lines.push('  - ' + note);
  return lines.join('\n');
}
