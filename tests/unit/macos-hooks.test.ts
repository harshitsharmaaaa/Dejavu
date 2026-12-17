import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { pathToFileURL } from 'url';
import { tmpdir } from 'os';
import {
  buildBashHookScript,
  buildFishHookScript,
  buildHookHelper,
  buildZshHookScript,
  disableMacShellHooks,
  enableMacShellHooks,
  getEnabledMacRcProfiles,
  getMacShellPaths,
  isMacShellTrackingPaused,
  pauseMacShellTracking,
  resumeMacShellTracking,
} from '../../src/platform/macos/shell/hooks.js';
import { getMacShellStatus } from '../../src/platform/macos/shell/integration.js';
import { loadConfig, saveConfig } from '../../src/core/config/config.js';

function runHelper(kind: string, env: Record<string, string> = {}) {
  const paths = getMacShellPaths();
  return spawnSync(process.execPath, [paths.helperPath, kind], {
    encoding: 'utf-8',
    env: { ...process.env, ...env },
    timeout: 5000,
  });
}

/**
 * Hold the package's POSIX spool lock in a child process until `release`
 * exists. The helper under test must wait for the same lock file.
 */
function holdSpoolLock(logPath: string, entered: string, release: string) {
  const lockModuleUrl = pathToFileURL(join(process.cwd(), 'src', 'shell', 'spoolLock.ts')).href;
  const script = `
import { withSpoolLockSync } from ${JSON.stringify(lockModuleUrl)};
import { existsSync, writeFileSync } from 'node:fs';
const wait = new Int32Array(new SharedArrayBuffer(4));
withSpoolLockSync(process.argv[1], () => {
  writeFileSync(process.argv[2], 'held');
  while (!existsSync(process.argv[3])) Atomics.wait(wait, 0, 0, 5);
});
`;
  const holder = spawn(process.execPath, [
    '--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', script,
    logPath, entered, release,
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  holder.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf-8'); });
  const exit = new Promise<number | null>((resolve, reject) => {
    holder.on('error', reject);
    holder.on('close', resolve);
  });
  return { holder, exit, stderr: () => stderr };
}

async function waitForFile(path: string, timeoutMs: number, describeFailure: () => string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(path)) {
    if (Date.now() >= deadline) throw new Error(describeFailure());
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe.runIf(process.platform === 'darwin')('macOS shell hooks and integration', () => {
  let root: string;
  let appData: string;
  let home: string;
  let originalAppData: string | undefined;
  let originalHome: string | undefined;
  let originalShell: string | undefined;
  let originalZdotdir: string | undefined;
  let originalXdgConfig: string | undefined;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'dejavu-mac-hooks-'));
    appData = join(root, 'appdata');
    home = join(root, 'home');
    mkdirSync(appData, { recursive: true });
    mkdirSync(home, { recursive: true });
    originalAppData = process.env.APPDATA;
    originalHome = process.env.HOME;
    originalShell = process.env.SHELL;
    originalZdotdir = process.env.ZDOTDIR;
    originalXdgConfig = process.env.XDG_CONFIG_HOME;
    process.env.APPDATA = appData;
    process.env.HOME = home;
    process.env.SHELL = '/bin/zsh';
    delete process.env.ZDOTDIR;
    delete process.env.XDG_CONFIG_HOME;
  });

  afterEach(() => {
    if (originalAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = originalAppData;
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    if (originalShell === undefined) delete process.env.SHELL;
    else process.env.SHELL = originalShell;
    if (originalZdotdir === undefined) delete process.env.ZDOTDIR;
    else process.env.ZDOTDIR = originalZdotdir;
    if (originalXdgConfig === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = originalXdgConfig;
    rmSync(root, { recursive: true, force: true });
  });

  it('generates marker-guarded hook files, backups, and is reversible', () => {
    const zshrc = join(home, '.zshrc');
    const bashProfile = join(home, '.bash_profile');
    writeFileSync(zshrc, 'export ZSH="$HOME/.oh-my-zsh"\n', 'utf-8');
    writeFileSync(bashProfile, 'export PATH="$HOME/bin:$PATH"\n', 'utf-8');

    const first = enableMacShellHooks({ shells: ['zsh', 'bash'], home, env: process.env });
    expect(first.modulePath).toBe(getMacShellPaths().hooksDir);
    expect(first.changed).toEqual(expect.arrayContaining([zshrc, bashProfile]));
    const updatedZsh = readFileSync(zshrc, 'utf-8');
    expect(updatedZsh).toContain('export ZSH=');
    expect(updatedZsh).toContain('# >>> DEJAVU:START >>>');
    expect(updatedZsh).toContain('# >>> DEJAVU:END <<<');
    expect(updatedZsh).toContain('dejavu.zsh');
    expect(existsSync(zshrc + '.dejavu-backup')).toBe(true);
    expect(readFileSync(zshrc + '.dejavu-backup', 'utf-8')).toBe('export ZSH="$HOME/.oh-my-zsh"\n');
    expect(readFileSync(bashProfile, 'utf-8')).toContain('dejavu.bash');

    const second = enableMacShellHooks({ shells: ['zsh', 'bash'], home, env: process.env });
    expect(second.changed).toEqual([]);
    expect(readFileSync(zshrc, 'utf-8').split('# >>> DEJAVU:START >>>').length - 1).toBe(1);

    const config = loadConfig();
    expect(config.tracking.enabled).toBe(true);
    expect(config.tracking.shellIntegration).toBe(true);

    const status = getMacShellStatus();
    expect(status.platform).toBe('darwin');
    expect(status.isEnabled).toBe(true);
    expect(status.moduleExists).toBe(true);
    expect(status.enabledProfiles).toEqual(expect.arrayContaining([zshrc, bashProfile]));
    expect(status.enabledShells).toEqual(expect.arrayContaining(['zsh', 'bash']));
    expect(status.checkpointSource).toBe('macos_shell_jsonl');

    expect(readFileSync(zshrc, 'utf-8')).toBe('export ZSH="$HOME/.oh-my-zsh"\n# >>> DEJAVU:START >>>\n# Managed by DEJAVU. Remove with `dejavu shell disable`.\n'
      + `if [ -r '${join(getMacShellPaths().hooksDir, 'dejavu.zsh')}' ]; then . '${join(getMacShellPaths().hooksDir, 'dejavu.zsh')}'; fi\n# >>> DEJAVU:END <<<\n`);

    const disabled = disableMacShellHooks();
    expect(disabled).toEqual(expect.arrayContaining([zshrc, bashProfile]));
    expect(readFileSync(zshrc, 'utf-8')).not.toContain('DEJAVU');
    expect(readFileSync(bashProfile, 'utf-8')).not.toContain('DEJAVU');
    expect(readFileSync(zshrc, 'utf-8')).toBe('export ZSH="$HOME/.oh-my-zsh"\n');
    expect(readFileSync(bashProfile, 'utf-8')).toBe('export PATH="$HOME/bin:$PATH"\n');
    expect(existsSync(zshrc + '.dejavu-backup')).toBe(true);
    const paths = getMacShellPaths();
    expect(existsSync(paths.helperPath)).toBe(false);
    expect(existsSync(join(paths.hooksDir, 'dejavu.zsh'))).toBe(false);
    expect(existsSync(join(paths.hooksDir, 'dejavu.bash'))).toBe(false);
    expect(existsSync(join(paths.hooksDir, 'dejavu.fish'))).toBe(false);
    expect(existsSync(paths.hooksDir)).toBe(false);
    expect(loadConfig().tracking.enabled).toBe(false);
    expect(getMacShellStatus().isEnabled).toBe(false);
    expect(getMacShellStatus().moduleExists).toBe(false);
    expect(getEnabledMacRcProfiles(process.env, home)).toEqual([]);
  });

  it('round-trips rc files without adding blank lines or altering original content', () => {
    const zshrc = join(home, '.zshrc');
    const original = 'export ZSH="$HOME/.oh-my-zsh"\n';
    writeFileSync(zshrc, original, 'utf-8');
    enableMacShellHooks({ shells: ['zsh'], home, env: process.env });
    expect(readFileSync(zshrc, 'utf-8')).not.toContain('\n\n# >>> DEJAVU:START >>>');
    expect(readFileSync(zshrc, 'utf-8').startsWith(original + '# >>> DEJAVU:START >>>')).toBe(true);
    disableMacShellHooks();
    expect(readFileSync(zshrc, 'utf-8')).toBe(original);

    // Empty rc files are restored byte-for-byte.
    writeFileSync(zshrc, '', 'utf-8');
    enableMacShellHooks({ shells: ['zsh'], home, env: process.env });
    expect(readFileSync(zshrc, 'utf-8').startsWith('# >>> DEJAVU:START >>>')).toBe(true);
    disableMacShellHooks();
    expect(readFileSync(zshrc, 'utf-8')).toBe('');

    // A non-newline-terminated rc gets the minimal separating newline.
    writeFileSync(zshrc, 'export A=1', 'utf-8');
    enableMacShellHooks({ shells: ['zsh'], home, env: process.env });
    expect(readFileSync(zshrc, 'utf-8').startsWith('export A=1\n# >>> DEJAVU:START >>>')).toBe(true);
    disableMacShellHooks();
    expect(readFileSync(zshrc, 'utf-8')).toBe('export A=1\n');
  });

  it('writes hook scripts accepted by available shells and restricted file modes', () => {
    enableMacShellHooks({ shells: ['zsh', 'bash'], home, env: process.env });
    const paths = getMacShellPaths();
    const helperMode = statSync(paths.helperPath).mode & 0o777;
    expect(helperMode & 0o077).toBe(0);
    for (const [shell, file, args] of [
      ['zsh', 'dejavu.zsh', ['-n']],
      ['bash', 'dejavu.bash', ['-n']],
    ] as const) {
      const script = join(paths.hooksDir, file);
      const probe = spawnSync(shell, ['-c', 'command -v ' + shell], { encoding: 'utf-8' });
      if (probe.status !== 0) continue;
      const parsed = spawnSync(shell, [...args, script], { encoding: 'utf-8' });
      expect(parsed.status, parsed.stderr).toBe(0);
    }
    const fishProbe = spawnSync('fish', ['-c', 'command -v fish'], { encoding: 'utf-8' });
    if (fishProbe.status === 0) {
      const parsed = spawnSync('fish', ['-n', join(paths.hooksDir, 'dejavu.fish')], { encoding: 'utf-8' });
      expect(parsed.status, parsed.stderr).toBe(0);
    }
    expect(buildZshHookScript()).toContain('add-zsh-hook preexec');
    expect(buildBashHookScript()).toContain('PROMPT_COMMAND');
    expect(buildFishHookScript()).toContain('fish_preexec');
  });

  it('redacts secrets at capture time and honors exclusions/opt-outs at the hook boundary', () => {
    enableMacShellHooks({ shells: ['zsh'], home, env: process.env });
    const paths = getMacShellPaths();
    const secret = 'gh' + 'p_' + 'abcdefghijklmnopqrstuvwxyz1234567890';

    expect(runHelper('session_start', { DEJAVU_SESSION: 's1', DEJAVU_SHELL: 'zsh' }).status).toBe(0);
    expect(runHelper('command', {
      DEJAVU_SESSION: 's1', DEJAVU_SHELL: 'zsh', DEJAVU_CWD: join(home, 'project'),
      DEJAVU_COMMAND: `curl -H "Authorization: Bearer abcdefghijklmnop1234" --token ${secret}`,
    }).status).toBe(0);
    // Ordinary command in an excluded directory must not be written.
    const config = loadConfig();
    config.exclusions.push('secret-dir');
    config.optedOutProjects.push(join(home, 'opted-out'));
    saveConfig(config);
    // Dropped records (exclusion/opt-out) report non-zero so shell hooks do
    // not set their pending-pairing flag for a command that was not recorded.
    expect(runHelper('command', {
      DEJAVU_SESSION: 's1', DEJAVU_SHELL: 'zsh', DEJAVU_CWD: join(home, 'project', 'secret-dir'),
      DEJAVU_COMMAND: 'echo should-not-be-recorded',
    }).status).not.toBe(0);
    expect(runHelper('command', {
      DEJAVU_SESSION: 's1', DEJAVU_SHELL: 'zsh', DEJAVU_CWD: join(home, 'opted-out', 'nested'),
      DEJAVU_COMMAND: 'echo opted-out-command',
    }).status).not.toBe(0);
    expect(runHelper('prompt_at', {
      DEJAVU_SESSION: 's1', DEJAVU_SHELL: 'zsh', DEJAVU_CWD: join(home, 'project'), DEJAVU_EXIT: '7',
    }).status).toBe(0);
    expect(runHelper('session_end', { DEJAVU_SESSION: 's1', DEJAVU_SHELL: 'zsh' }).status).toBe(0);

    const spool = readFileSync(paths.logPath, 'utf-8');
    expect(spool).not.toContain(secret);
    expect(spool).not.toContain('abcdefghijklmnop1234');
    expect(spool).not.toContain('should-not-be-recorded');
    expect(spool).not.toContain('opted-out-command');
    const records = spool.trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(records.map((record) => record.kind)).toEqual(['session_start', 'command', 'prompt_at', 'session_end']);
    expect(String(records[1].command)).toContain('[REDACTED]');
    expect(records[1].shell).toBe('zsh');
    expect(records[2].exit).toBe(7);
  });

  it('honors pause/resume at both CLI state and hook capture level', () => {
    enableMacShellHooks({ shells: ['zsh'], home, env: process.env });
    const paths = getMacShellPaths();
    pauseMacShellTracking();
    expect(isMacShellTrackingPaused()).toBe(true);
    expect(existsSync(paths.pausePath)).toBe(true);
    expect(getMacShellStatus().isPaused).toBe(true);
    runHelper('command', {
      DEJAVU_SESSION: 'paused', DEJAVU_SHELL: 'zsh', DEJAVU_CWD: home, DEJAVU_COMMAND: 'echo paused',
    });
    expect(existsSync(paths.logPath)).toBe(false);

    resumeMacShellTracking();
    expect(isMacShellTrackingPaused()).toBe(false);
    expect(existsSync(paths.pausePath)).toBe(false);
    runHelper('command', {
      DEJAVU_SESSION: 'resumed', DEJAVU_SHELL: 'zsh', DEJAVU_CWD: home, DEJAVU_COMMAND: 'echo resumed',
    });
    expect(readFileSync(paths.logPath, 'utf-8')).toContain('echo resumed');
  });

  it('reports and refuses controls when APPDATA no longer matches the installed hooks', () => {
    enableMacShellHooks({ shells: ['zsh'], home, env: process.env });
    const installed = getMacShellPaths();
    const otherAppData = join(root, 'other-appdata');
    mkdirSync(otherAppData, { recursive: true });
    process.env.APPDATA = otherAppData;

    const status = getMacShellStatus();
    expect(status.isEnabled).toBe(true);
    expect(status.modulePath).toBe(installed.hooksDir);
    expect(status.logPath).toBe(installed.logPath);
    expect(status.controlWarning).toContain('not the current');

    expect(() => pauseMacShellTracking()).toThrow(/not the current data directory/);
    expect(() => resumeMacShellTracking()).toThrow(/not the current data directory/);
    expect(() => disableMacShellHooks()).toThrow(/not the current data directory/);
    expect(() => enableMacShellHooks({ shells: ['zsh'], home, env: process.env }))
      .toThrow(/source hooks installed under/);

    // Refusals made no changes to either store.
    const otherPaths = getMacShellPaths();
    expect(existsSync(otherPaths.pausePath)).toBe(false);
    expect(readFileSync(join(home, '.zshrc'), 'utf-8')).toContain('# >>> DEJAVU:START >>>');

    process.env.APPDATA = appData;
    expect(disableMacShellHooks()).toEqual([join(home, '.zshrc')]);
  });

  it('refuses controls and enable when markers do not source this installation helper', () => {
    const foreignHooks = join(root, 'foreign-hooks');
    mkdirSync(foreignHooks, { recursive: true });
    const foreignScript = join(foreignHooks, 'dejavu.zsh');
    writeFileSync(foreignScript, '# foreign\n', 'utf-8');
    const zshrc = join(home, '.zshrc');
    writeFileSync(zshrc, [
      '# >>> DEJAVU:START >>>',
      `if [ -r '${foreignScript}' ]; then . '${foreignScript}'; fi`,
      '# >>> DEJAVU:END <<<',
      '',
    ].join('\n'), 'utf-8');

    const status = getMacShellStatus();
    expect(status.controlWarning).toBeDefined();
    expect(status.modulePath).toBe(foreignHooks);
    expect(() => enableMacShellHooks({ shells: ['zsh'], home, env: process.env }))
      .toThrow(/source hooks installed under/);
    expect(() => pauseMacShellTracking()).toThrow(/not the current data directory/);
    expect(() => disableMacShellHooks()).toThrow(/not the current data directory/);
    expect(readFileSync(zshrc, 'utf-8')).toContain(foreignScript);
  });

  it('pause joins the spool lock completion boundary', async () => {
    enableMacShellHooks({ shells: ['zsh'], home, env: process.env });
    const paths = getMacShellPaths();
    const entered = join(root, 'pause-lock-entered');
    const release = join(root, 'pause-lock-release');
    const lock = holdSpoolLock(paths.logPath, entered, release);
    try {
      await waitForFile(entered, 5000, () => 'lock holder never started');
      const started = join(root, 'pause-started');
      const scriptPath = join(root, 'pause-child.ts');
      const hooksModule = join(process.cwd(), 'src', 'platform', 'macos', 'shell', 'hooks.ts');
      writeFileSync(scriptPath, [
        `import { writeFileSync } from 'node:fs';`,
        `import { pauseMacShellTracking } from ${JSON.stringify(hooksModule)};`,
        `writeFileSync(${JSON.stringify(started)}, 'started');`,
        `pauseMacShellTracking();`,
      ].join('\n'), 'utf-8');
      const child = spawn(process.execPath, [join(process.cwd(), 'node_modules', 'vite-node', 'vite-node.mjs'), scriptPath], {
        env: process.env,
        stdio: 'ignore',
      });
      const exit = new Promise<number | null>((resolve, reject) => {
        child.on('error', reject);
        child.on('close', resolve);
      });
      try {
        await waitForFile(started, 10000, () => 'pause child never started');
        await new Promise((resolve) => setTimeout(resolve, 150));
        expect(existsSync(paths.pausePath)).toBe(false);
        expect(child.exitCode).toBeNull();
        writeFileSync(release, 'release');
        expect(await exit).toBe(0);
        expect(existsSync(paths.pausePath)).toBe(true);
      } finally {
        try { writeFileSync(release, 'release'); } catch { /* ignore */ }
        try { child.kill(); } catch { /* ignore */ }
      }
    } finally {
      try { writeFileSync(release, 'release'); } catch { /* ignore */ }
      await lock.exit.catch(() => undefined);
      expect(lock.stderr()).toBe('');
    }
  });

  it('disable joins the spool lock completion boundary', async () => {
    enableMacShellHooks({ shells: ['zsh'], home, env: process.env });
    const paths = getMacShellPaths();
    const zshrc = join(home, '.zshrc');
    const entered = join(root, 'disable-lock-entered');
    const release = join(root, 'disable-lock-release');
    const lock = holdSpoolLock(paths.logPath, entered, release);
    try {
      await waitForFile(entered, 5000, () => 'lock holder never started');
      const started = join(root, 'disable-started');
      const scriptPath = join(root, 'disable-child.ts');
      const hooksModule = join(process.cwd(), 'src', 'platform', 'macos', 'shell', 'hooks.ts');
      writeFileSync(scriptPath, [
        `import { writeFileSync } from 'node:fs';`,
        `import { disableMacShellHooks } from ${JSON.stringify(hooksModule)};`,
        `writeFileSync(${JSON.stringify(started)}, 'started');`,
        `disableMacShellHooks();`,
      ].join('\n'), 'utf-8');
      const child = spawn(process.execPath, [join(process.cwd(), 'node_modules', 'vite-node', 'vite-node.mjs'), scriptPath], {
        env: process.env,
        stdio: 'ignore',
      });
      const exit = new Promise<number | null>((resolve, reject) => {
        child.on('error', reject);
        child.on('close', resolve);
      });
      try {
        await waitForFile(started, 10000, () => 'disable child never started');
        await new Promise((resolve) => setTimeout(resolve, 150));
        expect(readFileSync(zshrc, 'utf-8')).toContain('# >>> DEJAVU:START >>>');
        expect(loadConfig().tracking.enabled).toBe(true);
        expect(child.exitCode).toBeNull();
        writeFileSync(release, 'release');
        expect(await exit).toBe(0);
        expect(readFileSync(zshrc, 'utf-8')).not.toContain('DEJAVU');
        expect(loadConfig().tracking.enabled).toBe(false);
      } finally {
        try { writeFileSync(release, 'release'); } catch { /* ignore */ }
        try { child.kill(); } catch { /* ignore */ }
      }
    } finally {
      try { writeFileSync(release, 'release'); } catch { /* ignore */ }
      await lock.exit.catch(() => undefined);
      expect(lock.stderr()).toBe('');
    }
  });

  it('stops already-loaded hooks when tracking is disabled or config state is missing', () => {
    enableMacShellHooks({ shells: ['zsh'], home, env: process.env });
    const paths = getMacShellPaths();
    runHelper('command', {
      DEJAVU_SESSION: 's', DEJAVU_SHELL: 'zsh', DEJAVU_CWD: home, DEJAVU_COMMAND: 'echo enabled',
    });
    expect(readFileSync(paths.logPath, 'utf-8')).toContain('echo enabled');

    const config = loadConfig();
    config.tracking.enabled = false;
    saveConfig(config);
    runHelper('command', {
      DEJAVU_SESSION: 's', DEJAVU_SHELL: 'zsh', DEJAVU_CWD: home, DEJAVU_COMMAND: 'echo disabled',
    });
    expect(readFileSync(paths.logPath, 'utf-8')).not.toContain('echo disabled');

    config.tracking.enabled = true;
    config.tracking.shellIntegration = false;
    saveConfig(config);
    runHelper('command', {
      DEJAVU_SESSION: 's', DEJAVU_SHELL: 'zsh', DEJAVU_CWD: home, DEJAVU_COMMAND: 'echo no-integration',
    });
    expect(readFileSync(paths.logPath, 'utf-8')).not.toContain('echo no-integration');

    unlinkSync(join(appData, 'dejavu', 'config.json'));
    runHelper('command', {
      DEJAVU_SESSION: 's', DEJAVU_SHELL: 'zsh', DEJAVU_CWD: home, DEJAVU_COMMAND: 'echo missing-config',
    });
    expect(readFileSync(paths.logPath, 'utf-8')).not.toContain('echo missing-config');
  });

  it('records the pre-command working directory for interactive bash hooks before cd takes effect', () => {
    const probe = spawnSync('bash', ['--version'], { encoding: 'utf-8' });
    if (probe.status !== 0) return;
    enableMacShellHooks({ shells: ['bash'], home, env: process.env });
    const repo = join(root, 'repo');
    const sub = join(repo, 'sub');
    mkdirSync(sub, { recursive: true });
    const realRepo = realpathSync(repo);
    const realSub = realpathSync(sub);
    const result = spawnSync('bash', ['--noprofile', '--norc', '-i'], {
      cwd: repo,
      encoding: 'utf-8',
      input: `. "$HOME/.bash_profile"\ncd sub\necho hi\nexit 0\n`,
      env: { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH || '/usr/bin:/bin'}` },
      timeout: 8000,
    });
    expect(result.status, result.stderr).toBe(0);
    const records = readFileSync(getMacShellPaths().logPath, 'utf-8')
      .trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    const commands = records.filter((record) => record.kind === 'command');
    expect(commands).toHaveLength(2);
    expect(commands[0].command).toBe('cd sub');
    expect(commands[0].cwd).toBe(realRepo);
    expect(commands[1].command).toBe('echo hi');
    expect(commands[1].cwd).toBe(realSub);
    const prompts = records.filter((record) => record.kind === 'prompt_at');
    expect(prompts[prompts.length - 1].cwd).toBe(realSub);
  });

  it('patches the existing Bash login profile instead of shadowing it with .bash_profile', () => {
    const profile = join(home, '.profile');
    const bashrc = join(home, '.bashrc');
    writeFileSync(profile, 'export PATH="$HOME/bin:$PATH"\n', 'utf-8');

    const result = enableMacShellHooks({ shells: ['bash'], home, env: process.env });
    // Login Bash reads the first existing file of .bash_profile, .bash_login,
    // .profile. Creating .bash_profile here would hide the user's .profile.
    expect(existsSync(join(home, '.bash_profile'))).toBe(false);
    expect(result.changed).toEqual(expect.arrayContaining([profile, bashrc]));
    expect(readFileSync(profile, 'utf-8')).toContain('dejavu.bash');
    expect(readFileSync(bashrc, 'utf-8')).toContain('dejavu.bash');
    expect(getEnabledMacRcProfiles(process.env, home)).toEqual(expect.arrayContaining([profile, bashrc]));

    const disabled = disableMacShellHooks();
    expect(disabled).toEqual(expect.arrayContaining([profile, bashrc]));
    expect(readFileSync(profile, 'utf-8')).toBe('export PATH="$HOME/bin:$PATH"\n');
    expect(readFileSync(profile, 'utf-8')).not.toContain('DEJAVU');
  });

  it('emits a command event when the Bash history number advances even if the text is unchanged', () => {
    const probe = spawnSync('bash', ['--version'], { encoding: 'utf-8' });
    if (probe.status !== 0) return;
    enableMacShellHooks({ shells: ['bash'], home, env: process.env });
    const result = spawnSync('bash', ['--noprofile', '--norc', '-i'], {
      cwd: home,
      encoding: 'utf-8',
      input: 'unset HISTCONTROL\n. "$HOME/.bash_profile"\necho repeat\necho repeat\nexit 0\n',
      env: { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH || '/usr/bin:/bin'}` },
      timeout: 8000,
    });
    expect(result.status, result.stderr).toBe(0);
    const records = readFileSync(getMacShellPaths().logPath, 'utf-8')
      .trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    const repeated = records.filter((record) => record.kind === 'command' && record.command === 'echo repeat');
    expect(repeated).toHaveLength(2);
  });

  it('pairs Bash prompts with the admitted command instead of the post-command directory', () => {
    const probe = spawnSync('bash', ['--version'], { encoding: 'utf-8' });
    if (probe.status !== 0) return;
    enableMacShellHooks({ shells: ['bash'], home, env: process.env });
    const repo = join(root, 'repo');
    const excluded = join(repo, 'node_modules');
    mkdirSync(excluded, { recursive: true });
    const result = spawnSync('bash', ['--noprofile', '--norc', '-i'], {
      cwd: excluded,
      encoding: 'utf-8',
      // `cd ..` is suppressed because its pre-command cwd is excluded. Its
      // prompt must be suppressed too, otherwise it would mark an earlier
      // allowed command with this exit status.
      input: '. "$HOME/.bash_profile"\ncd ..\necho hi\nexit 0\n',
      env: { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH || '/usr/bin:/bin'}` },
      timeout: 8000,
    });
    expect(result.status, result.stderr).toBe(0);
    const records = readFileSync(getMacShellPaths().logPath, 'utf-8')
      .trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    const commands = records.filter((record) => record.kind === 'command');
    const prompts = records.filter((record) => record.kind === 'prompt_at');
    expect(commands.map((record) => record.command)).toEqual(['echo hi']);
    expect(prompts).toHaveLength(commands.length);
    expect(prompts[0].cwd).toBe(realpathSync(repo));
  });

  it('uses the default exclusion list when the helper config omits exclusions', () => {
    enableMacShellHooks({ shells: ['zsh'], home, env: process.env });
    const configPath = join(appData, 'dejavu', 'config.json');
    const raw = JSON.parse(readFileSync(configPath, 'utf-8')) as Record<string, unknown>;
    delete raw.exclusions;
    writeFileSync(configPath, JSON.stringify(raw), 'utf-8');

    const excludedDir = join(home, 'node_modules');
    mkdirSync(excludedDir, { recursive: true });
    runHelper('command', {
      DEJAVU_SESSION: 's', DEJAVU_SHELL: 'zsh', DEJAVU_CWD: excludedDir, DEJAVU_COMMAND: 'echo excluded-dir',
    });
    runHelper('command', {
      DEJAVU_SESSION: 's', DEJAVU_SHELL: 'zsh', DEJAVU_CWD: home, DEJAVU_COMMAND: 'echo allowed-dir',
    });
    const spool = readFileSync(getMacShellPaths().logPath, 'utf-8');
    expect(spool).not.toContain('excluded-dir');
    expect(spool).toContain('allowed-dir');
  });

  it('does not report active tracking from config alone or from leftover markers', () => {
    let config = loadConfig();
    config.tracking.enabled = true;
    config.tracking.shellIntegration = true;
    saveConfig(config);
    // Enabled config without installed hooks/profiles is not active tracking.
    expect(getMacShellStatus().isEnabled).toBe(false);

    enableMacShellHooks({ shells: ['zsh'], home, env: process.env });
    expect(getMacShellStatus().isEnabled).toBe(true);
    config = loadConfig();
    config.tracking.enabled = false;
    saveConfig(config);
    const status = getMacShellStatus();
    // Installation evidence stays visible, but effective tracking is disabled.
    expect(status.enabledProfiles.length).toBeGreaterThan(0);
    expect(status.moduleExists).toBe(true);
    expect(status.isEnabled).toBe(false);
  });

  it('fails without enabling tracking when no configured profile can be patched', () => {
    // A directory at the profile path is readable-checkable but not writable,
    // so patchRc fails without throwing on a read-only file (which may run as root).
    mkdirSync(join(home, '.zshrc'));
    expect(() => enableMacShellHooks({ shells: ['zsh'], home, env: process.env }))
      .toThrow(/no configured profile could be updated/);
    expect(loadConfig().tracking.enabled).toBe(false);
  });

  it('refuses to report resume success when the pause file cannot be removed', () => {
    enableMacShellHooks({ shells: ['zsh'], home, env: process.env });
    pauseMacShellTracking();
    const paths = getMacShellPaths();
    rmSync(paths.pausePath, { force: true });
    mkdirSync(paths.pausePath);

    expect(() => resumeMacShellTracking()).toThrow(/Unable to remove pause file/);
    expect(loadConfig().tracking.paused).toBe(true);
    expect(existsSync(paths.pausePath)).toBe(true);

    rmSync(paths.pausePath, { recursive: true, force: true });
    resumeMacShellTracking();
    expect(loadConfig().tracking.paused).toBe(false);
  });

  it('serializes helper appends with the shared POSIX spool lock', async () => {
    enableMacShellHooks({ shells: ['zsh'], home, env: process.env });
    const paths = getMacShellPaths();
    const entered = join(root, 'lock-entered');
    const release = join(root, 'lock-release');
    const { exit } = holdSpoolLock(paths.logPath, entered, release);
    let helper: ReturnType<typeof spawn> | null = null;
    try {
      await waitForFile(entered, 5000, () => 'lock holder never started');

      helper = spawn(process.execPath, [paths.helperPath, 'command'], {
        env: {
          ...process.env,
          DEJAVU_SESSION: 's',
          DEJAVU_SHELL: 'zsh',
          DEJAVU_CWD: home,
          DEJAVU_COMMAND: 'echo locked',
        },
        stdio: 'ignore',
      });
      const helperDone = new Promise<number | null>((resolve, reject) => {
        helper!.on('error', reject);
        helper!.on('close', resolve);
      });
      // The helper must block on ${log}.lock instead of appending immediately.
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(existsSync(paths.logPath)).toBe(false);

      writeFileSync(release, 'release');
      await exit;
      await helperDone;
      expect(readFileSync(paths.logPath, 'utf-8')).toContain('echo locked');
    } finally {
      try { writeFileSync(release, 'release'); } catch { /* already released */ }
      await exit.catch(() => undefined);
      helper?.kill();
    }
  });

  it('re-checks privacy state after acquiring the spool lock', async () => {
    enableMacShellHooks({ shells: ['zsh'], home, env: process.env });
    const paths = getMacShellPaths();
    const entered = join(root, 'reload-entered');
    const release = join(root, 'reload-release');
    const { exit } = holdSpoolLock(paths.logPath, entered, release);
    let helper: ReturnType<typeof spawn> | null = null;
    try {
      await waitForFile(entered, 5000, () => 'lock holder never started');
      helper = spawn(process.execPath, [paths.helperPath, 'command'], {
        env: {
          ...process.env,
          DEJAVU_SESSION: 's',
          DEJAVU_SHELL: 'zsh',
          DEJAVU_CWD: home,
          DEJAVU_COMMAND: 'echo opted-out',
        },
        stdio: 'ignore',
      });
      const helperDone = new Promise<number | null>((resolve, reject) => {
        helper!.on('error', reject);
        helper!.on('close', resolve);
      });
      // The helper has read an enabled config and is waiting for the lock.
      // Opt out while it waits: it must reload config inside the lock and drop
      // the event instead of writing one last record after the user disabled
      // tracking.
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(helper.exitCode).toBeNull();
      const config = loadConfig();
      config.tracking.enabled = false;
      saveConfig(config);

      writeFileSync(release, 'release');
      await exit;
      await helperDone;
      expect(existsSync(paths.logPath)).toBe(false);
    } finally {
      try { writeFileSync(release, 'release'); } catch { /* already released */ }
      await exit.catch(() => undefined);
      helper?.kill();
    }
  });

  it('serializes competing generated helpers racing stale-lock recovery', async () => {
    enableMacShellHooks({ shells: ['zsh'], home, env: process.env });
    const paths = getMacShellPaths();
    const barrierDir = join(root, 'helper-barrier');
    const helpers: ReturnType<typeof spawn>[] = [];
    const exits: Promise<number | null>[] = [];
    let gateCandidate: string | null = null;
    try {
      const deadPid = () => {
        const exited = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
        if (!exited.pid) throw new Error('failed to obtain exited pid');
        return exited.pid;
      };
      // Stale main lock forces every helper through recovery election.
      writeFileSync(`${paths.logPath}.lock`, `${deadPid()}\n0123456789abcdef\n`, 'utf-8');
      // Recovery directory: two dead-owner stragglers (must be ignored and
      // cleaned up) plus a live gate candidate owned by this parent process
      // with the oldest mtime. The gate deterministically blocks election —
      // keeping the main lock stale — until every helper has published its
      // own candidate and reached the test barrier.
      const recoveryDir = `${paths.logPath}.lock.recover.d`;
      mkdirSync(recoveryDir, { recursive: true });
      for (let i = 0; i < 2; i++) {
        const pid = deadPid();
        const rand = `${pid}`.padStart(16, '0');
        const stale = join(recoveryDir, `c-${pid}-${rand}`);
        writeFileSync(stale, `${pid}\n${Date.now() - 60000}\n${rand}\n`, 'utf-8');
        const old = new Date(Date.now() - 60000);
        utimesSync(stale, old, old);
      }
      const gateRand = 'abcdef0123456789';
      gateCandidate = join(recoveryDir, `c-${process.pid}-${gateRand}`);
      writeFileSync(gateCandidate, `${process.pid}\n${Date.now() - 60000}\n${gateRand}\n`, 'utf-8');
      const gateTime = new Date(Date.now() - 60000);
      utimesSync(gateCandidate, gateTime, gateTime);

      const commands = ['echo helper-a', 'echo helper-b', 'echo helper-c', 'echo helper-d'];
      for (const command of commands) {
        const helper = spawn(process.execPath, [paths.helperPath, 'command'], {
          env: {
            ...process.env,
            DEJAVU_SPOOL_LOCK_TEST_BARRIER_DIR: barrierDir,
            DEJAVU_SESSION: 's',
            DEJAVU_SHELL: 'zsh',
            DEJAVU_CWD: home,
            DEJAVU_COMMAND: command,
          },
          stdio: ['ignore', 'ignore', 'pipe'],
        });
        helpers.push(helper);
        exits.push(new Promise<number | null>((resolve, reject) => {
          helper.on('error', reject);
          helper.on('close', resolve);
        }));
      }

      // All four helpers have observed the stale main lock, published their
      // recovery candidates, and are paused before the election decision.
      const readyDeadline = Date.now() + 10000;
      while (!(existsSync(barrierDir) && readdirSync(barrierDir).filter((n) => n.startsWith('ready-')).length === commands.length)) {
        if (Date.now() >= readyDeadline) throw new Error('helpers did not all reach the recovery barrier');
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      // Nobody may have appended while the gate holds recovery.
      expect(existsSync(paths.logPath)).toBe(false);

      // Release gate and barrier together: helpers now race the election.
      unlinkSync(gateCandidate);
      gateCandidate = null;
      mkdirSync(barrierDir, { recursive: true });
      writeFileSync(join(barrierDir, 'go'), 'go');

      const codes = await Promise.all(exits);
      expect(codes).toEqual([0, 0, 0, 0]);

      const lines = readFileSync(paths.logPath, 'utf-8').trim().split('\n');
      expect(lines).toHaveLength(commands.length);
      const records = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(records.map((record) => record.command).sort()).toEqual([...commands].sort());
      expect(existsSync(`${paths.logPath}.lock`)).toBe(false);
      const remaining = existsSync(recoveryDir) ? readdirSync(recoveryDir).filter((n) => n.startsWith('c-')) : [];
      expect(remaining).toEqual([]);
    } finally {
      try { if (gateCandidate) unlinkSync(gateCandidate); } catch { /* ignore */ }
      try { mkdirSync(barrierDir, { recursive: true }); writeFileSync(join(barrierDir, 'go'), 'go'); } catch { /* ignore */ }
      for (const helper of helpers) helper.kill();
      await Promise.allSettled(exits);
    }
  }, 30000);

  it('reports dropped records to hooks with a non-zero helper exit status', () => {
    enableMacShellHooks({ shells: ['zsh'], home, env: process.env });
    const paths = getMacShellPaths();
    const env = { DEJAVU_SESSION: 's', DEJAVU_SHELL: 'zsh', DEJAVU_CWD: home, DEJAVU_COMMAND: 'echo recorded' };
    expect(runHelper('command', env).status).toBe(0);

    pauseMacShellTracking();
    expect(runHelper('command', { ...env, DEJAVU_COMMAND: 'echo paused' }).status).not.toBe(0);
    resumeMacShellTracking();

    const config = loadConfig();
    config.tracking.enabled = false;
    saveConfig(config);
    expect(runHelper('command', { ...env, DEJAVU_COMMAND: 'echo disabled' }).status).not.toBe(0);

    const spool = readFileSync(paths.logPath, 'utf-8');
    expect(spool).toContain('echo recorded');
    expect(spool).not.toContain('echo paused');
    expect(spool).not.toContain('echo disabled');
  });

  it('does not pair a dropped zsh command prompt with an earlier recorded command', () => {
    const probe = spawnSync('zsh', ['--version'], { encoding: 'utf-8' });
    if (probe.status !== 0) return;
    enableMacShellHooks({ shells: ['zsh'], home, env: process.env });
    const paths = getMacShellPaths();
    // `false` records command+prompt(exit 1). The subshell runs while paused
    // (its command record is dropped) but removes the pause file and exits
    // 3: its prompt must also be dropped, or ingestion would overwrite the
    // stored exit status of `false`. `echo ok` then records normally.
    const result = spawnSync('zsh', ['-f', '-c',
      `. "${join(paths.hooksDir, 'dejavu.zsh')}"
       _dejavu_preexec "false"; false; _dejavu_precmd
       : > "${paths.pausePath}"
       _dejavu_preexec "(rm \\"${paths.pausePath}\\"; exit 3)"; (rm "${paths.pausePath}"; exit 3); _dejavu_precmd
       _dejavu_preexec "echo ok"; echo ok; _dejavu_precmd
      `], {
      encoding: 'utf-8',
      env: { ...process.env, PATH: `${join(process.execPath, '..')}:${process.env.PATH || '/usr/bin:/bin'}` },
      timeout: 8000,
    });
    expect(result.status, result.stderr).toBe(0);
    const records = readFileSync(paths.logPath, 'utf-8')
      .trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    const commands = records.filter((record) => record.kind === 'command');
    const prompts = records.filter((record) => record.kind === 'prompt_at');
    expect(commands.map((record) => record.command)).toEqual(['false', 'echo ok']);
    expect(prompts.map((record) => record.exit)).toEqual([1, 0]);
  });

  it('captures the full multiline Bash command text under lithist', () => {
    const probe = spawnSync('bash', ['--version'], { encoding: 'utf-8' });
    if (probe.status !== 0) return;
    enableMacShellHooks({ shells: ['bash'], home, env: process.env });
    const result = spawnSync('bash', ['--noprofile', '--norc', '-i'], {
      cwd: home,
      encoding: 'utf-8',
      input: '. "$HOME/.bash_profile"\nshopt -s lithist\nfor x in ok; do\necho "$x"\ndone\nexit 0\n',
      env: { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH || '/usr/bin:/bin'}` },
      timeout: 8000,
    });
    expect(result.status, result.stderr).toBe(0);
    const records = readFileSync(getMacShellPaths().logPath, 'utf-8')
      .trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    const commands = records.filter((record) => record.kind === 'command');
    expect(commands.map((record) => record.command)).toContain('for x in ok; do\necho "$x"\ndone');
  });

  it('executes the zsh hook end-to-end when zsh is installed', () => {
    const probe = spawnSync('zsh', ['--version'], { encoding: 'utf-8' });
    if (probe.status !== 0) return;
    enableMacShellHooks({ shells: ['zsh'], home, env: process.env });
    const hook = join(getMacShellPaths().hooksDir, 'dejavu.zsh');
    const result = spawnSync('zsh', ['-f', '-c', `. "${hook}"; _dejavu_preexec "git status"; _dejavu_precmd`], {
      encoding: 'utf-8',
      env: { ...process.env, PATH: `${join(process.execPath, '..')}:${process.env.PATH || '/usr/bin:/bin'}` },
      timeout: 8000,
    });
    expect(result.status, result.stderr).toBe(0);
    const spool = readFileSync(getMacShellPaths().logPath, 'utf-8');
    expect(spool).toContain('"kind":"session_start"');
    expect(spool).toContain('"command":"git status"');
    expect(spool).toContain('"kind":"prompt_at"');
  });

  it('hook helper source embeds pause, enabled-state, redaction and suppression guards', () => {
    const helper = buildHookHelper();
    expect(helper).toContain('PAUSE_PATH');
    expect(helper).toContain('SECRET_PATTERNS');
    expect(helper).toContain('isSuppressed');
    expect(helper).toContain('tracking.enabled === true');
    expect(helper).toContain('tracking.shellIntegration !== false');
    // Privacy must be re-checked inside the spool critical section so a config
    // change saved while an event is pending still prevents capture.
    expect(helper).toContain('withSpoolLock');
    expect(helper).toContain('captureAllowed(config)');
    // Recovery uses candidate election (mirrors src/shell/spoolLock.ts), never
    // rename-stealing a live recovery mutex.
    expect(helper).toContain('publishRecoveryCandidate');
    expect(helper).toContain('evaluateCandidates');
    expect(helper).toContain(".recover.d");
    expect(helper).not.toContain('acquireRecoveryLock');
    // Normal candidate release must never remove the recovery directory:
    // a publisher may already hold its path (see spoolLock.ts lifecycle fix).
    expect(helper).not.toContain('rmdirSync');
    expect(helper).toContain('[REDACTED]');
    expect(helper).not.toContain('process.stdout.write');
  });
});
