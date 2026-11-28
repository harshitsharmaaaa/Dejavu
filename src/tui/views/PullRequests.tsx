import React from 'react';
import { Box, Text } from 'ink';
import { palette, toneColor, type Tone } from '../theme.js';
import { Panel } from '../components/Panel.js';
import { DataTable, type TableCell, type TableColumn } from '../components/DataTable.js';
import { SearchInput, type SearchInputProps } from '../components/SearchInput.js';
import { EmptyState, StatusDot } from '../components/Indicators.js';
import { truncate, relativeTime } from '../lib/search.js';
import { PR_FILTERS, checkStatus, filterPullRequests, reviewStatus, sortPullRequests } from '../lib/filters.js';
import { panelRows, viewportForCursor } from '../lib/layout.js';
import type { Layout } from '../lib/layout.js';
import type { CheckStatus, DashboardSnapshot, PrFilter, ReviewStatus } from '../types.js';

const CI_LABEL: Record<CheckStatus, string> = {
  failed: 'FAILED', pending: 'PENDING', passed: 'PASSED', unknown: 'UNKNOWN',
};
const CI_TONE: Record<CheckStatus, Tone> = {
  failed: 'error', pending: 'warning', passed: 'success', unknown: 'muted',
};
const REVIEW_LABEL: Record<ReviewStatus, string> = {
  changes: 'CHANGES REQ', approved: 'APPROVED', awaiting: 'AWAITING',
  reviewed: 'REVIEWED', unknown: 'UNKNOWN',
};
const REVIEW_TONE: Record<ReviewStatus, Tone> = {
  changes: 'error', approved: 'success', awaiting: 'warning', reviewed: 'secondary', unknown: 'muted',
};

export function PullRequests({
  data,
  layout,
  cursor,
  filterIndex,
  sortIndex,
  query,
  searchFocused,
}: {
  data: DashboardSnapshot;
  layout: Layout;
  cursor: number;
  filterIndex: number;
  sortIndex: number;
  query: string;
  searchFocused: boolean;
}): React.JSX.Element {
  const width = layout.contentWidth;
  const inner = Math.max(20, width - 2);
  const filter: PrFilter = PR_FILTERS[filterIndex] ?? 'all';
  const items = sortPullRequests(filterPullRequests(data.prs, filter, query), sortPullRequestsSortKey(sortIndex));
  const panelHeight = Math.max(5, layout.contentHeight - 14);
  const { start, end } = viewportForCursor(cursor, items.length, panelRows(panelHeight));
  const visible = items.slice(start, end);

  const tableWidth = inner - 4;
  const repoWidth = Math.max(14, Math.floor(tableWidth * 0.20));
  const numberWidth = 8;
  const reviewWidth = 16;
  const ciWidth = 10;
  const timeWidth = 12;
  const titleWidth = Math.max(12, tableWidth - repoWidth - numberWidth - reviewWidth - ciWidth - timeWidth - 6);
  const columns: TableColumn[] = layout.tableColumns >= 4
    ? [
        { key: 'repo', label: 'Repository', width: repoWidth },
        { key: 'pr', label: 'PR', width: numberWidth },
        { key: 'title', label: 'Title', width: titleWidth },
        { key: 'review', label: 'Review', width: reviewWidth },
        { key: 'ci', label: 'CI', width: ciWidth },
        { key: 'updated', label: 'Updated', width: timeWidth },
      ]
    : [
        { key: 'repo', label: 'Repository', width: repoWidth },
        { key: 'pr', label: 'PR', width: numberWidth },
        { key: 'title', label: 'Title', width: Math.max(12, tableWidth - repoWidth - numberWidth - 3) },
      ];

  const rows: TableCell[][] = visible.map((pr) => {
    const ci = checkStatus(pr);
    const review = reviewStatus(pr);
    return columns.length === 6
      ? [
          { text: pr.repositoryName, tone: 'secondary' },
          { text: '#' + pr.number, tone: 'primary' },
          { text: pr.title, tone: 'text' },
          { text: REVIEW_LABEL[review], tone: REVIEW_TONE[review] },
          { text: CI_LABEL[ci], tone: CI_TONE[ci] },
          { text: relativeTime(pr.updatedAt), tone: 'muted' },
        ]
      : [
          { text: pr.repositoryName, tone: 'secondary' },
          { text: '#' + pr.number, tone: 'primary' },
          { text: pr.title + ' · ' + CI_LABEL[ci], tone: ci === 'failed' ? 'error' : 'text' },
        ];
  });

  const searchProps: SearchInputProps = { query, focused: searchFocused, resultCount: items.length, width: Math.min(inner, 64) };
  const tabs = layout.compact ? PR_FILTERS.slice(0, 5) : PR_FILTERS;

  return (
    <Box flexDirection="column" width={width} height={layout.contentHeight} paddingX={1} overflowY="hidden">
      <Box flexDirection="row" justifyContent="space-between">
        <Text bold color={palette.text}>PULL REQUESTS</Text>
        <Text color={palette.textMuted}>{items.length} of {data.counts.prs} pull requests</Text>
      </Box>
      <Text color={palette.textFaint}>Review and CI status are tracked separately · unknown is never shown as passing</Text>

      <Box flexDirection="row" gap={1} marginTop={1}>
        {tabs.map((tab) => (
          <Text key={tab} color={tab === filter ? palette.primary : palette.textFaint} bold={tab === filter}>
            {tab === filter ? '[' : ' '}{tab.toUpperCase()}{tab === filter ? ']' : ' '}
          </Text>
        ))}
        <Text color={palette.textFaint}>← → filter · S sort</Text>
      </Box>

      <Box marginTop={1}><SearchInput {...searchProps} /></Box>

      <Box marginTop={1}>
        <Panel title="Pull request register" width={inner} height={panelHeight}>
          {items.length === 0 ? (
            <EmptyState
              text="No pull requests found"
              hint={data.github.hasData ? 'Try another filter or search term.' : 'Run `dejavu sync --github` to import GitHub pull requests.'}
              width={inner - 4}
            />
          ) : (
            <DataTable columns={columns} rows={rows} width={inner - 4} selectedIndex={cursor} rowOffset={start} emptyText="No matching pull requests." />
          )}
        </Panel>
      </Box>

      <Box flexDirection="row" gap={2} marginTop={1}>
        <StatusDot tone="error" label={`${data.counts.failedChecksPrs} failed CI`} />
        <StatusDot tone="warning" label={`${data.counts.reviewRequiredPrs} awaiting review`} />
        <StatusDot tone="primary" label={`${data.counts.pendingChecksPrs} pending checks`} />
        {data.github.isStale && <Text color={palette.warning}>· sync {relativeTime(data.github.lastSyncAt)}</Text>}
      </Box>
      {items.length > 0 && (
        <Text color={palette.textFaint}>{truncate(`${start + 1}-${end} of ${items.length} · sort: ${sortName(sortIndex)} · enter for details`, inner)}</Text>
      )}
    </Box>
  );
}

function sortPullRequestsSortKey(index: number): 'updated' | 'repository' | 'number' | 'status' {
  return (['updated', 'repository', 'number', 'status'] as const)[index] ?? 'updated';
}

function sortName(index: number): string {
  return sortPullRequestsSortKey(index);
}
