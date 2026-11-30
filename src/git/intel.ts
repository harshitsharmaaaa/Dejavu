/**
 * Read-only Git intelligence. Every command is passed as an explicit argument
 * array through GitCliClient and is machine-readable. No reset, checkout,
 * delete, push, merge or commit operation exists here.
 */

import { GitCliClient } from './client.js';

export interface ParsedStatus {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  detached: boolean;
  staged: number;
  unstaged: number;
  untracked: number;
}

export function parseStatusPorcelain(output: string): ParsedStatus {
  const lines = output.split(/\r?\n/);
  const header = lines.find((line) => line.startsWith('## '))?.slice(3) || '';
  let branch: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  let detached = false;

  if (header.startsWith('HEAD (detached') || header.startsWith('HEAD (no branch') || header === 'HEAD') {
    detached = true;
  } else {
    const withoutFlag = header.replace(/ \[.*$/, '');
    const parts = withoutFlag.split('...');
    branch = parts[0] || null;
    upstream = parts[1] || null;
  }
  const tracking = header.match(/\[ahead (\d+)(?:, behind (\d+))?\]|\[behind (\d+)(?:, ahead (\d+))?\]/);
  if (tracking) {
    if (tracking[1] !== undefined) { ahead = Number(tracking[1]); behind = Number(tracking[2] || 0); }
    else { behind = Number(tracking[3]); ahead = Number(tracking[4] || 0); }
  }

  let staged = 0;
  let unstaged = 0;
  let untracked = 0;
  for (const line of lines) {
    if (line.startsWith('## ') || line.length < 2) continue;
    const xy = line.slice(0, 2);
    if (xy === '??') { untracked++; continue; }
    if (xy[0] !== ' ' && xy[0] !== '?') staged++;
    if (xy[1] !== ' ' && xy[1] !== '?') unstaged++;
  }
  return { branch, upstream, ahead, behind, detached, staged, unstaged, untracked };
}

export interface GitBranchState {
  name: string;
  commit: string;
  lastCommitAt: string | null;
  subject: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  isCurrent: boolean;
}

export function parseBranchRecord(line: string): GitBranchState | null {
  const parts = line.split('\t');
  if (parts.length < 2) return null;
  return {
    name: parts[0], commit: parts[1], lastCommitAt: parts[2] || null,
    subject: parts[3] || null, upstream: null, ahead: 0, behind: 0, isCurrent: false,
  };
}

export interface BranchTracking {
  name: string;
  upstream: string | null;
  ahead: number;
  behind: number;
}

/** Parse one `%(upstream:track)` value such as `[ahead 2, behind 1]`. */
export function parseBranchTrackingLine(line: string): BranchTracking | null {
  const parts = line.split('\t');
  if (parts.length < 2) return null;
  const track = parts[2] || '';
  const aheadMatch = /ahead (\d+)/.exec(track);
  const behindMatch = /behind (\d+)/.exec(track);
  return {
    name: parts[0],
    upstream: parts[1] || null,
    ahead: aheadMatch ? Number(aheadMatch[1]) : 0,
    behind: behindMatch ? Number(behindMatch[1]) : 0,
  };
}

export interface RepositoryProbe {
  branch: string | null;
  detached: boolean;
  head: string | null;
  remote: string | null;
  status: ParsedStatus;
  observedAt: string;
}

export class GitIntelClient {
  constructor(private readonly git: GitCliClient = new GitCliClient()) {}

  async probe(repoPath: string): Promise<RepositoryProbe> {
    const { stdout } = await this.git.run(['status', '--porcelain=v1', '-b', '--untracked-files=normal'], repoPath);
    const status = parseStatusPorcelain(stdout);
    const head = await this.git.run(['rev-parse', 'HEAD'], repoPath).then((r) => r.stdout.trim() || null).catch(() => null);
    const remote = await this.git.getRemoteUrl(repoPath).catch(() => null);
    return {
      branch: status.branch,
      detached: status.detached,
      head,
      remote,
      status,
      observedAt: new Date().toISOString(),
    };
  }

  async listBranches(repoPath: string): Promise<GitBranchState[]> {
    const { stdout } = await this.git.run(
      ['for-each-ref', '--format=%(refname:short)%09%(objectname)%09%(committerdate:iso8601)%09%(subject)', 'refs/heads'],
      repoPath,
    );
    const branches: GitBranchState[] = [];
    for (const line of stdout.split(/\r?\n/)) {
      const parsed = parseBranchRecord(line);
      if (parsed) branches.push(parsed);
    }
    const current = await this.git.getCurrentBranch(repoPath).catch(() => null);
    for (const branch of branches) branch.isCurrent = branch.name === current;
    return branches;
  }

  async unmergedBranches(repoPath: string, base: string): Promise<string[]> {
    const { stdout } = await this.git.run(['branch', '--no-merged', base, '--format=%(refname:short)'], repoPath);
    return stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  }

  async lastCommit(repoPath: string, ref: string): Promise<{ hash: string; at: string | null; subject: string } | null> {
    const { stdout } = await this.git.run(['log', '-1', '--format=%H%x09%cI%x09%s', ref], repoPath);
    const line = stdout.trim();
    if (!line) return null;
    const [hash, at, ...subject] = line.split('\t');
    return { hash, at: at || null, subject: subject.join('\t') };
  }

  /** All local branches with upstream divergence in one bounded process call. */
  async listBranchTracking(repoPath: string): Promise<BranchTracking[]> {
    const { stdout } = await this.git.run(
      ['for-each-ref', '--format=%(refname:short)%09%(upstream:short)%09%(upstream:track)', 'refs/heads'],
      repoPath,
    );
    return stdout.split(/\r?\n/).map(parseBranchTrackingLine).filter((entry): entry is BranchTracking => entry !== null);
  }

  async aheadBehind(repoPath: string): Promise<{ ahead: number; behind: number } | null> {
    try {
      const { stdout } = await this.git.run(['rev-list', '--left-right', '--count', 'HEAD...@{upstream}'], repoPath);
      const parts = stdout.trim().split(/\s+/);
      return { ahead: Number(parts[0] || 0), behind: Number(parts[1] || 0) };
    } catch {
      return null;
    }
  }
}
