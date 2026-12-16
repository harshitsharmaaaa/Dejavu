/**
 * Optional macOS LaunchAgent management.
 *
 * Never installed automatically and never during `dejavu init`. Enabling is an
 * explicit user action (`dejavu background enable`), runs as the logged-in
 * user without sudo/root, writes a plain inspectable plist in
 * ~/Library/LaunchAgents and loads it with launchctl if available.
 */

import { execFile, spawnSync } from 'child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync, writeSync } from 'fs';
import { homedir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { getLogPath } from '../../../core/paths/paths.js';

export const LAUNCH_AGENT_LABEL = 'dev.dejavu.sync';
export const DEFAULT_INTERVAL_MINUTES = 60;

export interface LaunchAgentConfig {
  label: string;
  nodePath: string;
  cliPath: string;
  args: string[];
  intervalMinutes: number;
  stdoutPath: string;
  stderrPath: string;
  workingDirectory?: string;
  /** PATH captured from the process running `background enable`; launchd's default PATH may omit Homebrew and user tool directories. */
  environmentPath?: string;
  /** Selected data-directory override (`APPDATA`) so scheduled sync uses the same store. */
  environmentAppData?: string;
}

export interface LaunchAgentDeps {
  env?: NodeJS.ProcessEnv;
  uid?: number;
  cliPath?: string;
  logPath?: string;
  runLaunchctl?: (args: string[]) => { ok: boolean; output: string };
}

function homeDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.HOME && env.HOME.trim().length > 0 ? env.HOME : homedir();
}

export function getLaunchAgentPlistPath(env: NodeJS.ProcessEnv = process.env, home: string = homeDir(env)): string {
  return join(home, 'Library', 'LaunchAgents', `${LAUNCH_AGENT_LABEL}.plist`);
}

/**
 * The LaunchAgent label/plist path is shared across data directories, so
 * concurrent enable/disable operations for different APPDATA values must be
 * serialized at the plist level. Without this lock, one caller's plist write
 * could be the file another caller's bootstrap consumes (label-only checks
 * cannot distinguish the configurations). The lock lives next to the plist
 * and is held across write + launchctl calls + verification.
 */
const launchAgentLockWait = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
const LAUNCH_AGENT_LOCK_TIMEOUT_MS = 30_000;
const LAUNCH_AGENT_LOCK_STALE_MS = 60_000;

function launchAgentLockPath(plistPath: string): string {
  return join(dirname(plistPath), `.${LAUNCH_AGENT_LABEL}.lock`);
}

function acquireLaunchAgentLock(plistPath: string): number | null {
  const lockPath = launchAgentLockPath(plistPath);
  try {
    mkdirSync(dirname(lockPath), { recursive: true });
  } catch {
    return null;
  }
  const deadline = Date.now() + LAUNCH_AGENT_LOCK_TIMEOUT_MS;
  while (true) {
    try {
      const fd = openSync(lockPath, 'wx', 0o600);
      try {
        writeSync(fd, `${process.pid}\n`);
      } catch {
        // Best-effort owner marker; the exclusive create is the lock.
      }
      return fd;
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? String(error.code) : '';
      if (code !== 'EEXIST') return null;
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > LAUNCH_AGENT_LOCK_STALE_MS) unlinkSync(lockPath);
      } catch {
        // Another process released it or will retry.
      }
      if (Date.now() >= deadline) return null;
      Atomics.wait(launchAgentLockWait, 0, 0, 25);
    }
  }
}

function releaseLaunchAgentLock(fd: number, plistPath: string): void {
  try { closeSync(fd); } catch { /* ignore */ }
  try { unlinkSync(launchAgentLockPath(plistPath)); } catch { /* ignore */ }
}

function resolveCliPath(override?: string): string {
  if (override && override.trim().length > 0) return override;
  const argv1 = process.argv[1];
  if (argv1 && /\.(?:m?js|cjs)$/.test(argv1) && existsSync(argv1)) return argv1;
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, '..', '..', '..', '..', 'dist', 'index.js'),
    join(here, '..', '..', '..', '..', '..', 'dist', 'index.js'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[0];
}

