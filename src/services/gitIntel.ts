/**
 * Read-only Git observation and branch analysis. Never mutates a repository.
 */

import { existsSync } from 'fs';
import type { ServiceContext } from './context.js';
import { GitCliClient } from '../git/client.js';
import { GitIntelClient, type GitBranchState, type RepositoryProbe } from '../git/intel.js';

export interface RepositoryState {
  id: string;
  fullName: string;
  localPath: string;
  probe: RepositoryProbe | null;
  indexedBranch: string | null;
  indexedCommits: number;
  availability: string;
}

export interface BranchAnalysis extends GitBranchState {
  repository: string;
  stale: boolean;
  staleReason: string;
  unmerged: boolean;
  prNumber: number | null;
  prState: string | null;
}

export interface BranchReport {
  branches: BranchAnalysis[];
  staleDays: number;
  /** False when upstream tracking metadata could not be read for any repository. */
  trackingAvailable: boolean;
  notes: string[];
}

export const STALE_BRANCH_DAYS = 30;

function staleDaysFromEnvironment(): number {
  const raw = process.env.DEJAVU_STALE_BRANCH_DAYS;
  const parsed = raw ? Number(raw) : STALE_BRANCH_DAYS;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : STALE_BRANCH_DAYS;
}

export async function collectRepositoryStatus(
  context: ServiceContext,
  repoPath: string,
  intel: GitIntelClient = new GitIntelClient(),
): Promise<RepositoryProbe> {
  if (!existsSync(repoPath)) throw new Error('Repository path does not exist: ' + repoPath);
  const probe = await intel.probe(repoPath);
  const repo = context.store.findRepositoryForPath(repoPath);
  if (repo) {
    context.store.upsertGitStatusObservation({
      repositoryId: repo.id,
      branch: probe.branch,
      headSha: probe.head,
      stagedCount: probe.status.staged,
      unstagedCount: probe.status.unstaged,
      untrackedCount: probe.status.untracked,
      ahead: probe.status.ahead,
      behind: probe.status.behind,
      upstream: probe.status.upstream,
      remote: probe.remote,
      isDetached: probe.detached,
      observedAt: probe.observedAt,
    });
  }
  return probe;
}

export async function buildGitOverview(context: ServiceContext): Promise<{
  repositories: RepositoryState[];
  notes: string[];
}> {
  const repos = context.db.prepare(
    `SELECT r.id, r.full_name, r.local_path, r.default_branch,
            (SELECT COUNT(*) FROM commits c WHERE c.repository_id = r.id) AS commit_count,
            (SELECT branch FROM branch_observations b WHERE b.repository_id = r.id ORDER BY b.last_seen_at DESC LIMIT 1) AS indexed_branch
       FROM repositories r ORDER BY r.updated_at DESC LIMIT 200`,
  ).all() as Array<Record<string, unknown>>;
  const intel = new GitIntelClient();
  const repositories: RepositoryState[] = [];
  for (const row of repos) {
    const path = String(row.local_path);
    let probe: RepositoryProbe | null = null;
    let availability = 'unavailable';
    if (existsSync(path)) {
      try {
        probe = await intel.probe(path);
        availability = 'observed';
        if (context.store.findRepositoryForPath(path)) {
          context.store.upsertGitStatusObservation({
            repositoryId: String(row.id), branch: probe.branch, headSha: probe.head,
            stagedCount: probe.status.staged, unstagedCount: probe.status.unstaged,
            untrackedCount: probe.status.untracked, ahead: probe.status.ahead,
            behind: probe.status.behind, upstream: probe.status.upstream,
            remote: probe.remote, isDetached: probe.detached, observedAt: probe.observedAt,
          });
        }
      } catch (error) {
        availability = `error: ${String(error)}`;
      }
    } else {
      availability = 'path no longer exists';
    }
    repositories.push({
      id: String(row.id), fullName: String(row.full_name), localPath: path,
      probe, indexedBranch: row.indexed_branch ? String(row.indexed_branch) : null,
      indexedCommits: Number(row.commit_count || 0), availability,
    });
  }
  return {
    repositories,
    notes: [
      'Git observations are read-only. DEJAVU never checks out, resets, merges, deletes, commits or pushes.',
      'A detached HEAD, missing remote or permission error is reported as such, not treated as success.',
    ],
  };
}

