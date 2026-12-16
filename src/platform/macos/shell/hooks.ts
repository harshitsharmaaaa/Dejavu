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
import { basename, dirname, join } from 'path';
import { homedir } from 'os';
import { getAppDataDir, getConfigPath } from '../../../core/paths/paths.js';
import { defaultConfig, loadConfig, saveConfig } from '../../../core/config/config.js';
import { findExecutableInPath, type MacShellName } from '../system/shells.js';
import { withSpoolLockSync } from '../../../shell/spoolLock.js';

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
  bashLogin: string;
  profile: string;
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
    bashLogin: join(home, '.bash_login'),
    profile: join(home, '.profile'),
    bashrc: join(home, '.bashrc'),
    fish: join(xdgConfig, 'fish', 'config.fish'),
  };
}

/** Every path that could hold a DEJAVU marker snippet; used for status/disable. */
export function getAllRcCandidates(env: NodeJS.ProcessEnv = process.env, home: string = homeDir(env)): string[] {
  const paths = getRcPaths(env, home);
  return Array.from(new Set([
    paths.zsh,
    paths.bashProfile,
    paths.bashLogin,
    paths.profile,
    paths.bashrc,
    paths.fish,
  ]));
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
import { appendFileSync, closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';

const LOG_PATH = ${JSON.stringify(paths.logPath)};
const PAUSE_PATH = ${JSON.stringify(paths.pausePath)};
const CONFIG_PATH = ${JSON.stringify(getConfigPath())};
const LOCK_PATH = LOG_PATH + '.lock';
const RECOVERY_DIR = LOCK_PATH + '.recover.d';
const MALFORMED_LOCK_GRACE_MS = 2000;
const RECOVERY_LOCK_GRACE_MS = 2000;
const LOCK_TIMEOUT_MS = 30000;
// Mirrors defaultConfig.exclusions from src/core/config/config.ts. When a
// config file predates the exclusions key, capture-time filtering must not
// silently fall back to an empty list.
const DEFAULT_EXCLUSIONS = ${JSON.stringify(defaultConfig.exclusions)};
const LOCK_WAIT = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));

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

function exclusionsOf(config) {
  return Array.isArray(config.exclusions) ? config.exclusions : DEFAULT_EXCLUSIONS;
}

function isSuppressed(cwd, config) {
  if (!cwd) return false;
  const normalized = norm(cwd);
  const segments = normalized.split('/').filter(Boolean);
  for (const raw of exclusionsOf(config)) {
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

function captureAllowed(config) {
  const tracking = config.tracking || {};
  // Fail closed: capture requires explicit enabled state and an installed,
  // unpaused integration. This stops already-loaded shell hooks immediately
  // after 'dejavu shell disable', 'shell pause' or tracking.enabled=false.
  return !existsSync(PAUSE_PATH)
    && tracking.enabled === true
    && tracking.paused !== true
    && tracking.shellIntegration !== false;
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

function errorCode(error) {
  return error && typeof error === 'object' && 'code' in error ? String(error.code) : undefined;
}

function pidIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) !== 'ESRCH';
  }
}

function readLock(path) {
  try {
    const token = readFileSync(path, 'utf8');
    const firstLine = token.split('\n', 1)[0].trim();
    let mtimeMs = null;
    try {
      mtimeMs = statSync(path).mtimeMs;
    } catch {
      // File disappeared between read and stat.
    }
    const pid = /^\d+$/.test(firstLine) ? Number(firstLine) : NaN;
    return { token, pid: Number.isInteger(pid) && pid > 0 ? pid : null, mtimeMs };
  } catch {
    return null;
  }
}

function lockIsStale(snapshot, graceMs) {
  if (!snapshot) return false;
  if (snapshot.pid !== null) return !pidIsAlive(snapshot.pid);
  if (snapshot.mtimeMs === null) return false;
  return Date.now() - snapshot.mtimeMs > graceMs;
}

function writeAll(fd, value) {
  const buffer = Buffer.from(value, 'utf8');
  let offset = 0;
  while (offset < buffer.length) offset += writeSync(fd, buffer, offset, buffer.length - offset);
}

