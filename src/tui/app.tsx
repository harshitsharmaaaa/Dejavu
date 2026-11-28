import React, { useEffect, useState } from 'react';
import { Box, render, useApp, useInput, Text } from 'ink';
import { openDatabase } from '../core/db/database.js';
import { runMigrations } from '../core/db/migrations.js';
import { Store } from '../core/db/store.js';
import { formatLocalTimestamp } from '../core/time/time.js';
import { getShellStatus, pauseShellTracking, resumeShellTracking } from '../shell/powershell.js';
import { getDatabasePath } from '../core/paths/paths.js';

export type View = 'overview' | 'projects' | 'git' | 'prs' | 'timeline' | 'search' | 'sessions' | 'settings';

export interface DashboardData {
  projects: Array<{ id: string; name: string; path: string; last_activity_at: string | null }>;
  branches: Array<{ branch: string; last_seen_at: string }>;
  commits: Array<{ message: string; hash: string; author: string | null; committed_at: string }>;
  prs: Array<{
    number: number;
    title: string;
    state: string;
    failedChecks: number;
    pendingChecks: number;
    reviewDecision: string | null;
    author: string | null;
    sourceBranch: string | null;
    url: string | null;
    repositoryFullName: string;
  }>;
  events: Array<{ occurred_at: string; type: string; branch: string | null; source: string; project_id: string | null }>;
  sessions: Array<{ id: string; shell: string; started_at: string; ended_at: string | null; command_count: number }>;
  commands: Array<{ command: string; executed_at: string; exit_status: number | null; cwd: string | null }>;
  counts: {
    projects: number;
    commits: number;
    branches: number;
    prs: number;
    openPrs: number;
    mergedPrs: number;
    failedChecksPrs: number;
    awaitingReviewPrs: number;
    commands: number;
    sessions: number;
  };
  tracking: { isEnabled: boolean; isPaused: boolean };
  lastGitHubSync: string | null;
  dbPath: string;
}

const EMPTY_DATA: DashboardData = {
  projects: [],
  branches: [],
  commits: [],
  prs: [],
  events: [],
  sessions: [],
  commands: [],
  counts: {
    projects: 0,
    commits: 0,
    branches: 0,
    prs: 0,
    openPrs: 0,
    mergedPrs: 0,
    failedChecksPrs: 0,
    awaitingReviewPrs: 0,
    commands: 0,
    sessions: 0,
  },
  tracking: { isEnabled: false, isPaused: false },
  lastGitHubSync: null,
  dbPath: '',
};

export function loadData(): DashboardData {
  try {
    const db = openDatabase();
    runMigrations(db);
    const store = new Store(db);
    const prs = store.listPullRequests();
    const events = store.listEvents({ limit: 40 });
    const projects = store.listProjects();
    const branches = store.listBranches().map((b) => ({ branch: String(b.branch || ''), last_seen_at: String(b.last_seen_at || '') }));
    const commits = store.listCommits(undefined, 30).map((c) => ({
      message: String(c.message || ''),
      hash: String(c.hash || ''),
      author: (c.author as string) || null,
      committed_at: String(c.committed_at || ''),
    }));
    const sessions = store.listSessions(30).map((s) => ({
      id: String(s.id),
      shell: String(s.shell),
      started_at: String(s.started_at),
      ended_at: s.ended_at ? String(s.ended_at) : null,
      command_count: Number(s.command_count || 0),
    }));
    const commands = store.listCommands(undefined, 20).map((c) => ({
      command: String(c.command),
      executed_at: String(c.executed_at),
      exit_status: c.exit_status !== null ? Number(c.exit_status) : null,
      cwd: c.cwd ? String(c.cwd) : null,
    }));
    const shellStat = getShellStatus();
    const lastSyncMeta = store.getSyncMetadata('github_last_sync');

    const data: DashboardData = {
      projects,
      branches,
      commits,
      prs: prs.map((p) => ({
        number: p.number,
        title: p.title,
        state: p.state,
        failedChecks: p.failedChecks,
        pendingChecks: p.pendingChecks,
        reviewDecision: p.reviewDecision,
        author: p.author,
        sourceBranch: p.sourceBranch,
        url: p.url,
        repositoryFullName: p.repositoryFullName,
      })),
      events: events.map((e) => ({
        occurred_at: String(e.occurred_at),
        type: String(e.type),
        branch: e.branch as string | null,
        source: String(e.source),
        project_id: e.project_id as string | null,
      })),
      sessions,
      commands,
      counts: {
        projects: projects.length,
        commits: store.count('commits'),
        branches: branches.length,
        prs: prs.length,
        openPrs: prs.filter((p) => p.state === 'open').length,
        mergedPrs: prs.filter((p) => p.state === 'merged').length,
        failedChecksPrs: prs.filter((p) => p.failedChecks > 0).length,
        awaitingReviewPrs: prs.filter((p) => !p.reviewDecision || p.reviewDecision === 'REVIEW_REQUIRED').length,
        commands: store.count('terminal_commands'),
        sessions: sessions.length,
      },
      tracking: {
        isEnabled: shellStat.isEnabled,
        isPaused: shellStat.isPaused,
      },
      lastGitHubSync: lastSyncMeta ? lastSyncMeta.value : null,
      dbPath: getDatabasePath(),
    };
    db.close();
    return data;
  } catch {
    return EMPTY_DATA;
  }
}

