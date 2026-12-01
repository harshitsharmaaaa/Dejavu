/**
 * Deterministic contextual handoff. Reconstructs the current working context
 * from data the existing collectors were permitted to observe. No AI service,
 * no terminal output, no source contents and no fabricated task claims.
 */

import { existsSync } from 'fs';
import type { ServiceContext } from './context.js';
import { buildProjectContext, resolveProject, type ProjectMatch } from './projects.js';
import { buildAttention, type AttentionItem } from './attention.js';
import { classifyFreshness, type Freshness } from './time.js';
import { UNAVAILABLE } from './provenance.js';
import { GitIntelClient, type RepositoryProbe } from '../git/intel.js';
import { generateId } from '../core/ids/ids.js';
import { redactSecrets } from '../core/secrets/redaction.js';
import { SCHEMA_VERSION } from '../core/version.js';
import { isSuppressed } from './privacyControl.js';

/** Qualitative confidence. Never a manufactured numeric certainty. */
export type ConfidenceLevel = 'high' | 'medium' | 'low' | 'unknown';
export type SourceAvailability = 'available' | 'unavailable';

const CONFIDENCE_RANK: Record<ConfidenceLevel, number> = { unknown: 0, low: 1, medium: 2, high: 3 };
const FRESHNESS_RANK: Record<Freshness, number> = { unknown: 0, stale: 1, fresh: 2 };
const GIT_FRESH_HOURS = 24;
const ACTIVITY_STALE_HOURS = 24 * 7;

export interface HandoffEvidence {
  field: string;
  source: string;
  availability: SourceAvailability;
  observedAt: string | null;
  confidence: ConfidenceLevel;
  detail: string;
}

export interface HandoffSnapshot {
  project: {
    name: string;
    path: string;
    repository: string | null;
    remoteUrl: string | null;
    githubRepository: string | null;
  };
  workingState: {
    branch: string | null;
    headSha: string | null;
    lastObservedCommit: string | null;
    dirty: boolean | null;
    staged: number | null;
    unstaged: number | null;
    untracked: number | null;
    upstream: string | null;
    ahead: number | null;
    behind: number | null;
    detached: boolean | null;
    worktreeCount: number | null;
    source: string;
  };
  recentActivity: {
    lastObservedAt: string | null;
    recentCommits: number;
    branchChanges: number;
    lastSessionAt: string | null;
    freshness: Freshness;
  };
  github: {
    availability: SourceAvailability;
    lastSyncAt: string | null;
    freshness: Freshness;
    openPullRequests: Array<{
      number: number; title: string; state: string; reviewDecision: string | null;
      failedChecks: number; pendingChecks: number; url: string | null;
      sourceBranch: string | null;
    }>;
    reviewsNeedingAttention: number;
    checksNeedingAttention: number;
  };
  continuation: {
    lastKnownState: string | null;
    outstanding: Array<{ kind: string; priority: string; title: string; detail: string; freshness: Freshness }>;
    openBranches: string[];
    /** Recommendations derived from observations; never executed automatically. */
    nextSteps: string[];
  };
  dataQuality: {
    git: string;
    github: string;
    sessions: string;
    previousHandoff: string;
    worktrees: string;
  };
  notes: string[];
}

export interface HandoffReport {
  id: string | null;
  project: ProjectMatch | null;
  resolution: { reason: string; ambiguous: boolean; matches: ProjectMatch[] };
  snapshot: HandoffSnapshot | null;
  evidence: HandoffEvidence[];
  confidence: ConfidenceLevel;
  freshness: Freshness;
  generatedAt: string;
  schemaVersion: number;
}

export interface HandoffOptions {
  now?: Date;
  /** Perform a fresh, read-only Git observation when the path exists. */
  collectFresh?: boolean;
  /** Injectable for tests and for environments without a Git executable. */
  probe?: (path: string) => Promise<RepositoryProbe>;
  /** Include the last persisted handoff as a provenance source. */
  includePrevious?: boolean;
}

function safe(value: string | null | undefined): string | null {
  return value === null || value === undefined ? null : redactSecrets(value);
}

function lower(values: ConfidenceLevel[]): ConfidenceLevel {
  if (values.length === 0) return 'unknown';
  return values.reduce((best, value) => (CONFIDENCE_RANK[value] < CONFIDENCE_RANK[best] ? value : best), 'high');
}

