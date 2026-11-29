/**
 * Deterministic unified search. FTS5 is used when available, with a bounded
 * parameterized LIKE fallback. No AI or external search dependency.
 */

import type { ServiceContext } from './context.js';
import type { Store } from '../core/db/store.js';

export interface ParsedSearch {
  terms: string[];
  project: string | null;
  repo: string | null;
  type: string | null;
  after: string | null;
  before: string | null;
  branch: string | null;
  session: string | null;
  pr: string | null;
  limit: number;
  limitExplicit: boolean;
  unknown: string[];
}

const VALUE_FLAGS = new Set(['--project', '--repo', '--type', '--after', '--before', '--branch', '--session', '--pr', '--limit']);

export function parseSearchQuery(args: string[], defaultLimit = 50): ParsedSearch {
  const parsed: ParsedSearch = {
    terms: [], project: null, repo: null, type: null, after: null, before: null,
    branch: null, session: null, pr: null, limit: defaultLimit, limitExplicit: false, unknown: [],
  };
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (VALUE_FLAGS.has(token)) {
      const value = args[++i];
      if (value === undefined) { parsed.unknown.push(token); continue; }
      if (token === '--project') parsed.project = value;
      else if (token === '--repo') parsed.repo = value;
      else if (token === '--type') parsed.type = value.toLowerCase();
      else if (token === '--after') parsed.after = value;
      else if (token === '--before') parsed.before = value;
      else if (token === '--branch') parsed.branch = value;
      else if (token === '--session') parsed.session = value;
      else if (token === '--pr') parsed.pr = value;
      else if (token === '--limit') {
        const n = Number(value);
        parsed.limit = Number.isFinite(n) ? Math.max(1, Math.min(200, Math.floor(n))) : defaultLimit;
        parsed.limitExplicit = true;
      }
      continue;
    }
    if (token.startsWith('--')) {
      parsed.unknown.push(token);
      continue;
    }
    parsed.terms.push(token);
  }
  return parsed;
}

export type SearchCategory =
  | 'event' | 'command' | 'pull-request' | 'project' | 'commit'
  | 'session' | 'branch' | 'file' | 'review' | 'repository';

export interface UnifiedSearchResult {
  id: string;
  category: SearchCategory;
  timestamp: string | null;
  title: string;
  subtitle: string;
  context: string;
  isAdmin: boolean;
  projectName: string | null;
  repositoryName: string | null;
  confidence: number | null;
  association: string | null;
}

function likePattern(parsed: ParsedSearch): string {
  return '%' + parsed.terms.join(' ').toLowerCase() + '%';
}

