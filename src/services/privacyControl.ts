/**
 * Privacy Control Center: exclusions, per-project opt-out, an accurate preview
 * of configured collection, and a read-only secret audit. All findings are
 * reported without revealing secret material and no audit writes records.
 */

import { randomUUID } from 'crypto';
import { closeSync, existsSync, openSync, readFileSync, readSync, renameSync, unlinkSync, writeFileSync, writeSync } from 'fs';
import { StringDecoder } from 'string_decoder';
import type { ServiceContext } from './context.js';
import type { Store } from '../core/db/store.js';
import { loadConfig, saveConfig, type AppConfig } from '../core/config/config.js';
import { containsSuspectedSecret, redactSecrets } from '../core/secrets/redaction.js';
import { detectEnvironment, type DetectedEnvironment } from '../core/env/detect.js';
import { getPlatformAdapter } from '../platform/index.js';
import type { ShellStatus } from '../shell/powershell.js';
import { withSpoolLockSync } from '../shell/spoolLock.js';
import { getConfigPath } from '../core/paths/paths.js';
import type { ProjectMatch } from './projects.js';

const OPT_OUT_KEY = 'privacy.opted_out_projects';
export function normalizeExclusionPattern(pattern: string): string | null {
  const trimmed = pattern.trim();
  if (!trimmed || /[\r\n\0*?]/.test(trimmed)) return null;
  const normalized = trimmed.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  if (normalized.length < 2 || normalized === '.' || normalized === '..' || normalized === '/') return null;
  if (/^[a-z]:$/.test(normalized)) return null;
  return normalized;
}

export function addExclusion(pattern: string, store: Store, configPath?: string): { ok: boolean; message: string; exclusions: string[] } {
  const config = loadConfig(configPath);
  const normalized = normalizeExclusionPattern(pattern);
  if (!normalized) return { ok: false, message: 'Invalid exclusion pattern. Use a directory name or a specific path.', exclusions: config.exclusions };
  if (config.exclusions.some((item) => normalizeExclusionPattern(item) === normalized)) {
    scrubSpoolForConfig(config, store);
    return { ok: true, message: `Exclusion already present: ${normalized}`, exclusions: config.exclusions };
  }
  config.exclusions.push(normalized);
  saveConfig(config, configPath);
  scrubSpoolForConfig(config, store);
  return { ok: true, message: `Exclusion added: ${normalized}`, exclusions: config.exclusions };
}

export function removeExclusion(pattern: string, configPath?: string): { ok: boolean; message: string; exclusions: string[] } {
  const config = loadConfig(configPath);
  const normalized = normalizeExclusionPattern(pattern);
  if (!normalized) return { ok: false, message: 'Invalid exclusion pattern.', exclusions: config.exclusions };
  const next = config.exclusions.filter((item) => normalizeExclusionPattern(item) !== normalized);
  if (next.length === config.exclusions.length) return { ok: false, message: `Exclusion not found: ${normalized}`, exclusions: config.exclusions };
  config.exclusions = next;
  saveConfig(config, configPath);
  return { ok: true, message: `Exclusion removed: ${normalized}`, exclusions: next };
}