function lowestFreshness(values: Freshness[]): Freshness {
  if (values.length === 0) return 'unknown';
  return values.reduce((best, value) => (FRESHNESS_RANK[value] < FRESHNESS_RANK[best] ? value : best), 'fresh');
}

/**
 * Evidence quality model: an available, fresh, verified source is `high`;
 * an available but stale or inferred source is `medium`; a partial or partially
 * stale source is `low`; an unavailable source is `unknown`.
 */
export function classifyConfidence(
  availability: SourceAvailability,
  freshness: Freshness,
  association: 'verified' | 'inferred' | 'none' = 'verified',
): ConfidenceLevel {
  if (availability !== 'available') return 'unknown';
  if (freshness === 'fresh' && association === 'verified') return 'high';
  if (association === 'none') return 'low';
  return freshness === 'unknown' ? 'low' : 'medium';
}

/** Empty, unresolved handoff. Used for empty databases and ambiguous queries. */
export function emptyHandoff(context: ServiceContext, reason: string, matches: ProjectMatch[] = []): HandoffReport {
  return {
    id: null,
    project: null,
    resolution: { reason, ambiguous: matches.length > 1, matches },
    snapshot: null,
    evidence: [],
    confidence: 'unknown',
    freshness: 'unknown',
    generatedAt: context.now.toISOString(),
    schemaVersion: SCHEMA_VERSION,
  };
}

