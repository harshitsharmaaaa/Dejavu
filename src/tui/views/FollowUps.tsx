import React from 'react';
import { Box, Text } from 'ink';
import { palette, type Tone } from '../theme.js';
import { Panel } from '../components/Panel.js';
import { DataTable, type TableCell, type TableColumn } from '../components/DataTable.js';
import { SearchInput, type SearchInputProps } from '../components/SearchInput.js';
import { EmptyState, StatusDot } from '../components/Indicators.js';
import { truncate, relativeTime } from '../lib/search.js';
import { FOLLOWUP_FILTERS, filterFollowUps } from '../lib/filters.js';
import { panelRows, viewportForCursor, type Layout } from '../lib/layout.js';
import type { DashboardSnapshot, FollowUpRecord, FollowUpStatus } from '../types.js';

export interface ComposeState {
  stage: 'edit' | 'preview';
  text: string;
  targetLabel: string;
  busy: boolean;
  error: string | null;
}

const STATUS_LABEL: Record<FollowUpStatus, string> = {
  action_required: 'ACTION REQ',
  my_reply_pending: 'REPLY DUE',
  reply_received: 'REPLIED',
  needs_review: 'REVIEW?',
  awaiting_response: 'AWAITING',
  resolved: 'RESOLVED',
  stale: 'STALE',
};
const STATUS_TONE: Record<FollowUpStatus, Tone> = {
  action_required: 'error',
  my_reply_pending: 'error',
  reply_received: 'warning',
  needs_review: 'warning',
  awaiting_response: 'secondary',
  resolved: 'success',
  stale: 'muted',
};

const FILTER_LABEL: Record<string, string> = {
  action: 'Action required',
  replies: 'Replies received',
  awaiting: 'Awaiting response',
  resolved: 'Resolved',
  all: 'All conversations',
};

