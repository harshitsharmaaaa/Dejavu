import { describe, expect, it } from 'vitest';
import { formatLocalTimestamp, formatRelative, nowUTC, toUTCISOString } from '../../src/core/time/time.js';

describe('time helpers', () => {
  it('formats UTC ISO timestamps', () => {
    expect(toUTCISOString(new Date('2026-11-28T09:15:00.000Z'))).toBe('2026-11-28T09:15:00.000Z');
  });

  it('formats local timestamps', () => {
    const formatted = formatLocalTimestamp(new Date('2026-11-28T09:15:00.000Z'));
    expect(formatted).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);
  });

  it('computes relative time', () => {
    const now = new Date('2026-11-28T10:00:00.000Z');
    expect(formatRelative(new Date(now.getTime() - 30_000), now)).toBe('just now');
    expect(formatRelative(new Date(now.getTime() - 60_000), now)).toBe('1 minute ago');
  });
});