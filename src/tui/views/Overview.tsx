import React from 'react';
import { Box, Text } from 'ink';
import { palette, glyphs, eventLabel, eventTone, toneColor } from '../theme.js';
import { MetricCard } from '../components/MetricCard.js';
import { Panel } from '../components/Panel.js';
import { DataTable, type TableCell, type TableColumn } from '../components/DataTable.js';
import { ActivityBars, Divider, EmptyState, StatusDot } from '../components/Indicators.js';
import { truncate, localTime, localDateLabel, relativeTime } from '../lib/search.js';
import { developmentActivity } from '../lib/filters.js';
import type { Layout } from '../lib/layout.js';
import type { DashboardSnapshot } from '../types.js';

interface Metric {
  label: string;
  value: string;
  hint: string;
  tone: 'primary' | 'success' | 'warning' | 'error' | 'secondary';
}

function metricsFor(data: DashboardSnapshot): Metric[] {
  return [
    {
      label: 'Projects', value: String(data.counts.projects),
      hint: data.counts.fixtureProjects ? `${data.counts.fixtureProjects} fixtures excluded` : 'discovered repositories',
      tone: data.counts.projects > 0 ? 'primary' : 'secondary',
    },
    {
      label: 'Local commits', value: data.counts.commits > 0 ? String(data.counts.commits) : '—',
      hint: data.counts.commits > 0 ? 'indexed from git' : 'none indexed locally',
      tone: data.counts.commits > 0 ? 'primary' : 'warning',
    },
    {
      label: 'Open PRs', value: String(data.counts.openPrs),
      hint: data.github.hasData ? (data.github.isStale ? 'sync may be stale' : 'from GitHub sync') : 'no GitHub data',
      tone: data.github.hasData ? 'primary' : 'secondary',
    },
    {
      label: 'Merged PRs', value: String(data.counts.mergedPrs), hint: 'all repositories', tone: 'success',
    },
    {
      label: 'Commands', value: String(data.counts.commands), hint: 'recorded shell commands', tone: 'secondary',
    },
    {
      label: 'Sessions', value: String(data.counts.sessions), hint: 'terminal sessions', tone: 'secondary',
    },
    {
      label: 'CI failures', value: String(data.counts.failedChecksPrs),
      hint: data.counts.failedChecksPrs ? 'PRs with failed checks' : 'no failures recorded',
      tone: data.counts.failedChecksPrs ? 'error' : 'success',
    },
    {
      label: 'Review required', value: String(data.counts.reviewRequiredPrs),
      hint: 'awaiting your review', tone: data.counts.reviewRequiredPrs ? 'warning' : 'secondary',
    },
  ];
}

function attentionLines(data: DashboardSnapshot, max: number): React.ReactNode[] {
  if (data.attention.length === 0) {
    return [<EmptyState key="empty" text="Nothing needs attention" hint="No failing or pending PR signals found" width={30} />];
  }
  const tones: Record<string, 'error' | 'warning' | 'primary'> = {
    'failed-ci': 'error', 'changes-requested': 'error',
    'awaiting-review': 'warning', 'pending-ci': 'primary',
  };
  return data.attention.slice(0, max).map((item, index) => (
    <Box key={index} flexDirection="row">
      <Box width={2}><Text color={toneColor(tones[item.kind] || 'warning')}>{glyphs.bullet}</Text></Box>
      <Box flexGrow={1} flexDirection="column">
        <Text color={palette.text} wrap="truncate-end">
          {truncate(item.repositoryName + ' #' + item.prNumber, 32)}
        </Text>
        <Text color={palette.textFaint} wrap="truncate-end">{truncate(item.detail, 32)}</Text>
      </Box>
    </Box>
  ));
}