function ftsExpression(parsed: ParsedSearch): string {
  // Prefix each term so partial words still match, and combine terms with
  // FTS5's AND operator. The whole expression is passed verbatim as a bound
  // MATCH value by Store.ftsMatch.
  return parsed.terms.map((term) => '"' + term.replace(/"/g, '""') + '"*').join(' AND ');
}

function ftsIds(store: Store, table: 'fts_events' | 'fts_commands' | 'fts_projects' | 'fts_commits' | 'fts_prs', parsed: ParsedSearch): Set<string> | null {
  if (parsed.terms.length === 0 || !store.hasFts5()) return null;
  try {
    // ftsExpression already contains FTS5 operators; pass it verbatim as a
    // bound MATCH expression instead of quoting it as one literal phrase.
    return new Set(store.ftsMatch(table, ftsExpression(parsed), 1000).map((row) => String(row.id)));
  } catch {
    return null;
  }
}

function inClause(ids: Set<string>): { sql: string; params: string[] } {
  const values = Array.from(ids).slice(0, 1000);
  return { sql: values.map(() => '?').join(','), params: values };
}

function matchesProjectFilter(parsed: ParsedSearch, projectName: string | null, projectId: string | null): boolean {
  if (!parsed.project) return true;
  const needle = parsed.project.toLowerCase();
  return (projectName || '').toLowerCase().includes(needle) || (projectId || '').toLowerCase().includes(needle);
}

function matchesRepoFilter(parsed: ParsedSearch, repositoryName: string | null): boolean {
  if (!parsed.repo) return true;
  return (repositoryName || '').toLowerCase().includes(parsed.repo.toLowerCase());
}

function matchesTimeFilter(parsed: ParsedSearch, timestamp: string | null): boolean {
  if (!timestamp) return !parsed.after && !parsed.before;
  if (parsed.after && timestamp < parsed.after) return false;
  if (parsed.before && timestamp > parsed.before) return false;
  return true;
}

export function unifiedSearch(context: ServiceContext, parsed: ParsedSearch): UnifiedSearchResult[] {
  const { store, db } = context;
  const pattern = likePattern(parsed);
  const hasText = parsed.terms.length > 0;
  const results: UnifiedSearchResult[] = [];
  const cap = parsed.limit;
  // Fetch a wider candidate set so structured filters are applied before the
  // final result cap instead of filtering an already-truncated newest slice.
  const candidateLimit = Math.min(1000, Math.max(cap * 10, 200));

  const eventIds = ftsIds(store, 'fts_events', parsed);
  const eventRows = eventIds
    ? db.prepare(`SELECT * FROM activity_events WHERE id IN (${inClause(eventIds).sql}) ORDER BY occurred_at DESC LIMIT ?`).all(...inClause(eventIds).params, candidateLimit) as Array<Record<string, unknown>>
    : hasText
      ? db.prepare(
        `SELECT * FROM activity_events WHERE
          LOWER(COALESCE(type,'')) LIKE ? OR LOWER(COALESCE(branch,'')) LIKE ?
          OR LOWER(COALESCE(source,'')) LIKE ? OR LOWER(COALESCE(pr_id,'')) LIKE ?
          ORDER BY occurred_at DESC LIMIT ?`,
      ).all(pattern, pattern, pattern, pattern, candidateLimit) as Array<Record<string, unknown>>
      : db.prepare('SELECT * FROM activity_events ORDER BY occurred_at DESC LIMIT ?').all(candidateLimit) as Array<Record<string, unknown>>;
  for (const row of eventRows) {
    const projectName = row.project_id ? (db.prepare('SELECT name FROM projects WHERE id = ?').get(row.project_id) as { name: string } | undefined)?.name ?? null : null;
    const repositoryName = row.repository_id ? (db.prepare('SELECT full_name FROM repositories WHERE id = ?').get(row.repository_id) as { full_name: string } | undefined)?.full_name ?? null : null;
    if (!matchesProjectFilter(parsed, projectName, row.project_id ? String(row.project_id) : null)) continue;
    if (!matchesRepoFilter(parsed, repositoryName)) continue;
    if (!matchesTimeFilter(parsed, row.occurred_at ? String(row.occurred_at) : null)) continue;
    if (parsed.type && String(row.type) !== parsed.type) continue;
    if (parsed.branch && String(row.branch || '') !== parsed.branch) continue;
    if (parsed.session && String(row.session_id || '') !== parsed.session) continue;
    if (parsed.pr && String(row.pr_id || '') !== parsed.pr) continue;
    results.push({
      id: String(row.id), category: 'event', timestamp: row.occurred_at ? String(row.occurred_at) : null,
      title: String(row.type).replace(/_/g, ' '), subtitle: repositoryName || projectName || String(row.source),
      context: String(row.branch || '') || (row.pr_id ? 'PR #' + String(row.pr_id) : String(row.source)),
      isAdmin: false, projectName, repositoryName,
      confidence: Number(row.confidence || 0), association: String(row.association || 'none'),
    });
  }

  const commandIds = ftsIds(store, 'fts_commands', parsed);
  const commandRows = commandIds
    ? db.prepare(`SELECT * FROM terminal_commands WHERE id IN (${inClause(commandIds).sql}) ORDER BY executed_at DESC LIMIT ?`).all(...inClause(commandIds).params, candidateLimit) as Array<Record<string, unknown>>
    : hasText
      ? db.prepare('SELECT * FROM terminal_commands WHERE LOWER(command) LIKE ? OR LOWER(COALESCE(cwd,\'\')) LIKE ? ORDER BY executed_at DESC LIMIT ?').all(pattern, pattern, candidateLimit) as Array<Record<string, unknown>>
      : db.prepare('SELECT * FROM terminal_commands ORDER BY executed_at DESC LIMIT ?').all(candidateLimit) as Array<Record<string, unknown>>;
  for (const row of commandRows) {
    if (!matchesTimeFilter(parsed, String(row.executed_at))) continue;
    if (parsed.session && String(row.session_id || '') !== parsed.session) continue;
    if (parsed.type && parsed.type !== 'command') continue;
    if (parsed.project) {
      const match = row.cwd ? store.findProjectForPath(String(row.cwd)) : null;
      if (!match || !matchesProjectFilter(parsed, match.name, match.id)) continue;
    }
    const commandRepository = row.cwd ? store.findRepositoryForPath(String(row.cwd))?.fullName ?? null : null;
    if (!matchesRepoFilter(parsed, commandRepository)) continue;
    results.push({
      id: String(row.id), category: 'command', timestamp: String(row.executed_at),
      title: String(row.command), subtitle: String(row.cwd || ''), context: String(row.source),
      isAdmin: /dejavu/i.test(String(row.command)), projectName: null, repositoryName: commandRepository,
      confidence: row.timestamp_kind === 'inferred' ? 0.5 : 1, association: String(row.timestamp_kind || 'observed'),
    });
  }

  const projectIds = ftsIds(store, 'fts_projects', parsed);
  const projectRows = projectIds
    ? db.prepare(`SELECT * FROM projects WHERE id IN (${inClause(projectIds).sql}) ORDER BY last_activity_at DESC LIMIT ?`).all(...inClause(projectIds).params, candidateLimit) as Array<Record<string, unknown>>
    : hasText
      ? db.prepare('SELECT * FROM projects WHERE LOWER(name) LIKE ? OR LOWER(path) LIKE ? ORDER BY last_activity_at DESC LIMIT ?').all(pattern, pattern, candidateLimit) as Array<Record<string, unknown>>
      : db.prepare('SELECT * FROM projects ORDER BY last_activity_at DESC LIMIT ?').all(candidateLimit) as Array<Record<string, unknown>>;
  for (const row of projectRows) {
    if (!matchesProjectFilter(parsed, String(row.name), String(row.id))) continue;
    if (!matchesTimeFilter(parsed, row.last_activity_at ? String(row.last_activity_at) : null)) continue;
    if (parsed.type && parsed.type !== 'project') continue;
    results.push({
      id: String(row.id), category: 'project', timestamp: row.last_activity_at ? String(row.last_activity_at) : null,
      title: String(row.name), subtitle: String(row.path), context: 'project',
      isAdmin: false, projectName: String(row.name), repositoryName: null, confidence: 1, association: 'verified',
    });
  }

  // Repositories are a first-class search category, not just a filter.
  const repositoryRows = db.prepare(
    `SELECT id, full_name, local_path, remote_url, updated_at FROM repositories
      ORDER BY updated_at DESC LIMIT ?`,
  ).all(candidateLimit) as Array<Record<string, unknown>>;
  for (const row of repositoryRows) {
    const fullName = String(row.full_name || '');
    const text = `${fullName} ${String(row.local_path || '')} ${String(row.remote_url || '')}`;
    if (hasText && !text.toLowerCase().includes(parsed.terms.join(' ').toLowerCase())) continue;
    if (parsed.type && parsed.type !== 'repository') continue;
    if (!matchesRepoFilter(parsed, fullName)) continue;
    if (!matchesTimeFilter(parsed, row.updated_at ? String(row.updated_at) : null)) continue;
    if (parsed.project) {
      const match = store.findProjectForPath(String(row.local_path));
      if (!match || !matchesProjectFilter(parsed, match.name, match.id)) continue;
    }
    results.push({
      id: String(row.id), category: 'repository', timestamp: row.updated_at ? String(row.updated_at) : null,
      title: fullName, subtitle: String(row.local_path || ''), context: String(row.remote_url || 'no remote'),
      isAdmin: false, projectName: null, repositoryName: fullName, confidence: 1, association: 'verified',
    });
  }

  const commitIds = ftsIds(store, 'fts_commits', parsed);
  const commitRows = commitIds
    ? db.prepare(`SELECT c.*, r.full_name AS repository_name FROM commits c LEFT JOIN repositories r ON r.id = c.repository_id WHERE c.id IN (${inClause(commitIds).sql}) ORDER BY c.committed_at DESC LIMIT ?`).all(...inClause(commitIds).params, candidateLimit) as Array<Record<string, unknown>>
    : hasText
      ? db.prepare(`SELECT c.*, r.full_name AS repository_name FROM commits c LEFT JOIN repositories r ON r.id = c.repository_id WHERE LOWER(c.message) LIKE ? OR LOWER(c.hash) LIKE ? ORDER BY c.committed_at DESC LIMIT ?`).all(pattern, pattern, candidateLimit) as Array<Record<string, unknown>>
      : db.prepare(`SELECT c.*, r.full_name AS repository_name FROM commits c LEFT JOIN repositories r ON r.id = c.repository_id ORDER BY c.committed_at DESC LIMIT ?`).all(candidateLimit) as Array<Record<string, unknown>>;
  for (const row of commitRows) {
    if (!matchesRepoFilter(parsed, row.repository_name ? String(row.repository_name) : null)) continue;
    if (!matchesTimeFilter(parsed, String(row.committed_at))) continue;
    if (parsed.type && parsed.type !== 'commit') continue;
    if (parsed.project) {
      const repo = row.repository_id ? db.prepare('SELECT local_path FROM repositories WHERE id = ?').get(row.repository_id) as { local_path: string } | undefined : undefined;
      const match = repo ? store.findProjectForPath(repo.local_path) : null;
      if (!match || !matchesProjectFilter(parsed, match.name, match.id)) continue;
    }
    results.push({
      id: String(row.id), category: 'commit', timestamp: String(row.committed_at),
      title: String(row.message), subtitle: String(row.repository_name || 'unknown repository'),
      context: String(row.hash).slice(0, 10), isAdmin: false, projectName: null,
      repositoryName: row.repository_name ? String(row.repository_name) : null, confidence: 1, association: 'verified',
    });
  }

  const prIds = ftsIds(store, 'fts_prs', parsed);
  const prRows = prIds
    ? db.prepare(`SELECT p.*, r.full_name AS repository_name FROM pull_requests p LEFT JOIN repositories r ON r.id = p.repository_id WHERE p.id IN (${inClause(prIds).sql}) ORDER BY p.updated_at DESC LIMIT ?`).all(...inClause(prIds).params, candidateLimit) as Array<Record<string, unknown>>
    : hasText
      ? db.prepare(`SELECT p.*, r.full_name AS repository_name FROM pull_requests p LEFT JOIN repositories r ON r.id = p.repository_id WHERE LOWER(p.title) LIKE ? OR CAST(p.number AS TEXT) LIKE ? ORDER BY p.updated_at DESC LIMIT ?`).all(pattern, pattern, candidateLimit) as Array<Record<string, unknown>>
      : db.prepare(`SELECT p.*, r.full_name AS repository_name FROM pull_requests p LEFT JOIN repositories r ON r.id = p.repository_id ORDER BY p.updated_at DESC LIMIT ?`).all(candidateLimit) as Array<Record<string, unknown>>;
  for (const row of prRows) {
    if (!matchesRepoFilter(parsed, row.repository_name ? String(row.repository_name) : null)) continue;
    if (parsed.type && !['pr', 'pull-request', 'pull_request'].includes(parsed.type)) continue;
    if (parsed.branch && String(row.source_branch || '') !== parsed.branch) continue;
    if (parsed.pr && String(row.number) !== parsed.pr) continue;
    if (parsed.project) {
      const repoPath = db.prepare('SELECT local_path FROM repositories WHERE id = ?').get(row.repository_id) as { local_path: string } | undefined;
      const match = repoPath ? store.findProjectForPath(repoPath.local_path) : null;
      if (!match || !matchesProjectFilter(parsed, match.name, match.id)) continue;
    }
    if (!matchesTimeFilter(parsed, row.updated_at ? String(row.updated_at) : null)) continue;
    results.push({
      id: String(row.id), category: 'pull-request', timestamp: row.updated_at ? String(row.updated_at) : null,
      title: String(row.title), subtitle: '#' + String(row.number) + ' · ' + String(row.state),
      context: String(row.repository_name || 'unknown repository'), isAdmin: false, projectName: null,
      repositoryName: row.repository_name ? String(row.repository_name) : null,
      confidence: Number(row.failed_checks || 0) > 0 ? 1 : 1, association: 'verified',
    });
  }

  const sessionRows = db.prepare(
    `SELECT id, shell, started_at, ended_at, command_count FROM sessions ORDER BY started_at DESC LIMIT ?`,
  ).all(candidateLimit) as Array<Record<string, unknown>>;
  for (const row of sessionRows) {
    const text = `${row.id} ${row.shell}`;
    if (hasText && !text.toLowerCase().includes(parsed.terms.join(' ').toLowerCase())) continue;
    if (parsed.session && String(row.id) !== parsed.session) continue;
    if (parsed.type && parsed.type !== 'session') continue;
    if (!matchesTimeFilter(parsed, String(row.started_at))) continue;
    results.push({
      id: String(row.id), category: 'session', timestamp: String(row.started_at),
      title: String(row.id), subtitle: `${row.shell} · ${row.command_count} commands`,
      context: row.ended_at ? 'ended' : 'no end observation', isAdmin: false, projectName: null,
      repositoryName: null, confidence: 1, association: 'verified',
    });
  }

  const branchRows = db.prepare(
    `SELECT b.*, r.full_name AS repository_name FROM branch_observations b LEFT JOIN repositories r ON r.id = b.repository_id ORDER BY b.last_seen_at DESC LIMIT ?`,
  ).all(candidateLimit) as Array<Record<string, unknown>>;
  for (const row of branchRows) {
    if (hasText && !String(row.branch).toLowerCase().includes(parsed.terms.join(' ').toLowerCase())) continue;
    if (parsed.branch && String(row.branch) !== parsed.branch) continue;
    if (parsed.type && parsed.type !== 'branch') continue;
    if (!matchesTimeFilter(parsed, row.last_seen_at ? String(row.last_seen_at) : null)) continue;
    if (!matchesRepoFilter(parsed, row.repository_name ? String(row.repository_name) : null)) continue;
    results.push({
      id: String(row.id), category: 'branch', timestamp: String(row.last_seen_at),
      title: String(row.branch), subtitle: String(row.repository_name || 'unknown repository'),
      context: 'branch observation', isAdmin: false, projectName: null,
      repositoryName: row.repository_name ? String(row.repository_name) : null, confidence: 1, association: 'verified',
    });
  }

  const fileRows = db.prepare(
    `SELECT f.*, p.name AS project_name FROM file_events f LEFT JOIN projects p ON p.id = f.project_id ORDER BY f.occurred_at DESC LIMIT ?`,
  ).all(candidateLimit) as Array<Record<string, unknown>>;
  for (const row of fileRows) {
    if (hasText && !String(row.path).toLowerCase().includes(parsed.terms.join(' ').toLowerCase())) continue;
    if (parsed.type && parsed.type !== 'file') continue;
    if (!matchesTimeFilter(parsed, String(row.occurred_at))) continue;
    if (!matchesProjectFilter(parsed, row.project_name ? String(row.project_name) : null, row.project_id ? String(row.project_id) : null)) continue;
    if (parsed.session && String(row.session_id || '') !== parsed.session) continue;
    results.push({
      id: String(row.id), category: 'file', timestamp: String(row.occurred_at),
      title: String(row.event_type).replace(/_/g, ' '), subtitle: String(row.path),
      context: row.project_name ? String(row.project_name) : 'unattributed file event',
      isAdmin: false, projectName: row.project_name ? String(row.project_name) : null,
      repositoryName: null, confidence: row.project_id ? 0.9 : 0.4, association: row.project_id ? 'verified' : 'none',
    });
  }

  const reviewRows = db.prepare(
    `SELECT rv.*, p.number, r.full_name AS repository_name FROM reviews rv
      JOIN pull_requests p ON p.id = rv.pull_request_id
      LEFT JOIN repositories r ON r.id = p.repository_id
      ORDER BY rv.submitted_at DESC LIMIT ?`,
  ).all(candidateLimit) as Array<Record<string, unknown>>;
  for (const row of reviewRows) {
    const text = `${row.author || ''} ${row.state || ''} ${row.body || ''}`;
    if (hasText && !text.toLowerCase().includes(parsed.terms.join(' ').toLowerCase())) continue;
    if (parsed.type && parsed.type !== 'review') continue;
    if (!matchesTimeFilter(parsed, row.submitted_at ? String(row.submitted_at) : null)) continue;
    if (!matchesRepoFilter(parsed, row.repository_name ? String(row.repository_name) : null)) continue;
    if (parsed.pr && String(row.number) !== parsed.pr) continue;
    results.push({
      id: String(row.id), category: 'review', timestamp: row.submitted_at ? String(row.submitted_at) : null,
      title: `Review by ${String(row.author || 'unknown')}`, subtitle: String(row.state || 'unknown'),
      context: `#${String(row.number)} · ${String(row.repository_name || 'unknown repository')}`,
      isAdmin: false, projectName: null, repositoryName: row.repository_name ? String(row.repository_name) : null,
      confidence: 1, association: 'verified',
    });
  }

  return results
    .sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''))
    .slice(0, candidateLimit);
}
