import { mkdirSync } from 'fs';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, type TestHarness } from '../support/context.js';
import { parseWorktreePorcelain } from '../../src/git/worktrees.js';
import { parseBranchTrackingLine } from '../../src/git/intel.js';
import type { GitCliClient } from '../../src/git/client.js';
import { discoverWorktrees, listWorktrees, normalizeWorktreePath } from '../../src/services/worktrees.js';
import { buildHandoff } from '../../src/services/handoff.js';
import { buildProgram } from '../../src/cli/program.js';

const NOW = new Date('2026-11-29T12:00:00.000Z');

function fakeGit(output: string | Error): GitCliClient {
  return {
    listWorktrees: async () => {
      if (output instanceof Error) throw output;
      return output;
    },
  } as unknown as GitCliClient;
}

describe('v0.4 worktree and branch intelligence', () => {
  let h: TestHarness;
  beforeEach(() => { h = createHarness(NOW); });
  afterEach(() => h.cleanup());

  function repo(): { repoId: string; mainPath: string; linkedPath: string } {
    const mainPath = h.dir;
    const linkedPath = join(h.dir, 'linked worktree');
    mkdirSync(linkedPath, { recursive: true });
    const repoId = h.store.upsertRepository(mainPath, 'acme/alpha', 'https://github.com/acme/alpha');
    h.store.upsertProject(mainPath, 'alpha', 'scan');
    return { repoId, mainPath, linkedPath };
  }

  it('parses porcelain metadata with spaces, Windows drives, detached and prunable records', () => {
    const output = [
      'worktree C:\\dev\\My Project',
      'HEAD abc1234567890',
      'branch refs/heads/main',
      '',
      'worktree C:\\dev\\My Project\\feature',
      'HEAD def0987654321',
      'detached',
      'prunable gitdir file points to non-existent location',
      '',
      'worktree D:\\other\\worktree',
      'bare',
      '',
    ].join('\n');
    const entries = parseWorktreePorcelain(output);
    expect(entries).toHaveLength(3);
    expect(entries[0].path).toBe('C:\\dev\\My Project');
    expect(entries[0].branch).toBe('main');
    expect(entries[0].isMain).toBe(false);
    expect(entries[1].detached).toBe(true);
    expect(entries[1].branch).toBeNull();
    expect(entries[1].prunable).toContain('non-existent');
    expect(entries[2].bare).toBe(true);
  });

  it('ignores malformed porcelain records without inventing paths', () => {
    const entries = parseWorktreePorcelain(['garbage line', 'HEAD deadbeef', '', 'worktree C:\\ok', 'unknown-field x', ''].join('\n'));
    expect(entries).toHaveLength(1);
    expect(entries[0].path).toBe('C:\\ok');
    expect(entries[0].head).toBeNull();
  });

  it('normalizes Windows paths case-insensitively with trailing separators', () => {
    expect(normalizeWorktreePath('C:\\Dev\\Alpha\\')).toBe(normalizeWorktreePath('c:/dev/alpha'));
  });

  it('discovers and persists main and linked worktrees', async () => {
    const { repoId, mainPath, linkedPath } = repo();
    const output = [
      `worktree ${mainPath}`, 'HEAD abc123', 'branch refs/heads/main', '',
      `worktree ${linkedPath}`, 'HEAD def456', 'branch refs/heads/feature/auth', '',
    ].join('\n');
    const report = await discoverWorktrees(h.context, mainPath, { git: fakeGit(output), now: NOW });
    expect(report.availability).toBe('available');
    expect(report.worktrees).toHaveLength(2);
    expect(report.worktrees[0].isMain).toBe(true);
    expect(report.worktrees[1].isMain).toBe(false);
    expect(report.worktrees[1].branch).toBe('feature/auth');
    expect(h.store.count('worktrees')).toBe(2);
    expect(listWorktrees(h.context)).toHaveLength(2);
    expect(h.store.getDb().prepare('SELECT repository_id FROM worktrees LIMIT 1').get()).toEqual({ repository_id: repoId });
  });

  it('handles detached, missing and prunable worktrees without claiming availability', async () => {
    const { mainPath } = repo();
    const output = [
      `worktree ${mainPath}`, 'HEAD abc123', 'branch refs/heads/main', '',
      'worktree C:\\missing\\worktree', 'HEAD def456', 'detached',
      'prunable gitdir does not exist', '',
    ].join('\n');
    const report = await discoverWorktrees(h.context, mainPath, { git: fakeGit(output), now: NOW });
    expect(report.worktrees[1].available).toBe(false);
    expect(report.worktrees[1].isDetached).toBe(true);
    expect(listWorktrees(h.context, false)).toHaveLength(1);
    expect(listWorktrees(h.context, true)).toHaveLength(2);
  });

  it('reports unavailable Git metadata as unavailable, not as no worktrees', async () => {
    const { mainPath } = repo();
    const report = await discoverWorktrees(h.context, mainPath, {
      git: fakeGit(new Error('ENOENT: git not found')), now: NOW,
    });
    expect(report.availability).toBe('unavailable');
    expect(report.reason).toContain('could not be read');
    expect(report.worktrees).toHaveLength(0);
  });

  it('does not persist worktrees without a matched repository identity', async () => {
    const dir = join(h.dir, 'unmatched');
    mkdirSync(dir, { recursive: true });
    const output = `worktree ${dir}\nHEAD abc123\nbranch refs/heads/main\n`;
    const report = await discoverWorktrees(h.context, dir, { git: fakeGit(output), now: NOW });
    expect(report.repository).toBeNull();
    expect(h.store.count('worktrees')).toBe(0);
  });

  it('associates an open PR only through the same repository and exact branch', async () => {
    const { repoId, mainPath, linkedPath } = repo();
    h.store.upsertPullRequest({
      repositoryId: repoId, repositoryFullName: 'acme/alpha', number: 12, title: 'Auth',
      state: 'open', author: 'dev', sourceBranch: 'feature/auth', targetBranch: 'main', url: null,
      createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), mergedAt: null, closedAt: null,
      reviewDecision: null, failedChecks: 0, pendingChecks: 0,
    });
    const output = [
      `worktree ${mainPath}`, 'HEAD abc123', 'branch refs/heads/main', '',
      `worktree ${linkedPath}`, 'HEAD def456', 'branch refs/heads/feature/auth', '',
    ].join('\n');
    await discoverWorktrees(h.context, mainPath, { git: fakeGit(output), now: NOW });
    const linked = listWorktrees(h.context).find((item) => item.branch === 'feature/auth');
    expect(linked?.openPrNumber).toBe(12);
    expect(listWorktrees(h.context).find((item) => item.isMain)?.openPrNumber).toBeNull();
  });

  it('parses upstream divergence metadata', () => {
    expect(parseBranchTrackingLine('feature/a\torigin/feature/a\t[ahead 2, behind 1]')).toEqual({
      name: 'feature/a', upstream: 'origin/feature/a', ahead: 2, behind: 1,
    });
    expect(parseBranchTrackingLine('main\torigin/main\t')?.ahead).toBe(0);
    expect(parseBranchTrackingLine('broken')).toBeNull();
  });

  it('includes stored worktree counts in a handoff', async () => {
    const { mainPath, linkedPath } = repo();
    const output = [
      `worktree ${mainPath}`, 'HEAD abc123', 'branch refs/heads/main', '',
      `worktree ${linkedPath}`, 'HEAD def456', 'branch refs/heads/feature/auth', '',
    ].join('\n');
    await discoverWorktrees(h.context, mainPath, { git: fakeGit(output), now: NOW });
    const report = await buildHandoff(h.context, 'alpha', { now: NOW, collectFresh: false });
    expect(report.snapshot?.workingState.worktreeCount).toBe(2);
    expect(report.snapshot?.dataQuality.worktrees).toContain('2 available');
  });

  it('registers the worktrees command and branches --diverged', () => {
    const program = buildProgram();
    const worktrees = program.commands.find((item) => item.name() === 'worktrees');
    const branches = program.commands.find((item) => item.name() === 'branches');
    expect(worktrees?.options.map((item) => item.flags)).toContain('--all');
    expect(branches?.options.map((item) => item.flags)).toContain('--diverged');
  });
});
