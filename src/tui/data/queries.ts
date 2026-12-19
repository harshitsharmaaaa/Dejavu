/**
 * Single data-access layer for the whole TUI.
 *
 * Views never open the database themselves. Every read is limited/paginated,
 * joined once here, and converted into a typed snapshot so presentation code
 * stays free of SQL and business logic.
 */

import type Database from 'better-sqlite3';
import { execFile } from 'child_process';
import { existsSync } from 'fs';
import { release } from 'os';
import { openDatabase } from '../../core/db/database.js';
import { runMigrations } from '../../core/db/migrations.js';
import { Store } from '../../core/db/store.js';
import { getAppDataDir, getDatabasePath } from '../../core/paths/paths.js';
import { parseGitHubAuthStatus } from '../../core/env/detect.js';
import { getPlatformAdapter } from '../../platform/index.js';
import { activeShellName, detectMacShells } from '../../platform/macos/system/shells.js';
import type { ShellIntegrationStatus } from '../../platform/types.js';
import { isAdminCommand, isFixturePath } from '../lib/filters.js';
import { localDateKey, normalizeQuery } from '../lib/search.js';
import { loadConfig } from '../../core/config/config.js';
import { getStoredHandoff } from '../../services/handoff.js';
import { classifyAllProjects } from '../../services/lifecycle.js';
import type { ContextIntelligence, PlatformDiagnostics } from '../types.js';
import type {
  AttentionItem,
  BranchRecord,
  CheckStatus,
  CommandRecord,
  CommitRecord,
  DashboardSnapshot,
  DayBucket,
  EventRecord,
  ProjectRecord,
  PullRequestRecord,
  RepositoryRecord,
  ReviewStatus,
  SearchResult,
  SessionRecord,
} from '../types.js';
import { checkStatus, reviewStatus } from '../lib/filters.js';
import { buildAttention as buildAttentionService } from '../../services/attention.js';
import { parseSearchQuery, unifiedSearch } from '../../services/search.js';
import { buildFollowUps as buildFollowUpsService } from '../../services/followups.js';
import type { FollowUpRecord } from '../types.js';

const LIMITS = {
  projects: 200,
  repositories: 200,
  commits: 300,
  branches: 300,
  prs: 600,
  events: 300,
  sessions: 100,
  commands: 300,
  search: 80,
} as const;

type Db = InstanceType<typeof Database>;
type Row = Record<string, unknown>;

function text(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

function nullableText(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

function number(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function groupedCounts(db: Db, sql: string): Map<string, number> {
  const result = new Map<string, number>();
  for (const row of db.prepare(sql).all() as Row[]) result.set(text(row.key), number(row.total));
  return result;
}

function latestBranches(db: Db): Map<string, string> {
  const result = new Map<string, string>();
  const rows = db.prepare(
    'SELECT repository_id, branch FROM branch_observations ORDER BY last_seen_at DESC',
  ).all() as Row[];
  for (const row of rows) {
    const key = text(row.repository_id);
    if (!result.has(key)) result.set(key, text(row.branch));
  }
  return result;
}

/**
 * Process-based diagnostics collected off the snapshot path.
 *
 * `loadSnapshot()` must stay free of synchronous subprocess probes (`gh`,
 * shell `--version`, `launchctl`): the dashboard calls it on every refresh and
 * render tick, and a slow probe would freeze terminal input. `refreshDiagnosticsProbe()`
 * gathers these results asynchronously and `loadSnapshot()` reads the latest
 * cache; before the first probe completes, safe probe-free defaults are shown.
 */
interface TuiEnvironmentProbe {
  osRelease: string;
  shell: string;
  shells: ReturnType<typeof detectMacShells>;
  ghAvailable: boolean;
  ghAuthenticated: boolean;
}

interface DiagnosticsCache {
  environment: TuiEnvironmentProbe | null;
  shellStatus: ShellIntegrationStatus | null;
  background: { installed: boolean; loaded: boolean } | null;
}

let diagnosticsCache: DiagnosticsCache | null = null;
let diagnosticsRefresh: Promise<void> | null = null;

function execProbe(cmd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, {
        encoding: 'utf-8',
        timeout: 1500,
        maxBuffer: 1024 * 256,
        windowsHide: true,
        env: { ...process.env, GH_NO_UPDATE_NOTIFIER: '1' },
      }, (error, stdout, stderr) => {
        if (error) { resolve(null); return; }
        const combined = `${stdout ?? ''}${stderr ?? ''}`.trim();
        resolve(combined.length > 0 ? combined : null);
      });
    } catch {
      resolve(null);
    }
  });
}

