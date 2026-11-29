/** Retention, cleanup dry-run, statistics, optimization and WAL-safe backup/restore. */

import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { dirname } from 'path';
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
  includeGit: boolean;
}

interface CleanupOptions {
  olderThanDays?: number;
  includeGit?: boolean;
}

function cutoffFor(days: number | null, now: Date): string | null {
  if (days === null || !Number.isFinite(days) || days < 0) return null;
  return new Date(now.getTime() - days * 86_400_000).toISOString();
}

interface RetentionRule {
  table: string;
  column: string;
  days: number | null;
  countSql?: string;
}

function rulesFor(config: AppConfig, options: CleanupOptions): RetentionRule[] {
  const pick = (days: number | null): number | null => options.olderThanDays ?? days;
  const rules: RetentionRule[] = [
    { table: 'terminal_commands', column: 'executed_at', days: pick(config.retention.commandsDays) },
    { table: 'file_events', column: 'occurred_at', days: pick(config.retention.fileEventsDays) },
    { table: 'activity_events', column: 'occurred_at', days: pick(config.retention.activityEventsDays) },
    {
      table: 'sessions', column: 'started_at', days: pick(config.retention.sessionsDays),
      // Never delete a session that still has commands inside the retained
      // window: terminal_commands has a non-cascading foreign key.
      countSql: `SELECT COUNT(*) AS total FROM sessions s
                  WHERE s.started_at < ?
                    AND NOT EXISTS (SELECT 1 FROM terminal_commands tc
                                     WHERE tc.session_id = s.id AND tc.executed_at >= ?)`,
    },
  ];
  if (options.includeGit) {
    const days = pick(config.retention.commandsDays);
    rules.push(
      { table: 'reviews', column: 'submitted_at', days },
      { table: 'check_runs', column: 'completed_at', days },
      {
        table: 'pull_requests', column: 'updated_at', days,
        countSql: `SELECT COUNT(*) AS total FROM pull_requests p
                    WHERE p.updated_at < ?
                      AND NOT EXISTS (SELECT 1 FROM reviews rv WHERE rv.pull_request_id = p.id)
                      AND NOT EXISTS (SELECT 1 FROM check_runs cr WHERE cr.pull_request_id = p.id)`,
      },
      { table: 'commits', column: 'committed_at', days },
    );
  }
  return rules;
}

/** One effective plan used for both the preview and the confirmed deletion. */
export function retentionDryRun(
  context: ServiceContext,
  config: AppConfig = loadConfig(),
  options: CleanupOptions = {},
): RetentionPlan {
  const rules = rulesFor(config, options);
  const commandBoundary = cutoffFor(rules[0].days, context.now);
  const plan: RetentionPlan = {
    boundary: commandBoundary || 'none (retention disabled)',
    wouldRemove: {}, estimatedBytes: 0,
    preserved: options.includeGit ? ['branch_observations'] : ['commits', 'pull_requests', 'reviews', 'check_runs', 'branch_observations'],
    includeGit: Boolean(options.includeGit),
  };
  for (const rule of rules) {
    const boundary = cutoffFor(rule.days, context.now);
    if (!boundary) { plan.wouldRemove[rule.table] = 0; continue; }
    const params = rule.table === 'sessions' ? [boundary, commandBoundary || boundary] : [boundary];
    const row = context.db.prepare(rule.countSql || `SELECT COUNT(*) AS total FROM ${rule.table} WHERE ${rule.column} < ?`).get(...params) as { total: number };
    plan.wouldRemove[rule.table] = Number(row.total || 0);
    const sizeRow = context.db.prepare(
      `SELECT COALESCE(SUM(LENGTH(CAST(${rule.column} AS TEXT))), 0) AS bytes FROM ${rule.table} WHERE ${rule.column} < ?`,
    ).get(boundary) as { bytes: number };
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
  const plan = retentionDryRun(context, config, options);
  if (!options.confirm) {
    return { applied: false, reason: 'Dry run only. No data was deleted. Pass --confirm to apply.', removed: plan.wouldRemove };
  }
  const commandBoundary = cutoffFor(rulesFor(config, options)[0].days, context.now);
  const removed: Record<string, number> = {};
  // A single transaction prevents partial deletions if a foreign-key check
  // or disk error interrupts the cleanup.
  context.db.transaction(() => {
    for (const rule of rulesFor(config, options)) {
      const boundary = cutoffFor(rule.days, context.now);
      if (!boundary) { removed[rule.table] = 0; continue; }
      let sql = `DELETE FROM ${rule.table} WHERE ${rule.column} < ?`;
      const params: unknown[] = [boundary];
      if (rule.table === 'sessions') {
        sql += ' AND NOT EXISTS (SELECT 1 FROM terminal_commands tc WHERE tc.session_id = sessions.id AND tc.executed_at >= ?)';
        params.push(commandBoundary || boundary);
      } else if (rule.table === 'pull_requests') {
        sql += ' AND NOT EXISTS (SELECT 1 FROM reviews rv WHERE rv.pull_request_id = pull_requests.id)'
          + ' AND NOT EXISTS (SELECT 1 FROM check_runs cr WHERE cr.pull_request_id = pull_requests.id)';
      }
      removed[rule.table] = context.db.prepare(sql).run(...params).changes;
    }
  })();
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
  mkdirSync(dirname(targetPath), { recursive: true });
  let safetyBackupPath: string | null = null;
  if (existsSync(targetPath)) {
    // Checkpoint the live database before copying so the safety backup is
    // complete even when journal_mode is WAL. A busy checkpoint is not thrown
    // by SQLite, so inspect the result and abort before touching any file.
    try {
      const live = new Database(targetPath);
      try {
        const checkpoint = live.pragma('wal_checkpoint(TRUNCATE)') as Array<{ busy: number }>;
        if (Number(checkpoint[0]?.busy ?? 1) !== 0) {
          return {
            validated: true, applied: false,
            reasons: ['Could not checkpoint the target database (busy). Close other DEJAVU processes and retry; no files were changed.'],
            safetyBackupPath: null,
          };
        }
      } finally {
        live.close();
      }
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
  try {
    copyFileSync(backupPath, targetPath);
  } catch (error) {
    const message = String(error);
    if (safetyBackupPath) {
      try {
        copyFileSync(safetyBackupPath, targetPath);
        return {
          validated: true, applied: false, safetyBackupPath,
          reasons: [`Restore failed: ${message}. The previous database was recovered from the safety copy; no data was lost.`],
        };
      } catch (rollbackError) {
        return {
          validated: true, applied: false, safetyBackupPath,
          reasons: [`Restore failed: ${message}. Automatic recovery also failed: ${String(rollbackError)}. Restore the safety copy manually.`],
        };
      }
    }
    return {
      validated: true, applied: false, safetyBackupPath: null,
      reasons: [`Restore failed: ${message}. No safety copy existed, so the target may be incomplete.`],
    };
  }
  return {
    validated: true, applied: true,
    reasons: ['Restore completed. A safety backup of the previous database was kept when one existed.'],
    safetyBackupPath,
  };
}
