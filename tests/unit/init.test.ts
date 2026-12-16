import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { runMigrations } from '../../src/core/db/migrations.js';
import { Store } from '../../src/core/db/store.js';
import { runInit } from '../../src/cli/commands/init.js';
import { saveConfig, defaultConfig, loadConfig } from '../../src/core/config/config.js';
import { getDatabasePath } from '../../src/core/paths/paths.js';

function countCommands(): number {
  const db = new Database(getDatabasePath(), { readonly: true });
  try {
    return (db.prepare('SELECT COUNT(*) AS count FROM terminal_commands').get() as { count: number }).count;
  } finally {
    db.close();
  }
}

describe('dejavu init onboarding and re-initialization', () => {
  let tempDir: string;
  let fakeRepoDir: string;
  let originalAppData: string | undefined;
  let originalUserProfile: string | undefined;

  beforeEach(() => {
    tempDir = join(tmpdir(), 'dejavu-init-test-' + Date.now() + '-' + Math.random().toString(36).slice(2));
    fakeRepoDir = join(tempDir, 'repo1');
    mkdirSync(join(fakeRepoDir, '.git'), { recursive: true });
    writeFileSync(join(fakeRepoDir, 'README.md'), '# Repo 1');

    // runInit() uses the real user data directory by default. Redirect it so
    // generated fixtures can never contaminate the persistent dashboard DB.
    originalAppData = process.env.APPDATA;
    originalUserProfile = process.env.USERPROFILE;
    process.env.APPDATA = tempDir;
    process.env.USERPROFILE = tempDir;
  });

  afterEach(() => {
    if (originalAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = originalAppData;
    if (originalUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = originalUserProfile;

    if (existsSync(tempDir)) {
      try {
        rmSync(tempDir, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        // Ignore Windows file lock on temp
      }
    }
  });

  it('runs non-interactive init cleanly and discovers projects', async () => {
    // Run init non-interactive with specific scan root and skipping external network/shell
    const output: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...args) => {
      output.push(args.map(String).join(' '));
    });
    let result: Awaited<ReturnType<typeof runInit>>;
    try {
      result = await runInit({
        nonInteractive: true,
        scanRoot: [tempDir],
        skipGithub: true,
        skipShell: true,
        skipHistory: true,
      });

      // Re-run init to test idempotency
      await runInit({
        nonInteractive: true,
        scanRoot: [tempDir],
        skipGithub: true,
        skipShell: true,
        skipHistory: true,
      });
    } finally {
      log.mockRestore();
    }

    // The test database must be isolated from the user's persistent store.
    expect(getDatabasePath().startsWith(tempDir)).toBe(true);
    const db = new Database(getDatabasePath(), { readonly: true });
    try {
      const count = db.prepare('SELECT COUNT(*) AS count FROM projects').get() as { count: number };
      expect(count.count).toBe(1);
    } finally {
      db.close();
    }
    expect(result!.gitRepositoriesWithErrors).toBe(1);
    expect(output.join('\n')).toContain('Warning: could not read branches for repo1');
    expect(output.join('\n')).toContain('Repositories indexed: 0');
    expect(output.join('\n')).toContain('DEJAVU INITIALIZATION COMPLETE WITH WARNINGS');
  }, 20000);

  it('honors history.importOnInit=false during onboarding and imports when enabled', async () => {
    const config = structuredClone(defaultConfig);
    config.history.importOnInit = false;
    saveConfig(config);

    const home = join(tempDir, 'home');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, '.zsh_history'), `: 1767000000:0;echo history-canary\n`, 'utf-8');
    const originalHome = process.env.HOME;
    const originalShell = process.env.SHELL;
    const originalHistfile = process.env.HISTFILE;
    process.env.HOME = home;
    process.env.SHELL = '/bin/zsh';
    delete process.env.HISTFILE;
    const output: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...args) => {
      output.push(args.map(String).join(' '));
    });
    try {
      await runInit({
        nonInteractive: true,
        scanRoot: [tempDir],
        skipGithub: true,
        skipShell: true,
      });
      expect(output.join('\n')).toContain('Native history import is disabled by history.importOnInit=false');
      expect(countCommands()).toBe(0);

      if (process.platform === 'darwin') {
        const enabledConfig = loadConfig();
        enabledConfig.history.importOnInit = true;
        saveConfig(enabledConfig);
        output.length = 0;
        await runInit({
          nonInteractive: true,
          scanRoot: [tempDir],
          skipGithub: true,
          skipShell: true,
        });
        expect(output.join('\n')).toContain('Shell history entries indexed: 1');
        expect(countCommands()).toBe(1);
      }
    } finally {
      log.mockRestore();
      if (originalHome === undefined) delete process.env.HOME;
      else process.env.HOME = originalHome;
      if (originalShell === undefined) delete process.env.SHELL;
      else process.env.SHELL = originalShell;
      if (originalHistfile === undefined) delete process.env.HISTFILE;
      else process.env.HISTFILE = originalHistfile;
    }
  }, 20000);

  it('does not persist projects opted out or excluded by full path', async () => {
    const config = structuredClone(defaultConfig);
    config.optedOutProjects = [fakeRepoDir];
    config.exclusions = [fakeRepoDir];
    saveConfig(config);

    await runInit({
      nonInteractive: true,
      scanRoot: [tempDir],
      skipGithub: true,
      skipShell: true,
      skipHistory: true,
    });

    const db = new Database(getDatabasePath(), { readonly: true });
    try {
      const count = db.prepare('SELECT COUNT(*) AS count FROM projects').get() as { count: number };
      expect(count.count).toBe(0);
    } finally {
      db.close();
    }
  }, 20000);
});
