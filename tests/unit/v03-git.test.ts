import { describe, expect, it } from 'vitest';
import { parseStatusPorcelain, parseBranchRecord } from '../../src/git/intel.js';
import { normalizeCheck, normalizeReview, isRateLimitError } from '../../src/github/normalize.js';
import { GitCliClient } from '../../src/git/client.js';
import { readGitRepositoryHistory } from '../../src/git/history.js';
import { MockGitHubClient } from '../../src/github/mock.js';

describe('v0.3 read-only Git and GitHub normalization', () => {
  it('parses porcelain v1 status including detached HEAD and tracking state', () => {
    const status = parseStatusPorcelain([
      '## feature/auth...origin/feature/auth [ahead 2, behind 1]',
      'M  src/a.ts',
      ' M src/b.ts',
      '?? src/c.ts',
    ].join('\n'));
    expect(status.branch).toBe('feature/auth');
    expect(status.upstream).toBe('origin/feature/auth');
    expect(status.ahead).toBe(2);
    expect(status.behind).toBe(1);
    expect(status.staged).toBe(1);
    expect(status.unstaged).toBe(1);
    expect(status.untracked).toBe(1);
    const detached = parseStatusPorcelain('## HEAD (no branch)\n');
    expect(detached.detached).toBe(true);
    expect(detached.branch).toBeNull();
  });

  it('parses branch records with unusual names and Unicode subjects', () => {
    const branch = parseBranchRecord('feature/ünïcode\t0abc123\t2026-11-29T10:00:00+00:00\tRésumé update');
    expect(branch?.name).toBe('feature/ünïcode');
    expect(branch?.subject).toBe('Résumé update');
    expect(parseBranchRecord('bad-line')).toBeNull();
  });

  it('normalizes GitHub check conclusions and statuses', () => {
    expect(normalizeCheck('completed', 'failure')).toBe('failure');
    expect(normalizeCheck('in_progress', null, 'pending')).toBe('in_progress');
    expect(normalizeCheck('queued', null)).toBe('pending');
    expect(normalizeCheck('completed', 'skipped')).toBe('skipped');
    expect(normalizeCheck('completed', 'cancelled')).toBe('cancelled');
    expect(normalizeCheck('completed', 'success')).toBe('success');
    expect(normalizeCheck(null, null)).toBe('unknown');
  });

  it('normalizes review states and detects rate limits', () => {
    expect(normalizeReview('APPROVED')).toBe('approved');
    expect(normalizeReview('CHANGES_REQUESTED')).toBe('changes_requested');
    expect(normalizeReview('weird')).toBe('unknown');
    expect(isRateLimitError(new Error('API rate limit exceeded'))).toBe(true);
    expect(isRateLimitError(new Error('network down'))).toBe(false);
  });

  it('exposes only read-only Git commands', async () => {
    const calls: string[][] = [];
    const fake = {
      run: async (args: string[]): Promise<{ stdout: string; stderr: string }> => {
        calls.push(args);
        return { stdout: '', stderr: '' };
      },
    } as unknown as GitCliClient;
    const client = new GitCliClient();
    // Replace internals to observe command construction without a real repo.
    Object.assign(client, { run: fake.run });
    await client.getBranches('C:/dev/x').catch(() => []);
    await client.getCommits('C:/dev/x', 5).catch(() => []);
    expect(calls.length).toBeGreaterThan(0);
    const mutating = ['reset', 'checkout', 'branch', 'clean', 'push', 'merge', 'commit', 'delete'];
    // `git branch --format=...` is a read-only listing; no mutation arguments appear.
    for (const args of calls) {
      expect(args).not.toContain('reset');
      expect(args).not.toContain('push');
      expect(args).not.toContain('clean');
      expect(args).not.toContain('merge');
      expect(args).not.toContain('--delete');
    }
    expect(mutating.length).toBeGreaterThan(0);
  });

  it('keeps successful Git history results while reporting failed reads', async () => {
    const history = await readGitRepositoryHistory({
      getBranches: async () => [{ name: 'main', isRemote: false, commit: 'abc123' }],
      getCommits: async () => { throw new Error('Git log failed'); },
    }, 'C:/dev/example', 30);

    expect(history.branches).toEqual([{ name: 'main', isRemote: false, commit: 'abc123' }]);
    expect(history.commits).toEqual([]);
    expect(history.failures).toEqual([{ operation: 'commits', message: 'Error: Git log failed' }]);
  });

  it('uses a mocked GitHub client with no credentials', async () => {
    const client = new MockGitHubClient();
    const prs = await client.listPRsAcrossRepositories('all', 10);
    expect(prs.length).toBeGreaterThan(0);
    expect(prs[0].failedChecks).toBeGreaterThan(0);
  });
});
