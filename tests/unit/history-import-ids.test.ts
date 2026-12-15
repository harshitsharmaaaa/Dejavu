import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { runInit } from '../../src/cli/commands/init.js';
import { historyCommandId } from '../../src/sources/history.js';
import { openDatabase } from '../../src/core/db/database.js';
import { getDatabasePath } from '../../src/core/paths/paths.js';

const COMMANDS = [
  'git log --oneline --decorate --graph --all --max-count=20',
  'git log --oneline --decorate --graph --all --max-count=50',
];

function storedCommands(): string[] {
  const db = openDatabase(getDatabasePath());
  try {
    return (db.prepare('SELECT command FROM terminal_commands ORDER BY command').all() as Array<{ command: string }>)
      .map((row) => row.command);
  } finally {
    db.close();
  }
}

function historicalCommandCount(): number {
  const db = openDatabase(getDatabasePath());
  try {
    const row = db.prepare("SELECT command_count FROM sessions WHERE id = 'historical'").get() as { command_count: number } | undefined;
    return row?.command_count ?? 0;
  } finally {
    db.close();
  }
}

describe('PSReadLine import identity', () => {
  it('derives distinct IDs from the full text of prefix-sharing commands', () => {
    expect(historyCommandId(COMMANDS[0])).not.toBe(historyCommandId(COMMANDS[1]));
    expect(historyCommandId(COMMANDS[0])).toBe(historyCommandId(COMMANDS[0]));
  });

  describe.runIf(process.platform === 'win32')('during init (PSReadLine)', () => {
    let tempDir: string;
    let originalAppData: string | undefined;
    let logSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      tempDir = mkdtempSync(join(tmpdir(), 'dejavu-history-id-test-'));
      originalAppData = process.env.APPDATA;
      process.env.APPDATA = tempDir;
      const historyDir = join(tempDir, 'Microsoft', 'Windows', 'PowerShell', 'PSReadLine');
      mkdirSync(historyDir, { recursive: true });
      writeFileSync(join(historyDir, 'ConsoleHost_history.txt'), COMMANDS.join('\n') + '\n', 'utf-8');
      logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(() => {
      logSpy.mockRestore();
      if (originalAppData === undefined) delete process.env.APPDATA;
      else process.env.APPDATA = originalAppData;
      rmSync(tempDir, { recursive: true, force: true });
    });

    it('persists both commands and stays idempotent on re-import', async () => {
      const options = {
        nonInteractive: true,
        scanRoot: [tempDir],
        skipGithub: true,
        skipShell: true,
      };

      await runInit(options);
      expect(storedCommands()).toEqual([...COMMANDS].sort());
      expect(historicalCommandCount()).toBe(2);

      await runInit(options);
      expect(storedCommands()).toEqual([...COMMANDS].sort());
      expect(historicalCommandCount()).toBe(2);
    });
  });
});