export function FollowUps({
  data,
  layout,
  cursor,
  filterIndex,
  query,
  searchFocused,
  compose,
}: {
  data: DashboardSnapshot;
  layout: Layout;
  cursor: number;
  filterIndex: number;
  query: string;
  searchFocused: boolean;
  compose: ComposeState | null;
}): React.JSX.Element {
  const width = layout.contentWidth;
  const inner = Math.max(20, width - 2);
  const filter = FOLLOWUP_FILTERS[filterIndex] ?? 'action';
  const items = filterFollowUps(data.followUps ?? [], filter, query);
  const actionable = (data.followUps ?? []).filter((record) => record.status === 'action_required' || record.status === 'my_reply_pending').length;
  const awaiting = (data.followUps ?? []).filter((record) => record.status === 'awaiting_response').length;
  const resolvedRecent = (data.followUps ?? []).filter((record) => record.status === 'resolved').length;
  const composeReserve = compose ? 7 : 0;
  const panelHeight = Math.max(4, layout.contentHeight - 15 - composeReserve);
  const { start, end } = viewportForCursor(cursor, items.length, panelRows(panelHeight));
  const visible = items.slice(start, end);

  const tableWidth = inner - 4;
  const repoWidth = Math.max(14, Math.floor(tableWidth * 0.22));
  const numberWidth = 8;
  const statusWidth = 12;
  const whoWidth = 16;
  const timeWidth = 12;
  const wide = layout.tableColumns >= 4;
  const columns: TableColumn[] = wide
    ? [
        { key: 'repo', label: 'Repository', width: repoWidth },
        { key: 'pr', label: 'PR', width: numberWidth },
        { key: 'status', label: 'Status', width: statusWidth },
        { key: 'latest', label: 'Latest', width: Math.max(10, tableWidth - repoWidth - numberWidth - statusWidth - whoWidth - timeWidth - 5) },
        { key: 'who', label: 'From', width: whoWidth },
        { key: 'updated', label: 'Activity', width: timeWidth },
      ]
    : [
        { key: 'repo', label: 'Repository', width: repoWidth },
        { key: 'pr', label: 'PR', width: numberWidth },
        { key: 'status', label: 'Status', width: Math.max(12, tableWidth - repoWidth - numberWidth - 3) },
      ];

  const rows: TableCell[][] = visible.map((record: FollowUpRecord) => {
    const label = `${STATUS_LABEL[record.status]}${record.isNew ? ' ●' : ''}${record.threadOutdated ? ' · outdated' : ''}${record.snoozed ? ' (snoozed)' : ''}`;
    const latest = record.lastOtherSnippet || record.reason;
    return wide
      ? [
          { text: record.repositoryName, tone: 'secondary' },
          { text: '#' + record.prNumber, tone: 'primary' },
          { text: label, tone: STATUS_TONE[record.status] },
          { text: latest, tone: 'text' },
          { text: record.lastOtherAuthor || '—', tone: 'muted' },
          { text: relativeTime(record.latestActivityAt), tone: 'muted' },
        ]
      : [
          { text: record.repositoryName, tone: 'secondary' },
          { text: '#' + record.prNumber, tone: 'primary' },
          { text: `${label} · ${record.lastOtherAuthor || ''}`, tone: STATUS_TONE[record.status] },
        ];
  });

  const searchProps: SearchInputProps = { query, focused: searchFocused, resultCount: items.length, width: Math.min(inner, 64) };
  const tabs = layout.compact ? FOLLOWUP_FILTERS.slice(0, 3) : FOLLOWUP_FILTERS;

  return (
    <Box flexDirection="column" width={width} height={layout.contentHeight} paddingX={1} overflowY="hidden">
      <Box flexDirection="row" justifyContent="space-between">
        <Text bold color={palette.text}>PR FOLLOW-UPS</Text>
        <Text color={palette.textMuted}>{items.length} conversation{items.length === 1 ? '' : 's'} · {(data.followUps ?? []).length} tracked</Text>
      </Box>
      <Text color={palette.textFaint}>Replies to your comments, mentions and unresolved threads · R replies · ⏎ opens the thread</Text>

      <Box flexDirection="row" gap={1} marginTop={1}>
        {tabs.map((tab) => (
          <Text key={tab} color={tab === filter ? palette.primary : palette.textFaint} bold={tab === filter}>
            {tab === filter ? '[' : ' '}{FILTER_LABEL[tab].toUpperCase()}{tab === filter ? ']' : ' '}
          </Text>
        ))}
        <Text color={palette.textFaint}>← → group</Text>
      </Box>

      <Box marginTop={1}><SearchInput {...searchProps} /></Box>

      <Box marginTop={1}>
        <Panel title="Conversation inbox" width={inner} height={panelHeight}>
          {items.length === 0 ? (
            <EmptyState
              text="No conversations in this group"
              hint={(data.followUps ?? []).length === 0
                ? 'Run `dejavu pr sync` to fetch your PR comments, replies and review threads.'
                : 'Try another group or search term.'}
              width={inner - 4}
            />
          ) : (
            <DataTable columns={columns} rows={rows} width={inner - 4} selectedIndex={cursor} rowOffset={start} emptyText="No matching conversations." />
          )}
        </Panel>
      </Box>

      {compose && (
        <Box flexDirection="column" marginTop={1} borderStyle="single" borderColor={palette.primary} paddingX={1} paddingY={0}>
          <Text bold color={palette.primary}>
            {compose.stage === 'edit' ? `REPLY — ${compose.targetLabel}` : 'PREVIEW REPLY'}
          </Text>
          {compose.stage === 'edit' ? (
            <>
              <Text color={palette.text}>{truncate(compose.text || '(empty — start typing)', inner - 4)}</Text>
              <Text color={palette.textFaint}>Enter preview · Esc cancel{compose.busy ? ' · posting…' : ''}</Text>
            </>
          ) : (
            <>
              <Text color={palette.text}>{truncate(compose.text, inner - 4)}</Text>
              <Text color={palette.textFaint}>{compose.busy ? 'Posting…' : 'Y post to GitHub · N back to editing · Esc cancel'}</Text>
            </>
          )}
          {compose.error && <Text color={palette.error}>{truncate(compose.error, inner - 4)}</Text>}
        </Box>
      )}

      <Box flexDirection="row" gap={2} marginTop={1}>
        <StatusDot tone="error" label={`${actionable} need action`} />
        <StatusDot tone="secondary" label={`${awaiting} awaiting others`} />
        <StatusDot tone="success" label={`${resolvedRecent} resolved`} />
        {data.github.isStale && <Text color={palette.warning}>· sync {relativeTime(data.github.lastSyncAt)}</Text>}
      </Box>
      {items.length > 0 && !compose && (
        <Text color={palette.textFaint}>{truncate(`${start + 1}-${end} of ${items.length} · ⏎ thread · R reply`, inner)}</Text>
      )}
    </Box>
  );
}
