import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHarness, type TestHarness } from '../support/context.js';
import { redactSecrets } from '../../src/core/secrets/redaction.js';
import { buildModule, getShellPaths, isPowerShellAvailable } from '../../src/shell/powershell.js';
import { addExclusion, getOptedOutPaths, setProjectOptOut } from '../../src/services/privacyControl.js';
import { loadConfig } from '../../src/core/config/config.js';
import { JsonlEventIngestion } from '../../src/sources/ingestion.js';
import { forgetProject } from '../../src/services/privacyControl.js';
import { discoverWorktrees } from '../../src/services/worktrees.js';
import type { GitCliClient } from '../../src/git/client.js';
import { syncGitHub } from '../../src/github/sync.js';
import { MockGitHubClient } from '../../src/github/mock.js';
import { buildSyncStatus, formatSyncStatus } from '../../src/services/syncStatus.js';
import { buildHandoff, formatHandoff, getStoredHandoff, persistHandoff } from '../../src/services/handoff.js';
import { classifyProject } from '../../src/services/lifecycle.js';
import { buildProgram } from '../../src/cli/program.js';
import { openDatabase } from '../../src/core/db/database.js';
import { runMigrations } from '../../src/core/db/migrations.js';
import { Store } from '../../src/core/db/store.js';
import { loadSnapshot } from '../../src/tui/data/queries.js';
import { spawnSync } from 'child_process';

const NOW = new Date('2026-11-29T12:00:00.000Z');
const part = (value: string): string => value;

function fakeGit(output: string): GitCliClient {
  return { listWorktrees: async () => output } as unknown as GitCliClient;
}

function seedOnDisk(projects: Array<[string, string]>): void {
  const db = openDatabase();
  runMigrations(db);
  const store = new Store(db);
  for (const [path, name] of projects) store.upsertProject(path, name, 'scan');
  db.close();
}

function probe(branch: string | null, detached = false) {
  return {
    branch, detached, head: 'abc123', remote: 'https://github.com/acme/alpha.git',
    status: { branch, upstream: null, ahead: 0, behind: 0, detached, staged: 0, unstaged: 0, untracked: 0 },
    observedAt: NOW.toISOString(),
  };
}

