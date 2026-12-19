import React from 'react';
import { Box, Text } from 'ink';
import { palette, glyphs, toneColor, type Tone } from '../theme.js';
import { truncate, relativeTime } from '../lib/search.js';
import type { DashboardSnapshot, ViewId } from '../types.js';
import type { Layout } from '../lib/layout.js';

const SHORTCUTS: Partial<Record<ViewId, string>> = {
  overview: '[/] Search  [P] Pause  [R] Refresh',
  projects: '[↑↓] Select  [↵] Details  [/] Filter search',
  git: '[←→] Tabs  [↵] Details  [R] Refresh',
  prs: '[←→] Filters  [F] Cycle  [↵] Details',
  followups: '[←→] Groups  [↵] Thread  [R] Reply',
  timeline: '[←→] Source  [↵] Details  [PgUp/PgDn] Page',
  search: '[/] Focus input  [↵] Run  [Esc] Leave input',
  sessions: '[↑↓] Select  [↵] History',
  settings: '[P] Pause tracking (confirm)  [?] Help',
  diagnostics: '[R] Refresh  [?] Help',
};

export function StatusBar({
  width,
  layout,
  view,
  data,
}: {
  width: number;
  layout: Layout;
  view: ViewId;
  data: DashboardSnapshot;
}): React.JSX.Element {
  const trackingTone: Tone = !data.tracking.isEnabled ? 'muted' : data.tracking.isPaused ? 'warning' : 'success';
  const databaseTone: Tone = data.health.database === 'ok' ? 'success' : data.health.database === 'error' ? 'error' : 'muted';
  const shortcuts = SHORTCUTS[view] ?? '';
  const compact = layout.mode === 'minimal' || layout.mode === 'narrow';

  const status = compact
    ? `${!data.tracking.isEnabled ? 'OFF' : data.tracking.isPaused ? 'PAUSED' : 'ACTIVE'}  ${data.github.hasData ? (data.github.isStale ? 'GH STALE' : 'GH OK') : 'GH —'}  DB ${data.health.database}`
    : `LOCAL MODE  ● Tracking ${!data.tracking.isEnabled ? 'off' : data.tracking.isPaused ? 'paused' : 'active'}  ● GitHub ${!data.github.hasData ? 'no data' : data.github.isStale ? 'stale' : 'synced'}  ● Database ${data.health.database}`;
  const statusColor: Tone = databaseTone === 'error' ? 'error' : trackingTone === 'warning' ? 'warning' : 'secondary';

  return (
    <Box flexDirection="column" width={width} backgroundColor={palette.panel}>
      {layout.mode !== 'minimal' && (
        <Text color={palette.border}>{glyphs.horizontal.repeat(Math.max(1, width))}</Text>
      )}
      <Box flexDirection="row" justifyContent="space-between" width={width} paddingX={1}>
        <Text color={toneColor(statusColor)} wrap="truncate-end">
          {truncate(status, Math.max(20, width - (compact ? 20 : 50)))}
        </Text>
        {layout.mode === 'wide' && (
          <Text color={palette.textFaint}>last sync {relativeTime(data.github.lastSyncAt)}</Text>
        )}
        {!compact && <Text color={palette.textMuted}>{shortcuts}  [?] Help  [Q] Exit</Text>}
        {compact && <Text color={palette.textFaint}>? Help  Q Exit</Text>}
      </Box>
    </Box>
  );
}
