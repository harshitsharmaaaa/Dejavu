/** Retention, cleanup dry-run, statistics, optimization and WAL-safe backup/restore. */

import { copyFileSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { createHash } from 'crypto';
import Database from 'better-sqlite3';
import type { ServiceContext } from './context.js';
import { SCHEMA_VERSION } from '../core/version.js';
import { dbMetaPath } from './databasePaths.js';
import { loadConfig, type AppConfig } from '../core/config/config.js';

type Db = InstanceType<typeof Database>;

export interface DatabaseStats {
  dbPath: string;
  sizeBytes: number;
  walBytes: number;
  journalMode: string;
  counts: Record<string, number>;
  indexes: string[];
  retention: AppConfig['retention'];
  migrations: string[];
}

export function databaseStats(context: ServiceContext, config: AppConfig = loadConfig()): DatabaseStats {
  const { db, dbPath } = context;
  const tables = [
    'projects', 'repositories', 'sessions', 'terminal_commands', 'activity_events',
    'branch_observations', 'commits', 'pull_requests', 'reviews', 'check_runs',
    'file_events', 'git_status_observations', 'sync_checkpoints',
  ];
  const counts: Record<string, number> = {};
  for (const table of tables) counts[table] = context.store.count(table as Parameters<typeof context.store.count>[0]);
  const indexes = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>).map((row) => row.name);
  const journalMode = (db.pragma('journal_mode', { simple: true }) as string) || 'unknown';
  const walPath = dbPath + '-wal';
  return {
    dbPath,
    sizeBytes: existsSync(dbPath) ? statSync(dbPath).size : 0,
    walBytes: existsSync(walPath) ? statSync(walPath).size : 0,
    journalMode,
    counts,
    indexes,
    retention: config.retention,
    migrations: (db.prepare('SELECT name FROM _migrations ORDER BY name').all() as Array<{ name: string }>).map((row) => row.name),
  };
}

export interface RetentionPlan {
  boundary: string;
  wouldRemove: Record<string, number>;
  estimatedBytes: number;
  preserved: string[];
}

function cutoffFor(days: number | null, now: Date): string | null {
  if (days === null || !Number.isFinite(days) || days < 0) return null;
  return new Date(now.getTime() - days * 86_400_000).toISOString();
}

export function retentionDryRun(context: ServiceContext, config: AppConfig = loadConfig()): RetentionPlan {
  const now = context.now;
  const plan: RetentionPlan = {
    boundary: cutoffFor(config.retention.commandsDays, now) || 'none (retention disabled)',
    wouldRemove: {}, estimatedBytes: 0,
    preserved: ['commits', 'pull_requests', 'reviews', 'check_runs', 'branch_observations'],
  };
  const rules: Array<[string, string, number | null]> = [
    ['terminal_commands', 'executed_at', config.retention.commandsDays],
    ['file_events', 'occurred_at', config.retention.fileEventsDays],
    ['activity_events', 'occurred_at', config.retention.activityEventsDays],
    ['sessions', 'started_at', config.retention.sessionsDays],
  ];
  for (const [table, column, days] of rules) {
    const boundary = cutoffFor(days, now);
    if (!boundary) {
      plan.wouldRemove[table] = 0;
      continue;
    }
    const row = context.db.prepare(`SELECT COUNT(*) AS total FROM ${table} WHERE ${column} < ?`).get(boundary) as { total: number };
    plan.wouldRemove[table] = Number(row.total || 0);
    const sizeRow = context.db.prepare(`SELECT COALESCE(SUM(LENGTH(CAST(${column} AS TEXT))), 0) AS bytes FROM ${table} WHERE ${column} < ?`).get(boundary) as { bytes: number };
    plan.estimatedBytes += Number(sizeRow.bytes || 0);
  }
  return plan;
}

export interface CleanupResult {
  applied: boolean;
  reason: string;
  removed: Record<string, number>;
}

export function runCleanup(context: ServiceContext, options: {
  confirm: boolean; config?: AppConfig; olderThanDays?: number; includeGit?: boolean;
}): CleanupResult {
  const config = options.config || loadConfig();
  const plan = retentionDryRun(context, config);
  if (!options.confirm) {
    return { applied: false, reason: 'Dry run only. No data was deleted. Pass --confirm to apply.', removed: plan.wouldRemove };
  }
  const removed: Record<string, number> = {};
  const rules: Array<[string, string, number | null]> = [
    ['terminal_commands', 'executed_at', config.retention.commandsDays],
    ['file_events', 'occurred_at', config.retention.fileEventsDays],
    ['activity_events', 'occurred_at', config.retention.activityEventsDays],
    ['sessions', 'started_at', config.retention.sessionsDays],
  ];
  for (const [table, column, days] of rules) {
    const boundary = cutoffFor(options.olderThanDays ?? days, context.now);
    if (!boundary) { removed[table] = 0; continue; }
    const info = context.db.prepare(`DELETE FROM ${table} WHERE ${column} < ?`).run(boundary);
    removed[table] = info.changes;
  }
  if (options.includeGit) {
    const boundary = cutoffFor(config.retention.commandsDays, context.now);
    if (boundary) {
      for (const [table, column] of [['commits', 'committed_at'], ['pull_requests', 'updated_at'], ['reviews', 'submitted_at'], ['check_runs', 'completed_at']] as const) {
        const info = context.db.prepare(`DELETE FROM ${table} WHERE ${column} < ?`).run(boundary);
        removed[table] = info.changes;
      }
    }
  }
  return { applied: true, reason: 'Cleanup applied explicitly.', removed };
}

