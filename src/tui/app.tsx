import React, { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import { render, useApp, useInput, useWindowSize } from 'ink';
import { getPlatformAdapter } from '../platform/index.js';
import { loadSnapshot, refreshDiagnosticsProbe, searchStore } from './data/queries.js';
import { computeLayout, clampCursor } from './lib/layout.js';
import {
  initialNavigationState,
  keyInfo,
  navigationReducer,
  resolveKeyAction,
  type KeyInfo,
  type NavigationAction,
  type NavigationState,
} from './lib/navigation.js';
import {
  FOLLOWUP_FILTERS,
  PR_FILTERS,
  TIMELINE_FILTERS,
  checkStatus,
  filterEvents,
  filterFollowUps,
  filterProjects,
  filterPullRequests,
  gitItems,
  itemCountForView,
  projectItems,
  reviewStatus,
  sortPullRequests,
} from './lib/filters.js';
import { composeActionForKey, createCompose, reduceCompose, type ComposeDraft } from './lib/compose.js';
import { withServices } from '../services/context.js';
import { postConversationReply, postPrComment, resolvePrRef } from '../services/followups.js';
import { GhCliGitHubClient } from '../github/client.js';
import { localTime, relativeTime, truncate } from './lib/search.js';
import { AppShell } from './layout/AppShell.js';
import { Overview } from './views/Overview.js';
import { Projects } from './views/Projects.js';
import { Git } from './views/Git.js';
import { PullRequests } from './views/PullRequests.js';
import { FollowUps, type ComposeState } from './views/FollowUps.js';
import { Timeline } from './views/Timeline.js';
import { Search, type SearchStatus } from './views/Search.js';
import { Sessions } from './views/Sessions.js';
import { Settings } from './views/Settings.js';
import { Diagnostics } from './views/Diagnostics.js';
import { Briefing } from './views/Briefing.js';
import { Attention } from './views/Attention.js';
import { Contributions } from './views/Contributions.js';
import { Privacy } from './views/Privacy.js';
import { DatabaseView } from './views/Database.js';
import type {
  AttentionItem,
  BranchRecord,
  CommitRecord,
  DashboardSnapshot,
  DetailData,
  DetailSection,
  EventRecord,
  FollowUpRecord,
  ProjectRecord,
  PullRequestRecord,
  RepositoryRecord,
  SearchResult,
  SessionRecord,
  ViewId,
} from './types.js';

/** Backwards-compatible aliases for existing importers. */
export type View = ViewId;
export type DashboardData = DashboardSnapshot;
export const loadData = loadSnapshot;

const EMPTY_SNAPSHOT = (): DashboardSnapshot => loadSnapshot();

function attentionDetail(item: AttentionItem): DetailSection[] {
  return [
    { label: 'Kind', value: item.kind.replace(/-/g, ' '), tone: item.kind === 'failed-ci' ? 'bad' : 'warn' },
    { label: 'Repository', value: item.repositoryName },
    { label: 'Pull request', value: '#' + item.prNumber },
    { label: 'Signal', value: item.detail },
  ];
}

export function buildDetail(
  view: ViewId,
  cursor: number,
  data: DashboardSnapshot,
  results: SearchResult[],
  options: { filterIndex?: number; gitTab?: number; sortIndex?: number; query?: string } = {},
): DetailData | null {
  const filterIndex = options.filterIndex ?? 0;
  const gitTab = options.gitTab ?? 0;
  const sortIndex = options.sortIndex ?? 0;
  const query = options.query ?? '';

  if (view === 'projects') {
    const items = filterProjects(projectItems(data, filterIndex), query);
    const project = items[cursor];
    if (!project) return null;
    const sections: DetailSection[] = [
      { label: 'Project', value: project.name, tone: 'good' },
      { label: 'Path', value: project.path },
      { label: 'Repository', value: project.repositoryFullName || 'not linked', tone: project.repositoryFullName ? 'default' : 'warn' },
      { label: 'Remote', value: project.remoteUrl || 'not available', tone: project.remoteUrl ? 'default' : 'muted' },
      { label: 'Current branch', value: project.currentBranch || project.defaultBranch || 'unobserved' },
      { label: 'Local commits', value: project.commitCount > 0 ? String(project.commitCount) : 'none indexed', tone: project.commitCount > 0 ? 'good' : 'warn' },
      { label: 'Open PRs', value: String(project.openPrCount) },
      { label: 'Last activity', value: relativeTime(project.lastActivityAt) },
    ];
    const lines = data.commits
      .filter((commit) => commit.repositoryId === project.repositoryId)
      .slice(0, 8)
      .map((commit) => `${commit.hash.slice(0, 8)}  ${commit.message}`);
    return { title: project.name, subtitle: 'Repository details', sections, lines };
  }

  if (view === 'git') {
    const items = gitItems(data, gitTab, query);
    const item = items[cursor];
    if (gitTab === 1) {
      const branch = item as BranchRecord | undefined;
      if (!branch) return null;
      return {
        title: branch.branch,
        subtitle: 'Branch observation',
        sections: [
          { label: 'Repository', value: branch.repositoryName },
          { label: 'Current', value: branch.isCurrent ? 'yes' : 'no', tone: branch.isCurrent ? 'good' : 'muted' },
          { label: 'First seen', value: relativeTime(branch.firstSeenAt) },
          { label: 'Last seen', value: relativeTime(branch.lastSeenAt) },
        ],
      };
    }
    if (gitTab === 2) {
      const repo = item as RepositoryRecord | undefined;
      if (!repo) return null;
      return {
        title: repo.fullName,
        subtitle: 'Indexed repository',
        sections: [
          { label: 'Local path', value: repo.localPath },
          { label: 'Remote URL', value: repo.remoteUrl || 'not available', tone: repo.remoteUrl ? 'default' : 'muted' },
          { label: 'Default branch', value: repo.defaultBranch || 'unknown' },
          { label: 'Commits', value: repo.commitCount > 0 ? String(repo.commitCount) : 'none indexed', tone: repo.commitCount > 0 ? 'good' : 'warn' },
          { label: 'Branches', value: String(repo.branchCount) },
        ],
      };
    }
    const commit = item as CommitRecord | undefined;
    if (commit) {
      return {
        title: 'Commit ' + commit.hash.slice(0, 10),
        subtitle: 'Local Git index',
        sections: [
          { label: 'Repository', value: commit.repositoryName },
          { label: 'Author', value: commit.author || 'unknown', tone: commit.author ? 'default' : 'muted' },
          { label: 'Committed', value: relativeTime(commit.committedAt) },
          { label: 'Hash', value: commit.hash },
        ],
        lines: [commit.message],
      };
    }
    return null;
  }

  if (view === 'prs') {
    const sortKey = (['updated', 'repository', 'number', 'status'] as const)[sortIndex] ?? 'updated';
    const filter = PR_FILTERS[filterIndex] ?? 'all';
    const items = sortPullRequests(filterPullRequests(data.prs, filter, query), sortKey);
    const pr = items[cursor] as PullRequestRecord | undefined;
    if (!pr) return null;
    const ci = checkStatus(pr);
    const review = reviewStatus(pr);
    return {
      title: '#' + pr.number + ' ' + pr.title,
      subtitle: pr.repositoryName,
      sections: [
        { label: 'State', value: pr.state, tone: pr.state === 'merged' ? 'good' : 'warn' },
        { label: 'Repository', value: pr.repositoryName },
        { label: 'Author', value: pr.author || 'unknown', tone: pr.author ? 'default' : 'muted' },
        { label: 'Review', value: review, tone: review === 'changes' ? 'bad' : review === 'approved' ? 'good' : 'warn' },
        { label: 'Checks', value: ci + ` (${pr.failedChecks} failed, ${pr.pendingChecks} pending, ${pr.checkCount} recorded)`, tone: ci === 'failed' ? 'bad' : ci === 'pending' ? 'warn' : ci === 'unknown' ? 'muted' : 'good' },
        { label: 'Branches', value: (pr.sourceBranch || '?') + ' → ' + (pr.targetBranch || '?') },
        { label: 'URL', value: pr.url || 'not available', tone: pr.url ? 'default' : 'muted' },
        { label: 'Last sync', value: relativeTime(pr.lastSyncAt) },
      ],
      lines: [pr.title],
    };
  }

  if (view === 'timeline') {
    const filter = TIMELINE_FILTERS[filterIndex] ?? 'all';
    const event = filterEvents(data.events, filter, query)[cursor] as EventRecord | undefined;
    if (!event) return null;
    return {
      title: event.type.replace(/_/g, ' '),
      subtitle: event.repositoryName || event.projectName || event.source,
      sections: [
        { label: 'Occurred', value: localTime(event.occurredAt) + ' · ' + relativeTime(event.occurredAt) },
        { label: 'Source', value: event.source },
        { label: 'Project', value: event.projectName || 'not linked', tone: event.projectName ? 'default' : 'muted' },
        { label: 'Repository', value: event.repositoryName || 'not linked', tone: event.repositoryName ? 'default' : 'muted' },
        { label: 'Branch', value: event.branch || 'none', tone: event.branch ? 'default' : 'muted' },
        { label: 'PR', value: event.prNumber ? '#' + event.prNumber : event.prId ? '#' + String(event.prId) : 'none', tone: event.prNumber || event.prId ? 'default' : 'muted' },
        { label: 'Review state', value: event.reviewState || 'not a review event', tone: event.reviewState ? 'default' : 'muted' },
        { label: 'Confidence', value: String(event.confidence) },
        { label: 'Sync state', value: event.syncStatus, tone: event.syncStatus === 'fresh' ? 'good' : 'warn' },
      ],
    };
  }

  if (view === 'sessions') {
    const sessions = query
      ? data.sessions.filter((session) => session.id.toLowerCase().includes(query.toLowerCase()) || session.shell.toLowerCase().includes(query.toLowerCase()))
      : data.sessions;
    const session = sessions[cursor] as SessionRecord | undefined;
    if (!session) return null;
    const lines = data.commands
      .filter((command) => command.sessionId === session.id)
      .slice(0, 20)
      .map((command) => `${localTime(command.executedAt)}  ${command.command}${command.isAdmin ? '  [DEJAVU]' : ''}`);
    return {
      title: session.id,
      subtitle: 'Terminal session history',
      sections: [
        { label: 'Shell', value: session.shell },
        { label: 'Started', value: relativeTime(session.startedAt) },
        { label: 'Ended', value: session.endedAt ? relativeTime(session.endedAt) : 'active', tone: session.isActive ? 'good' : 'default' },
        { label: 'Commands', value: String(session.commandCount) },
      ],
      lines,
    };
  }

  if (view === 'search') {
    const result = results[cursor];
    if (!result) return null;
    return {
      title: result.title,
      subtitle: result.subtitle,
      sections: [
        { label: 'Category', value: result.category },
        { label: 'Timestamp', value: result.timestamp ? relativeTime(result.timestamp) : 'not time-bound', tone: result.timestamp ? 'default' : 'muted' },
        { label: 'Context', value: result.context || 'none', tone: result.context ? 'default' : 'muted' },
        { label: 'Project', value: result.projectName || 'not linked', tone: result.projectName ? 'default' : 'muted' },
        { label: 'Classification', value: result.isAdmin ? 'DEJAVU administrative' : 'development activity', tone: result.isAdmin ? 'warn' : 'good' },
      ],
      lines: [result.title, result.subtitle, result.context].filter(Boolean),
    };
  }

  if (view === 'followups') {
    const filter = FOLLOWUP_FILTERS[filterIndex] ?? 'action';
    const record = filterFollowUps(data.followUps ?? [], filter, query)[cursor] as FollowUpRecord | undefined;
    if (!record) return null;
    return {
      title: `${record.repositoryName} #${record.prNumber} — ${record.prTitle}`,
      subtitle: record.kind === 'thread' ? 'Review thread' : 'PR discussion',
      sections: [
        { label: 'Status', value: record.status.replace(/_/g, ' ').toUpperCase(), tone: record.status === 'action_required' || record.status === 'my_reply_pending' ? 'bad' : record.status === 'resolved' ? 'good' : 'warn' },
        { label: 'Reason', value: record.reason },
        { label: 'Pull request', value: `#${record.prNumber} (${record.prState})` },
        { label: 'URL', value: record.prUrl || 'not available', tone: record.prUrl ? 'default' : 'muted' },
        { label: 'Participants', value: String(record.participantCount) },
        { label: 'Last activity', value: relativeTime(record.latestActivityAt), tone: record.isNew ? 'warn' : 'default' },
        { label: 'Thread', value: record.kind === 'thread' ? `${record.threadPath || 'unknown path'} · resolved: ${record.threadResolved === null ? 'unknown' : String(record.threadResolved)}` : 'general discussion' },
        { label: 'Reply', value: record.replyTargetGithubId ? `in-thread to @${record.replyTargetAuthor || 'unknown'} (${record.replyTargetGithubId})` : 'new PR comment', tone: 'muted' },
      ],
      lines: record.threadLines.slice(0, 30),
    };
  }

  if (view === 'overview') {
    const item = data.attention[cursor];
    if (!item) return null;
    return { title: 'PR #' + item.prNumber, subtitle: item.repositoryName, sections: attentionDetail(item) };
  }

  return null;
}

export function Dashboard(): React.JSX.Element {
  const { exit } = useApp();
  const { columns, rows } = useWindowSize();
  const layout = useMemo(() => computeLayout(columns, rows), [columns, rows]);
  // When the sidebar is hidden, the compact nav strip consumes one row of the
  // workspace region. Views receive the height they can actually occupy.
  const viewLayout = useMemo(
    () => layout.sidebarMode === 'hidden'
      ? { ...layout, contentHeight: Math.max(4, layout.contentHeight - 1) }
      : layout,
    [layout],
  );
  const [nav, dispatch] = useReducer(navigationReducer, initialNavigationState);
  const [data, setData] = useState<DashboardSnapshot>(EMPTY_SNAPSHOT);
  const [loading, setLoading] = useState(true);
  const [refreshToken, setRefreshToken] = useState(0);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [searchStatus, setSearchStatus] = useState<SearchStatus>('idle');
  const [now, setNow] = useState(() => new Date());
  const [compose, setCompose] = useState<ComposeDraft | null>(null);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const load = (): void => {
      const snapshot = loadSnapshot();
      if (!cancelled) {
        setData(snapshot);
        setLoading(false);
      }
    };
    const timer = setTimeout(load, 0);
    // Process-based diagnostics are collected asynchronously and folded into
    // the next snapshot, keeping loadSnapshot() free of blocking probes.
    void refreshDiagnosticsProbe().then(() => {
      if (!cancelled) load();
    });
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [refreshToken]);

  useEffect(() => {
    if (nav.view !== 'search') return;
    const query = nav.query.trim();
    if (!query) {
      setResults([]);
      setSearchStatus('idle');
      return;
    }
    setSearchStatus('loading');
    const timer = setTimeout(() => {
      try {
        setResults(searchStore(query));
        setSearchStatus('ready');
      } catch {
        setResults([]);
        setSearchStatus('error');
      }
    }, 160);
    return () => clearTimeout(timer);
  }, [nav.view, nav.query, refreshToken]);

  const filter = nav.view === 'prs'
    ? PR_FILTERS[nav.filterIndex] ?? 'all'
    : nav.view === 'timeline'
      ? TIMELINE_FILTERS[nav.filterIndex] ?? 'all'
      : 'all';

  const count = useMemo(
    () => nav.view === 'search'
      ? results.length
      : itemCountForView(nav.view, data, filter, nav.filterIndex, nav.filterIndex, nav.query),
    [nav.view, nav.filterIndex, nav.query, filter, data, results.length],
  );
  const cursor = clampCursor(nav.cursor, count);

  useEffect(() => {
    if (nav.cursor !== cursor) dispatch({ type: 'set-cursor', value: cursor });
  }, [cursor, nav.cursor]);

  const detail = useMemo(
    () => nav.overlay === 'detail' ? buildDetail(nav.view, cursor, data, results, {
      filterIndex: nav.filterIndex,
      gitTab: nav.gitTab,
      sortIndex: nav.sortIndex,
      query: nav.query,
    }) : null,
    [nav.overlay, nav.view, cursor, data, results, nav.filterIndex, nav.gitTab, nav.sortIndex, nav.query],
  );

  const refresh = useCallback(() => setRefreshToken((token) => token + 1), []);

  const confirmPause = useCallback((confirmed: boolean) => {
    if (confirmed) {
      const integration = getPlatformAdapter().shellIntegration;
      if (data.tracking.isPaused) integration.resume();
      else integration.pause();
      refresh();
    }
    dispatch({ type: 'overlay', overlay: 'none' });
  }, [data.tracking.isPaused, refresh]);

  const postWithCompose = useCallback(async (draft: ComposeDraft): Promise<void> => {
    try {
      await withServices(async (context) => {
        const client = new GhCliGitHubClient();
        const record = draft.record;
        const target = record.replyTargetGithubId ? context.store.getPrComment(record.replyTargetGithubId) : null;
        if (target && record.replyTargetKind === 'review_comment') {
          await postConversationReply(context, client, target, draft.text);
        } else {
          const pr = resolvePrRef(context, `${record.repositoryName}#${record.prNumber}`);
          await postPrComment(context, client, pr, draft.text);
        }
      });
      setCompose((current) => (current ? reduceCompose(current, { type: 'post-success' }) : current));
      refresh();
    } catch (cause) {
      const message = `Post failed: ${String(cause).slice(0, 160)}`;
      setCompose((current) => (current ? reduceCompose(current, { type: 'post-failure', message }) : current));
    }
  }, [refresh]);

  useInput((input, key) => {
    // Reply composer owns the keyboard while open (typing, preview, confirm).
    // All transitions go through the pure compose reducer (lib/compose.ts).
    if (compose) {
      const action = composeActionForKey(input, key);
      if (!action) return;
      const next = reduceCompose(compose, action);
      setCompose(next);
      if (next?.busy && !compose.busy) void postWithCompose(next);
      return;
    }

    if (nav.view === 'followups' && nav.overlay === 'none' && input.toLowerCase() === 'r' && !key.ctrl && !key.meta) {
      const filter = FOLLOWUP_FILTERS[nav.filterIndex] ?? 'action';
      const record = filterFollowUps(data.followUps ?? [], filter, nav.query)[cursor] as FollowUpRecord | undefined;
      if (record) setCompose(createCompose(record));
      return;
    }

    if (nav.overlay === 'confirm-pause') {
      const value = input.toLowerCase();
      if (value === 'y') { confirmPause(true); return; }
      if (value === 'n') { confirmPause(false); return; }
    }

    const keyInfoValue: KeyInfo = keyInfo({
      upArrow: key.upArrow,
      downArrow: key.downArrow,
      leftArrow: key.leftArrow,
      rightArrow: key.rightArrow,
      pageUp: key.pageUp,
      pageDown: key.pageDown,
      home: key.home,
      end: key.end,
      tab: key.tab,
      backspace: key.backspace,
      return: key.return,
      escape: key.escape,
      ctrl: key.ctrl,
      meta: key.meta,
    });

    let action: NavigationAction | null = resolveKeyAction(input, keyInfoValue, nav);
    if (!action) return;

    // Values only the view layer knows are injected here so the pure
    // navigation reducer stays independent of the data model.
    if (action.type === 'page') action = { ...action, pageSize: layout.pageSize };
    if (action.type === 'end') action = { ...action, count };
    if (action.type === 'tab') {
      const tabCount = nav.view === 'followups'
        ? FOLLOWUP_FILTERS.length
        : nav.view === 'prs'
        ? PR_FILTERS.length
        : nav.view === 'timeline'
          ? TIMELINE_FILTERS.length
          : nav.view === 'git'
            ? 3
            : nav.view === 'projects'
              ? 3
              : 2;
      action = { ...action, count: tabCount };
    }

    if (action.type === 'quit') {
      exit();
      return;
    }
    if (action.type === 'refresh') {
      refresh();
      return;
    }
    dispatch(action);
  });

  const viewNode = renderView({
    view: nav.view,
    data,
    layout: viewLayout,
    cursor,
    nav,
    results,
    searchStatus,
    refreshToken,
    compose: compose ? { stage: compose.stage, text: compose.text, targetLabel: compose.targetLabel, busy: compose.busy, error: compose.error } : null,
  });

  return (
    <AppShell
      layout={layout}
      data={data}
      view={nav.view}
      now={now}
      overlay={nav.overlay}
      detail={detail}
      detailScroll={nav.detailScroll}
      loading={loading}
    >
      {viewNode}
    </AppShell>
  );
}

