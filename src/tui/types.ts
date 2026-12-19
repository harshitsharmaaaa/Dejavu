/** Shared domain types for the DEJAVU terminal application. */

import type { FollowUpStatus } from '../github/conversations.js';
export type { FollowUpStatus };

export type ViewId =
  | 'overview'
  | 'projects'
  | 'git'
  | 'prs'
  | 'followups'
  | 'timeline'
  | 'search'
  | 'sessions'
  | 'briefing'
  | 'attention'
  | 'contributions'
  | 'privacy'
  | 'database'
  | 'settings'
  | 'diagnostics';

export type PrFilter = 'all' | 'open' | 'merged' | 'failed' | 'review' | 'pending' | 'closed';
export type FollowUpFilter = 'action' | 'replies' | 'awaiting' | 'resolved' | 'all';
export type GitTab = 'commits' | 'branches' | 'repositories';
export type TimelineFilter = 'all' | 'git' | 'github' | 'terminal' | 'files';
export type HealthState = 'ok' | 'warning' | 'error' | 'unknown';

export interface ProjectRecord {
  id: string;
  name: string;
  path: string;
  lastActivityAt: string | null;
  repositoryId: string | null;
  repositoryFullName: string | null;
  remoteUrl: string | null;
  defaultBranch: string | null;
  currentBranch: string | null;
  commitCount: number;
  openPrCount: number;
  isFixture: boolean;
}

export interface RepositoryRecord {
  id: string;
  fullName: string;
  localPath: string;
  remoteUrl: string | null;
  defaultBranch: string | null;
  updatedAt: string | null;
  commitCount: number;
  branchCount: number;
  openPrCount: number;
  isFixture: boolean;
}

export interface CommitRecord {
  id: string;
  repositoryId: string;
  repositoryName: string;
  hash: string;
  message: string;
  author: string | null;
  committedAt: string;
}

export interface BranchRecord {
  id: string;
  repositoryId: string;
  repositoryName: string;
  branch: string;
  firstSeenAt: string;
  lastSeenAt: string;
  isCurrent: boolean;
}

export interface PullRequestRecord {
  id: string;
  repositoryId: string;
  repositoryName: string;
  number: number;
  title: string;
  state: string;
  author: string | null;
  sourceBranch: string | null;
  targetBranch: string | null;
  url: string | null;
  updatedAt: string | null;
  createdAt: string | null;
  mergedAt: string | null;
  reviewDecision: string | null;
  failedChecks: number;
  pendingChecks: number;
  checkCount: number;
  reviewCount: number;
  lastSyncAt: string | null;
}

export interface FollowUpRecord {
  key: string;
  kind: 'issue' | 'thread';
  repositoryName: string;
  prNumber: number;
  prTitle: string;
  prState: string;
  prUrl: string | null;
  status: FollowUpStatus;
  reason: string;
  latestActivityAt: string | null;
  lastOtherAuthor: string | null;
  lastOtherSnippet: string | null;
  threadResolved: boolean | null;
  threadOutdated: boolean;
  threadPath: string | null;
  participantCount: number;
  commentCount: number;
  isNew: boolean;
  snoozed: boolean;
  dismissed: boolean;
  /** Latest comment by someone else — the natural reply target, if any. */
  replyTargetGithubId: string | null;
  replyTargetKind: 'issue_comment' | 'review_comment' | 'review_body' | null;
  replyTargetAuthor: string | null;
  threadLines: string[];
}

export type CheckStatus = 'failed' | 'pending' | 'passed' | 'unknown';
export type ReviewStatus = 'changes' | 'approved' | 'awaiting' | 'reviewed' | 'unknown';

export interface EventRecord {
  id: string;
  type: string;
  occurredAt: string;
  projectId: string | null;
  projectName: string | null;
  repositoryId: string | null;
  repositoryName: string | null;
  branch: string | null;
  commitId: string | null;
  prId: string | null;
  sessionId: string | null;
  source: string;
  association: string;
  confidence: number;
  syncStatus: string;
  /** Review state from the authoritative reviews table (no schema change needed). */
  reviewState: string | null;
  /** Pull request number for attributable review/check events. */
  prNumber: string | null;
}

