import React from 'react';
import { Box, Text } from 'ink';
import { palette, glyphs, toneColor, type Tone } from '../theme.js';
import { truncate } from '../lib/search.js';
import type { DayBucket } from '../types.js';

export function Badge({ text, tone = 'secondary' }: { text: string; tone?: Tone }): React.JSX.Element {
  return <Text color={toneColor(tone)}>[{truncate(text.toUpperCase(), 18)}]</Text>;
}

export function StatusDot({ tone = 'secondary', label }: { tone?: Tone; label?: string }): React.JSX.Element {
  return (
    <Text color={toneColor(tone)}>
      {glyphs.dot}{label ? ' ' + label : ''}
    </Text>
  );
}

export function EmptyState({ text, hint, width }: { text: string; hint?: string; width: number }): React.JSX.Element {
  return (
    <Box flexDirection="column" alignItems="center" justifyContent="center" width={Math.max(10, width)} paddingY={1}>
      <Text color={palette.textMuted}>{truncate(text, Math.max(10, width - 2))}</Text>
      {hint && <Text color={palette.textFaint}>{truncate(hint, Math.max(10, width - 2))}</Text>}
    </Box>
  );
}

export function LoadingState({ label = 'Loading workspace data', width = 40 }: { label?: string; width?: number }): React.JSX.Element {
  return (
    <Box width={Math.max(10, width)} alignItems="center" paddingY={1}>
      <Text color={palette.primary}>{glyphs.dot} {label}…</Text>
    </Box>
  );
}

/** Seven-day activity sparkline backed entirely by stored events/commits. */
export function ActivityBars({ buckets, width }: { buckets: DayBucket[]; width: number }): React.JSX.Element {
  const max = Math.max(1, ...buckets.map((bucket) => bucket.count));
  const available = Math.max(7, width);
  const count = Math.min(7, buckets.length);
  const shown = buckets.slice(-count);
  const barText = shown.map((bucket) => {
    const level = bucket.count === 0 ? 0 : Math.min(7, Math.max(1, Math.round((bucket.count / max) * 7)));
    return glyphs.bars[level];
  }).join('  ');
  const labelText = shown.map((bucket) => bucket.label.padEnd(2, ' ')).join('  ').trimEnd();
  const peak = Math.max(0, ...shown.map((bucket) => bucket.count));

  return (
    <Box flexDirection="column" width={Math.max(10, available)}>
      <Text color={palette.primary} wrap="truncate-end">{barText}</Text>
      <Text color={palette.textFaint} wrap="truncate-end">{labelText}</Text>
      <Text color={palette.textFaint}>peak {peak} event{peak === 1 ? '' : 's'} / day</Text>
    </Box>
  );
}

export function Divider({ width, label }: { width: number; label?: string }): React.JSX.Element {
  if (!label) return <Text color={palette.border}>{glyphs.horizontal.repeat(Math.max(1, width))}</Text>;
  const text = truncate(label.toUpperCase(), Math.max(1, width - 4));
  const remaining = Math.max(0, width - text.length - 4);
  return (
    <Text color={palette.border}>
      {glyphs.horizontal} {text} {glyphs.horizontal.repeat(remaining)}
    </Text>
  );
}