function makeTokenFile(lockPath, token) {
  const tempPath = lockPath + '.' + process.pid + '.' + randomBytes(6).toString('hex') + '.tmp';
  const fd = openSync(tempPath, 'wx', 0o600);
  try {
    writeAll(fd, token);
    fsyncSync(fd);
  } catch (error) {
    try { closeSync(fd); } catch { /* ignore */ }
    try { unlinkSync(tempPath); } catch { /* ignore */ }
    throw error;
  }
  closeSync(fd);
  return tempPath;
}

// Publish only a complete token: a hard link fails with EEXIST when another
// owner already published, so creation is atomic first-writer-wins.
function publishLock(lockPath, token) {
  const tempPath = makeTokenFile(lockPath, token);
  // Test-only pre-link barrier (no-op unless its env var is set). Mirrors
  // spoolLock.ts.
  const preLinkBarrierDir = process.env.DEJAVU_SPOOL_LOCK_TEST_PRE_LINK_BARRIER_DIR;
  if (preLinkBarrierDir) signalTestBarrier(preLinkBarrierDir);
  try {
    linkSync(tempPath, lockPath);
    return true;
  } catch (error) {
    if (errorCode(error) === 'EEXIST') return false;
    throw error;
  } finally {
    try { unlinkSync(tempPath); } catch { /* ignore */ }
  }
}

// rename never leaves the pathname absent, so a concurrent acquirer cannot
// slip into a gap between recovery and publication.
function replaceLock(lockPath, token) {
  const tempPath = makeTokenFile(lockPath, token);
  try {
    renameSync(tempPath, lockPath);
  } finally {
    try { unlinkSync(tempPath); } catch { /* ignore */ }
  }
}

function releaseLock(lockPath, token) {
  try {
    if (readFileSync(lockPath, 'utf8') === token) unlinkSync(lockPath);
  } catch {
    // Already removed, replaced, or unreadable: never delete another owner's lock.
  }
}

function newToken() {
  return process.pid + '\n' + randomBytes(8).toString('hex') + '\n';
}

// Stale-recovery mutual exclusion mirrors src/shell/spoolLock.ts exactly:
// candidate election, never pathname stealing. The previous protocol
// revalidated a stale recovery file and then renamed over it; two contenders
// could both pass revalidation, and the second rename overwrote the first
// contender's live recovery mutex, letting both enter the protected section.
// Here every contender publishes one uniquely named candidate with
// open('wx') — nobody can overwrite another's candidate — and the unique
// minimum-mtime live candidate wins. Ordering contract (see spoolLock.ts):
// same-host kernel mtime assignment must be monotonic non-decreasing in
// publication-completion order during active contention; equal timestamps
// elect nobody (fail-safe tie). Dead-PID candidates are ignored (crash
// recovery); partial candidates block until aged out. The stale main token
// is freshly re-confirmed after election, immediately before renaming, and
// a live owner's PID independently blocks replacement. Release unlinks only
// the releaser's own candidate file.
function ensureRecoveryDir() {
  try {
    mkdirSync(RECOVERY_DIR, { recursive: true, mode: 0o700 });
    return RECOVERY_DIR;
  } catch (error) {
    if (errorCode(error) !== 'EEXIST' && errorCode(error) !== 'ENOTDIR') throw error;
  }
  const stat = statSync(RECOVERY_DIR);
  if (stat.isDirectory()) return RECOVERY_DIR;
  if (Date.now() - stat.mtimeMs > RECOVERY_LOCK_GRACE_MS) {
    unlinkSync(RECOVERY_DIR);
    mkdirSync(RECOVERY_DIR, { recursive: true, mode: 0o700 });
    return RECOVERY_DIR;
  }
  throw new Error('Recovery path occupied by a non-directory file.');
}

function parseCandidate(content) {
  const match = /^(\d+)\n(\d+)\n([0-9a-f]{16})\n?$/.exec(content);
  if (!match) return null;
  const pid = Number(match[1]);
  const startMs = Number(match[2]);
  if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(startMs) || startMs <= 0) return null;
  return { pid, startMs, token: match[3] };
}

