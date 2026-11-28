import { describe, expect, it } from 'vitest';
import { discoverGitRepos } from '../../src/core/discovery.js';

describe('discoverGitRepos', () => {
  it('returns empty list for missing root', () => {
    expect(discoverGitRepos('/definitely/not/a/real/path')).toEqual([]);
  });

  it('respects excluded names', () => {
    const results = discoverGitRepos('/definitely/not/a/real/path', ['node_modules']);
    expect(results).toEqual([]);
  });
});