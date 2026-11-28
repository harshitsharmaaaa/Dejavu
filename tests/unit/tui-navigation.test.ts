import { describe, expect, it } from 'vitest';
import {
  adjacentView,
  initialNavigationState,
  keyInfo,
  navigationReducer,
  resolveKeyAction,
  viewForDigit,
} from '../../src/tui/lib/navigation.js';

describe('TUI navigation state', () => {
  it('maps number keys to primary and system sections', () => {
    expect(viewForDigit('1')).toBe('overview');
    expect(viewForDigit('4')).toBe('prs');
    expect(viewForDigit('9')).toBe('diagnostics');
    expect(viewForDigit('x')).toBeNull();
    expect(adjacentView('overview', -1)).toBe('diagnostics');
  });

  it('resets selection when changing section', () => {
    const start = { ...initialNavigationState, view: 'prs' as const, cursor: 12, filterIndex: 3 };
    const next = navigationReducer(start, { type: 'goto', view: 'git' });
    expect(next.view).toBe('git');
    expect(next.cursor).toBe(0);
    expect(next.filterIndex).toBe(0);
    expect(next.overlay).toBe('none');
  });

  it('cycles filter tabs with a caller-supplied count', () => {
    let state = initialNavigationState;
    state = navigationReducer(state, { type: 'tab', delta: 1, count: 3 });
    expect(state.filterIndex).toBe(1);
    state = navigationReducer(state, { type: 'tab', delta: -1, count: 3 });
    expect(state.filterIndex).toBe(0);
    state = navigationReducer(state, { type: 'tab', delta: -1, count: 3 });
    expect(state.filterIndex).toBe(2);
    expect(navigationReducer(state, { type: 'set-filter', index: 1 }).filterIndex).toBe(1);
  });

  it('clamps the cursor with an explicit set action', () => {
    const state = navigationReducer(initialNavigationState, { type: 'set-cursor', value: 42 });
    expect(state.cursor).toBe(42);
    expect(navigationReducer(state, { type: 'home' }).cursor).toBe(0);
    expect(navigationReducer(state, { type: 'end', count: 25 }).cursor).toBe(24);
    expect(navigationReducer(state, { type: 'page', delta: 1, pageSize: 10 }).cursor).toBe(52);
  });

  it('supports inline search focus, typing and backspace in any list view', () => {
    let state = navigationReducer(initialNavigationState, { type: 'focus-search' });
    expect(state.searchFocused).toBe(true);
    expect(state.view).toBe('overview');

    state = navigationReducer(state, { type: 'query-change', value: 'trace' });
    expect(state.query).toBe('trace');
    state = navigationReducer(state, { type: 'query-backspace' });
    expect(state.query).toBe('trac');
    state = navigationReducer(state, { type: 'blur-search' });
    expect(state.searchFocused).toBe(false);
  });

  it('treats printable characters as query input only while focused', () => {
    const focused = { ...initialNavigationState, view: 'search' as const, searchFocused: true, query: 'ab' };
    expect(resolveKeyAction('q', keyInfo(), focused)).toEqual({ type: 'query-change', value: 'abq' });
    expect(resolveKeyAction('x', keyInfo(), initialNavigationState)).toBeNull();
    expect(resolveKeyAction('q', keyInfo(), initialNavigationState)).toEqual({ type: 'quit' });
    expect(resolveKeyAction('c', keyInfo({ ctrl: true }), initialNavigationState)).toBeNull();
  });

  it('routes overlays and confirmation keys before global shortcuts', () => {
    const help = { ...initialNavigationState, overlay: 'help' as const };
    expect(resolveKeyAction('1', keyInfo(), help)).toBeNull();
    expect(resolveKeyAction('Escape', keyInfo({ escape: true }), help)).toEqual({ type: 'overlay', overlay: 'none' });

    const confirming = { ...initialNavigationState, overlay: 'confirm-pause' as const };
    expect(resolveKeyAction('Escape', keyInfo({ escape: true }), confirming)).toEqual({ type: 'overlay', overlay: 'none' });
    expect(resolveKeyAction('?', keyInfo(), confirming)).toBeNull();
  });

  it('maps global shortcuts consistently', () => {
    expect(resolveKeyAction('?', keyInfo(), initialNavigationState)).toEqual({ type: 'overlay', overlay: 'help' });
    expect(resolveKeyAction('/', keyInfo(), initialNavigationState)).toEqual({ type: 'focus-search' });
    expect(resolveKeyAction('r', keyInfo(), initialNavigationState)).toEqual({ type: 'refresh' });
    expect(resolveKeyAction('p', keyInfo(), initialNavigationState)).toEqual({ type: 'overlay', overlay: 'confirm-pause' });
    expect(resolveKeyAction('Enter', keyInfo({ return: true }), initialNavigationState)).toEqual({ type: 'open-detail' });
  });
});
