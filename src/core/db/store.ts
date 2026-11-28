import Database from 'better-sqlite3';
import { generateId } from '../ids/ids.js';
import { nowUTC } from '../time/time.js';
import type { PullRequest } from '../../github/types.js';
import type { RawCommandEvent } from '../../sources/types.js';

export interface ActivityEventInput {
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

export class Store {
  constructor(private readonly db: InstanceType<typeof Database>) {}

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
    const id = generateId('evt');
    this.db.prepare(
      `INSERT INTO activity_events
       (id, type, occurred_at, project_id, repository_id, branch, commit_id, pr_id, session_id, source, association, confidence, collected_at, sync_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id, input.type, input.occurredAt, input.projectId, input.repositoryId, input.branch,
      input.commitId, input.prId, input.sessionId, input.source, input.association,
      input.confidence, nowUTC().toISOString(), input.syncStatus || 'fresh',
    );
    return id;
  }

  insertCommand(event: RawCommandEvent): string {
    const id = generateId('cmd');
    this.db.prepare(
      `INSERT INTO terminal_commands (id, session_id, command, cwd, executed_at, exit_status, source, redacted, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    ).run(id, event.sessionId || 'historical', event.command, event.cwd, event.executedAt, event.exitStatus, event.source, nowUTC().toISOString());
    return id;
  }

  upsertPullRequest(pr: PullRequest): string {
    const id = pr.repositoryId + ':' + pr.number;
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
    this.db.prepare(
      `INSERT INTO pull_requests
       (id, repository_id, number, title, state, author, source_branch, target_branch, url, created_at, updated_at, merged_at, closed_at, review_decision, failed_checks, pending_checks, last_sync_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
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
    return id;
  }

  count(table: 'projects' | 'repositories' | 'commits' | 'branch_observations' | 'pull_requests' | 'activity_events' | 'terminal_commands'): number {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM ' + table).get() as { count: number };
    return row.count;
  }

  listProjects(): Array<{ id: string; path: string; name: string; last_activity_at: string | null }> {
    return this.db.prepare('SELECT id, path, name, last_activity_at FROM projects ORDER BY last_activity_at DESC').all() as Array<{ id: string; path: string; name: string; last_activity_at: string | null }>;
  }

  listPullRequests(state?: string): PullRequest[] {
    const rows = state && state !== 'all'
      ? this.db.prepare('SELECT * FROM pull_requests WHERE state = ? ORDER BY updated_at DESC').all(state)
      : this.db.prepare('SELECT * FROM pull_requests ORDER BY updated_at DESC').all();
    return (rows as Array<Record<string, unknown>>).map((row) => ({
      repositoryId: String(row.repository_id),
      repositoryFullName: String(row.repository_id),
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
    } else {
      this.db.prepare('DELETE FROM terminal_commands').run();
      this.db.prepare('DELETE FROM activity_events').run();
      this.db.prepare('DELETE FROM commits').run();
      this.db.prepare('DELETE FROM branch_observations').run();
      this.db.prepare('DELETE FROM pull_requests').run();
      this.db.prepare('DELETE FROM reviews').run();
      this.db.prepare('DELETE FROM check_runs').run();
    }
  }
}
