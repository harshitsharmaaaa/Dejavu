import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { discoverGitRepos } from '../../src/core/discovery.js';

describe('discoverGitRepos', () => {
  const tempDirs: string[] = [];
  afterEach(() => {
    for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  });

  it('returns empty list for missing root', () => {
    expect(discoverGitRepos('/definitely/not/a/real/path')).toEqual([]);
  });

  it('respects excluded names', () => {
    const results = discoverGitRepos('/definitely/not/a/real/path', ['node_modules']);
    expect(results).toEqual([]);
  });

  it('skips suppressed repositories by full path', () => {
    const root = join(tmpdir(), `dejavu-discovery-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    tempDirs.push(root);
    const repo = join(root, 'secret-repo');
    mkdirSync(join(repo, '.git'), { recursive: true });
    writeFileSync(join(repo, 'README.md'), 'secret');

    const results = discoverGitRepos(root, [], 4, (path) => path.toLowerCase() === repo.toLowerCase());
    expect(results).toEqual([]);
  });
});