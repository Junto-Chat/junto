import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { findMigrationsDir, migrate } from './migrate';

export type Db = Database.Database;

/** Open (creating if needed) and migrate the database. `:memory:` for tests. */
export function openDb(file: string, migrationsDir = findMigrationsDir(import.meta.dirname)): Db {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
  migrate(db, migrationsDir);
  return db;
}

export function dbPath(dataDir: string): string {
  return join(dataDir, 'db', 'junto.sqlite');
}