export function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildLaunchAgentPlist(config: LaunchAgentConfig): string {
  const programArguments = [config.nodePath, config.cliPath, ...config.args];
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${xmlEscape(config.label)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    ...programArguments.map((arg) => `    <string>${xmlEscape(arg)}</string>`),
    '  </array>',
    '  <key>StartInterval</key>',
    `  <integer>${Math.max(60, Math.round(config.intervalMinutes * 60))}</integer>`,
    '  <key>RunAtLoad</key>',
    '  <false/>',
    '  <key>ProcessType</key>',
    '  <string>Background</string>',
    '  <key>StandardOutPath</key>',
    `  <string>${xmlEscape(config.stdoutPath)}</string>`,
    '  <key>StandardErrorPath</key>',
    `  <string>${xmlEscape(config.stderrPath)}</string>`,
  ];
  if (config.workingDirectory) {
    lines.push('  <key>WorkingDirectory</key>', `  <string>${xmlEscape(config.workingDirectory)}</string>`);
  }
  const environmentEntries: Array<[string, string]> = [];
  if (config.environmentPath && config.environmentPath.trim().length > 0) {
    environmentEntries.push(['PATH', config.environmentPath]);
  }
  if (config.environmentAppData && config.environmentAppData.trim().length > 0) {
    // The CLI honours APPDATA as an explicit data-directory override on every
    // platform. Scheduled sync must use the same store as the interactive CLI
    // rather than silently falling back to the platform default directory.
    environmentEntries.push(['APPDATA', config.environmentAppData]);
  }
  if (environmentEntries.length > 0) {
    lines.push(
      '  <key>EnvironmentVariables</key>',
      '  <dict>',
      ...environmentEntries.flatMap(([key, value]) => [
        `    <key>${xmlEscape(key)}</key>`,
        `    <string>${xmlEscape(value)}</string>`,
      ]),
      '  </dict>',
    );
  }
  lines.push('</dict>', '</plist>', '');
  return lines.join('\n');
}

export function getLaunchAgentConfig(options: {
  intervalMinutes?: number;
  cliPath?: string;
  logPath?: string;
  env?: NodeJS.ProcessEnv;
} = {}): LaunchAgentConfig {
  const intervalMinutes = options.intervalMinutes && Number.isFinite(options.intervalMinutes) && options.intervalMinutes >= 1
    ? Math.round(options.intervalMinutes)
    : DEFAULT_INTERVAL_MINUTES;
  const logPath = options.logPath || getLogPath();
  const stdoutPath = logPath.replace(/\.jsonl$/, '') + '.launchagent.log';
  const stderrPath = logPath.replace(/\.jsonl$/, '') + '.launchagent.err.log';
  const env = options.env || process.env;
  const environmentPath = env.PATH && env.PATH.trim().length > 0 ? env.PATH : undefined;
  const environmentAppData = env.APPDATA && env.APPDATA.trim().length > 0 ? env.APPDATA : undefined;
  return {
    label: LAUNCH_AGENT_LABEL,
    nodePath: process.execPath,
    cliPath: resolveCliPath(options.cliPath),
    args: ['sync', '--all', '--scheduled'],
    intervalMinutes,
    stdoutPath,
    stderrPath,
    ...(environmentPath ? { environmentPath } : {}),
    ...(environmentAppData ? { environmentAppData } : {}),
  };
}

function defaultRunLaunchctl(args: string[]): { ok: boolean; output: string } {
  try {
    const result = spawnSync('launchctl', args, {
      encoding: 'utf-8', timeout: 5000, maxBuffer: 256 * 1024,
    });
    if (result.error) return { ok: false, output: String(result.error.message || result.error) };
    return {
      ok: result.status === 0,
      output: `${result.stdout ?? ''}${result.stderr ?? ''}`.trim(),
    };
  } catch (error) {
    return { ok: false, output: String(error) };
  }
}

