/** macOS shell and terminal detection (read-only, bounded). */

import { spawnSync } from 'child_process';
import { accessSync, constants, existsSync, statSync } from 'fs';
import { basename, delimiter, isAbsolute, join } from 'path';
import { homedir } from 'os';
import { resolveDefaultHistoryPaths } from '../shell/history.js';
import type { DetectedShell } from '../../types.js';

export type MacShellName = 'zsh' | 'bash' | 'fish';

const shellVersionCache = new Map<string, string | null>();

function homeDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.HOME && env.HOME.trim().length > 0 ? env.HOME : homedir();
}

export function findExecutableInPath(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const pathValue = env.PATH || '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';
  const candidates = isAbsolute(name) ? [name] : pathValue.split(delimiter).filter(Boolean).map((dir) => join(dir, name));
  for (const candidate of candidates) {
    try {
      if (!existsSync(candidate)) continue;
      accessSync(candidate, constants.X_OK);
      // X_OK also permits searching a directory. Report only regular files so
      // a PATH entry containing a directory named `zsh` cannot masquerade as
      // the executable; statSync follows symlinks, so real shell links work.
      if (!statSync(candidate).isFile()) continue;
      return candidate;
    } catch {
      // Try next PATH entry.
    }
  }
  return null;
}

function probeVersion(executable: string): string | null {
  if (shellVersionCache.has(executable)) return shellVersionCache.get(executable) ?? null;
  let version: string | null = null;
  try {
    const result = spawnSync(executable, ['--version'], {
      encoding: 'utf-8', timeout: 1200, maxBuffer: 64 * 1024,
    });
    if (!result.error && result.status === 0) {
      const firstLine = `${result.stdout ?? ''}${result.stderr ?? ''}`.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
      version = firstLine || null;
    }
  } catch {
    version = null;
  }
  shellVersionCache.set(executable, version);
  return version;
}

export function activeShellName(env: NodeJS.ProcessEnv = process.env): string {
  const raw = basename(env.SHELL || '').replace(/^-/, '');
  return raw || 'zsh';
}

/**
 * Detected shells on macOS. Never probes PowerShell. `probeVersions: false`
 * skips the per-shell `--version` process probe for surfaces that only need
 * availability (the TUI refreshes diagnostics without blocking on subprocesses).
 */
export function detectMacShells(
  env: NodeJS.ProcessEnv = process.env,
  options: { probeVersions?: boolean } = {},
): DetectedShell[] {
  const active = activeShellName(env);
  const historyPaths = resolveDefaultHistoryPaths(env, homeDir(env));
  const probe = options.probeVersions !== false;
  return (['zsh', 'bash', 'fish'] as const).map((name) => {
    const executable = findExecutableInPath(name, env);
    return {
      name,
      executable,
      version: executable
        ? (probe ? probeVersion(executable) : shellVersionCache.get(executable) ?? null)
        : null,
      available: Boolean(executable),
      active: active === name,
      historyFiles: historyPaths[name].filter((file) => existsSync(file)),
    };
  });
}

export function isAnyMacShellAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  return (['zsh', 'bash', 'fish'] as const).some((name) => Boolean(findExecutableInPath(name, env)));
}

const TERMINAL_PROGRAMS: Record<string, string> = {
  Apple_Terminal: 'Apple Terminal',
  iTerm: 'iTerm2',
  'iTerm.app': 'iTerm2',
  vscode: 'VS Code',
  WezTerm: 'WezTerm',
  ghostty: 'Ghostty',
  kitty: 'kitty',
  WarpTerminal: 'Warp',
  Hyper: 'Hyper',
  Alacritty: 'Alacritty',
  tmux: 'tmux',
};

export function detectMacTerminal(env: NodeJS.ProcessEnv = process.env): string {
  const program = env.TERM_PROGRAM?.trim();
  if (program) return TERMINAL_PROGRAMS[program] || program;
  if (env.TERM_PROGRAM_VERSION && env.TERM?.includes('apple')) return 'Apple Terminal';
  if (env.TERM?.includes('tmux')) return 'tmux';
  if (env.TERM && env.TERM !== 'dumb') return env.TERM;
  return 'unknown';
}