export async function buildHandoff(context: ServiceContext, query: string | undefined, options: HandoffOptions = {}): Promise<HandoffReport> {
  const now = options.now || context.now;
  const resolution = resolveProject(context, query);
  if (!resolution.selected) return emptyHandoff(context, resolution.reason, resolution.matches);

  const project = resolution.selected;
  if (isSuppressed(context.store, project.path)) {
    return emptyHandoff(context, 'Project is excluded or opted out of tracking; no handoff was generated.', resolution.matches);
  }
  const data = buildProjectContext(context, project);
  const repo = context.store.findRepositoryForPath(project.path);
  const evidence: HandoffEvidence[] = [];
  const notes: string[] = [];
  const generatedAt = now.toISOString();

  const addEvidence = (item: HandoffEvidence): void => { evidence.push(item); };

  // --- Identity -------------------------------------------------------------
  addEvidence({
    field: 'project.identity', source: 'project-metadata', availability: 'available',
    observedAt: data.identity.lastObservedActivity, confidence: 'high',
    detail: `Project ${project.name} at ${project.path} (${resolution.reason})`,
  });
  if (repo) {
    addEvidence({
      field: 'project.repository', source: 'local-git', availability: 'available',
      observedAt: null, confidence: 'high',
      detail: `Repository identity ${repo.fullName} matched by local path`,
    });
  } else {
    addEvidence({
      field: 'project.repository', source: 'local-git', availability: 'unavailable',
      observedAt: null, confidence: 'unknown',
      detail: 'No local repository identity was matched by path.',
    });
  }

  // --- Working state --------------------------------------------------------
  const worktreeCount = repo ? context.store.countWorktrees(repo.id) : null;
  const historicalStatus = repo
    ? (context.db.prepare(
        'SELECT * FROM git_status_observations WHERE repository_id = ? ORDER BY observed_at DESC LIMIT 1',
      ).get(repo.id) as Record<string, unknown> | undefined)
    : undefined;

  let probe: RepositoryProbe | null = null;
  let gitError: string | null = null;
  if (options.collectFresh !== false && (options.probe || existsSync(project.path))) {
    try {
      probe = options.probe
        ? await options.probe(project.path)
        : await new GitIntelClient().probe(project.path);
    } catch (error) {
      gitError = 'Fresh Git observation failed: ' + String(error);
    }
  } else if (!existsSync(project.path)) {
    gitError = 'Project directory no longer exists; fresh Git observation is unavailable.';
  } else {
    gitError = 'Fresh Git observation was not requested.';
  }

  const gitFreshness = classifyFreshness(probe?.observedAt ?? (historicalStatus?.observed_at as string | null) ?? null, now, GIT_FRESH_HOURS);
  const gitAvailability: SourceAvailability = probe ? 'available' : 'unavailable';
  addEvidence({
    field: 'workingState', source: probe ? 'local-git:fresh' : 'local-git:indexed',
    availability: gitAvailability, observedAt: probe?.observedAt ?? (historicalStatus?.observed_at as string | null) ?? null,
    confidence: classifyConfidence(gitAvailability, gitFreshness.freshness),
    detail: probe ? 'Read-only working-tree observation succeeded.' : (gitError || UNAVAILABLE),
  });

  const staged = probe ? probe.status.staged : historicalStatus ? Number(historicalStatus.staged_count || 0) : null;
  const unstaged = probe ? probe.status.unstaged : historicalStatus ? Number(historicalStatus.unstaged_count || 0) : null;
  const untracked = probe ? probe.status.untracked : historicalStatus ? Number(historicalStatus.untracked_count || 0) : null;
  const dirty = staged === null || unstaged === null || untracked === null ? null : staged + unstaged + untracked > 0;
  // A successful fresh probe is authoritative even when a field is null
  // (for example detached HEAD or a removed upstream). Indexed values are used
  // only when no fresh observation succeeded.
  const branch = probe ? probe.branch : data.git.branch;
  const headSha = probe ? probe.head : data.git.head;
  const upstream = probe
    ? probe.status.upstream
    : historicalStatus?.upstream ? String(historicalStatus.upstream) : null;
  const ahead = probe ? probe.status.ahead : historicalStatus ? Number(historicalStatus.ahead || 0) : null;
  const behind = probe ? probe.status.behind : historicalStatus ? Number(historicalStatus.behind || 0) : null;

  if (!upstream) {
    addEvidence({
      field: 'workingState.upstream', source: 'local-git', availability: 'unavailable',
      observedAt: null, confidence: 'unknown', detail: 'No upstream branch was observed.',
    });
  }

  // --- Recent activity ------------------------------------------------------
  const lastActivityAt = data.identity.lastObservedActivity;
  const activityFreshness = classifyFreshness(lastActivityAt, now, ACTIVITY_STALE_HOURS);
  const sessionAvailability: SourceAvailability = data.sessions.length > 0 ? 'available' : 'unavailable';
  const lastSessionAt = data.sessions[0]?.startedAt ?? null;
  addEvidence({
    field: 'recentActivity', source: 'session-history',
    availability: sessionAvailability, observedAt: lastSessionAt ?? lastActivityAt,
    confidence: classifyConfidence(sessionAvailability, activityFreshness.freshness),
    detail: sessionAvailability === 'available' ? `${data.sessions.length} observed session(s)` : 'No observed sessions for this project.',
  });
  const branchChanges = data.recentActivity.filter((event) => event.type === 'branch_observed').length;

  // --- GitHub context (only via verified local repository identity) ---------
  const syncMeta = context.store.getSyncMetadata('github_last_sync');
  const lastSyncAt = syncMeta?.value ?? null;
  const githubFreshness = classifyFreshness(lastSyncAt, now, 24);
  const githubAvailability: SourceAvailability = repo && lastSyncAt ? 'available' : 'unavailable';
  const prRows = repo
    ? context.db.prepare(
        `SELECT number, title, state, review_decision, failed_checks, pending_checks, url, source_branch
           FROM pull_requests WHERE repository_id = ? AND state = 'open'
          ORDER BY updated_at DESC LIMIT 50`,
      ).all(repo.id) as Array<Record<string, unknown>>
    : [];
  const openPullRequests = prRows.map((row) => ({
    number: Number(row.number),
    title: safe(String(row.title)) || UNAVAILABLE,
    state: String(row.state),
    reviewDecision: row.review_decision ? String(row.review_decision) : null,
    failedChecks: Number(row.failed_checks || 0),
    pendingChecks: Number(row.pending_checks || 0),
    url: row.url ? String(row.url) : null,
    sourceBranch: row.source_branch ? String(row.source_branch) : null,
  }));
  const reviewsNeedingAttention = openPullRequests.filter((pr) => pr.reviewDecision === 'CHANGES_REQUESTED').length;
  const checksNeedingAttention = openPullRequests.reduce((sum, pr) => sum + pr.failedChecks + pr.pendingChecks, 0);
  const githubDetail = !repo
    ? 'No local repository identity matched; pull requests are never associated by branch name alone.'
    : !lastSyncAt
      ? 'No GitHub synchronization timestamp recorded; GitHub data is unavailable, not empty.'
      : `Open pull requests matched by repository identity ${repo.fullName}.`;
  addEvidence({
    field: 'github.context', source: 'github-sync', availability: githubAvailability,
    observedAt: lastSyncAt, confidence: classifyConfidence(githubAvailability, githubFreshness.freshness),
    detail: githubDetail,
  });

  // --- Continuation context -------------------------------------------------
  const attention = buildAttention(context, { now });
  const matchedRepository = data.identity.repository;
  const outstanding = attention.items
    .filter((item) => {
      if (item.projectName === project.name) return true;
      // Never compare null repository names: an item without a repository is
      // not evidence that it belongs to this project.
      if (!item.repository || !matchedRepository) return false;
      // PR numbers are scoped to a repository; a number-only match across
      // repositories can import another project's failed checks.
      return false;
    })
    .slice(0, 30)
    .map((item: AttentionItem) => ({
      kind: item.kind, priority: item.priority, title: safe(item.title) || UNAVAILABLE,
      detail: safe(item.detail) || UNAVAILABLE, freshness: item.freshness,
    }));
  const openBranches = Array.from(new Set([
    ...(branch ? [safe(branch) || ''] : []),
    ...openPullRequests.map((pr) => pr.sourceBranch ? (safe(pr.sourceBranch) || '') : ''),
  ])).filter(Boolean).slice(0, 20);
  const branchPullRequests = branch
    ? openPullRequests.filter((pr) => pr.sourceBranch === branch)
    : [];
  const nextSteps: string[] = [];
  if (dirty === true) nextSteps.push('Inspect the uncommitted working-tree changes at the last observation (no file contents were collected).');
  if (branch && branchPullRequests.length > 0) {
    nextSteps.push(`Branch ${safe(branch) || UNAVAILABLE} has ${branchPullRequests.length} associated open pull request(s); review their current state.`);
  } else if (openPullRequests.length > 0) {
    nextSteps.push(`The matched repository ${safe(matchedRepository) || 'repository'} has ${openPullRequests.length} open pull request(s); review their current state.`);
  }
  if (reviewsNeedingAttention > 0) nextSteps.push('Review feedback with requested changes is available on the associated pull request(s).');
  if (checksNeedingAttention > 0) nextSteps.push('The latest synchronization reports failing or pending checks on associated pull requests.');
  if (!upstream && branch) nextSteps.push('No upstream branch was observed; verify local tracking before pushing.');
  if (activityFreshness.freshness === 'stale') nextSteps.push('This project has had no recorded activity within the freshness window; verify the current state.');
  if (gitAvailability === 'unavailable') nextSteps.push('Run `dejavu git status` to make a fresh read-only observation.');
  if (nextSteps.length === 0) nextSteps.push('No observation supports a specific next step; gather more activity with `dejavu init` or `dejavu sync`.');

  const previous = options.includePrevious === false
    ? null
    : context.store.getLatestHandoff(project.id);
  if (previous) {
    addEvidence({
      field: 'continuation.previousHandoff', source: 'previous-handoff', availability: 'available',
      observedAt: previous.observed_at ? String(previous.observed_at) : null, confidence: 'low',
      detail: 'A previously stored handoff exists and is used only as historical context.',
    });
  } else {
    addEvidence({
      field: 'continuation.previousHandoff', source: 'previous-handoff', availability: 'unavailable',
      observedAt: null, confidence: 'unknown', detail: 'No previously stored handoff for this project.',
    });
  }

  const snapshot: HandoffSnapshot = {
    project: {
      name: project.name,
      path: project.path,
      repository: data.identity.repository,
      remoteUrl: safe(data.identity.remoteUrl),
      githubRepository: repo && lastSyncAt ? repo.fullName : null,
    },
    workingState: {
      branch: safe(branch), headSha, lastObservedCommit: data.git.head,
      dirty, staged, unstaged, untracked, upstream: safe(upstream), ahead, behind,
      detached: probe ? probe.detached : null,
      worktreeCount,
      source: probe ? 'fresh-read-only-git' : 'indexed-git-observation',
    },
    recentActivity: {
      lastObservedAt: lastActivityAt,
      recentCommits: data.commits.length,
      branchChanges,
      lastSessionAt,
      freshness: activityFreshness.freshness,
    },
    github: {
      availability: githubAvailability, lastSyncAt, freshness: githubFreshness.freshness,
      openPullRequests, reviewsNeedingAttention, checksNeedingAttention,
    },
    continuation: {
      lastKnownState: safe(data.git.workingTreeStatus),
      outstanding,
      openBranches,
      nextSteps: nextSteps.map((step) => safe(step) || UNAVAILABLE),
    },
    dataQuality: {
      git: probe ? `Available (${gitFreshness.label})` : `Unavailable — ${gitError || UNAVAILABLE}`,
      github: githubAvailability === 'available' ? `Last synced ${lastSyncAt} (${githubFreshness.label})` : 'Unavailable — no verified synchronization data',
      sessions: sessionAvailability === 'available' ? 'Available' : 'Unavailable — no observed sessions',
      previousHandoff: previous ? 'Available (historical)' : 'Unavailable',
      worktrees: worktreeCount === null
        ? 'Unavailable — no repository identity matched'
        : `${worktreeCount} available worktree record(s) (run \`dejavu worktrees\` to refresh)`,
    },
    notes,
  };

  return {
    id: null,
    project,
    resolution: { reason: resolution.reason, ambiguous: resolution.ambiguous, matches: resolution.matches },
    snapshot,
    evidence,
    confidence: lower(evidence.map((item) => item.confidence)),
    freshness: lowestFreshness([gitFreshness.freshness, activityFreshness.freshness, githubFreshness.freshness]),
    generatedAt,
    schemaVersion: SCHEMA_VERSION,
  };
}

