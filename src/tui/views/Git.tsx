import React from 'react';
import { Box, Text } from 'ink';
import { palette, glyphs, toneColor } from '../theme.js';
import { Panel } from '../components/Panel.js';
import { DataTable, type TableCell, type TableColumn } from '../components/DataTable.js';
import { SearchInput, type SearchInputProps } from '../components/SearchInput.js';
import { EmptyState } from '../components/Indicators.js';
import { truncate, localTime, relativeTime } from '../lib/search.js';
import { gitItems } from '../lib/filters.js';
import { panelRows, viewportForCursor } from '../lib/layout.js';
import type { Layout } from '../lib/layout.js';
import type { BranchRecord, CommitRecord, DashboardSnapshot, RepositoryRecord } from '../types.js';

const TABS = ['COMMITS', 'BRANCHES', 'REPOSITORIES'];

export function Git({
  data,
  layout,
  cursor,
  gitTab,
  query,
  searchFocused,
}: {
  data: DashboardSnapshot;
  layout: Layout;
  cursor: number;
  gitTab: number;
  query: string;
  searchFocused: boolean;
}): React.JSX.Element {
  const width = layout.contentWidth;
  const inner = Math.max(20, width - 2);
  const items = gitItems(data, gitTab, query);
  const panelHeight = Math.max(5, layout.contentHeight - 14);
  const { start, end } = viewportForCursor(cursor, items.length, panelRows(panelHeight));
  const visible = items.slice(start, end);

  let columns: TableColumn[];
  let rows: TableCell[][];
  let emptyText: string;

  const tableWidth = inner - 4;
  if (gitTab === 0) {
    const repoWidth = Math.max(16, Math.floor(tableWidth * 0.24));
    const shaWidth = 10;
    const dateWidth = 16;
    const authorWidth = Math.max(12, Math.floor(tableWidth * 0.16));
    columns = [
      { key: 'repo', label: 'Repository', width: repoWidth },
      { key: 'sha', label: 'SHA', width: shaWidth },
      { key: 'date', label: 'Committed', width: dateWidth },
      { key: 'author', label: 'Author', width: authorWidth },
      { key: 'message', label: 'Message', width: Math.max(12, tableWidth - repoWidth - shaWidth - dateWidth - authorWidth - 5) },
    ];
    rows = (visible as CommitRecord[]).map((commit) => [
      { text: commit.repositoryName, tone: 'secondary' },
      { text: commit.hash.slice(0, 8), tone: 'primary' },
      { text: localTime(commit.committedAt), tone: 'muted' },
      { text: commit.author || '—', tone: 'muted' },
      { text: commit.message, tone: 'text' },
    ]);
    emptyText = data.counts.commits === 0
      ? 'No commits indexed locally. Run `dejavu init` to index Git history.'
      : 'No commits match the current filter.';
  } else if (gitTab === 1) {
    const repoWidth = Math.max(16, Math.floor(tableWidth * 0.30));
    const branchWidth = Math.max(16, tableWidth - repoWidth - 10 - 14 - 4);
    columns = [
      { key: 'repo', label: 'Repository', width: repoWidth },
      { key: 'branch', label: 'Branch', width: branchWidth },
      { key: 'current', label: 'Current', width: 10 },
      { key: 'seen', label: 'Last seen', width: 14 },
    ];
    rows = (visible as BranchRecord[]).map((branch) => [
      { text: branch.repositoryName, tone: 'secondary' },
      { text: branch.branch, tone: branch.isCurrent ? 'primary' : 'text' },
      { text: branch.isCurrent ? 'YES' : '—', tone: branch.isCurrent ? 'success' : 'muted' },
      { text: relativeTime(branch.lastSeenAt), tone: 'muted' },
    ]);
    emptyText = 'No branch observations stored yet. Run `dejavu init` to index Git branches.';
  } else {
    const repoWidth = Math.max(20, Math.floor(tableWidth * 0.32));
    const pathWidth = Math.max(12, tableWidth - repoWidth - 9 - 10 - 16 - 5);
    columns = [
      { key: 'repo', label: 'Repository', width: repoWidth },
      { key: 'path', label: 'Local path', width: pathWidth },
      { key: 'commits', label: 'Commits', width: 9 },
      { key: 'branches', label: 'Branches', width: 10 },
      { key: 'default', label: 'Default', width: 16 },
    ];
    rows = (visible as RepositoryRecord[]).map((repo) => [
      { text: repo.fullName, tone: 'primary' },
      { text: repo.localPath, tone: 'muted' },
      { text: repo.commitCount > 0 ? String(repo.commitCount) : '—', tone: repo.commitCount > 0 ? 'success' : 'muted' },
      { text: repo.branchCount > 0 ? String(repo.branchCount) : '—', tone: 'secondary' },
      { text: repo.defaultBranch || '—', tone: 'muted' },
    ]);
    emptyText = 'No repositories indexed. Run `dejavu init` to discover local repositories.';
  }

  const searchProps: SearchInputProps = { query, focused: searchFocused, resultCount: items.length, width: Math.min(inner, 64) };

  return (
    <Box flexDirection="column" width={width} height={layout.contentHeight} paddingX={1} overflowY="hidden">
      <Box flexDirection="row" justifyContent="space-between">
        <Text bold color={palette.text}>GIT WORKSPACE</Text>
        <Text color={palette.textMuted}>
          {gitTab === 0 ? `${data.counts.commits} local commits indexed` : gitTab === 1 ? `${data.counts.branches} branches` : `${data.counts.repositories} repositories`}
        </Text>
      </Box>
      <Text color={palette.textFaint}>
        Local Git data only · {gitTab === 0 ? 'PR activity is shown separately in Pull Requests' : 'observed across discovered repositories'}
      </Text>

      <Box flexDirection="row" gap={1} marginTop={1}>
        {TABS.map((tab, index) => (
          <Text key={tab} color={index === gitTab ? palette.primary : palette.textFaint} bold={index === gitTab}>
            {index === gitTab ? '[' : ' '}{tab}{index === gitTab ? ']' : ' '}
          </Text>
        ))}
        <Text color={palette.textFaint}>← → tabs</Text>
      </Box>

      <Box marginTop={1}><SearchInput {...searchProps} /></Box>

      <Box marginTop={1}>
        <Panel title={TABS[gitTab]} width={inner} height={panelHeight}>
          {items.length === 0 ? (
            <EmptyState text="Nothing to display" hint={emptyText} width={inner - 4} />
          ) : (
            <DataTable columns={columns} rows={rows} width={inner - 4} selectedIndex={cursor} rowOffset={start} emptyText={emptyText} />
          )}
        </Panel>
      </Box>

      <Box flexDirection="row" gap={1} marginTop={1}>
        <Text color={toneColor(data.counts.commits > 0 ? 'success' : 'muted')}>
          {glyphs.dot} local commits
        </Text>
        <Text color={palette.textFaint}>{truncate('enter: details · pgup/pgdn: page', 40)}</Text>
        {items.length > 0 && <Text color={palette.textFaint}>{start + 1}-{end} of {items.length}</Text>}
      </Box>
    </Box>
  );
}
