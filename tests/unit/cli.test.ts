import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../../src/core/db/migrations.js';
import { Store } from '../../src/core/db/store.js';
import { buildProgram } from '../../src/cli/program.js';
import { startDashboard } from '../../src/tui/app.js';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

describe('CLI command surface validation', () => {
  let db: InstanceType<typeof Database>;
  let store: Store;

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    store = new Store(db);
  });

  afterEach(() => {
    db.close();
  });

  it('builds program with all required subcommands registered', () => {
    const program = buildProgram();
    const commandNames = program.commands.map((c) => c.name());

    const expectedCommands = [
      'init',
      'status',
      'doctor',
      'projects',
      'project',
      'git',
      'branches',
      'commits',
      'activity',
      'prs',
      'pr',
      'timeline',
      'today',
      'week',
      'summary',
      'search',
      'shell',
      'sync',
      'export',
      'purge',
      'background',
    ];

    for (const expected of expectedCommands) {
      expect(commandNames).toContain(expected);
    }
  });

  it('validates shell subcommand options', () => {
    const program = buildProgram();
    const shellCmd = program.commands.find((c) => c.name() === 'shell');
    expect(shellCmd).toBeDefined();

    const subNames = shellCmd?.commands.map((c) => c.name()) || [];
    expect(subNames).toContain('enable');
    expect(subNames).toContain('disable');
    expect(subNames).toContain('pause');
    expect(subNames).toContain('resume');
    expect(subNames).toContain('status');
    expect(subNames).toContain('ingest');
  });

  it('validates sync subcommand options', () => {
    const program = buildProgram();
    const syncCmd = program.commands.find((c) => c.name() === 'sync');
    expect(syncCmd).toBeDefined();

    const optionFlags = syncCmd?.options.map((o) => o.long) || [];
    expect(optionFlags).toContain('--github');
    expect(optionFlags).toContain('--git');
    expect(optionFlags).toContain('--ingest');
    expect(optionFlags).toContain('--all');
  });

  it('validates prs subcommand options', () => {
    const program = buildProgram();
    const prsCmd = program.commands.find((c) => c.name() === 'prs');
    expect(prsCmd).toBeDefined();

    const optionFlags = prsCmd?.options.map((o) => o.long) || [];
    expect(optionFlags).toContain('--open');
    expect(optionFlags).toContain('--closed');
    expect(optionFlags).toContain('--merged');
    expect(optionFlags).toContain('--all');
    expect(optionFlags).toContain('--failed-checks');
    expect(optionFlags).toContain('--awaiting-review');
  });

  it('reports a non-TTY snapshot database failure with a non-zero exit', () => {
    const tempDir = join(tmpdir(), 'dejavu-nontty-' + Date.now() + '-' + Math.random().toString(36).slice(2));
    const dataDir = join(tempDir, 'dejavu', 'data');
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, 'dejavu.db'), 'not a sqlite database', 'utf-8');
    const originalAppData = process.env.APPDATA;
    process.env.APPDATA = tempDir;
    process.exitCode = 0;
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      startDashboard();
      expect(process.exitCode).toBe(1);
      expect(error.mock.calls.flat().join(' ')).toContain('Failed to load');
      expect(error.mock.calls.flat().join(' ')).toContain('dejavu doctor');
      expect(log.mock.calls.flat().join(' ')).not.toContain('Projects: 0');
    } finally {
      process.exitCode = 0;
      error.mockRestore();
      log.mockRestore();
      if (originalAppData === undefined) delete process.env.APPDATA;
      else process.env.APPDATA = originalAppData;
      try {
        rmSync(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      } catch {
        // Temporary database cleanup may be locked briefly by Windows antivirus.
      }
    }
  });
});
