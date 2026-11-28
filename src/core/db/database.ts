import Database from 'better-sqlite3';
import { mkdirSync } from 'fs';
import { dirname } from 'path';
import { getDatabasePath } from '../paths/paths.js';

type SqliteDatabase = InstanceType<typeof Database>;

export function openDatabase(path: string = getDatabasePath()): SqliteDatabase {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  return db;
}
