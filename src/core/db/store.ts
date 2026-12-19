import Database from 'better-sqlite3';
import { lstatSync, readdirSync, realpathSync } from 'fs';
import { generateId } from '../ids/ids.js';
import { nowUTC } from '../time/time.js';
import type { PrComment, PullRequest, ReviewThread } from '../../github/types.js';
import type { RawCommandEvent } from '../../sources/types.js';
import { gitHubSlugFromRemoteUrl } from '../repositories/remote.js';

/**
 * Path identity normalization for project/repository matching.
 *
 * Windows filesystems are case-insensitive, so both stored and queried paths
 * are lowercased. Case-sensitive filesystems (including macOS volumes that are
 * case-sensitive) must preserve case: `~/Projects/demo` and `~/projects/demo`
 * are different repositories and must never share activity.
 */
function normalizeIdentityPath(value: string): string {
  const forward = value.replace(/\\/g, '/');
  return process.platform === 'win32' ? forward.toLowerCase() : forward;
}

/** SQL mirror of {@link normalizeIdentityPath} for a stored path column. */
function identityPathSql(column: string): string {
  return process.platform === 'win32'
    ? `lower(replace(${column}, '\\', '/'))`
    : `replace(${column}, '\\', '/')`;
}

/**
 * Filesystem-canonical path identity for POSIX matching.
 *
 * Spelling is not identity: on a case-insensitive volume
 * `/Users/dev/projects/demo` and `/Users/dev/Projects/demo` are the same
 * directory (and symlinks alias directories on every volume), while on a
 * case-sensitive volume those spellings are distinct directories that must
 * never be merged. `realpathSync` alone does not settle this — on
 * case-insensitive APFS it preserves the caller's casing. So walk the
 * existing path component by component, replacing each component with the
 * actual on-disk directory entry name (exact match first, then
 * case-insensitive), resolve symlinks along the way, and append any
 * non-existent remainder verbatim. Two spellings canonicalize equal iff
 * they denote the same existing directory (or share the same existing
 * ancestor plus identical remainder), and stay distinct when the
 * filesystem keeps them distinct.
 */
function computeFilesystemCanonicalPath(value: string): string {
  const forward = value.replace(/\\/g, '/');
  const absolute = forward.startsWith('/')
    ? forward
    : `${process.cwd().replace(/\\/g, '/')}/${forward}`;
  const segments = absolute.split('/').filter((segment) => segment.length > 0 && segment !== '.');
  const listings = new Map<string, string[]>();
  let current = '';
  let index = 0;
  for (; index < segments.length; index++) {
    const parent = current === '' ? '/' : current;
    let entries = listings.get(parent);
    if (!entries) {
      try {
        entries = readdirSync(parent);
      } catch {
        entries = [];
      }
      listings.set(parent, entries);
    }
    const segment = segments[index];
    const actual = entries.find((entry) => entry === segment)
      ?? entries.find((entry) => entry.toLowerCase() === segment.toLowerCase());
    if (actual === undefined) break;
    current = `${parent === '/' ? '' : parent}/${actual}`;
    try {
      if (lstatSync(current).isSymbolicLink()) {
        current = realpathSync(current).replace(/\\/g, '/');
      }
    } catch {
      // Vanished between listing and lstat: keep the walked spelling.
    }
  }
  if (index < segments.length) {
    current = `${current}/${segments.slice(index).join('/')}`;
  }
  try {
    current = realpathSync(current).replace(/\\/g, '/');
  } catch {
    // Remainder does not exist; the walked existing prefix plus verbatim
    // remainder is the identity.
  }
  return current.length > 1 ? current.replace(/\/+$/, '') : current;
}

/** Tables cleared by `purge` with no date window (child rows before parents). */
export const PURGE_TABLES = [
  'terminal_commands',
  'activity_events',
  'file_events',
  'reviews',
  'check_runs',
  'pr_comments',
  'pr_review_threads',
  'pr_conversation_state',
  'sessions',
  'commits',
  'branch_observations',
  'git_status_observations',
  'handoffs',
  'project_states',
  'worktrees',
  'pull_requests',
  'ingestion_checkpoints',
  'sync_checkpoints',
  'sync_metadata',
] as const;

/** Deliberately preserved: identities and local settings, not collected activity. */
export const PURGE_PRESERVED_TABLES = ['projects', 'repositories', 'user_config', '_migrations'] as const;

/**
 * All timestamps are stored as canonical UTC ISO strings. Collectors emit a
 * mix of offsets (Git %cI, .NET "o", GitHub Z), and comparing those strings
 * directly produces wrong day/week windows. Normalize at the persistence
 * boundary so every query and briefing uses the same representation.
 */
function utc(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
}

type RepositoryIdentityRow = {
  id: string;
  full_name: string;
  local_path: string | null;
  remote_url: string | null;
};

function matchesGitHubRepositoryName(row: RepositoryIdentityRow, repositoryFullName: string): boolean {
  const target = repositoryFullName.toLowerCase();
  const sameSlug = (slug: string | null): boolean => slug !== null && slug.toLowerCase() === target;
  return sameSlug(row.full_name) ||
    sameSlug(gitHubSlugFromRemoteUrl(row.remote_url)) ||
    sameSlug(gitHubSlugFromRemoteUrl(row.full_name));
}

function matchesPullRequestRepository(
  row: RepositoryIdentityRow,
  pr: Pick<PullRequest, 'repositoryId' | 'repositoryFullName'>,
): boolean {
  return row.id === pr.repositoryId || matchesGitHubRepositoryName(row, pr.repositoryFullName);
}

export interface ActivityEventInput {
  id?: string;
  type: string;
  occurredAt: string;
  projectId: string | null;
  repositoryId: string | null;
  branch: string | null;
  commitId: string | null;
  prId: string | null;
  sessionId: string | null;
  source: string;
  association: 'none' | 'verified' | 'inferred';
  confidence: number;
  syncStatus?: 'fresh' | 'stale' | 'error';
}

export interface EventFilter {
  type?: string;
  projectId?: string;
  repositoryId?: string;
  branch?: string;
  sessionId?: string;
  prId?: string;
  from?: string;
  to?: string;
  limit?: number;
}

export interface IngestionCheckpoint {
  source: string;
  filePath: string;
  lastByteOffset: number;
  lastLine: number;
  lastEventAt: string | null;
  updatedAt: string;
}

export class Store {
  /** Memoized filesystem-canonical identities (POSIX matching), cleared on upsert. */
  private readonly canonicalCache = new Map<string, string>();

  constructor(private readonly db: InstanceType<typeof Database>) {}

  getDb(): InstanceType<typeof Database> {
    return this.db;
  }

  private canonicalIdentity(path: string): string {
    const cached = this.canonicalCache.get(path);
    if (cached !== undefined) return cached;
    if (this.canonicalCache.size > 10000) this.canonicalCache.clear();
    const identity = computeFilesystemCanonicalPath(path);
    this.canonicalCache.set(path, identity);
    return identity;
  }

