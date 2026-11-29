import { openDatabase } from '../../core/db/database.js';
import { runMigrations } from '../../core/db/migrations.js';
import { Store } from '../../core/db/store.js';

/**
 * Run work against a Store and always close the database afterwards.
 *
 * The callback may be asynchronous: the database is closed only after the
 * returned promise settles. Previously the connection was closed immediately
 * for async callbacks, which broke `dejavu sync`.
 */
export async function withStore<T>(fn: (store: Store) => T | Promise<T>): Promise<T> {
  const db = openDatabase();
  runMigrations(db);
  try {
    return await fn(new Store(db));
  } finally {
    db.close();
  }
}
