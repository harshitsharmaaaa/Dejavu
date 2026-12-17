import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InvalidArgumentError, type Command } from 'commander';
import { spawn } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { pathToFileURL } from 'url';
import { buildProgram } from '../../src/cli/program.js';
import { parsePurgeDays } from '../../src/cli/commands/purge.js';
import { openDatabase } from '../../src/core/db/database.js';
import { runMigrations } from '../../src/core/db/migrations.js';
import { Store } from '../../src/core/db/store.js';
import { getDatabasePath } from '../../src/core/paths/paths.js';
import { getPlatformAdapter } from '../../src/platform/index.js';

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

    it('removes the shell spool and ingestion checkpoints with a full purge', async () => {
      const spoolPath = getPlatformAdapter().shellPaths.logPath;
      mkdirSync(dirname(spoolPath), { recursive: true });
      writeFileSync(spoolPath, JSON.stringify({ kind: 'command', command: 'echo spool-canary' }) + '\n', 'utf-8');
      const db = openDatabase(getDatabasePath());
      try {
        new Store(db).setIngestionCheckpoint('macos_shell_jsonl', spoolPath, 42, 1, new Date().toISOString());
      } finally {
        db.close();
      }

      await testProgram().parseAsync(['purge', '--yes'], { from: 'user' });

      expect(existsSync(spoolPath)).toBe(false);
      expect(countRows('ingestion_checkpoints')).toBe(0);
      expect(countRows('terminal_commands')).toBe(0);
    });

    it.runIf(process.platform === 'darwin')('joins the spool lock before purging and deleting the spool', async () => {
      const spoolPath = getPlatformAdapter().shellPaths.logPath;
      mkdirSync(dirname(spoolPath), { recursive: true });
      writeFileSync(spoolPath, JSON.stringify({ kind: 'command', command: 'echo spool-locked' }) + '\n', 'utf-8');

      const entered = join(tempDir, 'purge-lock-entered');
      const release = join(tempDir, 'purge-lock-release');
      const lockModuleUrl = pathToFileURL(join(process.cwd(), 'src', 'shell', 'spoolLock.ts')).href;
      const holderScript = `
import { withSpoolLockSync } from ${JSON.stringify(lockModuleUrl)};
import { existsSync, writeFileSync } from 'node:fs';
const wait = new Int32Array(new SharedArrayBuffer(4));
withSpoolLockSync(process.argv[1], () => {
  writeFileSync(process.argv[2], 'held');
  while (!existsSync(process.argv[3])) Atomics.wait(wait, 0, 0, 5);
});
`;
      const holder = spawn(process.execPath, [
        '--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', holderScript,
        spoolPath, entered, release,
      ], { stdio: 'ignore' });
      const holderExit = new Promise<number | null>((resolve, reject) => {
        holder.on('error', reject);
        holder.on('close', resolve);
      });
      let purgeChild: ReturnType<typeof spawn> | null = null;
      try {
        const deadline = Date.now() + 5000;
        while (!existsSync(entered)) {
          if (Date.now() >= deadline) throw new Error('lock holder never started');
          await new Promise((resolve) => setTimeout(resolve, 5));
        }

        const started = join(tempDir, 'purge-child-started');
        const purgeScriptPath = join(tempDir, 'purge-child.ts');
        const programModule = join(process.cwd(), 'src', 'cli', 'program.ts');
        writeFileSync(purgeScriptPath, [
          `import { writeFileSync } from 'node:fs';`,
          `import { runCli } from ${JSON.stringify(programModule)};`,
          `writeFileSync(${JSON.stringify(started)}, 'started');`,
          `await runCli(['purge', '--yes']);`,
        ].join('\n'), 'utf-8');
        purgeChild = spawn(process.execPath, [join(process.cwd(), 'node_modules', 'vite-node', 'vite-node.mjs'), purgeScriptPath], {
          env: process.env,
          stdio: 'ignore',
        });
        const purgeExit = new Promise<number | null>((resolve, reject) => {
          purgeChild!.on('error', reject);
          purgeChild!.on('close', resolve);
        });
        const startedDeadline = Date.now() + 10000;
        while (!existsSync(started)) {
          if (Date.now() >= startedDeadline) throw new Error('purge child never started');
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        await new Promise((resolve) => setTimeout(resolve, 150));
        expect(existsSync(spoolPath)).toBe(true);
        expect(countRows('terminal_commands')).toBe(2);
        expect(purgeChild.exitCode).toBeNull();

        writeFileSync(release, 'release');
        expect(await purgeExit).toBe(0);
        expect(existsSync(spoolPath)).toBe(false);
        expect(countRows('terminal_commands')).toBe(0);
      } finally {
        try { writeFileSync(release, 'release'); } catch { /* ignore */ }
        try { purgeChild?.kill(); } catch { /* ignore */ }
        await holderExit.catch(() => undefined);
      }
    }, 20000);
  });
});
