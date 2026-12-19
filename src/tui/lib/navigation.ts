/** Pure navigation model for the full-screen application. */

import type { ViewId } from '../types.js';

export interface NavItem {
  id: ViewId;
  label: string;
  short: string;
  digit: string;
  group: 'workspace' | 'system';
}

export const NAV_ITEMS: NavItem[] = [
  { id: 'overview', label: 'Overview', short: 'OV', digit: '1', group: 'workspace' },
  { id: 'projects', label: 'Projects', short: 'PJ', digit: '2', group: 'workspace' },
  { id: 'git', label: 'Git', short: 'GT', digit: '3', group: 'workspace' },
  { id: 'prs', label: 'Pull Requests', short: 'PR', digit: '4', group: 'workspace' },
  { id: 'followups', label: 'PR Follow-ups', short: 'FU', digit: 'F', group: 'workspace' },
  { id: 'timeline', label: 'Timeline', short: 'TL', digit: '5', group: 'workspace' },
  { id: 'search', label: 'Search', short: 'SE', digit: '6', group: 'workspace' },
  { id: 'sessions', label: 'Sessions', short: 'SS', digit: '7', group: 'workspace' },
  { id: 'briefing', label: 'Briefing', short: 'BR', digit: 'b', group: 'workspace' },
  { id: 'attention', label: 'Attention', short: 'AT', digit: 'a', group: 'workspace' },
  { id: 'contributions', label: 'Contributions', short: 'CT', digit: 'c', group: 'workspace' },
  { id: 'privacy', label: 'Privacy', short: 'PV', digit: 'v', group: 'system' },
  { id: 'database', label: 'Database', short: 'DB', digit: 'd', group: 'system' },
  { id: 'settings', label: 'Settings', short: 'ST', digit: '8', group: 'system' },
  { id: 'diagnostics', label: 'Diagnostics', short: 'DG', digit: '9', group: 'system' },
];

export type Overlay = 'none' | 'help' | 'detail' | 'confirm-pause';

export interface NavigationState {
  view: ViewId;
  cursor: number;
  filterIndex: number;
  sortIndex: number;
  gitTab: number;
  timelineFilter: number;
  searchFocused: boolean;
  query: string;
  overlay: Overlay;
  detailScroll: number;
}

export type NavigationAction =
  | { type: 'goto'; view: ViewId }
  | { type: 'move'; delta: number }
  | { type: 'page'; delta: number; pageSize: number }
  | { type: 'home' }
  | { type: 'end'; count: number }
  | { type: 'set-cursor'; value: number }
  | { type: 'tab'; delta: number; count: number }
  | { type: 'set-filter'; index: number }
  | { type: 'sort' }
  | { type: 'focus-search' }
  | { type: 'blur-search' }
  | { type: 'query-change'; value: string }
  | { type: 'query-backspace' }
  | { type: 'overlay'; overlay: Overlay }
  | { type: 'open-detail' }
  | { type: 'detail-scroll'; delta: number }
  | { type: 'quit' }
  | { type: 'refresh' };

export const initialNavigationState: NavigationState = {
  view: 'overview',
  cursor: 0,
  filterIndex: 0,
  sortIndex: 0,
  gitTab: 0,
  timelineFilter: 0,
  searchFocused: false,
  query: '',
  overlay: 'none',
  detailScroll: 0,
};

export function viewForDigit(digit: string): ViewId | null {
  return NAV_ITEMS.find((item) => item.digit === digit)?.id ?? null;
}

export function viewIndex(view: ViewId): number {
  return NAV_ITEMS.findIndex((item) => item.id === view);
}

export function adjacentView(view: ViewId, delta: number): ViewId {
  const index = viewIndex(view);
  const next = (index + delta + NAV_ITEMS.length) % NAV_ITEMS.length;
  return NAV_ITEMS[next].id;
}

