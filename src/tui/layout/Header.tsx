import React from 'react';
import { Box, Text } from 'ink';
import { palette, glyphs, toneColor } from '../theme.js';
import { VERSION } from '../../core/version.js';
import { NAV_ITEMS } from '../lib/navigation.js';
import { truncate, relativeTime } from '../lib/search.js';
import type { DashboardSnapshot, ViewId } from '../types.js';
import type { Layout } from '../lib/layout.js';

const VIEW_SUBTITLES: Record<ViewId, string> = {
  overview: 'Developer workspace',
  projects: 'Repository management',
  git: 'Cross-project Git activity',
  prs: 'Review and CI intelligence',
  followups: 'PR conversations needing you',
  timeline: 'Chronological activity',
  search: 'Local activity search',
  sessions: 'Terminal sessions',
  briefing: 'Developer intelligence briefing',
  attention: 'Prioritized attention signals',
  contributions: 'Observed contributions',
  privacy: 'Privacy audit',
  database: 'Database diagnostics',
  settings: 'Configuration and privacy',
  diagnostics: 'System integrity',
};

export function Header({
  width,
  layout,
  view,
  data,
  now,
}: {
  width: number;
  layout: Layout;
  view: ViewId;
  data: DashboardSnapshot;
  now: Date;
}): React.JSX.Element {
  const section = NAV_ITEMS.find((item) => item.id === view)?.label ?? 'Overview';
  const trackingTone = !data.tracking.isEnabled ? 'muted' : data.tracking.isPaused ? 'warning' : 'success';
  const trackingText = !data.tracking.isEnabled ? 'TRACKING OFF' : data.tracking.isPaused ? 'TRACKING PAUSED' : 'TRACKING ACTIVE';
  const githubTone = data.health.github === 'ok'
    ? 'success'
    : data.health.github === 'error'
      ? 'error'
      : data.health.github === 'warning'
        ? 'warning'
        : 'muted';
  const githubText = !data.github.hasData ? 'GITHUB NO DATA' : data.github.isStale ? 'GITHUB STALE' : 'GITHUB SYNCED';
  const clock = [now.getHours(), now.getMinutes()].map((part) => String(part).padStart(2, '0')).join(':');
  const compact = layout.mode === 'minimal' || layout.mode === 'narrow';

  return (
    <Box flexDirection="column" width={width} backgroundColor={palette.panel}>
      <Box flexDirection="row" justifyContent="space-between" width={width} paddingX={1}>
        <Text wrap="truncate-end">
          <Text bold color={palette.primary}>DEJAVU</Text>
          <Text color={palette.textFaint}> v{VERSION}</Text>
          {layout.mode === 'minimal' && <Text color={palette.text} bold> / {section.toUpperCase()}</Text>}
        </Text>
        {layout.mode === 'minimal' ? (
          <Text color={toneColor(trackingTone)}>{glyphs.dot} {data.tracking.isPaused ? 'PAUSED' : data.tracking.isEnabled ? 'ACTIVE' : 'OFF'}</Text>
        ) : (
          <Text color={palette.textFaint}>LOCAL DEVELOPER INTELLIGENCE</Text>
        )}
      </Box>
      {layout.mode !== 'minimal' && (
        <Box flexDirection="row" justifyContent="space-between" width={width} paddingX={1}>
          <Text wrap="truncate-end">
            <Text color={palette.text} bold>{truncate(section.toUpperCase(), 22)}</Text>
            {!compact && <Text color={palette.textMuted}> / {VIEW_SUBTITLES[view]}</Text>}
          </Text>
          <Text>
            <Text color={toneColor(trackingTone)}>{glyphs.dot} {trackingText}</Text>
            <Text color={palette.textFaint}>   </Text>
            <Text color={toneColor(githubTone)}>{glyphs.dot} {compact ? 'GH' : githubText}</Text>
            {!compact && <Text color={palette.textFaint}>   {clock}  {relativeTime(data.generatedAt)}</Text>}
          </Text>
        </Box>
      )}
      <Text color={palette.border}>{glyphs.horizontal.repeat(Math.max(1, width))}</Text>
    </Box>
  );
}
