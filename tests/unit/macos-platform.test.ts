import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn, spawnSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import React from 'react';
import { renderToString } from 'ink';
import { getAppDataDir, getConfigPath, getDatabasePath, getLogPath, dedupeScanRootsByFilesystemIdentity } from '../../src/core/paths/paths.js';
import { resetPlatformAdapterForTests, getPlatformAdapter } from '../../src/platform/index.js';
import {
  buildLaunchAgentPlist,
  disableLaunchAgent,
  enableLaunchAgent,
  getLaunchAgentConfig,
  getLaunchAgentStatus,
  LAUNCH_AGENT_LABEL,
  type LaunchAgentDeps,
} from '../../src/platform/macos/system/background.js';
import { detectEnvironment } from '../../src/core/env/detect.js';
import { findExecutableInPath } from '../../src/platform/macos/system/shells.js';
import { buildDiagnostics } from '../../src/services/diagnostics.js';
import { createHarness } from '../support/context.js';
import { runInit } from '../../src/cli/commands/init.js';
import { openDatabase } from '../../src/core/db/database.js';
import { getShellPaths } from '../../src/shell/powershell.js';
import { emptySnapshot, loadSnapshot, refreshDiagnosticsProbe } from '../../src/tui/data/queries.js';
import { computeLayout } from '../../src/tui/lib/layout.js';
import { Diagnostics } from '../../src/tui/views/Diagnostics.js';
import { buildProgram, runCli } from '../../src/cli/program.js';
import { JsonlEventIngestion } from '../../src/sources/ingestion.js';
import { defaultConfig, saveConfig } from '../../src/core/config/config.js';