describe('v0.4 bot-review fixes', () => {
  let h: TestHarness;
  let originalAppData: string | undefined;

  beforeEach(() => {
    h = createHarness(NOW);
    originalAppData = process.env.APPDATA;
    process.env.APPDATA = h.dir;
  });

  afterEach(() => {
    h.cleanup();
    if (originalAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = originalAppData;
    vi.restoreAllMocks();
  });

  it('redacts quoted credentials completely, including spaces, & and ;', () => {
    const secret = part('hunter2 ')
      + part('beta&gamma;delta');
    const input = `DB_PASSWORD="${secret}"`;
    const output = redactSecrets(input);
    expect(output).not.toContain(secret);
    expect(output).not.toContain('hunter2');
    expect(output).not.toContain('beta&gamma;delta');
    expect(output).not.toContain('"');
    expect(redactSecrets("TOKEN='alpha beta&gamma'")).not.toContain('alpha beta');
    expect(redactSecrets('BRANCH=feature/auth')).toBe('BRANCH=feature/auth');
  });

  it('generates a PowerShell hook that suppresses excluded and opted-out paths at capture time', () => {
    const module = buildModule(getShellPaths().logPath, getShellPaths().pausePath, join(h.dir, 'config.json'));
    expect(module).toContain('DejavuIsSuppressed');
    expect(module).toContain('DejavuPrivacyRefresh');
    expect(module).toContain('optedOutProjects');
    expect(module).toContain('if (-not (& script:DejavuIsSuppressed $djCwd))');
    if (!isPowerShellAvailable()) return;
    const modulePath = join(h.dir, 'DejavuShell.test.psm1');
    writeFileSync(modulePath, module, 'utf-8');
    const script = `$errors = $null; [System.Management.Automation.Language.Parser]::ParseFile('${modulePath}', [ref]$null, [ref]$errors) | Out-Null; if ($errors.Count -gt 0) { $errors | ForEach-Object { Write-Output $_.Message }; exit 1 }`;
    const result = spawnSync('pwsh', ['-NoProfile', '-Command', script], {
      encoding: 'utf-8', timeout: 15000, windowsHide: true,
    });
    expect(result.status).toBe(0);
  });

  it('persists opt-outs in config and scrubs existing spool records for that path', () => {
    const projectId = h.store.upsertProject('C:/dev/alpha', 'alpha', 'scan');
    void projectId;
    const spool = getShellPaths().logPath;
    mkdirSync(join(h.dir, 'dejavu', 'shell'), { recursive: true });
    writeFileSync(spool, [
      JSON.stringify({ kind: 'command', cwd: 'C:/dev/alpha/src', command: 'git status', session: 's1', at: NOW.toISOString() }),
      JSON.stringify({ kind: 'command', cwd: 'C:/dev/other', command: 'git status', session: 's1', at: NOW.toISOString() }),
    ].join('\n') + '\n', 'utf-8');
    const result = setProjectOptOut(h.store, 'C:/dev/alpha', true);
    expect(result.ok).toBe(true);
    expect(getOptedOutPaths(h.store)).toContain('c:/dev/alpha');
    expect(loadConfig().optedOutProjects).toContain('c:/dev/alpha');
    const remaining = readFileSync(spool, 'utf-8');
    expect(remaining).not.toContain('C:/dev/alpha/src');
    expect(remaining).toContain('C:/dev/other');
  });

  it('ignores prompt updates for suppressed working directories', () => {
    const spool = join(h.dir, 'prompts.jsonl');
    writeFileSync(spool, [
      'not-json',
      JSON.stringify({ kind: 'command', cwd: 'C:/dev/alpha', command: 'first', session: 's1', at: NOW.toISOString() }),
      JSON.stringify({ kind: 'prompt_at', cwd: 'C:/dev/excluded', exit: 7, session: 's1', at: NOW.toISOString() }),
    ].join('\n') + '\n', 'utf-8');
    addExclusion('excluded', h.store);
    new JsonlEventIngestion('review_fix_jsonl').ingest(h.store, spool);
    expect(h.store.listCommands('s1')).toHaveLength(1);
    expect(h.store.listCommands('s1')[0].exit_status).toBeNull();
    expect(h.store.count('terminal_commands')).toBe(1);
  });

  it('previews every deleted table and uses literal sibling-safe path matching', () => {
    const projectId = h.store.upsertProject('C:/dev/my_app', 'my_app', 'scan');
    const siblingId = h.store.upsertProject('C:/dev/myXapp', 'myXapp', 'scan');
    const repoId = h.store.upsertRepository('C:/dev/my_app', 'acme/my-app');
    h.store.upsertCommit(repoId, 'hash', 'work', 'dev', NOW.toISOString(), NOW.toISOString());
    h.store.upsertWorktree({
      id: repoId + ':wt', repositoryId: repoId, path: 'C:/dev/my_app-ft', branch: 'feature',
      headSha: 'hash', isMain: false, isDetached: false, available: true, lastObservedAt: NOW.toISOString(),
    });
    for (const [id, cwd] of [[projectId, 'C:/dev/my_app/src'], [siblingId, 'C:/dev/myXapp/src']]) {
      h.store.insertCommand({ command: 'work', cwd, executedAt: NOW.toISOString(), exitStatus: 0, sessionId: 's-' + id, source: 'prospective' }, 'cmd-' + id);
    }
    const project = { id: projectId, name: 'my_app', path: 'C:/dev/my_app', lastActivityAt: NOW.toISOString(), matchType: 'exact-name' as const };
    const preview = forgetProject(h.context, project, false).preview;
    expect(preview.commits).toBe(1);
    expect(preview.worktrees).toBe(1);
    expect(preview.terminal_commands).toBe(1);
    expect(preview.sessions).toBe(1);
    forgetProject(h.context, project, true);
    expect(h.store.count('commits')).toBe(0);
    expect(h.store.count('worktrees')).toBe(0);
    expect(h.store.listCommands().map((row) => String(row.command))).toEqual(['work']);
    expect(h.store.count('sessions')).toBe(1);
  });

  it('filters excluded worktrees, marks stale rows unavailable and uses Git ordering for main', async () => {
    const mainPath = h.dir;
    const linkedPath = join(h.dir, 'linked worktree');
    const excludedPath = join(h.dir, 'excluded-ft');
    mkdirSync(linkedPath, { recursive: true });
    mkdirSync(excludedPath, { recursive: true });
    const repoId = h.store.upsertRepository(mainPath, 'acme/alpha');
    h.store.upsertProject(mainPath, 'alpha', 'scan');
    addExclusion('excluded-ft', h.store);
    const output = [
      `worktree ${linkedPath}`, 'HEAD abc', 'branch refs/heads/feature', '',
      `worktree ${mainPath}`, 'HEAD def', 'branch refs/heads/main', '',
      `worktree ${excludedPath}`, 'HEAD ghi', 'branch refs/heads/secret', '',
    ].join('\n');
    const report = await discoverWorktrees(h.context, mainPath, { git: fakeGit(output), now: NOW });
    expect(report.worktrees).toHaveLength(2);
    expect(report.worktrees[0].isMain).toBe(true);
    expect(report.worktrees[0].path).toBe(linkedPath);
    expect(report.notes.join(' ')).toContain('excluded');
    expect(h.store.count('worktrees')).toBe(2);
    const second = await discoverWorktrees(h.context, mainPath, { git: fakeGit(`worktree ${mainPath}\nHEAD def\nbranch refs/heads/main\n`), now: NOW });
    expect(second.worktrees).toHaveLength(1);
    expect(h.store.listWorktrees({ all: true }).filter((row) => Number(row.available) === 0)).toHaveLength(1);
  });

  it('classifies rate-limit enrichment failures and never treats attempts as success', async () => {
    const client = new MockGitHubClient();
    client.getReviews = async () => { throw new Error('API rate limit exceeded'); };
    await syncGitHub(client, h.store);
    const checkpoint = h.store.getSyncCheckpoint('github_sync');
    expect(String(checkpoint?.message)).toContain('rate limit detected');
    const status = buildSyncStatus(h.context, { now: NOW, environment: {
      gitAvailable: true, ghAvailable: true, ghAuthenticated: true,
      powershell: { pwshAvailable: true, powershell5Available: false },
    } as never });
    expect(status.retryInfo.join(' ')).toContain('rate limit');
    expect(status.sources[0].freshness).toBe('unknown');
    expect(status.sources[0].lastAttemptAt).toBeTruthy();
    expect(status.sources[0].lastSuccessAt).toBeNull();
    expect(formatSyncStatus(status)).toContain('checkpointed sources');
  });

  it('keeps null values from a fresh probe and attributes PRs to the right repository', async () => {
    const projectId = h.store.upsertProject('C:/dev/alpha', 'alpha', 'scan');
    const repoId = h.store.upsertRepository('C:/dev/alpha', 'acme/alpha', 'https://github.com/acme/alpha', 'main');
    h.store.upsertGitStatusObservation({
      repositoryId: repoId, branch: 'main', headSha: 'indexed', stagedCount: 0, unstagedCount: 0,
      untrackedCount: 0, ahead: 0, behind: 0, upstream: 'origin/main', remote: null,
      isDetached: false, observedAt: NOW.toISOString(),
    });
    h.store.upsertPullRequest({
      repositoryId: repoId, repositoryFullName: 'acme/alpha', number: 12, title: 'PR',
      state: 'open', author: 'dev', sourceBranch: 'feature/auth', targetBranch: 'main', url: null,
      createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), mergedAt: null, closedAt: null,
      reviewDecision: null, failedChecks: 0, pendingChecks: 0,
    });
    h.store.setSyncMetadata('github_last_sync', NOW.toISOString());
    const detached = await buildHandoff(h.context, 'alpha', { now: NOW, probe: async () => probe(null, true) });
    expect(detached.snapshot?.workingState.branch).toBeNull();
    expect(detached.snapshot?.workingState.detached).toBe(true);
    expect(detached.snapshot?.workingState.upstream).toBeNull();
    const mainBranch = await buildHandoff(h.context, 'alpha', { now: NOW, probe: async () => probe('main') });
    expect(mainBranch.snapshot?.continuation.openBranches).toContain('feature/auth');
    expect(mainBranch.snapshot?.continuation.nextSteps.join(' ')).toContain('matched repository');
    expect(mainBranch.snapshot?.continuation.nextSteps.join(' ')).not.toContain('Branch main has');
    expect(mainBranch.snapshot?.github.openPullRequests[0].sourceBranch).toBe('feature/auth');
    expect(formatHandoff(mainBranch)).toContain('read-only Git observations');
    void projectId;
  });

  it('does not attach repository-less attention items to a project without a repository', async () => {
    h.store.upsertProject('C:/dev/alpha', 'alpha', 'scan');
    const otherId = h.store.upsertRepository('C:/dev/beta', 'other/beta', 'https://github.com/other/beta');
    h.store.upsertPullRequest({
      repositoryId: otherId, repositoryFullName: 'other/beta', number: 42, title: 'Other PR',
      state: 'open', author: 'dev', sourceBranch: 'feature', targetBranch: 'main', url: null,
      createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), mergedAt: null, closedAt: null,
      reviewDecision: null, failedChecks: 1, pendingChecks: 0,
    });
    h.store.setSyncMetadata('github_last_sync', '2026-01-01T00:00:00.000Z');
    const report = await buildHandoff(h.context, 'alpha', { now: NOW, collectFresh: false });
    expect(report.snapshot?.continuation.outstanding).toHaveLength(0);
  });

  it('rejects structurally invalid stored snapshots', async () => {
    const projectId = h.store.upsertProject('C:/dev/alpha', 'alpha', 'scan');
    const report = await buildHandoff(h.context, 'alpha', { now: NOW, collectFresh: false });
    const id = persistHandoff(h.context, report);
    h.db.prepare('UPDATE handoffs SET snapshot_json = ? WHERE id = ?').run('{"continuation":{}}', id);
    expect(getStoredHandoff(h.context, projectId)).toBeNull();
  });

  it('does not classify a sibling directory as project activity', () => {
    const projectId = h.store.upsertProject('C:/dev/alpha', 'alpha', 'scan');
    const old = new Date(NOW.getTime() - 10 * 86_400_000).toISOString();
    h.db.prepare('UPDATE projects SET last_activity_at = ? WHERE id = ?').run(old, projectId);
    h.store.insertCommand({
      command: 'git status', cwd: 'C:/dev/alpha-tools/src', executedAt: NOW.toISOString(),
      exitStatus: 0, sessionId: 'sibling', source: 'prospective',
    });
    const project = { id: projectId, name: 'alpha', path: 'C:/dev/alpha', lastActivityAt: old, matchType: 'exact-name' as const };
    expect(classifyProject(h.context, project, { now: NOW }).state).toBe('paused');
  });

  it('covers every genuine snapshot project with lifecycle data and excludes fixtures', () => {
    const projects: Array<[string, string]> = Array.from({ length: 26 }, (_, i) => [`C:/dev/p${i}`, `p${i}`]);
    projects.push(['C:/Temp/dejavu-init-test-123/repo', 'fixture']);
    seedOnDisk(projects);
    const data = loadSnapshot();
    expect(Object.keys(data.context.lifecycle).length).toBe(26);
    expect(data.context.lifecycle['']).toBeUndefined();
  });

  it('preserves the search filter in projects --attention', async () => {
    seedOnDisk([['C:/dev/alpha', 'alpha'], ['C:/dev/beta', 'beta']]);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await buildProgram().parseAsync(['projects', '--attention', '--search', 'alpha'], { from: 'user' });
    const output = log.mock.calls.map((call) => String(call[0])).join('\n');
    expect(output).toContain('alpha');
    expect(output).not.toContain('\tbeta\t');
  });
});
