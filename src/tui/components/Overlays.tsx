import React from 'react';
import { Box, Text } from 'ink';
import { palette, glyphs, toneColor } from '../theme.js';
import { truncate } from '../lib/search.js';
import type { DetailData } from '../types.js';
import type { Tone } from '../theme.js';

function detailTone(tone: DetailData['sections'][number]['tone']): Tone {
  switch (tone) {
    case 'good': return 'success';
    case 'warn': return 'warning';
    case 'bad': return 'error';
    case 'muted': return 'muted';
    default: return 'secondary';
  }
}

function OverlayFrame({ title, width, height, children }: {
  title: string;
  width: number;
  height: number;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <Box flexDirection="column" width={width} height={height} alignItems="center" justifyContent="center">
      <Box
        width={Math.min(width - 4, 96)}
        height={Math.min(height - 2, 30)}
        flexDirection="column"
        borderStyle="round"
        borderColor={palette.primary}
        backgroundColor={palette.panelElevated}
        paddingX={2}
        paddingY={1}
      >
        <Box flexDirection="row" justifyContent="space-between">
          <Text bold color={palette.primary}>{title}</Text>
          <Text color={palette.textFaint}>esc to close</Text>
        </Box>
        <Text color={palette.border}>{'─'.repeat(Math.max(1, Math.min(width - 10, 90)))}</Text>
        {children}
      </Box>
    </Box>
  );
}

export function HelpOverlay({ width, height }: { width: number; height: number }): React.JSX.Element {
  const bindings: Array<[string, string]> = [
    ['1 - 9', 'Switch workspace section'],
    ['↑ / ↓', 'Move selection'],
    ['← / →', 'Cycle filter tabs'],
    ['PgUp / PgDn', 'Page through lists'],
    ['Home / End', 'Jump to first / last row'],
    ['Enter', 'Open details for selection'],
    ['/', 'Focus search'],
    ['R', 'Refresh from local database'],
    ['P', 'Pause / resume tracking (confirm)'],
    ['F', 'Cycle quick filter'],
    ['?', 'Toggle this help'],
    ['Esc', 'Back / close overlay'],
    ['Q or Ctrl+C', 'Exit and restore terminal'],
  ];
  return (
    <OverlayFrame title="KEYBOARD REFERENCE" width={width} height={height}>
      <Box flexDirection="column" paddingY={1}>
        {bindings.map(([key, description]) => (
          <Box key={key} flexDirection="row">
            <Box width={18}><Text color={palette.primary}>{key}</Text></Box>
            <Text color={palette.textMuted}>{description}</Text>
          </Box>
        ))}
      </Box>
      <Text color={palette.textFaint}>All data is local. No network request is made by the dashboard.</Text>
    </OverlayFrame>
  );
}

export function DetailOverlay({
  detail,
  scroll,
  width,
  height,
}: {
  detail: DetailData;
  scroll: number;
  width: number;
  height: number;
}): React.JSX.Element {
  const lines: React.ReactNode[] = [];
  lines.push(
    <Box key="title" flexDirection="column" paddingY={1}>
      <Text bold color={palette.text}>{truncate(detail.title, Math.max(10, width - 12))}</Text>
      <Text color={palette.textMuted}>{truncate(detail.subtitle, Math.max(10, width - 12))}</Text>
    </Box>,
  );
  for (const section of detail.sections) {
    lines.push(
      <Box key={section.label} flexDirection="row">
        <Box width={22}><Text color={palette.textFaint}>{truncate(section.label, 20)}</Text></Box>
        <Text color={toneColor(detailTone(section.tone))} wrap="truncate-end">{truncate(section.value, Math.max(10, width - 36))}</Text>
      </Box>,
    );
  }
  if (detail.lines?.length) {
    lines.push(<Text key="sep" color={palette.border}>{'─'.repeat(Math.max(1, width - 12))}</Text>);
    const start = Math.min(scroll, Math.max(0, detail.lines.length - 1));
    const visible = detail.lines.slice(start, start + 8);
    for (const [index, line] of visible.entries()) {
      lines.push(<Text key={'l' + index} color={palette.secondary}>{truncate(line, Math.max(10, width - 12))}</Text>);
    }
  }
  return (
    <OverlayFrame title="INSPECTOR" width={width} height={height}>
      <Box flexDirection="column" height={Math.max(4, height - 12)} overflowY="hidden">
        {lines}
      </Box>
      <Text color={palette.textFaint}>↑ ↓ scroll detail · esc close</Text>
    </OverlayFrame>
  );
}

export function ConfirmOverlay({
  message,
  detail,
  width,
  height,
}: {
  message: string;
  detail: string;
  width: number;
  height: number;
}): React.JSX.Element {
  return (
    <OverlayFrame title="CONFIRM ACTION" width={width} height={height}>
      <Box flexDirection="column" paddingY={1}>
        <Text bold color={palette.warning}>{message}</Text>
        <Text color={palette.textMuted}>{truncate(detail, Math.max(10, width - 12))}</Text>
      </Box>
      <Box flexDirection="row" gap={2}>
        <Text color={palette.success}>[Y] Confirm</Text>
        <Text color={palette.error}>[N / Esc] Cancel</Text>
      </Box>
    </OverlayFrame>
  );
}