export async function analyzeBranches(
  context: ServiceContext,
  options: { path?: string; now?: Date; staleDays?: number } = {},
): Promise<BranchReport> {
  const staleDays = options.staleDays ?? staleDaysFromEnvironment();
  const now = options.now || context.now;
  const intel = new GitIntelClient();
  const repos = options.path
    ? context.db.prepare('SELECT id, full_name, local_path FROM repositories WHERE local_path = ? LIMIT 1').all(options.path) as Array<Record<string, unknown>>
    : context.db.prepare('SELECT id, full_name, local_path FROM repositories ORDER BY updated_at DESC LIMIT 100').all() as Array<Record<string, unknown>>;

  const branches: BranchAnalysis[] = [];
  let trackingAvailable = repos.length === 0;
  for (const repo of repos) {
    const repoPath = String(repo.local_path);
    if (!existsSync(repoPath)) continue;
    try {
      const list = await intel.listBranches(repoPath);
      const current = await new GitCliClient().getCurrentBranch(repoPath).catch(() => null);
      const unmergedBase = await findMergeBase(intel, list, current);
      const unmerged = unmergedBase ? await intel.unmergedBranches(repoPath, unmergedBase).catch(() => []) : [];
      const unmergedSet = new Set(unmerged);
      const trackingRows = await intel.listBranchTracking(repoPath).catch(() => null);
      if (trackingRows === null) trackingAvailable = false;
      const tracking = new Map((trackingRows ?? []).map((item) => [item.name, item]));
      for (const branch of list) {
        const pr = context.db.prepare(
          `SELECT number, state FROM pull_requests
            WHERE source_branch = ? AND repository_id = ?
            ORDER BY updated_at DESC LIMIT 1`,
        ).get(branch.name, repo.id) as { number: number; state: string } | undefined;
        const commitDate = branch.lastCommitAt ? new Date(branch.lastCommitAt).getTime() : NaN;
        const ageDays = Number.isFinite(commitDate) ? (now.getTime() - commitDate) / 86_400_000 : null;
        const isStale = ageDays !== null && ageDays > staleDays;
        const upstreamState = tracking.get(branch.name);
        branches.push({
          ...branch,
          upstream: upstreamState?.upstream ?? branch.upstream,
          ahead: upstreamState?.ahead ?? branch.ahead,
          behind: upstreamState?.behind ?? branch.behind,
          isCurrent: branch.name === current,
          repository: String(repo.full_name),
          stale: isStale,
          staleReason: isStale ? `Last commit ${Math.floor(ageDays ?? 0)} days ago (> ${staleDays} day threshold)` : ageDays === null ? 'Last commit date unavailable' : `Active within ${staleDays} day threshold`,
          unmerged: unmergedSet.has(branch.name) && !branch.isCurrent,
          prNumber: pr?.number ?? null,
          prState: pr?.state ?? null,
        });
      }
    } catch {
      // A repository that cannot be read is reported by "git overview"; no
      // branch claims are made for it here.
    }
  }
  return {
    branches,
    staleDays,
    trackingAvailable,
    notes: [
      'Stale means inactive beyond a configurable threshold. It never means safe to delete.',
      ...(trackingAvailable ? [] : ['Upstream tracking metadata was unavailable; ahead/behind counts are 0/0 and must not be read as verified divergence.']),
      'Unmerged status is determined with `git branch --no-merged` against a detected base ref.',
      'Branch-to-PR associations require an exact source branch match in synchronized data.',
    ],
  };
}

async function findMergeBase(intel: GitIntelClient, branches: GitBranchState[], current: string | null): Promise<string | null> {
  const candidates = ['main', 'master', 'develop'];
  for (const name of candidates) {
    if (branches.some((branch) => branch.name === name && name !== current)) return name;
  }
  return branches.find((branch) => branch.name !== current)?.name ?? null;
}
