import React from 'react';
import { Box, Text } from 'ink';
import { palette, glyphs } from '../theme.js';
import { truncate } from '../lib/search.js';

export interface SearchInputProps {
  query: string;
  focused: boolean;
  resultCount: number;
  width: number;
}

export function SearchInput({
  query,
  focused,
  resultCount,
  width,
}: {
  query: string;
  focused: boolean;
  resultCount: number;
  width: number;
}): React.JSX.Element {
  const outer = Math.max(16, Math.floor(width));
  const hint = focused ? 'type to search · esc to leave input' : '/ to focus input';
  const available = Math.max(1, outer - 6);
  return (
    <Box flexDirection="column" width={outer}>
      <Box
        width={outer}
        borderStyle="round"
        borderColor={focused ? palette.primary : palette.border}
        backgroundColor={palette.panelElevated}
        paddingX={1}
      >
        <Text color={focused ? palette.primary : palette.textFaint}>{glyphs.search} </Text>
        <Text color={palette.text} wrap="truncate-end">{truncate(query || 'Search projects, events, PRs, commits…', available)}</Text>
        {focused && <Text color={palette.primary}>█</Text>}
      </Box>
      <Text color={palette.textFaint}>{resultCount} result{resultCount === 1 ? '' : 's'} · {hint}</Text>
    </Box>
  );
}
