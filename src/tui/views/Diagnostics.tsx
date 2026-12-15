import React from 'react';
import { Box, Text } from 'ink';
import { palette, toneColor, type Tone } from '../theme.js';
import { Panel } from '../components/Panel.js';
import { Divider, StatusDot } from '../components/Indicators.js';
import { truncate, relativeTime } from '../lib/search.js';
import type { Layout } from '../lib/layout.js';
import type { DashboardSnapshot } from '../types.js';

function Row({ label, value, tone = 'secondary' }: { label: string; value: string; tone?: Tone }): React.JSX.Element {
  return (
    <Box flexDirection="row">
      <Box width={24}><Text color={palette.textFaint}>{truncate(label, 23)}</Text></Box>
      <Text color={toneColor(tone)} wrap="truncate-end">{value}</Text>
    </Box>
  );
}

/** Read-only integrity view. Never deletes or modifies stored records. */
export function Diagnostics({ data, layout }: { data: DashboardSnapshot; layout: Layout }): React.JSX.Element {
  const width = layout.contentWidth;
  const inner = Math.max(20, width - 2);
  // Fixed chrome: title, subtitle, marginTop, the two 1-row gaps between the
  // three panels, divider and footer.
  const chromeRows = 7;
  // A Panel renders one top-border row plus its body. The body height passed
  // here includes the Panel's own bottom border, so visible text rows are
  // height - 1. System health renders 8 rows => body 9; Data integrity renders
  // 5 rows => body 6.
  const systemBodyHeight = 9;
  const dataBodyHeight = 6;
  // Interpretation has up to 3 visible text rows when PRs exist but the local
  // commit index is empty: body height 4 includes its bottom border.
  const interpretationBodyHeight = Math.max(
    4,
    layout.contentHeight - chromeRows - (1 + systemBodyHeight) - (1 + dataBodyHeight) - 1,
  );
  const fixtureTone: Tone = data.counts.fixtureProjects > 0 ? 'warning' : 'success';

  return (
    <Box flexDirection="column" width={width} height={layout.contentHeight} paddingX={1} overflowY="hidden">
      <Box flexDirection="row" justifyContent="space-between">
        <Text bold color={palette.text}>DIAGNOSTICS</Text>
        <Text color={palette.textMuted}>Read-only integrity report</Text>
      </Box>
      <Text color={palette.textFaint}>This view never deletes data. Cleanup requires an explicit command and backup.</Text>

      <Box flexDirection="column" gap={1} marginTop={1}>
        <Panel title="System health" width={inner} height={systemBodyHeight} tone="primary">
          <Row label="OS / architecture" value={`${data.diagnostics.os}${data.diagnostics.osRelease ? ' ' + data.diagnostics.osRelease : ''} · ${data.diagnostics.architecture}`} />
          <Row label="Shell" value={`${data.diagnostics.activeShell} · ${data.diagnostics.shellLabel}${data.diagnostics.shells.length > 0 ? ' · ' + data.diagnostics.shells.filter((s) => s.available).map((s) => s.name).join('/') : ''}`} />
          <Row label="Collector health" value={`${data.diagnostics.collector.hooksInstalled ? 'installed' : 'not installed'} · spool ${data.diagnostics.collector.spoolPresent ? 'present' : 'empty/absent'}${data.health.tracking === 'ok' ? ' · active' : data.health.tracking === 'warning' ? ' · paused' : ' · idle'}`} tone={data.diagnostics.shellIntegration.paused ? 'warning' : 'success'} />
          <Row label="Tracker" value={`${data.diagnostics.shellIntegration.checkpointSource} · ${data.diagnostics.shellIntegration.enabled ? (data.diagnostics.shellIntegration.paused ? 'paused' : 'active') : 'disabled'}`} tone={data.diagnostics.shellIntegration.paused ? 'warning' : 'secondary'} />
          <Row label="GitHub connection" value={`${data.diagnostics.github.cliAvailable ? (data.diagnostics.github.authenticated ? 'gh authenticated' : 'gh unauthenticated') : 'gh not installed'} · last sync ${data.diagnostics.lastSyncAt ? relativeTime(data.diagnostics.lastSyncAt) : 'never'}`} tone={data.diagnostics.github.authenticated ? 'success' : 'warning'} />
          <Row label="Permissions" value={`${data.diagnostics.permissions.requiresRoot ? 'elevated' : 'user-only'} · ${data.diagnostics.permissions.requiresFullDiskAccess ? 'Full Disk Access' : 'no root/FDA required'}`} tone="success" />
          <Row label="Background service" value={data.diagnostics.collector.backgroundInstalled ? (data.diagnostics.collector.backgroundLoaded ? 'LaunchAgent loaded' : 'installed, not loaded') : 'not installed (optional)'} />
          <Row label="Database" value={`${data.health.database} · ${data.counts.events} events · snapshot ${relativeTime(data.generatedAt)}`} tone={data.health.database === 'ok' ? 'success' : 'error'} />
        </Panel>

        <Panel title="Data integrity" width={inner} height={dataBodyHeight} tone="warning">
          <Row label="Genuine projects" value={String(data.counts.projects)} tone={data.counts.projects > 0 ? 'success' : 'warning'} />
          <Row label="Test fixtures" value={String(data.counts.fixtureProjects)} tone={fixtureTone} />
          <Row label="Indexed commits" value={data.counts.commits > 0 ? String(data.counts.commits) : '0 - git history not indexed'} tone={data.counts.commits > 0 ? 'success' : 'warning'} />
          <Row label="Pull requests" value={String(data.counts.prs)} />
          <Row label="Events / commands" value={`${data.counts.events} / ${data.counts.commands}`} />
        </Panel>

        <Panel title="Interpretation" width={inner} height={interpretationBodyHeight} tone="secondary">
          {data.counts.fixtureProjects > 0 && (
            <Text color={palette.warning} wrap="truncate-end">
              Generated test repositories are detected in storage. They are excluded from Projects and Search as user projects.
            </Text>
          )}
          {data.counts.commits === 0 && data.counts.prs > 0 && (
            <Text color={palette.warning} wrap="truncate-end">
              Local commit index is empty while GitHub PR data exists. These are separate sources; run `dejavu init` to index Git history.
            </Text>
          )}
          <Text color={palette.textMuted} wrap="truncate-end">
            DEJAVU diagnostic commands are tagged in command lists so they do not masquerade as development activity.
          </Text>
          <Text color={palette.textMuted} wrap="truncate-end">
            To remove stale fixtures: back up the database, then use `dejavu purge` with an explicit retention window.
          </Text>
        </Panel>
      </Box>

      <Divider width={inner} />
      <Box flexDirection="row" gap={2}>
        <StatusDot tone="success" label="local only" />
        <StatusDot tone="primary" label="read-only view" />
        <StatusDot tone="muted" label="R to refresh" />
      </Box>
    </Box>
  );
}
