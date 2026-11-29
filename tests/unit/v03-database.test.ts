import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { createHarness, type TestHarness } from '../support/context.js';
import {
  backupDatabase, checkIntegrity, databaseStats, optimizeDatabase,
  restoreBackup, retentionDryRun, runCleanup, validateBackup,
} from '../../src/services/database.js';
import { dbMetaPath } from '../../src/services/databasePaths.js';
import { SCHEMA_VERSION } from '../../src/core/version.js';

describe('v0.3 database reliability', () => {
  let h: TestHarness;
  beforeEach(() => { h = createHarness(); });
  afterEach(() => h.cleanup());

  it('reports statistics including tables, indexes, migrations and retention', () => {
    const stats = databaseStats(h.context);
    expect(stats.counts.projects).toBe(0);
    expect(stats.migrations).toContain('003_intelligence');
    expect(stats.indexes.length).toBeGreaterThan(0);
    expect(stats.retention.commandsDays).toBe(365);
  });

  it('never deletes anything in a dry run', () => {
    const at = '2020-01-01T00:00:00.000Z';
    h.store.insertCommand({ command: 'old', cwd: null, executedAt: at, exitStatus: null, sessionId: 'old', source: 'historical' }, 'old-cmd');
    const plan = retentionDryRun(h.context);
    expect(plan.wouldRemove.terminal_commands).toBe(1);
    const result = runCleanup(h.context, { confirm: false });
    expect(result.applied).toBe(false);
    expect(h.store.count('terminal_commands')).toBe(1);
  });

  it('applies explicit cleanup and preserves Git/PR data by default', () => {
    const at = '2020-01-01T00:00:00.000Z';
    h.store.insertCommand({ command: 'old', cwd: null, executedAt: at, exitStatus: null, sessionId: 'old', source: 'historical' }, 'old-cmd');
    const repoId = h.store.upsertRepository('C:/dev/old', 'acme/old');
    h.store.upsertCommit(repoId, 'oldhash', 'old commit', 'dev', at, at);
    const result = runCleanup(h.context, { confirm: true });
    expect(result.applied).toBe(true);
    expect(h.store.count('terminal_commands')).toBe(0);
    expect(h.store.count('commits')).toBe(1);
  });

  it('runs integrity checks and safe optimization', () => {
    expect(checkIntegrity(h.context).ok).toBe(true);
    const messages = optimizeDatabase(h.context);
    expect(messages.some((m) => m.includes('ANALYZE'))).toBe(true);
  });

  it('creates a WAL-safe backup with validated metadata', async () => {
    const repoId = h.store.upsertRepository('C:/dev/x', 'acme/x');
    h.store.upsertCommit(repoId, 'h1', 'message', 'dev', '2026-11-29T10:00:00.000Z', '2026-11-29T10:00:00.000Z');
    const backupPath = join(h.dir, 'backup.db');
    const result = await backupDatabase(h.db, backupPath, h.context);
    expect(existsSync(backupPath)).toBe(true);
    expect(existsSync(result.metadataPath)).toBe(true);
    const envelope = JSON.parse(readFileSync(result.metadataPath, 'utf-8')) as { schemaVersion: number; format: string };
    expect(envelope.schemaVersion).toBe(SCHEMA_VERSION);
    expect(envelope.format).toBe('dejavu-backup');
    const validation = validateBackup(backupPath);
    expect(validation.valid).toBe(true);
  });

  it('requires confirmation before restoring and keeps a safety backup', async () => {
    const backupPath = join(h.dir, 'backup.db');
    await backupDatabase(h.db, backupPath, h.context);
    // Close the source connection before restoring a copy onto the same path.
    h.db.close();
    const target = join(h.dir, 'restored.db');
    const dry = restoreBackup(backupPath, target, false);
    expect(dry.validated).toBe(true);
    expect(dry.applied).toBe(false);
    expect(existsSync(target)).toBe(false);
    // Create an existing target to prove the safety backup path.
    const { copyFileSync } = await import('fs');
    copyFileSync(backupPath, target);
    const pre = restoreBackup(backupPath, target, true);
    expect(pre.applied).toBe(true);
    expect(pre.safetyBackupPath).toBeTruthy();
    expect(existsSync(pre.safetyBackupPath!)).toBe(true);
    expect(existsSync(dbMetaPath(backupPath))).toBe(true);
  });

  it('rejects corrupted or incompatible backups', async () => {
    const backupPath = join(h.dir, 'backup.db');
    await backupDatabase(h.db, backupPath, h.context);
    const metaPath = dbMetaPath(backupPath);
    const envelope = JSON.parse(readFileSync(metaPath, 'utf-8')) as Record<string, unknown>;
    envelope.schemaVersion = 99;
    writeFileSync(metaPath, JSON.stringify(envelope), 'utf-8');
    const validation = validateBackup(backupPath);
    expect(validation.valid).toBe(false);
    expect(validation.reasons.join(' ')).toContain('Incompatible schema version');
  });
});
