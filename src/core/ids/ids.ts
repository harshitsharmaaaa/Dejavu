import { randomUUID } from 'crypto';

export function generateId(prefix = ''): string {
  return prefix ? prefix + '_' + randomUUID() : randomUUID();
}