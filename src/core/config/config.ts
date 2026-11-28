import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { dirname, join } from 'path';
import { homedir } from 'os';
import { getConfigPath } from '../paths/paths.js';

export interface AppConfig {
  scanRoots: string[];
  exclusions: string[];
  retention: { commandsDays: number | null };
  tracking: { enabled: boolean; paused: boolean };
  github: { autoSync: boolean };
}

export const defaultConfig: AppConfig = {
  scanRoots: [],
  exclusions: ['node_modules', '.git', 'dist', 'build', 'out', 'coverage', 'vendor', '__pycache__'],
  retention: { commandsDays: 365 },
  tracking: { enabled: false, paused: false },
  github: { autoSync: true },
};

export function loadConfig(path: string = getConfigPath()): AppConfig {
  try {
    const raw = readFileSync(path, 'utf-8');
    const parsed = JSON.parse(raw);
    return {
      scanRoots: Array.isArray(parsed.scanRoots) ? parsed.scanRoots : [],
      exclusions: Array.isArray(parsed.exclusions) ? parsed.exclusions : defaultConfig.exclusions,
      retention: { commandsDays: typeof parsed.retention?.commandsDays === 'number' ? parsed.retention.commandsDays : 365 },
      tracking: { enabled: parsed.tracking?.enabled === true, paused: parsed.tracking?.paused === true },
      github: { autoSync: parsed.github?.autoSync !== false },
    };
  } catch {
    return { ...defaultConfig };
  }
}

export function saveConfig(config: AppConfig, path: string = getConfigPath()): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(config, null, 2), 'utf-8');
}

export function getDefaultScanRoots(): string[] {
  const home = process.env.USERPROFILE || homedir();
  const candidates = [
    join(home, 'Desktop', 'Learning'),
    join(home, 'Projects'),
    join(home, 'Development'),
    join(home, 'source'),
    join(home, 'repos'),
    join(home, 'Desktop'),
    join(home, 'Documents'),
  ];
  return candidates.filter((candidate) => existsSync(candidate));
}