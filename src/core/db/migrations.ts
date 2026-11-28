import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import Database from 'better-sqlite3';
import { DatabaseError } from '../errors.js';

const MIGRATIONS_DIR = join(process.cwd(), 'src', 'core', 'db', 'migrations');

export function runMigrations(db: InstanceType<typeof Database>): void {
  db.exec('CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  const applied = new Set(
    (db.prepare('SELECT name FROM _migrations').all() as Array<{ name: string }>).map((r) => r.name)
  );
  const files = existsSync(MIGRATIONS_DIR) ? readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort() : [];
  for (const file of files) {
    const name = file.replace(/\.sql$/, '');
    if (applied.has(name)) continue;
    const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf-8');
    try {
      db.exec(sql);
      db.prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)').run(name, new Date().toISOString());
    } catch (error) {
      throw new DatabaseError('Failed to apply migration ' + name + ': ' + String(error));
    }
  }
}