export interface StoredHandoff {
  id: string;
  createdAt: string;
  observedAt: string | null;
  projectId: string | null;
  repositoryId: string | null;
  snapshot: HandoffSnapshot | null;
  evidence: HandoffEvidence[];
  confidence: ConfidenceLevel;
  freshness: Freshness;
  schemaVersion: number;
}

function parseStored(row: Record<string, unknown> | null): StoredHandoff | null {
  if (!row) return null;
  try {
    const snapshot = JSON.parse(String(row.snapshot_json)) as HandoffSnapshot;
    const evidence = JSON.parse(String(row.evidence_json)) as HandoffEvidence[];
    // Validate required structure before returning a stored record: callers
    // such as the dashboard read `snapshot.project.name` directly.
    if (!snapshot || typeof snapshot !== 'object'
      || !snapshot.project || typeof snapshot.project.name !== 'string'
      || !snapshot.workingState || typeof snapshot.workingState !== 'object'
      || !snapshot.recentActivity || typeof snapshot.recentActivity.freshness !== 'string'
      || !snapshot.github || typeof snapshot.github !== 'object'
      || !snapshot.continuation || !Array.isArray(snapshot.continuation.nextSteps)
      || !snapshot.dataQuality || typeof snapshot.dataQuality !== 'object'
      || !Array.isArray(evidence)) return null;
    return {
      id: String(row.id),
      createdAt: String(row.created_at),
      observedAt: row.observed_at ? String(row.observed_at) : null,
      projectId: row.project_id ? String(row.project_id) : null,
      repositoryId: row.repository_id ? String(row.repository_id) : null,
      snapshot,
      evidence,
      confidence: String(row.confidence) as ConfidenceLevel,
      freshness: String(row.freshness) as Freshness,
      schemaVersion: Number(row.schema_version || 1),
    };
  } catch {
    // Old or corrupted snapshots are treated as missing, never as valid data.
    return null;
  }
}

