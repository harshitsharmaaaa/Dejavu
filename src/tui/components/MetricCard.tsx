import React from 'react';
import { Box, Text } from 'ink';
import { palette, glyphs, toneColor, type Tone } from '../theme.js';
import { truncate } from '../lib/search.js';

export interface MetricCardProps {
  label: string;
  value: string;
  hint?: string;
  tone?: Tone;
  width: number;
  highlight?: boolean;
}

/** Compact, fixed-height metric tile used across dashboards. */
export function MetricCard({
  label,
  value,
  hint,
  tone = 'primary',
  width,
  highlight = false,
}: MetricCardProps): React.JSX.Element {
  const outer = Math.max(12, Math.floor(width));
  return (
    <Box
      width={outer}
      height={5}
      flexDirection="column"
      borderStyle="round"
      borderColor={highlight ? toneColor(tone) : palette.border}
      backgroundColor={highlight ? palette.panelElevated : palette.panel}
      paddingX={1}
      overflowX="hidden"
    >
      <Box flexDirection="row" justifyContent="space-between">
        <Text color={palette.textMuted} wrap="truncate-end">{truncate(label.toUpperCase(), outer - 6)}</Text>
        <Text color={toneColor(tone)}>{glyphs.dot}</Text>
      </Box>
      <Text bold color={toneColor(tone)} wrap="truncate-end">{value}</Text>
      <Text color={palette.textFaint} wrap="truncate-end">{hint ? truncate(hint, outer - 4) : ' '}</Text>
    </Box>
  );
}