export function normalizePathForMatch(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

export function isExcludedPath(path: string, exclusions: string[] = loadConfig().exclusions): boolean {
  const normalized = normalizePathForMatch(path);
  const segments = normalized.split('/').filter(Boolean);
  for (const raw of exclusions) {
    const pattern = normalizeExclusionPattern(raw);
    if (!pattern) continue;
    if (pattern.includes('/')) {
      if (normalized === pattern || normalized.startsWith(pattern + '/')) return true;
    } else if (segments.includes(pattern)) {
      return true;
    }
  }
  return false;
}

/** Legacy opt-outs stored by early v0.4 builds in `user_config`. */
function legacyOptOutPaths(store: Store): string[] {
  try {
    const parsed: unknown = JSON.parse(store.getUserConfig(OPT_OUT_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Config is authoritative so the shell hook can read the same opt-out state
 * before writing to the spool. Legacy database values are still honoured.
 */
export function getOptedOutPaths(store: Store): string[] {
  const config = loadConfig();
  return config.optedOutProjects.length > 0
    ? config.optedOutProjects.map(normalizePathForMatch)
    : legacyOptOutPaths(store).map(normalizePathForMatch);
}

function isOptedOutByConfig(config: AppConfig, path: string): boolean {
  const normalized = normalizePathForMatch(path);
  return config.optedOutProjects.some((raw) => {
    const candidate = normalizePathForMatch(raw);
    return normalized === candidate || normalized.startsWith(candidate + '/');
  });
}

export function isOptedOut(store: Store, path: string): boolean {
  const config = loadConfig();
  if (config.optedOutProjects.length > 0) return isOptedOutByConfig(config, path);
  const normalized = normalizePathForMatch(path);
  return legacyOptOutPaths(store).some((raw) => {
    const candidate = normalizePathForMatch(raw);
    return normalized === candidate || normalized.startsWith(candidate + '/');
  });
}

/** Single check used by collectors and v0.4 services before any persistence. */
export function isSuppressed(store: Store, path: string | null | undefined, exclusions?: string[]): boolean {
  if (!path) return false;
  return isOptedOut(store, path) || isExcludedPath(path, exclusions);
}

/**
 * Remove already-captured command/prompt records for suppressed directories.
 * The JSONL spool is a persistence boundary; filtering here complements the
 * pre-write hook check and the ingestion guard.
 */
export function scrubSpoolForConfig(config: AppConfig, store: Store): number {
  const spool = getPlatformAdapter().shellPaths.logPath;
  if (!existsSync(spool)) return 0;
  return withSpoolLockSync(spool, () => {
    if (!existsSync(spool)) return 0;
    const temp = `${spool}.${randomUUID()}.tmp`;
    let inputFd: number | null = null;
    let outputFd: number | null = null;
    let tempCreated = false;
    let removed = 0;
    let pending: string[] = [];
    let pendingHasContent = false;
    const decoder = new StringDecoder('utf8');
    const chunk = Buffer.allocUnsafe(64 * 1024);

    const writeKeptLine = (line: string): void => {
      const bytes = Buffer.from(`${line}\n`, 'utf-8');
      let offset = 0;
      while (offset < bytes.length) {
        offset += writeSync(outputFd!, bytes, offset, bytes.length - offset);
      }
    };

    const processLine = (line: string): void => {
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (line.trim() === '') return;
      let record: { kind?: string; cwd?: string };
      try {
        record = JSON.parse(line) as { kind?: string; cwd?: string };
      } catch {
        writeKeptLine(line);
        return;
      }
      const suppressed = (record.kind === 'command' || record.kind === 'prompt_at')
        && Boolean(record.cwd)
        && (isExcludedPath(record.cwd!, config.exclusions) || isOptedOutByConfig(config, record.cwd!));
      if (suppressed) removed++;
      else writeKeptLine(line);
    };

    const appendLinePart = (part: string): void => {
      if (pendingHasContent || part.trim() !== '') {
        pending.push(part);
        pendingHasContent = true;
      }
    };

    const processText = (text: string): void => {
      let start = 0;
      let newline = text.indexOf('\n', start);
      while (newline !== -1) {
        appendLinePart(text.slice(start, newline));
        if (pendingHasContent) processLine(pending.join(''));
        pending = [];
        pendingHasContent = false;
        start = newline + 1;
        newline = text.indexOf('\n', start);
      }
      appendLinePart(text.slice(start));
    };

    try {
      inputFd = openSync(spool, 'r');
      outputFd = openSync(temp, 'wx', 0o600);
      tempCreated = true;
      let bytesRead = readSync(inputFd, chunk, 0, chunk.length, null);
      while (bytesRead > 0) {
        processText(decoder.write(chunk.subarray(0, bytesRead)));
        bytesRead = readSync(inputFd, chunk, 0, chunk.length, null);
      }
      processText(decoder.end());
      if (pendingHasContent) processLine(pending.join(''));
      const inputToClose = inputFd;
      inputFd = null;
      closeSync(inputToClose);
      const outputToClose = outputFd;
      outputFd = null;
      closeSync(outputToClose);
      if (removed > 0) {
        store.resetIngestionCheckpointsForFile(spool);
        renameSync(temp, spool);
        tempCreated = false;
      } else {
        unlinkSync(temp);
        tempCreated = false;
      }
      return removed;
    } catch (error) {
      if (inputFd !== null) closeSync(inputFd);
      if (outputFd !== null) closeSync(outputFd);
      if (tempCreated) unlinkSync(temp);
      throw new Error(`Failed to scrub captured activity spool: ${String(error)}`);
    }
  });
}

export function setProjectOptOut(
  store: Store,
  path: string,
  optedOut: boolean,
): { ok: boolean; message: string; optedOut: boolean } {
  const normalized = normalizePathForMatch(path);
  if (!normalized || normalized.length < 2) return { ok: false, message: 'Invalid project path.', optedOut: false };
  const config = loadConfig();
  const current = (config.optedOutProjects.length > 0 ? config.optedOutProjects : legacyOptOutPaths(store)).map(normalizePathForMatch);
  const next = optedOut
    ? Array.from(new Set([...current, normalized]))
    : current.filter((item) => item !== normalized);
  config.optedOutProjects = next;
  saveConfig(config);
  store.setUserConfig(OPT_OUT_KEY, JSON.stringify([]));
  if (optedOut) scrubSpoolForConfig(config, store);
  return {
    ok: true,
    message: optedOut ? `Project opted out of future tracking: ${normalized}` : `Project opt-out removed: ${normalized}`,
    optedOut,
  };
}

export interface PrivacyPreview {
  generatedAt: string;
  configPath: string;
  databasePath: string;
  categories: Array<{ name: string; status: string; detail: string }>;
  neverCollected: string[];
  retention: AppConfig['retention'];
  exclusions: string[];
  optOutCount: number;
  collectors: {
    git: boolean;
    githubCli: boolean;
    githubAuthenticated: boolean;
    powershell: boolean;
    shellModule: boolean;
    fileMonitoring: boolean;
    shellIntegration?: boolean;
    shellLabel?: string;
  };
  counts: Record<string, number>;
  notes: string[];
}

export function buildPrivacyPreview(
  context: ServiceContext,
  config: AppConfig = loadConfig(),
  dependencies: { environment?: DetectedEnvironment; shellStatus?: ShellStatus } = {},
): PrivacyPreview {
  const adapter = getPlatformAdapter();
  const env = dependencies.environment ?? detectEnvironment();
  const shell = dependencies.shellStatus ?? adapter.shellIntegration.getStatus();
  const windowsShell = env.powershell?.pwshAvailable || env.powershell?.powershell5Available || false;
  const shellAvailable = adapter.capabilities.family === 'windows'
    ? windowsShell
    : (env.shells && env.shells.length > 0 ? env.shells.some((item) => item.available) : adapter.shellIntegration.isAvailable());
  const count = (table: Parameters<Store['count']>[0]): number => {
    try { return context.store.count(table); } catch { return 0; }
  };
  const lastSync = context.store.getSyncMetadata('github_last_sync')?.value ?? null;
  const categories: PrivacyPreview['categories'] = [
    { name: 'Project names and local paths', status: config.tracking.enabled ? 'collected' : 'scan-only', detail: `${count('projects')} project record(s) · scan roots: ${config.scanRoots.length}` },
    { name: 'Repository metadata', status: 'collected', detail: `${count('repositories')} repository record(s); remote URLs only as identity` },
    { name: 'Branch and commit metadata', status: 'collected', detail: `${count('branch_observations')} branch record(s), ${count('commits')} commit record(s); no file contents or diffs` },
    { name: 'Working-tree observations', status: 'collected', detail: 'Counts and flags only; no file contents' },
    { name: 'GitHub PR, review and check metadata', status: env.ghAuthenticated ? 'collected' : 'unavailable', detail: `${count('pull_requests')} PR(s), ${count('reviews')} review(s), ${count('check_runs')} check(s); last sync ${lastSync || 'never'}` },
    { name: 'Terminal command metadata', status: config.tracking.enabled ? 'collected' : 'not enabled', detail: `${count('terminal_commands')} command record(s); text is redacted before storage` },
    { name: 'Session metadata', status: config.tracking.enabled ? 'collected' : 'not enabled', detail: `${count('sessions')} session record(s)` },
    { name: 'Handoff snapshots', status: 'collected', detail: `${count('handoffs')} snapshot(s); structured references and redacted text only` },
    { name: 'Project lifecycle states', status: 'collected', detail: `${count('project_states')} state observation(s)` },
    { name: 'Worktree metadata', status: 'collected', detail: `${count('worktrees')} worktree record(s); paths, branch and HEAD only` },
    { name: 'File change events', status: config.tracking.fileMonitoring ? 'collected' : 'not enabled', detail: `${count('file_events')} event(s); paths and change types only` },
  ];
  return {
    generatedAt: context.now.toISOString(),
    configPath: getConfigPath(),
    databasePath: context.dbPath,
    categories,
    neverCollected: [
      'Terminal output streams',
      'Source-code contents, diffs or file contents',
      'GitHub authentication tokens',
      'Cloud telemetry, analytics or AI API requests',
      'Excluded projects, directories or opted-out projects',
    ],
    retention: config.retention,
    exclusions: config.exclusions,
    optOutCount: getOptedOutPaths(context.store).length,
    collectors: {
      git: env.gitAvailable,
      githubCli: env.ghAvailable,
      githubAuthenticated: env.ghAuthenticated,
      powershell: windowsShell,
      shellModule: shell.moduleExists,
      fileMonitoring: config.tracking.fileMonitoring,
      shellIntegration: Boolean(shellAvailable),
      shellLabel: adapter.capabilities.shellLabel,
    },
    counts: {
      projects: count('projects'), repositories: count('repositories'), commits: count('commits'),
      pullRequests: count('pull_requests'), handoffs: count('handoffs'), worktrees: count('worktrees'),
      terminalCommands: count('terminal_commands'), sessions: count('sessions'),
    },
    notes: [
      'Statuses reflect this machine\'s configuration and collectors, not generic claims.',
      'Adding an exclusion or opt-out stops future collection; existing records are not silently deleted.',
      'Review redaction and stored records with `dejavu privacy audit`.',
    ],
  };
}

export function formatPrivacyPreview(preview: PrivacyPreview): string {
  const lines: string[] = ['DEJAVU PRIVACY PREVIEW', `Generated: ${preview.generatedAt}`];
  lines.push('', 'COLLECTION CATEGORIES');
  for (const category of preview.categories) lines.push(`  ${category.name}: ${category.status} — ${category.detail}`);
  lines.push('', 'NEVER COLLECTED');
  for (const item of preview.neverCollected) lines.push(`  - ${item}`);
  lines.push('', 'COLLECTOR AVAILABILITY');
  lines.push(`  Git: ${preview.collectors.git} · GitHub CLI: ${preview.collectors.githubCli} · authenticated: ${preview.collectors.githubAuthenticated}`);
  if (preview.collectors.shellLabel && preview.collectors.shellLabel !== 'PowerShell') {
    lines.push(`  ${preview.collectors.shellLabel}: ${preview.collectors.shellIntegration ?? preview.collectors.powershell} · hooks installed: ${preview.collectors.shellModule} · file monitoring: ${preview.collectors.fileMonitoring}`);
  } else {
    lines.push(`  PowerShell: ${preview.collectors.powershell} · module installed: ${preview.collectors.shellModule} · file monitoring: ${preview.collectors.fileMonitoring}`);
  }
  lines.push('', 'RETENTION');
  for (const [key, value] of Object.entries(preview.retention)) lines.push(`  ${key}: ${value === null ? 'forever' : value + ' days'}`);
  lines.push('', `EXCLUSIONS (${preview.exclusions.length}): ${preview.exclusions.join(', ') || 'none'}`);
  lines.push(`PROJECT OPT-OUTS: ${preview.optOutCount}`);
  lines.push('', 'NOTES');
  for (const note of preview.notes) lines.push(`  - ${note}`);
  return lines.join('\n');
}

export interface PrivacyFinding {
  recordType: string;
  safeId: string;
  field: string;
  location: string;
}

/** Read-only audit. No secret value is returned, logged or rewritten. */
export function auditStoredRecords(context: ServiceContext): PrivacyFinding[] {
  const findings: PrivacyFinding[] = [];
  const targets: Array<{ table: string; fields: string[] }> = [
    { table: 'terminal_commands', fields: ['command', 'cwd'] },
    { table: 'commits', fields: ['message', 'author'] },
    { table: 'pull_requests', fields: ['title'] },
    { table: 'reviews', fields: ['body'] },
    { table: 'handoffs', fields: ['snapshot_json', 'evidence_json'] },
    { table: 'project_states', fields: ['reason', 'evidence_json'] },
    { table: 'worktrees', fields: ['path'] },
  ];
  for (const target of targets) {
    let rows: Array<Record<string, unknown>> = [];
    try {
      rows = context.db.prepare(`SELECT * FROM ${target.table} LIMIT 200`).all() as Array<Record<string, unknown>>;
    } catch {
      continue;
    }
    rows.forEach((row, index) => {
      for (const field of target.fields) {
        const value = row[field];
        if (typeof value !== 'string' || !containsSuspectedSecret(value)) continue;
        const safeId = row.id !== undefined
          ? redactSecrets(String(row.id)).slice(0, 48)
          : `#${index + 1}`;
        findings.push({ recordType: target.table, safeId, field, location: `${target.table}.${field}` });
      }
    });
  }
  return findings.slice(0, 100);
}

export function formatPrivacyFindings(findings: PrivacyFinding[]): string {
  const lines: string[] = ['STORED RECORD AUDIT (read-only)'];
  if (findings.length === 0) {
    lines.push('  No suspected secret patterns were found in the sampled stored records.');
    lines.push('  This is a bounded sample, not a guarantee that no secret exists.');
  } else {
    lines.push(`  ${findings.length} suspected finding(s). Secret values are never displayed.`);
    for (const finding of findings) {
      lines.push(`  ${finding.recordType}\tid=${finding.safeId}\tfield=${finding.field}\t${finding.location}`);
    }
    lines.push('  Review the source manually and remove the record explicitly; this audit changes nothing.');
  }
  return lines.join('\n');
}

export interface ForgottenProject {
  project: ProjectMatch;
  preview: Record<string, number>;
  preserved: string[];
  applied: boolean;
}

/** Literal, separator-bounded path match: no LIKE wildcards from `_` or `%`. */
function literalPathClause(column: string): string {
  return `lower(replace(${column}, '\\', '/')) = ? OR substr(lower(replace(${column}, '\\', '/')), 1, length(?) + 1) = ? || '/'`;
}

function literalPathParams(projectPath: string): unknown[] {
  return [projectPath, projectPath, projectPath];
}

function forgetCounts(context: ServiceContext, project: ProjectMatch): Record<string, number> {
  const repo = context.store.findRepositoryForPath(project.path);
  const projectPath = normalizePathForMatch(project.path);
  const clause = literalPathClause('c.cwd');
  const params = literalPathParams(projectPath);
  const count = (sql: string, values: unknown[]): number =>
    Number((context.db.prepare(sql).get(...values) as { total: number }).total || 0);
  return {
    activity_events_project: count('SELECT COUNT(*) AS total FROM activity_events WHERE project_id = ?', [project.id]),
    activity_events_repository: repo ? count('SELECT COUNT(*) AS total FROM activity_events WHERE repository_id = ?', [repo.id]) : 0,
    file_events: count('SELECT COUNT(*) AS total FROM file_events WHERE project_id = ?', [project.id]),
    handoffs: count('SELECT COUNT(*) AS total FROM handoffs WHERE project_id = ?', [project.id]),
    project_states: count('SELECT COUNT(*) AS total FROM project_states WHERE project_id = ?', [project.id]),
    worktrees: repo ? count('SELECT COUNT(*) AS total FROM worktrees WHERE repository_id = ?', [repo.id]) : 0,
    commits: repo ? count('SELECT COUNT(*) AS total FROM commits WHERE repository_id = ?', [repo.id]) : 0,
    git_status_observations: repo ? count('SELECT COUNT(*) AS total FROM git_status_observations WHERE repository_id = ?', [repo.id]) : 0,
    terminal_commands: count(`SELECT COUNT(*) AS total FROM terminal_commands c WHERE ${literalPathClause('c.cwd')}`, params),
    sessions: count(
      `SELECT COUNT(*) AS total FROM sessions s
        WHERE EXISTS (SELECT 1 FROM terminal_commands c WHERE c.session_id = s.id AND ${clause})
          AND NOT EXISTS (SELECT 1 FROM terminal_commands c WHERE c.session_id = s.id AND NOT (${clause}))`,
      [...params, ...params],
    ),
  };
}

/**
 * Explicit, preview-first, project-scoped deletion. Repository identities and
 * synchronized PR metadata are preserved deliberately; use `dejavu purge` for
 * a global, confirmation-gated purge instead of a second purge implementation.
 */
export function forgetProject(context: ServiceContext, project: ProjectMatch, confirmed: boolean): ForgottenProject {
  const preview = forgetCounts(context, project);
  const preserved = ['projects identity row (until explicit removal)', 'repositories and synchronized PR/review/check metadata', 'config and migration history'];
  if (!confirmed) return { project, preview, preserved, applied: false };
  const repo = context.store.findRepositoryForPath(project.path);
  const projectPath = normalizePathForMatch(project.path);
  const clause = literalPathClause('c.cwd');
  const params = literalPathParams(projectPath);
  context.db.transaction(() => {
    context.db.prepare('DELETE FROM handoffs WHERE project_id = ?').run(project.id);
    context.db.prepare('DELETE FROM project_states WHERE project_id = ?').run(project.id);
    context.db.prepare('DELETE FROM file_events WHERE project_id = ?').run(project.id);
    context.db.prepare('DELETE FROM activity_events WHERE project_id = ?').run(project.id);
    if (repo) {
      context.db.prepare('DELETE FROM worktrees WHERE repository_id = ?').run(repo.id);
      context.db.prepare('DELETE FROM git_status_observations WHERE repository_id = ?').run(repo.id);
      context.db.prepare('DELETE FROM commits WHERE repository_id = ?').run(repo.id);
      context.db.prepare('DELETE FROM activity_events WHERE repository_id = ?').run(repo.id);
    }
    const sessions = context.db.prepare(
      `SELECT DISTINCT c.session_id AS session_id FROM terminal_commands c WHERE ${clause}`,
    ).all(...params) as Array<{ session_id: string }>;
    context.db.prepare(`DELETE FROM terminal_commands WHERE ${literalPathClause('cwd')}`).run(...literalPathParams(projectPath));
    for (const session of sessions) {
      context.db.prepare(
        'DELETE FROM sessions WHERE id = ? AND NOT EXISTS (SELECT 1 FROM terminal_commands WHERE session_id = sessions.id)',
      ).run(session.session_id);
    }
  })();
  return { project, preview, preserved, applied: true };
}
