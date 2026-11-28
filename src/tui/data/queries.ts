/**
 * Single data-access layer for the whole TUI.
 *
 * Views never open the database themselves. Every read is limited/paginated,
 * joined once here, and converted into a typed snapshot so presentation code
 * stays free of SQL and business logic.
 */

import type Database from 'better-sqlite3';
import { openDatabase } from '../../core/db/database.js';
import { runMigrations } from '../../core/db/migrations.js';
import { Store } from '../../core/db/store.js';
import { getDatabasePath } from '../../core/paths/paths.js';
import { getShellStatus } from '../../shell/powershell.js';
import { isAdminCommand, isFixturePath } from '../lib/filters.js';
import { localDateKey, normalizeQuery } from '../lib/search.js';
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

function buildAttention(prs: PullRequestRecord[]): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const pr of prs) {
    if (pr.state !== 'open') continue;
    const ci: CheckStatus = checkStatus(pr);
    const review: ReviewStatus = reviewStatus(pr);
    // A PR can carry more than one signal (for example failed CI and
    // requested changes). Report each signal separately instead of hiding
    // one behind another.
    if (ci === 'failed') {
      items.push({
        kind: 'failed-ci', prNumber: pr.number, repositoryName: pr.repositoryName,
        title: pr.title, detail: `${pr.failedChecks} failed check${pr.failedChecks === 1 ? '' : 's'}`,
      });
    }
    if (review === 'changes') {
      items.push({
        kind: 'changes-requested', prNumber: pr.number, repositoryName: pr.repositoryName,
        title: pr.title, detail: 'Changes requested',
      });
    }
    if (review === 'awaiting') {
      items.push({
        kind: 'awaiting-review', prNumber: pr.number, repositoryName: pr.repositoryName,
        title: pr.title, detail: 'Awaiting review',
      });
    }
    if (ci === 'pending') {
      items.push({
        kind: 'pending-ci', prNumber: pr.number, repositoryName: pr.repositoryName,
        title: pr.title, detail: `${pr.pendingChecks} check${pr.pendingChecks === 1 ? '' : 's'} pending`,
      });
    }
    if (items.length >= 40) break;
  }
  return items;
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
      `SELECT e.*, p.name AS project_name, r.full_name AS repository_name
         FROM activity_events e
         LEFT JOIN projects p ON p.id = e.project_id
         LEFT JOIN repositories r ON r.id = e.repository_id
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

    const shellStatus = getShellStatus();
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
      attention: buildAttention(prs),
      tracking: { isEnabled: shellStatus.isEnabled, isPaused: shellStatus.isPaused },
      github: { lastSyncAt, hasData, isStale, syncedPrs, syncedReviews, syncedChecks },
      health,
    };
  } catch {
    const empty = emptySnapshot();
    empty.health.database = 'error';
    return empty;
  } finally {
    db?.close();
  }
}

/** Real search across the SQLite activity store. No fabricated results. */
export function searchStore(rawQuery: string, limit = LIMITS.search): SearchResult[] {
  const query = normalizeQuery(rawQuery);
  if (!query) return [];
  const pattern = '%' + query + '%';
  let db: Db | null = null;
  try {
    db = openDatabase();
    runMigrations(db);
    const results: SearchResult[] = [];

    for (const row of db.prepare(
      `SELECT e.id, e.type, e.occurred_at, e.branch, e.pr_id, e.source,
              p.name AS project_name, r.full_name AS repository_name
         FROM activity_events e
         LEFT JOIN projects p ON p.id = e.project_id
         LEFT JOIN repositories r ON r.id = e.repository_id
        WHERE LOWER(COALESCE(e.type,'')) LIKE ?
           OR LOWER(COALESCE(e.branch,'')) LIKE ?
           OR LOWER(COALESCE(e.source,'')) LIKE ?
           OR LOWER(COALESCE(e.pr_id,'')) LIKE ?
           OR LOWER(COALESCE(p.name,'')) LIKE ?
           OR LOWER(COALESCE(r.full_name,'')) LIKE ?
        ORDER BY e.occurred_at DESC LIMIT ?`,
    ).all(pattern, pattern, pattern, pattern, pattern, pattern, limit) as Row[]) {
      results.push({
        id: text(row.id),
        category: 'event',
        timestamp: nullableText(row.occurred_at),
        title: text(row.type).replace(/_/g, ' '),
        subtitle: text(row.repository_name) || text(row.project_name) || text(row.source),
        context: text(row.branch) || (row.pr_id ? 'PR #' + text(row.pr_id) : text(row.source)),
        isAdmin: false,
        projectName: nullableText(row.project_name),
      });
    }

    for (const row of db.prepare(
      `SELECT id, command, cwd, executed_at, source
         FROM terminal_commands
        WHERE LOWER(COALESCE(command,'')) LIKE ? OR LOWER(COALESCE(cwd,'')) LIKE ?
        ORDER BY executed_at DESC LIMIT ?`,
    ).all(pattern, pattern, limit) as Row[]) {
      results.push({
        id: text(row.id),
        category: 'command',
        timestamp: nullableText(row.executed_at),
        title: text(row.command),
        subtitle: text(row.cwd) || text(row.source),
        context: text(row.source),
        isAdmin: isAdminCommand(text(row.command), nullableText(row.cwd)),
        projectName: null,
      });
    }

    for (const row of db.prepare(
      `SELECT id, number, title, state, repository_id
         FROM pull_requests
        WHERE LOWER(COALESCE(title,'')) LIKE ? OR LOWER(CAST(number AS TEXT)) LIKE ?
        ORDER BY updated_at DESC LIMIT ?`,
    ).all(pattern, pattern, limit) as Row[]) {
      results.push({
        id: text(row.id),
        category: 'pull-request',
        timestamp: null,
        title: text(row.title),
        subtitle: '#' + text(row.number) + ' · ' + text(row.state),
        context: text(row.repository_id),
        isAdmin: false,
        projectName: null,
      });
    }

    for (const row of db.prepare(
      `SELECT id, name, path FROM projects
        WHERE LOWER(COALESCE(name,'')) LIKE ? OR LOWER(COALESCE(path,'')) LIKE ?
        ORDER BY last_activity_at DESC LIMIT ?`,
    ).all(pattern, pattern, limit) as Row[]) {
      results.push({
        id: text(row.id),
        category: 'project',
        timestamp: null,
        title: text(row.name),
        subtitle: text(row.path),
        context: isFixturePath(text(row.path)) ? 'test fixture' : 'project',
        isAdmin: false,
        projectName: text(row.name),
      });
    }

    for (const row of db.prepare(
      `SELECT c.id, c.hash, c.message, c.committed_at, r.full_name AS repository_name
         FROM commits c LEFT JOIN repositories r ON r.id = c.repository_id
        WHERE LOWER(COALESCE(c.message,'')) LIKE ? OR LOWER(COALESCE(c.hash,'')) LIKE ?
        ORDER BY c.committed_at DESC LIMIT ?`,
    ).all(pattern, pattern, limit) as Row[]) {
      results.push({
        id: text(row.id),
        category: 'commit',
        timestamp: nullableText(row.committed_at),
        title: text(row.message),
        subtitle: text(row.repository_name),
        context: text(row.hash).slice(0, 10),
        isAdmin: false,
        projectName: null,
      });
    }

    return results
      .sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''))
      .slice(0, limit);
  } catch {
    return [];
  } finally {
    db?.close();
  }
}
