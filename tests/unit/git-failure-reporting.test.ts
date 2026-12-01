import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { openDatabase } from '../../src/core/db/database.js';
import { runMigrations } from '../../src/core/db/migrations.js';
import { Store } from '../../src/core/db/store.js';
import { runCli } from '../../src/cli/program.js';

describe('Git failure reporting', () => {
  let tempDir: string | undefined;
  let originalAppData: string | undefined;
  let originalExitCode: NodeJS.Process['exitCode'];

  afterEach(() => {
    if (originalAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = originalAppData;
    process.exitCode = originalExitCode;
    if (tempDir && existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true });
  });

  it('reports an invalid repository and exits unsuccessfully during sync --git', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'dejavu-git-sync-error-'));
    originalAppData = process.env.APPDATA;
    originalExitCode = process.exitCode;
    process.env.APPDATA = tempDir;
    process.exitCode = undefined;

    const repoPath = join(tempDir, 'broken-repo');
    mkdirSync(join(repoPath, '.git'), { recursive: true });
    const db = openDatabase();
    runMigrations(db);
    new Store(db).upsertProject(repoPath, 'broken-repo', 'scan');
    db.close();

    const output: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...args) => {
      output.push(args.map(String).join(' '));
    });
    try {
      await runCli(['sync', '--git']);
    } finally {
      log.mockRestore();
    }

    expect(process.exitCode).toBe(1);
    expect(output.join('\n')).toContain('Warning: could not read branches for broken-repo');
    expect(output.join('\n')).toContain('Warning: could not read commits for broken-repo');
    expect(output.join('\n')).toContain('Git repositories with errors: 1');
    expect(output.join('\n')).toContain('Synchronization completed with errors in 1 Git repository');
  });
});
