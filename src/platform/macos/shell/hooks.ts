/**
 * macOS opt-in shell hooks for Zsh, Bash and Fish.
 *
 * Enabling writes a small Node helper plus shell hook scripts into the
 * DEJAVU data directory and appends one marker-guarded snippet to the user's
 * rc file(s). The hook records only metadata (command text after redaction,
 * cwd, exit status, timestamps) using the existing JSONL spool schema. It
 * never captures terminal output. Every edit is backed up once and is
 * reversible with `dejavu shell disable`.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'fs';
import { basename, join } from 'path';
import { homedir } from 'os';
import { getAppDataDir, getConfigPath } from '../../../core/paths/paths.js';
import { loadConfig, saveConfig } from '../../../core/config/config.js';
import { findExecutableInPath, type MacShellName } from '../system/shells.js';

export const MACOS_CHECKPOINT_SOURCE = 'macos_shell_jsonl';
export const START_MARKER = '# >>> DEJAVU:START >>>';
export const END_MARKER = '# >>> DEJAVU:END <<<';

export interface MacShellPaths {
  hooksDir: string;
  helperPath: string;
  logPath: string;
  pausePath: string;
  checkpointSource: string;
}

export function getMacShellPaths(): MacShellPaths {
  const dir = join(getAppDataDir(), 'shell');
  const hooksDir = join(dir, 'hooks');
  return {
    hooksDir,
    helperPath: join(hooksDir, 'dejavu-hook.mjs'),
    logPath: join(dir, 'captured.jsonl'),
    pausePath: join(dir, 'paused'),
    checkpointSource: MACOS_CHECKPOINT_SOURCE,
  };
}

function homeDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.HOME && env.HOME.trim().length > 0 ? env.HOME : homedir();
}

function resolveFromHome(home: string, value: string): string {
  return value.startsWith('/') ? value : join(home, value);
}

export function getRcPaths(env: NodeJS.ProcessEnv = process.env, home: string = homeDir(env)): {
  zsh: string;
  bashProfile: string;
  bashrc: string;
  fish: string;
} {
  const zdotdir = env.ZDOTDIR && env.ZDOTDIR.trim().length > 0 ? resolveFromHome(home, env.ZDOTDIR.trim()) : home;
  const xdgConfig = env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME.trim().length > 0
    ? resolveFromHome(home, env.XDG_CONFIG_HOME.trim())
    : join(home, '.config');
  return {
    zsh: join(zdotdir, '.zshrc'),
    bashProfile: join(home, '.bash_profile'),
    bashrc: join(home, '.bashrc'),
    fish: join(xdgConfig, 'fish', 'config.fish'),
  };
}

/** Every path that could hold a DEJAVU marker snippet; used for status/disable. */
export function getAllRcCandidates(env: NodeJS.ProcessEnv = process.env, home: string = homeDir(env)): string[] {
  const paths = getRcPaths(env, home);
  return Array.from(new Set([paths.zsh, paths.bashProfile, paths.bashrc, paths.fish]));
}

