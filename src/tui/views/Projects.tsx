import React from 'react';
import { Box, Text } from 'ink';
import { palette, toneColor } from '../theme.js';
import { Panel } from '../components/Panel.js';
import { DataTable, type TableCell, type TableColumn } from '../components/DataTable.js';
import { SearchInput, type SearchInputProps } from '../components/SearchInput.js';
import { EmptyState } from '../components/Indicators.js';
import { truncate, relativeTime } from '../lib/search.js';
import { filterProjects, projectItems } from '../lib/filters.js';
import { panelRows, viewportForCursor } from '../lib/layout.js';
import type { Layout } from '../lib/layout.js';
import type { DashboardSnapshot } from '../types.js';

const TABS = ['ALL', 'ACTIVE (7D)', 'WITH COMMITS'];

export function Projects({
  data,
  layout,
  cursor,
  filterIndex,
  query,
  searchFocused,
}: {
  data: DashboardSnapshot;
  layout: Layout;
  cursor: number;
  filterIndex: number;
  query: string;
  searchFocused: boolean;
}): React.JSX.Element {
  const width = layout.contentWidth;
  const inner = Math.max(20, width - 2);
  const items = filterProjects(projectItems(data, filterIndex), query);
  const panelHeight = Math.max(5, layout.contentHeight - 13);
  const { start, end } = viewportForCursor(cursor, items.length, panelRows(panelHeight));
  const visible = items.slice(start, end);

  const tableWidth = inner - 4;
  const projectWidth = Math.max(14, Math.floor(tableWidth * 0.27));
  const branchWidth = Math.max(16, Math.floor(tableWidth * 0.30));
  const timeWidth = 13;
  const commitWidth = 9;
  const columns: TableColumn[] = layout.tableColumns >= 4
    ? [
        { key: 'project', label: 'Project', width: projectWidth },
        { key: 'branch', label: 'Branch', width: branchWidth },
        { key: 'active', label: 'Last active', width: timeWidth },
        { key: 'commits', label: 'Commits', width: commitWidth, align: 'right' },
        { key: 'status', label: 'Status', width: Math.max(8, tableWidth - projectWidth - branchWidth - timeWidth - commitWidth - 5) },
      ]
    : [
        { key: 'project', label: 'Project', width: projectWidth },
        { key: 'branch', label: 'Branch', width: Math.max(12, tableWidth - projectWidth - 13 - 3) },
        { key: 'active', label: 'Active', width: 13 },
      ];

  const rows: TableCell[][] = visible.map((project) => {
    const lifecycleState = data.context.lifecycle[project.id]?.state;
    const status = [project.commitCount > 0 ? 'Indexed' : project.openPrCount > 0 ? 'PR only' : 'No local data', lifecycleState].filter(Boolean).join(' · ');
    const tone = lifecycleState === 'waiting' ? 'warning' : project.commitCount > 0 ? 'success' : project.openPrCount > 0 ? 'warning' : 'muted';
    return columns.length === 5
      ? [
          { text: project.name, tone: 'primary', bold: true },
          { text: project.currentBranch || project.defaultBranch || '—', tone: 'secondary' },
          { text: relativeTime(project.lastActivityAt), tone: 'muted' },
          { text: project.commitCount > 0 ? String(project.commitCount) : '—', tone },
          { text: status, tone },
        ]
      : [
          { text: project.name, tone: 'primary', bold: true },
          { text: project.currentBranch || project.defaultBranch || '—', tone: 'secondary' },
          { text: relativeTime(project.lastActivityAt), tone: 'muted' },
        ];
  });

  const searchProps: SearchInputProps = { query, focused: searchFocused, resultCount: items.length, width: Math.min(inner, 64) };

  return (
    <Box flexDirection="column" width={width} height={layout.contentHeight} paddingX={1} overflowY="hidden">
      <Box flexDirection="row" justifyContent="space-between">
        <Text bold color={palette.text}>PROJECTS</Text>
        <Text color={palette.textMuted}>{items.length} repositor{items.length === 1 ? 'y' : 'ies'}</Text>
      </Box>
      <Text color={palette.textFaint} wrap="truncate-end">
        {truncate(
          `Genuine projects only · ${Object.values(data.context.lifecycle).filter((item) => item.state === 'active').length} active · ${Object.values(data.context.lifecycle).filter((item) => item.state === 'waiting').length} waiting`,
          inner,
        )}
      </Text>

      <Box flexDirection="row" gap={1} marginTop={1}>
        {TABS.map((tab, index) => (
          <Text key={tab} color={index === filterIndex ? palette.primary : palette.textFaint} bold={index === filterIndex}>
            {index === filterIndex ? '[' : ' '}{tab}{index === filterIndex ? ']' : ' '}
          </Text>
        ))}
        <Text color={palette.textFaint}>← → tabs</Text>
      </Box>

      <Box marginTop={1}><SearchInput {...searchProps} /></Box>

      <Box marginTop={1}>
        <Panel title="Repository registry" width={inner} height={panelHeight}>
          {items.length === 0 ? (
            <EmptyState
              text="No genuine repositories found"
              hint={data.counts.fixtureProjects
                ? `${data.counts.fixtureProjects} generated test fixtures are excluded from this view.`
                : 'Run `dejavu init` to discover local Git repositories.'}
              width={inner - 4}
            />
          ) : (
            <DataTable
              columns={columns}
              rows={rows}
              width={inner - 4}
              selectedIndex={cursor}
              rowOffset={start}
              emptyText="No repositories match the current filter."
            />
          )}
        </Panel>
      </Box>

      {data.counts.fixtureProjects > 0 && (
        <Text color={palette.warning}>
          {truncate(`${data.counts.fixtureProjects} test-generated repositories detected and hidden · review in Diagnostics`, inner)}
        </Text>
      )}
      {items.length > 0 && (
        <Text color={palette.textFaint}>
          {items.length > 0 ? `${start + 1}-${end} of ${items.length}` : '0 results'} · enter to inspect · PgUp/PgDn to page
        </Text>
      )}
    </Box>
  );
}
