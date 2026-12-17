import React from 'react';
import { Box, Text } from 'ink';
import { palette, toneColor } from '../theme.js';
import { Panel } from '../components/Panel.js';
import { DataTable, type TableCell, type TableColumn } from '../components/DataTable.js';
import { EmptyState } from '../components/Indicators.js';
import { localTime, relativeTime, truncate } from '../lib/search.js';
import { panelRows, viewportForCursor } from '../lib/layout.js';
import type { Layout } from '../lib/layout.js';
import type { DashboardSnapshot, SessionRecord } from '../types.js';

export function Sessions({
  data,
  layout,
  cursor,
  query,
}: {
  data: DashboardSnapshot;
  layout: Layout;
  cursor: number;
  query: string;
}): React.JSX.Element {
  const width = layout.contentWidth;
  const inner = Math.max(20, width - 2);
  const needle = query.trim().toLowerCase();
  const sessions: SessionRecord[] = needle
    ? data.sessions.filter((session) => session.id.toLowerCase().includes(needle) || session.shell.toLowerCase().includes(needle))
    : data.sessions;
  const detailHeight = Math.max(5, Math.min(8, layout.contentHeight - 15));
  const panelHeight = Math.max(5, layout.contentHeight - detailHeight - 5);
  const { start, end } = viewportForCursor(cursor, sessions.length, panelRows(panelHeight));
  const visible = sessions.slice(start, end);
  const selected = sessions[cursor];

  const tableWidth = inner - 4;
  const idWidth = Math.max(20, Math.floor(tableWidth * 0.32));
  const columns: TableColumn[] = [
    { key: 'id', label: 'Session ID', width: idWidth },
    { key: 'shell', label: 'Shell', width: 10 },
    { key: 'commands', label: 'Commands', width: 10 },
    { key: 'started', label: 'Started', width: 16 },
    { key: 'status', label: 'Status', width: Math.max(8, tableWidth - idWidth - 10 - 10 - 16 - 5) },
  ];
  const rows: TableCell[][] = visible.map((session) => [
    { text: session.id, tone: 'primary' },
    { text: session.shell, tone: 'secondary' },
    { text: String(session.commandCount), tone: 'text' },
    { text: relativeTime(session.startedAt), tone: 'muted' },
    { text: session.isActive ? 'ACTIVE' : 'ENDED', tone: session.isActive ? 'success' : 'muted' },
  ]);

  const sessionCommands = selected
    ? data.commands.filter((command) => command.sessionId === selected.id).slice(0, Math.max(2, detailHeight - 4))
    : [];
  return (
    <Box flexDirection="column" width={width} height={layout.contentHeight} paddingX={1} overflowY="hidden">
      <Box flexDirection="row" justifyContent="space-between">
        <Text bold color={palette.text}>SESSIONS</Text>
        <Text color={palette.textMuted}>{sessions.length} of {data.counts.sessions} sessions</Text>
      </Box>
      <Text color={palette.textFaint}>Terminal sessions recorded by the local tracking integration</Text>

      <Box marginTop={1}>
        <Panel title="Session registry" width={inner} height={panelHeight}>
          {sessions.length === 0 ? (
            <EmptyState text="No sessions recorded" hint={`Enable ${data.diagnostics.shellLabel} tracking with \`dejavu shell enable\`.`} width={inner - 4} />
          ) : (
            <DataTable columns={columns} rows={rows} width={inner - 4} selectedIndex={cursor} rowOffset={start} />
          )}
        </Panel>
      </Box>

      <Box marginTop={1}>
        <Panel title={selected ? `Activity · ${truncate(selected.id, 22)}` : 'Activity'} width={inner} height={detailHeight}>
          {!selected ? (
            <EmptyState text="Select a session to inspect its commands" width={inner - 4} />
          ) : sessionCommands.length === 0 ? (
            <EmptyState text="No commands recorded for this session" width={inner - 4} />
          ) : (
            <Box flexDirection="column">
              {sessionCommands.map((command) => (
                <Box key={command.id} flexDirection="row">
                  <Box width={9}><Text color={palette.textFaint}>{localTime(command.executedAt)}</Text></Box>
                  <Text color={command.isAdmin ? palette.textFaint : palette.secondary} wrap="truncate-end">
                    {command.command}{command.isAdmin ? '  [DEJAVU]' : ''}
                  </Text>
                </Box>
              ))}
            </Box>
          )}
        </Panel>
      </Box>

      {sessions.length > 0 && (
        <Text color={palette.textFaint} wrap="truncate-end">
          {start + 1}-{end} of {sessions.length} · status {selected ? toneColor(selected.isActive ? 'success' : 'muted') : ''}
          {selected ? (selected.isActive ? 'active' : 'ended') : ''} · enter for full detail
        </Text>
      )}
    </Box>
  );
}