function shellQuote(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

function shellDoubleQuoteEscape(value: string): string {
  return value.replace(/(["\\$`])/g, '\\$1');
}

export function buildHookHelper(paths: MacShellPaths = getMacShellPaths()): string {
  return String.raw`#!/usr/bin/env node
// DEJAVU shell hook helper (macOS). Generated automatically. Do not edit.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

const LOG_PATH = ${JSON.stringify(paths.logPath)};
const PAUSE_PATH = ${JSON.stringify(paths.pausePath)};
const CONFIG_PATH = ${JSON.stringify(getConfigPath())};

function norm(value) {
  return String(value).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function readConfig() {
  try {
    if (!existsSync(CONFIG_PATH)) return {};
    return JSON.parse(readFileSync(CONFIG_PATH, 'utf8')) || {};
  } catch {
    return {};
  }
}

function isSuppressed(cwd, config) {
  if (!cwd) return false;
  const normalized = norm(cwd);
  const segments = normalized.split('/').filter(Boolean);
  for (const raw of Array.isArray(config.exclusions) ? config.exclusions : []) {
    const pattern = norm(raw);
    if (pattern.length < 2 || pattern === '.' || pattern === '..' || pattern === '/') continue;
    if (pattern.includes('/')) {
      if (normalized === pattern || normalized.startsWith(pattern + '/')) return true;
    } else if (segments.includes(pattern)) {
      return true;
    }
  }
  for (const raw of Array.isArray(config.optedOutProjects) ? config.optedOutProjects : []) {
    const optedOut = norm(raw);
    if (!optedOut) continue;
    if (normalized === optedOut || normalized.startsWith(optedOut + '/')) return true;
  }
  return false;
}

const SECRET_PATTERNS = [
  /(gh[pousr]_[A-Za-z0-9]{20,})/g,
  /(github_pat_[A-Za-z0-9_]{20,})/g,
  /(sk-ant-[A-Za-z0-9_-]{16,})/g,
  /(sk-[A-Za-z0-9_-]{20,})/g,
  /(xox[baprs]-[A-Za-z0-9-]{10,})/g,
  /(eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})/g,
  /(Bearer\s+[A-Za-z0-9._~+/=-]{10,})/gi,
  /([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\s:@/]+:[^\s@/]+@[^\s/]+/g,
  /(?:\b|_)(?:password|passwd|secret|token|api[_-]?key|apikey|access[_-]?key|access[_-]?token|client[_-]?secret|aws_secret_access_key|secret[_-]?key|private[_-]?key|auth[_-]?token)\s*[:=]\s*("[^"]*"|'[^']*'|[^\s;&]+)/gi,
  /(AKIA[0-9A-Z]{16})/g,
  /(xoxe[A-Za-z0-9-]{10,})/g,
];

function redact(value) {
  let output = String(value);
  for (const pattern of SECRET_PATTERNS) output = output.replace(pattern, '[REDACTED]');
  return output;
}

const kind = process.argv[2];
const config = readConfig();
const tracking = config.tracking || {};
// Fail closed: capture requires explicit enabled state and an installed,
// unpaused integration. This stops already-loaded shell hooks immediately
// after 'dejavu shell disable' or 'config --set tracking.enabled false'.
if (
  existsSync(PAUSE_PATH) ||
  tracking.enabled !== true ||
  tracking.paused === true ||
  tracking.shellIntegration === false
) process.exit(0);
const cwd = process.env.DEJAVU_CWD || null;
if ((kind === 'command' || kind === 'prompt_at') && isSuppressed(cwd, config)) process.exit(0);

const now = new Date().toISOString();
const session = process.env.DEJAVU_SESSION || 'unknown_session';
const shell = process.env.DEJAVU_SHELL || 'zsh';
let record = null;

if (kind === 'session_start') {
  record = { kind, at: now, session, shell, pid: process.pid };
} else if (kind === 'session_end') {
  record = { kind, at: now, session, shell };
} else if (kind === 'command') {
  const command = redact(process.env.DEJAVU_COMMAND || '');
  if (command.trim().length === 0) process.exit(0);
  record = { kind, at: now, command, cwd, session, shell };
} else if (kind === 'prompt_at') {
  const exit = Number.parseInt(process.env.DEJAVU_EXIT || '0', 10);
  record = { kind, at: now, cwd, exit: Number.isFinite(exit) ? exit : 0, session, shell };
}

if (!record) process.exit(0);
try {
  mkdirSync(dirname(LOG_PATH), { recursive: true, mode: 0o700 });
  appendFileSync(LOG_PATH, JSON.stringify(record) + '\n', { encoding: 'utf8', mode: 0o600 });
} catch {
  // Hook failures must never break the interactive shell.
}
`;
}

export function buildZshHookScript(paths: MacShellPaths = getMacShellPaths()): string {
  const pause = shellQuote(paths.pausePath);
  const helper = shellQuote(paths.helperPath);
  return `# DEJAVU Zsh hook (macOS). Generated automatically. Do not edit manually.
if [ -z "\${_DEJAVU_HOOK_LOADED:-}" ]; then
  _DEJAVU_HOOK_LOADED=1
  _dejavu_session="zsh-$$-$(date +%s)"
  _dejavu_emit() {
    [ -e ${pause} ] && return 0
    DEJAVU_SESSION="$_dejavu_session" DEJAVU_SHELL=zsh command node ${helper} "$1" >/dev/null 2>&1 || true
  }
  _dejavu_preexec() {
    DEJAVU_COMMAND="$1" DEJAVU_CWD="$PWD" _dejavu_emit command
  }
  _dejavu_precmd() {
    local _dejavu_status=$?
    DEJAVU_EXIT="$_dejavu_status" DEJAVU_CWD="$PWD" _dejavu_emit prompt_at
    return $_dejavu_status
  }
  _dejavu_zshexit() {
    _dejavu_emit session_end
  }
  autoload -Uz add-zsh-hook
  add-zsh-hook preexec _dejavu_preexec
  add-zsh-hook precmd _dejavu_precmd
  add-zsh-hook zshexit _dejavu_zshexit
  _dejavu_emit session_start
fi
`;
}

export function buildBashHookScript(paths: MacShellPaths = getMacShellPaths()): string {
  const pause = shellQuote(paths.pausePath);
  const helper = shellQuote(paths.helperPath);
  return `# DEJAVU Bash hook (macOS). Generated automatically. Do not edit manually.
if [ -z "\${_DEJAVU_HOOK_LOADED:-}" ]; then
  _DEJAVU_HOOK_LOADED=1
  _dejavu_session="bash-$$-$(date +%s)"
  _dejavu_initialized=0
  _dejavu_last=""
  _dejavu_last_cwd="$PWD"
  _dejavu_emit() {
    [ -e ${pause} ] && return 0
    DEJAVU_SESSION="$_dejavu_session" DEJAVU_SHELL=bash command node ${helper} "$1" >/dev/null 2>&1 || true
  }
  _dejavu_prompt() {
    local _dejavu_status=$?
    local _dejavu_line
    _dejavu_line="$(HISTTIMEFORMAT= command history 1 2>/dev/null | sed 's/^[[:space:]]*[0-9][0-9]*[* ]*//')"
    if [ "$_dejavu_initialized" = "0" ]; then
      _dejavu_initialized=1
      _dejavu_last="$_dejavu_line"
    elif [ -n "$_dejavu_line" ] && [ "$_dejavu_line" != "$_dejavu_last" ]; then
      _dejavu_last="$_dejavu_line"
      DEJAVU_COMMAND="$_dejavu_line" DEJAVU_CWD="$_dejavu_last_cwd" _dejavu_emit command
    fi
    _dejavu_last_cwd="$PWD"
    DEJAVU_EXIT="$_dejavu_status" DEJAVU_CWD="$PWD" _dejavu_emit prompt_at
    return $_dejavu_status
  }
  if [ -n "\${PROMPT_COMMAND:-}" ]; then
    case ";$PROMPT_COMMAND;" in
      *";_dejavu_prompt;"*) ;;
      *) PROMPT_COMMAND="_dejavu_prompt; $PROMPT_COMMAND" ;;
    esac
  else
    PROMPT_COMMAND="_dejavu_prompt"
  fi
  if [ -z "$(trap -p EXIT 2>/dev/null)" ]; then
    trap '_dejavu_emit session_end' EXIT
  fi
  _dejavu_emit session_start
fi
`;
}

export function buildFishHookScript(paths: MacShellPaths = getMacShellPaths()): string {
  const pause = shellQuote(paths.pausePath);
  const helper = shellQuote(paths.helperPath);
  return `# DEJAVU Fish hook (macOS). Generated automatically. Do not edit manually.
if not set -q _DEJAVU_HOOK_LOADED
  set -g _DEJAVU_HOOK_LOADED 1
  set -g _dejavu_session "fish-$fish_pid-"(date +%s)
  function _dejavu_emit
    if test -e ${pause}
      return 0
    end
    set -lx DEJAVU_SESSION "$_dejavu_session"
    set -lx DEJAVU_SHELL fish
    switch $argv[1]
      case command
        set -lx DEJAVU_COMMAND "$argv[2]"
        set -lx DEJAVU_CWD "$argv[3]"
      case prompt_at
        set -lx DEJAVU_EXIT "$argv[2]"
        set -lx DEJAVU_CWD "$argv[3]"
    end
    command node ${helper} $argv[1] >/dev/null 2>&1
  end
  function _dejavu_preexec --on-event fish_preexec
    _dejavu_emit command "$argv[1]" "$PWD"
  end
  function _dejavu_postexec --on-event fish_postexec
    set -l _dejavu_status $status
    _dejavu_emit prompt_at "$_dejavu_status" "$PWD"
  end
  function _dejavu_fish_exit --on-event fish_exit
    _dejavu_emit session_end
  end
  _dejavu_emit session_start
end
`;
}

function rcSnippet(shell: MacShellName, paths: MacShellPaths): string {
  const scriptPath = join(paths.hooksDir, `dejavu.${shell}`);
  if (shell === 'zsh' || shell === 'bash') {
    return [
      START_MARKER,
      '# Managed by DEJAVU. Remove with `dejavu shell disable`.',
      `if [ -r ${shellQuote(scriptPath)} ]; then . ${shellQuote(scriptPath)}; fi`,
      END_MARKER,
      '',
    ].join('\n');
  }
  return [
    START_MARKER,
    '# Managed by DEJAVU. Remove with `dejavu shell disable`.',
    `if test -r ${shellQuote(scriptPath)}; source ${shellQuote(scriptPath)}; end`,
    END_MARKER,
    '',
  ].join('\n');
}

function pickBashRc(env: NodeJS.ProcessEnv, home: string): { path: string; exists: boolean } {
  const paths = getRcPaths(env, home);
  if (existsSync(paths.bashProfile)) return { path: paths.bashProfile, exists: true };
  if (existsSync(paths.bashrc)) return { path: paths.bashrc, exists: true };
  return { path: paths.bashProfile, exists: false };
}

export interface RcTarget {
  shell: MacShellName;
  path: string;
  exists: boolean;
}

export function resolveRcTargets(
  options: { shells?: string[]; env?: NodeJS.ProcessEnv; home?: string } = {},
): RcTarget[] {
  const env = options.env || process.env;
  const home = options.home || homeDir(env);
  const paths = getRcPaths(env, home);
  const active = basename(env.SHELL || '').replace(/^-/, '');
  const requested = options.shells && options.shells.length > 0 ? new Set(options.shells) : null;
  const targets: RcTarget[] = [];

  const consider = (shell: MacShellName, path: string): void => {
    if (requested && !requested.has(shell)) return;
    const fileExists = existsSync(path);
    const available = Boolean(findExecutableInPath(shell, env));
    const force = Boolean(requested && requested.has(shell));
    if (fileExists || force || (available && active === shell)) {
      targets.push({ shell, path, exists: fileExists });
    }
  };

  consider('zsh', paths.zsh);
  const bash = pickBashRc(env, home);
  consider('bash', bash.path);
  consider('fish', paths.fish);

  if (targets.length === 0) {
    // Fresh macOS account: zsh is the default login shell; create ~/.zshrc.
    targets.push({ shell: 'zsh', path: paths.zsh, exists: existsSync(paths.zsh) });
  }
  return targets;
}

function patchRc(path: string, snippet: string): boolean {
  let original = '';
  try {
    original = existsSync(path) ? readFileSync(path, 'utf-8') : '';
  } catch {
    return false;
  }
  if (original.includes(START_MARKER)) return false;
  try {
    const parent = path.slice(0, Math.max(path.lastIndexOf('/'), 0)) || '.';
    mkdirSync(parent, { recursive: true });
    const backupPath = path + '.dejavu-backup';
    if (!existsSync(backupPath)) writeFileSync(backupPath, original, { encoding: 'utf-8', mode: 0o600 });
    const separator = original.length > 0 && !original.endsWith('\n') ? '\n' : '';
    writeFileSync(path, original + separator + snippet, 'utf-8');
    return true;
  } catch {
    return false;
  }
}

function unpatchRc(path: string): boolean {
  try {
    if (!existsSync(path)) return false;
    const original = readFileSync(path, 'utf-8');
    const start = original.indexOf(START_MARKER);
    if (start === -1) return false;
    const end = original.indexOf(END_MARKER, start);
    if (end === -1) return false;
    const before = original.slice(0, start);
    const after = original.slice(end + END_MARKER.length).replace(/^\r?\n/, '');
    const updated = before + after;
    writeFileSync(path, updated, 'utf-8');
    return true;
  } catch {
    return false;
  }
}

export function hookFilesExist(paths: MacShellPaths = getMacShellPaths()): boolean {
  return existsSync(paths.helperPath)
    && existsSync(join(paths.hooksDir, 'dejavu.zsh'))
    && existsSync(join(paths.hooksDir, 'dejavu.bash'))
    && existsSync(join(paths.hooksDir, 'dejavu.fish'));
}

export function enableMacShellHooks(options: { shells?: string[]; env?: NodeJS.ProcessEnv; home?: string } = {}): {
  modulePath: string;
  changed: string[];
  shells: string[];
} {
  const paths = getMacShellPaths();
  mkdirSync(paths.hooksDir, { recursive: true, mode: 0o700 });
  writeFileSync(paths.helperPath, buildHookHelper(paths), { encoding: 'utf-8', mode: 0o700 });
  writeFileSync(join(paths.hooksDir, 'dejavu.zsh'), buildZshHookScript(paths), { encoding: 'utf-8', mode: 0o700 });
  writeFileSync(join(paths.hooksDir, 'dejavu.bash'), buildBashHookScript(paths), { encoding: 'utf-8', mode: 0o700 });
  writeFileSync(join(paths.hooksDir, 'dejavu.fish'), buildFishHookScript(paths), { encoding: 'utf-8', mode: 0o700 });

  const targets = resolveRcTargets(options);
  const changed: string[] = [];
  const shells: string[] = [];
  for (const target of targets) {
    if (patchRc(target.path, rcSnippet(target.shell, paths))) {
      changed.push(target.path);
      if (!shells.includes(target.shell)) shells.push(target.shell);
    } else if (existsSync(target.path) && readFileSync(target.path, 'utf-8').includes(START_MARKER)) {
      if (!shells.includes(target.shell)) shells.push(target.shell);
    }
  }
  const config = loadConfig();
  config.tracking.enabled = true;
  config.tracking.shellIntegration = true;
  saveConfig(config);
  return { modulePath: paths.hooksDir, changed, shells };
}

export function disableMacShellHooks(): string[] {
  const changed: string[] = [];
  for (const path of getAllRcCandidates()) {
    if (unpatchRc(path)) changed.push(path);
  }
  const paths = getMacShellPaths();
  for (const file of ['dejavu-hook.mjs', 'dejavu.zsh', 'dejavu.bash', 'dejavu.fish']) {
    try {
      unlinkSync(join(paths.hooksDir, file));
    } catch {
      // Already removed or never created.
    }
  }
  try {
    if (existsSync(paths.hooksDir) && readdirSync(paths.hooksDir).length === 0) {
      rmdirSync(paths.hooksDir);
    }
  } catch {
    // Leave the directory in place if it contains other files.
  }
  const config = loadConfig();
  config.tracking.enabled = false;
  config.tracking.shellIntegration = false;
  saveConfig(config);
  return changed;
}

export function getEnabledMacRcProfiles(env: NodeJS.ProcessEnv = process.env, home: string = homeDir(env)): string[] {
  return getAllRcCandidates(env, home).filter((path) => {
    try {
      return existsSync(path) && readFileSync(path, 'utf-8').includes(START_MARKER);
    } catch {
      return false;
    }
  });
}

export function isMacShellTrackingPaused(): boolean {
  if (existsSync(getMacShellPaths().pausePath)) return true;
  return loadConfig().tracking.paused === true;
}

export function pauseMacShellTracking(): void {
  const { pausePath } = getMacShellPaths();
  mkdirSync(join(pausePath, '..'), { recursive: true, mode: 0o700 });
  writeFileSync(pausePath, new Date().toISOString(), { encoding: 'utf-8', mode: 0o600 });
  const config = loadConfig();
  config.tracking.paused = true;
  saveConfig(config);
}

export function resumeMacShellTracking(): void {
  const { pausePath } = getMacShellPaths();
  if (existsSync(pausePath)) {
    try {
      unlinkSync(pausePath);
    } catch {
      // Ignore if cannot delete.
    }
  }
  const config = loadConfig();
  config.tracking.paused = false;
  saveConfig(config);
}

// Keep shellDoubleQuoteEscape referenced for potential script escaping helpers.
void shellDoubleQuoteEscape;