function currentUid(deps: LaunchAgentDeps): number {
  if (typeof deps.uid === 'number') return deps.uid;
  return typeof process.getuid === 'function' ? process.getuid() : 501;
}

export type LaunchAgentLoadState = 'loaded' | 'absent' | 'unknown';

/**
 * Query launchd with a three-way result: a failed `launchctl print` is NOT
 * proof of absence (launchctl may be unavailable, timeout, or error), so
 * only a recognisable not-found response counts as confirmed absent.
 * Callers that certify unload must treat 'unknown' as indeterminate.
 */
export function launchAgentLoadState(uid: number, deps: LaunchAgentDeps = {}): LaunchAgentLoadState {
  const run = deps.runLaunchctl || defaultRunLaunchctl;
  const result = run(['print', `gui/${uid}/${LAUNCH_AGENT_LABEL}`]);
  if (result.ok) return 'loaded';
  if (/not found|could not find|no such process/i.test(result.output)) return 'absent';
  return 'unknown';
}

export function isLaunchAgentLoaded(uid: number, deps: LaunchAgentDeps = {}): boolean {
  return launchAgentLoadState(uid, deps) === 'loaded';
}

export interface LaunchAgentStatus {
  installed: boolean;
  loaded: boolean;
  loadState: LaunchAgentLoadState;
  label: string;
  plistPath: string;
  intervalMinutes: number | null;
  detail: string;
}

function readLaunchAgentPlistInfo(env: NodeJS.ProcessEnv): {
  plistPath: string;
  installed: boolean;
  intervalMinutes: number | null;
} {
  const plistPath = getLaunchAgentPlistPath(env);
  const installed = existsSync(plistPath);
  let intervalMinutes: number | null = null;
  if (installed) {
    try {
      const text = readFileSync(plistPath, 'utf-8');
      const match = /<key>StartInterval<\/key>\s*<integer>(\d+)<\/integer>/.exec(text);
      if (match) intervalMinutes = Math.round(Number(match[1]) / 60);
    } catch {
      // Ignore unreadable plist detail.
    }
  }
  return { plistPath, installed, intervalMinutes };
}

function formatLaunchAgentStatus(
  installed: boolean,
  loadState: LaunchAgentLoadState,
  plistPath: string,
  intervalMinutes: number | null,
  uid: number,
): LaunchAgentStatus {
  // Always query launchd: a job can stay loaded after its plist is removed (or
  // after a partial `bootout`), and `background status` must report that truth
  // instead of assuming loaded === installed. A failed query is reported as
  // indeterminate, never as not-loaded.
  const loaded = loadState === 'loaded';
  const detail = loadState === 'unknown'
    ? `launchd state for ${LAUNCH_AGENT_LABEL} could not be determined (launchctl unavailable or failed); treat loaded state as unknown.${installed ? ` Plist is installed at ${plistPath}.` : ''}`
    : installed
      ? loaded
        ? `Loaded as gui/${uid}/${LAUNCH_AGENT_LABEL} (runs as your user; no root privileges).`
        : `Installed at ${plistPath} but not currently loaded by launchctl.`
      : loaded
        ? `Loaded as gui/${uid}/${LAUNCH_AGENT_LABEL}, but no plist is installed at ${plistPath}.`
        : 'No DEJAVU LaunchAgent is installed. Optional background sync is disabled by default.';
  return { installed, loaded, loadState, label: LAUNCH_AGENT_LABEL, plistPath, intervalMinutes, detail };
}

export function getLaunchAgentStatus(deps: LaunchAgentDeps = {}): LaunchAgentStatus {
  const env = deps.env || process.env;
  const { plistPath, installed, intervalMinutes } = readLaunchAgentPlistInfo(env);
  const uid = currentUid(deps);
  const loadState = launchAgentLoadState(uid, deps);
  return formatLaunchAgentStatus(installed, loadState, plistPath, intervalMinutes, uid);
}

