import Database from 'better-sqlite3';
import { generateId } from '../ids/ids.js';
import { nowUTC } from '../time/time.js';
import type { PullRequest } from '../../github/types.js';
import type { RawCommandEvent } from '../../sources/types.js';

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
  constructor(private readonly db: InstanceType<typeof Database>) {}

  getDb(): InstanceType<typeof Database> {
    return this.db;
  }

  upsertProject(path: string, name: string, createdByScan = 'scan'): string {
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

  findProjectForPath(filePathOrDir: string): { id: string; path: string; name: string } | null {
    const normalized = filePathOrDir.replace(/\\/g, '/').toLowerCase();
    const projects = this.listProjects();
    let bestMatch: { id: string; path: string; name: string } | null = null;
    let longestPathLen = -1;

    for (const proj of projects) {
      const projPath = proj.path.replace(/\\/g, '/').toLowerCase();
      if (normalized === projPath || normalized.startsWith(projPath + '/')) {
        if (projPath.length > longestPathLen) {
          longestPathLen = projPath.length;
          bestMatch = proj;
        }
      }
    }
    return bestMatch;
  }

  findRepositoryForPath(filePathOrDir: string): { id: string; fullName: string; localPath: string } | null {
    const normalized = filePathOrDir.replace(/\\/g, '/').toLowerCase();
    const repos = this.db.prepare('SELECT id, full_name, local_path FROM repositories').all() as Array<{
      id: string;
      full_name: string;
      local_path: string;
    }>;
    let bestMatch: { id: string; fullName: string; localPath: string } | null = null;
    let longestPathLen = -1;

    for (const repo of repos) {
      const repoPath = repo.local_path.replace(/\\/g, '/').toLowerCase();
      if (normalized === repoPath || normalized.startsWith(repoPath + '/')) {
        if (repoPath.length > longestPathLen) {
          longestPathLen = repoPath.length;
          bestMatch = { id: repo.id, fullName: repo.full_name, localPath: repo.local_path };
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

  upsertCommit(repositoryId: string, hash: string, message: string, author: string, authorAt: string): void {
    const id = repositoryId + ':' + hash;
    this.db.prepare(
      `INSERT INTO commits (id, repository_id, hash, message, author, author_at, committed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET message = excluded.message, author = excluded.author, author_at = excluded.author_at`,
    ).run(id, repositoryId, hash, message, author, authorAt, authorAt);
  }

  upsertBranchObservation(repositoryId: string, branch: string, seenAt: string): void {
    const id = repositoryId + ':' + branch;
    this.db.prepare(
      `INSERT INTO branch_observations (id, repository_id, branch, first_seen_at, last_seen_at, last_event_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET last_seen_at = excluded.last_seen_at, last_event_at = excluded.last_event_at`,
    ).run(id, repositoryId, branch, seenAt, seenAt, seenAt);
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
      id, input.type, input.occurredAt, input.projectId, input.repositoryId, input.branch,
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
    ).run(id, shell, startedAt, endedAt);
  }

  endSession(id: string, endedAt: string): void {
    this.db.prepare('UPDATE sessions SET ended_at = ? WHERE id = ?').run(endedAt, id);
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
      this.upsertSession(sessionId, 'powershell', event.executedAt);
    }

    this.db.prepare(
      `INSERT INTO terminal_commands (id, session_id, command, cwd, executed_at, exit_status, source, redacted, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
       ON CONFLICT(id) DO UPDATE SET
         exit_status = COALESCE(excluded.exit_status, terminal_commands.exit_status),
         cwd = COALESCE(excluded.cwd, terminal_commands.cwd)`,
    ).run(id, sessionId, event.command, event.cwd, event.executedAt, event.exitStatus, event.source, nowUTC().toISOString());

    this.incrementSessionCommandCount(sessionId);
    return id;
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

  upsertPullRequest(pr: PullRequest): string {
    let repositoryId = pr.repositoryId;
    const existingRepo = this.db.prepare(
      'SELECT id FROM repositories WHERE full_name = ? OR id = ? LIMIT 1',
    ).get(pr.repositoryFullName, pr.repositoryId) as { id: string } | undefined;
    if (existingRepo) {
      repositoryId = existingRepo.id;
    } else {
      repositoryId = generateId('repo');
      const now = nowUTC().toISOString();
      this.db.prepare(
        'INSERT INTO repositories (id, full_name, local_path, remote_url, default_branch, is_private, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, 0, ?, ?)',
      ).run(repositoryId, pr.repositoryFullName, 'remote:' + pr.repositoryFullName, null, now, now);
    }
    const id = repositoryId + ':' + pr.number;
    this.db.prepare(
      `INSERT INTO pull_requests
       (id, repository_id, number, title, state, author, source_branch, target_branch, url, created_at, updated_at, merged_at, closed_at, review_decision, failed_checks, pending_checks, last_sync_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(repository_id, number) DO UPDATE SET
         title = excluded.title, state = excluded.state, author = excluded.author,
         source_branch = excluded.source_branch, target_branch = excluded.target_branch,
         url = excluded.url, created_at = excluded.created_at, updated_at = excluded.updated_at,
         merged_at = excluded.merged_at, closed_at = excluded.closed_at,
         review_decision = excluded.review_decision, failed_checks = excluded.failed_checks,
         pending_checks = excluded.pending_checks, last_sync_at = excluded.last_sync_at`,
    ).run(
      id, repositoryId, pr.number, pr.title, pr.state, pr.author, pr.sourceBranch,
      pr.targetBranch, pr.url, pr.createdAt, pr.updatedAt, pr.mergedAt, pr.closedAt,
      pr.reviewDecision, pr.failedChecks, pr.pendingChecks, nowUTC().toISOString(),
    );
    pr.repositoryId = repositoryId;
    return id;
  }

  upsertReview(review: { id: string; pullRequestId: string; author: string | null; state: string; submittedAt: string | null }): void {
    this.db.prepare(
      `INSERT INTO reviews (id, pull_request_id, author, state, submitted_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         author = excluded.author,
         state = excluded.state,
         submitted_at = excluded.submitted_at`,
    ).run(review.id, review.pullRequestId, review.author, review.state, review.submittedAt);
  }

  listReviews(pullRequestId?: string): Array<Record<string, unknown>> {
    return pullRequestId
      ? this.db.prepare('SELECT * FROM reviews WHERE pull_request_id = ? ORDER BY submitted_at DESC').all(pullRequestId) as Array<Record<string, unknown>>
      : this.db.prepare('SELECT * FROM reviews ORDER BY submitted_at DESC').all() as Array<Record<string, unknown>>;
  }

  upsertCheckRun(checkRun: { id: string; pullRequestId: string; name: string | null; status: string | null; conclusion: string | null; startedAt: string | null; completedAt: string | null }): void {
    this.db.prepare(
      `INSERT INTO check_runs (id, pull_request_id, name, status, conclusion, started_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         status = excluded.status,
         conclusion = excluded.conclusion,
         started_at = excluded.started_at,
         completed_at = excluded.completed_at`,
    ).run(checkRun.id, checkRun.pullRequestId, checkRun.name, checkRun.status, checkRun.conclusion, checkRun.startedAt, checkRun.completedAt);
  }

  listCheckRuns(pullRequestId?: string): Array<Record<string, unknown>> {
    return pullRequestId
      ? this.db.prepare('SELECT * FROM check_runs WHERE pull_request_id = ? ORDER BY started_at DESC').all(pullRequestId) as Array<Record<string, unknown>>
      : this.db.prepare('SELECT * FROM check_runs ORDER BY started_at DESC').all() as Array<Record<string, unknown>>;
  }

  insertFileEvent(event: { id?: string; projectId: string | null; path: string; eventType: string; occurredAt: string; sessionId?: string | null; source?: string }): string {
    const id = event.id || generateId('fevt');
    this.db.prepare(
      `INSERT INTO file_events (id, project_id, path, event_type, occurred_at, session_id, source)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
    ).run(id, event.projectId, event.path, event.eventType, event.occurredAt, event.sessionId || null, event.source || 'file_system');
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
    ).run(source, filePath, lastByteOffset, lastLine, lastEventAt, now);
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

  count(table: 'projects' | 'repositories' | 'commits' | 'branch_observations' | 'pull_requests' | 'activity_events' | 'terminal_commands' | 'sessions' | 'file_events' | 'reviews' | 'check_runs'): number {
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

  purge(olderThanISO: string | null): void {
    if (olderThanISO) {
      this.db.prepare('DELETE FROM terminal_commands WHERE executed_at < ?').run(olderThanISO);
      this.db.prepare('DELETE FROM activity_events WHERE occurred_at < ?').run(olderThanISO);
      this.db.prepare('DELETE FROM file_events WHERE occurred_at < ?').run(olderThanISO);
    } else {
      this.db.prepare('DELETE FROM terminal_commands').run();
      this.db.prepare('DELETE FROM activity_events').run();
      this.db.prepare('DELETE FROM file_events').run();
      this.db.prepare('DELETE FROM commits').run();
      this.db.prepare('DELETE FROM branch_observations').run();
      this.db.prepare('DELETE FROM pull_requests').run();
      this.db.prepare('DELETE FROM reviews').run();
      this.db.prepare('DELETE FROM check_runs').run();
      this.db.prepare('DELETE FROM sessions').run();
      this.db.prepare('DELETE FROM ingestion_checkpoints').run();
    }
  }
}
