import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import Database from 'better-sqlite3';
import { runMigrations } from '../../src/core/db/migrations.js';
import { Store } from '../../src/core/db/store.js';
import type { ServiceContext } from '../../src/services/context.js';

export interface TestHarness {
  context: ServiceContext;
  db: InstanceType<typeof Database>;
  store: Store;
  dir: string;
  cleanup: () => void;
}

export function createHarness(now = new Date('2026-11-29T12:00:00.000Z')): TestHarness {
  const dir = mkdtempSync(join(tmpdir(), 'dejavu-v03-test-'));
  const path = join(dir, 'test.db');
  const db = new Database(path);
  runMigrations(db);
  const store = new Store(db);
  return {
    context: { store, db, dbPath: path, now },
    db,
    store,
    dir,
    cleanup: () => {
      try { db.close(); } catch { /* already closed */ }
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    },
  };
}