function publishRecoveryCandidate() {
  const dir = ensureRecoveryDir();
  // Test-only pre-publish barrier (no-op unless its env var is set): pause
  // after obtaining the directory path, before creating the candidate.
  // Mirrors spoolLock.ts.
  const prePublishBarrierDir = process.env.DEJAVU_SPOOL_LOCK_TEST_PRE_PUBLISH_BARRIER_DIR;
  if (prePublishBarrierDir) signalTestBarrier(prePublishBarrierDir);
  const rand = randomBytes(8).toString('hex');
  const token = process.pid + '\n' + Date.now() + '\n' + rand + '\n';
  const path = join(dir, 'c-' + process.pid + '-' + rand);
  // Publish atomically (temp file, fsync, rename, utimes at visibility) so
  // election never observes or removes a partial candidate. Mirrors
  // spoolLock.ts.
  const tempPath = join(dir, 't-' + process.pid + '-' + rand + '.tmp');
  let fd = null;
  try {
    fd = openSync(tempPath, 'wx', 0o600);
    writeAll(fd, token);
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(tempPath, path);
    // Numeric seconds retain sub-millisecond precision through utimes
    // (Date truncates to whole milliseconds), avoiding false exact ties.
    const publishedAt = (performance.timeOrigin + performance.now()) / 1000;
    utimesSync(path, publishedAt, publishedAt);
  } catch (error) {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
    try { unlinkSync(tempPath); } catch { /* ignore */ }
    try { unlinkSync(path); } catch { /* ignore */ }
    throw error;
  }
  return { dir, path, token, barrierDone: false };
}

function evaluateCandidates(dir) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return { winnerPath: null, blocked: false };
  }
  const contenders = [];
  let blocked = false;
  for (const name of names) {
    if (!name.startsWith('c-')) continue;
    const path = join(dir, name);
    // Read before stat so a completed candidate's ordering mtime reflects
    // its final write. Mirrors spoolLock.ts.
    let content;
    try {
      content = readFileSync(path, 'utf8');
    } catch (error) {
      // Only ENOENT means released; other errors block election. Mirrors
      // spoolLock.ts.
      if (errorCode(error) !== 'ENOENT') blocked = true;
      continue;
    }
    let stat;
    try {
      stat = statSync(path);
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') blocked = true;
      continue;
    }
    if (!stat.isFile()) continue;
    const parsed = parseCandidate(content);
    if (parsed && pidIsAlive(parsed.pid)) {
      contenders.push({ path, mtimeMs: stat.mtimeMs });
    } else if (parsed) {
      try { unlinkSync(path); } catch { /* ignore */ }
    } else if (Date.now() - stat.mtimeMs <= RECOVERY_LOCK_GRACE_MS) {
      blocked = true;
    } else {
      try { unlinkSync(path); } catch { /* ignore */ }
    }
  }
  contenders.sort(function (a, b) { return a.mtimeMs - b.mtimeMs || (a.path < b.path ? -1 : 1); });
  const tied = contenders.length > 1 && contenders[0].mtimeMs === contenders[1].mtimeMs;
  return { winnerPath: blocked || tied || contenders.length === 0 ? null : contenders[0].path, blocked };
}

function isRecoveryWinner(session) {
  return evaluateCandidates(session.dir).winnerPath === session.path;
}

// Release only our own candidate. The recovery directory is intentionally
// retained: a publisher may already hold its path and be about to create a
// candidate inside it, so rmdir here would race that creation (ENOENT).
// Mirrors spoolLock.ts.
function releaseRecoverySession(session) {
  if (!session) return;
  try { unlinkSync(session.path); } catch { /* ignore */ }
}

// Test-only barrier (no-op unless DEJAVU_SPOOL_LOCK_TEST_BARRIER_DIR is set):
// pause after candidate publication, before the election decision, so tests
// can release all contenders simultaneously. Mirrors spoolLock.ts.
function testBarrierAfterPublish(session) {
  const barrierDir = process.env.DEJAVU_SPOOL_LOCK_TEST_BARRIER_DIR;
  if (!barrierDir) return;
  signalTestBarrier(barrierDir);
}

