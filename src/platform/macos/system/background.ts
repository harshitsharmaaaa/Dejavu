/**
 * Optional macOS LaunchAgent management.
 *
 * Never installed automatically and never during `dejavu init`. Enabling is an
 * explicit user action (`dejavu background enable`), runs as the logged-in
 * user without sudo/root, writes a plain inspectable plist in
 * ~/Library/LaunchAgents and loads it with launchctl if available.
 */

import { spawnSync } from 'child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'fs';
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
  /** Login-shell PATH; launchd's default PATH may omit Homebrew and user tool directories. */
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
    args: ['sync', '--all'],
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

export function isLaunchAgentLoaded(uid: number, deps: LaunchAgentDeps = {}): boolean {
  const run = deps.runLaunchctl || defaultRunLaunchctl;
  const result = run(['print', `gui/${uid}/${LAUNCH_AGENT_LABEL}`]);
  return result.ok;
}

export function getLaunchAgentStatus(deps: LaunchAgentDeps = {}): {
  installed: boolean;
  loaded: boolean;
  label: string;
  plistPath: string;
  intervalMinutes: number | null;
  detail: string;
} {
  const env = deps.env || process.env;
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
  // Always query launchd: a job can stay loaded after its plist is removed (or
  // after a partial `bootout`), and `background status` must report that truth
  // instead of assuming loaded === installed.
  const loaded = isLaunchAgentLoaded(currentUid(deps), deps);
  const detail = installed
    ? loaded
      ? `Loaded as gui/${currentUid(deps)}/${LAUNCH_AGENT_LABEL} (runs as your user; no root privileges).`
      : `Installed at ${plistPath} but not currently loaded by launchctl.`
    : loaded
      ? `Loaded as gui/${currentUid(deps)}/${LAUNCH_AGENT_LABEL}, but no plist is installed at ${plistPath}.`
      : 'No DEJAVU LaunchAgent is installed. Optional background sync is disabled by default.';
  return { installed, loaded, label: LAUNCH_AGENT_LABEL, plistPath, intervalMinutes, detail };
}

export function enableLaunchAgent(options: { intervalMinutes?: number } = {}, deps: LaunchAgentDeps = {}): {
  ok: boolean;
  message: string;
  status: ReturnType<typeof getLaunchAgentStatus>;
} {
  const env = deps.env || process.env;
  const plistPath = getLaunchAgentPlistPath(env);
  const config = getLaunchAgentConfig({
    intervalMinutes: options.intervalMinutes,
    cliPath: deps.cliPath,
    logPath: deps.logPath,
    env,
  });
  try {
    mkdirSync(dirname(plistPath), { recursive: true });
    mkdirSync(dirname(config.stdoutPath), { recursive: true });
    writeFileSync(plistPath, buildLaunchAgentPlist(config), 'utf-8');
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
}

export function disableLaunchAgent(deps: LaunchAgentDeps = {}): {
  ok: boolean;
  message: string;
  status: ReturnType<typeof getLaunchAgentStatus>;
} {
  const env = deps.env || process.env;
  const plistPath = getLaunchAgentPlistPath(env);
  const run = deps.runLaunchctl || defaultRunLaunchctl;
  const uid = currentUid(deps);
  const target = `gui/${uid}/${LAUNCH_AGENT_LABEL}`;
  const installed = existsSync(plistPath);
  let bootout: { ok: boolean; output: string } | null = null;

  if (installed) {
    bootout = run(['bootout', target]);
    try {
      unlinkSync(plistPath);
    } catch (error) {
      return {
        ok: false,
        message: `Failed to remove LaunchAgent plist: ${String(error)}`,
        status: getLaunchAgentStatus(deps),
      };
    }
  } else if (isLaunchAgentLoaded(uid, deps)) {
    // A job can remain loaded if its plist was deleted manually.
    bootout = run(['bootout', target]);
  }

  const stillLoaded = isLaunchAgentLoaded(uid, deps);
  const status = getLaunchAgentStatus(deps);
  if (stillLoaded) {
    const detail = bootout && !bootout.ok && bootout.output ? ` (${bootout.output})` : '';
    return {
      ok: false,
      message: installed
        ? `LaunchAgent plist removed (${plistPath}), but launchd still reports ${LAUNCH_AGENT_LABEL} as loaded${detail}. It may keep running until logout; unload with \`launchctl bootout ${target}\` or restart.`
        : `${LAUNCH_AGENT_LABEL} is still loaded in launchd${detail}. Unload with \`launchctl bootout ${target}\` or restart.`,
      status: {
        ...status,
        loaded: true,
        detail: `Still loaded as ${target} after removal attempt.`,
      },
    };
  }
  if (installed) {
    return {
      ok: true,
      message: `DEJAVU background LaunchAgent removed (${plistPath}).`,
      status,
    };
  }
  return {
    ok: true,
    message: 'No DEJAVU LaunchAgent was installed; nothing to remove.',
    status,
  };
}
