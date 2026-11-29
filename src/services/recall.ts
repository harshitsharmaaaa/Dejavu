/**
 * Project recall: reconstruct the last known development context with strict
 * separation between historical observations, fresh observations, inferences
 * and unavailable information.
 */

import { existsSync } from 'fs';
import { spawnSync } from 'child_process';
import type { ServiceContext } from './context.js';
import { parseStatusPorcelain, type RepositoryProbe } from '../git/intel.js';
import { availableOr, INFERRED, NOT_OBSERVED, OBSERVED, UNAVAILABLE } from './provenance.js';
import { buildAttention, type AttentionItem } from './attention.js';
import { buildProjectContext, type ProjectMatch, resolveProject } from './projects.js';
import { buildResumeSuggestions, type ResumeSuggestions } from './resume.js';
import { inferredDurationFromCommands, observedDuration } from './time.js';

export interface RecallSession {
  id: string;
  startedAt: string;
  endedAt: string | null;
  duration: { kind: string; label: string };
  commands: Array<{ at: string; command: string; cwd: string | null }>;
  branch: string | null;
  commits: string[];
  files: string[];
}

export interface RecallReport {
  project: ProjectMatch;
  resolutionReason: string;
  identity: ReturnType<typeof buildProjectContext>['identity'];
  gitHistorical: ReturnType<typeof buildProjectContext>['git'];
  gitFresh: { observed: boolean; data: RepositoryProbe | null; reason: string };
  recentActivity: ReturnType<typeof buildProjectContext>['recentActivity'];
  lastSession: RecallSession | null;
  outstanding: AttentionItem[];
  fileActivity: ReturnType<typeof buildProjectContext>['fileActivity'];
  resume: ResumeSuggestions;
  sections: {
    historical: string[];
    fresh: string[];
    inferred: string[];
    unavailable: string[];
  };
  generatedAt: string;
}

export interface RecallOptions {
  collectFresh?: boolean;
  now?: Date;
}

