/** Pure text helpers shared by search, tables and detail views. */

import type { SearchResult } from '../types.js';

export function normalizeQuery(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function truncate(value: string, width: number, ellipsis = '…'): string {
  if (width <= 0) return '';
  const clean = value.replace(/\s+/g, ' ').trim();
  if (clean.length <= width) return clean;
  if (width === 1) return ellipsis.slice(0, 1);
  return clean.slice(0, width - 1) + ellipsis;
}

export function pad(value: string, width: number): string {
  const clean = value.slice(0, width);
  return clean + ' '.repeat(Math.max(0, width - clean.length));
}

export function resultCategoryLabel(result: SearchResult): string {
  switch (result.category) {
    case 'command': return 'COMMAND';
    case 'pull-request': return 'PR';
    case 'project': return 'PROJECT';
    case 'commit': return 'COMMIT';
    case 'session': return 'SESSION';
    case 'branch': return 'BRANCH';
    case 'file': return 'FILE';
    case 'review': return 'REVIEW';
    case 'repository': return 'REPO';
    default: return 'EVENT';
  }
}

export function groupByDate<T>(items: T[], dateOf: (item: T) => string): Array<{ key: string; items: T[] }> {
  const groups: Array<{ key: string; items: T[] }> = [];
  const index = new Map<string, number>();
  for (const item of items) {
    const key = dateOf(item);
    const existing = index.get(key);
    if (existing === undefined) {
      index.set(key, groups.length);
      groups.push({ key, items: [item] });
    } else {
      groups[existing].items.push(item);
    }
  }
  return groups;
}

/** Local calendar date key; the UI never displays raw UTC date boundaries. */
export function localDateKey(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'unknown';
  const pad2 = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function localDateLabel(iso: string, now = new Date()): string {
  const key = localDateKey(iso);
  const nowKey = localDateKey(now.toISOString());
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const yesterdayKey = localDateKey(yesterday.toISOString());
  if (key === nowKey) return 'TODAY';
  if (key === yesterdayKey) return 'YESTERDAY';
  return key;
}

export function localTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '--:--';
  const pad2 = (value: number) => String(value).padStart(2, '0');
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function relativeTime(iso: string | null, now = new Date()): string {
  if (!iso) return 'unknown';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'unknown';
  const diff = now.getTime() - date.getTime();
  if (diff < 0) return 'in the future';
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return localDateKey(iso);
}

export function healthLabel(value: unknown, stale = false): string {
  if (value === null || value === undefined || value === '') return 'UNKNOWN';
  if (stale) return 'STALE';
  return String(value);
}

export function formatCount(value: number, unavailable = false): string {
  return unavailable ? '—' : String(value);
}
