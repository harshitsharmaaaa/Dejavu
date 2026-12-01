/**
 * Read-only Git worktree discovery. Worktrees are attached to an existing
 * repository identity; they are never indexed as unrelated projects.
 */

import { existsSync } from 'fs';
import type { ServiceContext } from './context.js';
import { GitCliClient } from '../git/client.js';
import { parseWorktreePorcelain, type WorktreeEntry } from '../git/worktrees.js';
import { redactSecrets } from '../core/secrets/redaction.js';
import { isSuppressed } from './privacyControl.js';

/** Case-insensitive Windows path normalization with forward slashes. */
export function normalizeWorktreePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

export interface WorktreeRecord {
  id: string;
  path: string;
  repositoryId: string | null;
  repository: string | null;
  branch: string | null;
  headSha: string | null;
  isMain: boolean;
  isDetached: boolean;
  isBare: boolean;
  prunable: string | null;
  available: boolean;
  lastObservedAt: string;
  openPrNumber: number | null;
}

export interface WorktreeReport {
  repository: string | null;
  availability: 'available' | 'unavailable';
  reason: string;
  worktrees: WorktreeRecord[];
  notes: string[];
}

export interface WorktreeOptions {
  git?: GitCliClient;
  now?: Date;
  persist?: boolean;
}

function toRecord(
  entry: WorktreeEntry,
  repositoryId: string,
  repository: string,
  isMain: boolean,
  now: Date,
): WorktreeRecord {
  const normalized = normalizeWorktreePath(entry.path);
  const available = existsSync(entry.path) && entry.prunable === null;
  return {
    id: repositoryId + ':' + normalized,
    path: entry.path,
    repositoryId,
    repository,
    branch: entry.branch,
    headSha: entry.head,
    isMain,
    isDetached: entry.detached,
    isBare: entry.bare,
    prunable: entry.prunable,
    available,
    lastObservedAt: now.toISOString(),
    openPrNumber: null,
  };
}

export async function discoverWorktrees(
  context: ServiceContext,
  repoPath: string,
  options: WorktreeOptions = {},
): Promise<WorktreeReport> {
  const now = options.now || context.now;
  const notes = [
    'Worktree discovery uses read-only `git worktree list --porcelain`; no checkout, prune or delete is performed.',
    'Linked worktrees are attached to the matched repository identity, not indexed as new projects.',
  ];
  const repo = context.store.findRepositoryForPath(repoPath);
  if (isSuppressed(context.store, repoPath)) {
    return {
      repository: repo?.fullName ?? null, availability: 'unavailable',
      reason: 'Repository is excluded or opted out of tracking; worktrees were not collected.',
      worktrees: [], notes,
    };
  }
  if (!existsSync(repoPath)) {
    return {
      repository: repo?.fullName ?? null, availability: 'unavailable',
      reason: 'Repository path does not exist; worktrees are unavailable.', worktrees: [], notes,
    };
  }
  let output: string;
  try {
    output = await (options.git ?? new GitCliClient()).listWorktrees(repoPath);
  } catch (error) {
    return {
      repository: repo?.fullName ?? null, availability: 'unavailable',
      reason: 'Git worktree metadata could not be read: ' + redactSecrets(String(error)),
      worktrees: [], notes,
    };
  }
  const entries = parseWorktreePorcelain(output);
  if (entries.length === 0) {
    return {
      repository: repo?.fullName ?? null, availability: 'available',
      reason: 'No worktree metadata was returned; nothing was inferred.', worktrees: [], notes,
    };
  }
  if (!repo) {
    notes.push('No repository identity was matched by path; worktrees were not persisted.');
    return {
      repository: null, availability: 'available',
      reason: 'Worktree metadata was read but has no known repository identity.', worktrees: [], notes,
    };
  }
  // Git lists the main worktree first. A path match to the indexed repository
  // alone must not relabel a linked checkout that points at that path.
  const records = entries
    .map((entry, index) => toRecord(entry, repo.id, repo.fullName, index === 0, now))
    .filter((record) => {
      if (isSuppressed(context.store, record.path)) {
        notes.push(`Worktree ${record.path} is excluded or opted out; it was not persisted.`);
        return false;
      }
      return true;
    });

  if (options.persist !== false && records.length > 0) {
    context.db.transaction(() => {
      for (const record of records) {
        context.store.upsertWorktree({
          id: record.id, repositoryId: repo.id, path: record.path, branch: record.branch,
          headSha: record.headSha, isMain: record.isMain, isDetached: record.isDetached,
          available: record.available, lastObservedAt: record.lastObservedAt,
        });
      }
      // Only after successful discovery: previously known worktrees that are
      // no longer reported become unavailable instead of lingering as active.
      const placeholders = records.map(() => '?').join(', ');
      context.db.prepare(
        `UPDATE worktrees SET available = 0 WHERE repository_id = ? AND id NOT IN (${placeholders})`,
      ).run(repo.id, ...records.map((record) => record.id));
    })();
  }
  for (const record of records) {
    if (!record.available) notes.push(`Worktree ${record.path} is unavailable or prunable; it is excluded from active views.`);
    if (record.isDetached) notes.push(`Worktree ${record.path} is in detached HEAD state.`);
  }
  return {
    repository: repo.fullName, availability: 'available',
    reason: `${records.length} worktree(s) observed.`, worktrees: records, notes,
  };
}

/** Read persisted worktrees, with explicit PR association by repository identity. */
export function listWorktrees(context: ServiceContext, all = false): WorktreeRecord[] {
  return context.store.listWorktrees({ all }).map((row) => ({
    id: String(row.id),
    path: String(row.path),
    repositoryId: String(row.repository_id),
    repository: row.repository_name ? String(row.repository_name) : null,
    branch: row.branch ? String(row.branch) : null,
    headSha: row.head_sha ? String(row.head_sha) : null,
    isMain: Number(row.is_main) === 1,
    isDetached: Number(row.is_detached) === 1,
    isBare: false,
    prunable: null,
    available: Number(row.available) === 1,
    lastObservedAt: String(row.last_observed_at),
    openPrNumber: row.open_pr_number === null || row.open_pr_number === undefined ? null : Number(row.open_pr_number),
  }));
}

export function formatWorktrees(report: { worktrees: WorktreeRecord[]; notes: string[] }): string {
  const lines: string[] = ['GIT WORKTREES (read-only)'];
  if (report.worktrees.length === 0) {
    lines.push('  No worktrees observed. Run `dejavu worktrees` from a known repository path.');
  } else {
    lines.push('TYPE\tBRANCH\tHEAD\tAVAILABILITY\tPATH\tPR');
    for (const tree of report.worktrees) {
      lines.push([
        tree.isMain ? 'main' : tree.isDetached ? 'linked (detached)' : 'linked',
        tree.branch || (tree.isDetached ? 'detached' : '-'),
        tree.headSha ? tree.headSha.slice(0, 10) : '-',
        tree.prunable ? `prunable: ${tree.prunable}` : tree.available ? 'available' : 'missing',
        tree.path,
        tree.openPrNumber ? '#' + tree.openPrNumber : '-',
      ].join('\t'));
    }
  }
  lines.push('', ...report.notes.map((note) => '  ' + note));
  return lines.join('\n');
}
