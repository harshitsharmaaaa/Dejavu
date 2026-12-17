import React from 'react';
import { Box, Text } from 'ink';
import { palette, toneColor, type Tone } from '../theme.js';
import { Panel } from '../components/Panel.js';
import { Divider, StatusDot } from '../components/Indicators.js';
import { truncate, relativeTime } from '../lib/search.js';
import type { Layout } from '../lib/layout.js';
import type { DashboardSnapshot } from '../types.js';

interface RowSpec {
  label: string;
  value: string;
  tone?: Tone;
}

interface InterpretationSpec {
  color: string;
  text: string;
}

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
  const fixtureTone: Tone = data.counts.fixtureProjects > 0 ? 'warning' : 'success';

  const systemRows: RowSpec[] = [
    { label: 'OS / architecture', value: `${data.diagnostics.os}${data.diagnostics.osRelease ? ' ' + data.diagnostics.osRelease : ''} · ${data.diagnostics.architecture}` },
    { label: 'Shell', value: `${data.diagnostics.activeShell} · ${data.diagnostics.shellLabel}${data.diagnostics.shells.length > 0 ? ' · ' + data.diagnostics.shells.filter((s) => s.available).map((s) => s.name).join('/') : ''}` },
    {
      label: 'Collector health',
      value: `${data.diagnostics.collector.hooksInstalled ? 'installed' : 'not installed'} · spool ${data.diagnostics.collector.spoolPresent ? 'present' : 'empty/absent'}${data.health.tracking === 'ok' ? ' · active' : data.health.tracking === 'warning' ? ' · paused' : ' · idle'}`,
      tone: data.diagnostics.shellIntegration.paused ? 'warning' : 'success',
    },
    {
      label: 'Tracker',
      value: `${data.diagnostics.shellIntegration.checkpointSource} · ${data.diagnostics.shellIntegration.enabled ? (data.diagnostics.shellIntegration.paused ? 'paused' : 'active') : 'disabled'}`,
      tone: data.diagnostics.shellIntegration.paused ? 'warning' : 'secondary',
    },
    {
      label: 'GitHub connection',
      value: `${data.diagnostics.github.cliAvailable ? (data.diagnostics.github.authenticated ? 'gh authenticated' : 'gh unauthenticated') : 'gh not installed'} · last sync ${data.diagnostics.lastSyncAt ? relativeTime(data.diagnostics.lastSyncAt) : 'never'}`,
      tone: data.diagnostics.github.authenticated ? 'success' : 'warning',
    },
    {
      label: 'Permissions',
      value: `${data.diagnostics.permissions.requiresRoot ? 'elevated' : 'user-only'} · ${data.diagnostics.permissions.requiresFullDiskAccess ? 'Full Disk Access' : 'no root/FDA required'}`,
      tone: 'success',
    },
    {
      label: 'Background service',
      value: data.diagnostics.collector.backgroundInstalled ? (data.diagnostics.collector.backgroundLoaded ? 'LaunchAgent loaded' : 'installed, not loaded') : 'not installed (optional)',
    },
    {
      label: 'Database',
      value: `${data.health.database} · ${data.counts.events} events · snapshot ${relativeTime(data.generatedAt)}`,
      tone: data.health.database === 'ok' ? 'success' : 'error',
    },
  ];

  const dataRows: RowSpec[] = [
    { label: 'Genuine projects', value: String(data.counts.projects), tone: data.counts.projects > 0 ? 'success' : 'warning' },
    { label: 'Test fixtures', value: String(data.counts.fixtureProjects), tone: fixtureTone },
    {
      label: 'Indexed commits',
      value: data.counts.commits > 0 ? String(data.counts.commits) : '0 - git history not indexed',
      tone: data.counts.commits > 0 ? 'success' : 'warning',
    },
    { label: 'Pull requests', value: String(data.counts.prs) },
    { label: 'Events / commands', value: `${data.counts.events} / ${data.counts.commands}` },
  ];

  const interpretation: InterpretationSpec[] = [];
  if (data.counts.fixtureProjects > 0) {
    interpretation.push({
      color: palette.warning,
      text: 'Generated test repositories are detected in storage. They are excluded from Projects and Search as user projects.',
    });
  }
  if (data.counts.commits === 0 && data.counts.prs > 0) {
    interpretation.push({
      color: palette.warning,
      text: 'Local commit index is empty while GitHub PR data exists. These are separate sources; run `dejavu init` to index Git history.',
    });
  }
  interpretation.push({
    color: palette.textMuted,
    text: 'DEJAVU diagnostic commands are tagged in command lists so they do not masquerade as development activity.',
  });
  interpretation.push({
    color: palette.textMuted,
    text: 'To remove stale fixtures: back up the database, then use `dejavu purge` with an explicit retention window.',
  });

  // Chrome: full mode has title + subtitle + marginTop + two inter-panel gaps
  // + divider + footer (7 rows). Compact mode drops the subtitle, marginTop
  // and gaps (title + divider + footer = 3 rows). Each Panel additionally
  // renders one top-border row plus its body, and the body height includes
  // its own bottom border, so visible rows = body height - 1.
  const FULL_CHROME_ROWS = 7;
  const COMPACT_CHROME_ROWS = 3;
  const PANEL_TITLE_ROWS = 3;
  const PANEL_BORDER_ROWS = 3;
  const fullNeeded = FULL_CHROME_ROWS + PANEL_TITLE_ROWS + PANEL_BORDER_ROWS
    + systemRows.length + dataRows.length + interpretation.length;
  const compact = fullNeeded > layout.contentHeight;
  const chromeRows = compact ? COMPACT_CHROME_ROWS : FULL_CHROME_ROWS;
  // Visible body rows that fit once chrome, panel title rows and the three
  // bottom borders are accounted for. Allocate system/data rows first; any
  // remaining rows go to Interpretation (all messages fit whenever the budget
  // can hold them, and excess expands the panel as before).
  const bodyBudget = Math.max(0, layout.contentHeight - chromeRows - PANEL_TITLE_ROWS - PANEL_BORDER_ROWS);
  const systemVisible = Math.min(systemRows.length, bodyBudget);
  let remaining = bodyBudget - systemVisible;
  const dataVisible = Math.min(dataRows.length, remaining);
  remaining -= dataVisible;
  const interpretationVisible = remaining;
  const systemBodyHeight = systemVisible + 1;
  const dataBodyHeight = dataVisible + 1;
  const interpretationBodyHeight = interpretationVisible + 1;

  return (
    <Box flexDirection="column" width={width} height={layout.contentHeight} paddingX={1} overflowY="hidden">
      <Box flexDirection="row" justifyContent="space-between">
        <Text bold color={palette.text}>DIAGNOSTICS</Text>
        <Text color={palette.textMuted}>Read-only integrity report</Text>
      </Box>
      {!compact && (
        <Text color={palette.textFaint}>This view never deletes data. Cleanup requires an explicit command and backup.</Text>
      )}

      <Box flexDirection="column" gap={compact ? 0 : 1} marginTop={compact ? 0 : 1}>
        <Panel title="System health" width={inner} height={systemBodyHeight} tone="primary">
          {systemRows.slice(0, systemVisible).map((row) => (
            <Row key={row.label} label={row.label} value={row.value} tone={row.tone} />
          ))}
        </Panel>

        <Panel title="Data integrity" width={inner} height={dataBodyHeight} tone="warning">
          {dataRows.slice(0, dataVisible).map((row) => (
            <Row key={row.label} label={row.label} value={row.value} tone={row.tone} />
          ))}
        </Panel>

        <Panel title="Interpretation" width={inner} height={interpretationBodyHeight} tone="secondary">
          {interpretation.slice(0, interpretationVisible).map((message) => (
            <Text key={message.text} color={message.color} wrap="truncate-end">
              {message.text}
            </Text>
          ))}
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
