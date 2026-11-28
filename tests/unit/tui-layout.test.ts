import { describe, expect, it } from 'vitest';
import { clampCursor, computeLayout, layoutMode, viewportForCursor } from '../../src/tui/lib/layout.js';

describe('TUI responsive layout', () => {
  it('uses the full terminal width and height for every mode', () => {
    const sizes = [[200, 50], [160, 40], [120, 32], [90, 28], [72, 24], [50, 14]];
    for (const [columns, rows] of sizes) {
      const layout = computeLayout(columns, rows);
      expect(layout.columns).toBe(columns);
      expect(layout.rows).toBe(rows);
      expect(layout.contentWidth).toBeGreaterThan(0);
      expect(layout.contentWidth).toBeLessThan(columns);
      expect(layout.contentHeight).toBeGreaterThan(0);
      expect(layout.contentWidth + layout.sidebarWidth + 2).toBeLessThanOrEqual(columns);
      expect(layout.pageSize).toBeGreaterThan(0);
    }
  });

  it('selects the documented responsive modes', () => {
    expect(layoutMode(180, 40)).toBe('wide');
    expect(layoutMode(140, 30)).toBe('wide');
    expect(layoutMode(120, 30)).toBe('medium');
    expect(layoutMode(90, 28)).toBe('narrow');
    expect(layoutMode(70, 24)).toBe('minimal');
    expect(layoutMode(160, 12)).toBe('minimal');
  });

  it('adapts sidebar, metrics and tables to terminal width', () => {
    const wide = computeLayout(180, 40);
    const medium = computeLayout(120, 32);
    const narrow = computeLayout(90, 28);
    const minimal = computeLayout(70, 24);

    expect(wide.sidebarMode).toBe('full');
    expect(wide.metricColumns).toBe(4);
    expect(wide.contentColumns).toBe(2);

    expect(medium.sidebarMode).toBe('full');
    expect(medium.metricColumns).toBe(2);
    expect(medium.contentColumns).toBe(2);

    expect(narrow.sidebarMode).toBe('compact');
    expect(narrow.metricColumns).toBe(2);
    expect(narrow.contentColumns).toBe(1);

    expect(minimal.sidebarMode).toBe('hidden');
    expect(minimal.showResizeHint).toBe(true);
    expect(minimal.contentColumns).toBe(1);
  });

  it('keeps the cursor inside a viewport and pages correctly', () => {
    expect(viewportForCursor(0, 30, 8)).toEqual({ start: 0, end: 8 });
    expect(viewportForCursor(9, 30, 8)).toEqual({ start: 8, end: 16 });
    expect(viewportForCursor(29, 30, 8)).toEqual({ start: 24, end: 30 });
    expect(viewportForCursor(99, 10, 8)).toEqual({ start: 8, end: 10 });
    expect(viewportForCursor(0, 0, 8)).toEqual({ start: 0, end: 0 });
    expect(clampCursor(99, 10)).toBe(9);
    expect(clampCursor(3, 0)).toBe(0);
  });

  it('never returns empty or inverted dimensions for degenerate terminals', () => {
    const layout = computeLayout(0, 0);
    expect(layout.columns).toBeGreaterThanOrEqual(20);
    expect(layout.rows).toBeGreaterThanOrEqual(10);
    expect(layout.contentHeight).toBeGreaterThan(0);
  });
});
