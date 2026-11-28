import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../../src/core/db/migrations.js';
import { Store } from '../../src/core/db/store.js';
import { buildProgram } from '../../src/cli/program.js';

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
});
