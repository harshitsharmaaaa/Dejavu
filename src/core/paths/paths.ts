import { join } from 'path';
import { homedir } from 'os';

/**
 * Platform-specific user data directory.
 *
 * - Windows: %APPDATA%\dejavu (fallback ~/AppData/Roaming/dejavu)
 * - macOS:   ~/Library/Application Support/dejavu
 * - other:   $XDG_DATA_HOME/dejavu (fallback ~/.local/share/dejavu)
 *
 * `APPDATA` is honoured on every platform as an explicit override. This keeps
 * existing Windows installations, portable setups and isolated tests on one
 * predictable contract without a separate schema or directory layout.
 */
export function getAppDataDir(): string {
  const override = process.env.APPDATA;
  if (override && override.trim().length > 0) return join(override, 'dejavu');
  if (process.platform === 'win32') return join(homedir(), 'AppData', 'Roaming', 'dejavu');
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'dejavu');
  const xdg = process.env.XDG_DATA_HOME;
  const base = xdg && xdg.trim().length > 0 ? xdg : join(homedir(), '.local', 'share');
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

export function getShellDataDir(): string {
  return join(getAppDataDir(), 'shell');
}

/**
 * Candidate development roots. Existence filtering happens in config.ts so
 * this helper stays pure and testable.
 */
export function getDefaultScanRootCandidates(platform: string = process.platform): string[] {
  if (platform === 'win32') {
    const home = process.env.USERPROFILE || homedir();
    return [
      join(home, 'Desktop', 'Learning'),
      join(home, 'Projects'),
      join(home, 'Development'),
      join(home, 'source'),
      join(home, 'repos'),
      join(home, 'Desktop'),
      join(home, 'Documents'),
    ];
  }
  const home = homedir();
  return [
    join(home, 'Developer'),
    join(home, 'Development'),
    join(home, 'Projects'),
    join(home, 'projects'),
    join(home, 'code'),
    join(home, 'src'),
    join(home, 'repos'),
    join(home, 'workspace'),
    join(home, 'Desktop'),
    join(home, 'Documents'),
  ];
}
