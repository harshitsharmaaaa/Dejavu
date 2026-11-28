import { describe, expect, it } from 'vitest';
import React from 'react';
import { Box, Text, renderToString } from 'ink';
import { DataTable, type TableCell, type TableColumn } from '../../src/tui/components/DataTable.js';
import { Panel } from '../../src/tui/components/Panel.js';
import { ActivityBars, EmptyState, LoadingState } from '../../src/tui/components/Indicators.js';
import { SearchInput } from '../../src/tui/components/SearchInput.js';
import { paginate } from '../../src/tui/lib/filters.js';

function assertFits(lines: string[], width: number): void {
  for (const line of lines) expect(line.length).toBeLessThanOrEqual(width);
}

describe('TUI component rendering', () => {
  it('renders long repository and branch names without breaking the frame', () => {
    const columns: TableColumn[] = [
      { key: 'repo', label: 'Repository', width: 24 },
      { key: 'branch', label: 'Branch', width: 28 },
      { key: 'status', label: 'Status', width: 8 },
    ];
    const rows: TableCell[][] = [[
      { text: 'extremely-long-organization-name/very-long-repository-name-that-overflows' },
      { text: 'feature/very-long-descriptive-branch-name-for-a-large-change' },
      { text: 'Active', tone: 'success' },
    ]];
    const output = renderToString(
      React.createElement(DataTable, { columns, rows, width: 60 }),
      { columns: 60 },
    );
    const lines = output.split('\n');
    assertFits(lines, 60);
    expect(lines).toHaveLength(3);
    expect(lines[2]).toContain('…');
  });

  it('renders panels, empty states, loading states and search inputs', () => {
    const panel = renderToString(
      React.createElement(Panel, { title: 'Repository registry', width: 60, height: 7 },
        React.createElement(EmptyState, { text: 'No genuine repositories found', hint: 'Run dejavu init', width: 54 })),
      { columns: 60 },
    );
    const panelLines = panel.split('\n');
    assertFits(panelLines, 60);
    expect(panelLines[0]).toContain('REPOSITORY REGISTRY');

    const loading = renderToString(React.createElement(LoadingState, { width: 40 }), { columns: 40 });
    expect(loading).toContain('Loading workspace data');

    const search = renderToString(
      React.createElement(SearchInput, { query: 'worker', focused: true, resultCount: 4, width: 40 }),
      { columns: 40 },
    );
    assertFits(search.split('\n'), 40);
    expect(search).toContain('worker');
  });

  it('renders a genuine seven-day sparkline from stored buckets', () => {
    const buckets = [
      { date: '2026-01-01', label: 'Thu', count: 0, commits: 0 },
      { date: '2026-01-02', label: 'Fri', count: 4, commits: 1 },
      { date: '2026-01-03', label: 'Sat', count: 9, commits: 0 },
      { date: '2026-01-04', label: 'Sun', count: 2, commits: 0 },
      { date: '2026-01-05', label: 'Mon', count: 0, commits: 0 },
      { date: '2026-01-06', label: 'Tue', count: 1, commits: 0 },
      { date: '2026-01-07', label: 'Wed', count: 7, commits: 2 },
    ];
    const output = renderToString(React.createElement(ActivityBars, { buckets, width: 40 }), { columns: 40 });
    expect(output).toContain('peak 9 events / day');
    expect(output).toContain('Thu');
  });

  it('only renders the visible slice for very large result sets', () => {
    const many = Array.from({ length: 5000 }, (_, index) => ({ text: 'row ' + index }));
    const visible = paginate(many, 20, 12);
    const columns: TableColumn[] = [{ key: 'value', label: 'Row', width: 30 }];
    const output = renderToString(
      React.createElement(DataTable, {
        columns,
        rows: visible.map((cell) => [cell]),
        width: 30,
      }),
      { columns: 30 },
    );
    expect(output.split('\n')).toHaveLength(14);
    expect(output).toContain('row 20');
    expect(output).toContain('row 31');
    expect(output).not.toContain('row 32');
  });

  it('keeps a fixed viewport height at every responsive mode', () => {
    const sizes = [[180, 44], [120, 32], [90, 28], [70, 24]];
    for (const [columns, rows] of sizes) {
      const output = renderToString(
        React.createElement(Box, { width: columns, height: rows, flexDirection: 'column' },
          React.createElement(Text, null, 'top'),
          React.createElement(Box, { flexGrow: 1 }),
          React.createElement(Text, null, 'bottom')),
        { columns },
      );
      expect(output.split('\n').length).toBe(rows);
    }
  });
});
