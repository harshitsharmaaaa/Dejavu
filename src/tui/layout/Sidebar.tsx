import React from 'react';
import { Box, Text } from 'ink';
import { palette, glyphs, toneColor, type Tone } from '../theme.js';
import { NAV_ITEMS } from '../lib/navigation.js';
import type { SidebarMode } from '../lib/layout.js';
import type { DashboardSnapshot, ViewId } from '../types.js';

export function Sidebar({
  width,
  height,
  mode,
  view,
  data,
}: {
  width: number;
  height: number;
  mode: SidebarMode;
  view: ViewId;
  data: DashboardSnapshot;
}): React.JSX.Element | null {
  if (mode === 'hidden' || width <= 0) return null;
  const compact = mode === 'compact';
  const groups: Array<{ label: string; tone: Tone; items: typeof NAV_ITEMS }> = [
    { label: 'WORKSPACE', tone: 'primary', items: NAV_ITEMS.filter((item) => item.group === 'workspace') },
    { label: 'SYSTEM', tone: 'secondary', items: NAV_ITEMS.filter((item) => item.group === 'system') },
  ];

  const statusTone = (state: string): Tone =>
    state === 'ok' ? 'success' : state === 'warning' ? 'warning' : state === 'error' ? 'error' : 'muted';

  return (
    <Box
      width={width}
      height={height}
      flexDirection="column"
      backgroundColor={palette.panel}
      borderStyle="single"
      borderTop={false}
      borderLeft={false}
      borderBottom={false}
      borderColor={palette.border}
      paddingX={1}
      paddingY={1}
      overflowY="hidden"
    >
      {groups.map((group) => (
        <Box key={group.label} flexDirection="column">
          <Text color={palette.textFaint}>{group.label}</Text>
          {group.items.map((item) => {
            const active = item.id === view;
            const label = compact ? `${item.digit} ${item.short}` : `${item.digit}  ${item.label}`;
            return (
              <Box key={item.id} backgroundColor={active ? palette.panelElevated : undefined} paddingX={0}>
                <Text color={active ? palette.primary : palette.textMuted} bold={active} wrap="truncate-end">
                  {active ? glyphs.active + ' ' : '  '}{label}
                </Text>
              </Box>
            );
          })}
          <Text color={palette.border}> </Text>
        </Box>
      ))}

      {!compact && (
        <Box flexDirection="column">
          <Text color={palette.textFaint}>SYSTEM STATUS</Text>
          <Text color={toneColor(statusTone(data.health.tracking))}>
            {glyphs.dot} Tracking {data.tracking.isPaused ? 'paused' : data.tracking.isEnabled ? 'active' : 'off'}
          </Text>
          <Text color={toneColor(statusTone(data.health.github))}>
            {glyphs.dot} GitHub {data.github.hasData ? (data.github.isStale ? 'stale' : 'synced') : 'no data'}
          </Text>
          <Text color={toneColor(statusTone(data.health.database))}>
            {glyphs.dot} Database {data.health.database}
          </Text>
        </Box>
      )}
    </Box>
  );
}

/** Compact horizontal navigation used when the sidebar is hidden. */
export function MiniNav({ width, view }: { width: number; view: ViewId }): React.JSX.Element {
  const items = NAV_ITEMS.map((item) => `${item.digit}:${item.short}${item.id === view ? '*' : ''}`).join('  ');
  return (
    <Box width={width} backgroundColor={palette.panel} paddingX={1}>
      <Text color={palette.primary} wrap="truncate-end">{items}</Text>
    </Box>
  );
}