export function Dashboard(): React.JSX.Element {
  const { exit } = useApp();
  const [view, setView] = useState<View>('overview');
  const [cursor, setCursor] = useState(0);
  const [data, setData] = useState<DashboardData>(EMPTY_DATA);
  const [detailItem, setDetailItem] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<Array<Record<string, unknown>>>([]);
  const [prFilter, setPrFilter] = useState<'all' | 'open' | 'failed' | 'merged'>('all');

  const refreshData = (): void => {
    setData(loadData());
  };

  useEffect(() => {
    refreshData();
  }, []);

  useInput((input, key) => {
    if (detailItem) {
      if (key.escape || input === 'q' || key.backspace) {
        setDetailItem(null);
      }
      return;
    }

    if (view === 'search') {
      if (key.escape) {
        setView('overview');
        return;
      }
      if (key.backspace) {
        const next = searchQuery.slice(0, -1);
        setSearchQuery(next);
        executeSearch(next);
        return;
      }
      if (key.return) {
        executeSearch(searchQuery);
        return;
      }
      if (input && input.length === 1 && !key.ctrl && !key.meta) {
        const next = searchQuery + input;
        setSearchQuery(next);
        executeSearch(next);
        return;
      }
    }

    if (input === 'q') {
      exit();
      return;
    }

    // Navigation hotkeys
    const nav: Record<string, View> = {
      '1': 'overview', '2': 'projects', '3': 'git', '4': 'prs',
      '5': 'timeline', '6': 'search', '7': 'sessions', '8': 'settings',
      o: 'overview', g: 'git', r: 'prs', t: 'timeline', s: 'search', e: 'sessions', c: 'settings',
    };

    if (nav[input.toLowerCase()]) {
      setView(nav[input.toLowerCase()]);
      setCursor(0);
      setDetailItem(null);
      return;
    }

    // Toggle pause with 'p' in settings or overview
    if (input.toLowerCase() === 'p') {
      if (data.tracking.isPaused) {
        resumeShellTracking();
      } else {
        pauseShellTracking();
      }
      refreshData();
      return;
    }

    // Cycle PR filter with 'f'
    if (input.toLowerCase() === 'f' && view === 'prs') {
      const filters: Array<'all' | 'open' | 'failed' | 'merged'> = ['all', 'open', 'failed', 'merged'];
      const nextIdx = (filters.indexOf(prFilter) + 1) % filters.length;
      setPrFilter(filters[nextIdx]);
      setCursor(0);
      return;
    }

    if (key.upArrow) setCursor((val) => Math.max(0, val - 1));
    if (key.downArrow) setCursor((val) => val + 1);
  });

  const executeSearch = (q: string): void => {
    if (!q.trim()) {
      setSearchResults([]);
      return;
    }
    try {
      const db = openDatabase();
      const store = new Store(db);
      const res = store.search(q);
      setSearchResults(res.slice(0, 30));
      db.close();
    } catch {
      setSearchResults([]);
    }
  };

  const rows: string[] = [];

  if (view === 'overview') {
    const trackingStr = data.tracking.isEnabled
      ? (data.tracking.isPaused ? 'PAUSED [press P to resume]' : 'ACTIVE [press P to pause]')
      : 'DISABLED (run `dejavu shell enable`)';

    rows.push('DEVELOPMENT STATUS & INTELLIGENCE');
    rows.push('  Tracking:       ' + trackingStr);
    rows.push('  Last Sync:      ' + (data.lastGitHubSync ? formatLocalTimestamp(new Date(data.lastGitHubSync)) : 'Not synchronized yet'));
    rows.push('');
    rows.push('METRICS OVERVIEW');
    rows.push('  Projects:       ' + String(data.counts.projects).padEnd(10) + 'Commits:      ' + String(data.counts.commits));
    rows.push('  Open PRs:       ' + String(data.counts.openPrs).padEnd(10) + 'Merged PRs:   ' + String(data.counts.mergedPrs));
    rows.push('  Failing Checks: ' + String(data.counts.failedChecksPrs).padEnd(10) + 'Review Req:   ' + String(data.counts.awaitingReviewPrs));
    rows.push('  Commands:       ' + String(data.counts.commands).padEnd(10) + 'Sessions:     ' + String(data.counts.sessions));
    rows.push('');
    rows.push('RECENT TERMINAL ACTIVITY');
    if (data.commands.length === 0) {
      rows.push('  No recent commands captured yet. Enable tracking to record activity.');
    } else {
      for (const cmd of data.commands.slice(0, 5)) {
        const exitStr = cmd.exit_status !== null ? `[exit: ${cmd.exit_status}]` : '';
        rows.push('  ' + formatLocalTimestamp(new Date(cmd.executed_at)) + '  ' + cmd.command.padEnd(36) + ' ' + exitStr);
      }
    }
    rows.push('');
    rows.push('RECENT EVENTS');
    for (const ev of data.events.slice(0, 6)) {
      rows.push('  ' + formatLocalTimestamp(new Date(ev.occurred_at)) + '  ' + ev.type.padEnd(18) + ' [' + ev.source + '] ' + (ev.branch || ''));
    }
  } else if (view === 'projects') {
    rows.push('DISCOVERED PROJECTS (' + data.projects.length + ')');
    rows.push('NAME                                PATH');
    for (const p of data.projects) {
      rows.push(p.name.padEnd(36) + p.path);
    }
    if (data.projects.length === 0) {
      rows.push('No projects discovered. Run `dejavu init` to scan your development roots.');
    }
  } else if (view === 'git') {
    rows.push('BRANCH OBSERVATIONS (' + data.branches.length + ')');
    for (const b of data.branches.slice(0, 10)) {
      rows.push('  ' + b.branch.padEnd(30) + ' seen ' + b.last_seen_at);
    }
    rows.push('');
    rows.push('RECENT COMMITS (' + data.commits.length + ')');
    for (const c of data.commits.slice(0, 15)) {
      rows.push('  ' + c.hash.slice(0, 10) + '  ' + formatLocalTimestamp(new Date(c.committed_at)).padEnd(22) + c.message);
    }
    if (data.commits.length === 0) {
      rows.push('No commits indexed yet.');
    }
  } else if (view === 'prs') {
    rows.push(`PULL REQUESTS [Filter: ${prFilter.toUpperCase()}] (Press 'f' to toggle)`);
    let filteredPrs = data.prs;
    if (prFilter === 'open') filteredPrs = data.prs.filter((p) => p.state === 'open');
    if (prFilter === 'failed') filteredPrs = data.prs.filter((p) => p.failedChecks > 0);
    if (prFilter === 'merged') filteredPrs = data.prs.filter((p) => p.state === 'merged');

    rows.push('NUMBER    STATE     CHECKS      REVIEW       TITLE');
    for (const pr of filteredPrs) {
      const checkStr = pr.failedChecks > 0 ? `FAILED (${pr.failedChecks})` : pr.pendingChecks > 0 ? 'PENDING' : 'PASSED';
      const revStr = pr.reviewDecision || 'NONE';
      rows.push(
        ('#' + pr.number).padEnd(10) +
        pr.state.padEnd(10) +
        checkStr.padEnd(12) +
        revStr.padEnd(13) +
        pr.title.slice(0, 40),
      );
    }
    if (filteredPrs.length === 0) {
      rows.push('No pull requests match the current filter.');
    }
  } else if (view === 'timeline') {
    rows.push('DEVELOPMENT TIMELINE (' + data.events.length + ' recent events)');
    rows.push('TIME                  TYPE                 SOURCE        DETAIL');
    for (const ev of data.events) {
      rows.push(
        formatLocalTimestamp(new Date(ev.occurred_at)).padEnd(22) +
        ev.type.padEnd(21) +
        ev.source.padEnd(14) +
        (ev.branch ? 'branch: ' + ev.branch : ''),
      );
    }
    if (data.events.length === 0) {
      rows.push('No activity events recorded yet. Run `dejavu init` or `dejavu sync`.');
    }
  } else if (view === 'search') {
    rows.push('SEARCH LOCAL DEVELOPMENT HISTORY');
    rows.push('Type query: ' + searchQuery + '_');
    rows.push('');
    rows.push('RESULTS (' + searchResults.length + '):');
    for (const res of searchResults) {
      rows.push(
        formatLocalTimestamp(new Date(String(res.occurred_at))).padEnd(22) +
        String(res.type).padEnd(18) +
        String(res.source).padEnd(12) +
        String(res.branch || res.pr_id || ''),
      );
    }
    if (searchQuery && searchResults.length === 0) {
      rows.push('No matching activity events found for: "' + searchQuery + '"');
    }
  } else if (view === 'sessions') {
    rows.push('TERMINAL SESSIONS (' + data.sessions.length + ')');
    rows.push('SESSION ID                       SHELL        COMMANDS    STARTED');
    for (const s of data.sessions) {
      rows.push(
        s.id.padEnd(33) +
        s.shell.padEnd(13) +
        String(s.command_count).padEnd(12) +
        formatLocalTimestamp(new Date(s.started_at)),
      );
    }
    if (data.sessions.length === 0) {
      rows.push('No terminal sessions captured yet.');
    }
  } else {
    // Settings
    rows.push('DEJAVU SETTINGS & PRIVACY CONTROLS');
    rows.push('');
    rows.push('  Continuous Tracking:  ' + (data.tracking.isEnabled ? 'ENABLED' : 'DISABLED'));
    rows.push('  State:                ' + (data.tracking.isPaused ? 'PAUSED' : 'ACTIVE') + ' [Press P to toggle]');
    rows.push('  Database Path:        ' + data.dbPath);
    rows.push('');
    rows.push('PRIVACY CONTROLS:');
    rows.push('  - All data is stored locally in SQLite with WAL journaling.');
    rows.push('  - No cloud telemetry, no code uploads, no secret capture.');
    rows.push('  - Run `dejavu export` to create a portable JSON snapshot.');
    rows.push('  - Run `dejavu purge --days <N>` or `dejavu purge` to delete history.');
    rows.push('  - Run `dejavu shell disable` to cleanly remove the PowerShell module.');
  }

  const visible = rows.slice(cursor, cursor + 25);

  return (
    <Box flexDirection="column" padding={1}>
      <Box flexDirection="row" justifyContent="space-between">
        <Text bold color="cyan">DEJAVU v0.2.0</Text>
        <Text dimColor>DEVELOPER ACTIVITY INTELLIGENCE</Text>
      </Box>
      <Text> </Text>
      <Text>
        [1] Overview  [2] Projects  [3] Git  [4] PRs  [5] Timeline  [6] Search  [7] Sessions  [8] Settings
      </Text>
      <Text dimColor>
        Keys: 1-8 Views | Up/Down: Scroll | P: Toggle Pause | Q: Exit
      </Text>
      <Text>─────────────────────────────────────────────────────────────────────────────</Text>
      {visible.map((line, idx) => (
        <Text key={idx} inverse={idx === 0 && view !== 'overview' && view !== 'settings'}>
          {line || ' '}
        </Text>
      ))}
      <Text>─────────────────────────────────────────────────────────────────────────────</Text>
    </Box>
  );
}

export function startDashboard(): void {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.log('DEJAVU dashboard requires an interactive terminal.');
    console.log('Run `dejavu` from Windows Terminal or an interactive PowerShell session.');
    return;
  }
  render(<Dashboard />, { stdout: process.stdout });
}