/** Non-blocking variant for the TUI refresh loop: launchctl runs via execFile. */
function defaultRunLaunchctlAsync(args: string[]): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    execFile('launchctl', args, { encoding: 'utf-8', timeout: 5000, maxBuffer: 256 * 1024 }, (error, stdout, stderr) => {
      const output = `${stdout ?? ''}${stderr ?? ''}`.trim();
      if (error && typeof (error as { code?: unknown }).code === 'string') {
        resolve({ ok: false, output: String(error.message || error) });
        return;
      }
      resolve({ ok: !error, output });
    });
  });
}

export async function getLaunchAgentStatusAsync(deps: LaunchAgentDeps = {}): Promise<LaunchAgentStatus> {
  const env = deps.env || process.env;
  const { plistPath, installed, intervalMinutes } = readLaunchAgentPlistInfo(env);
  const uid = currentUid(deps);
  const result = await defaultRunLaunchctlAsync(['print', `gui/${uid}/${LAUNCH_AGENT_LABEL}`]);
  const loadState: LaunchAgentLoadState = result.ok
    ? 'loaded'
    : /not found|could not find|no such process/i.test(result.output)
      ? 'absent'
      : 'unknown';
  return formatLaunchAgentStatus(installed, loadState, plistPath, intervalMinutes, uid);
}

export function enableLaunchAgent(options: { intervalMinutes?: number } = {}, deps: LaunchAgentDeps = {}): {
  ok: boolean;
  message: string;
  status: LaunchAgentStatus;
} {
  const env = deps.env || process.env;
  const plistPath = getLaunchAgentPlistPath(env);
  const lock = acquireLaunchAgentLock(plistPath);
  if (lock === null) {
    return {
      ok: false,
      message: `Could not acquire the LaunchAgent control lock for ${plistPath} within ${LAUNCH_AGENT_LOCK_TIMEOUT_MS / 1000}s (another \`dejavu background\` operation may be running). No changes were made.`,
      status: getLaunchAgentStatus(deps),
    };
  }
  try {
  const config = getLaunchAgentConfig({
    intervalMinutes: options.intervalMinutes,
    cliPath: deps.cliPath,
    logPath: deps.logPath,
    env,
  });
  const expectedPlist = buildLaunchAgentPlist(config);
  try {
    mkdirSync(dirname(plistPath), { recursive: true });
    mkdirSync(dirname(config.stdoutPath), { recursive: true });
    writeFileSync(plistPath, expectedPlist, 'utf-8');
  } catch (error) {
    return {
      ok: false,
      message: `Failed to write LaunchAgent plist: ${String(error)}`,
      status: getLaunchAgentStatus(deps),
    };
  }
  const run = deps.runLaunchctl || defaultRunLaunchctl;
  const uid = currentUid(deps);
  // Re-bootstrap cleanly if a previous job is already loaded.
  run(['bootout', `gui/${uid}/${LAUNCH_AGENT_LABEL}`]);
  const loaded = run(['bootstrap', `gui/${uid}`, plistPath]);
  const status = getLaunchAgentStatus(deps);
  if (loaded.ok && status.loaded) {
    // Bind success to the configuration this call registered: the plist path
    // and label are shared across data directories, so a concurrent enable
    // for another APPDATA could have replaced the file between our write
    // and bootstrap. A label check alone cannot distinguish that; compare
    // the on-disk plist byte-for-byte with what we wrote.
    let registeredPlist: string | null = null;
    try {
      registeredPlist = readFileSync(plistPath, 'utf-8');
    } catch {
      registeredPlist = null;
    }
    if (registeredPlist !== expectedPlist) {
      return {
        ok: false,
        message: `LaunchAgent plist at ${plistPath} changed during enable (another enable for a different configuration likely replaced it), so this configuration was not certified. Re-run \`dejavu background enable\` to register it again.`,
        status,
      };
    }
    return {
      ok: true,
      message: `DEJAVU background sync enabled every ${config.intervalMinutes} minute(s) as ${LAUNCH_AGENT_LABEL}. Remove anytime with \`dejavu background disable\`.`,
      status,
    };
  }
  if (!loaded.ok) {
    return {
      ok: false,
      message: `LaunchAgent plist written to ${plistPath}, but launchctl bootstrap failed (${loaded.output || 'unavailable'}). The job was not loaded. Inspect the plist, load it manually, or remove it with \`dejavu background disable\`.`,
      status,
    };
  }
  return {
    ok: false,
    message: `LaunchAgent plist written to ${plistPath} and launchctl bootstrap reported success, but launchd did not report ${LAUNCH_AGENT_LABEL} as loaded. Inspect with \`dejavu background status\` or remove with \`dejavu background disable\`.`,
    status,
  };
  } finally {
    releaseLaunchAgentLock(lock, plistPath);
  }
}

