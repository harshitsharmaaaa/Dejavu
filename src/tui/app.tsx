import React, { useEffect, useState } from 'react';
import { Box, render, useApp, useInput, Text } from 'ink';
import { openDatabase } from '../core/db/database.js';
import { runMigrations } from '../core/db/migrations.js';
import { Store } from '../core/db/store.js';
import { formatLocalTimestamp } from '../core/time/time.js';

type View = 'overview' | 'projects' | 'git' | 'prs' | 'timeline' | 'settings';

interface DashboardData {
  projects: Array<{ name: string; path: string }>;
  branches: Array<{ branch: string }>;
  commits: Array<{ message: string; hash: string }>;
  prs: Array<{ number: number; title: string; state: string; failedChecks: number; reviewDecision: string | null }>;
  events: Array<{ occurred_at: string; type: string; branch: string | null; source: string }>;
  counts: { projects: number; commits: number; branches: number; prs: number; openPrs: number; mergedPrs: number };
}

const EMPTY_DATA: DashboardData = {
  projects: [], branches: [], commits: [], prs: [], events: [],
  counts: { projects: 0, commits: 0, branches: 0, prs: 0, openPrs: 0, mergedPrs: 0 },
};

function loadData(): DashboardData {
  try {
    const db = openDatabase();
    runMigrations(db);
    const store = new Store(db);
    const prs = store.listPullRequests();
    const events = store.listEvents({ limit: 10 });
    const data: DashboardData = {
      projects: store.listProjects().map((p) => ({ name: p.name, path: p.path })),
      branches: store.listBranches().map((b) => ({ branch: String(b.branch || '') })),
      commits: store.listCommits(undefined, 10).map((c) => ({ message: String(c.message || ''), hash: String(c.hash || '') })),
      prs: prs.slice(0, 20).map((p) => ({
        number: p.number, title: p.title, state: p.state,
        failedChecks: p.failedChecks, reviewDecision: p.reviewDecision,
      })),
      events: events.map((e) => ({
        occurred_at: String(e.occurred_at), type: String(e.type),
        branch: e.branch as string | null, source: String(e.source),
      })),
      counts: {
        projects: store.count('projects'),
        commits: store.count('commits'),
        branches: store.count('branch_observations'),
        prs: prs.length,
        openPrs: prs.filter((p) => p.state === 'open').length,
        mergedPrs: prs.filter((p) => p.state === 'merged').length,
      },
    };
    db.close();
    return data;
  } catch {
    return EMPTY_DATA;
  }
}

function Dashboard(): React.JSX.Element {
  const { exit } = useApp();
  const [view, setView] = useState<View>('overview');
  const [cursor, setCursor] = useState(0);
  const [data, setData] = useState<DashboardData>(EMPTY_DATA);

  useEffect(() => {
    setData(loadData());
  }, []);

  useInput((input, key) => {
    if (input === 'q' || key.escape) { exit(); return; }
    const views: Record<string, View> = {
      '1': 'overview', '2': 'projects', '3': 'git', '4': 'prs', '5': 'timeline', '6': 'settings',
      p: 'projects', g: 'git', r: 'prs', t: 'timeline', c: 'settings',
    };
    if (views[input.toLowerCase()]) { setView(views[input.toLowerCase()]); setCursor(0); return; }
    if (key.upArrow) setCursor((value) => Math.max(0, value - 1));
    if (key.downArrow) setCursor((value) => value + 1);
  });

  const rows: string[] = [];
  if (view === 'overview') {
    rows.push('PROJECTS     COMMITS     PULL REQUESTS');
    rows.push(String(data.counts.projects).padEnd(12) + String(data.counts.commits).padEnd(11) + String(data.counts.prs));
    rows.push('');
    rows.push('OPEN PRs     MERGED PRs  BRANCHES');
    rows.push(String(data.counts.openPrs).padEnd(12) + String(data.counts.mergedPrs).padEnd(11) + String(data.counts.branches));
    rows.push('');
    rows.push('RECENT DEVELOPMENT ACTIVITY');
    for (const event of data.events) {
      rows.push(formatLocalTimestamp(new Date(event.occurred_at)) + '  ' + event.type + '  ' + (event.branch || '') + '  [' + event.source + ']');
    }
  } else if (view === 'projects') {
    rows.push('PROJECT                                 PATH');
    for (const project of data.projects) rows.push(project.name.padEnd(36) + project.path);
  } else if (view === 'git') {
    rows.push('BRANCHES');
    for (const branch of data.branches) rows.push(branch.branch);
    rows.push('');
    rows.push('RECENT COMMITS');
    for (const commit of data.commits) rows.push(commit.hash.slice(0, 12) + '  ' + commit.message);
  } else if (view === 'prs') {
    rows.push('NUMBER   STATE    CHECKS       TITLE');
    for (const pr of data.prs) {
      rows.push(('#' + pr.number).padEnd(10) + pr.state.padEnd(9) + (pr.failedChecks > 0 ? 'FAILED' : 'ok').padEnd(13) + pr.title);
    }
  } else if (view === 'timeline') {
    rows.push('TIME                 TYPE                 BRANCH       SOURCE');
    for (const event of data.events) {
      rows.push(formatLocalTimestamp(new Date(event.occurred_at)).padEnd(22) + event.type.padEnd(20) + String(event.branch || '').padEnd(13) + event.source);
    }
  } else {
    rows.push('SETTINGS / STATUS');
    rows.push('Data is stored locally. Use `dejavu shell status` for tracking status.');
    rows.push('Use `dejavu export` and `dejavu purge` to control your data.');
  }

  const visible = rows.slice(0, 40);
  return (
    <Box flexDirection="column">
      <Text bold>DEJAVU</Text>
      <Text dimColor>DEVELOPER INTELLIGENCE</Text>
      <Text> </Text>
      <Text>Browse: [1] Overview [2] Projects [3] Git [4] PRs [5] Timeline [6] Settings</Text>
      <Text dimColor>Arrows: scroll | Q: quit</Text>
      <Text> </Text>
      {visible.map((line, index) => (
        <Text key={index} inverse={index === cursor + 5}>{line || ' '}</Text>
      ))}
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
