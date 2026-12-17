import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, type TestHarness } from '../support/context.js';
import { buildBriefing } from '../../src/services/briefing.js';
import { buildAttention, ATTENTION_RULES } from '../../src/services/attention.js';
import { buildRecall } from '../../src/services/recall.js';
import { resolveProject, buildProjectContext, buildProjectHistory } from '../../src/services/projects.js';
import { buildSessionsReport, buildSessionDetail } from '../../src/services/sessions.js';
import { buildContributions } from '../../src/services/contributions.js';
import { parseSearchQuery, unifiedSearch } from '../../src/services/search.js';
import { buildPrivacyAudit } from '../../src/services/privacy.js';
import { redactSecrets } from '../../src/core/secrets/redaction.js';
import { syncGitHub } from '../../src/github/sync.js';
import { retentionDryRun, runCleanup } from '../../src/services/database.js';
import { MockGitHubClient } from '../../src/github/mock.js';
import { classifyFreshness, observedDuration } from '../../src/services/time.js';
import { startOfLocalDay } from '../../src/services/time.js';

describe('v0.3 shared intelligence services', () => {
  let h: TestHarness;

  beforeEach(() => {
    h = createHarness();
  });
  afterEach(() => h.cleanup());

  function seed(): void {
    const now = h.context.now;
    const dayStart = startOfLocalDay(now).toISOString();
    const at = new Date(new Date(dayStart).getTime() + 3_600_000).toISOString();
    const projectId = h.store.upsertProject('C:/dev/alpha', 'alpha', 'scan');
    const projectId2 = h.store.upsertProject('C:/dev/beta', 'beta', 'scan');
    const repoId = h.store.upsertRepository('C:/dev/alpha', 'acme/alpha', 'https://github.com/acme/alpha', 'main');
    h.store.upsertBranchObservation(repoId, 'feature/auth', at);
    h.store.upsertCommit(repoId, 'abc123', 'Add authentication', 'dev', at, at);
    h.store.upsertSession('sess-1', 'pwsh', at, new Date(new Date(at).getTime() + 1_800_000).toISOString());
    h.store.insertCommand({
      command: 'git commit -m "auth"', cwd: 'C:/dev/alpha', executedAt: at,
      exitStatus: 0, sessionId: 'sess-1', source: 'prospective',
    }, 'cmd-1');
    h.store.insertEvent({
      type: 'command', occurredAt: at, projectId, repositoryId: repoId, branch: 'feature/auth',
      commitId: null, prId: null, sessionId: 'sess-1', source: 'terminal',
      association: 'verified', confidence: 1,
    });
    h.store.insertFileEvent({ projectId, path: 'C:/dev/alpha/src/auth.ts', eventType: 'file_modified', occurredAt: at, sessionId: 'sess-1' });
    h.store.upsertPullRequest({
      repositoryId: repoId, repositoryFullName: 'acme/alpha', number: 12, title: 'Add auth flow',
      state: 'open', author: 'dev', sourceBranch: 'feature/auth', targetBranch: 'main',
      url: 'https://github.com/acme/alpha/pull/12', createdAt: at, updatedAt: at,
      mergedAt: null, closedAt: null, reviewDecision: 'CHANGES_REQUESTED',
      failedChecks: 1, pendingChecks: 1,
    });
    const prId = 'repo:12';
    const prRow = h.db.prepare('SELECT id FROM pull_requests WHERE number = 12').get() as { id: string };
    h.store.upsertReview({
      id: 'rev-1', pullRequestId: prRow.id, author: 'lead', state: 'CHANGES_REQUESTED', submittedAt: at, url: null,
    });
    h.store.upsertCheckRun({
      id: 'check-1', pullRequestId: prRow.id, name: 'tests', status: 'completed', conclusion: 'failure',
      startedAt: at, completedAt: at, url: 'https://github.com/acme/alpha/runs/1', commitSha: 'abc123',
    });
    h.store.setSyncMetadata('github_last_sync', at);
    void prId;
    void projectId2;
  }

  it('builds a briefing only from observed data and reports limitations', () => {
    seed();
    const briefing = buildBriefing(h.context, { range: 'day' });
    expect(briefing.overview.projectsWorkedOn).toBe(1);
    expect(briefing.overview.commits).toBe(1);
    expect(briefing.overview.prsOpened).toBe(1);
    expect(briefing.overview.reviewsSubmitted).toBe(1);
    expect(briefing.overview.filesChanged).toBe(1);
    expect(briefing.projects[0].name).toBe('alpha');
    expect(briefing.projects[0].branch).toBe('feature/auth');
    expect(briefing.milestones.some((m) => m.kind === 'commit')).toBe(true);
    expect(briefing.milestones.some((m) => m.kind === 'pr-opened')).toBe(true);
    expect(briefing.milestones.some((m) => m.kind === 'review')).toBe(true);
    expect(briefing.timeline.length).toBeGreaterThan(0);
  });

  it('does not fabricate activity for an empty database', () => {
    const briefing = buildBriefing(h.context, { range: 'day' });
    expect(briefing.overview.projectsWorkedOn).toBe(0);
    expect(briefing.overview.commits).toBe(0);
    expect(briefing.notes.some((n) => n.includes('not a productivity measure'))).toBe(true);
  });

  it('applies documented attention rules with priority and freshness', () => {
    seed();
    const report = buildAttention(h.context, { now: h.context.now });
    expect(report.counts.critical).toBeGreaterThanOrEqual(1);
    expect(report.items.some((i) => i.kind === 'failed-ci' && i.priority === 'critical')).toBe(true);
    expect(report.items.some((i) => i.kind === 'changes-requested')).toBe(true);
    expect(report.items.every((i) => i.evidence.length > 0)).toBe(true);
    expect(ATTENTION_RULES.length).toBeGreaterThanOrEqual(9);
  });

  it('never treats unknown review state as blocked', () => {
    seed();
    h.db.prepare("UPDATE pull_requests SET review_decision = NULL, failed_checks = 0, pending_checks = 0").run();
    const report = buildAttention(h.context, { now: h.context.now });
    const awaiting = report.items.find((i) => i.kind === 'awaiting-review');
    expect(awaiting?.priority).toBe('informational');
    expect(awaiting?.detail).toContain('not assumed to be blocked');
  });

  it('resolves projects without silently selecting an ambiguous match', () => {
    h.store.upsertProject('C:/dev/alpha', 'alpha', 'scan');
    h.store.upsertProject('C:/work/alpha', 'alpha', 'scan');
    const resolution = resolveProject(h.context, 'alpha');
    expect(resolution.ambiguous).toBe(true);
    expect(resolution.selected).toBeNull();
    expect(resolution.matches.length).toBe(2);
    const unique = resolveProject(h.context, 'work');
    expect(unique.selected?.name).toBe('alpha');
  });

  it('reconstructs recall with separated provenance sections', () => {
    seed();
    const report = buildRecall(h.context, 'alpha', { collectFresh: false });
    expect(report.project.name).toBe('alpha');
    expect(report.gitHistorical.branch).toBe('feature/auth');
    expect(report.sections.historical.length).toBeGreaterThan(0);
    expect(report.sections.inferred.length).toBeGreaterThan(0);
    expect(report.sections.unavailable.length).toBeGreaterThan(0);
    expect(report.lastSession?.duration.kind).toBe('observed');
    expect(report.outstanding.length).toBeGreaterThan(0);
    expect(report.resume.actions.every((a) => a.requiresConfirmation)).toBe(true);
    expect(report.resume.suggestedCommand).toContain('git status --short --branch');
  });

  it('reconstructs sessions with observation labels and timelines', () => {
    seed();
    const report = buildSessionsReport(h.context, {});
    expect(report.sessions.length).toBe(1);
    expect(report.sessions[0].project).toBe('alpha');
    expect(report.sessions[0].branch).toBe('feature/auth');
    expect(report.sessions[0].boundary).toBe('observed');
    const detail = buildSessionDetail(h.context, 'sess-1');
    expect(detail?.commands.length).toBe(1);
    expect(detail?.timeline.length).toBeGreaterThan(1);
    expect(detail?.duration.label).toContain('not productive time');
  });

  it('aggregates contributions with documented definitions', () => {
    seed();
    const report = buildContributions(h.context, { from: '2026-01-01T00:00:00.000Z', to: '2026-12-31T00:00:00.000Z' });
    expect(report.overview.prsOpened).toBe(1);
    expect(report.overview.reviews).toBe(1);
    expect(report.overview.commits).toBe(1);
    expect(report.definitions.some((d) => d.source === 'local-git')).toBe(true);
    expect(report.byRepository.length).toBeGreaterThan(0);
  });

  it('parses structured search deterministically and filters results', () => {
    seed();
    const parsed = parseSearchQuery(['auth', '--type', 'commit', '--after', '2026-01-01', '--limit', '10']);
    expect(parsed).toEqual(parseSearchQuery(['auth', '--type', 'commit', '--after', '2026-01-01', '--limit', '10']));
    expect(parsed.terms).toEqual(['auth']);
    expect(parsed.type).toBe('commit');
    expect(parsed.limit).toBe(10);
    const results = unifiedSearch(h.context, parsed);
    expect(results.every((r) => r.category === 'commit')).toBe(true);
    expect(results.length).toBeGreaterThan(0);
    const projectSearch = unifiedSearch(h.context, parseSearchQuery(['alpha', '--type', 'project']));
    expect(projectSearch.some((r) => r.title === 'alpha')).toBe(true);
  });

  it('uses FTS5 when available and still returns bounded results', () => {
    seed();
    expect(h.store.hasFts5()).toBe(true);
    const results = unifiedSearch(h.context, parseSearchQuery(['authentication']));
    expect(results.length).toBeGreaterThan(0);
    expect(results.length).toBeLessThanOrEqual(50);
  });

  it('records idempotent command insertion without inflating counts', () => {
    seed();
    const before = (h.store.getSession('sess-1') as { command_count: number }).command_count;
    h.store.insertCommand({
      command: 'git commit -m "auth"', cwd: 'C:/dev/alpha', executedAt: new Date().toISOString(),
      exitStatus: 0, sessionId: 'sess-1', source: 'prospective',
    }, 'cmd-1');
    const after = (h.store.getSession('sess-1') as { command_count: number }).command_count;
    expect(after).toBe(before);
  });

  it('labels inferred and observed time correctly', () => {
    const inferred = classifyFreshness(null, h.context.now);
    expect(inferred.freshness).toBe('unknown');
    const stale = classifyFreshness('2026-01-01T00:00:00.000Z', h.context.now, 24);
    expect(stale.freshness).toBe('stale');
    expect(observedDuration('2026-11-29T10:00:00.000Z', null).kind).toBe('unavailable');
  });

  it('redacts secrets and reports privacy boundaries', () => {
    expect(redactSecrets('token ghp_abcdefghijklmnopqrstuvwxyz1234567890')).toContain('[REDACTED]');
    const audit = buildPrivacyAudit(h.context, undefined, {
      environment: { ghAvailable: true, ghAuthenticated: false } as never,
      shellStatus: { isEnabled: false, isPaused: false, moduleExists: false, enabledProfiles: [] } as never,
    });
    expect(audit.storage.localOnly).toBe(true);
    expect(audit.notCollected.some((s) => s.includes('Terminal output'))).toBe(true);
    expect(audit.github.tokensStored).toBe(false);
    expect(audit.rules.length).toBeGreaterThanOrEqual(8);
  });

  it('builds project context with explicit association and status', () => {
    seed();
    const project = resolveProject(h.context, 'alpha').selected!;
    const context = buildProjectContext(h.context, project);
    expect(context.identity.remoteUrl).toContain('github.com');
    expect(context.git.branch).toBe('feature/auth');
    expect(context.git.branchSource).toBe('branch_observation');
    expect(context.commits.length).toBe(1);
    expect(context.prs.length).toBe(1);
  });

  it('does not associate PRs or attention across repositories sharing a branch', () => {
    seed();
    const betaRepoId = h.store.upsertRepository('C:/dev/beta', 'other/beta', 'https://github.com/other/beta', 'feature/auth');
    h.store.upsertBranchObservation(betaRepoId, 'feature/auth', h.context.now.toISOString());
    h.store.upsertPullRequest({
      repositoryId: betaRepoId, repositoryFullName: 'other/beta', number: 99, title: 'Beta Secret PR',
      state: 'open', author: 'dev', sourceBranch: 'feature/auth', targetBranch: 'main',
      url: 'https://github.com/other/beta/pull/99', createdAt: h.context.now.toISOString(),
      updatedAt: h.context.now.toISOString(), mergedAt: null, closedAt: null,
      reviewDecision: 'CHANGES_REQUESTED', failedChecks: 3, pendingChecks: 0,
    });

    const alpha = resolveProject(h.context, 'alpha').selected!;
    const projectContext = buildProjectContext(h.context, alpha);
    expect(projectContext.prs.map((pr) => pr.number)).toEqual([12]);

    const recall = buildRecall(h.context, 'alpha', { collectFresh: false });
    expect(recall.outstanding.some((item) => item.prNumber === 99)).toBe(false);
    const openPr = recall.resume.actions.find((action) => action.kind === 'open-pr');
    expect(openPr?.value).toBe('https://github.com/acme/alpha/pull/12');
  });

  it('dates project PR milestones from the corresponding PR lifecycle event', () => {
    const projectId = h.store.upsertProject('C:/dev/history', 'history', 'scan');
    const activityAt = '2026-11-29T11:00:00.000Z';
    h.db.prepare('UPDATE projects SET last_activity_at = ? WHERE id = ?').run(activityAt, projectId);
    const repoId = h.store.upsertRepository('C:/dev/history', 'acme/history', 'https://github.com/acme/history');
    const addPr = (pr: {
      number: number; state: 'open' | 'closed' | 'merged'; createdAt: string | null;
      updatedAt: string; mergedAt: string | null; closedAt: string | null;
    }): void => {
      h.store.upsertPullRequest({
        repositoryId: repoId, repositoryFullName: 'acme/history', title: `PR ${pr.number}`,
        author: 'dev', sourceBranch: `feature/${pr.number}`, targetBranch: 'main', url: null,
        reviewDecision: null, failedChecks: 0, pendingChecks: 0, ...pr,
      });
    };
    addPr({
      number: 41, state: 'merged', createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-05T00:00:00.000Z', mergedAt: '2026-10-05T00:00:00.000Z',
      closedAt: '2026-10-05T00:00:00.000Z',
    });
    addPr({
      number: 42, state: 'closed', createdAt: '2026-10-02T00:00:00.000Z',
      updatedAt: '2026-10-06T00:00:00.000Z', mergedAt: null, closedAt: '2026-10-06T00:00:00.000Z',
    });
    addPr({
      number: 43, state: 'open', createdAt: '2026-10-03T00:00:00.000Z',
      updatedAt: '2026-10-04T00:00:00.000Z', mergedAt: null, closedAt: null,
    });
    addPr({
      number: 44, state: 'open', createdAt: null,
      updatedAt: '2026-10-07T00:00:00.000Z', mergedAt: null, closedAt: null,
    });

    const project = resolveProject(h.context, 'history').selected!;
    const milestones = buildProjectHistory(h.context, project).milestones.filter((item) => item.kind === 'pr');

    expect(milestones.find((item) => item.label === 'PR #41')?.at).toBe('2026-10-05T00:00:00.000Z');
    expect(milestones.find((item) => item.label === 'PR #42')?.at).toBe('2026-10-06T00:00:00.000Z');
    expect(milestones.find((item) => item.label === 'PR #43')?.at).toBe('2026-10-03T00:00:00.000Z');
    expect(milestones.find((item) => item.label === 'PR #44')?.at).toBe('unknown time');
    expect(milestones.every((item) => item.at !== activityAt)).toBe(true);
  });

  it('records GitHub checkpoints and keeps repeated sync idempotent', async () => {
    const client = new MockGitHubClient();
    const first = await syncGitHub(client, h.store);
    expect(first.errors.length).toBe(0);
    const checkpoint = h.store.getSyncCheckpoint('github_sync');
    expect(checkpoint?.status).toBe('ok');
    expect(checkpoint?.cursor).toBeTruthy();
    // Reviews/checks must be re-fetched even when PR.updated_at is unchanged:
    // GitHub can add a review without changing that field. Idempotent upserts
    // keep row counts stable.
    const second = await syncGitHub(client, h.store, { since: '2026-11-29T00:00:00.000Z' });
    expect(second.reviewsSynced).toBe(1);
    expect(h.store.count('reviews')).toBe(1);
    expect(h.store.count('activity_events')).toBe(2);
  });

  it('finds stored ancestor projects from a descendant file path', () => {
    h.store.upsertProject('C:/dev/alpha', 'alpha', 'scan');
    expect(h.store.findProjectForPath('C:/dev/alpha/src/main.ts')?.name).toBe('alpha');
    expect(h.store.findRepositoryForPath('C:/dev/alpha/src/main.ts')).toBeNull();
  });

  it.runIf(process.platform !== 'win32')('keeps case-distinct project and repository paths separate on POSIX', () => {
    h.store.upsertProject('/dev/Projects/demo', 'upper', 'scan');
    h.store.upsertProject('/dev/projects/demo', 'lower', 'scan');
    expect(h.store.findProjectForPath('/dev/Projects/demo/src/main.ts')?.name).toBe('upper');
    expect(h.store.findProjectForPath('/dev/projects/demo/src/main.ts')?.name).toBe('lower');

    h.store.upsertRepository('/dev/Projects/demo', 'owner/upper');
    h.store.upsertRepository('/dev/projects/demo', 'owner/lower');
    expect(h.store.findRepositoryForPath('/dev/Projects/demo/src/main.ts')?.fullName).toBe('owner/upper');
    expect(h.store.findRepositoryForPath('/dev/projects/demo/src/main.ts')?.fullName).toBe('owner/lower');
  });

  it.runIf(process.platform !== 'win32')('resolves symlink and case-variant aliases to the indexed project on POSIX', () => {
    const root = mkdtempSync(join(tmpdir(), 'dejavu-identity-'));
    try {
      const demo = join(root, 'Projects', 'demo');
      mkdirSync(join(demo, 'src'), { recursive: true });
      writeFileSync(join(demo, 'src', 'main.ts'), 'x', 'utf-8');
      const aliasRoot = join(root, 'linked');
      symlinkSync(join(root, 'Projects'), aliasRoot);

      h.store.upsertProject(demo, 'demo', 'scan');
      h.store.upsertRepository(demo, 'owner/demo');

      // Symlink alias of the project root resolves to the indexed project.
      expect(h.store.findProjectForPath(join(aliasRoot, 'demo', 'src', 'main.ts'))?.name).toBe('demo');
      expect(h.store.findRepositoryForPath(join(aliasRoot, 'demo', 'src', 'main.ts'))?.fullName).toBe('owner/demo');

      // Case variant: identical directory on a case-insensitive volume
      // (same inode) must match; a truly distinct directory must not.
      const variant = join(root, 'projects', 'demo', 'src', 'main.ts');
      const sameDirectory = existsSync(join(root, 'projects', 'demo'))
        && statSync(join(root, 'projects', 'demo'), { bigint: true }).ino
          === statSync(demo, { bigint: true }).ino;
      if (sameDirectory) {
        expect(h.store.findProjectForPath(variant)?.name).toBe('demo');
        expect(h.store.findRepositoryForPath(variant)?.fullName).toBe('owner/demo');
      } else {
        expect(h.store.findProjectForPath(variant)).toBeNull();
        expect(h.store.findRepositoryForPath(variant)).toBeNull();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('matches multiple FTS terms without requiring a literal AND phrase', () => {
    const repoId = h.store.upsertRepository('C:/dev/x', 'acme/x');
    h.store.upsertCommit(repoId, 'hash1', 'fix auth flow', 'dev', '2026-11-29T10:00:00.000Z', '2026-11-29T10:00:00.000Z');
    const results = unifiedSearch(h.context, parseSearchQuery(['fix', 'auth', '--type', 'commit']));
    expect(results.some((result) => result.title === 'fix auth flow')).toBe(true);
  });

  it('uses effective cleanup options for both preview and execution', () => {
    const recent = new Date(h.context.now.getTime() - 10 * 86_400_000).toISOString();
    h.store.insertCommand({ command: 'recent', cwd: null, executedAt: recent, exitStatus: null, sessionId: 's', source: 'historical' }, 'recent-cmd');
    const preview = retentionDryRun(h.context, undefined, { olderThanDays: 7 });
    expect(preview.wouldRemove.terminal_commands).toBe(1);
    const applied = runCleanup(h.context, { confirm: true, olderThanDays: 7 });
    expect(applied.removed.terminal_commands).toBe(1);
    expect(h.store.count('terminal_commands')).toBe(0);
  });

  it('keeps review identity stable and updates metadata on repeated sync', async () => {
    const client = new MockGitHubClient();
    client.reviews = [
      { id: '9001', pullRequestId: 'acme/backstage:36966', author: 'a', state: 'COMMENTED', submittedAt: '2026-11-28T09:20:00.000Z', commitSha: null, url: null },
      { id: '9002', pullRequestId: 'acme/backstage:36966', author: 'b', state: 'APPROVED', submittedAt: '2026-11-28T09:25:00.000Z', commitSha: null, url: null },
    ];
    await syncGitHub(client, h.store);
    expect(h.store.count('reviews')).toBe(2);
    expect(h.store.listReviews().find((review) => review.id === '9001')?.state).toBe('COMMENTED');
    client.reviews[0].state = 'CHANGES_REQUESTED';
    await syncGitHub(client, h.store);
    expect(h.store.count('reviews')).toBe(2);
    expect(h.store.listReviews().find((review) => review.id === '9001')?.state).toBe('CHANGES_REQUESTED');
  });

  it('preserves failed-check counts when check lookup is unavailable', async () => {
    const noChecks = new MockGitHubClient();
    noChecks.getCheckRuns = async () => { throw new Error('check API unavailable'); };
    const result = await syncGitHub(noChecks, h.store);
    expect(result.partial).toBe(true);
    expect(h.store.listPullRequests()[0].failedChecks).toBe(1);
  });

  it('preserves previously synchronized data when discovery fails', async () => {
    const client = new MockGitHubClient();
    await syncGitHub(client, h.store);
    const failing = {
      ...client,
      listPRsAcrossRepositories: async () => { throw new Error('API rate limit exceeded'); },
    } as unknown as MockGitHubClient;
    const result = await syncGitHub(failing, h.store);
    expect(result.partial).toBe(true);
    expect(result.errors.join(' ')).toContain('Rate limit detected');
    expect(h.store.count('pull_requests')).toBe(1);
    expect(h.store.count('reviews')).toBe(1);
    expect(h.store.getSyncCheckpoint('github_sync')?.status).toBe('error');
  });
});
