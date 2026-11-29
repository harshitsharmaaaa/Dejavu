import React from 'react';
import { Box, Text } from 'ink';
import { palette, glyphs, eventLabel, eventTone, toneColor } from '../theme.js';
import { Panel } from '../components/Panel.js';
import { SearchInput, type SearchInputProps } from '../components/SearchInput.js';
import { EmptyState } from '../components/Indicators.js';
import { localDateLabel, localTime, truncate } from '../lib/search.js';
import { TIMELINE_FILTERS, filterEvents } from '../lib/filters.js';
import { panelRows, viewportForCursor } from '../lib/layout.js';
import type { Layout } from '../lib/layout.js';
import type { DashboardSnapshot, EventRecord, TimelineFilter } from '../types.js';

export function Timeline({
  data,
  layout,
  cursor,
  timelineFilter,
  query,
  searchFocused,
}: {
  data: DashboardSnapshot;
  layout: Layout;
  cursor: number;
  timelineFilter: number;
  query: string;
  searchFocused: boolean;
}): React.JSX.Element {
  const width = layout.contentWidth;
  const inner = Math.max(20, width - 2);
  const filter: TimelineFilter = TIMELINE_FILTERS[timelineFilter] ?? 'all';
  const items = filterEvents(data.events, filter, query);
  const panelHeight = Math.max(5, layout.contentHeight - 12);
  const { start, end } = viewportForCursor(cursor, items.length, panelRows(panelHeight));
  const visible = items.slice(start, end);

  let currentDate = '';
  const lines: React.ReactNode[] = [];
  for (const [index, event] of visible.entries()) {
    const date = localDateLabel(event.occurredAt);
    if (date !== currentDate) {
      currentDate = date;
      lines.push(
        <Box key={'d' + index} flexDirection="row">
          <Text bold color={palette.primary}>{date}</Text>
          <Text color={palette.border}>{' ─'.repeat(Math.max(1, Math.floor((inner - date.length - 8) / 2)))}</Text>
        </Box>,
      );
    }
    const selected = start + index === cursor;
    const tone = eventTone(event.type);
    const project = event.repositoryName || event.projectName || event.source;
    lines.push(
      <Box key={'e' + index} flexDirection="row" backgroundColor={selected ? palette.panelElevated : undefined}>
        <Box width={9}><Text color={palette.textFaint}>{localTime(event.occurredAt)}</Text></Box>
        <Box width={2}><Text color={toneColor(tone)}>{glyphs.bullet}</Text></Box>
        <Box width={Math.max(12, Math.floor(inner * 0.20))}>
          <Text color={toneColor(tone)} wrap="truncate-end">{truncate(project, Math.max(12, Math.floor(inner * 0.20) - 1))}</Text>
        </Box>
        <Box flexGrow={1}>
          <Text color={selected ? palette.text : palette.secondary} wrap="truncate-end">
            {truncate(
              eventLabel(event.type)
              + (event.reviewState ? ' · ' + event.reviewState : '')
              + (event.prNumber ? ' · #' + event.prNumber : '')
              + (event.branch ? ' · ' + event.branch : ''),
              Math.max(12, inner - 32),
            )}
          </Text>
        </Box>
      </Box>,
    );
  }

  const searchProps: SearchInputProps = { query, focused: searchFocused, resultCount: items.length, width: Math.min(inner, 64) };

  return (
    <Box flexDirection="column" width={width} paddingX={1}>
      <Box flexDirection="row" justifyContent="space-between">
        <Text bold color={palette.text}>TIMELINE</Text>
        <Text color={palette.textMuted}>{items.length} event{items.length === 1 ? '' : 's'}</Text>
      </Box>
      <Text color={palette.textFaint} wrap="truncate-end">
        {truncate('Grouped by local date · timestamps use your local timezone', Math.max(10, inner - 14))}
      </Text>

      <Box flexDirection="row" gap={1} marginTop={1}>
        {TIMELINE_FILTERS.map((item) => (
          <Text key={item} color={item === filter ? palette.primary : palette.textFaint} bold={item === filter}>
            {item === filter ? '[' : ' '}{item.toUpperCase()}{item === filter ? ']' : ' '}
          </Text>
        ))}
        <Text color={palette.textFaint}>← → source</Text>
      </Box>

      <Box marginTop={1}><SearchInput {...searchProps} /></Box>

      <Box marginTop={1}>
        <Panel title="Activity stream" width={inner} height={panelHeight}>
          {items.length === 0 ? (
            <EmptyState
              text="No activity events"
              hint="Run `dejavu init` or `dejavu sync` to build the local activity index."
              width={inner - 4}
            />
          ) : (
            <Box flexDirection="column">{lines}</Box>
          )}
        </Panel>
      </Box>

      {items.length > 0 && (
        <Text color={palette.textFaint}>{truncate(`${start + 1}-${end} of ${items.length} · enter for event details`, inner)}</Text>
      )}
    </Box>
  );
}