async function detectTuiEnvironment(): Promise<TuiEnvironmentProbe> {
  const isMac = process.platform === 'darwin';
  const isWindows = process.platform === 'win32';
  const shell = isWindows
    ? (process.env.SHELL || 'powershell')
    : isMac
      ? activeShellName(process.env)
      : (process.env.SHELL || 'bash');
  const shells = isMac ? detectMacShells(process.env, { probeVersions: false }) : [];
  const ghVersion = await execProbe('gh', ['--version']);
  const ghAvailable = Boolean(ghVersion);
  let ghAuthenticated = false;
  if (ghAvailable) {
    const authStatus = await execProbe('gh', ['auth', 'status']);
    if (authStatus) ghAuthenticated = parseGitHubAuthStatus(authStatus).authenticated;
  }
  return { osRelease: release(), shell, shells, ghAvailable, ghAuthenticated };
}

/**
 * Refresh cached process-based diagnostics without blocking the render path.
 * Concurrent callers share one in-flight probe; failures keep safe defaults.
 */
export function refreshDiagnosticsProbe(): Promise<void> {
  if (diagnosticsRefresh) return diagnosticsRefresh;
  const adapter = getPlatformAdapter();
  diagnosticsRefresh = (async () => {
    let environment: TuiEnvironmentProbe | null = null;
    try { environment = await detectTuiEnvironment(); } catch { environment = null; }
    let shellStatus: ShellIntegrationStatus | null = null;
    try { shellStatus = adapter.shellIntegration.getStatus(); } catch { shellStatus = null; }
    let background: { installed: boolean; loaded: boolean } | null = null;
    try {
      const status = adapter.background.statusAsync
        ? await adapter.background.statusAsync()
        : adapter.background.status();
      background = { installed: status.installed, loaded: status.loaded };
    } catch {
      background = null;
    }
    diagnosticsCache = { environment, shellStatus, background };
  })().finally(() => {
    diagnosticsRefresh = null;
  });
  return diagnosticsRefresh;
}

function buildPlatformDiagnostics(
  environment: TuiEnvironmentProbe | null,
  lastSyncAt: string | null,
  probedShellStatus: ShellIntegrationStatus | null = null,
  probedBackground: { installed: boolean; loaded: boolean } | null = null,
): PlatformDiagnostics {
  const adapter = getPlatformAdapter();
  const capabilities = adapter.capabilities;
  // Probe-free: uses only filesystem state and the latest cached probe, so
  // error/fallback snapshots never spawn processes or leak raw errors.
  const shellPaths = adapter.shellPaths;
  const shellStatus = probedShellStatus ?? {
    isEnabled: false,
    isPaused: false,
    moduleExists: false,
    checkpointSource: shellPaths.checkpointSource,
    logPath: shellPaths.logPath,
  };
  const background = probedBackground ?? { installed: false, loaded: false };
  const activeShell = environment?.shell || (process.platform === 'darwin' ? activeShellName(process.env) : 'powershell');
  const shells = environment?.shells || [];
  return {
    os: capabilities.displayName,
    osRelease: environment?.osRelease || '',
    architecture: process.arch,
    platformFamily: capabilities.family,
    activeShell,
    shellLabel: capabilities.shellLabel,
    shells: shells.map((shell) => ({ name: shell.name, available: shell.available, active: shell.active })),
    shellIntegration: {
      enabled: shellStatus.isEnabled,
      paused: shellStatus.isPaused,
      hooksInstalled: shellStatus.moduleExists,
      checkpointSource: shellStatus.checkpointSource,
    },
    collector: {
      checkpointSource: shellStatus.checkpointSource,
      spoolPresent: existsSync(shellStatus.logPath),
      hooksInstalled: shellStatus.moduleExists,
      backgroundInstalled: background.installed,
      backgroundLoaded: background.loaded,
    },
    github: {
      cliAvailable: Boolean(environment?.ghAvailable),
      authenticated: Boolean(environment?.ghAuthenticated),
      lastSyncAt,
    },
    permissions: {
      requiresRoot: capabilities.requiresRoot,
      requiresFullDiskAccess: capabilities.requiresFullDiskAccess,
      dataDirectory: getAppDataDir(),
    },
    lastSyncAt,
  };
}

