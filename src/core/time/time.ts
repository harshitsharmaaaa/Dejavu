export function nowUTC(): Date {
  return new Date();
}

export function toUTCISOString(date: Date = new Date()): string {
  return date.toISOString();
}

export function fromUTC(iso: string): Date {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new Error('Invalid UTC timestamp: ' + iso);
  return d;
}

export function formatLocalTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const datePart = [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-');
  const timePart = [pad(date.getHours()), pad(date.getMinutes()), pad(date.getSeconds())].join(':');
  return datePart + ' ' + timePart;
}

export function formatRelative(date: Date, now: Date = new Date()): string {
  const diffMs = now.getTime() - date.getTime();
  const abs = Math.abs(diffMs);
  const minutes = Math.floor(abs / 60000);
  const hours = Math.floor(abs / 3600000);
  const days = Math.floor(abs / 86400000);
  let value: string;
  if (minutes < 1) { value = 'just now'; }
  else if (minutes < 60) { value = minutes + ' minute' + (minutes === 1 ? '' : 's') + ' ago'; }
  else if (hours < 24) { value = hours + ' hour' + (hours === 1 ? '' : 's') + ' ago'; }
  else { value = days + ' day' + (days === 1 ? '' : 's') + ' ago'; }
  if (diffMs >= 0) { return value; }
  const prefix = diffMs > 0 ? '' : 'in ';
  return prefix + value.replace(' ago', '');
}