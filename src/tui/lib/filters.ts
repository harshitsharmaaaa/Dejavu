/** Pure filtering, sorting and pagination helpers used by every view. */

import type {
  BranchRecord,
  CheckStatus,
  CommandRecord,
  CommitRecord,
  DashboardSnapshot,
  EventRecord,
  FollowUpFilter,
  FollowUpRecord,
  PrFilter,
  ProjectRecord,
  PullRequestRecord,
  RepositoryRecord,
  ReviewStatus,
  TimelineFilter,
  ViewId,
} from '../types.js';

export const PR_FILTERS: PrFilter[] = ['all', 'open', 'merged', 'failed', 'review', 'pending', 'closed'];
export const FOLLOWUP_FILTERS: FollowUpFilter[] = ['action', 'replies', 'awaiting', 'resolved', 'all'];
export const TIMELINE_FILTERS: TimelineFilter[] = ['all', 'git', 'github', 'terminal', 'files'];
export const PR_SORTS: Array<'updated' | 'repository' | 'number' | 'status'> = ['updated', 'repository', 'number', 'status'];

const FIXTURE_PATTERN = /dejavu[-_ ]?(init[-_ ]?)?test|test[-_ ]?fixture/i;

/** Detect generated test repositories without ever deleting or hiding data permanently. */
export function isFixturePath(path: string): boolean {
  return FIXTURE_PATTERN.test(path);
}

export function isAdminCommand(command: string, cwd: string | null): boolean {
  const value = (command + ' ' + (cwd || '')).toLowerCase();
  return /\bdejavu\b|dejavu\.cmd|dejavu-terminal|dist[\\/]index\.js/i.test(value);
}

export function checkStatus(pr: PullRequestRecord): CheckStatus {
  if (pr.failedChecks > 0) return 'failed';
  if (pr.pendingChecks > 0) return 'pending';
  if (pr.checkCount > 0) return 'passed';
  return 'unknown';
}

export function reviewStatus(pr: PullRequestRecord): ReviewStatus {
  switch (pr.reviewDecision) {
    case 'APPROVED': return 'approved';
    case 'CHANGES_REQUESTED': return 'changes';
    case 'REVIEW_REQUIRED': return 'awaiting';
    default: return pr.reviewCount > 0 ? 'reviewed' : 'unknown';
  }
}

export function filterProjects(projects: ProjectRecord[], query: string): ProjectRecord[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return projects;
  return projects.filter((project) =>
    project.name.toLowerCase().includes(needle) ||
    project.path.toLowerCase().includes(needle) ||
    (project.repositoryFullName || '').toLowerCase().includes(needle) ||
    (project.currentBranch || '').toLowerCase().includes(needle));
}

export function filterPullRequests(
  prs: PullRequestRecord[],
  filter: PrFilter,
  query = '',
): PullRequestRecord[] {
  const needle = query.trim().toLowerCase();
  let result = prs.filter((pr) => {
    switch (filter) {
      case 'open': return pr.state === 'open';
      case 'merged': return pr.state === 'merged';
      case 'closed': return pr.state === 'closed';
      case 'failed': return checkStatus(pr) === 'failed';
      case 'review': return pr.state === 'open' && reviewStatus(pr) === 'changes';
      case 'pending': return checkStatus(pr) === 'pending';
      default: return true;
    }
  });
  if (needle) {
    result = result.filter((pr) =>
      pr.title.toLowerCase().includes(needle) ||
      pr.repositoryName.toLowerCase().includes(needle) ||
      String(pr.number).includes(needle) ||
      (pr.sourceBranch || '').toLowerCase().includes(needle) ||
      (pr.author || '').toLowerCase().includes(needle));
  }
  return result;
}

export function filterFollowUps(
  records: FollowUpRecord[],
  filter: FollowUpFilter,
  query = '',
): FollowUpRecord[] {
  const needle = query.trim().toLowerCase();
  let result = records.filter((record) => {
    switch (filter) {
      case 'action':
        return !record.snoozed && !record.dismissed
          && (record.status === 'action_required' || record.status === 'my_reply_pending'
            || record.status === 'reply_received' || record.status === 'needs_review');
      case 'replies':
        return record.status === 'reply_received' || record.status === 'my_reply_pending';
      case 'awaiting':
        return record.status === 'awaiting_response';
      case 'resolved':
        return record.status === 'resolved';
      default:
        return true;
    }
  });
  if (needle) {
    result = result.filter((record) =>
      record.repositoryName.toLowerCase().includes(needle) ||
      record.prTitle.toLowerCase().includes(needle) ||
      String(record.prNumber).includes(needle) ||
      (record.lastOtherAuthor || '').toLowerCase().includes(needle) ||
      record.reason.toLowerCase().includes(needle));
  }
  return result;
}