export function emptySnapshot(): DashboardSnapshot {
  return {
    generatedAt: new Date().toISOString(),
    dbPath: getDatabasePath(),
    projects: [],
    fixtures: [],
    repositories: [],
    commits: [],
    branches: [],
    prs: [],
    followUps: [],
    events: [],
    sessions: [],
    commands: [],
    counts: {
      projects: 0, fixtureProjects: 0, repositories: 0, commits: 0, branches: 0,
      prs: 0, openPrs: 0, mergedPrs: 0, failedChecksPrs: 0, reviewRequiredPrs: 0,
      pendingChecksPrs: 0, commands: 0, sessions: 0, events: 0, reviews: 0, checkRuns: 0,
    },
    activityByDay: [],
    attention: [],
    tracking: { isEnabled: false, isPaused: false },
    github: { lastSyncAt: null, hasData: false, isStale: true, syncedPrs: 0, syncedReviews: 0, syncedChecks: 0 },
    health: { database: 'unknown', github: 'unknown', tracking: 'unknown' },
    diagnostics: buildPlatformDiagnostics(null, null),
    context: {
      handoff: null, lifecycle: {}, worktreeCount: 0, handoffCount: 0,
      sync: { partial: false, lastSuccessAt: null, pending: 0 }, exclusions: 0,
    },
  };
}

/** v0.4 context intelligence: bounded, service-backed, no new SQL in views. */
function contextForSnapshot(store: Store, db: Db, projects: ProjectRecord[]): ContextIntelligence {
  const now = new Date();
  const context = { store, db, dbPath: getDatabasePath(), now };
  const stored = getStoredHandoff(context);
  const handoff = stored?.snapshot ? {
    projectName: stored.snapshot.project.name,
    branch: stored.snapshot.workingState.branch,
    generatedAt: stored.createdAt,
    confidence: stored.confidence,
    freshness: stored.freshness,
    nextSteps: stored.snapshot.continuation.nextSteps.slice(0, 3),
  } : null;
  const lifecycle: ContextIntelligence['lifecycle'] = {};
  // Cover exactly the genuine projects shown in this snapshot: no independent
  // cap and no fixture rows counted in the Projects subtitle.
  const visibleIds = new Set(projects.filter((project) => !isFixturePath(project.path)).map((project) => project.id));
  for (const report of classifyAllProjects(context, { now })) {
    if (!visibleIds.has(report.project.id)) continue;
    lifecycle[report.project.id] = { state: report.state, reason: report.reason, confidence: report.confidence };
  }
  const worktreeCount = Number(
    (db.prepare('SELECT COUNT(*) AS total FROM worktrees WHERE available = 1').get() as { total: number }).total || 0,
  );
  const checkpoints = db.prepare('SELECT status, last_success_at FROM sync_checkpoints LIMIT 50').all() as Row[];
  const successes = checkpoints.map((row) => nullableText(row.last_success_at)).filter((value): value is string => value !== null);
  return {
    handoff,
    lifecycle,
    worktreeCount,
    handoffCount: store.count('handoffs'),
    sync: {
      partial: checkpoints.some((row) => text(row.status) !== 'ok' && text(row.status) !== 'unknown'),
      lastSuccessAt: successes.sort((a, b) => b.localeCompare(a))[0] ?? null,
      pending: checkpoints.filter((row) => text(row.status) === 'partial' || text(row.status) === 'error').length,
    },
    exclusions: loadConfig().exclusions.length,
  };
}

