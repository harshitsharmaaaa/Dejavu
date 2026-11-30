import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InvalidArgumentError, type Command } from 'commander';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { buildProgram } from '../../src/cli/program.js';
import { parsePurgeDays } from '../../src/cli/commands/purge.js';
import { openDatabase } from '../../src/core/db/database.js';
import { runMigrations } from '../../src/core/db/migrations.js';
import { Store } from '../../src/core/db/store.js';
import { getDatabasePath } from '../../src/core/paths/paths.js';

const DAY = 86_400_000;

function testProgram(): Command {
  const program = buildProgram();
  const quiet = (): void => {};
  // Commander copies inherited settings when subcommands are registered, so
  // configure every command after building the program.
  const configure = (command: Command): void => {
    command.exitOverride();
    command.configureOutput({ writeOut: quiet, writeErr: quiet });
    for (const child of command.commands) configure(child);
  };
  configure(program);
  return program;
}

function seedActivity(): void {
  const db = openDatabase(getDatabasePath());
  try {
    runMigrations(db);
    const store = new Store(db);
    store.upsertSession('session-a', 'powershell', new Date(Date.now() - 60 * DAY).toISOString());
    for (const ageDays of [40, 1]) {
      const at = new Date(Date.now() - ageDays * DAY).toISOString();
      store.insertCommand({
        command: `command-${ageDays}`,
        cwd: null,
        executedAt: at,
        exitStatus: null,
        sessionId: 'session-a',
        source: 'historical',
      }, `cmd:${ageDays}`);
      store.insertEvent({
        id: `evt:${ageDays}`,
        type: 'command',
        occurredAt: at,
        projectId: null,
        repositoryId: null,
        branch: null,
        commitId: null,
        prId: null,
        sessionId: 'session-a',
        source: 'terminal',
        association: 'none',
        confidence: 0.5,
      });
    }
  } finally {
    db.close();
  }
}

function countRows(table: string): number {
  const db = openDatabase(getDatabasePath());
  try {
    return Number((db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get() as { total: number }).total);
  } finally {
    db.close();
  }
}

describe('purge --days validation', () => {
  describe('parsePurgeDays', () => {
    it('accepts positive integers', () => {
      expect(parsePurgeDays('30')).toBe(30);
      expect(parsePurgeDays('1')).toBe(1);
    });

    it.each(['abc', '0', '-1', '1.5', '', '30abc', 'Infinity'])(
      'rejects invalid value %s',
      (value) => {
        expect(() => parsePurgeDays(value)).toThrow(InvalidArgumentError);
      },
    );
  });

  describe('CLI behavior', () => {
    let tempDir: string;
    let originalAppData: string | undefined;

    beforeEach(() => {
      tempDir = mkdtempSync(join(tmpdir(), 'dejavu-purge-test-'));
      originalAppData = process.env.APPDATA;
      process.env.APPDATA = tempDir;
      seedActivity();
    });

    afterEach(() => {
      if (originalAppData === undefined) delete process.env.APPDATA;
      else process.env.APPDATA = originalAppData;
      rmSync(tempDir, { recursive: true, force: true });
    });

    it.each([
      ['abc', 'purge', '--days', 'abc', '--yes'],
      ['zero', 'purge', '--days', '0', '--yes'],
      ['negative', 'purge', '--days=-1', '--yes'],
      ['dry run with invalid value', 'purge', '--days', 'abc', '--dry-run'],
    ])('rejects %s before any data is touched', async (_label, ...args) => {
      await expect(testProgram().parseAsync(args, { from: 'user' })).rejects.toThrow(/positive integer/);
      expect(countRows('terminal_commands')).toBe(2);
      expect(countRows('activity_events')).toBe(2);
    });

    it('keeps recent rows when purging with a valid window', async () => {
      await testProgram().parseAsync(['purge', '--days', '30', '--yes'], { from: 'user' });
      expect(countRows('terminal_commands')).toBe(1);
      expect(countRows('activity_events')).toBe(1);
    });

    it('still purges all collected activity when --days is omitted', async () => {
      await testProgram().parseAsync(['purge', '--yes'], { from: 'user' });
      expect(countRows('terminal_commands')).toBe(0);
      expect(countRows('activity_events')).toBe(0);
    });
  });
});
