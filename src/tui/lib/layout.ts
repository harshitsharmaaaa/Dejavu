/**
 * Pure responsive layout calculations.
 *
 * Nothing in this module touches React, Ink or the database, so it can be
 * unit tested directly. The terminal dimensions are the only input.
 */

export type LayoutMode = 'wide' | 'medium' | 'narrow' | 'minimal';
export type SidebarMode = 'full' | 'compact' | 'hidden';

export interface Layout {
  mode: LayoutMode;
  columns: number;
  rows: number;
  sidebarMode: SidebarMode;
  sidebarWidth: number;
  contentWidth: number;
  contentHeight: number;
  headerHeight: number;
  statusHeight: number;
  metricColumns: number;
  contentColumns: 1 | 2;
  tableColumns: number;
  pageSize: number;
  showSecondary: boolean;
  showSparkline: boolean;
  showDetails: boolean;
  showResizeHint: boolean;
  compact: boolean;
}

export const LAYOUT_THRESHOLDS = {
  minimalColumns: 80,
  narrowColumns: 100,
  wideColumns: 140,
  minimalRows: 18,
  compactRows: 24,
  fullRows: 30,
} as const;

export function layoutMode(columns: number, rows: number): LayoutMode {
  if (columns < LAYOUT_THRESHOLDS.minimalColumns || rows < LAYOUT_THRESHOLDS.minimalRows) return 'minimal';
  if (columns < LAYOUT_THRESHOLDS.narrowColumns) return 'narrow';
  if (columns < LAYOUT_THRESHOLDS.wideColumns) return 'medium';
  return 'wide';
}

export function computeLayout(rawColumns: number, rawRows: number): Layout {
  const columns = Math.max(20, Math.floor(rawColumns || 80));
  const rows = Math.max(10, Math.floor(rawRows || 24));
  const mode = layoutMode(columns, rows);

  const headerHeight = mode === 'minimal' ? 2 : 3;
  const statusHeight = mode === 'minimal' ? 1 : 2;

  let sidebarMode: SidebarMode = 'full';
  let sidebarWidth = 28;
  let metricColumns = 4;
  let contentColumns: 1 | 2 = 2;
  let tableColumns = 5;

  if (mode === 'minimal') {
    sidebarMode = 'hidden';
    sidebarWidth = 0;
    metricColumns = columns >= 60 ? 2 : 1;
    contentColumns = 1;
    tableColumns = 2;
  } else if (mode === 'narrow') {
    sidebarMode = 'compact';
    sidebarWidth = 18;
    metricColumns = 2;
    contentColumns = 1;
    tableColumns = 3;
  } else if (mode === 'medium') {
    sidebarMode = 'full';
    sidebarWidth = 24;
    metricColumns = 2;
    contentColumns = 2;
    tableColumns = 4;
  }

  const contentWidth = Math.max(20, columns - sidebarWidth - 2);
  const contentHeight = Math.max(4, rows - headerHeight - statusHeight);

  // Rows consumed by a typical list view: title (2), filter line (1),
  // panel border (2), table header + separator (2).
  const pageSize = Math.max(1, contentHeight - 7);

  return {
    mode,
    columns,
    rows,
    sidebarMode,
    sidebarWidth,
    contentWidth,
    contentHeight,
    headerHeight,
    statusHeight,
    metricColumns,
    contentColumns,
    tableColumns,
    pageSize,
    showSecondary: rows >= LAYOUT_THRESHOLDS.fullRows,
    showSparkline: rows >= LAYOUT_THRESHOLDS.compactRows && mode !== 'minimal',
    showDetails: rows >= LAYOUT_THRESHOLDS.fullRows,
    showResizeHint: columns < LAYOUT_THRESHOLDS.minimalColumns,
    compact: mode === 'minimal' || mode === 'narrow',
  };
}

/** Visible window for a cursor, clamped to the available item count. */
export function viewportForCursor(cursor: number, count: number, pageSize: number): { start: number; end: number } {
  const size = Math.max(1, pageSize);
  const total = Math.max(0, count);
  const safeCursor = total === 0 ? 0 : Math.min(Math.max(0, cursor), total - 1);
  let start = Math.floor(safeCursor / size) * size;
  if (start >= total) start = Math.max(0, total - size);
  return { start, end: Math.min(total, start + size) };
}

export function clampCursor(cursor: number, count: number): number {
  if (count <= 0) return 0;
  return Math.min(Math.max(0, cursor), count - 1);
}

/** Visible data rows inside a Panel body of the given height (borders + table header excluded). */
export function panelRows(panelBodyHeight: number): number {
  return Math.max(1, Math.floor(panelBodyHeight) - 4);
}

/** How many metric cards fit on one row. */
export function metricLayout(columns: number, count: number): Array<number> {
  const { metricColumns } = computeLayout(columns, 24);
  const perRow = Math.max(1, metricColumns);
  const rows: number[] = [];
  for (let i = 0; i < count; i += perRow) rows.push(Math.min(perRow, count - i));
  return rows;
}