function buildDayBuckets(events: EventRecord[], commits: CommitRecord[]): DayBucket[] {
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const buckets: DayBucket[] = [];
  for (let offset = 6; offset >= 0; offset--) {
    const day = new Date(today);
    day.setDate(today.getDate() - offset);
    const key = localDateKey(day.toISOString());
    buckets.push({ date: key, label: names[day.getDay()], count: 0, commits: 0 });
  }
  const index = new Map(buckets.map((bucket, i) => [bucket.date, i]));
  for (const event of events) {
    const at = index.get(localDateKey(event.occurredAt));
    if (at !== undefined) buckets[at].count++;
  }
  for (const commit of commits) {
    const at = index.get(localDateKey(commit.committedAt));
    if (at !== undefined) buckets[at].commits++;
  }
  return buckets;
}

/**
 * Attention is computed by the shared service so the CLI, the briefing and
 * the dashboard apply exactly the same documented priority rules.
 */
function attentionForSnapshot(store: Store, db: Db): AttentionItem[] {
  const report = buildAttentionService({ store, db, dbPath: getDatabasePath(), now: new Date() });
  return report.items.slice(0, 40).map((item) => ({
    kind: item.kind,
    priority: item.priority,
    prNumber: item.prNumber,
    repositoryName: item.repository || 'system',
    title: item.title,
    detail: item.detail,
    freshnessLabel: item.freshnessLabel,
    evidence: item.evidence,
  }));
}

/**
 * PR follow-ups from the shared service. Identity comes from recorded sync
 * metadata only, so snapshot loading stays free of subprocess probes.
 */
function followUpsForSnapshot(store: Store, db: Db): FollowUpRecord[] {
  try {
    const report = buildFollowUpsService(
      { store, db, dbPath: getDatabasePath(), now: new Date() },
      { login: store.getSyncMetadata('github_user')?.value ?? null },
    );
    return report.conversations.slice(0, 300).map((conversation) => {
      const target = conversation.lastOtherGithubId
        ? conversation.comments.find((comment) => comment.githubId === conversation.lastOtherGithubId) ?? null
        : null;
      return {
        key: conversation.key,
        kind: conversation.kind,
        repositoryName: conversation.repositoryFullName,
        prNumber: conversation.prNumber,
        prTitle: conversation.prTitle,
        prState: conversation.prState,
        prUrl: conversation.prUrl,
        status: conversation.status,
        reason: conversation.reason,
        latestActivityAt: conversation.latestActivityAt,
        lastOtherAuthor: conversation.lastOtherAuthor,
        lastOtherSnippet: conversation.lastOtherBody
          ? conversation.lastOtherBody.replace(/\s+/g, ' ').trim().slice(0, 180)
          : null,
        threadResolved: conversation.threadResolved,
        threadOutdated: conversation.threadOutdated === true,
        threadPath: conversation.threadPath,
        participantCount: conversation.participants.length,
        commentCount: conversation.comments.length,
        isNew: conversation.isNew,
        snoozed: conversation.snoozed,
        dismissed: conversation.dismissed,
        replyTargetGithubId: conversation.lastOtherGithubId,
        replyTargetKind: target?.kind ?? null,
        replyTargetAuthor: target?.author ?? conversation.lastOtherAuthor,
        threadLines: conversation.comments.slice(0, 30).map((comment) =>
          `@${comment.author || 'unknown'} · ${comment.createdAt || 'unknown time'}${comment.path ? ` · ${comment.path}:${comment.line ?? ''}` : ''} — ${(comment.body || '(no body recorded)').replace(/\s+/g, ' ').trim().slice(0, 220)}`),
      };
    });
  } catch {
    return [];
  }
}

