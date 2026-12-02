import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, type TestHarness } from '../support/context.js';
import {
  buildHandoff, classifyConfidence, emptyHandoff, formatHandoff,
  getStoredHandoff, persistHandoff, type HandoffOptions,
} from '../../src/services/handoff.js';
import type { RepositoryProbe } from '../../src/git/intel.js';
import { buildProgram } from '../../src/cli/program.js';

const NOW = new Date('2026-11-29T12:00:00.000Z');

function probe(overrides: Partial<RepositoryProbe> = {}): RepositoryProbe {
  return {
    branch: 'feat/v0.4-context-intelligence',
    detached: false,
    head: 'abc123def456',
    remote: 'https://github.com/acme/alpha.git',
    status: {
      branch: 'feat/v0.4-context-intelligence', upstream: 'origin/main',
      ahead: 2, behind: 1, detached: false, staged: 1, unstaged: 2, untracked: 3,
    },
    observedAt: NOW.toISOString(),
    ...overrides,
  };
}

describe('v0.4 contextual handoff', () => {
  let h: TestHarness;
  beforeEach(() => { h = createHarness(NOW); });
  afterEach(() => h.cleanup());

  function seedProject(): { projectId: string; repoId: string } {
    const projectId = h.store.upsertProject('C:/dev/alpha', 'alpha', 'scan');
    const repoId = h.store.upsertRepository('C:/dev/alpha', 'acme/alpha', 'https://github.com/acme/alpha', 'main');
    return { projectId, repoId };
  }

  function options(probeResult?: RepositoryProbe | Error): HandoffOptions {
    return {
      now: NOW,
      collectFresh: true,
      probe: async () => {
        if (probeResult instanceof Error) throw probeResult;
        return probeResult ?? probe();
      },
    };
  }

  it('reports an empty database explicitly', () => {
    const report = emptyHandoff(h.context, 'No projects are indexed.');
    expect(report.snapshot).toBeNull();
    expect(report.confidence).toBe('unknown');
    expect(formatHandoff(report)).toContain('No handoff was generated.');
  });

  it('generates a handoff for a single project without a Git repository', async () => {
    h.store.upsertProject('C:/dev/plain', 'plain', 'scan');
    const report = await buildHandoff(h.context, undefined, { now: NOW, collectFresh: false });
    expect(report.project?.name).toBe('plain');
    expect(report.snapshot?.workingState.dirty).toBeNull();
    expect(report.snapshot?.project.repository).toBeNull();
    expect(report.evidence.some((e) => e.field === 'project.repository' && e.availability === 'unavailable')).toBe(true);
  });

  it('shows ambiguity instead of silently selecting one of several projects', async () => {
    h.store.upsertProject('C:/dev/alpha', 'alpha', 'scan');
    h.store.upsertProject('C:/work/alpha', 'alpha', 'scan');
    const report = await buildHandoff(h.context, 'alpha', { now: NOW });
    expect(report.snapshot).toBeNull();
    expect(report.resolution.ambiguous).toBe(true);
    expect(report.resolution.matches).toHaveLength(2);
    expect(formatHandoff(report)).toContain('C:/work/alpha');
  });

  it('captures a dirty working tree and reports a missing upstream as unavailable', async () => {
    seedProject();
    const report = await buildHandoff(h.context, 'alpha', options(probe({
      status: {
        branch: 'feature/auth', upstream: null, ahead: 0, behind: 0,
        detached: false, staged: 1, unstaged: 2, untracked: 3,
      },
    })));
    expect(report.snapshot?.workingState.dirty).toBe(true);
    expect(report.snapshot?.workingState.upstream).toBeNull();
    expect(report.snapshot?.workingState.source).toBe('fresh-read-only-git');
    expect(report.evidence.some((e) => e.field === 'workingState.upstream' && e.availability === 'unavailable')).toBe(true);
    expect(report.snapshot?.continuation.nextSteps.join(' ')).toContain('upstream');
    expect(formatHandoff(report)).toContain('Changes detected');
  });

  it('captures a clean detached worktree', async () => {
    seedProject();
    const report = await buildHandoff(h.context, 'alpha', options(probe({
      branch: null, detached: true,
      status: {
        branch: null, upstream: null, ahead: 0, behind: 0,
        detached: true, staged: 0, unstaged: 0, untracked: 0,
      },
    })));
    expect(report.snapshot?.workingState.dirty).toBe(false);
    expect(report.snapshot?.workingState.detached).toBe(true);
    expect(formatHandoff(report)).toContain('Clean');
  });

  it('treats an unavailable Git executable as unavailable, not as a clean tree', async () => {
    seedProject();
    const report = await buildHandoff(h.context, 'alpha', options(new Error('ENOENT: git')));
    expect(report.snapshot?.workingState.dirty).toBeNull();
    expect(report.snapshot?.dataQuality.git).toContain('Unavailable');
    expect(report.snapshot?.continuation.nextSteps.join(' ')).toContain('dejavu git status');
    expect(report.evidence.find((e) => e.field === 'workingState')?.confidence).toBe('unknown');
  });

  it('reports missing GitHub synchronization data as unavailable', async () => {
    seedProject();
    const report = await buildHandoff(h.context, 'alpha', options());
    expect(report.snapshot?.github.availability).toBe('unavailable');
    expect(report.snapshot?.github.lastSyncAt).toBeNull();
    expect(formatHandoff(report)).toContain(`Open pull requests:            unavailable`);
  });

  it('associates pull requests only through verified repository identity', async () => {
    const { repoId } = seedProject();
    const otherRepoId = h.store.upsertRepository('C:/elsewhere', 'other/project', 'https://github.com/other/project');
    const base = {
      repositoryFullName: 'acme/alpha', number: 12, title: 'Add auth flow',
      state: 'open' as const, author: 'dev', sourceBranch: 'feature/auth', targetBranch: 'main',
      url: 'https://github.com/acme/alpha/pull/12', createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(),
      mergedAt: null, closedAt: null, reviewDecision: 'CHANGES_REQUESTED',
      failedChecks: 1, pendingChecks: 1,
    };
    h.store.upsertPullRequest({ ...base, repositoryId: repoId });
    h.store.upsertPullRequest({ ...base, repositoryId: otherRepoId, number: 99, repositoryFullName: 'other/project' });
    h.store.setSyncMetadata('github_last_sync', NOW.toISOString());
    const report = await buildHandoff(h.context, 'alpha', options());
    expect(report.snapshot?.github.availability).toBe('available');
    expect(report.snapshot?.github.openPullRequests).toHaveLength(1);
    expect(report.snapshot?.github.openPullRequests[0].number).toBe(12);
    expect(report.snapshot?.github.reviewsNeedingAttention).toBe(1);
    expect(report.snapshot?.github.checksNeedingAttention).toBe(2);
    expect(report.snapshot?.continuation.outstanding.map((item) => item.title)).toContain('#12 Add auth flow');
    expect(report.snapshot?.continuation.outstanding.some((item) => item.title.includes('#99'))).toBe(false);
    expect(report.snapshot?.continuation.nextSteps.join(' ')).toContain('Review feedback');
  });

  it('classifies stale activity without inventing new activity', async () => {
    const { projectId, repoId } = seedProject();
    const old = new Date(NOW.getTime() - 30 * 86_400_000).toISOString();
    h.db.prepare('UPDATE projects SET last_activity_at = ? WHERE id = ?').run(old, projectId);
    h.store.upsertGitStatusObservation({
      repositoryId: repoId, branch: 'main', headSha: 'old', stagedCount: 0, unstagedCount: 0,
      untrackedCount: 0, ahead: 0, behind: 0, upstream: 'origin/main', remote: null,
      isDetached: false, observedAt: old,
    });
    const report = await buildHandoff(h.context, 'alpha', { now: NOW, collectFresh: false });
    expect(report.snapshot?.recentActivity.freshness).toBe('stale');
    expect(report.snapshot?.continuation.nextSteps.join(' ')).toContain('no recorded activity');
  });

  it('persists, retrieves and selects the latest handoff', async () => {
    seedProject();
    const first = await buildHandoff(h.context, 'alpha', options());
    const second = { ...first, generatedAt: new Date(NOW.getTime() + 60_000).toISOString() };
    const firstId = persistHandoff(h.context, first);
    const secondId = persistHandoff(h.context, second);
    expect(firstId).not.toBe(secondId);
    expect(h.store.count('handoffs')).toBe(2);
    const latest = getStoredHandoff(h.context, first.project!.id);
    expect(latest?.id).toBe(secondId);
    expect(latest?.snapshot?.project.name).toBe('alpha');
    expect(latest?.schemaVersion).toBeGreaterThanOrEqual(1);
  });

  it('rolls back a handoff write when a referenced project is missing', async () => {
    seedProject();
    const report = await buildHandoff(h.context, 'alpha', options());
    const invalid = { ...report, project: { ...report.project!, id: 'proj_missing' } };
    expect(() => persistHandoff(h.context, invalid)).toThrow();
    expect(h.store.count('handoffs')).toBe(0);
  });

  it('handles a handoff whose referenced project was deleted', async () => {
    const { projectId } = seedProject();
    const report = await buildHandoff(h.context, 'alpha', options());
    persistHandoff(h.context, report);
    h.db.prepare('DELETE FROM projects WHERE id = ?').run(projectId);
    expect(getStoredHandoff(h.context, projectId)).toBeNull();
    const row = h.store.getLatestHandoff();
    expect(row?.project_id).toBeNull();
    expect(getStoredHandoff(h.context)?.snapshot?.project.name).toBe('alpha');
  });

  it('uses a documented qualitative confidence model', () => {
    expect(classifyConfidence('available', 'fresh')).toBe('high');
    expect(classifyConfidence('available', 'stale')).toBe('medium');
    expect(classifyConfidence('available', 'unknown')).toBe('low');
    expect(classifyConfidence('available', 'fresh', 'none')).toBe('low');
    expect(classifyConfidence('unavailable', 'fresh')).toBe('unknown');
  });

  it('redacts secrets from all persisted handoff text', async () => {
    const { repoId } = seedProject();
    h.store.upsertPullRequest({
      repositoryId: repoId, repositoryFullName: 'acme/alpha', number: 12,
      title: 'token ghp_abcdefghijklmnopqrstuvwxyz1234567890', state: 'open', author: 'dev',
      sourceBranch: 'feature/auth', targetBranch: 'main', url: null,
      createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), mergedAt: null, closedAt: null,
      reviewDecision: null, failedChecks: 0, pendingChecks: 0,
    });
    h.store.setSyncMetadata('github_last_sync', NOW.toISOString());
    h.db.prepare('UPDATE repositories SET remote_url = ? WHERE id = ?').run('https://user:password@github.com/acme/alpha.git', repoId);
    const report = await buildHandoff(h.context, 'alpha', options());
    const json = JSON.stringify(report.snapshot);
    expect(json).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz1234567890');
    expect(json).not.toContain('password@github.com');
    expect(json).toContain('[REDACTED]');
    expect(formatHandoff(report)).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz1234567890');
  });

  it('registers the handoff command with the documented options', () => {
    const command = buildProgram().commands.find((item) => item.name() === 'handoff');
    expect(command).toBeDefined();
    expect(command?.description()).toContain('handoff');
    expect(command?.options.map((item) => item.flags)).toEqual(expect.arrayContaining(['--project <name>', '--no-store']));
  });
});