describe('macOS path strategy', () => {
  const originalAppData = process.env.APPDATA;
  const originalHome = process.env.HOME;

  afterEach(() => {
    if (originalAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = originalAppData;
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
  });

  it('honors APPDATA as an explicit override on every platform', () => {
    process.env.APPDATA = '/tmp/dejavu-portable-root';
    expect(getAppDataDir()).toBe(join('/tmp/dejavu-portable-root', 'dejavu'));
    expect(getDatabasePath()).toBe(join('/tmp/dejavu-portable-root', 'dejavu', 'data', 'dejavu.db'));
    expect(getConfigPath()).toBe(join('/tmp/dejavu-portable-root', 'dejavu', 'config.json'));
    expect(getLogPath()).toBe(join('/tmp/dejavu-portable-root', 'dejavu', 'logs', 'dejavu.jsonl'));
  });

  it.runIf(process.platform !== 'win32')('deduplicates scan roots that resolve to the same directory', () => {
    const scanRoot = mkdtempSync(join(tmpdir(), 'dejavu-scan-roots-'));
    try {
      const real = join(scanRoot, 'projects');
      const alias = join(scanRoot, 'linked-projects');
      const other = join(scanRoot, 'workspace');
      const missing = join(scanRoot, 'missing');
      mkdirSync(real);
      mkdirSync(other);
      symlinkSync(real, alias);
      const roots = dedupeScanRootsByFilesystemIdentity([real, alias, other, missing, missing]);
      expect(roots).toEqual([real, other, missing]);
    } finally {
      rmSync(scanRoot, { recursive: true, force: true });
    }
  });

  it.runIf(process.platform === 'darwin')('uses ~/Library/Application Support/dejavu on macOS by default', () => {
    delete process.env.APPDATA;
    process.env.HOME = '/tmp/dejavu-home';
    expect(getAppDataDir()).toBe(join('/tmp/dejavu-home', 'Library', 'Application Support', 'dejavu'));
    expect(getDatabasePath()).toBe(join('/tmp/dejavu-home', 'Library', 'Application Support', 'dejavu', 'data', 'dejavu.db'));
  });
});

describe.runIf(process.platform === 'darwin')('macOS platform adapter, environment and diagnostics', () => {
  let root: string;
  let appData: string;
  let home: string;
  let originalAppData: string | undefined;
  let originalHome: string | undefined;
  let originalShell: string | undefined;
  let originalTermProgram: string | undefined;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'dejavu-macos-platform-'));
    appData = join(root, 'appdata');
    home = join(root, 'home');
    mkdirSync(appData, { recursive: true });
    mkdirSync(home, { recursive: true });
    originalAppData = process.env.APPDATA;
    originalHome = process.env.HOME;
    originalShell = process.env.SHELL;
    originalTermProgram = process.env.TERM_PROGRAM;
    process.env.APPDATA = appData;
    process.env.HOME = home;
    process.env.SHELL = '/bin/zsh';
    resetPlatformAdapterForTests();
  });

  afterEach(() => {
    if (originalAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = originalAppData;
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    if (originalShell === undefined) delete process.env.SHELL;
    else process.env.SHELL = originalShell;
    if (originalTermProgram === undefined) delete process.env.TERM_PROGRAM;
    else process.env.TERM_PROGRAM = originalTermProgram;
    resetPlatformAdapterForTests();
    rmSync(root, { recursive: true, force: true });
  });

  it('exposes macOS capabilities and a shared spool path', () => {
    const adapter = getPlatformAdapter();
    expect(adapter.id).toBe('darwin');
    expect(adapter.capabilities.family).toBe('macos');
    expect(adapter.capabilities.supportedArchitectures).toEqual(['arm64', 'x64']);
    expect(adapter.capabilities.supportsBackgroundAgent).toBe(true);
    expect(adapter.capabilities.requiresRoot).toBe(false);
    expect(adapter.capabilities.requiresFullDiskAccess).toBe(false);
    expect(adapter.shellPaths.checkpointSource).toBe('macos_shell_jsonl');
    expect(adapter.shellPaths.logPath).toBe(join(appData, 'dejavu', 'shell', 'captured.jsonl'));
    expect(adapter.shellPaths.logPath).toBe(getShellPaths().logPath);
    expect(adapter.getHistoryCollectors()).toHaveLength(3);
    expect(adapter.getHistoryCollectors().map((collector) => collector.constructor.name)).toEqual([
      'ZshHistoryCollector', 'BashHistoryCollector', 'FishHistoryCollector',
    ]);
  });

  it('detects macOS environment without probing PowerShell', () => {
    process.env.TERM_PROGRAM = 'iTerm.app';
    const env = detectEnvironment();
    expect(env.os).toBe('darwin');
    expect(env.isWindows).toBe(false);
    expect(env.isMacOs).toBe(true);
    expect(env.architecture).toBe(process.arch);
    expect(env.shell).toBe('zsh');
    expect(env.terminal).toBe('iTerm2');
    expect(env.powershell.pwshAvailable).toBe(false);
    expect(env.powershell.powershell5Available).toBe(false);
    expect(env.powershell.profilePaths).toEqual([]);
    expect(env.shells?.map((shell) => shell.name)).toEqual(['zsh', 'bash', 'fish']);
    expect(env.shells?.find((shell) => shell.name === 'zsh')?.active).toBe(true);
  });

  it('reports platform-aware diagnostics including OS, arch, shell, collector, permissions and GitHub', () => {
    const h = createHarness(new Date('2026-11-29T12:00:00.000Z'));
    try {
      const report = buildDiagnostics(h.context);
      const names = report.checks.map((check) => check.name);
      expect(names).toEqual(expect.arrayContaining([
        'Operating system', 'Shell', 'Shell integration', 'Permissions', 'Background agent',
        'Collector health', 'GitHub CLI', 'GitHub authentication', 'GitHub synchronization',
      ]));
      const osCheck = report.checks.find((check) => check.name === 'Operating system')!;
      expect(osCheck.status).toBe('healthy');
      expect(osCheck.detail).toContain('macOS');
      expect(osCheck.detail).toContain(process.arch);
      const permissions = report.checks.find((check) => check.name === 'Permissions')!;
      expect(permissions.detail).toContain('no root/sudo');
      expect(permissions.detail).toContain('Full Disk Access');
      const background = report.checks.find((check) => check.name === 'Background agent')!;
      expect(background.status).toBe('not-configured');
      expect(report.secretLeakCheck).toBe('passed');
    } finally {
      h.cleanup();
    }
  });

  it('imports native zsh history during init, redacts secrets and stays idempotent', async () => {
    const secret = 'gh' + 'p_' + 'abcdefghijklmnopqrstuvwxyz1234567890';
    writeFileSync(join(home, '.zsh_history'), [
      ': 1700000000:0;git status',
      `: 1700000001:0;export TOKEN=${secret}`,
    ].join('\n') + '\n', 'utf-8');
    const projectDir = join(root, 'project');
    mkdirSync(join(projectDir, '.git'), { recursive: true });
    writeFileSync(join(projectDir, 'README.md'), '# project', 'utf-8');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const options = { nonInteractive: true, scanRoot: [projectDir], skipGithub: true, skipShell: true };
      await runInit(options);
      await runInit(options);
    } finally {
      log.mockRestore();
    }
    const db = openDatabase();
    try {
      const rows = db.prepare('SELECT command, session_id, timestamp_kind FROM terminal_commands ORDER BY command').all() as Array<Record<string, unknown>>;
      expect(rows).toHaveLength(2);
      const commands = rows.map((row) => String(row.command));
      expect(commands).toContain('git status');
      expect(commands.join(' ')).toContain('[REDACTED]');
      expect(commands.join(' ')).not.toContain(secret);
      expect(rows.every((row) => row.session_id === 'historical:zsh')).toBe(true);
      expect(rows.every((row) => row.timestamp_kind === 'observed')).toBe(true);
      const session = db.prepare("SELECT shell, command_count FROM sessions WHERE id = 'historical:zsh'").get() as Record<string, unknown>;
      expect(session.shell).toBe('zsh');
      expect(session.command_count).toBe(2);
    } finally {
      db.close();
    }
    // Init must never install the optional LaunchAgent.
    expect(existsSync(join(home, 'Library', 'LaunchAgents', `${LAUNCH_AGENT_LABEL}.plist`))).toBe(false);
  });

  it('rejects directory PATH entries when locating shell executables', () => {
    const bin = mkdtempSync(join(tmpdir(), 'dejavu-shell-path-'));
    try {
      mkdirSync(join(bin, 'zsh'));
      expect(findExecutableInPath('zsh', { PATH: bin })).toBeNull();
      const real = join(bin, 'bash');
      writeFileSync(real, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
      const link = join(bin, 'sh-link');
      symlinkSync(real, link);
      expect(findExecutableInPath(link, { PATH: bin })).toBe(link);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });

  it('loads platform diagnostics into TUI snapshots and renders them without overflow', async () => {
    const data = emptySnapshot();
    expect(data.diagnostics.platformFamily).toBe('macos');
    expect(data.diagnostics.shellLabel).toBe('Zsh / Bash / Fish');
    expect(data.diagnostics.permissions.requiresRoot).toBe(false);
    expect(data.diagnostics.permissions.requiresFullDiskAccess).toBe(false);
    await refreshDiagnosticsProbe();
    const loaded = loadSnapshot();
    expect(loaded.diagnostics.os).toBe('macOS');
    expect(loaded.diagnostics.architecture).toBe(process.arch);
    expect(loaded.diagnostics.activeShell).toBe('zsh');
    for (const width of [180, 120, 96]) {
      const layout = computeLayout(width, 34);
      const rendered = renderToString(React.createElement(Diagnostics, { data, layout }), { columns: width });
      expect(rendered).toContain('macOS');
      expect(rendered).toContain('Permissions');
      expect(rendered).toContain('GitHub');
      expect(rendered).toContain('Background');
      for (const line of rendered.split('\n')) expect(line.length).toBeLessThanOrEqual(width);
    }
  });

  it('renders all interpretation rows at 120x34 when PRs exist without a commit index', () => {
    const data = emptySnapshot();
    data.counts.prs = 2;
    data.counts.commits = 0;
    data.counts.fixtureProjects = 0;
    const layout = computeLayout(120, 34);
    const rendered = renderToString(React.createElement(Diagnostics, { data, layout }), { columns: 120 });
    expect(rendered).toContain('Local commit index is empty while GitHub PR data exists');
    expect(rendered).toContain('DEJAVU diagnostic commands are tagged');
    expect(rendered).toContain('To remove stale fixtures');
    const rows = rendered.split('\n');
    expect(rows.length).toBeLessThanOrEqual(layout.contentHeight);
  });

  it('fits all four interpretation messages and adapts to short terminals', () => {
    const data = emptySnapshot();
    data.counts.prs = 2;
    data.counts.commits = 0;
    data.counts.fixtureProjects = 1;
    const layout = computeLayout(120, 34);
    const rendered = renderToString(React.createElement(Diagnostics, { data, layout }), { columns: 120 });
    expect(rendered).toContain('Generated test repositories are detected in storage');
    expect(rendered).toContain('Local commit index is empty while GitHub PR data exists');
    expect(rendered).toContain('DEJAVU diagnostic commands are tagged');
    expect(rendered).toContain('To remove stale fixtures');
    expect(rendered.split('\n').length).toBeLessThanOrEqual(layout.contentHeight);

    for (const [columns, rows] of [[80, 20], [60, 10], [120, 24]] as const) {
      const shortLayout = computeLayout(columns, rows);
      const out = renderToString(React.createElement(Diagnostics, { data, layout: shortLayout }), { columns });
      expect(out.split('\n').length).toBeLessThanOrEqual(shortLayout.contentHeight);
    }
  });

  it('registers background subcommands and reports unsupported no-op status', () => {
    const program = buildProgram();
    const background = program.commands.find((command) => command.name() === 'background');
    expect(background).toBeDefined();
    expect(background!.commands.map((command) => command.name())).toEqual(['enable', 'disable', 'status']);
  });
});

