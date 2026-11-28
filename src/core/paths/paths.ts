import { join } from 'path';
import { homedir } from 'os';

export function getAppDataDir(): string {
  const base = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
  return join(base, 'dejavu');
}

export function getDatabasePath(): string {
  return join(getAppDataDir(), 'data', 'dejavu.db');
}

export function getLogPath(): string {
  return join(getAppDataDir(), 'logs', 'dejavu.jsonl');
}

export function getConfigPath(): string {
  return join(getAppDataDir(), 'config.json');
}