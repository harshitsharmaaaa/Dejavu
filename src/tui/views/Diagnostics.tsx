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
  const panelHeight = Math.max(5, Math.floor((layout.contentHeight - 10) / 3));
  const fixtureTone: Tone = data.counts.fixtureProjects > 0 ? 'warning' : 'success';

  return (
    <Box flexDirection="column" width={width} height={layout.contentHeight} paddingX={1} overflowY="hidden">
      <Box flexDirection="row" justifyContent="space-between">
        <Text bold color={palette.text}>DIAGNOSTICS</Text>
        <Text color={palette.textMuted}>Read-only integrity report</Text>
      </Box>
      <Text color={palette.textFaint}>This view never deletes data. Cleanup requires an explicit command and backup.</Text>

      <Box flexDirection="column" gap={1} marginTop={1}>
        <Panel title="System health" width={inner} height={panelHeight} tone="primary">
          <Row label="Database" value={data.health.database} tone={data.health.database === 'ok' ? 'success' : 'error'} />
          <Row label="GitHub sync" value={data.github.lastSyncAt ? relativeTime(data.github.lastSyncAt) : 'never'} tone={data.github.isStale ? 'warning' : 'success'} />
          <Row label="Tracking" value={data.tracking.isEnabled ? (data.tracking.isPaused ? 'paused' : 'active') : 'disabled'} tone={data.tracking.isPaused ? 'warning' : 'secondary'} />
          <Row label="Snapshotted at" value={relativeTime(data.generatedAt)} />
          <Row label="Sync checkpoints" value={data.context.sync.partial ? 'partial — incomplete work' : data.context.sync.pending > 0 ? `${data.context.sync.pending} pending` : 'no partial checkpoint'} tone={data.context.sync.partial ? 'warning' : 'success'} />
          <Row label="Last sync success" value={data.context.sync.lastSuccessAt ? relativeTime(data.context.sync.lastSuccessAt) : 'never recorded'} />
          <Row label="Worktrees / handoffs" value={`${data.context.worktreeCount} / ${data.context.handoffCount}`} />
        </Panel>

        <Panel title="Data integrity" width={inner} height={panelHeight} tone="warning">
          <Row label="Genuine projects" value={String(data.counts.projects)} tone={data.counts.projects > 0 ? 'success' : 'warning'} />
          <Row label="Test fixtures" value={String(data.counts.fixtureProjects)} tone={fixtureTone} />
          <Row label="Indexed commits" value={data.counts.commits > 0 ? String(data.counts.commits) : '0 - git history not indexed'} tone={data.counts.commits > 0 ? 'success' : 'warning'} />
          <Row label="Pull requests" value={String(data.counts.prs)} />
          <Row label="Events / commands" value={`${data.counts.events} / ${data.counts.commands}`} />
        </Panel>

        <Panel title="Interpretation" width={inner} height={panelHeight} tone="secondary">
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