/** Load one consistent snapshot of all dashboard data. */
export function loadSnapshot(): DashboardSnapshot {
  let db: Db | null = null;
  try {
    db = openDatabase();
    runMigrations(db);
    const store = new Store(db);

    const commitCounts = groupedCounts(db, 'SELECT repository_id AS key, COUNT(*) AS total FROM commits GROUP BY repository_id');
    const openPrCounts = groupedCounts(db, "SELECT repository_id AS key, COUNT(*) AS total FROM pull_requests WHERE state = 'open' GROUP BY repository_id");
    const branchCounts = groupedCounts(db, 'SELECT repository_id AS key, COUNT(*) AS total FROM branch_observations GROUP BY repository_id');
    const currentBranches = latestBranches(db);

    const projectRows = db.prepare(
      `SELECT p.id, p.path, p.name, p.last_activity_at,
              r.id AS repository_id, r.full_name AS repository_full_name,
              r.remote_url, r.default_branch
         FROM projects p
         LEFT JOIN repositories r ON r.local_path = p.path
        ORDER BY p.last_activity_at DESC LIMIT ${LIMITS.projects}`,
    ).all() as Row[];

    const genuine: ProjectRecord[] = [];
    const fixtures: ProjectRecord[] = [];
    for (const row of projectRows) {
      const repositoryId = nullableText(row.repository_id);
      const record: ProjectRecord = {
        id: text(row.id),
        name: text(row.name),
        path: text(row.path),
        lastActivityAt: nullableText(row.last_activity_at),
        repositoryId,
        repositoryFullName: nullableText(row.repository_full_name),
        remoteUrl: nullableText(row.remote_url),
        defaultBranch: nullableText(row.default_branch),
        currentBranch: repositoryId ? currentBranches.get(repositoryId) ?? null : null,
        commitCount: repositoryId ? commitCounts.get(repositoryId) ?? 0 : 0,
        openPrCount: repositoryId ? openPrCounts.get(repositoryId) ?? 0 : 0,
        isFixture: isFixturePath(text(row.path)),
      };
      (record.isFixture ? fixtures : genuine).push(record);
    }

    const repositoryRows = db.prepare(
      `SELECT id, full_name, local_path, remote_url, default_branch, updated_at
         FROM repositories ORDER BY updated_at DESC LIMIT ${LIMITS.repositories}`,
    ).all() as Row[];
    const repositories: RepositoryRecord[] = repositoryRows.map((row) => {
      const id = text(row.id);
      return {
        id,
        fullName: text(row.full_name),
        localPath: text(row.local_path),
        remoteUrl: nullableText(row.remote_url),
        defaultBranch: nullableText(row.default_branch),
        updatedAt: nullableText(row.updated_at),
        commitCount: commitCounts.get(id) ?? 0,
        branchCount: branchCounts.get(id) ?? 0,
        openPrCount: openPrCounts.get(id) ?? 0,
        isFixture: isFixturePath(text(row.local_path)),
      };
    });

    const commits: CommitRecord[] = (db.prepare(
      `SELECT c.id, c.repository_id, c.hash, c.message, c.author, c.committed_at,
              r.full_name AS repository_name
         FROM commits c LEFT JOIN repositories r ON r.id = c.repository_id
        ORDER BY c.committed_at DESC LIMIT ${LIMITS.commits}`,
    ).all() as Row[]).map((row) => ({
      id: text(row.id),
      repositoryId: text(row.repository_id),
      repositoryName: text(row.repository_name) || 'unknown repository',
      hash: text(row.hash),
      message: text(row.message),
      author: nullableText(row.author),
      committedAt: text(row.committed_at),
    }));

    const branches: BranchRecord[] = (db.prepare(
      `SELECT b.id, b.repository_id, b.branch, b.first_seen_at, b.last_seen_at,
              r.full_name AS repository_name
         FROM branch_observations b LEFT JOIN repositories r ON r.id = b.repository_id
        ORDER BY b.last_seen_at DESC LIMIT ${LIMITS.branches}`,
    ).all() as Row[]).map((row) => {
      const repositoryId = text(row.repository_id);
      return {
        id: text(row.id),
        repositoryId,
        repositoryName: text(row.repository_name) || 'unknown repository',
        branch: text(row.branch),
        firstSeenAt: text(row.first_seen_at),
        lastSeenAt: text(row.last_seen_at),
        isCurrent: currentBranches.get(repositoryId) === text(row.branch),
      };
    });

    const prs: PullRequestRecord[] = (db.prepare(
      `SELECT p.*, r.full_name AS repository_name,
              (SELECT COUNT(*) FROM check_runs cr WHERE cr.pull_request_id = p.id) AS check_count,
              (SELECT COUNT(*) FROM reviews rv WHERE rv.pull_request_id = p.id) AS review_count
         FROM pull_requests p LEFT JOIN repositories r ON r.id = p.repository_id
        ORDER BY p.updated_at DESC LIMIT ${LIMITS.prs}`,
    ).all() as Row[]).map((row) => ({
      id: text(row.id),
      repositoryId: text(row.repository_id),
      repositoryName: text(row.repository_name) || nullableText(row.repository_id) || 'unknown repository',
      number: number(row.number),
      title: text(row.title),
      state: text(row.state),
      author: nullableText(row.author),
      sourceBranch: nullableText(row.source_branch),
      targetBranch: nullableText(row.target_branch),
      url: nullableText(row.url),
      updatedAt: nullableText(row.updated_at),
      createdAt: nullableText(row.created_at),
      mergedAt: nullableText(row.merged_at),
      reviewDecision: nullableText(row.review_decision),
      failedChecks: number(row.failed_checks),
      pendingChecks: number(row.pending_checks),
      checkCount: number(row.check_count),
      reviewCount: number(row.review_count),
      lastSyncAt: nullableText(row.last_sync_at),
    }));

    const events: EventRecord[] = (db.prepare(
      `SELECT e.*, p.name AS project_name, r.full_name AS repository_name,
              rv.state AS review_state, pr.number AS pr_number
         FROM activity_events e
         LEFT JOIN projects p ON p.id = e.project_id
         LEFT JOIN repositories r ON r.id = e.repository_id
         LEFT JOIN reviews rv ON e.type = 'pr_review' AND e.id = 'evt:rev:' || rv.id
         LEFT JOIN pull_requests pr ON pr.id = rv.pull_request_id
        ORDER BY e.occurred_at DESC LIMIT ${LIMITS.events}`,
    ).all() as Row[]).map((row) => ({
      id: text(row.id),
      type: text(row.type),
      occurredAt: text(row.occurred_at),
      projectId: nullableText(row.project_id),
      projectName: nullableText(row.project_name),
      repositoryId: nullableText(row.repository_id),
      repositoryName: nullableText(row.repository_name),
      branch: nullableText(row.branch),
      commitId: nullableText(row.commit_id),
      prId: nullableText(row.pr_id),
      sessionId: nullableText(row.session_id),
      source: text(row.source),
      association: text(row.association),
      confidence: number(row.confidence),
      syncStatus: text(row.sync_status),
      reviewState: nullableText(row.review_state),
      prNumber: nullableText(row.pr_number),
    }));

    const sessions: SessionRecord[] = (store.listSessions(LIMITS.sessions) as Row[]).map((row) => ({
      id: text(row.id),
      shell: text(row.shell) || 'unknown',
      startedAt: text(row.started_at),
      endedAt: nullableText(row.ended_at),
      commandCount: number(row.command_count),
      isActive: row.ended_at === null || row.ended_at === undefined,
    }));

    const commands: CommandRecord[] = (store.listCommands(undefined, LIMITS.commands) as Row[]).map((row) => ({
      id: text(row.id),
      sessionId: text(row.session_id),
      command: text(row.command),
      cwd: nullableText(row.cwd),
      executedAt: text(row.executed_at),
      exitStatus: row.exit_status === null || row.exit_status === undefined ? null : number(row.exit_status),
      source: text(row.source),
      isAdmin: isAdminCommand(text(row.command), nullableText(row.cwd)),
    }));

    const adapter = getPlatformAdapter();
    const probed = diagnosticsCache;
    const shellStatus = probed?.shellStatus ?? {
      isEnabled: false,
      isPaused: false,
      moduleExists: false,
      checkpointSource: adapter.shellPaths.checkpointSource,
      logPath: adapter.shellPaths.logPath,
    };
    const syncMeta = store.getSyncMetadata('github_last_sync');
    const lastSyncAt = syncMeta?.value ?? null;
    const syncedPrs = store.count('pull_requests');
    const syncedReviews = store.count('reviews');
    const syncedChecks = store.count('check_runs');
    const hasData = syncedPrs > 0 || syncedReviews > 0 || syncedChecks > 0;
    const syncAgeMs = lastSyncAt ? Date.now() - new Date(lastSyncAt).getTime() : Number.POSITIVE_INFINITY;
    const isStale = !lastSyncAt || syncAgeMs > 24 * 60 * 60 * 1000;

    const health: DashboardSnapshot['health'] = {
      database: 'ok',
      github: !hasData ? 'unknown' : isStale ? 'warning' : 'ok',
      tracking: !shellStatus.isEnabled ? 'unknown' : shellStatus.isPaused ? 'warning' : 'ok',
    };

    return {
      generatedAt: new Date().toISOString(),
      dbPath: getDatabasePath(),
      projects: genuine,
      fixtures,
      repositories,
      commits,
      branches,
      prs,
      events,
      sessions,
      commands,
      followUps: followUpsForSnapshot(store, db),
      counts: {
        projects: genuine.length,
        fixtureProjects: fixtures.length,
        repositories: repositories.length,
        commits: store.count('commits'),
        branches: branchCounts.size,
        prs: syncedPrs,
        openPrs: prs.filter((pr) => pr.state === 'open').length,
        mergedPrs: prs.filter((pr) => pr.state === 'merged').length,
        failedChecksPrs: prs.filter((pr) => checkStatus(pr) === 'failed').length,
        reviewRequiredPrs: prs.filter((pr) => reviewStatus(pr) === 'awaiting').length,
        pendingChecksPrs: prs.filter((pr) => checkStatus(pr) === 'pending').length,
        commands: store.count('terminal_commands'),
        sessions: sessions.length,
        events: store.count('activity_events'),
        reviews: syncedReviews,
        checkRuns: syncedChecks,
      },
      activityByDay: buildDayBuckets(events, commits),
      attention: attentionForSnapshot(store, db),
      tracking: { isEnabled: shellStatus.isEnabled, isPaused: shellStatus.isPaused },
      github: { lastSyncAt, hasData, isStale, syncedPrs, syncedReviews, syncedChecks },
      health,
      diagnostics: buildPlatformDiagnostics(
        probed?.environment ?? null,
        lastSyncAt,
        probed?.shellStatus ?? null,
        probed?.background ?? null,
      ),
      context: contextForSnapshot(store, db, genuine),
    };
  } catch {
    const empty = emptySnapshot();
    empty.health.database = 'error';
    return empty;
  } finally {
    db?.close();
  }
}

/** Unified search delegated to the shared service (CLI and TUI parity). */
export function searchStore(rawQuery: string, limit = LIMITS.search): SearchResult[] {
  const query = normalizeQuery(rawQuery);
  if (!query) return [];
  const parsed = parseSearchQuery(query.split(/\s+/).filter(Boolean), limit);
  // An explicit --limit is still capped by the caller's bound.
  if (parsed.limitExplicit) parsed.limit = Math.min(parsed.limit, limit);
  let db: Db | null = null;
  try {
    db = openDatabase();
    runMigrations(db);
    const store = new Store(db);
    return unifiedSearch({ store, db, dbPath: getDatabasePath(), now: new Date() }, parsed).map((result) => ({
      id: result.id,
      category: result.category,
      timestamp: result.timestamp,
      title: result.title,
      subtitle: result.subtitle,
      context: result.context,
      isAdmin: result.isAdmin,
      projectName: result.projectName,
    }));
  } catch {
    return [];
  } finally {
    db?.close();
  }
}