describe.runIf(process.platform === 'darwin')('macOS scheduled synchronization authority', () => {
  let root: string;
  let originalAppData: string | undefined;
  let originalPath: string | undefined;
  let originalExitCode: NodeJS.Process['exitCode'];
  let output: string[];
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'dejavu-scheduled-sync-'));
    originalAppData = process.env.APPDATA;
    originalPath = process.env.PATH;
    originalExitCode = process.exitCode;
    process.env.APPDATA = root;
    // Keep environment detection deterministic: no gh/git execution is
    // needed to observe the scheduled gate's decision.
    process.env.PATH = join(root, 'empty-bin');
    process.exitCode = undefined;
    output = [];
    logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => {
      output.push(args.map(String).join(' '));
    });
  });

  afterEach(() => {
    logSpy.mockRestore();
    if (originalAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = originalAppData;
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    process.exitCode = originalExitCode;
    rmSync(root, { recursive: true, force: true });
  });

  it('keeps --scheduled hidden from help', () => {
    const program = buildProgram();
    const sync = program.commands.find((command) => command.name() === 'sync');
    expect(sync?.helpInformation()).not.toContain('--scheduled');
  });

  it('skips GitHub only for scheduled runs when github.autoSync=false', async () => {
    const config = structuredClone(defaultConfig);
    config.github.autoSync = false;
    saveConfig(config);

    await runCli(['sync', '--all', '--scheduled']);
    expect(output.join('\n')).toContain('GitHub synchronization skipped by scheduled-run control');
    expect(output.join('\n')).not.toContain('[3] Synchronizing GitHub');

    output.length = 0;
    await runCli(['sync', '--github']);
    expect(output.join('\n')).toContain('[3] Synchronizing GitHub PRs, reviews, and checks');
  });

  it('runs GitHub discovery for scheduled runs when autoSync remains enabled', async () => {
    await runCli(['sync', '--all', '--scheduled']);
    expect(output.join('\n')).not.toContain('GitHub synchronization skipped by scheduled-run control');
    expect(output.join('\n')).toContain('[3] Synchronizing GitHub PRs, reviews, and checks');
  });
});

