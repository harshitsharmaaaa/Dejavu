import { describe, expect, it } from 'vitest';
import { buildProgram } from '../../src/cli/program.js';
import { shouldCollectFresh } from '../../src/cli/commands/recall.js';
import { NAV_ITEMS, viewForDigit, adjacentView, initialNavigationState } from '../../src/tui/lib/navigation.js';
import { itemCountForView } from '../../src/tui/lib/filters.js';
import { emptySnapshot } from '../../src/tui/data/queries.js';
import { VERSION } from '../../src/core/version.js';

describe('v0.3 CLI and TUI integration', () => {
  it('registers every v0.3 command and nested subcommand', () => {
    const program = buildProgram();
    const names = program.commands.map((c) => c.name());
    for (const expected of [
      'briefing', 'recall', 'resume', 'sessions', 'session', 'contributions',
      'attention', 'settings', 'config', 'privacy', 'cleanup', 'db',
      'backup', 'restore', 'report', 'git', 'branches', 'prs',
    ]) {
      expect(names).toContain(expected);
    }
    const git = program.commands.find((c) => c.name() === 'git')!;
    expect(git.commands.map((c) => c.name())).toEqual(expect.arrayContaining(['status', 'overview', 'changes']));
    const db = program.commands.find((c) => c.name() === 'db')!;
    expect(db.commands.map((c) => c.name())).toEqual(expect.arrayContaining(['stats', 'optimize', 'integrity']));
    expect(VERSION).toBe('0.4.0');
  });

  it('honours Commander --no-fresh parsing for recall', () => {
    expect(shouldCollectFresh({})).toBe(true);
    expect(shouldCollectFresh({ fresh: false })).toBe(false);
    expect(shouldCollectFresh({ fresh: true })).toBe(true);
    expect(shouldCollectFresh({ noFresh: true })).toBe(false);
  });

  it('keeps backward-compatible digit shortcuts and adds service-backed views', () => {
    expect(viewForDigit('1')).toBe('overview');
    expect(viewForDigit('9')).toBe('diagnostics');
    expect(adjacentView('overview', -1)).toBe('diagnostics');
    expect(viewForDigit('b')).toBe('briefing');
    expect(viewForDigit('a')).toBe('attention');
    expect(viewForDigit('c')).toBe('contributions');
    expect(viewForDigit('v')).toBe('privacy');
    expect(viewForDigit('d')).toBe('database');
    const ids = NAV_ITEMS.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids[ids.length - 1]).toBe('diagnostics');
  });

  it('treats new views as non-list views with safe cursor bounds', () => {
    const snapshot = emptySnapshot();
    for (const view of ['briefing', 'attention', 'contributions', 'privacy', 'database'] as const) {
      expect(itemCountForView(view, snapshot)).toBe(0);
    }
    expect(initialNavigationState.view).toBe('overview');
  });
});