export function getStoredHandoff(context: ServiceContext, projectId?: string): StoredHandoff | null {
  return parseStored(context.store.getLatestHandoff(projectId));
}

/** Persist a handoff atomically. Related records are references, not copies. */
export function persistHandoff(context: ServiceContext, report: HandoffReport): string {
  if (!report.project || !report.snapshot) throw new Error('Cannot persist an unresolved handoff.');
  const id = generateId('handoff');
  context.db.transaction(() => {
    context.store.insertHandoff({
      id,
      projectId: report.project!.id,
      repositoryId: context.store.findRepositoryForPath(report.project!.path)?.id ?? null,
      branch: report.snapshot!.workingState.branch,
      headSha: report.snapshot!.workingState.headSha,
      observedAt: report.snapshot!.recentActivity.lastObservedAt,
      createdAt: report.generatedAt,
      snapshotJson: JSON.stringify(report.snapshot),
      evidenceJson: JSON.stringify(report.evidence),
      confidence: report.confidence,
      freshness: report.freshness,
      schemaVersion: report.schemaVersion,
    });
  })();
  return id;
}

export function formatHandoff(report: HandoffReport): string {
  const lines: string[] = ['DEJAVU / CONTEXT HANDOFF'];
  if (!report.snapshot || !report.project) {
    lines.push('');
    lines.push(`  ${report.resolution.reason}`);
    for (const match of report.resolution.matches) lines.push(`  ${match.name}\t${match.path}`);
    lines.push('  No handoff was generated.');
    return lines.join('\n');
  }
  const s = report.snapshot;
  lines.push(`Generated: ${report.generatedAt}`);
  lines.push(`Resolution: ${report.resolution.reason}`);
  lines.push('');
  lines.push('PROJECT');
  lines.push(`  ${s.project.name}`);
  lines.push(`  Path:       ${s.project.path}`);
  lines.push(`  Repository: ${s.project.repository || UNAVAILABLE}`);
  lines.push(`  Remote:     ${s.project.remoteUrl || UNAVAILABLE}`);
  lines.push(`  GitHub:     ${s.project.githubRepository || UNAVAILABLE}`);
  lines.push('');
  lines.push('WORKING STATE');
  lines.push(`  Branch:       ${s.workingState.branch || UNAVAILABLE}`);
  lines.push(`  HEAD:         ${s.workingState.headSha || UNAVAILABLE}`);
  lines.push(`  Last commit:  ${s.workingState.lastObservedCommit || UNAVAILABLE}`);
  lines.push(`  Working tree: ${s.workingState.dirty === null ? UNAVAILABLE : s.workingState.dirty ? 'Changes detected' : 'Clean'}` +
    (s.workingState.dirty !== null ? ` (${s.workingState.staged} staged, ${s.workingState.unstaged} unstaged, ${s.workingState.untracked} untracked)` : ''));
  lines.push(`  Upstream:     ${s.workingState.upstream || 'none observed'}` +
    (s.workingState.upstream ? ` (ahead ${s.workingState.ahead ?? '?'}, behind ${s.workingState.behind ?? '?'})` : ''));
  lines.push(`  Worktrees:    ${s.workingState.worktreeCount === null ? UNAVAILABLE : s.workingState.worktreeCount + ' detected'}`);
  lines.push(`  Source:       ${s.workingState.source}`);
  lines.push('');
  lines.push('RECENT ACTIVITY');
  lines.push(`  Last observed:  ${s.recentActivity.lastObservedAt || UNAVAILABLE} (${s.recentActivity.freshness})`);
  lines.push(`  Recent commits: ${s.recentActivity.recentCommits}`);
  lines.push(`  Branch changes: ${s.recentActivity.branchChanges}`);
  lines.push(`  Last session:   ${s.recentActivity.lastSessionAt || UNAVAILABLE}`);
  lines.push('');
  lines.push('GITHUB');
  lines.push(`  Open pull requests:            ${s.github.availability === 'available' ? s.github.openPullRequests.length : UNAVAILABLE}`);
  lines.push(`  Reviews requiring attention:   ${s.github.availability === 'available' ? s.github.reviewsNeedingAttention : UNAVAILABLE}`);
  lines.push(`  Checks requiring attention:    ${s.github.availability === 'available' ? s.github.checksNeedingAttention : UNAVAILABLE}`);
  lines.push(`  Last synchronization:          ${s.github.lastSyncAt || 'never'}`);
  lines.push('');
  lines.push('CONTEXT');
  for (const item of s.continuation.outstanding.slice(0, 12)) lines.push(`  [${item.priority}] ${item.title} — ${item.detail}`);
  if (s.continuation.lastKnownState) lines.push(`  Last known state: ${s.continuation.lastKnownState}`);
  if (s.continuation.outstanding.length === 0) lines.push('  No outstanding signals from available data.');
  lines.push('');
  lines.push('POSSIBLE NEXT STEPS (recommendations based on observations)');
  for (const step of s.continuation.nextSteps) lines.push(`  - ${step}`);
  lines.push('');
  lines.push('DATA QUALITY');
  lines.push(`  Confidence:     ${report.confidence}`);
  lines.push(`  Freshness:      ${report.freshness}`);
  lines.push(`  Git:            ${s.dataQuality.git}`);
  lines.push(`  GitHub:         ${s.dataQuality.github}`);
  lines.push(`  Session history:${s.dataQuality.sessions}`);
  lines.push(`  Worktrees:      ${s.dataQuality.worktrees}`);
  lines.push('');
  lines.push('EVIDENCE');
  for (const item of report.evidence) {
    lines.push(`  ${item.field}: ${item.availability} · ${item.source} · ${item.confidence}${item.observedAt ? ' · ' + item.observedAt : ''}`);
    lines.push(`    ${item.detail}`);
  }
  lines.push('');
  lines.push('A fresh handoff may perform read-only Git observations (status, HEAD, remote). Recommendations are never executed.');
  return lines.join('\n');
}
