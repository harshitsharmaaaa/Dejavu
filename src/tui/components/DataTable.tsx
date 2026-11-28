import React from 'react';
import { Box, Text } from 'ink';
import { palette, toneColor, type Tone } from '../theme.js';
import { truncate } from '../lib/search.js';

export interface TableColumn {
  key: string;
  label: string;
  width: number;
  tone?: Tone;
  align?: 'left' | 'right';
}

export interface TableCell {
  text: string;
  tone?: Tone;
  bold?: boolean;
}

export interface DataTableProps {
  columns: TableColumn[];
  rows: TableCell[][];
  width: number;
  selectedIndex?: number;
  rowOffset?: number;
  emptyText?: string;
}

function cell(cellValue: TableCell | undefined, width: number, selected: boolean): React.JSX.Element {
  const tone = cellValue?.tone || 'default';
  const color = selected ? palette.text : (tone === 'default' ? palette.secondary : toneColor(tone));
  return (
    <Box width={width} paddingRight={1} flexShrink={0}>
      <Text
        color={color}
        bold={cellValue?.bold || selected}
        wrap="truncate-end"
      >
        {truncate(cellValue?.text ?? '', Math.max(1, width - 1))}
      </Text>
    </Box>
  );
}

/** Full-width table with a selected-row highlight and fixed column widths. */
export function DataTable({
  columns,
  rows,
  width,
  selectedIndex = -1,
  rowOffset = 0,
  emptyText = 'No records available.',
}: DataTableProps): React.JSX.Element {
  const total = Math.max(1, width);
  return (
    <Box flexDirection="column" width={total}>
      <Box flexDirection="row">
        {columns.map((column) => (
          <Box key={column.key} width={column.width} paddingRight={1} flexShrink={0}>
            <Text color={palette.textMuted} bold wrap="truncate-end">
              {truncate(column.label.toUpperCase(), Math.max(1, column.width - 1))}
            </Text>
          </Box>
        ))}
      </Box>
      <Text color={palette.border}>{glyphLine(total)}</Text>
      {rows.length === 0 ? (
        <Box height={2} alignItems="center">
          <Text color={palette.textFaint}>{truncate(emptyText, total)}</Text>
        </Box>
      ) : (
        rows.map((row, index) => {
          const selected = rowOffset + index === selectedIndex;
          return (
            <Box
              key={rowOffset + index}
              flexDirection="row"
              width={total}
              backgroundColor={selected ? palette.panelElevated : undefined}
            >
              {columns.map((column, columnIndex) => (
                <React.Fragment key={column.key}>
                  {cell(row[columnIndex], column.width, selected)}
                </React.Fragment>
              ))}
            </Box>
          );
        })
      )}
    </Box>
  );
}

function glyphLine(width: number): string {
  return '─'.repeat(Math.max(1, width));
}
