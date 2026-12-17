import React from 'react';
import { Box, Text } from 'ink';
import { palette, toneColor, type Tone } from '../theme.js';
import { Panel } from '../components/Panel.js';
import { Divider } from '../components/Indicators.js';
import { truncate } from '../lib/search.js';
import { loadConfig } from '../../core/config/config.js';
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

export function Settings({ data, layout }: { data: DashboardSnapshot; layout: Layout }): React.JSX.Element {
  const width = layout.contentWidth;
  const inner = Math.max(20, width - 2);
  const config = loadConfig();
  const split = layout.contentColumns === 2;
  const panelWidth = split ? Math.floor((inner - 1) / 2) : inner;
  const panelHeight = split
    ? Math.max(5, Math.floor((layout.contentHeight - 8) / 2))
    : Math.max(4, Math.floor((layout.contentHeight - 13) / 4));
  const trackingTone: Tone = !data.tracking.isEnabled ? 'muted' : data.tracking.isPaused ? 'warning' : 'success';

  return (
    <Box flexDirection="column" width={width} height={layout.contentHeight} paddingX={1} overflowY="hidden">
      <Box flexDirection="row" justifyContent="space-between">
        <Text bold color={palette.text}>SETTINGS</Text>
        <Text color={palette.textMuted}>Local configuration · privacy controls</Text>
      </Box>
      <Text color={palette.textFaint}>Changes confirmed in-app · no data leaves this machine</Text>

      <Box flexDirection={split ? 'row' : 'column'} gap={1} marginTop={1} flexWrap="wrap">
        <Panel title="Tracking" width={panelWidth} height={panelHeight} tone="primary">
          <Row label="Continuous tracking" value={data.tracking.isEnabled ? 'ENABLED' : 'DISABLED'} tone={trackingTone} />
          <Row label="Current state" value={data.tracking.isPaused ? 'PAUSED' : 'ACTIVE'} tone={data.tracking.isPaused ? 'warning' : 'success'} />
          <Row label={`${data.diagnostics.shellLabel} integration`} value={data.diagnostics.shellIntegration.hooksInstalled ? 'installed' : 'not installed'} />
          <Row label="Toggle" value="Press P, then confirm" tone="primary" />
        </Panel>

        <Panel title="Data sources" width={panelWidth} height={panelHeight} tone="primary">
          <Row label="GitHub auto-sync" value={config.github.autoSync ? 'ENABLED' : 'DISABLED'} />
          <Row label="Last sync" value={data.github.lastSyncAt ? (data.github.isStale ? 'stale' : 'synced') : 'never'} tone={data.github.isStale ? 'warning' : 'success'} />
          <Row label="File monitoring" value="available via dejavu sync" />
          <Row label="Scan roots" value={config.scanRoots.length ? String(config.scanRoots.length) + ' configured' : 'none configured'} />
        </Panel>

        <Panel title="Storage" width={panelWidth} height={panelHeight} tone="secondary">
          <Row label="Database" value={truncate(data.dbPath, panelWidth - 30)} />
          <Row label="Command retention" value={config.retention.commandsDays === null ? 'forever' : config.retention.commandsDays + ' days'} />
          <Row label="Stored commands" value={String(data.counts.commands)} />
          <Row label="Integrity" value={data.health.database} tone={data.health.database === 'ok' ? 'success' : 'warning'} />
        </Panel>

        <Panel title="Privacy" width={panelWidth} height={panelHeight} tone="secondary">
          <Row label="Exclusions" value={truncate(config.exclusions.join(', ') || 'none', panelWidth - 30)} />
          <Row label="Telemetry" value='none - fully local' tone='success' />
          <Row label="Export" value='dejavu export' tone='primary' />
          <Row label="Purge (with backup)" value='dejavu purge --days N' tone='warning' />
        </Panel>
      </Box>

      <Divider width={inner} label="Shortcuts" />
      <Text color={palette.textFaint} wrap="truncate-end">
        P pause/resume with confirmation · R refresh · ? help · Q exit · 9 diagnostics
      </Text>
    </Box>
  );
}
