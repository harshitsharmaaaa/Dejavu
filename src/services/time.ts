/** Time windows and freshness classification shared by every intelligence service. */

export type Freshness = 'fresh' | 'stale' | 'unknown';

export function startOfLocalDay(date: Date = new Date()): Date {
  const d = new Date(date.getTime());
  d.setHours(0, 0, 0, 0);
  return d;
}

export function startOfLocalWeek(date: Date = new Date()): Date {
  const d = new Date(date.getTime());
  const day = d.getDay();
  d.setDate(d.getDate() - (day === 0 ? 6 : day - 1));
  d.setHours(0, 0, 0, 0);
  return d;
}

export function startOfLocalMonth(date: Date = new Date()): Date {
  const d = new Date(date.getTime());
  d.setDate(1);
  d.setHours(0, 0, 0, 0);
  return d;
}

export function dayWindow(date: Date = new Date()): { from: string; to: string } {
  const from = startOfLocalDay(date).toISOString();
  return { from, to: new Date(date.getTime()).toISOString() };
}

export function weekWindow(date: Date = new Date()): { from: string; to: string } {
  return { from: startOfLocalWeek(date).toISOString(), to: new Date(date.getTime()).toISOString() };
}

export function classifyFreshness(
  lastSyncAt: string | null | undefined,
  now: Date = new Date(),
  staleAfterHours = 24,
): { freshness: Freshness; ageMs: number | null; label: string } {
  if (!lastSyncAt) return { freshness: 'unknown', ageMs: null, label: 'never synchronized' };
  const timestamp = new Date(lastSyncAt).getTime();
  if (!Number.isFinite(timestamp)) return { freshness: 'unknown', ageMs: null, label: 'invalid synchronization timestamp' };
  const ageMs = Math.max(0, now.getTime() - timestamp);
  const hours = ageMs / 3_600_000;
  if (hours > staleAfterHours) {
    return { freshness: 'stale', ageMs, label: `stale (${Math.floor(hours)}h old)` };
  }
  return { freshness: 'fresh', ageMs, label: 'fresh' };
}

export type DurationKind = 'observed' | 'inferred' | 'unavailable';

export function observedDuration(
  startedAt: string | null | undefined,
  endedAt: string | null | undefined,
): { kind: DurationKind; minutes: number | null; label: string } {
  if (!startedAt) return { kind: 'unavailable', minutes: null, label: 'unavailable (no start observation)' };
  const start = new Date(startedAt).getTime();
  if (!Number.isFinite(start)) return { kind: 'unavailable', minutes: null, label: 'unavailable (invalid start)' };
  if (!endedAt) return { kind: 'unavailable', minutes: null, label: 'unavailable (no end observation)' };
  const end = new Date(endedAt).getTime();
  if (!Number.isFinite(end)) return { kind: 'unavailable', minutes: null, label: 'unavailable (invalid end)' };
  const minutes = Math.max(0, Math.round((end - start) / 60_000));
  return {
    kind: 'observed',
    minutes,
    label: `${minutes} min (observed span; not productive time)`,
  };
}

export function inferredDurationFromCommands(
  startedAt: string | null | undefined,
  lastCommandAt: string | null | undefined,
): { kind: DurationKind; minutes: number | null; label: string } {
  if (!startedAt || !lastCommandAt) return { kind: 'unavailable', minutes: null, label: 'unavailable' };
  const start = new Date(startedAt).getTime();
  const last = new Date(lastCommandAt).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(last) || last < start) {
    return { kind: 'unavailable', minutes: null, label: 'unavailable' };
  }
  const minutes = Math.max(0, Math.round((last - start) / 60_000));
  return { kind: 'inferred', minutes, label: `~${minutes} min (inferred from last observed activity; includes idle time)` };
}