export function checkIntegrity(context: ServiceContext): { quick: string; full: string; ok: boolean } {
  const quick = (context.db.prepare('PRAGMA quick_check').get() as { quick_check: string }).quick_check;
  const full = (context.db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check;
  return { quick, full, ok: quick === 'ok' && full === 'ok' };
}

export function optimizeDatabase(context: ServiceContext): string[] {
  const messages: string[] = [];
  const integrity = checkIntegrity(context);
  if (!integrity.ok) {
    return ['Optimization skipped: database integrity check did not pass.', integrity.full];
  }
  const checkpoint = context.db.pragma('wal_checkpoint(TRUNCATE)', { simple: true }) as unknown;
  messages.push('WAL checkpoint: ' + JSON.stringify(checkpoint));
  context.db.exec('ANALYZE');
  messages.push('ANALYZE completed; query planner statistics refreshed.');
  return messages;
}

export interface BackupEnvelope {
  format: 'dejavu-backup';
  version: 1;
  schemaVersion: number;
  createdAt: string;
  databaseFile: string;
  sha256: string;
  integrity: string;
  migrations: string[];
  counts: Record<string, number>;
}

export async function backupDatabase(db: Db, outputPath: string, context: ServiceContext): Promise<{ databasePath: string; metadataPath: string; envelope: BackupEnvelope }> {
  const integrity = checkIntegrity(context);
  if (!integrity.ok) throw new Error('Backup refused: database integrity check failed: ' + integrity.full);
  await db.backup(outputPath);
  const bytes = readFileSync(outputPath);
  const envelope: BackupEnvelope = {
    format: 'dejavu-backup',
    version: 1,
    schemaVersion: SCHEMA_VERSION,
    createdAt: context.now.toISOString(),
    databaseFile: outputPath,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    integrity: integrity.full,
    migrations: (db.prepare('SELECT name FROM _migrations ORDER BY name').all() as Array<{ name: string }>).map((row) => row.name),
    counts: Object.fromEntries(
      ['projects', 'repositories', 'commits', 'pull_requests', 'terminal_commands', 'activity_events']
        .map((table) => [table, context.store.count(table as Parameters<typeof context.store.count>[0])]),
    ),
  };
  const metadataPath = dbMetaPath(outputPath);
  writeFileSync(metadataPath, JSON.stringify(envelope, null, 2), 'utf-8');
  return { databasePath: outputPath, metadataPath, envelope };
}

export interface RestoreValidation {
  valid: boolean;
  reasons: string[];
  envelope: BackupEnvelope | null;
}

export function validateBackup(backupPath: string): RestoreValidation {
  const reasons: string[] = [];
  const metaPath = dbMetaPath(backupPath);
  if (!existsSync(backupPath)) reasons.push('Backup database file does not exist.');
  if (!existsSync(metaPath)) reasons.push('Backup metadata sidecar does not exist.');
  if (reasons.length > 0) return { valid: false, reasons, envelope: null };
  let envelope: BackupEnvelope;
  try {
    envelope = JSON.parse(readFileSync(metaPath, 'utf-8')) as BackupEnvelope;
  } catch (error) {
    return { valid: false, reasons: ['Backup metadata is not valid JSON: ' + String(error)], envelope: null };
  }
  if (envelope.format !== 'dejavu-backup' || envelope.version !== 1) reasons.push('Unrecognized backup format or version.');
  if (envelope.schemaVersion !== SCHEMA_VERSION) reasons.push(`Incompatible schema version ${envelope.schemaVersion}; expected ${SCHEMA_VERSION}.`);
  const bytes = readFileSync(backupPath);
  if (createHash('sha256').update(bytes).digest('hex') !== envelope.sha256) reasons.push('Backup checksum does not match the metadata.');
  const required = ['001_initial', '002_extensions', '003_intelligence'];
  if (!required.every((name) => envelope.migrations.includes(name))) reasons.push('Backup is missing required migrations.');
  if (reasons.length === 0) {
    try {
      const readOnly = new Database(backupPath, { readonly: true });
      const result = readOnly.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
      readOnly.close();
      if (result.integrity_check !== 'ok') reasons.push('Backup integrity check failed: ' + result.integrity_check);
    } catch (error) {
      reasons.push('Backup could not be opened: ' + String(error));
    }
  }
  return { valid: reasons.length === 0, reasons, envelope };
}

export interface RestoreResult {
  validated: boolean;
  applied: boolean;
  reasons: string[];
  safetyBackupPath: string | null;
}

export function restoreBackup(backupPath: string, targetPath: string, confirm: boolean): RestoreResult {
  const validation = validateBackup(backupPath);
  if (!validation.valid) return { validated: false, applied: false, reasons: validation.reasons, safetyBackupPath: null };
  if (!confirm) {
    return {
      validated: true, applied: false,
      reasons: ['Validation passed. No data was changed. Pass --confirm to replace the database.'],
      safetyBackupPath: null,
    };
  }
  let safetyBackupPath: string | null = null;
  if (existsSync(targetPath)) {
    // Checkpoint the live database before copying so the safety backup is
    // complete even when journal_mode is WAL.
    try {
      const live = new Database(targetPath);
      live.pragma('wal_checkpoint(TRUNCATE)');
      live.close();
    } catch (error) {
      return { validated: true, applied: false, reasons: ['Could not checkpoint target database: ' + String(error)], safetyBackupPath: null };
    }
    safetyBackupPath = targetPath + '.pre-restore-' + Date.now() + '.bak';
    copyFileSync(targetPath, safetyBackupPath);
  }
  for (const suffix of ['-wal', '-shm']) {
    const path = targetPath + suffix;
    if (existsSync(path)) rmSync(path, { force: true });
  }
  copyFileSync(backupPath, targetPath);
  return {
    validated: true, applied: true,
    reasons: ['Restore completed. A safety backup of the previous database was kept when one existed.'],
    safetyBackupPath,
  };
}