export function disableLaunchAgent(deps: LaunchAgentDeps = {}): {
  ok: boolean;
  message: string;
  status: ReturnType<typeof getLaunchAgentStatus>;
} {
  const env = deps.env || process.env;
  const plistPath = getLaunchAgentPlistPath(env);
  const lock = acquireLaunchAgentLock(plistPath);
  if (lock === null) {
    return {
      ok: false,
      message: `Could not acquire the LaunchAgent control lock for ${plistPath} within ${LAUNCH_AGENT_LOCK_TIMEOUT_MS / 1000}s (another \`dejavu background\` operation may be running). No changes were made.`,
      status: getLaunchAgentStatus(deps),
    };
  }
  try {
  const run = deps.runLaunchctl || defaultRunLaunchctl;
  const uid = currentUid(deps);
  const target = `gui/${uid}/${LAUNCH_AGENT_LABEL}`;
  const installed = existsSync(plistPath);
  let bootout: { ok: boolean; output: string } | null = null;

  if (installed || launchAgentLoadState(uid, deps) === 'loaded') {
    // A job can remain loaded if its plist was deleted manually.
    bootout = run(['bootout', target]);
  }

  // Certify unload from launchd's answer, not from bootout's exit code: a
  // failed status query is indeterminate and must not be reported as a
  // successful removal (the job may still be registered and scheduled).
  const loadState = launchAgentLoadState(uid, deps);
  const status = getLaunchAgentStatus(deps);
  if (loadState === 'unknown') {
    const detail = bootout && !bootout.ok && bootout.output ? ` (${bootout.output})` : '';
    return {
      ok: false,
      message: `Could not verify that ${LAUNCH_AGENT_LABEL} was unloaded from launchd (launchctl status query failed)${detail}. The LaunchAgent may still be scheduled; the plist was left in place. Check with \`launchctl print ${target}\` and retry \`dejavu background disable\`.`,
      status,
    };
  }
  if (loadState === 'loaded') {
    const detail = bootout && !bootout.ok && bootout.output ? ` (${bootout.output})` : '';
    if (installed) {
      try { unlinkSync(plistPath); } catch { /* reported below via loaded state */ }
    }
    return {
      ok: false,
      message: installed
        ? `LaunchAgent plist removed (${plistPath}), but launchd still reports ${LAUNCH_AGENT_LABEL} as loaded${detail}. It may keep running until logout; unload with \`launchctl bootout ${target}\` or restart.`
        : `${LAUNCH_AGENT_LABEL} is still loaded in launchd${detail}. Unload with \`launchctl bootout ${target}\` or restart.`,
      status: {
        ...getLaunchAgentStatus(deps),
        loaded: true,
        loadState: 'loaded',
        detail: `Still loaded as ${target} after removal attempt.`,
      },
    };
  }

  // Confirmed absent: only now remove the plist and report success.
  if (installed) {
    try {
      unlinkSync(plistPath);
    } catch (error) {
      return {
        ok: false,
        message: `LaunchAgent unloaded, but failed to remove LaunchAgent plist: ${String(error)}`,
        status: getLaunchAgentStatus(deps),
      };
    }
    return {
      ok: true,
      message: `DEJAVU background LaunchAgent removed (${plistPath}).`,
      status: getLaunchAgentStatus(deps),
    };
  }
  return {
    ok: true,
    message: 'No DEJAVU LaunchAgent was installed; nothing to remove.',
    status,
  };
  } finally {
    releaseLaunchAgentLock(lock, plistPath);
  }
}