export function sortPullRequests(
  prs: PullRequestRecord[],
  key: 'updated' | 'repository' | 'number' | 'status',
  descending = true,
): PullRequestRecord[] {
  const value = (pr: PullRequestRecord): string | number => {
    switch (key) {
      case 'repository': return pr.repositoryName.toLowerCase();
      case 'number': return pr.number;
      case 'status': return checkStatus(pr) + reviewStatus(pr);
      default: return pr.updatedAt || '';
    }
  };
  const sorted = [...prs].sort((a, b) => {
    const av = value(a);
    const bv = value(b);
    if (av < bv) return -1;
    if (av > bv) return 1;
    return 0;
  });
  return descending ? sorted.reverse() : sorted;
}

export function filterEvents(events: EventRecord[], filter: TimelineFilter, query = ''): EventRecord[] {
  const needle = query.trim().toLowerCase();
  let result = events;
  if (filter !== 'all') {
    result = result.filter((event) => {
      if (filter === 'terminal') return event.source === 'terminal';
      if (filter === 'github') return event.source === 'github';
      if (filter === 'git') return event.source === 'git';
      return event.source === 'files' || event.type === 'file_change';
    });
  }
  if (needle) {
    result = result.filter((event) =>
      event.type.toLowerCase().includes(needle) ||
      (event.repositoryName || '').toLowerCase().includes(needle) ||
      (event.projectName || '').toLowerCase().includes(needle) ||
      (event.branch || '').toLowerCase().includes(needle));
  }
  return result;
}

export function developmentActivity(events: EventRecord[]): EventRecord[] {
  // Activity events come from collectors (git, github, terminal, files).
  // DEJAVU's own diagnostic commands live in terminal_commands and are
  // separated there instead, so no event needs to be discarded here.
  return events.filter((event) => event.source !== 'dejavu');
}

export function userCommands(commands: CommandRecord[]): CommandRecord[] {
  return commands.filter((command) => !command.isAdmin);
}

export function paginate<T>(items: T[], start: number, size: number): T[] {
  return items.slice(Math.max(0, start), Math.max(0, start) + Math.max(1, size));
}

export interface ViewItemCount {
  count: number;
}

/** Single source of truth for cursor bounds in the application shell. */
export function gitItems(
  data: DashboardSnapshot,
  tab: number,
  query = '',
): Array<CommitRecord | BranchRecord | RepositoryRecord> {
  const needle = query.trim().toLowerCase();
  const source = tab === 1 ? data.branches : tab === 2 ? data.repositories : data.commits;
  if (!needle) return source;
  return source.filter((item) => {
    if (tab === 1) {
      const branch = item as BranchRecord;
      return branch.branch.toLowerCase().includes(needle) || branch.repositoryName.toLowerCase().includes(needle);
    }
    if (tab === 2) {
      const repo = item as RepositoryRecord;
      return repo.fullName.toLowerCase().includes(needle) || repo.localPath.toLowerCase().includes(needle);
    }
    const commit = item as CommitRecord;
    return commit.message.toLowerCase().includes(needle)
      || commit.hash.toLowerCase().includes(needle)
      || commit.repositoryName.toLowerCase().includes(needle)
      || (commit.author || '').toLowerCase().includes(needle);
  });
}

export function projectItems(data: DashboardSnapshot, tab: number): ProjectRecord[] {
  if (tab === 1) {
    const week = Date.now() - 7 * 24 * 60 * 60 * 1000;
    return data.projects.filter((project) => project.lastActivityAt && new Date(project.lastActivityAt).getTime() >= week);
  }
  if (tab === 2) return data.projects.filter((project) => project.commitCount > 0);
  return data.projects;
}

export function itemCountForView(
  view: ViewId,
  data: DashboardSnapshot,
  filter: PrFilter | TimelineFilter = 'all',
  gitTab = 0,
  filterIndex = 0,
  query = '',
): number {
  switch (view) {
    case 'overview': return 0;
    case 'projects': return filterProjects(projectItems(data, filterIndex), query).length;
    case 'git': return gitItems(data, gitTab, query).length;
    case 'prs': return filterPullRequests(data.prs, filter as PrFilter, query).length;
    case 'followups': return filterFollowUps(data.followUps ?? [], FOLLOWUP_FILTERS[filterIndex] ?? 'action', query).length;
    case 'timeline': return filterEvents(data.events, filter as TimelineFilter, query).length;
    case 'search': return 0;
    case 'sessions': return query
      ? data.sessions.filter((session) => session.id.toLowerCase().includes(query.toLowerCase()) || session.shell.toLowerCase().includes(query.toLowerCase())).length
      : data.sessions.length;
    default: return 0;
  }
}

export function attentionCount(data: DashboardSnapshot): number {
  return data.attention.length;
}