export function navigationReducer(state: NavigationState, action: NavigationAction): NavigationState {
  switch (action.type) {
    case 'goto':
      return {
        ...state,
        view: action.view,
        cursor: 0,
        filterIndex: 0,
        detailScroll: 0,
        overlay: 'none',
        searchFocused: action.view === 'search',
      };
    case 'move':
      return { ...state, cursor: Math.max(0, state.cursor + action.delta), overlay: 'none', detailScroll: 0 };
    case 'page':
      return {
        ...state,
        cursor: Math.max(0, state.cursor + action.delta * Math.max(1, action.pageSize)),
        detailScroll: 0,
      };
    case 'home':
      return { ...state, cursor: 0, detailScroll: 0 };
    case 'set-cursor':
      return { ...state, cursor: Math.max(0, action.value) };
    case 'end':
      return { ...state, cursor: Math.max(0, action.count - 1), detailScroll: 0 };
    case 'tab':
      return { ...state, filterIndex: (state.filterIndex + action.delta + action.count) % action.count, cursor: 0 };
    case 'set-filter':
      return { ...state, filterIndex: action.index, cursor: 0 };
    case 'sort':
      return { ...state, sortIndex: (state.sortIndex + 1) % 4, cursor: 0 };
    case 'focus-search':
      return { ...state, searchFocused: true, overlay: 'none', cursor: 0 };
    case 'blur-search':
      return { ...state, searchFocused: false };
    case 'query-change':
      return { ...state, query: action.value, searchFocused: true, cursor: 0 };
    case 'query-backspace':
      return { ...state, query: state.query.slice(0, -1), searchFocused: true, cursor: 0 };
    case 'overlay':
      return { ...state, overlay: action.overlay, detailScroll: 0 };
    case 'open-detail':
      return { ...state, overlay: 'detail', detailScroll: 0 };
    case 'detail-scroll':
      return { ...state, detailScroll: Math.max(0, state.detailScroll + action.delta) };
    case 'quit':
    case 'refresh':
      return state;
    default:
      return state;
  }
}

/** Minimal key description so keyboard mapping stays testable outside Ink. */
export interface KeyInfo {
  upArrow: boolean;
  downArrow: boolean;
  leftArrow: boolean;
  rightArrow: boolean;
  pageUp: boolean;
  pageDown: boolean;
  home: boolean;
  end: boolean;
  tab: boolean;
  backspace: boolean;
  return: boolean;
  escape: boolean;
  ctrl: boolean;
  meta: boolean;
}

export function keyInfo(partial: Partial<KeyInfo> = {}): KeyInfo {
  return {
    upArrow: false, downArrow: false, leftArrow: false, rightArrow: false,
    pageUp: false, pageDown: false, home: false, end: false, tab: false,
    backspace: false, return: false, escape: false, ctrl: false, meta: false,
    ...partial,
  };
}

/**
 * Translate a keystroke into a navigation action. Returning null means the
 * key is not a global binding (for example, a printable character on a list
 * view, which the view may ignore).
 */
export function resolveKeyAction(input: string, key: KeyInfo, state: NavigationState): NavigationAction | null {
  if (state.overlay !== 'none') {
    if (key.escape || key.backspace || input.toLowerCase() === 'q') {
      return { type: 'overlay', overlay: 'none' };
    }
    if (state.overlay === 'detail') {
      if (key.upArrow) return { type: 'detail-scroll', delta: -1 };
      if (key.downArrow) return { type: 'detail-scroll', delta: 1 };
      if (key.pageUp) return { type: 'detail-scroll', delta: -6 };
      if (key.pageDown) return { type: 'detail-scroll', delta: 6 };
    }
    return null;
  }

  if (state.searchFocused) {
    if (key.escape) return { type: 'blur-search' };
    if (key.tab) return { type: 'blur-search' };
    if (key.backspace) return { type: 'query-backspace' };
    if (key.return) return state.view === 'search' ? { type: 'refresh' } : { type: 'blur-search' };
    if (input.length === 1 && !key.ctrl && !key.meta && input !== '\r' && input !== '\n') {
      return { type: 'query-change', value: state.query + input };
    }
  }

  if (key.ctrl || key.meta) return null;

  if (input === '?') return { type: 'overlay', overlay: 'help' };
  if (input.toLowerCase() === 'q') return { type: 'quit' };
  if (input === '/') return { type: 'focus-search' };
  if (input.toLowerCase() === 'r') return { type: 'refresh' };
  if (input.toLowerCase() === 'p') return { type: 'overlay', overlay: 'confirm-pause' };

  const digitView = viewForDigit(input);
  if (digitView) return { type: 'goto', view: digitView };

  if (key.upArrow) return { type: 'move', delta: -1 };
  if (key.downArrow) return { type: 'move', delta: 1 };
  if (key.pageUp) return { type: 'page', delta: -1, pageSize: 10 };
  if (key.pageDown) return { type: 'page', delta: 1, pageSize: 10 };
  if (key.home) return { type: 'home' };
  if (key.end) return { type: 'end', count: 0 };

  if (key.leftArrow) return { type: 'tab', delta: -1, count: 2 };
  if (key.rightArrow) return { type: 'tab', delta: 1, count: 2 };

  if (key.return) return { type: 'open-detail' };
  if (input.toLowerCase() === 'f') return { type: 'tab', delta: 1, count: 2 };
  if (input.toLowerCase() === 's' && state.view === 'prs') return { type: 'sort' };
  if (key.escape) return { type: 'goto', view: 'overview' };

  return null;
}
