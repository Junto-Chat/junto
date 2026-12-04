import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Database } from 'better-sqlite3';

const FILE = /^(\d{3})_[\w-]+\.sql$/;

/** Apply numbered migrations (`001_init.sql`, …) newer than PRAGMA user_version, each in a transaction. */
export function migrate(db: Database, dir: string): number {
  const files = readdirSync(dir)
    .filter((f) => FILE.test(f))
    .sort();
  let current = db.pragma('user_version', { simple: true }) as number;
  for (const file of files) {
    const version = Number(file.slice(0, 3));
    if (version <= current) continue;
    const sql = readFileSync(join(dir, file), 'utf8');
    db.transaction(() => {
      db.exec(sql);
      db.pragma(`user_version = ${version}`);
    })();
    current = version;
  }
  return current;
}

/**
 * Find the migrations folder by walking up from `start`. Works from src/ (tsx, tests) and from
 * the bundled dist/main.js, which live at different depths.
 */
export function findMigrationsDir(start: string): string {
  let dir = start;
  for (;;) {
    const candidate = join(dir, 'migrations');
    if (existsSync(join(candidate, '001_init.sql'))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) throw new Error(`migrations folder not found above ${start}`);
    dir = parent;
  }
}