export interface SessionRecord {
  id: string;
  shell: string;
  startedAt: string;
  endedAt: string | null;
  commandCount: number;
  isActive: boolean;
}

export interface CommandRecord {
  id: string;
  sessionId: string;
  command: string;
  cwd: string | null;
  executedAt: string;
  exitStatus: number | null;
  source: string;
  isAdmin: boolean;
}

export interface AttentionItem {
  kind: 'failed-ci' | 'changes-requested' | 'awaiting-review' | 'pending-ci'
    | 'stale-sync' | 'git-sync-failure' | 'collector-failure' | 'database-warning' | 'stale-project';
  priority: 'critical' | 'needs-attention' | 'informational';
  prNumber: number | null;
  repositoryName: string;
  title: string;
  detail: string;
  freshnessLabel: string;
  evidence: string;
}

export interface DayBucket {
  date: string;
  label: string;
  count: number;
  commits: number;
}

export interface DashboardCounts {
  projects: number;
  fixtureProjects: number;
  repositories: number;
  commits: number;
  branches: number;
  prs: number;
  openPrs: number;
  mergedPrs: number;
  failedChecksPrs: number;
  reviewRequiredPrs: number;
  pendingChecksPrs: number;
  commands: number;
  sessions: number;
  events: number;
  reviews: number;
  checkRuns: number;
}

/** v0.4 context intelligence, loaded through services by queries.ts. */
export interface ContextIntelligence {
  handoff: {
    projectName: string;
    branch: string | null;
    generatedAt: string;
    confidence: string;
    freshness: string;
    nextSteps: string[];
  } | null;
  lifecycle: Record<string, { state: string; reason: string; confidence: string }>;
  worktreeCount: number;
  handoffCount: number;
  sync: { partial: boolean; lastSuccessAt: string | null; pending: number };
  exclusions: number;
}

export interface PlatformDiagnostics {
  os: string;
  osRelease: string;
  architecture: string;
  platformFamily: string;
  activeShell: string;
  shellLabel: string;
  shells: Array<{ name: string; available: boolean; active: boolean }>;
  shellIntegration: { enabled: boolean; paused: boolean; hooksInstalled: boolean; checkpointSource: string };
  collector: {
    checkpointSource: string;
    spoolPresent: boolean;
    hooksInstalled: boolean;
    backgroundInstalled: boolean;
    backgroundLoaded: boolean;
  };
  github: { cliAvailable: boolean; authenticated: boolean; lastSyncAt: string | null };
  permissions: {
    requiresRoot: boolean;
    requiresFullDiskAccess: boolean;
    dataDirectory: string;
  };
  lastSyncAt: string | null;
}

export interface DashboardSnapshot {
  generatedAt: string;
  dbPath: string;
  projects: ProjectRecord[];
  fixtures: ProjectRecord[];
  repositories: RepositoryRecord[];
  commits: CommitRecord[];
  branches: BranchRecord[];
  prs: PullRequestRecord[];
  followUps: FollowUpRecord[];
  events: EventRecord[];
  sessions: SessionRecord[];
  commands: CommandRecord[];
  counts: DashboardCounts;
  activityByDay: DayBucket[];
  attention: AttentionItem[];
  tracking: { isEnabled: boolean; isPaused: boolean };
  github: {
    lastSyncAt: string | null;
    hasData: boolean;
    isStale: boolean;
    syncedPrs: number;
    syncedReviews: number;
    syncedChecks: number;
  };
  health: { database: HealthState; github: HealthState; tracking: HealthState };
  diagnostics: PlatformDiagnostics;
  context: ContextIntelligence;
}

export interface SearchResult {
  id: string;
  category: 'event' | 'command' | 'pull-request' | 'project' | 'commit'
    | 'session' | 'branch' | 'file' | 'review' | 'repository';
  timestamp: string | null;
  title: string;
  subtitle: string;
  context: string;
  isAdmin: boolean;
  projectName: string | null;
}

export interface DetailSection {
  label: string;
  value: string;
  tone?: 'default' | 'good' | 'warn' | 'bad' | 'muted';
}

export interface DetailData {
  title: string;
  subtitle: string;
  sections: DetailSection[];
  lines?: string[];
}
