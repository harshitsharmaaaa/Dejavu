import React from 'react';
import { Box, Text } from 'ink';
import { palette, glyphs, toneColor, type Tone } from '../theme.js';
import { truncate } from '../lib/search.js';

export interface PanelProps {
  title?: string;
  subtitle?: string;
  width: number;
  height?: number;
  tone?: Tone;
  paddingX?: number;
  children: React.ReactNode;
}

/** Bordered region with the title embedded in the top border. */
export function Panel({
  title,
  subtitle,
  width,
  height,
  tone = 'primary',
  paddingX = 1,
  children,
}: PanelProps): React.JSX.Element {
  const outer = Math.max(12, Math.floor(width));
  const inner = Math.max(1, outer - 2);
  const label = title ? truncate(title.toUpperCase(), Math.max(1, inner - 4)) : '';
  const dashes = Math.max(0, inner - (label ? label.length + 3 : 0));

  return (
    <Box flexDirection="column" width={outer}>
      <Text color={palette.border}>
        {glyphs.topLeft}
        {glyphs.horizontal}
        {label ? ' ' : ''}
        {label && <Text color={toneColor(tone)} bold>{label}</Text>}
        {label ? ' ' : ''}
        {glyphs.horizontal.repeat(dashes)}
        {glyphs.topRight}
      </Text>
      <Box
        width={outer}
        height={height}
        borderStyle="round"
        borderTop={false}
        borderColor={palette.border}
        backgroundColor={palette.panel}
        paddingX={paddingX}
        flexDirection="column"
        overflowY="hidden"
      >
        {subtitle && (
          <Text color={palette.textMuted} wrap="truncate-end">{subtitle}</Text>
        )}
        {children}
      </Box>
    </Box>
  );
}