  upsertProject(path: string, name: string, createdByScan = 'scan'): string {
    this.canonicalCache.clear();
    const now = nowUTC().toISOString();
    const existing = this.db.prepare('SELECT id FROM projects WHERE path = ?').get(path) as { id: string } | undefined;
    if (existing) {
      this.db.prepare('UPDATE projects SET name = ?, last_activity_at = ? WHERE path = ?').run(name, now, path);
      return existing.id;
    }
    const id = generateId('proj');
    this.db.prepare(
      'INSERT INTO projects (id, path, name, created_at, last_activity_at, created_by_scan) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(id, path, name, now, now, createdByScan);
    return id;
  }

  private pathCandidates<T extends { path: string }>(table: 'projects' | 'repositories', filePathOrDir: string): T[] {
    const normalized = normalizeIdentityPath(filePathOrDir);
    const column = table === 'projects' ? 'path' : 'local_path';
    const normalizedColumn = identityPathSql(column);
    // Select stored ANCESTORS of the input (not descendants). substr-based
    // comparison avoids LIKE wildcards in paths that contain % or _.
    return this.db.prepare(
      `SELECT * FROM (
         SELECT *, ${normalizedColumn} AS normalized_path FROM ${table}
       )
        WHERE normalized_path = ?
           OR (substr(?, 1, length(normalized_path)) = normalized_path
               AND substr(?, length(normalized_path) + 1, 1) = '/')
        LIMIT 500`,
    ).all(normalized, normalized, normalized) as T[];
  }

  findProjectForPath(filePathOrDir: string): { id: string; path: string; name: string } | null {
    if (process.platform !== 'win32') {
      // POSIX: match by filesystem-canonical identity so case/symlink
      // aliases of the same directory resolve to the indexed project while
      // genuinely distinct case-sensitive directories stay separate.
      const incoming = this.canonicalIdentity(filePathOrDir);
      const projects = this.db.prepare('SELECT id, path, name FROM projects').all() as Array<{ id: string; path: string; name: string }>;
      let best: { id: string; path: string; name: string } | null = null;
      let longest = -1;
      for (const proj of projects) {
        const projIdentity = this.canonicalIdentity(proj.path);
        if ((incoming === projIdentity || incoming.startsWith(`${projIdentity}/`)) && projIdentity.length > longest) {
          longest = projIdentity.length;
          best = proj;
        }
      }
      return best;
    }
    const normalized = normalizeIdentityPath(filePathOrDir);
    const projects = this.pathCandidates<{ id: string; path: string; name: string }>('projects', filePathOrDir);
    let bestMatch: { id: string; path: string; name: string } | null = null;
    let longestPathLen = -1;

    for (const proj of projects) {
      const projPath = normalizeIdentityPath(proj.path);
      if (normalized === projPath || normalized.startsWith(projPath + '/')) {
        if (projPath.length > longestPathLen) {
          longestPathLen = projPath.length;
          bestMatch = proj;
        }
      }
    }
    return bestMatch;
  }

  findRepositoryForPath(filePathOrDir: string): { id: string; fullName: string; localPath: string; remoteUrl: string | null } | null {
    if (process.platform !== 'win32') {
      const incoming = this.canonicalIdentity(filePathOrDir);
      const repos = this.db.prepare(
        'SELECT id, full_name, local_path, remote_url FROM repositories WHERE local_path IS NOT NULL',
      ).all() as Array<{ id: string; full_name: string; local_path: string; remote_url: string | null }>;
      let best: { id: string; fullName: string; localPath: string; remoteUrl: string | null } | null = null;
      let longest = -1;
      for (const repo of repos) {
        const repoIdentity = this.canonicalIdentity(repo.local_path);
        if ((incoming === repoIdentity || incoming.startsWith(`${repoIdentity}/`)) && repoIdentity.length > longest) {
          longest = repoIdentity.length;
          best = { id: repo.id, fullName: repo.full_name, localPath: repo.local_path, remoteUrl: repo.remote_url };
        }
      }
      return best;
    }
    const normalized = normalizeIdentityPath(filePathOrDir);
    const normalizedColumn = identityPathSql('local_path');
    const repos = this.db.prepare(
      `SELECT id, full_name, local_path, remote_url FROM (
         SELECT id, full_name, local_path, remote_url,
                ${normalizedColumn} AS normalized_path FROM repositories
       )
        WHERE normalized_path = ?
           OR (substr(?, 1, length(normalized_path)) = normalized_path
               AND substr(?, length(normalized_path) + 1, 1) = '/')
        LIMIT 500`,
    ).all(normalized, normalized, normalized) as Array<{ id: string; full_name: string; local_path: string; remote_url: string | null }>;
    let bestMatch: { id: string; fullName: string; localPath: string; remoteUrl: string | null } | null = null;
    let longestPathLen = -1;

    for (const repo of repos) {
      const repoPath = normalizeIdentityPath(repo.local_path);
      if (normalized === repoPath || normalized.startsWith(repoPath + '/')) {
        if (repoPath.length > longestPathLen) {
          longestPathLen = repoPath.length;
          bestMatch = { id: repo.id, fullName: repo.full_name, localPath: repo.local_path, remoteUrl: repo.remote_url };
        }
      }
    }
    return bestMatch;
  }

  upsertRepository(
    localPath: string,
    fullName: string,
    remoteUrl: string | null = null,
    defaultBranch: string | null = null,
  ): string {
    this.canonicalCache.clear();
    const now = nowUTC().toISOString();
    const existing = this.db.prepare('SELECT id FROM repositories WHERE local_path = ?').get(localPath) as { id: string } | undefined;
    if (existing) {
      this.db.prepare(
        'UPDATE repositories SET full_name = ?, remote_url = ?, default_branch = ?, updated_at = ? WHERE id = ?',
      ).run(fullName, remoteUrl, defaultBranch, now, existing.id);
      return existing.id;
    }
    const id = generateId('repo');
    this.db.prepare(
      'INSERT INTO repositories (id, full_name, local_path, remote_url, default_branch, is_private, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)',
    ).run(id, fullName, localPath, remoteUrl, defaultBranch, now, now);
    return id;
  }

  /** Refresh only the identity fields of an indexed local repository. */
  updateRepositoryIdentity(localPath: string, fullName: string, remoteUrl: string | null): void {
    this.db.prepare(
      'UPDATE repositories SET full_name = ?, remote_url = ?, updated_at = ? WHERE local_path = ?',
    ).run(fullName, remoteUrl, nowUTC().toISOString(), localPath);
  }

  upsertCommit(
    repositoryId: string,
    hash: string,
    message: string,
    author: string,
    authorAt: string,
    committedAt: string = authorAt,
  ): void {
    const id = repositoryId + ':' + hash;
    this.db.prepare(
      `INSERT INTO commits (id, repository_id, hash, message, author, author_at, committed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET message = excluded.message, author = excluded.author,
         author_at = excluded.author_at, committed_at = excluded.committed_at`,
    ).run(id, repositoryId, hash, message, author, utc(authorAt), utc(committedAt));
  }

  upsertBranchObservation(repositoryId: string, branch: string, seenAt: string): void {
    const id = repositoryId + ':' + branch;
    this.db.prepare(
      `INSERT INTO branch_observations (id, repository_id, branch, first_seen_at, last_seen_at, last_event_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET last_seen_at = excluded.last_seen_at, last_event_at = excluded.last_event_at`,
    ).run(id, repositoryId, branch, utc(seenAt), utc(seenAt), utc(seenAt));
  }

  insertEvent(input: ActivityEventInput): string {
    const id = input.id || generateId('evt');
    this.db.prepare(
      `INSERT INTO activity_events
       (id, type, occurred_at, project_id, repository_id, branch, commit_id, pr_id, session_id, source, association, confidence, collected_at, sync_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         occurred_at = excluded.occurred_at,
         project_id = COALESCE(excluded.project_id, activity_events.project_id),
         repository_id = COALESCE(excluded.repository_id, activity_events.repository_id),
         branch = COALESCE(excluded.branch, activity_events.branch),
         confidence = excluded.confidence`,
    ).run(
      id, input.type, utc(input.occurredAt), input.projectId, input.repositoryId, input.branch,
      input.commitId, input.prId, input.sessionId, input.source, input.association,
      input.confidence, nowUTC().toISOString(), input.syncStatus || 'fresh',
    );
    return id;
  }

  upsertSession(id: string, shell: string, startedAt: string, endedAt: string | null = null): void {
    this.db.prepare(
      `INSERT INTO sessions (id, shell, started_at, ended_at, command_count)
       VALUES (?, ?, ?, ?, 0)
       ON CONFLICT(id) DO UPDATE SET
         ended_at = COALESCE(excluded.ended_at, sessions.ended_at)`,
    ).run(id, shell, utc(startedAt), utc(endedAt));
  }

  endSession(id: string, endedAt: string): void {
    this.db.prepare('UPDATE sessions SET ended_at = ? WHERE id = ?').run(utc(endedAt), id);
  }

  incrementSessionCommandCount(sessionId: string): void {
    this.db.prepare('UPDATE sessions SET command_count = command_count + 1 WHERE id = ?').run(sessionId);
  }

  listSessions(limit = 50): Array<Record<string, unknown>> {
    return this.db.prepare('SELECT * FROM sessions ORDER BY started_at DESC LIMIT ?').all(limit) as Array<Record<string, unknown>>;
  }

  getSession(id: string): Record<string, unknown> | null {
    return (this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as Record<string, unknown>) || null;
  }

  insertCommand(event: RawCommandEvent, customId?: string): string {
    const id = customId || generateId('cmd');
    const sessionId = event.sessionId || 'historical';

    // Ensure session exists
    const existingSession = this.db.prepare('SELECT id FROM sessions WHERE id = ?').get(sessionId);
    if (!existingSession) {
      this.upsertSession(sessionId, event.shell || 'powershell', utc(event.executedAt) || event.executedAt);
    }

    // Re-importing the same command must not inflate session command counts.
    // The counter is derived data, so only increment it on a genuine insert.
    const alreadyExists = this.db.prepare('SELECT id FROM terminal_commands WHERE id = ?').get(id);

    this.db.prepare(
      `INSERT INTO terminal_commands (id, session_id, command, cwd, executed_at, exit_status, source, redacted, created_at, timestamp_kind)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         exit_status = COALESCE(excluded.exit_status, terminal_commands.exit_status),
         cwd = COALESCE(excluded.cwd, terminal_commands.cwd)`,
    ).run(
      id, sessionId, event.command, event.cwd, utc(event.executedAt), event.exitStatus,
      event.source, nowUTC().toISOString(), event.timestampKind || 'observed',
    );

    if (!alreadyExists) this.incrementSessionCommandCount(sessionId);
    return id;
  }

  findLocalRepositoryPathsForPullRequest(pr: Pick<PullRequest, 'repositoryId' | 'repositoryFullName'>): string[] {
    const candidates = this.db.prepare(
      'SELECT id, full_name, local_path, remote_url FROM repositories',
    ).all() as RepositoryIdentityRow[];
    const paths = new Set<string>();

    for (const repo of candidates) {
      if (!repo.local_path || repo.local_path.toLowerCase().startsWith('remote:')) continue;
      if (matchesPullRequestRepository(repo, pr)) paths.add(repo.local_path);
    }
    return [...paths];
  }

  updateCommandExitStatus(sessionId: string, exitStatus: number, cwd?: string | null): void {
    const latest = this.db.prepare(
      'SELECT id FROM terminal_commands WHERE session_id = ? ORDER BY executed_at DESC LIMIT 1',
    ).get(sessionId) as { id: string } | undefined;
    if (latest) {
      if (cwd) {
        this.db.prepare('UPDATE terminal_commands SET exit_status = ?, cwd = COALESCE(cwd, ?) WHERE id = ?').run(exitStatus, cwd, latest.id);
      } else {
        this.db.prepare('UPDATE terminal_commands SET exit_status = ? WHERE id = ?').run(exitStatus, latest.id);
      }
    }
  }

  listCommands(sessionId?: string, limit = 100): Array<Record<string, unknown>> {
    return sessionId
      ? this.db.prepare('SELECT * FROM terminal_commands WHERE session_id = ? ORDER BY executed_at DESC LIMIT ?').all(sessionId, limit) as Array<Record<string, unknown>>
      : this.db.prepare('SELECT * FROM terminal_commands ORDER BY executed_at DESC LIMIT ?').all(limit) as Array<Record<string, unknown>>;
  }

  upsertPullRequest(pr: PullRequest, options: { preserveEnrichment?: boolean } = {}): string {
    let repositoryId = pr.repositoryId;
    // A local clone may have been indexed with a raw remote URL as its full
    // name, while gh reports the owner/repo slug. Match by either identity,
    // preferring local rows over remote-only rows created by older versions.
    const candidates = this.db.prepare(
      'SELECT id, full_name, local_path, remote_url FROM repositories',
    ).all() as RepositoryIdentityRow[];
    const isLocal = (row: { local_path: string | null }): boolean =>
      Boolean(row.local_path && !row.local_path.startsWith('remote:'));
    candidates.sort((a, b) => Number(isLocal(b)) - Number(isLocal(a)));
    const existingRepo = candidates.find((row) => matchesPullRequestRepository(row, pr));
    if (existingRepo) {
      repositoryId = existingRepo.id;
      if (existingRepo.full_name !== pr.repositoryFullName) {
        this.db.prepare('UPDATE repositories SET full_name = ?, updated_at = ? WHERE id = ?').run(
          pr.repositoryFullName, nowUTC().toISOString(), existingRepo.id,
        );
      }
    } else {
      repositoryId = generateId('repo');
      const now = nowUTC().toISOString();
      this.db.prepare(
        'INSERT INTO repositories (id, full_name, local_path, remote_url, default_branch, is_private, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, 0, ?, ?)',
      ).run(repositoryId, pr.repositoryFullName, 'remote:' + pr.repositoryFullName, null, now, now);
    }
    const id = repositoryId + ':' + pr.number;
    const insert = this.db.prepare(
      `INSERT INTO pull_requests
       (id, repository_id, number, title, state, author, source_branch, target_branch, url, created_at, updated_at, merged_at, closed_at, review_decision, failed_checks, pending_checks, last_sync_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(repository_id, number) DO UPDATE SET
         title = excluded.title, state = excluded.state, author = excluded.author,
         source_branch = excluded.source_branch, target_branch = excluded.target_branch,
         url = excluded.url, created_at = excluded.created_at, updated_at = excluded.updated_at,
         merged_at = excluded.merged_at, closed_at = excluded.closed_at,
         review_decision = CASE WHEN ? THEN pull_requests.review_decision ELSE excluded.review_decision END,
         failed_checks = CASE WHEN ? THEN pull_requests.failed_checks ELSE excluded.failed_checks END,
         pending_checks = CASE WHEN ? THEN pull_requests.pending_checks ELSE excluded.pending_checks END,
         last_sync_at = excluded.last_sync_at`,
    );
    const reconcile = (): void => {
      insert.run(
        id, repositoryId, pr.number, pr.title, pr.state, pr.author, pr.sourceBranch,
        pr.targetBranch, pr.url, utc(pr.createdAt), utc(pr.updatedAt), utc(pr.mergedAt), utc(pr.closedAt),
        pr.reviewDecision, pr.failedChecks, pr.pendingChecks, nowUTC().toISOString(),
        options.preserveEnrichment ? 1 : 0, options.preserveEnrichment ? 1 : 0, options.preserveEnrichment ? 1 : 0,
      );

      // Older versions could store this PR under a synthetic `remote:` row.
      // Move its reviews, checks and events to the local row instead of
      // leaving two copies of the same PR with split dependencies.
      const legacyCandidates = this.db.prepare(
        `SELECT p.id, r.full_name, r.local_path, r.remote_url
           FROM pull_requests p JOIN repositories r ON r.id = p.repository_id
          WHERE p.number = ? AND p.repository_id <> ?`,
      ).all(pr.number, repositoryId) as Array<{
        id: string; full_name: string; local_path: string | null; remote_url: string | null;
      }>;
      // The legacy row must belong to THIS repository. A bare `remote:` path
      // check is unsafe: unrelated repositories also use synthetic remote
      // rows, and same-numbered PRs there are not duplicates (live-audit:
      // Dejavu#1's upsert deleted Teacher-ai#1 under concurrency).
      const legacy = legacyCandidates.find((row) =>
        matchesGitHubRepositoryName(row, pr.repositoryFullName),
      );
      if (legacy && legacy.id !== id) {
        if (options.preserveEnrichment) {
          this.db.prepare(
            `UPDATE pull_requests
                SET review_decision = COALESCE(review_decision, (SELECT review_decision FROM pull_requests WHERE id = ?)),
                    failed_checks = MAX(failed_checks, (SELECT failed_checks FROM pull_requests WHERE id = ?)),
                    pending_checks = MAX(pending_checks, (SELECT pending_checks FROM pull_requests WHERE id = ?))
              WHERE id = ?`,
          ).run(legacy.id, legacy.id, legacy.id, id);
        }
        this.db.prepare('UPDATE reviews SET pull_request_id = ? WHERE pull_request_id = ?').run(id, legacy.id);
        this.db.prepare('UPDATE check_runs SET pull_request_id = ? WHERE pull_request_id = ?').run(id, legacy.id);
        this.db.prepare('UPDATE activity_events SET pr_id = ? WHERE pr_id = ?').run(id, legacy.id);
        // PR conversation rows must move too: pr_comments/pr_review_threads
        // carry ON DELETE CASCADE from pull_requests, so deleting the legacy
        // row without moving them silently destroys synchronized comments
        // (observed live: rows vanished between two conversation syncs).
        // Drop exact duplicates under the surviving id first to respect the
        // (pull_request_id, github_id, kind) uniqueness.
        this.db.prepare(
          `DELETE FROM pr_comments WHERE pull_request_id = ? AND EXISTS (
             SELECT 1 FROM pr_comments surviving
              WHERE surviving.pull_request_id = ? AND surviving.github_id = pr_comments.github_id
                AND surviving.kind = pr_comments.kind)`,
        ).run(legacy.id, id);
        this.db.prepare('UPDATE pr_comments SET pull_request_id = ? WHERE pull_request_id = ?').run(id, legacy.id);
        this.db.prepare(
          `DELETE FROM pr_review_threads WHERE pull_request_id = ? AND github_id IS NOT NULL AND EXISTS (
             SELECT 1 FROM pr_review_threads surviving
              WHERE surviving.pull_request_id = ? AND surviving.github_id = pr_review_threads.github_id)`,
        ).run(legacy.id, id);
        this.db.prepare('UPDATE pr_review_threads SET pull_request_id = ? WHERE pull_request_id = ?').run(id, legacy.id);
        this.db.prepare('DELETE FROM pull_requests WHERE id = ?').run(legacy.id);
      }
    };
    this.db.transaction(reconcile)();
    pr.repositoryId = repositoryId;
    return id;
  }

  upsertReview(review: { id: string; pullRequestId: string; author: string | null; state: string; submittedAt: string | null; url?: string | null; body?: string | null }): void {
    this.db.prepare(
      `INSERT INTO reviews (id, pull_request_id, author, state, submitted_at, url, body)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         pull_request_id = excluded.pull_request_id,
         author = excluded.author,
         state = excluded.state,
         submitted_at = excluded.submitted_at,
         url = excluded.url,
         body = excluded.body`,
    ).run(review.id, review.pullRequestId, review.author, review.state, utc(review.submittedAt), review.url ?? null, review.body ?? null);
  }

  listReviews(pullRequestId?: string): Array<Record<string, unknown>> {
    return pullRequestId
      ? this.db.prepare('SELECT * FROM reviews WHERE pull_request_id = ? ORDER BY submitted_at DESC').all(pullRequestId) as Array<Record<string, unknown>>
      : this.db.prepare('SELECT * FROM reviews ORDER BY submitted_at DESC').all() as Array<Record<string, unknown>>;
  }

  upsertCheckRun(checkRun: { id: string; pullRequestId: string; name: string | null; status: string | null; conclusion: string | null; startedAt: string | null; completedAt: string | null; url?: string | null; commitSha?: string | null }): void {
    this.db.prepare(
      `INSERT INTO check_runs (id, pull_request_id, name, status, conclusion, started_at, completed_at, url, commit_sha)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         pull_request_id = excluded.pull_request_id,
         name = excluded.name,
         status = excluded.status,
         conclusion = excluded.conclusion,
         started_at = excluded.started_at,
         completed_at = excluded.completed_at,
         url = excluded.url,
         commit_sha = excluded.commit_sha`,
    ).run(
      checkRun.id, checkRun.pullRequestId, checkRun.name, checkRun.status, checkRun.conclusion,
      utc(checkRun.startedAt), utc(checkRun.completedAt), checkRun.url ?? null, checkRun.commitSha ?? null,
    );
  }

  listCheckRuns(pullRequestId?: string): Array<Record<string, unknown>> {
    return pullRequestId
      ? this.db.prepare('SELECT * FROM check_runs WHERE pull_request_id = ? ORDER BY started_at DESC').all(pullRequestId) as Array<Record<string, unknown>>
      : this.db.prepare('SELECT * FROM check_runs ORDER BY started_at DESC').all() as Array<Record<string, unknown>>;
  }

  // ---- PR conversation persistence -----------------------------------------
  // Bodies must already be secret-redacted by the caller (sync layer). Ids are
  // deterministic (`ghc:{repo}:{githubId}`) so re-syncs never duplicate rows.

  upsertPrComment(comment: PrComment): void {
    const now = nowUTC().toISOString();
    this.db.prepare(
      `INSERT INTO pr_comments
         (id, github_id, pull_request_id, kind, author, body, created_at, updated_at,
          url, in_reply_to_id, review_id, thread_id, path, line, commit_id, deleted,
          first_seen_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         pull_request_id = excluded.pull_request_id,
         author = excluded.author, body = excluded.body,
         created_at = excluded.created_at, updated_at = excluded.updated_at,
         url = excluded.url, in_reply_to_id = excluded.in_reply_to_id,
         review_id = excluded.review_id,
         thread_id = COALESCE(excluded.thread_id, pr_comments.thread_id),
         path = excluded.path, line = excluded.line, commit_id = excluded.commit_id,
         deleted = 0, last_seen_at = excluded.last_seen_at`,
    ).run(
      comment.id, comment.githubId, comment.pullRequestId, comment.kind, comment.author,
      comment.body, utc(comment.createdAt), utc(comment.updatedAt), comment.url,
      comment.inReplyToId, comment.reviewId, comment.threadId, comment.path,
      comment.line, comment.commitId, now, now,
    );
  }

  private prCommentFromRow(row: Record<string, unknown>): PrComment {
    return {
      id: String(row.id),
      githubId: String(row.github_id),
      pullRequestId: String(row.pull_request_id),
      kind: row.kind as PrComment['kind'],
      author: row.author as string | null,
      body: row.body as string | null,
      createdAt: row.created_at as string | null,
      updatedAt: row.updated_at as string | null,
      url: row.url as string | null,
      inReplyToId: row.in_reply_to_id as string | null,
      reviewId: row.review_id as string | null,
      threadId: row.thread_id as string | null,
      path: row.path as string | null,
      line: row.line === null || row.line === undefined ? null : Number(row.line),
      commitId: row.commit_id as string | null,
      deleted: Number(row.deleted || 0) === 1,
    };
  }

  listPrComments(pullRequestId?: string, limit = 1000): PrComment[] {
    const rows = (pullRequestId
      ? this.db.prepare('SELECT * FROM pr_comments WHERE pull_request_id = ? ORDER BY created_at ASC, github_id ASC LIMIT ?').all(pullRequestId, Math.max(1, Math.min(5000, limit)))
      : this.db.prepare('SELECT * FROM pr_comments ORDER BY created_at DESC, github_id DESC LIMIT ?').all(Math.max(1, Math.min(5000, limit)))) as Array<Record<string, unknown>>;
    return rows.map((row) => this.prCommentFromRow(row));
  }

  getPrComment(idOrGithubId: string): PrComment | null {
    const row = this.db.prepare(
      'SELECT * FROM pr_comments WHERE id = ? OR github_id = ? ORDER BY created_at DESC LIMIT 1',
    ).get(idOrGithubId, idOrGithubId) as Record<string, unknown> | undefined;
    return row ? this.prCommentFromRow(row) : null;
  }

  /** Thread assignment only — must not resurrect deletion-reconciled rows. */
  assignPrCommentThread(commentId: string, threadId: string): void {
    this.db.prepare('UPDATE pr_comments SET thread_id = ? WHERE id = ?').run(threadId, commentId);
  }

  /** Full-fetch reconciliation: comments absent from GitHub are marked deleted. */
  markMissingPrCommentsDeleted(pullRequestId: string, kind: string, keepGithubIds: string[]): number {
    const kept = new Set(keepGithubIds);
    const rows = this.db.prepare(
      'SELECT github_id FROM pr_comments WHERE pull_request_id = ? AND kind = ? AND deleted = 0',
    ).all(pullRequestId, kind) as Array<{ github_id: string }>;
    let changed = 0;
    for (const row of rows) {
      if (kept.has(String(row.github_id))) continue;
      this.db.prepare(
        `UPDATE pr_comments SET deleted = 1, last_seen_at = ?
          WHERE pull_request_id = ? AND kind = ? AND github_id = ?`,
      ).run(nowUTC().toISOString(), pullRequestId, kind, String(row.github_id));
      changed++;
    }
    return changed;
  }

  upsertReviewThread(thread: ReviewThread): void {
    this.db.prepare(
      `INSERT INTO pr_review_threads
         (id, pull_request_id, github_id, is_resolved, is_outdated, path, line, last_sync_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         is_resolved = excluded.is_resolved, is_outdated = excluded.is_outdated,
         path = excluded.path, line = excluded.line, last_sync_at = excluded.last_sync_at`,
    ).run(
      thread.id, thread.pullRequestId, thread.githubId,
      thread.isResolved === null ? null : thread.isResolved ? 1 : 0,
      thread.isOutdated === null ? null : thread.isOutdated ? 1 : 0,
      thread.path, thread.line, nowUTC().toISOString(),
    );
  }

  listReviewThreads(pullRequestId?: string): ReviewThread[] {
    const rows = (pullRequestId
      ? this.db.prepare('SELECT * FROM pr_review_threads WHERE pull_request_id = ? ORDER BY id').all(pullRequestId)
      : this.db.prepare('SELECT * FROM pr_review_threads ORDER BY last_sync_at DESC LIMIT 1000').all()) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      pullRequestId: String(row.pull_request_id),
      githubId: row.github_id as string | null,
      isResolved: row.is_resolved === null || row.is_resolved === undefined ? null : Number(row.is_resolved) === 1,
      isOutdated: row.is_outdated === null || row.is_outdated === undefined ? null : Number(row.is_outdated) === 1,
      path: row.path as string | null,
      line: row.line === null || row.line === undefined ? null : Number(row.line),
      commentGithubIds: [],
    }));
  }

  setConversationSeen(conversationKey: string, seenAt: string): void {
    const now = nowUTC().toISOString();
    this.db.prepare(
      `INSERT INTO pr_conversation_state (conversation_key, seen_at, snoozed_until, dismissed, updated_at)
       VALUES (?, ?, NULL, 0, ?)
       ON CONFLICT(conversation_key) DO UPDATE SET seen_at = excluded.seen_at, updated_at = excluded.updated_at`,
    ).run(conversationKey, utc(seenAt) || seenAt, now);
  }

  snoozeConversation(conversationKey: string, until: string | null): void {
    const now = nowUTC().toISOString();
    this.db.prepare(
      `INSERT INTO pr_conversation_state (conversation_key, seen_at, snoozed_until, dismissed, updated_at)
       VALUES (?, NULL, ?, 0, ?)
       ON CONFLICT(conversation_key) DO UPDATE SET snoozed_until = excluded.snoozed_until, updated_at = excluded.updated_at`,
    ).run(conversationKey, until ? utc(until) : null, now);
  }

  dismissConversation(conversationKey: string): void {
    const now = nowUTC().toISOString();
    this.db.prepare(
      `INSERT INTO pr_conversation_state (conversation_key, seen_at, snoozed_until, dismissed, updated_at)
       VALUES (?, NULL, NULL, 1, ?)
       ON CONFLICT(conversation_key) DO UPDATE SET dismissed = 1, updated_at = excluded.updated_at`,
    ).run(conversationKey, now);
  }

  listConversationStates(): Map<string, { seenAt: string | null; snoozedUntil: string | null; dismissed: boolean; updatedAt: string }> {
    const rows = this.db.prepare('SELECT * FROM pr_conversation_state').all() as Array<Record<string, unknown>>;
    return new Map(rows.map((row) => [String(row.conversation_key), {
      seenAt: row.seen_at as string | null,
      snoozedUntil: row.snoozed_until as string | null,
      dismissed: Number(row.dismissed || 0) === 1,
      updatedAt: String(row.updated_at),
    }]));
  }

  findPullRequestRow(repositoryFullName: string, number: number): { id: string; number: number; repositoryFullName: string } | null {
    const row = this.db.prepare(
      `SELECT pr.id AS id, pr.number AS number, r.full_name AS repository_full_name
         FROM pull_requests pr JOIN repositories r ON r.id = pr.repository_id
        WHERE pr.number = ? AND lower(r.full_name) = lower(?) LIMIT 1`,
    ).get(number, repositoryFullName) as { id: string; number: number; repository_full_name: string } | undefined;
    return row ? { id: row.id, number: Number(row.number), repositoryFullName: row.repository_full_name } : null;
  }

  insertFileEvent(event: { id?: string; projectId: string | null; path: string; eventType: string; occurredAt: string; sessionId?: string | null; source?: string }): string {
    const id = event.id || generateId('fevt');
    this.db.prepare(
      `INSERT INTO file_events (id, project_id, path, event_type, occurred_at, session_id, source)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
    ).run(id, event.projectId, event.path, event.eventType, utc(event.occurredAt), event.sessionId || null, event.source || 'file_system');
    return id;
  }

  listFileEvents(projectId?: string, limit = 100): Array<Record<string, unknown>> {
    return projectId
      ? this.db.prepare('SELECT * FROM file_events WHERE project_id = ? ORDER BY occurred_at DESC LIMIT ?').all(projectId, limit) as Array<Record<string, unknown>>
      : this.db.prepare('SELECT * FROM file_events ORDER BY occurred_at DESC LIMIT ?').all(limit) as Array<Record<string, unknown>>;
  }

  getIngestionCheckpoint(source: string): IngestionCheckpoint | null {
    const row = this.db.prepare('SELECT * FROM ingestion_checkpoints WHERE source = ?').get(source) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      source: String(row.source),
      filePath: String(row.file_path),
      lastByteOffset: Number(row.last_byte_offset || 0),
      lastLine: Number(row.last_line || 0),
      lastEventAt: row.last_event_at ? String(row.last_event_at) : null,
      updatedAt: String(row.updated_at),
    };
  }

  setIngestionCheckpoint(source: string, filePath: string, lastByteOffset: number, lastLine: number, lastEventAt: string | null): void {
    const now = nowUTC().toISOString();
    this.db.prepare(
      `INSERT INTO ingestion_checkpoints (source, file_path, last_byte_offset, last_line, last_event_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(source) DO UPDATE SET
         file_path = excluded.file_path,
         last_byte_offset = excluded.last_byte_offset,
         last_line = excluded.last_line,
         last_event_at = excluded.last_event_at,
         updated_at = excluded.updated_at`,
    ).run(source, filePath, lastByteOffset, lastLine, utc(lastEventAt), now);
  }

  resetIngestionCheckpointsForFile(filePath: string): void {
    this.db.prepare(
      `UPDATE ingestion_checkpoints
       SET last_byte_offset = 0, last_line = 0, last_event_at = NULL, updated_at = ?
       WHERE file_path = ?`,
    ).run(nowUTC().toISOString(), filePath);
  }

  getSyncMetadata(key: string): { key: string; value: string; updatedAt: string } | null {
    const row = this.db.prepare('SELECT * FROM sync_metadata WHERE key = ?').get(key) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      key: String(row.key),
      value: String(row.value),
      updatedAt: String(row.updated_at),
    };
  }

  setSyncMetadata(key: string, value: string): void {
    const now = nowUTC().toISOString();
    this.db.prepare(
      `INSERT INTO sync_metadata (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(key, value, now);
  }

  getUserConfig(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM user_config WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? row.value : null;
  }

  setUserConfig(key: string, value: string): void {
    this.db.prepare(
      `INSERT INTO user_config (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(key, value);
  }

  count(table: 'projects' | 'repositories' | 'commits' | 'branch_observations' | 'pull_requests' | 'activity_events' | 'terminal_commands' | 'sessions' | 'file_events' | 'reviews' | 'check_runs' | 'handoffs' | 'project_states' | 'worktrees'): number {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM ' + table).get() as { count: number };
    return row.count;
  }

  listProjects(): Array<{ id: string; path: string; name: string; last_activity_at: string | null }> {
    return this.db.prepare('SELECT id, path, name, last_activity_at FROM projects ORDER BY last_activity_at DESC').all() as Array<{ id: string; path: string; name: string; last_activity_at: string | null }>;
  }

  listPullRequests(state?: string): PullRequest[] {
    // Resolve the repository name from the repositories table. The previous
    // implementation returned the internal repository id as the full name,
    // which made every PR render as "repo_<uuid>" in the CLI and dashboard.
    const where = state && state !== 'all' ? ' WHERE pr.state = ?' : '';
    const rows = this.db.prepare(
      `SELECT pr.*, r.full_name AS repository_full_name
         FROM pull_requests pr
         LEFT JOIN repositories r ON r.id = pr.repository_id${where}
        ORDER BY pr.updated_at DESC`,
    ).all(...(state && state !== 'all' ? [state] : []));
    return (rows as Array<Record<string, unknown>>).map((row) => ({
      repositoryId: String(row.repository_id),
      repositoryFullName: String(row.repository_full_name ?? row.repository_id),
      number: Number(row.number),
      title: String(row.title),
      state: row.state as PullRequest['state'],
      author: row.author as string | null,
      sourceBranch: row.source_branch as string | null,
      targetBranch: row.target_branch as string | null,
      url: row.url as string | null,
      createdAt: row.created_at as string | null,
      updatedAt: row.updated_at as string | null,
      mergedAt: row.merged_at as string | null,
      closedAt: row.closed_at as string | null,
      reviewDecision: row.review_decision as string | null,
      failedChecks: Number(row.failed_checks || 0),
      pendingChecks: Number(row.pending_checks || 0),
    }));
  }

  listEvents(filter: EventFilter = {}): Array<Record<string, unknown>> {
    const clauses: string[] = [];
    const values: unknown[] = [];
    const add = (column: string, value: unknown): void => {
      if (value !== undefined && value !== null) {
        clauses.push(column + ' = ?');
        values.push(value);
      }
    };
    add('type', filter.type);
    add('project_id', filter.projectId);
    add('repository_id', filter.repositoryId);
    add('branch', filter.branch);
    add('session_id', filter.sessionId);
    add('pr_id', filter.prId);
    if (filter.from) { clauses.push('occurred_at >= ?'); values.push(filter.from); }
    if (filter.to) { clauses.push('occurred_at <= ?'); values.push(filter.to); }
    const where = clauses.length > 0 ? ' WHERE ' + clauses.join(' AND ') : '';
    const limit = Math.max(1, Math.min(1000, filter.limit || 200));
    return this.db.prepare('SELECT * FROM activity_events' + where + ' ORDER BY occurred_at DESC LIMIT ' + limit).all(...values) as Array<Record<string, unknown>>;
  }

  hasBranchObservedEvent(repositoryId: string, branch: string): boolean {
    const row = this.db.prepare(
      "SELECT id FROM activity_events WHERE type = 'branch_observed' AND repository_id = ? AND branch = ? AND source = 'git' LIMIT 1",
    ).get(repositoryId, branch);
    return row !== undefined;
  }

  listBranches(repositoryId?: string): Array<Record<string, unknown>> {
    return repositoryId
      ? this.db.prepare('SELECT * FROM branch_observations WHERE repository_id = ? ORDER BY last_seen_at DESC').all(repositoryId) as Array<Record<string, unknown>>
      : this.db.prepare('SELECT * FROM branch_observations ORDER BY last_seen_at DESC').all() as Array<Record<string, unknown>>;
  }

  listCommits(repositoryId?: string, limit = 50): Array<Record<string, unknown>> {
    const capped = Math.max(1, Math.min(500, limit));
    return repositoryId
      ? this.db.prepare('SELECT * FROM commits WHERE repository_id = ? ORDER BY committed_at DESC LIMIT ' + capped).all(repositoryId) as Array<Record<string, unknown>>
      : this.db.prepare('SELECT * FROM commits ORDER BY committed_at DESC LIMIT ' + capped).all() as Array<Record<string, unknown>>;
  }

  // ---- v0.3 persistence helpers -------------------------------------------

  upsertGitStatusObservation(observation: {
    repositoryId: string; branch: string | null; headSha: string | null;
    stagedCount: number; unstagedCount: number; untrackedCount: number;
    ahead: number; behind: number; upstream: string | null; remote: string | null;
    isDetached: boolean; observedAt: string; source?: string; confidence?: number;
  }): string {
    const id = 'gs:' + observation.repositoryId + ':' + observation.observedAt;
    this.db.prepare(
      `INSERT INTO git_status_observations
        (id, repository_id, branch, head_sha, staged_count, unstaged_count, untracked_count,
         ahead, behind, upstream, remote, is_detached, observed_at, source, confidence)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         staged_count = excluded.staged_count, unstaged_count = excluded.unstaged_count,
         untracked_count = excluded.untracked_count, ahead = excluded.ahead,
         behind = excluded.behind, upstream = excluded.upstream, remote = excluded.remote`,
    ).run(
      id, observation.repositoryId, observation.branch, observation.headSha,
      observation.stagedCount, observation.unstagedCount, observation.untrackedCount,
      observation.ahead, observation.behind, observation.upstream, observation.remote,
      observation.isDetached ? 1 : 0, utc(observation.observedAt),
      observation.source || 'git', observation.confidence ?? 1,
    );
    return id;
  }

  listGitStatusObservations(repositoryId?: string, limit = 50): Array<Record<string, unknown>> {
    const capped = Math.max(1, Math.min(500, limit));
    return repositoryId
      ? this.db.prepare('SELECT * FROM git_status_observations WHERE repository_id = ? ORDER BY observed_at DESC LIMIT ' + capped).all(repositoryId) as Array<Record<string, unknown>>
      : this.db.prepare('SELECT * FROM git_status_observations ORDER BY observed_at DESC LIMIT ' + capped).all() as Array<Record<string, unknown>>;
  }

  getSyncCheckpoint(source: string): Record<string, unknown> | null {
    return (this.db.prepare('SELECT * FROM sync_checkpoints WHERE source = ?').get(source) as Record<string, unknown>) ?? null;
  }

  setSyncCheckpoint(checkpoint: {
    source: string; lastAttemptAt?: string | null; lastSuccessAt?: string | null;
    status: string; message?: string | null; cursor?: string | null; itemCount?: number;
  }): void {
    this.db.prepare(
      `INSERT INTO sync_checkpoints
        (source, last_attempt_at, last_success_at, status, message, cursor, item_count, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(source) DO UPDATE SET
         last_attempt_at = excluded.last_attempt_at,
         last_success_at = COALESCE(excluded.last_success_at, sync_checkpoints.last_success_at),
         status = excluded.status, message = excluded.message,
         cursor = COALESCE(excluded.cursor, sync_checkpoints.cursor),
         item_count = excluded.item_count, updated_at = excluded.updated_at`,
    ).run(
      checkpoint.source, checkpoint.lastAttemptAt ?? null, checkpoint.lastSuccessAt ?? null,
      checkpoint.status, checkpoint.message ?? null, checkpoint.cursor ?? null,
      checkpoint.itemCount ?? 0, nowUTC().toISOString(),
    );
  }

  countInRange(table: string, column: string, from: string, to: string): number {
    const allowed = new Set([
      'activity_events:occurred_at', 'terminal_commands:executed_at', 'file_events:occurred_at',
      'commits:committed_at', 'sessions:started_at', 'reviews:submitted_at', 'pull_requests:updated_at',
    ]);
    const key = table + ':' + column;
    if (!allowed.has(key)) throw new Error('Unsupported range query: ' + key);
    const row = this.db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE ${column} >= ? AND ${column} <= ?`).get(from, to) as { count: number };
    return row.count;
  }

  findProjectsByName(name: string, limit = 20): Array<{ id: string; path: string; name: string; last_activity_at: string | null }> {
    const needle = '%' + name.replace(/[\\%_]/g, (c) => (c === '\\' ? '\\\\' : c === '%' ? '\\%' : '\\_')) + '%';
    return this.db.prepare(
      `SELECT id, path, name, last_activity_at FROM projects
        WHERE name LIKE ? ESCAPE '\\' OR path LIKE ? ESCAPE '\\'
        ORDER BY last_activity_at DESC LIMIT ?`,
    ).all(needle, needle, Math.max(1, Math.min(100, limit))) as Array<{ id: string; path: string; name: string; last_activity_at: string | null }>;
  }

  listReviewsSince(since: string, limit = 500): Array<Record<string, unknown>> {
    return this.db.prepare('SELECT * FROM reviews WHERE submitted_at >= ? ORDER BY submitted_at DESC LIMIT ?').all(since, Math.max(1, Math.min(1000, limit))) as Array<Record<string, unknown>>;
  }

  listCheckRunsSince(since: string, limit = 1000): Array<Record<string, unknown>> {
    return this.db.prepare('SELECT * FROM check_runs WHERE (completed_at >= ? OR started_at >= ?) ORDER BY COALESCE(completed_at, started_at) DESC LIMIT ?').all(since, since, Math.max(1, Math.min(2000, limit))) as Array<Record<string, unknown>>;
  }

  hasFts5(): boolean {
    try {
      const row = this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'fts_events'").get();
      return row !== undefined;
    } catch {
      return false;
    }
  }

  ftsSearch(table: 'fts_events' | 'fts_commands' | 'fts_projects' | 'fts_commits' | 'fts_prs', query: string, limit: number): Array<Record<string, unknown>> {
    // Quote a plain term as a prefix phrase. Parameterized, never concatenated.
    const safe = '"' + query.replace(/"/g, '""') + '"*';
    return this.ftsMatch(table, safe, limit);
  }

  ftsMatch(table: 'fts_events' | 'fts_commands' | 'fts_projects' | 'fts_commits' | 'fts_prs', expression: string, limit: number): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM ${table} WHERE ${table} MATCH ? ORDER BY rowid DESC LIMIT ?`).all(expression, Math.max(1, Math.min(1000, limit))) as Array<Record<string, unknown>>;
  }

  search(query: string): Array<Record<string, unknown>> {
    const pattern = '%' + query.toLowerCase() + '%';
    return this.db.prepare(
      `SELECT * FROM activity_events
       WHERE LOWER(COALESCE(type, '')) LIKE ?
          OR LOWER(COALESCE(branch, '')) LIKE ?
          OR LOWER(COALESCE(source, '')) LIKE ?
          OR LOWER(COALESCE(pr_id, '')) LIKE ?
       ORDER BY occurred_at DESC LIMIT 200`,
    ).all(pattern, pattern, pattern, pattern) as Array<Record<string, unknown>>;
  }

  // ---- v0.4 handoff persistence -------------------------------------------

  insertHandoff(input: {
    id: string;
    projectId: string | null;
    repositoryId: string | null;
    branch: string | null;
    headSha: string | null;
    observedAt: string | null;
    createdAt: string;
    snapshotJson: string;
    evidenceJson: string;
    confidence: string;
    freshness: string;
    schemaVersion: number;
  }): void {
    this.db.prepare(
      `INSERT INTO handoffs
        (id, project_id, repository_id, branch, head_sha, observed_at, created_at,
         snapshot_json, evidence_json, confidence, freshness, schema_version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      input.id, input.projectId, input.repositoryId, input.branch, input.headSha,
      utc(input.observedAt), utc(input.createdAt), input.snapshotJson, input.evidenceJson,
      input.confidence, input.freshness, input.schemaVersion,
    );
  }

  insertProjectState(input: {
    id: string;
    projectId: string;
    state: string;
    reason: string;
    evidenceJson: string;
    confidence: string;
    freshness: string;
    missingSourcesJson: string;
    observedAt: string;
    createdAt: string;
  }): void {
    this.db.prepare(
      `INSERT INTO project_states
        (id, project_id, state, reason, evidence_json, confidence, freshness,
         missing_sources_json, observed_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      input.id, input.projectId, input.state, input.reason, input.evidenceJson,
      input.confidence, input.freshness, input.missingSourcesJson,
      utc(input.observedAt), utc(input.createdAt),
    );
  }

  listProjectStates(projectId: string, limit = 50): Array<Record<string, unknown>> {
    return this.db.prepare(
      'SELECT * FROM project_states WHERE project_id = ? ORDER BY created_at DESC LIMIT ?',
    ).all(projectId, Math.max(1, Math.min(500, limit))) as Array<Record<string, unknown>>;
  }

  getLatestProjectState(projectId: string): Record<string, unknown> | null {
    return (this.db.prepare(
      'SELECT * FROM project_states WHERE project_id = ? ORDER BY created_at DESC, id DESC LIMIT 1',
    ).get(projectId) as Record<string, unknown>) ?? null;
  }

  upsertWorktree(input: {
    id: string;
    repositoryId: string;
    path: string;
    branch: string | null;
    headSha: string | null;
    isMain: boolean;
    isDetached: boolean;
    available: boolean;
    lastObservedAt: string;
  }): void {
    this.db.prepare(
      `INSERT INTO worktrees
        (id, repository_id, path, branch, head_sha, is_main, is_detached, available, last_observed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         branch = excluded.branch, head_sha = excluded.head_sha,
         is_main = excluded.is_main, is_detached = excluded.is_detached,
         available = excluded.available, last_observed_at = excluded.last_observed_at`,
    ).run(
      input.id, input.repositoryId, input.path, input.branch, input.headSha,
      input.isMain ? 1 : 0, input.isDetached ? 1 : 0, input.available ? 1 : 0,
      utc(input.lastObservedAt),
    );
  }

  listWorktrees(options: { repositoryId?: string; all?: boolean; limit?: number } = {}): Array<Record<string, unknown>> {
    const clauses: string[] = [];
    const values: unknown[] = [];
    if (options.repositoryId) { clauses.push('repository_id = ?'); values.push(options.repositoryId); }
    if (!options.all) clauses.push('available = 1');
    const where = clauses.length > 0 ? ' WHERE ' + clauses.join(' AND ') : '';
    const limit = Math.max(1, Math.min(500, options.limit || 200));
    return this.db.prepare(
      `SELECT w.*, r.full_name AS repository_name,
              (SELECT pr.number FROM pull_requests pr
                WHERE pr.repository_id = w.repository_id AND pr.source_branch = w.branch
                  AND pr.state = 'open' ORDER BY pr.updated_at DESC LIMIT 1) AS open_pr_number
         FROM worktrees w LEFT JOIN repositories r ON r.id = w.repository_id${where}
        ORDER BY w.is_main DESC, w.last_observed_at DESC LIMIT ` + limit,
    ).all(...values) as Array<Record<string, unknown>>;
  }

  countWorktrees(repositoryId: string): number {
    const row = this.db.prepare(
      'SELECT COUNT(*) AS total FROM worktrees WHERE repository_id = ? AND available = 1',
    ).get(repositoryId) as { total: number };
    return Number(row.total || 0);
  }

  getHandoff(id: string): Record<string, unknown> | null {
    return (this.db.prepare('SELECT * FROM handoffs WHERE id = ?').get(id) as Record<string, unknown>) ?? null;
  }

  getLatestHandoff(projectId?: string): Record<string, unknown> | null {
    return projectId
      ? (this.db.prepare('SELECT * FROM handoffs WHERE project_id = ? ORDER BY created_at DESC, id DESC LIMIT 1').get(projectId) as Record<string, unknown>) ?? null
      : (this.db.prepare('SELECT * FROM handoffs ORDER BY created_at DESC, id DESC LIMIT 1').get() as Record<string, unknown>) ?? null;
  }

  listHandoffs(limit = 50): Array<Record<string, unknown>> {
    return this.db.prepare('SELECT * FROM handoffs ORDER BY created_at DESC LIMIT ?').all(Math.max(1, Math.min(500, limit))) as Array<Record<string, unknown>>;
  }

  purge(olderThanISO: string | null): void {
    const run = this.db.transaction(() => {
      if (olderThanISO) {
        this.db.prepare('DELETE FROM terminal_commands WHERE executed_at < ?').run(olderThanISO);
        this.db.prepare('DELETE FROM activity_events WHERE occurred_at < ?').run(olderThanISO);
        this.db.prepare('DELETE FROM file_events WHERE occurred_at < ?').run(olderThanISO);
      } else {
        // Child rows first so foreign keys are never violated mid-purge.
        for (const table of PURGE_TABLES) {
          this.db.prepare(`DELETE FROM ${table}`).run();
        }
      }
    });
    run();
  }
}
