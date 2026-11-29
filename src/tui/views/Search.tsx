import React from 'react';
import { Box, Text } from 'ink';
import { palette, toneColor, type Tone } from '../theme.js';
import { Panel } from '../components/Panel.js';
import { DataTable, type TableCell, type TableColumn } from '../components/DataTable.js';
import { SearchInput } from '../components/SearchInput.js';
import { EmptyState, LoadingState } from '../components/Indicators.js';
import { localTime, truncate, resultCategoryLabel } from '../lib/search.js';
import { panelRows, viewportForCursor } from '../lib/layout.js';
import type { Layout } from '../lib/layout.js';
import type { SearchResult } from '../types.js';

export type SearchStatus = 'idle' | 'loading' | 'error' | 'ready';

const CATEGORY_TONE: Record<SearchResult['category'], Tone> = {
  event: 'primary',
  command: 'secondary',
  'pull-request': 'warning',
  project: 'success',
  commit: 'success',
  session: 'secondary',
  branch: 'primary',
  file: 'muted',
  review: 'warning',
  repository: 'primary',
};

export function Search({
  layout,
  cursor,
  query,
  results,
  searchFocused,
  status,
}: {
  layout: Layout;
  cursor: number;
  query: string;
  results: SearchResult[];
  searchFocused: boolean;
  status: SearchStatus;
}): React.JSX.Element {
  const width = layout.contentWidth;
  const inner = Math.max(20, width - 2);
  const panelHeight = Math.max(5, layout.contentHeight - 11);
  const { start, end } = viewportForCursor(cursor, results.length, panelRows(panelHeight));
  const visible = results.slice(start, end);

  const tableWidth = inner - 4;
  const categoryWidth = 11;
  const timeWidth = 9;
  const contextWidth = Math.max(12, Math.floor(tableWidth * 0.24));
  const columns: TableColumn[] = layout.tableColumns >= 4
    ? [
        { key: 'category', label: 'Type', width: categoryWidth },
        { key: 'time', label: 'Time', width: timeWidth },
        { key: 'title', label: 'Result', width: Math.max(12, tableWidth - categoryWidth - timeWidth - contextWidth - 4) },
        { key: 'context', label: 'Context', width: contextWidth },
      ]
    : [
        { key: 'category', label: 'Type', width: categoryWidth },
        { key: 'title', label: 'Result', width: Math.max(12, tableWidth - categoryWidth - 2) },
      ];

  const rows: TableCell[][] = visible.map((result) => columns.length === 4
    ? [
        { text: resultCategoryLabel(result), tone: CATEGORY_TONE[result.category] },
        { text: result.timestamp ? localTime(result.timestamp) : '—', tone: 'muted' },
        { text: result.title, tone: result.isAdmin ? 'muted' : 'text' },
        { text: result.context + (result.isAdmin ? ' · DEJAVU' : ''), tone: result.isAdmin ? 'muted' : 'secondary' },
      ]
    : [
        { text: resultCategoryLabel(result), tone: CATEGORY_TONE[result.category] },
        { text: result.title + (result.isAdmin ? ' [DEJAVU]' : ''), tone: result.isAdmin ? 'muted' : 'text' },
      ]);

  return (
    <Box flexDirection="column" width={width} height={layout.contentHeight} paddingX={1} overflowY="hidden">
      <Box flexDirection="row" justifyContent="space-between">
        <Text bold color={palette.text}>SEARCH</Text>
        <Text color={palette.textMuted}>{results.length} result{results.length === 1 ? '' : 's'}</Text>
      </Box>
      <Text color={palette.textFaint}>Real SQLite activity store · no sample data</Text>

      <Box marginTop={1}>
        <SearchInput
          query={query}
          focused={searchFocused}
          resultCount={results.length}
          width={Math.min(inner, 80)}
        />
      </Box>

      <Box marginTop={1}>
        <Panel title="Results" width={inner} height={panelHeight}>
          {status === 'loading' ? (
            <LoadingState label="Searching local history" width={inner - 4} />
          ) : status === 'error' ? (
            <EmptyState text="Search unavailable" hint="The local database could not be read." width={inner - 4} />
          ) : !query.trim() ? (
            <EmptyState
              text="Type a query to search"
              hint="Searches events, commands, pull requests, projects and commits."
              width={inner - 4}
            />
          ) : results.length === 0 ? (
            <EmptyState text="No matches found" hint={`Nothing stored matches "${truncate(query, 36)}".`} width={inner - 4} />
          ) : (
            <DataTable columns={columns} rows={rows} width={inner - 4} selectedIndex={cursor} rowOffset={start} />
          )}
        </Panel>
      </Box>

      {results.length > 0 && (
        <Text color={palette.textFaint} wrap="truncate-end">
          {start + 1}-{end} of {results.length} · enter to inspect · results marked DEJAVU are administrative
        </Text>
      )}
    </Box>
  );
}
