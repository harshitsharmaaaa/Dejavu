import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { dirname } from 'path';
import { getConfigPath, getExistingScanRoots } from '../paths/paths.js';

export interface AppConfig {
  scanRoots: string[];
  exclusions: string[];
  retention: { commandsDays: number | null; fileEventsDays: number | null; activityEventsDays: number | null; sessionsDays: number | null };
  tracking: { enabled: boolean; paused: boolean; shellIntegration: boolean; fileMonitoring: boolean; commandRedaction: boolean; behavior: 'observed-only' };
  github: { autoSync: boolean; syncIntervalHours: number; conversationLimit: number };
  history: { importOnInit: boolean };
  /** Project paths opted out of all future collection (authoritative for the shell hook). */
  optedOutProjects: string[];
}

export const defaultConfig: AppConfig = {
  scanRoots: [],
  exclusions: ['node_modules', '.git', 'dist', 'build', 'out', 'coverage', 'vendor', '__pycache__'],
  retention: { commandsDays: 365, fileEventsDays: 365, activityEventsDays: 365, sessionsDays: null },
  tracking: {
    enabled: false, paused: false, shellIntegration: false,
    fileMonitoring: false, commandRedaction: true, behavior: 'observed-only',
  },
  github: { autoSync: true, syncIntervalHours: 24, conversationLimit: 0 },
  history: { importOnInit: true },
  optedOutProjects: [],
};

function numberOrNull(value: unknown, fallback: number | null): number | null {
  if (value === null) return null;
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function loadConfig(path: string = getConfigPath()): AppConfig {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf-8')) as Record<string, unknown>;
    const retention = (parsed.retention || {}) as Record<string, unknown>;
    const tracking = (parsed.tracking || {}) as Record<string, unknown>;
    const github = (parsed.github || {}) as Record<string, unknown>;
    const history = (parsed.history || {}) as Record<string, unknown>;
    return {
      scanRoots: Array.isArray(parsed.scanRoots) ? parsed.scanRoots.map(String) : [],
      exclusions: Array.isArray(parsed.exclusions) ? parsed.exclusions.map(String) : [...defaultConfig.exclusions],
      retention: {
        commandsDays: numberOrNull(retention.commandsDays, defaultConfig.retention.commandsDays),
        fileEventsDays: numberOrNull(retention.fileEventsDays, defaultConfig.retention.fileEventsDays),
        activityEventsDays: numberOrNull(retention.activityEventsDays, defaultConfig.retention.activityEventsDays),
        sessionsDays: numberOrNull(retention.sessionsDays, defaultConfig.retention.sessionsDays),
      },
      tracking: {
        enabled: tracking.enabled === true,
        paused: tracking.paused === true,
        shellIntegration: tracking.shellIntegration === true,
        fileMonitoring: tracking.fileMonitoring === true,
        commandRedaction: tracking.commandRedaction !== false,
        behavior: 'observed-only',
      },
      github: {
        autoSync: github.autoSync !== false,
        syncIntervalHours: typeof github.syncIntervalHours === 'number' && github.syncIntervalHours > 0 ? github.syncIntervalHours : 24,
        // 0 = discover every matching PR (bounded by hard per-query page caps
        // in the GitHub client, not by an arbitrary total).
        conversationLimit: typeof github.conversationLimit === 'number' && github.conversationLimit >= 0
          ? Math.floor(github.conversationLimit)
          : 0,
      },
      history: { importOnInit: history.importOnInit !== false },
      optedOutProjects: Array.isArray(parsed.optedOutProjects)
        ? parsed.optedOutProjects.map(String)
        : [],
    };
  } catch {
    return structuredClone(defaultConfig);
  }
}

export function saveConfig(config: AppConfig, path: string = getConfigPath()): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(config, null, 2), 'utf-8');
}

export function getDefaultScanRoots(): string[] {
  return getExistingScanRoots(process.platform);
}

export const CONFIG_ALLOW_LIST: Record<string, { type: 'boolean' | 'number' | 'string' | 'list'; description: string }> = {
  'tracking.enabled': { type: 'boolean', description: 'Whether continuous tracking is enabled (set only with explicit consent).' },
  'tracking.paused': { type: 'boolean', description: 'Temporarily pause tracking without disabling it.' },
  'tracking.shellIntegration': { type: 'boolean', description: 'Whether shell integration (PowerShell on Windows, Zsh/Bash/Fish hooks on macOS) is installed.' },
  'tracking.fileMonitoring': { type: 'boolean', description: 'Whether recursive file monitoring is enabled.' },
  'tracking.commandRedaction': { type: 'boolean', description: 'Whether secrets are redacted before storage and export.' },
  'github.autoSync': { type: 'boolean', description: 'Whether GitHub synchronization runs during init/sync.' },
  'github.syncIntervalHours': { type: 'number', description: 'Freshness threshold for GitHub data (hours).' },
  'github.conversationLimit': { type: 'number', description: 'Max PRs per PR-conversation sync across participation queries (0 = discover all, safety page caps still apply).' },
  'history.importOnInit': { type: 'boolean', description: 'Whether native shell history import (PSReadLine on Windows, Zsh/Bash/Fish on macOS) runs during init.' },
  'retention.commandsDays': { type: 'number', description: 'Retention window for terminal commands (null = keep forever).' },
  'retention.fileEventsDays': { type: 'number', description: 'Retention window for file events.' },
  'retention.activityEventsDays': { type: 'number', description: 'Retention window for activity events.' },
  'retention.sessionsDays': { type: 'number', description: 'Retention window for sessions.' },
  'exclusions': { type: 'list', description: 'Comma-separated directory names excluded from scanning and monitoring.' },
  'scanRoots': { type: 'list', description: 'Comma-separated development roots to scan.' },
};

export function setConfigValue(config: AppConfig, key: string, rawValue: string): { ok: boolean; message: string } {
  const spec = CONFIG_ALLOW_LIST[key];
  if (!spec) return { ok: false, message: `Unknown or read-only setting: ${key}` };
  const parts = key.split('.');
  if (spec.type === 'boolean') {
    if (!['true', 'false'].includes(rawValue.toLowerCase())) return { ok: false, message: 'Expected true or false.' };
    const value = rawValue.toLowerCase() === 'true';
    if (parts.length === 2) {
      (config as unknown as Record<string, Record<string, unknown>>)[parts[0]][parts[1]] = value;
    } else {
      (config as unknown as Record<string, unknown>)[key] = value;
    }
  } else if (spec.type === 'number') {
    if (rawValue.toLowerCase() === 'null') {
      (config as unknown as Record<string, Record<string, unknown>>)[parts[0]][parts[1]] = null;
    } else {
      const value = Number(rawValue);
      if (!Number.isFinite(value) || value < 0) return { ok: false, message: 'Expected a non-negative number or null.' };
      (config as unknown as Record<string, Record<string, unknown>>)[parts[0]][parts[1]] = value;
    }
  } else {
    const values = rawValue.split(',').map((item) => item.trim()).filter(Boolean);
    (config as unknown as Record<string, unknown>)[key] = values;
  }
  return { ok: true, message: `${key} = ${rawValue}` };
}
