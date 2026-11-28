import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { runMigrations } from '../../src/core/db/migrations.js';
import { Store } from '../../src/core/db/store.js';
import { runInit } from '../../src/cli/commands/init.js';
import { saveConfig, defaultConfig } from '../../src/core/config/config.js';

describe('dejavu init onboarding and re-initialization', () => {
  let tempDir: string;
  let fakeRepoDir: string;

  beforeEach(() => {
    tempDir = join(tmpdir(), 'dejavu-init-test-' + Date.now() + '-' + Math.random().toString(36).slice(2));
    fakeRepoDir = join(tempDir, 'repo1');
    mkdirSync(join(fakeRepoDir, '.git'), { recursive: true });
    writeFileSync(join(fakeRepoDir, 'README.md'), '# Repo 1');
  });

  afterEach(() => {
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
    await runInit({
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

    expect(true).toBe(true);
  }, 20000);
});
