import { existsSync, realpathSync, statSync } from 'fs';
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

function identityKeyForDirectory(path: string, platform: string): string | null {
  try {
    // BigInt metadata: NTFS file IDs can exceed 2^53, where Number loses
    // precision and distinct directories could collide into one identity.
    const stats = statSync(path, { bigint: true });
    if (!stats.isDirectory()) return null;
    // inode identity collapses alternate spellings (case aliases, symlinks and
    // `~` forms) of the same directory while keeping distinct case-sensitive
    // directories separate.
    if (stats.ino !== BigInt(0)) return `inode:${stats.dev}:${stats.ino}`;
    const real = realpathSync.native(path);
    return `real:${platform === 'win32' ? real.toLowerCase() : real}`;
  } catch {
    return null;
  }
}

/**
 * Deduplicate scan roots by filesystem identity before scanning.
 *
 * The macOS defaults intentionally include both `~/Projects` and `~/projects`.
 * On the default case-insensitive APFS volume those are one directory, so
 * scanning both duplicates work and inflates results. On a case-sensitive
 * volume they are genuinely distinct and must both be kept.
 *
 * Roots that do not exist are preserved (discovery reports them explicitly)
 * and only deduplicated by literal path so a user-visible configuration is
 * never silently reduced.
 */
export function dedupeScanRootsByFilesystemIdentity(
  candidates: string[],
  platform: string = process.platform,
): string[] {
  const identities = new Set<string>();
  const missing = new Set<string>();
  const roots: string[] = [];
  for (const candidate of candidates) {
    const identity = identityKeyForDirectory(candidate, platform);
    if (identity !== null) {
      if (identities.has(identity)) continue;
      identities.add(identity);
      roots.push(candidate);
      continue;
    }
    const literal = platform === 'win32' ? candidate.toLowerCase() : candidate;
    if (missing.has(literal)) continue;
    missing.add(literal);
    roots.push(candidate);
  }
  return roots;
}

/** Existing default scan roots, deduplicated by filesystem identity. */
export function getExistingScanRoots(platform: string = process.platform): string[] {
  const existing = getDefaultScanRootCandidates(platform).filter((candidate) => existsSync(candidate));
  return dedupeScanRootsByFilesystemIdentity(existing, platform);
}