interface RenderViewArgs {
  view: ViewId;
  data: DashboardSnapshot;
  layout: ReturnType<typeof computeLayout>;
  cursor: number;
  nav: NavigationState;
  results: SearchResult[];
  searchStatus: SearchStatus;
  refreshToken: number;
  compose?: ComposeState | null;
}

function renderView({ view, data, layout, cursor, nav, results, searchStatus, refreshToken, compose = null }: RenderViewArgs): React.ReactNode {
  switch (view) {
    case 'overview':
      return <Overview data={data} layout={layout} />;
    case 'projects':
      return (
        <Projects
          data={data}
          layout={layout}
          cursor={cursor}
          filterIndex={nav.filterIndex}
          query={nav.query}
          searchFocused={nav.searchFocused}
        />
      );
    case 'git':
      return (
        <Git
          data={data}
          layout={layout}
          cursor={cursor}
          gitTab={nav.filterIndex}
          query={nav.query}
          searchFocused={nav.searchFocused}
        />
      );
    case 'prs':
      return (
        <PullRequests
          data={data}
          layout={layout}
          cursor={cursor}
          filterIndex={nav.filterIndex}
          sortIndex={nav.sortIndex}
          query={nav.query}
          searchFocused={nav.searchFocused}
        />
      );
    case 'followups':
      return (
        <FollowUps
          data={data}
          layout={layout}
          cursor={cursor}
          filterIndex={nav.filterIndex}
          query={nav.query}
          searchFocused={nav.searchFocused}
          compose={compose}
        />
      );
    case 'timeline':
      return (
        <Timeline
          data={data}
          layout={layout}
          cursor={cursor}
          timelineFilter={nav.filterIndex}
          query={nav.query}
          searchFocused={nav.searchFocused}
        />
      );
    case 'search':
      return (
        <Search
          layout={layout}
          cursor={cursor}
          query={nav.query}
          results={results}
          searchFocused={nav.searchFocused}
          status={searchStatus}
        />
      );
    case 'sessions':
      return <Sessions data={data} layout={layout} cursor={cursor} query={nav.query} />;
    case 'briefing':
      return <Briefing layout={layout} refreshToken={refreshToken} />;
    case 'attention':
      return <Attention layout={layout} refreshToken={refreshToken} />;
    case 'contributions':
      return <Contributions layout={layout} refreshToken={refreshToken} />;
    case 'privacy':
      return <Privacy layout={layout} refreshToken={refreshToken} />;
    case 'database':
      return <DatabaseView layout={layout} refreshToken={refreshToken} />;
    case 'settings':
      return <Settings data={data} layout={layout} />;
    case 'diagnostics':
      return <Diagnostics data={data} layout={layout} />;
    default:
      return null;
  }
}

