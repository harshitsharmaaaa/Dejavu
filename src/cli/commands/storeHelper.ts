import { openDatabase } from '../../core/db/database.js';
import { runMigrations } from '../../core/db/migrations.js';
import { Store } from '../../core/db/store.js';

export function withStore<T>(fn: (store: Store) => T): T {
  const db = openDatabase();
  runMigrations(db);
  try {
    return fn(new Store(db));
  } finally {
    db.close();
  }
}
