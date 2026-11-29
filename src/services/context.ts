/**
 * Single entry point for service-level database access.
 *
 * CLI commands and TUI views use this instead of opening SQLite themselves.
 * The store is always closed, including when the callback throws or rejects.
 */

import type Database from 'better-sqlite3';
import { openDatabase } from '../core/db/database.js';
import { runMigrations } from '../core/db/migrations.js';
import { Store } from '../core/db/store.js';
import { getDatabasePath } from '../core/paths/paths.js';

export interface ServiceContext {
  store: Store;
  db: InstanceType<typeof Database>;
  dbPath: string;
  now: Date;
}

export async function withServices<T>(
  fn: (context: ServiceContext) => T | Promise<T>,
  options: { path?: string; now?: Date } = {},
): Promise<T> {
  const dbPath = options.path || getDatabasePath();
  const db = openDatabase(dbPath);
  try {
    runMigrations(db);
    return await fn({ store: new Store(db), db, dbPath, now: options.now || new Date() });
  } finally {
    db.close();
  }
}
