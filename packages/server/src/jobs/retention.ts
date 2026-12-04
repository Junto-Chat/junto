import type { Messages } from '../db/messages';
import type { Tables } from '../db/tables';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Delete messages older than each table's retention (SPEC F3). Returns the number deleted. */
export function runRetention(tables: Tables, messages: Messages, now: number): number {
  let deleted = 0;
  for (const table of tables.withRetention()) {
    if (table.retention_days === null) continue;
    deleted += messages.pruneOlderThan(table.id, now - table.retention_days * DAY_MS);
  }
  return deleted;
}

/** Run now, then every `intervalMs` (default hourly). Returns a stop function. */
export function startRetention(
  tables: Tables,
  messages: Messages,
  opts: { now: () => number; intervalMs?: number; onError?: (err: unknown) => void },
): () => void {
  const tick = () => {
    try {
      runRetention(tables, messages, opts.now());
    } catch (err) {
      opts.onError?.(err);
    }
  };
  tick();
  const timer = setInterval(tick, opts.intervalMs ?? 60 * 60 * 1000);
  timer.unref();
  return () => clearInterval(timer);
}
