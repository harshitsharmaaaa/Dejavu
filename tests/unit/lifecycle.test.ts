import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, type TestHarness } from '../support/context.js';
import {
  classifyProject, classifyAllProjects, getProjectStateHistory, recordProjectState,
  LIFECYCLE_THRESHOLDS, formatProjectState,
} from '../../src/services/lifecycle.js';
import type { ProjectMatch } from '../../src/services/projects.js';
import { buildProgram } from '../../src/cli/program.js';
import { buildAttention } from '../../src/services/attention.js';

const NOW = new Date('2026-11-29T12:00:00.000Z');
const DAYS = 86_400_000;

describe('v0.4 project lifecycle intelligence', () => {
  let h: TestHarness;
  beforeEach(() => { h = createHarness(NOW); });
  afterEach(() => h.cleanup());

  function project(lastActivityAt: string | null = NOW.toISOString()): ProjectMatch {
    const id = h.store.upsertProject('C:/dev/alpha', 'alpha', 'scan');
    if (lastActivityAt) h.db.prepare('UPDATE projects SET last_activity_at = ? WHERE id = ?').run(lastActivityAt, id);
    return { id, name: 'alpha', path: 'C:/dev/alpha', lastActivityAt, matchType: 'exact-name' };
  }

  it('uses documented thresholds', () => {
    expect(LIFECYCLE_THRESHOLDS).toEqual({ activeDays: 3, dormantDays: 30 });
  });

  it('classifies recent meaningful activity as active with explainable evidence', () => {
    const p = project();
    const report = classifyProject(h.context, p, { now: NOW });
    expect(report.state).toBe('active');
    expect(report.reason).toContain('3-day active window');
    expect(report.evidence.length).toBeGreaterThan(0);
    expect(report.evidence[0].source).toBe('project-metadata');
    expect(formatProjectState(report)).toContain('EVIDENCE');
  });

  it('classifies a prior-but-quiet project as paused, never abandoned', () => {
    const p = project(new Date(NOW.getTime() - 10 * DAYS).toISOString());
    const report = classifyProject(h.context, p, { now: NOW });
    expect(report.state).toBe('paused');
    expect(report.reason).toContain('does not mean abandoned');
  });

  it('classifies a long-inactive project as dormant with the threshold in the reason', () => {
    const p = project(new Date(NOW.getTime() - 60 * DAYS).toISOString());
    const report = classifyProject(h.context, p, { now: NOW });
    expect(report.state).toBe('dormant');
    expect(report.reason).toContain('30 days');
  });

  it('does not classify every open PR as waiting', () => {
    const p = project();
    const repoId = h.store.upsertRepository('C:/dev/alpha', 'acme/alpha', 'https://github.com/acme/alpha');
    h.store.upsertPullRequest({
      repositoryId: repoId, repositoryFullName: 'acme/alpha', number: 12, title: 'Open PR',
      state: 'open', author: 'dev', sourceBranch: 'feature/a', targetBranch: 'main', url: null,
      createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), mergedAt: null, closedAt: null,
      reviewDecision: null, failedChecks: 0, pendingChecks: 0,
    });
    expect(classifyProject(h.context, p, { now: NOW }).state).toBe('active');
  });

  it('classifies an observable review or check dependency as waiting', () => {
    const p = project(new Date(NOW.getTime() - 20 * DAYS).toISOString());
    const repoId = h.store.upsertRepository('C:/dev/alpha', 'acme/alpha', 'https://github.com/acme/alpha');
    h.store.upsertPullRequest({
      repositoryId: repoId, repositoryFullName: 'acme/alpha', number: 12, title: 'Secrets in token ghp_abcdefghijklmnopqrstuvwxyz1234567890',
      state: 'open', author: 'dev', sourceBranch: 'feature/a', targetBranch: 'main', url: null,
      createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), mergedAt: null, closedAt: null,
      reviewDecision: 'CHANGES_REQUESTED', failedChecks: 1, pendingChecks: 0,
    });
    h.store.setSyncMetadata('github_last_sync', NOW.toISOString());
    const report = classifyProject(h.context, p, { now: NOW });
    expect(report.state).toBe('waiting');
    expect(report.evidence.some((item) => item.source === 'github-sync')).toBe(true);
    expect(JSON.stringify(report.evidence)).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz1234567890');
  });

  it('does not classify stale GitHub dependencies as current waiting evidence', () => {
    const p = project();
    const repoId = h.store.upsertRepository('C:/dev/alpha', 'acme/alpha', 'https://github.com/acme/alpha');
    const stale = new Date(NOW.getTime() - 60 * DAYS).toISOString();
    h.store.upsertPullRequest({
      repositoryId: repoId, repositoryFullName: 'acme/alpha', number: 12, title: 'Old blocked PR',
      state: 'open', author: 'dev', sourceBranch: 'feature/a', targetBranch: 'main', url: null,
      createdAt: stale, updatedAt: stale, mergedAt: null, closedAt: null,
      reviewDecision: 'CHANGES_REQUESTED', failedChecks: 1, pendingChecks: 0,
    });
    h.db.prepare('UPDATE pull_requests SET last_sync_at = ? WHERE repository_id = ?').run(NOW.toISOString(), repoId);
    h.store.setSyncMetadata('github_last_sync', stale);

    const report = classifyProject(h.context, p, { now: NOW });
    const attention = buildAttention(h.context, {
      now: NOW, includeProjects: false, includeDatabaseCheck: false,
    });

    expect(report.state).toBe('active');
    expect(report.evidence.some((item) => item.source === 'github-sync')).toBe(false);
    expect(report.missingSources).toContain('github-sync: associated PR observations are stale or unavailable');
    expect(attention.items.some((item) => item.kind === 'stale-sync' && item.freshness === 'stale')).toBe(true);
    expect(attention.items.some((item) => item.kind === 'failed-ci' && item.freshness === 'stale')).toBe(true);
  });

  it('does not trust recent PR timestamps after a partial GitHub sync', () => {
    const p = project();
    const repoId = h.store.upsertRepository('C:/dev/alpha', 'acme/alpha', 'https://github.com/acme/alpha');
    h.store.upsertPullRequest({
      repositoryId: repoId, repositoryFullName: 'acme/alpha', number: 12, title: 'Partially refreshed PR',
      state: 'open', author: 'dev', sourceBranch: 'feature/a', targetBranch: 'main', url: null,
      createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), mergedAt: null, closedAt: null,
      reviewDecision: 'CHANGES_REQUESTED', failedChecks: 1, pendingChecks: 0,
    });
    h.store.setSyncMetadata('github_last_sync', new Date(NOW.getTime() - 60 * 60 * 1000).toISOString());
    h.store.setSyncCheckpoint({
      source: 'github_sync', lastAttemptAt: NOW.toISOString(), status: 'partial',
    });

    const report = classifyProject(h.context, p, { now: NOW });
    const attention = buildAttention(h.context, {
      now: NOW, includeProjects: false, includeDatabaseCheck: false,
    });

    expect(report.state).toBe('active');
    expect(report.evidence.some((item) => item.source === 'github-sync')).toBe(false);
    expect(attention.items.some((item) => item.kind === 'failed-ci' && item.freshness === 'stale')).toBe(true);
    expect(attention.items.some((item) => item.kind === 'stale-sync')).toBe(true);
  });

  it('does not treat an old PR observation as fresh after a successful sync', () => {
    const p = project();
    const repoId = h.store.upsertRepository('C:/dev/alpha', 'acme/alpha', 'https://github.com/acme/alpha');
    const stale = new Date(NOW.getTime() - 60 * DAYS).toISOString();
    h.store.upsertPullRequest({
      repositoryId: repoId, repositoryFullName: 'acme/alpha', number: 12, title: 'Unrefreshed blocked PR',
      state: 'open', author: 'dev', sourceBranch: 'feature/a', targetBranch: 'main', url: null,
      createdAt: stale, updatedAt: stale, mergedAt: null, closedAt: null,
      reviewDecision: 'CHANGES_REQUESTED', failedChecks: 1, pendingChecks: 0,
    });
    h.db.prepare('UPDATE pull_requests SET last_sync_at = ? WHERE repository_id = ?').run(stale, repoId);
    h.store.setSyncMetadata('github_last_sync', NOW.toISOString());

    const report = classifyProject(h.context, p, { now: NOW });
    const attention = buildAttention(h.context, {
      now: NOW, includeProjects: false, includeDatabaseCheck: false,
    });

    expect(report.state).toBe('active');
    expect(report.evidence.some((item) => item.source === 'github-sync')).toBe(false);
    expect(attention.items.some((item) => item.kind === 'failed-ci' && item.freshness === 'stale')).toBe(true);
  });

  it('does not infer PR freshness when its observation timestamp is missing', () => {
    const p = project();
    const repoId = h.store.upsertRepository('C:/dev/alpha', 'acme/alpha', 'https://github.com/acme/alpha');
    h.store.upsertPullRequest({
      repositoryId: repoId, repositoryFullName: 'acme/alpha', number: 12, title: 'Unobserved blocked PR',
      state: 'open', author: 'dev', sourceBranch: 'feature/a', targetBranch: 'main', url: null,
      createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), mergedAt: null, closedAt: null,
      reviewDecision: 'CHANGES_REQUESTED', failedChecks: 1, pendingChecks: 0,
    });
    h.db.prepare('UPDATE pull_requests SET last_sync_at = NULL WHERE repository_id = ?').run(repoId);
    h.store.setSyncMetadata('github_last_sync', NOW.toISOString());

    const report = classifyProject(h.context, p, { now: NOW });
    const attention = buildAttention(h.context, {
      now: NOW, includeProjects: false, includeDatabaseCheck: false,
    });

    expect(report.state).toBe('active');
    expect(report.evidence.some((item) => item.source === 'github-sync')).toBe(false);
    expect(attention.items.some((item) => item.kind === 'failed-ci' && item.freshness === 'unknown')).toBe(true);
  });

  it('returns unknown when evidence is insufficient, without forcing a state', () => {
    const p = project(null);
    const report = classifyProject(h.context, p, { now: NOW });
    expect(report.state).toBe('unknown');
    expect(report.confidence).toBe('unknown');
    expect(report.missingSources.join(' ')).toContain('local-git');
  });

  it('uses multiple fresh sources for high confidence and reports missing GitHub sync', () => {
    const p = project();
    const repoId = h.store.upsertRepository('C:/dev/alpha', 'acme/alpha', 'https://github.com/acme/alpha');
    h.store.upsertBranchObservation(repoId, 'feature/a', NOW.toISOString());
    h.store.upsertCommit(repoId, 'hash1', 'Work', 'dev', NOW.toISOString(), NOW.toISOString());
    const report = classifyProject(h.context, p, { now: NOW });
    expect(report.confidence).toBe('high');
    expect(report.missingSources.join(' ')).toContain('github-sync');
  });

  it('persists classifications and shows only genuinely recorded history', () => {
    const p = project();
    expect(getProjectStateHistory(h.context, p.id)).toHaveLength(0);
    const first = classifyProject(h.context, p, { now: new Date(NOW.getTime() - 2 * DAYS) });
    const second = classifyProject(h.context, p, { now: NOW });
    recordProjectState(h.context, first);
    recordProjectState(h.context, second);
    const history = getProjectStateHistory(h.context, p.id, 10);
    expect(history).toHaveLength(2);
    expect(history[0].createdAt > history[1].createdAt).toBe(true);
    expect(history[0].reason).toBe(second.reason);
    expect(h.store.count('project_states')).toBe(2);
  });

  it('rolls back state persistence for a missing project reference', () => {
    const p = project();
    const report = { ...classifyProject(h.context, p, { now: NOW }), project: { ...p, id: 'proj_missing' } };
    expect(() => recordProjectState(h.context, report)).toThrow();
    expect(h.store.count('project_states')).toBe(0);
  });

  it('classifies every indexed project through one deterministic pass', () => {
    project();
    h.store.upsertProject('C:/dev/beta', 'beta', 'scan');
    const reports = classifyAllProjects(h.context, { now: NOW });
    expect(reports).toHaveLength(2);
    expect(reports.map((item) => item.project.name).sort()).toEqual(['alpha', 'beta']);
  });

  it('exposes projects --attention and project --state in the CLI', () => {
    const program = buildProgram();
    const projects = program.commands.find((item) => item.name() === 'projects');
    const single = program.commands.find((item) => item.name() === 'project');
    expect(projects?.options.map((item) => item.flags)).toContain('--attention');
    expect(single?.options.map((item) => item.flags)).toEqual(expect.arrayContaining(['--state', '--history']));
  });
});