function signalTestBarrier(barrierDir) {
  try {
    mkdirSync(barrierDir, { recursive: true, mode: 0o700 });
    const stamp = process.pid + '-' + randomBytes(4).toString('hex');
    const fd = openSync(join(barrierDir, 'ready-' + stamp), 'wx', 0o600);
    try {
      writeAll(fd, 'ready\n');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    const deadline = Date.now() + 15000;
    while (!existsSync(join(barrierDir, 'go')) && Date.now() < deadline) {
      Atomics.wait(LOCK_WAIT, 0, 0, 5);
    }
  } catch {
    // A broken test barrier must never break locking.
  }
}

function replaceStaleLock(token, session) {
  if (!session) return false;
  // Election first, then fresh stale-token confirmation immediately before
  // the rename, mirroring spoolLock.ts: a contender stalled after winning
  // election re-reads the main lock and aborts on a live successor token.
  if (!isRecoveryWinner(session)) return false;
  const snapshot = readLock(LOCK_PATH);
  if (!lockIsStale(snapshot, MALFORMED_LOCK_GRACE_MS)) return false;
  const confirmed = readLock(LOCK_PATH);
  if (!confirmed || confirmed.token !== snapshot.token || !lockIsStale(confirmed, MALFORMED_LOCK_GRACE_MS)) return false;
  replaceLock(LOCK_PATH, token);
  const publishedMain = readLock(LOCK_PATH);
  if (!publishedMain || publishedMain.token !== token || !isRecoveryWinner(session)) {
    releaseLock(LOCK_PATH, token);
    return false;
  }
  return true;
}

function withSpoolLock(operation) {
  const token = newToken();
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let acquired = false;
  let recovery = null;
  try {
    while (true) {
      if (publishLock(LOCK_PATH, token)) {
        acquired = true;
        break;
      }
      const snapshot = readLock(LOCK_PATH);
      if (lockIsStale(snapshot, MALFORMED_LOCK_GRACE_MS)) {
        if (!recovery) recovery = publishRecoveryCandidate();
        if (!recovery.barrierDone) {
          testBarrierAfterPublish(recovery);
          recovery.barrierDone = true;
        }
        if (replaceStaleLock(token, recovery)) {
          acquired = true;
          break;
        }
      }
      if (Date.now() >= deadline) return false;
      Atomics.wait(LOCK_WAIT, 0, 0, 10);
    }
    try {
      return operation();
    } finally {
      if (acquired) releaseLock(LOCK_PATH, token);
    }
  } finally {
    releaseRecoverySession(recovery);
  }
}

const kind = process.argv[2];
const initialConfig = readConfig();
// Exit contract for shell hooks: 0 only when the record was appended to the
// spool; 3 when it was dropped (paused, disabled, or suppressed). Hooks set
// their pending-pairing flag only on exit 0, so a dropped command can never
// pair a later prompt_at with an earlier command's stored exit status.
if (!captureAllowed(initialConfig)) process.exit(3);
const cwd = process.env.DEJAVU_CWD || null;
if ((kind === 'command' || kind === 'prompt_at') && isSuppressed(cwd, initialConfig)) process.exit(3);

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
  if (command.trim().length === 0) process.exit(3);
  record = { kind, at: now, command, cwd, session, shell };
} else if (kind === 'prompt_at') {
  const exit = Number.parseInt(process.env.DEJAVU_EXIT || '0', 10);
  record = { kind, at: now, cwd, exit: Number.isFinite(exit) ? exit : 0, session, shell };
}

if (!record) process.exit(3);
let appended = false;
try {
  mkdirSync(dirname(LOG_PATH), { recursive: true, mode: 0o700 });
  withSpoolLock(function () {
    // Reload inside the shared critical section. A privacy change saved while
    // this event was pending must apply before its text reaches the spool;
    // ingestion filtering alone would leave the text on disk.
    const config = readConfig();
    if (!captureAllowed(config)) return;
    if ((kind === 'command' || kind === 'prompt_at') && isSuppressed(process.env.DEJAVU_CWD || null, config)) return;
    appendFileSync(LOG_PATH, JSON.stringify(record) + '\n', { encoding: 'utf8', mode: 0o600 });
    appended = true;
  });
} catch {
  // Hook failures must never break the interactive shell; report the drop
  // to the calling hook via the exit code instead.
  appended = false;
}
process.exit(appended ? 0 : 3);
`;
}

export function buildZshHookScript(paths: MacShellPaths = getMacShellPaths()): string {
  const pause = shellQuote(paths.pausePath);
  const helper = shellQuote(paths.helperPath);
  return `# DEJAVU Zsh hook (macOS). Generated automatically. Do not edit manually.
