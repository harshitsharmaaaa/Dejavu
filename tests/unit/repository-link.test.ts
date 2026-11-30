import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import Database from 'better-sqlite3';
import { gitHubSlugFromRemoteUrl } from '../../src/core/repositories/remote.js';
import { runMigrations } from '../../src/core/db/migrations.js';
import { Store } from '../../src/core/db/store.js';
import { openDatabase } from '../../src/core/db/database.js';
import { getDatabasePath } from '../../src/core/paths/paths.js';
import { withServices } from '../../src/services/context.js';
import { analyzeBranches } from '../../src/services/gitIntel.js';
import { buildProjectContext, resolveProject } from '../../src/services/projects.js';
import { runInit } from '../../src/cli/commands/init.js';
import type { PullRequest } from '../../src/github/types.js';

const REMOTE = 'https://git.example.com/owner/repo.git';
const SLUG = 'owner/repo';

function makePr(): PullRequest {
  return {
    repositoryId: SLUG,
    repositoryFullName: SLUG,
    number: 42,
    title: 'Example PR',
    state: 'open',
    author: 'dev',
    sourceBranch: 'feature',
    targetBranch: 'main',
    url: 'https://git.example.com/owner/repo/pull/42',
    createdAt: null,
    updatedAt: new Date().toISOString(),
    mergedAt: null,
    closedAt: null,
    reviewDecision: null,
    failedChecks: 0,
    pendingChecks: 0,
  };
}

function git(cwd: string, args: string[]): void {
  const result = spawnSync('git', args, { cwd, encoding: 'utf-8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
}

function repositories(db: InstanceType<typeof Database>): Array<Record<string, unknown>> {
  return db.prepare('SELECT id, full_name, local_path, remote_url FROM repositories').all() as Array<Record<string, unknown>>;
}

describe('GitHub repository identity', () => {
  describe('gitHubSlugFromRemoteUrl', () => {
    it.each([
      ['https://github.com/owner/repo.git', 'owner/repo'],
      ['https://git.example.com/owner/repo.git', 'owner/repo'],
      ['https://github.com/owner/repo', 'owner/repo'],
      ['git@github.com:owner/repo.git', 'owner/repo'],
      ['ssh://git@github.com/owner/repo.git', 'owner/repo'],
      ['https://github.com/owner/repo.git/', 'owner/repo'],
    ])('extracts %s', (url, expected) => {
      expect(gitHubSlugFromRemoteUrl(url)).toBe(expected);
    });

    it.each([null, undefined, '', 'not a repository', 'C:\\dev\\repo'])('ignores %s', (url) => {
      expect(gitHubSlugFromRemoteUrl(url)).toBeNull();
    });
  });

  describe('pull request association', () => {
    let db: InstanceType<typeof Database>;

    beforeEach(() => {
      db = new Database(':memory:');
      runMigrations(db);
    });

    afterEach(() => db.close());

    it('attaches a PR to the local repository indexed with a raw remote URL', () => {
      const store = new Store(db);
      const localId = store.upsertRepository('C:\\dev\\repo', REMOTE, REMOTE, 'main');
      const pr = makePr();
      store.upsertPullRequest(pr);

      expect(pr.repositoryId).toBe(localId);
      expect(repositories(db)).toHaveLength(1);
      expect(repositories(db)[0].full_name).toBe(SLUG);
      const row = db.prepare('SELECT repository_id FROM pull_requests WHERE number = 42').get() as { repository_id: string };
      expect(row.repository_id).toBe(localId);
    });

    it('does not create another repository row on repeated sync', () => {
      const store = new Store(db);
      store.upsertRepository('C:\\dev\\repo', REMOTE, REMOTE, 'main');
      store.upsertPullRequest(makePr());
      store.upsertPullRequest(makePr());

      expect(repositories(db)).toHaveLength(1);
    });

    it('prefers a local row over a legacy remote-only row with the same slug', () => {
      const store = new Store(db);
      const legacyId = store.upsertRepository('remote:' + SLUG, SLUG, null, null);
      const localId = store.upsertRepository('C:\\dev\\repo', REMOTE, REMOTE, 'main');
      const pr = makePr();
      store.upsertPullRequest(pr);

      expect(pr.repositoryId).not.toBe(legacyId);
      expect(pr.repositoryId).toBe(localId);
      expect(repositories(db)).toHaveLength(2);
    });
  });

  describe('end-to-end association', () => {
    let root: string;
    let appData: string | undefined;

    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), 'dejavu-repolink-test-'));
      appData = process.env.APPDATA;
      process.env.APPDATA = root;
    });

    afterEach(() => {
      if (appData === undefined) delete process.env.APPDATA;
      else process.env.APPDATA = appData;
      rmSync(root, { recursive: true, force: true });
    });

    it('stores the slug during init and exposes the PR in branch analysis', async () => {
      const repoPath = join(root, 'repo');
      mkdirSync(repoPath, { recursive: true });
      git(repoPath, ['init', '-q']);
      git(repoPath, ['config', 'user.email', 'test@example.invalid']);
      git(repoPath, ['config', 'user.name', 'Test']);
      git(repoPath, ['remote', 'add', 'origin', REMOTE]);
      const file = join(repoPath, 'file.txt');
      writeFileSync(file, 'content');
      git(repoPath, ['add', '.']);
      git(repoPath, ['commit', '-q', '-m', 'initial']);
      git(repoPath, ['checkout', '-q', '-b', 'feature']);

      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        await runInit({
          nonInteractive: true,
          scanRoot: [repoPath],
          skipGithub: true,
          skipShell: true,
          skipHistory: true,
        });
      } finally {
        logSpy.mockRestore();
      }

      const initDb = openDatabase(getDatabasePath());
      const initial = repositories(initDb);
      initDb.close();
      expect(initial).toHaveLength(1);
      expect(initial[0].full_name).toBe(SLUG);

      await withServices(async ({ store }) => {
        store.upsertPullRequest(makePr());
      }, { path: getDatabasePath() });

      const report = await withServices((context) => analyzeBranches(context, { path: repoPath }), { path: getDatabasePath() });
      const feature = report.branches.find((branch) => branch.name === 'feature');
      expect(feature?.prNumber).toBe(42);
      expect(feature?.prState).toBe('open');

      const projectPrNumbers = await withServices((context) => {
        const resolution = resolveProject(context, undefined);
        if (!resolution.selected) return [];
        return buildProjectContext(context, resolution.selected).prs.map((pr) => pr.number);
      }, { path: getDatabasePath() });
      expect(projectPrNumbers).toContain(42);
    });
  });
});
