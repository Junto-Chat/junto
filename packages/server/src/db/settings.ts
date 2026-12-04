import type { Db } from './index';

/** Server-wide settings (SPEC §5 `settings`), JSON values. */
export function createSettings(db: Db) {
  const get = db.prepare<[string], { value: string }>('SELECT value FROM settings WHERE key = ?');
  const set = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  );
  return {
    get<T>(key: string, fallback: T): T {
      const row = get.get(key);
      if (!row) return fallback;
      try {
        return JSON.parse(row.value) as T;
      } catch {
        return fallback;
      }
    },
    set: (key: string, value: unknown) => void set.run(key, JSON.stringify(value)),
  };
}
export type Settings = ReturnType<typeof createSettings>;
