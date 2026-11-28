import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { PowerShellHistoryCollector } from '../../src/sources/history.js';

describe('PowerShellHistoryCollector', () => {
  it('imports commands with historical provenance', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dejavu-history-'));
    const file = join(dir, 'history.txt');
    writeFileSync(file, 'git status\n\n# a comment\nnpm test\n', 'utf-8');
    const result = await new PowerShellHistoryCollector(file).import();
    expect(result.commands.length).toBe(2);
    expect(result.commands[0].command).toBe('git status');
    expect(result.commands[0].source).toBe('historical');
    expect(result.commands[0].cwd).toBeNull();
    expect(result.commands[0].exitStatus).toBeNull();
    rmSync(dir, { recursive: true, force: true });
  });

  it('returns no commands when the history file is missing', async () => {
    const result = await new PowerShellHistoryCollector('C:/definitely/missing/history.txt').import();
    expect(result.commands).toEqual([]);
  });
});