export function buildRecall(context: ServiceContext, query: string | undefined, options: RecallOptions = {}): RecallReport {
  const resolution = resolveProject(context, query);
  if (!resolution.selected) {
    // Callers render the ambiguity list before invoking buildRecall. A missing
    // project is represented explicitly rather than silently substituted.
    const placeholder: ProjectMatch = {
      id: '', name: resolution.query || UNAVAILABLE, path: UNAVAILABLE,
      lastActivityAt: null, matchType: 'partial-name',
    };
    throw new Error(resolution.reason + (resolution.matches.length > 1 ? ` Matches: ${resolution.matches.map((m) => `${m.name} (${m.path})`).join(', ')}` : ''));
  }
  const project = resolution.selected;
  const data = buildProjectContext(context, project);
  const historical: string[] = [];
  const fresh: string[] = [];
  const inferred: string[] = [];
  const unavailable: string[] = [];

  historical.push(`Identity: ${data.identity.name} — ${data.identity.path}`);
  historical.push(`Repository: ${availableOr(data.identity.repository, UNAVAILABLE)}`);
  historical.push(`Remote: ${availableOr(data.identity.remoteUrl, UNAVAILABLE)}`);
  historical.push(`Last observed activity: ${availableOr(data.identity.lastObservedActivity, NOT_OBSERVED)}`);
  historical.push(`Last observed branch: ${availableOr(data.git.branch, NOT_OBSERVED)} (${data.git.branchSource})`);
  historical.push(`Last indexed commit: ${data.git.head ? data.git.head.slice(0, 10) : UNAVAILABLE}${data.git.commitMessage ? ' — ' + data.git.commitMessage : ''}`);
  historical.push(`Indexed commits: ${data.commits.length}; associated PRs: ${data.prs.length}; sessions: ${data.sessions.length}`);
  historical.push(`Recent activity events: ${data.recentActivity.length}`);

  let gitFresh: RecallReport['gitFresh'] = { observed: false, data: null, reason: 'Fresh collection was not requested or could not be performed.' };
  if (options.collectFresh !== false && existsSync(project.path)) {
    try {
      const probe = syncProbe(project.path);
      gitFresh = { observed: true, data: probe, reason: 'Read-only Git observation succeeded.' };
      fresh.push(`Fresh branch: ${availableOr(probe.branch, 'detached or unavailable')}`);
      fresh.push(`Fresh HEAD: ${availableOr(probe.head, UNAVAILABLE)}`);
      fresh.push(`Fresh working tree: ${probe.status.staged} staged, ${probe.status.unstaged} unstaged, ${probe.status.untracked} untracked`);
      fresh.push(`Fresh tracking: ${probe.status.upstream || 'no upstream'} (ahead ${probe.status.ahead}, behind ${probe.status.behind})`);
    } catch (error) {
      gitFresh = { observed: false, data: null, reason: `Fresh Git observation failed: ${String(error)}` };
      unavailable.push(gitFresh.reason);
    }
  } else if (!existsSync(project.path)) {
    unavailable.push('Project directory no longer exists; fresh Git observation is unavailable.');
  }

  if (data.git.branch && gitFresh.data?.branch && data.git.branch !== gitFresh.data.branch) {
    inferred.push('The observed branch differs from the last indexed branch; treat the indexed branch as historical.');
  }
  inferred.push('Project associations use explicit repository/path identifiers and session working directories, never time proximity.');
  inferred.push(data.fileActivity.coverageNote);

  if (!data.identity.repository) unavailable.push('Repository association: not observed.');
  if (!data.identity.remoteUrl) unavailable.push('Remote URL: not observed.');
  if (!data.git.head) unavailable.push('Last commit: not indexed.');
  if (data.fileActivity.count === 0) unavailable.push('File activity: no events recorded (monitoring may be disabled).');
  if (!data.sessions.length) unavailable.push('Sessions: no observed sessions for this project.');

  // Last session reconstruction from observed session ids and events.
  let lastSession: RecallSession | null = null;
  if (data.sessions.length > 0) {
    const session = data.sessions[0];
    const commands = context.store.listCommands(session.id, 50).map((row) => ({
      at: String(row.executed_at), command: String(row.command), cwd: row.cwd ? String(row.cwd) : null,
    }));
    const sessionEvents = context.store.listEvents({ sessionId: session.id, projectId: project.id, limit: 100 });
    const duration = session.endedAt
      ? observedDuration(session.startedAt, session.endedAt)
      : inferredDurationFromCommands(session.startedAt, commands[0]?.at);
    lastSession = {
      id: session.id,
      startedAt: session.startedAt,
      endedAt: session.endedAt,
      duration: { kind: duration.kind, label: duration.label },
      commands,
      branch: data.git.branch,
      commits: sessionEvents.filter((event) => event.commit_id).map((event) => String(event.commit_id)),
      files: context.store.listFileEvents(project.id, 50)
        .filter((row) => row.session_id === session.id)
        .map((row) => String(row.path)),
    };
  }

  const attention = buildAttention(context, { now: options.now || context.now });
  const outstanding = attention.items.filter((item) =>
    item.projectName === project.name ||
    item.repository === data.identity.repository ||
    (item.repository && data.prs.some((pr) => pr.url && item.prNumber === pr.number)),
  ).slice(0, 30);

  const prUrl = data.prs.find((pr) => pr.url)?.url ?? null;
  const resume = buildResumeSuggestions(context, project, {
    repositoryUrl: data.identity.remoteUrl,
    prUrl,
    branch: gitFresh.data?.branch || data.git.branch,
  });

  return {
    project,
    resolutionReason: resolution.reason,
    identity: data.identity,
    gitHistorical: data.git,
    gitFresh,
    recentActivity: data.recentActivity,
    lastSession,
    outstanding,
    fileActivity: data.fileActivity,
    resume,
    sections: { historical, fresh, inferred, unavailable },
    generatedAt: (options.now || context.now).toISOString(),
  };
}

/**
 * Bounded synchronous read-only probe. Uses spawnSync with an explicit
 * argument array and timeout; no shell interpolation of the repository path.
 */
function gitSync(args: string[], cwd?: string): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf-8', timeout: 8000, windowsHide: true });
  if (result.error || result.status !== 0) throw result.error || new Error(String(result.stderr || 'git failed'));
  return result.stdout || '';
}

function syncProbe(repoPath: string): RepositoryProbe {
  const status = parseStatusPorcelain(gitSync(['status', '--porcelain=v1', '-b', '--untracked-files=normal'], repoPath));
  const head = gitSync(['rev-parse', 'HEAD'], repoPath).trim() || null;
  let remote: string | null = null;
  try { remote = gitSync(['remote', 'get-url', 'origin'], repoPath).trim() || null; } catch { /* no remote */ }
  return { branch: status.branch, detached: status.detached, head, remote, status, observedAt: new Date().toISOString() };
}
