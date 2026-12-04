import { readdirSync } from 'node:fs';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db';
import { findMigrationsDir, migrate } from '../src/db/migrate';

const dir = findMigrationsDir(import.meta.dirname);
const last = Math.max(
  ...readdirSync(dir)
    .map((f) => Number(f.slice(0, 3)))
    .filter(Number.isFinite),
);

describe('migrations', () => {
  it('migrates an empty DB, and a second run changes nothing', () => {
    const db = new Database(':memory:');
    expect(migrate(db, dir)).toBe(last);
    expect(db.pragma('user_version', { simple: true })).toBe(last);
    const tables = () =>
      db
        .prepare("SELECT name FROM sqlite_master WHERE type IN ('table','index') ORDER BY name")
        .all();
    const before = tables();
    expect(migrate(db, dir)).toBe(last);
    expect(tables()).toEqual(before);
  });

  it('creates every SPEC §5 table', () => {
    const db = openDb(':memory:');
    const names = db
      .prepare<[], { name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((r) => r.name);
    for (const t of [
      'users',
      'tables',
      'table_members',
      'messages',
      'ai_runs',
      'ai_sessions',
      'snapshots',
      'settings',
      'github_connections',
      'helper_status',
    ]) {
      expect(names).toContain(t);
    }
  });

  it('allows only one active session per table and agent (ADR 0045)', () => {
    const db = openDb(':memory:');
    const ins = db.prepare(
      "INSERT INTO ai_sessions (id, table_id, owner_id, agent_id, status) VALUES (?, 'r', 'o', ?, ?)",
    );
    ins.run('a', 'o', 'active');
    ins.run('b', 'o', 'archived');
    expect(() => ins.run('c', 'o', 'active')).toThrow(/UNIQUE/);
    ins.run('d', 'o-second-agent', 'active'); // another agent of the same owner
  });
});