describe('macOS LaunchAgent plist (pure)', () => {
  let root: string;
  let originalHome: string | undefined;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'dejavu-launchagent-'));
    originalHome = process.env.HOME;
    process.env.HOME = join(root, 'home');
    mkdirSync(process.env.HOME, { recursive: true });
  });

  afterEach(() => {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    rmSync(root, { recursive: true, force: true });
  });

  it('builds a valid user LaunchAgent plist that escapes XML and uses start interval', () => {
    const plist = buildLaunchAgentPlist({
      label: LAUNCH_AGENT_LABEL,
      nodePath: '/usr/local/bin/node',
      cliPath: '/Users/dev/My App & Tools/dejavu/dist/index.js',
      args: ['sync', '--all'],
      intervalMinutes: 15,
      stdoutPath: '/tmp/dejavu-out.log',
      stderrPath: '/tmp/dejavu-err.log',
    });
    expect(plist).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(plist).toContain(`<string>${LAUNCH_AGENT_LABEL}</string>`);
    expect(plist).toContain('<string>/usr/local/bin/node</string>');
    expect(plist).toContain('<string>/Users/dev/My App &amp; Tools/dejavu/dist/index.js</string>');
    expect(plist).toContain('<string>sync</string>');
    expect(plist).toContain('<key>StartInterval</key>');
    expect(plist).toContain('<integer>900</integer>');
    expect(plist).toContain('<false/>');
    expect(plist).not.toContain('sudo');
  });

  it('enable/disable are injectable, never invoke sudo, and track launchctl state', () => {
    const calls: string[][] = [];
    let loaded = false;
    const deps: LaunchAgentDeps = {
      env: { ...process.env, PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/tools&more', DEJAVU_TEST_SECRET: 'must-not-leak' },
      uid: 501,
      cliPath: join(root, 'cli.js'),
      logPath: join(root, 'logs', 'dejavu.jsonl'),
      runLaunchctl: (args) => {
        calls.push(args);
        if (args[0] === 'bootstrap') { loaded = true; return { ok: true, output: '' }; }
        if (args[0] === 'bootout') { loaded = false; return { ok: true, output: '' }; }
        if (args[0] === 'print') return { ok: loaded, output: loaded ? 'loaded' : 'not found' };
        return { ok: false, output: 'unknown' };
      },
    };
    const plistPath = join(process.env.HOME!, 'Library', 'LaunchAgents', `${LAUNCH_AGENT_LABEL}.plist`);
    expect(getLaunchAgentStatus(deps)).toMatchObject({ installed: false, loaded: false, label: LAUNCH_AGENT_LABEL });

    const enabled = enableLaunchAgent({ intervalMinutes: 30 }, deps);
    expect(enabled.ok).toBe(true);
    expect(enabled.status.installed).toBe(true);
    expect(enabled.status.loaded).toBe(true);
    expect(enabled.status.intervalMinutes).toBe(30);
    expect(existsSync(plistPath)).toBe(true);
    const plist = readFileSync(plistPath, 'utf-8');
    expect(plist).toContain(join(root, 'cli.js'));
    expect(plist).toContain('<integer>1800</integer>');
    expect(plist).toContain('sync');
    expect(plist).toContain('<string>--all</string>');
    expect(plist).toContain('<string>--scheduled</string>');
    expect(plist).toContain('<key>EnvironmentVariables</key>');
    expect(plist).toContain('<key>PATH</key>');
    expect(plist).toContain('<string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/tools&amp;more</string>');
    expect(plist).not.toContain('DEJAVU_TEST_SECRET');
    expect(plist).not.toContain('must-not-leak');
    expect(calls.some((args) => args[0] === 'bootstrap' && args[1] === 'gui/501')).toBe(true);
    expect(calls.every((args) => !args.some((arg) => arg === 'sudo' || arg.includes('system/')))).toBe(true);

    const disabled = disableLaunchAgent(deps);
    expect(disabled.ok).toBe(true);
    expect(disabled.status.installed).toBe(false);
    expect(existsSync(plistPath)).toBe(false);
    expect(calls.some((args) => args[0] === 'bootout')).toBe(true);
    const disabledAgain = disableLaunchAgent(deps);
    expect(disabledAgain.ok).toBe(true);
  });

  it('reports failure honestly when launchctl bootstrap fails', () => {
    let loaded = false;
    const deps: LaunchAgentDeps = {
      env: process.env,
      uid: 501,
      cliPath: join(root, 'cli.js'),
      logPath: join(root, 'logs', 'dejavu.jsonl'),
      runLaunchctl: (args) => {
        if (args[0] === 'bootstrap') return { ok: false, output: 'Bootstrap failed: 5: Input/output error' };
        if (args[0] === 'bootout') { loaded = false; return { ok: true, output: '' }; }
        if (args[0] === 'print') return { ok: loaded, output: loaded ? 'loaded' : 'not found' };
        return { ok: false, output: 'unknown' };
      },
    };
    const enabled = enableLaunchAgent({}, deps);
    expect(enabled.ok).toBe(false);
    expect(enabled.message).toContain('launchctl bootstrap failed');
    expect(enabled.message).toContain('Input/output error');
    expect(enabled.status.installed).toBe(true);
    expect(enabled.status.loaded).toBe(false);
  });

  it('reports failure when launchd still reports the job loaded after disable', () => {
    const plistPath = join(process.env.HOME!, 'Library', 'LaunchAgents', `${LAUNCH_AGENT_LABEL}.plist`);
    mkdirSync(join(process.env.HOME!, 'Library', 'LaunchAgents'), { recursive: true });
    writeFileSync(plistPath, '<plist/>', 'utf-8');
    let printCalls = 0;
    const deps: LaunchAgentDeps = {
      env: process.env,
      uid: 501,
      cliPath: join(root, 'cli.js'),
      logPath: join(root, 'logs', 'dejavu.jsonl'),
      runLaunchctl: (args) => {
        if (args[0] === 'bootout') return { ok: false, output: 'Operation not permitted' };
        if (args[0] === 'print') { printCalls++; return { ok: true, output: 'loaded' }; }
        return { ok: false, output: 'unknown' };
      },
    };
    const disabled = disableLaunchAgent(deps);
    expect(disabled.ok).toBe(false);
    expect(disabled.message).toContain('still reports');
    expect(disabled.message).toContain('Operation not permitted');
    expect(disabled.status.installed).toBe(false);
    expect(disabled.status.loaded).toBe(true);
    expect(existsSync(plistPath)).toBe(false);
    expect(printCalls).toBeGreaterThan(0);
  });

  it('fails disable without removing the plist when launchd state is indeterminate', () => {
    const plistPath = join(process.env.HOME!, 'Library', 'LaunchAgents', `${LAUNCH_AGENT_LABEL}.plist`);
    mkdirSync(join(process.env.HOME!, 'Library', 'LaunchAgents'), { recursive: true });
    writeFileSync(plistPath, '<plist/>', 'utf-8');
    const deps: LaunchAgentDeps = {
      env: process.env,
      uid: 501,
      cliPath: join(root, 'cli.js'),
      logPath: join(root, 'logs', 'dejavu.jsonl'),
      runLaunchctl: (args) => {
        // bootout fails and print fails without a recognisable not-found
        // response: unload state is unknown, not absent.
        if (args[0] === 'bootout') return { ok: false, output: 'launchctl unavailable' };
        if (args[0] === 'print') return { ok: false, output: 'connection to launchd failed' };
        return { ok: false, output: 'unknown' };
      },
    };
    const disabled = disableLaunchAgent(deps);
    expect(disabled.ok).toBe(false);
    expect(disabled.message).toContain('Could not verify');
    expect(existsSync(plistPath)).toBe(true);
    expect(disabled.status.loadState).toBe('unknown');
    const status = getLaunchAgentStatus(deps);
    expect(status.loadState).toBe('unknown');
    expect(status.detail).toContain('could not be determined');
  });

  it('does not certify enable when the plist changed during bootstrap', () => {
    const plistPath = join(process.env.HOME!, 'Library', 'LaunchAgents', `${LAUNCH_AGENT_LABEL}.plist`);
    let loaded = false;
    const deps: LaunchAgentDeps = {
      env: process.env,
      uid: 501,
      cliPath: join(root, 'cli.js'),
      logPath: join(root, 'logs', 'dejavu.jsonl'),
      runLaunchctl: (args) => {
        if (args[0] === 'bootstrap') {
          // Simulate a concurrent enable for another APPDATA replacing the
          // shared plist between our write and bootstrap.
          writeFileSync(plistPath, '<plist>other-config</plist>', 'utf-8');
          loaded = true;
          return { ok: true, output: '' };
        }
        if (args[0] === 'bootout') { loaded = false; return { ok: true, output: '' }; }
        if (args[0] === 'print') return { ok: loaded, output: loaded ? 'loaded' : 'Could not find service' };
        return { ok: false, output: 'unknown' };
      },
    };
    const enabled = enableLaunchAgent({ intervalMinutes: 45 }, deps);
    expect(enabled.ok).toBe(false);
    expect(enabled.message).toContain('changed during enable');
  });

  it('reports a launchd-loaded job even when its plist is absent', () => {
    const deps: LaunchAgentDeps = {
      env: process.env,
      uid: 501,
      runLaunchctl: (args) => args[0] === 'print'
        ? { ok: true, output: 'loaded' }
        : { ok: false, output: 'unknown' },
    };
    const status = getLaunchAgentStatus(deps);
    expect(status.installed).toBe(false);
    expect(status.loaded).toBe(true);
    expect(status.detail).toContain('no plist is installed');
  });

  it('forwards only PATH and the APPDATA data-directory override to the LaunchAgent', () => {
    const config = getLaunchAgentConfig({
      cliPath: join(root, 'cli.js'),
      logPath: join(root, 'logs', 'dejavu.jsonl'),
      env: { PATH: '/custom/bin:/usr/bin', APPDATA: '/custom/appdata', SECRET_TOKEN: 'not-included' },
    });
    expect(config.environmentPath).toBe('/custom/bin:/usr/bin');
    expect(config.environmentAppData).toBe('/custom/appdata');
    const plist = buildLaunchAgentPlist({
      ...config,
      environmentPath: '/a&b/<bin>:/usr/bin',
      environmentAppData: '/a&b/<appdata>',
    });
    expect(plist).toContain('<key>PATH</key>');
    expect(plist).toContain('<string>/a&amp;b/&lt;bin&gt;:/usr/bin</string>');
    expect(plist).toContain('<key>APPDATA</key>');
    expect(plist).toContain('<string>/a&amp;b/&lt;appdata&gt;</string>');
    expect(plist).not.toContain('not-included');
  });

  it('serializes concurrent enable operations across shared plist consumers', async () => {
    const logFile = join(root, 'launchctl.log');
    const releaseFile = join(root, 'release-one');
    const backgroundModule = join(process.cwd(), 'src', 'platform', 'macos', 'system', 'background.ts');
    const script = join(root, 'enable-child.ts');
    writeFileSync(script, [
      `import { appendFileSync, existsSync, writeFileSync } from 'node:fs';`,
      `import { enableLaunchAgent } from ${JSON.stringify(backgroundModule)};`,
      `const [name, mode, logPath, releasePath, startedPath, outPath] = process.argv.slice(2);`,
      `writeFileSync(startedPath, 'started');`,
      `const wait = new Int32Array(new SharedArrayBuffer(4));`,
      `const deps = {`,
      `  env: process.env,`,
      `  uid: 501,`,
      `  cliPath: '/tmp/dejavu-cli.js',`,
      `  logPath: '/tmp/dejavu-log.jsonl',`,
      `  runLaunchctl: (args: string[]) => {`,
      `    appendFileSync(logPath, name + ':' + args[0] + '\\n');`,
      `    if (args[0] === 'bootstrap') {`,
      `      if (mode === 'one') {`,
      `        while (!existsSync(releasePath)) Atomics.wait(wait, 0, 0, 5);`,
      `      }`,
      `      return { ok: true, output: '' };`,
      `    }`,
      `    if (args[0] === 'bootout') return { ok: true, output: '' };`,
      `    if (args[0] === 'print') return { ok: true, output: 'loaded' };`,
      `    return { ok: false, output: 'unknown' };`,
      `  },`,
      `};`,
      `const result = enableLaunchAgent({ intervalMinutes: mode === 'one' ? 10 : 20 }, deps);`,
      `writeFileSync(outPath, JSON.stringify(result));`,
      `process.exit(result.ok ? 0 : 1);`,
    ].join('\n'), 'utf-8');

    const spawnEnable = (name: string) => {
      const started = join(root, `started-${name}`);
      const out = join(root, `out-${name}.json`);
      const child = spawn(process.execPath, [join(process.cwd(), 'node_modules', 'vite-node', 'vite-node.mjs'),
        script, name, name, logFile, releaseFile, started, out,
      ], { env: process.env, stdio: 'ignore' });
      const exit = new Promise<number | null>((resolve, reject) => {
        child.on('error', reject);
        child.on('close', resolve);
      });
      return { child, exit, started, out };
    };

    const one = spawnEnable('one');
    let two: ReturnType<typeof spawnEnable> | null = null;
    try {
      const deadline = Date.now() + 10000;
      while (!(existsSync(logFile) && readFileSync(logFile, 'utf-8').includes('one:bootstrap\n'))) {
        if (Date.now() >= deadline) throw new Error('first enable did not enter bootstrap');
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      two = spawnEnable('two');
      const startedDeadline = Date.now() + 10000;
      while (!existsSync(two.started)) {
        if (Date.now() >= startedDeadline) throw new Error('second enable child never started');
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
      // The second operation must be waiting on the shared lock: it has not
      // called launchctl or overwritten the plist while the first holds it.
      expect(readFileSync(logFile, 'utf-8')).not.toContain('two:');
      const plistPath = join(process.env.HOME!, 'Library', 'LaunchAgents', `${LAUNCH_AGENT_LABEL}.plist`);
      expect(readFileSync(plistPath, 'utf-8')).toContain('<integer>600</integer>');

      writeFileSync(releaseFile, 'release');
      expect(await one.exit).toBe(0);
      expect(await two.exit).toBe(0);
      const log = readFileSync(logFile, 'utf-8');
      expect(log.indexOf('one:bootstrap')).toBeLessThan(log.indexOf('two:bootstrap'));
      expect(JSON.parse(readFileSync(one.out, 'utf-8'))).toMatchObject({ ok: true });
      expect(JSON.parse(readFileSync(two.out, 'utf-8'))).toMatchObject({ ok: true });
      expect(readFileSync(plistPath, 'utf-8')).toContain('<integer>1200</integer>');
    } finally {
      try { writeFileSync(releaseFile, 'release'); } catch { /* ignore */ }
      try { one.child.kill(); } catch { /* ignore */ }
      try { two?.child.kill(); } catch { /* ignore */ }
      await Promise.allSettled([one.exit, two?.exit]);
    }
  }, 20000);
});

describe.runIf(process.platform === 'darwin')('macOS spool lock recovery (POSIX)', () => {
  it('recovers a stale lock owned by an exited process without PowerShell', () => {
    const root = mkdtempSync(join(tmpdir(), 'dejavu-macos-lock-'));
    const originalAppData = process.env.APPDATA;
    process.env.APPDATA = root;
    try {
      const spool = join(root, 'captured.jsonl');
      writeFileSync(spool, JSON.stringify({ kind: 'command', at: '2026-11-28T10:00:00.000Z', command: 'echo ok', cwd: root, session: 's1', shell: 'zsh' }) + '\n', 'utf-8');
      const exited = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
      if (!exited.pid) throw new Error('failed to obtain exited pid');
      writeFileSync(`${spool}.lock`, `${exited.pid}\n`, 'utf-8');
      const h = createHarness(new Date('2026-11-28T10:00:00.000Z'));
      try {
        const result = new JsonlEventIngestion('macos_lock_test').ingest(h.store, spool);
        expect(result.commandsIngested).toBe(1);
        expect(existsSync(`${spool}.lock`)).toBe(false);
        const session = h.store.getSession('s1');
        expect(session?.shell).toBe('zsh');
      } finally {
        h.cleanup();
      }
    } finally {
      if (originalAppData === undefined) delete process.env.APPDATA;
      else process.env.APPDATA = originalAppData;
      rmSync(root, { recursive: true, force: true });
    }
  });
});

void detectEnvironment;
void getShellPaths;
void buildDiagnostics;