if [ -z "\${_DEJAVU_HOOK_LOADED:-}" ]; then
  _DEJAVU_HOOK_LOADED=1
  _dejavu_session="zsh-$$-$(date +%s)"
  _dejavu_command_cwd="$PWD"
  _dejavu_command_pending=0
  _dejavu_emit() {
    [ -e ${pause} ] && return 3
    DEJAVU_SESSION="$_dejavu_session" DEJAVU_SHELL=zsh command node ${helper} "$1" >/dev/null 2>&1
  }
  _dejavu_preexec() {
    _dejavu_command_cwd="$PWD"
    _dejavu_command_pending=0
    # Pair a later prompt only when the command record was actually appended
    # (helper exit 0); a pause/suppression drop must not pair either.
    if DEJAVU_COMMAND="$1" DEJAVU_CWD="$PWD" _dejavu_emit command; then
      _dejavu_command_pending=1
    fi
  }
  _dejavu_precmd() {
    local _dejavu_status=$?
    # Pair the prompt with the command that was admitted: the pre-command cwd
    # is the cwd the helper used for exclusion checks, so a command suppressed
    # from an excluded directory cannot update an earlier command's result.
    if [ "$_dejavu_command_pending" = "1" ]; then
      _dejavu_command_pending=0
      DEJAVU_EXIT="$_dejavu_status" DEJAVU_CWD="$_dejavu_command_cwd" _dejavu_emit prompt_at
    fi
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
  _dejavu_last_num=""
  _dejavu_last=""
  _dejavu_last_cwd="$PWD"
  _dejavu_command_pending=0
  _dejavu_emit() {
    [ -e ${pause} ] && return 3
    DEJAVU_SESSION="$_dejavu_session" DEJAVU_SHELL=bash command node ${helper} "$1" >/dev/null 2>&1
  }
  _dejavu_prompt() {
    local _dejavu_status=$?
    local _dejavu_hist _dejavu_line _dejavu_num _dejavu_command_cwd
    _dejavu_command_cwd="$_dejavu_last_cwd"
    _dejavu_hist="$(HISTTIMEFORMAT= command history 1 2>/dev/null)"
    # Track the history number separately from the text so repeating the exact
    # same command still produces a new command event.
    _dejavu_num="$(printf '%s\\n' "$_dejavu_hist" | sed -n '1s/^[[:space:]]*\\([0-9][0-9]*\\)[* ]*.*$/\\1/p')"
    # Strip the history number from the first line only: under lithist the
    # continuation lines have no number prefix and must be kept verbatim
    # (including digit-leading lines). (fc -1 lags one command behind
    # history 1 inside PROMPT_COMMAND, so it cannot be used here.)
    _dejavu_line="$(printf '%s\\n' "$_dejavu_hist" | sed '1s/^[[:space:]]*[0-9][0-9]*[* ]*//')"
    _dejavu_command_pending=0
    if [ "$_dejavu_initialized" = "0" ]; then
      _dejavu_initialized=1
      _dejavu_last_num="$_dejavu_num"
      _dejavu_last="$_dejavu_line"
    elif [ -n "$_dejavu_line" ]; then
      if { [ -n "$_dejavu_num" ] && [ "$_dejavu_num" != "$_dejavu_last_num" ]; } \\
        || { [ -z "$_dejavu_num" ] && [ "$_dejavu_line" != "$_dejavu_last" ]; }; then
        _dejavu_last_num="$_dejavu_num"
        _dejavu_last="$_dejavu_line"
        _dejavu_command_pending=0
        if DEJAVU_COMMAND="$_dejavu_line" DEJAVU_CWD="$_dejavu_command_cwd" _dejavu_emit command; then
          _dejavu_command_pending=1
        fi
      fi
    fi
    _dejavu_last_cwd="$PWD"
    if [ "$_dejavu_command_pending" = "1" ]; then
      _dejavu_command_pending=0
      DEJAVU_EXIT="$_dejavu_status" DEJAVU_CWD="$_dejavu_command_cwd" _dejavu_emit prompt_at
    fi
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
  set -g _dejavu_command_pending 0
  set -g _dejavu_command_cwd ""
  function _dejavu_emit
    if test -e ${pause}
      return 3
    end
    # Function-scoped exported variables survive the metadata branch below and
    # are visible to node. Block-local set -l values would expire first.
    set -fx DEJAVU_SESSION "$_dejavu_session"
    set -fx DEJAVU_SHELL fish
    if test "$argv[1]" = command
      set -fx DEJAVU_COMMAND "$argv[2]"
      set -fx DEJAVU_CWD "$argv[3]"
    else if test "$argv[1]" = prompt_at
      set -fx DEJAVU_EXIT "$argv[2]"
      set -fx DEJAVU_CWD "$argv[3]"
    end
    command node ${helper} $argv[1] >/dev/null 2>&1
  end
  function _dejavu_preexec --on-event fish_preexec
    set -g _dejavu_command_cwd "$PWD"
    set -g _dejavu_command_pending 0
    if _dejavu_emit command "$argv[1]" "$PWD"
      set -g _dejavu_command_pending 1
    end
  end
  function _dejavu_postexec --on-event fish_postexec
    set -l _dejavu_status $status
    # Pair the prompt with the pre-command cwd so a suppressed command cannot
    # update an earlier command's exit status.
    if test "$_dejavu_command_pending" = 1
      set -g _dejavu_command_pending 0
      _dejavu_emit prompt_at "$_dejavu_status" "$_dejavu_command_cwd"
    end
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

/**
 * Bash login precedence: the first existing file of `.bash_profile`,
 * `.bash_login`, then `.profile`. Creating `.bash_profile` when a later
 * candidate exists would silently stop Bash from reading the user's existing
 * startup file, so only fall back to it when none exist.
 */
function pickBashLoginRc(paths: ReturnType<typeof getRcPaths>): { path: string; exists: boolean } {
  for (const candidate of [paths.bashProfile, paths.bashLogin, paths.profile]) {
    if (existsSync(candidate)) return { path: candidate, exists: true };
  }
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
    if (targets.some((target) => target.shell === shell && target.path === path)) return;
    const fileExists = existsSync(path);
    const available = Boolean(findExecutableInPath(shell, env));
    const force = Boolean(requested && requested.has(shell));
    if (fileExists || force || (available && active === shell)) {
      targets.push({ shell, path, exists: fileExists });
    }
  };

  consider('zsh', paths.zsh);
  // Login and interactive non-login Bash read different startup files. Patch
  // both so a hook loads in either mode, even when neither file sources the
  // other. The hook script's load guard prevents duplicate registration.
  consider('bash', pickBashLoginRc(paths).path);
  consider('bash', paths.bashrc);
  consider('fish', paths.fish);

  if (targets.length === 0) {
    // Fresh macOS account: zsh is the default login shell; create ~/.zshrc.
    targets.push({ shell: 'zsh', path: paths.zsh, exists: existsSync(paths.zsh) });
  }
  return targets;
}

/**
 * Parse one single-quoted shell word starting at `quoteIndex` (which must point
 * at the opening `'`), reversing shellQuote's `'\''` escape for embedded quotes.
 */
function parseShellQuotedAt(text: string, quoteIndex: number): string | null {
  if (text[quoteIndex] !== "'") return null;
  let value = '';
  let i = quoteIndex + 1;
  while (i < text.length) {
    if (text[i] === "'") {
      if (text.slice(i + 1, i + 4) === "\\''") {
        value += "'";
        i += 4;
        continue;
      }
      return value;
    }
    value += text[i];
    i++;
  }
  return null;
}

/** Script paths sourced from the managed DEJAVU snippets in an rc file. */
export function extractManagedRcScriptPaths(rcContent: string): string[] {
  const scripts: string[] = [];
  let cursor = 0;
  while (true) {
    const start = rcContent.indexOf(START_MARKER, cursor);
    if (start === -1) break;
    const end = rcContent.indexOf(END_MARKER, start);
    if (end === -1) break;
    const block = rcContent.slice(start + START_MARKER.length, end);
    cursor = end + END_MARKER.length;
    const matcher = /(?:^|[\s;])(?:\.|source)\s+'/g;
    let match = matcher.exec(block);
    while (match !== null) {
      const quoteIndex = match.index + match[0].length - 1;
      const script = parseShellQuotedAt(block, quoteIndex);
      if (script && !scripts.includes(script)) scripts.push(script);
      match = matcher.exec(block);
    }
  }
  return scripts;
}

function macShellPathsFromSourcedScript(scriptPath: string): MacShellPaths {
  const hooksDir = dirname(scriptPath);
  const shellDir = dirname(hooksDir);
  return {
    hooksDir,
    helperPath: join(hooksDir, 'dejavu-hook.mjs'),
    logPath: join(shellDir, 'captured.jsonl'),
    pausePath: join(shellDir, 'paused'),
    checkpointSource: MACOS_CHECKPOINT_SOURCE,
  };
}

export interface MacHookInstallation {
  profiles: string[];
  scriptPaths: string[];
  paths: MacShellPaths | null;
  ambiguous: boolean;
}

/**
 * Identify the installation that existing rc markers actually source.
 * Hooks embed the data-directory paths selected at installation, so controls
 * must resolve those paths from the markers rather than assuming the current
 * APPDATA matches the installation.
 */
export function detectInstalledMacHookInstallation(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homeDir(env),
): MacHookInstallation {
  const profiles = getEnabledMacRcProfiles(env, home);
  const scriptPaths: string[] = [];
  let ambiguous = false;
  for (const profile of profiles) {
    let scripts: string[];
    try {
      scripts = extractManagedRcScriptPaths(readFileSync(profile, 'utf-8'));
    } catch {
      ambiguous = true;
      continue;
    }
    if (scripts.length !== 1) {
      ambiguous = true;
      continue;
    }
    if (!scriptPaths.includes(scripts[0])) scriptPaths.push(scripts[0]);
  }
  if (scriptPaths.length > 0 && new Set(scriptPaths.map((script) => dirname(script))).size !== 1) {
    ambiguous = true;
  }
  if (scriptPaths.some((script) => !/^dejavu\.(zsh|bash|fish)$/.test(basename(script)))) {
    ambiguous = true;
  }
  const paths = !ambiguous && scriptPaths.length > 0
    ? macShellPathsFromSourcedScript(scriptPaths[0])
    : null;
  return { profiles, scriptPaths, paths, ambiguous };
}

export function sameMacShellPaths(a: MacShellPaths, b: MacShellPaths): boolean {
  return a.hooksDir === b.hooksDir
    && a.helperPath === b.helperPath
    && a.logPath === b.logPath
    && a.pausePath === b.pausePath;
}

function currentDataDirFor(paths: MacShellPaths): string {
  // <dataDir>/shell/captured.jsonl -> <dataDir>
  return dirname(dirname(paths.logPath));
}

/**
 * Pause/resume/disable must act on the installation that loaded shells are
 * actually using. When existing markers source a different data directory
 * (e.g. APPDATA changed), refuse to certify control rather than mutating the
 * new store while old hooks keep writing to the old one.
 */
function requireControllableMacShellPaths(): MacShellPaths {
  const current = getMacShellPaths();
  const installed = detectInstalledMacHookInstallation();
  if (installed.profiles.length === 0) return current;
  if (!installed.paths) {
    throw new Error(
      `Cannot control macOS shell integration: managed profile markers exist (${installed.profiles.join(', ')}) `
      + 'but the sourced hook path could not be identified unambiguously. No changes were made.',
    );
  }
  if (!sameMacShellPaths(installed.paths, current)) {
    throw new Error(
      `macOS shell integration is installed for data directory ${currentDataDirFor(installed.paths)} `
      + `(hooks at ${installed.paths.hooksDir}), not the current data directory ${currentDataDirFor(current)}. `
      + 'Set APPDATA to the matching data directory and retry; no changes were made.',
    );
  }
  return current;
}

function rcMarkersSourceScript(rcContent: string, expectedScript: string): boolean {
  const scripts = extractManagedRcScriptPaths(rcContent);
  return scripts.length > 0 && scripts.every((script) => script === expectedScript);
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

function rcHasMarker(path: string): boolean {
  try {
    return existsSync(path) && readFileSync(path, 'utf-8').includes(START_MARKER);
  } catch {
    return false;
  }
}

export function enableMacShellHooks(options: { shells?: string[]; env?: NodeJS.ProcessEnv; home?: string } = {}): {
  modulePath: string;
  changed: string[];
  shells: string[];
} {
  const paths = getMacShellPaths();
  // Never accept an existing marker as installation evidence unless it
  // actually sources this data directory's hook script. Markers from another
  // installation must be removed/disabled there first.
  const existing = detectInstalledMacHookInstallation();
  if (existing.profiles.length > 0) {
    if (!existing.paths) {
      throw new Error(
        `Unable to enable shell integration: managed markers exist in ${existing.profiles.join(', ')} `
        + 'but their sourced hook path could not be identified unambiguously. Remove or disable them first.',
      );
    }
    if (!sameMacShellPaths(existing.paths, paths)) {
      throw new Error(
        `Unable to enable shell integration for data directory ${currentDataDirFor(paths)}: existing markers `
        + `source hooks installed under ${currentDataDirFor(existing.paths)}. Disable that installation with its `
        + 'matching APPDATA first, or run `dejavu shell disable` from the matching installation.',
      );
    }
  }
  mkdirSync(paths.hooksDir, { recursive: true, mode: 0o700 });
  writeFileSync(paths.helperPath, buildHookHelper(paths), { encoding: 'utf-8', mode: 0o700 });
  writeFileSync(join(paths.hooksDir, 'dejavu.zsh'), buildZshHookScript(paths), { encoding: 'utf-8', mode: 0o700 });
  writeFileSync(join(paths.hooksDir, 'dejavu.bash'), buildBashHookScript(paths), { encoding: 'utf-8', mode: 0o700 });
  writeFileSync(join(paths.hooksDir, 'dejavu.fish'), buildFishHookScript(paths), { encoding: 'utf-8', mode: 0o700 });

  const targets = resolveRcTargets(options);
  const changed: string[] = [];
  const shells: string[] = [];
  const failed: string[] = [];
  let prepared = 0;
  for (const target of targets) {
    if (patchRc(target.path, rcSnippet(target.shell, paths))) {
      changed.push(target.path);
      if (!shells.includes(target.shell)) shells.push(target.shell);
      prepared++;
    } else {
      let content = '';
      try {
        content = existsSync(target.path) ? readFileSync(target.path, 'utf-8') : '';
      } catch {
        content = '';
      }
      const expectedScript = join(paths.hooksDir, `dejavu.${target.shell}`);
      if (rcMarkersSourceScript(content, expectedScript)) {
        // Already patched by this installation: installation evidence, not a
        // failure, and changed stays empty so callers do not report a rewrite.
        if (!shells.includes(target.shell)) shells.push(target.shell);
        prepared++;
      } else {
        failed.push(target.path);
      }
    }
  }
  if (prepared === 0) {
    throw new Error(
      `Unable to enable shell integration: no configured profile could be updated (${failed.join(', ')}). `
      + 'Check file permissions; tracking was not enabled.',
    );
  }
  const config = loadConfig();
  config.tracking.enabled = true;
  config.tracking.shellIntegration = true;
  saveConfig(config);
  return { modulePath: paths.hooksDir, changed, shells };
}

export function disableMacShellHooks(): string[] {
  const paths = requireControllableMacShellPaths();
  mkdirSync(dirname(paths.logPath), { recursive: true, mode: 0o700 });
  // Mutate controls under the spool lock so a helper that already passed its
  // pre-lock policy check cannot append after disable returns: it rechecks
  // config inside the same lock.
  return withSpoolLockSync(paths.logPath, () => {
    const changed: string[] = [];
    for (const path of getAllRcCandidates()) {
      if (unpatchRc(path)) changed.push(path);
    }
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
  });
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
  const { pausePath, logPath } = requireControllableMacShellPaths();
  mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
  // Share the helper's completion boundary: any in-flight helper holding the
  // lock finishes before pause returns; later helpers recheck paused state
  // inside the lock and drop the record.
  withSpoolLockSync(logPath, () => {
    mkdirSync(dirname(pausePath), { recursive: true, mode: 0o700 });
    writeFileSync(pausePath, new Date().toISOString(), { encoding: 'utf-8', mode: 0o600 });
    const config = loadConfig();
    config.tracking.paused = true;
    saveConfig(config);
  });
}

export function resumeMacShellTracking(): void {
  const { pausePath, logPath } = requireControllableMacShellPaths();
  mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
  withSpoolLockSync(logPath, () => {
    if (existsSync(pausePath)) {
      try {
        unlinkSync(pausePath);
      } catch (error) {
        // A surviving pause file keeps the helper and loaded hooks blocked, so
        // never save tracking.paused=false unless removal actually happened.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw new Error(
            `Unable to remove pause file ${pausePath}: ${(error as Error).message}. Tracking remains paused.`,
          );
        }
      }
    }
    const config = loadConfig();
    config.tracking.paused = false;
    saveConfig(config);
  });
}

// Keep shellDoubleQuoteEscape referenced for potential script escaping helpers.
void shellDoubleQuoteEscape;