export function startDashboard(): void {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    const snapshot = loadSnapshot();
    console.log('DEJAVU dashboard requires an interactive terminal.');
    console.log(process.platform === 'darwin'
      ? 'Run `dejavu` from Terminal.app, iTerm2 or any interactive Zsh/Bash/Fish session.'
      : 'Run `dejavu` from Windows Terminal or an interactive PowerShell session.');
    console.log('');
    if (snapshot.health.database === 'error') {
      console.error('Failed to load the DEJAVU database snapshot.');
      console.error('Run `dejavu doctor` or inspect database diagnostics before retrying.');
      process.exitCode = 1;
      return;
    }
    console.log(`Projects: ${snapshot.counts.projects}  Commits: ${snapshot.counts.commits}  PRs: ${snapshot.counts.prs}`);
    console.log(`Events: ${snapshot.counts.events}  Commands: ${snapshot.counts.commands}`);
    return;
  }

  const instance = render(<Dashboard />, {
    stdout: process.stdout,
    stdin: process.stdin,
    alternateScreen: true,
    incrementalRendering: true,
    exitOnCtrlC: true,
    patchConsole: true,
  });

  // Ink restores the alternate screen and cursor on unmount. This is a final
  // safety net for abnormal process exits; it is harmless after a clean exit.
  const restoreTerminal = (): void => {
    if (!process.stdout.isTTY) return;
    try {
      process.stdout.write('\x1b[?25h');
    } catch {
      // Stream already closed.
    }
  };
  process.once('exit', restoreTerminal);
  instance.waitUntilExit().finally(restoreTerminal);
}