export function Overview({ data, layout }: { data: DashboardSnapshot; layout: Layout }): React.JSX.Element {
  const width = layout.contentWidth;
  const contentHeight = layout.contentHeight;
  const allMetrics = metricsFor(data);
  const metricCount = layout.showSecondary ? 8 : 4;
  const metrics = allMetrics.slice(0, metricCount);
  const columns = layout.metricColumns;
  const metricRows = Math.ceil(metrics.length / columns);
  const metricsHeight = metricRows * 5 + Math.max(0, metricRows - 1);
  const inner = Math.max(20, width - 2);

  const headerLines = 3;
  let remaining = Math.max(4, contentHeight - headerLines - metricsHeight - 2);
  const split = layout.contentColumns === 2 && remaining >= 14;
  const topHeight = split ? Math.min(9, Math.floor((remaining - 1) / 2)) : 0;
  const showRepoNote = !split && layout.showSecondary && data.repositories.some((repo) => !repo.isFixture);
  const showCompactNote = layout.mode === 'minimal';
  const bottomOverhead = (showRepoNote ? 2 : 0) + (showCompactNote ? 1 : 0);
  const recentHeight = Math.max(5, remaining - (topHeight ? topHeight + 1 : 0) - bottomOverhead);

  const cardWidth = Math.floor((inner - (columns - 1)) / columns);
  const cardRows: Metric[][] = [];
  for (let i = 0; i < metrics.length; i += columns) cardRows.push(metrics.slice(i, i + columns));

  const capacity = Math.max(0, recentHeight - 7);
  const events = developmentActivity(data.events).slice(0, capacity);
  const tableWidth = inner - 4;
  const projectCol = Math.max(14, Math.floor(tableWidth * 0.24));
  const eventCol = Math.max(16, Math.floor(tableWidth * 0.26));
  const columnsSpec: TableColumn[] = layout.tableColumns >= 4
    ? [
        { key: 'time', label: 'Time', width: 8 },
        { key: 'project', label: 'Project', width: projectCol },
        { key: 'event', label: 'Event', width: eventCol },
        { key: 'detail', label: 'Detail', width: Math.max(10, tableWidth - 8 - projectCol - eventCol - 4) },
      ]
    : [
        { key: 'time', label: 'Time', width: 8 },
        { key: 'event', label: 'Event', width: Math.max(12, tableWidth - 8 - 2) },
      ];
  const rows: TableCell[][] = events.map((event) => {
    const project = event.repositoryName || event.projectName || event.source;
    const detail = event.branch ? 'branch ' + event.branch : (event.prId ? 'PR #' + event.prId : event.source);
    return columnsSpec.length === 4
      ? [
          { text: localTime(event.occurredAt), tone: 'muted' },
          { text: project, tone: 'secondary' },
          { text: eventLabel(event.type), tone: eventTone(event.type) },
          { text: detail, tone: 'muted' },
        ]
      : [
          { text: localTime(event.occurredAt), tone: 'muted' },
          { text: eventLabel(event.type) + (project ? ' · ' + project : ''), tone: eventTone(event.type) },
        ];
  });

  const today = new Date();
  const dateLabel = [today.getFullYear(), today.getMonth() + 1, today.getDate()]
    .map((part, index) => (index === 0 ? String(part) : String(part).padStart(2, '0'))).join('-');

  return (
    <Box flexDirection="column" width={width} height={contentHeight} paddingX={1} overflowY="hidden">
      <Text bold color={palette.text}>OVERVIEW</Text>
      <Text color={palette.textMuted}>Your development workspace · {dateLabel}</Text>
      <Text color={palette.textFaint} wrap="truncate-end">
        {truncate(
          data.context.handoff
            ? `Handoff: ${data.context.handoff.projectName} · ${data.context.handoff.branch || 'no branch'} · ${data.context.handoff.confidence}/${data.context.handoff.freshness} · ${data.context.worktreeCount} worktree(s)`
            : `No handoff recorded yet · ${data.context.worktreeCount} worktree(s) observed`,
          Math.max(20, width - 4),
        )}
      </Text>

      <Box flexDirection="column" marginTop={1}>
        {cardRows.map((row, rowIndex) => (
          <Box key={rowIndex} flexDirection="row" gap={1} marginBottom={rowIndex === cardRows.length - 1 ? 0 : 1}>
            {row.map((metric) => (
              <MetricCard
                key={metric.label}
                label={metric.label}
                value={metric.value}
                hint={metric.hint}
                tone={metric.tone}
                width={cardWidth}
                highlight={metric.tone === 'error' || metric.tone === 'warning'}
              />
            ))}
          </Box>
        ))}
      </Box>

      {split && (
        <Box flexDirection="row" gap={1} height={topHeight}>
          <Box width={Math.floor((inner - 1) / 2)} flexDirection="column">
            <Panel title="Development activity" width={Math.floor((inner - 1) / 2)} height={topHeight} tone="primary">
              <ActivityBars buckets={data.activityByDay} width={Math.floor((inner - 1) / 2) - 4} />
              {data.projects.length > 0 && layout.showDetails && (
                <Box flexDirection="column">
                  <Divider width={Math.floor((inner - 1) / 2) - 4} label="Active projects" />
                  {data.projects.slice(0, 2).map((project) => (
                    <Text key={project.id} color={palette.textMuted} wrap="truncate-end">
                      {truncate(project.name + ' · ' + (project.currentBranch || 'no branch observed'), Math.floor((inner - 1) / 2) - 5)}
                    </Text>
                  ))}
                </Box>
              )}
            </Panel>
          </Box>
          <Box width={Math.ceil((inner - 1) / 2)} flexDirection="column">
            <Panel title="Needs attention" width={Math.ceil((inner - 1) / 2)} height={topHeight} tone="warning">
              <Box flexDirection="column">{attentionLines(data, Math.max(1, Math.floor((topHeight - 3) / 2)))}</Box>
            </Panel>
          </Box>
        </Box>
      )}

      <Box flexDirection="column" marginTop={split ? 1 : 0}>
        <Panel title="Recent activity" subtitle={events.length ? 'Most recent stored events' : undefined} width={inner} height={recentHeight}>
          <DataTable
            columns={columnsSpec}
            rows={rows}
            width={inner - 4}
            emptyText={data.events.length === 0
              ? 'No activity events stored yet. Run `dejavu init` or `dejavu sync`.'
              : 'No events fit in the current viewport.'}
          />
          {data.events.length > events.length && (
            <Text color={palette.textFaint}>{data.events.length - events.length} more events · scroll in Timeline</Text>
          )}
        </Panel>
      </Box>

      {showRepoNote && (
        <Box flexDirection="row" marginTop={1}>
          <StatusDot tone="primary" label={`${data.repositories.length} repositories indexed · last sync ${relativeTime(data.github.lastSyncAt)}`} />
        </Box>
      )}

      {layout.mode === 'minimal' && (
        <Text color={palette.textFaint}>{localDateLabel(new Date().toISOString())} · {truncate('Compact layout active', inner)}</Text>
      )}
    </Box>
  );
}
