import { describe, expect, it } from 'vitest';
import {
  checkStatus,
  filterProjects,
  filterPullRequests,
  isAdminCommand,
  isFixturePath,
  itemCountForView,
  paginate,
  projectItems,
  reviewStatus,
  sortPullRequests,
} from '../../src/tui/lib/filters.js';
import { emptySnapshot } from '../../src/tui/data/queries.js';
import type { ProjectRecord, PullRequestRecord } from '../../src/tui/types.js';
import { buildDetail } from '../../src/tui/app.js';

function pr(partial: Partial<PullRequestRecord> = {}): PullRequestRecord {
  return {
    id: 'pr:1', repositoryId: 'repo:1', repositoryName: 'acme/api', number: 1,
    title: 'Fix login', state: 'open', author: 'dev', sourceBranch: 'fix/login',
    targetBranch: 'main', url: 'https://github.com/acme/api/pull/1', updatedAt: '2026-01-01T00:00:00.000Z',
    createdAt: null, mergedAt: null, reviewDecision: null, failedChecks: 0,
    pendingChecks: 0, checkCount: 0, reviewCount: 0, lastSyncAt: null,
    ...partial,
  };
}

function project(partial: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: 'proj:1', name: 'api', path: 'C:\\dev\\api', lastActivityAt: '2026-01-01T00:00:00.000Z',
    repositoryId: null, repositoryFullName: null, remoteUrl: null, defaultBranch: null,
    currentBranch: null, commitCount: 0, openPrCount: 0, isFixture: false,
    ...partial,
  };
}

describe('TUI filtering and data honesty', () => {
  it('opens detail for the exact visible, tabbed, filtered and sorted row', () => {
    const snapshot = {
      ...emptySnapshot(),
      projects: [
        project({ id: 'p1', name: 'alpha', commitCount: 1 }),
        project({ id: 'p2', name: 'beta', commitCount: 2 }),
      ],
      prs: [
        pr({ id: 'pr:1', number: 1, title: 'Alpha PR', state: 'open', repositoryName: 'acme/alpha' }),
        pr({ id: 'pr:2', number: 2, title: 'Beta PR', state: 'open', repositoryName: 'other/beta' }),
      ],
      sessions: [
        { id: 'sess-alpha', shell: 'powershell', startedAt: '2026-01-01T00:00:00.000Z', endedAt: null, commandCount: 1, isActive: true },
        { id: 'sess-beta', shell: 'pwsh', startedAt: '2026-01-01T00:00:00.000Z', endedAt: null, commandCount: 1, isActive: true },
      ],
      timeline: [],
    };

    expect(buildDetail('projects', 0, snapshot as never, [], { query: 'beta' })?.title).toBe('beta');
    expect(buildDetail('prs', 0, snapshot as never, [], { sortIndex: 2 })?.title).toContain('#2 Beta PR');
    expect(buildDetail('sessions', 0, snapshot as never, [], { query: 'beta' })?.title).toBe('sess-beta');
  });
  it('detects generated test fixtures without touching genuine paths', () => {
    expect(isFixturePath('C:\\Temp\\dejavu-init-test-123\\repo1')).toBe(true);
    expect(isFixturePath('C:\\Users\\dev\\dejavu-test\\repo2')).toBe(true);
    expect(isFixturePath('C:\\Users\\dev\\Projects\\dejavu')).toBe(false);
    expect(isFixturePath('D:\\work\\api')).toBe(false);
  });

  it('separates DEJAVU administrative commands from development activity', () => {
    expect(isAdminCommand('node .\\dist\\index.js doctor', null)).toBe(true);
    expect(isAdminCommand('dejavu init', 'C:\\dev\\project')).toBe(true);
    expect(isAdminCommand('git commit -m "feature"', 'C:\\dev\\project')).toBe(false);
  });

  it('never reports unknown CI or review data as passing', () => {
    expect(checkStatus(pr())).toBe('unknown');
    expect(checkStatus(pr({ failedChecks: 2 }))).toBe('failed');
    expect(checkStatus(pr({ pendingChecks: 1 }))).toBe('pending');
    expect(checkStatus(pr({ checkCount: 3 }))).toBe('passed');
    expect(reviewStatus(pr())).toBe('unknown');
    expect(reviewStatus(pr({ reviewCount: 2 }))).toBe('reviewed');
    expect(reviewStatus(pr({ reviewDecision: 'CHANGES_REQUESTED' }))).toBe('changes');
  });

  it('filters and sorts pull requests by independent review and CI signals', () => {
    const items = [
      pr({ number: 1, state: 'open', failedChecks: 1 }),
      pr({ number: 2, state: 'open', reviewDecision: 'CHANGES_REQUESTED' }),
      pr({ number: 3, state: 'merged', checkCount: 2 }),
      pr({ number: 4, state: 'open', pendingChecks: 1, title: 'Worker sizing' }),
    ];
    expect(filterPullRequests(items, 'all')).toHaveLength(4);
    expect(filterPullRequests(items, 'open')).toHaveLength(3);
    expect(filterPullRequests(items, 'failed')).toHaveLength(1);
    expect(filterPullRequests(items, 'review')).toHaveLength(1);
    expect(filterPullRequests(items, 'pending')).toHaveLength(1);
    expect(filterPullRequests(items, 'merged')).toHaveLength(1);
    expect(filterPullRequests(items, 'all', 'worker')).toHaveLength(1);

    expect(sortPullRequests(items, 'number').map((item) => item.number)).toEqual([4, 3, 2, 1]);
    expect(sortPullRequests(items, 'number', false).map((item) => item.number)).toEqual([1, 2, 3, 4]);
  });

  it('filters projects and excludes fixture records from user-facing counts', () => {
    const items = [
      project({ id: 'p1', name: 'api', commitCount: 4 }),
      project({ id: 'p2', name: 'web', path: 'C:\\dev\\web', commitCount: 0 }),
      project({ id: 'p3', name: 'repo1', path: 'C:\\Temp\\dejavu-init-test-x\\repo1' }),
    ];
    const genuine = items.filter((item) => !isFixturePath(item.path));
    expect(genuine).toHaveLength(2);
    expect(filterProjects(genuine, 'api')).toHaveLength(1);
    expect(projectItems({ ...emptySnapshot(), projects: genuine }, 2)).toHaveLength(1);
  });

  it('paginates without duplicating or losing rows', () => {
    const items = [1, 2, 3, 4, 5, 6, 7];
    expect(paginate(items, 0, 3)).toEqual([1, 2, 3]);
    expect(paginate(items, 6, 3)).toEqual([7]);
    expect(paginate(items, 20, 3)).toEqual([]);
  });

  it('computes item counts from the same helpers the views use', () => {
    const snapshot = {
      ...emptySnapshot(),
      projects: [project()],
      prs: [pr()],
    };
    expect(itemCountForView('projects', snapshot)).toBe(1);
    expect(itemCountForView('prs', snapshot, 'failed')).toBe(0);
    expect(itemCountForView('prs', snapshot, 'all')).toBe(1);
    expect(itemCountForView('overview', snapshot)).toBe(0);
  });
});
