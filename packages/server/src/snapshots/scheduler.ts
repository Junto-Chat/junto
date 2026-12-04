/**
 * When to take snapshots (SPEC F7, PLAN step 5.2). Pure timing logic, testable with fake timers:
 * a snapshot ~1.5 s after the last change, but at least every 10 s during a long burst, and one
 * at a time per table (a promise chain per table is the mutex).
 */
export type Timers = {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (t: unknown) => void;
  now: () => number;
};

export class SnapshotScheduler {
  private readonly pending = new Map<string, { timer: unknown; firstAt: number }>();
  private readonly chains = new Map<string, Promise<unknown>>();

  constructor(
    private readonly take: (tableId: string) => Promise<void>,
    private readonly opts: {
      debounceMs?: number;
      maxWaitMs?: number;
      timers?: Timers;
      onError?: (e: unknown) => void;
    } = {},
  ) {}

  private get timers(): Timers {
    return (
      this.opts.timers ?? {
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (t) => clearTimeout(t as NodeJS.Timeout),
        now: Date.now,
      }
    );
  }

  /** A change happened in the table. */
  onChange(tableId: string): void {
    const t = this.timers;
    const p = this.pending.get(tableId);
    const firstAt = p?.firstAt ?? t.now();
    if (p) t.clearTimeout(p.timer);
    const debounce = this.opts.debounceMs ?? 1500;
    const maxWait = this.opts.maxWaitMs ?? 10_000;
    const wait = Math.max(0, Math.min(debounce, firstAt + maxWait - t.now()));
    this.pending.set(tableId, {
      firstAt,
      timer: t.setTimeout(() => void this.fire(tableId), wait),
    });
  }

  private fire(tableId: string): Promise<unknown> {
    this.pending.delete(tableId);
    return this.exclusive(tableId, () => this.take(tableId));
  }

  /** Run fn when nothing else (snapshot, prune) is running for the table. */
  exclusive<T>(tableId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(tableId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const settled = next.catch((e: unknown) => this.opts.onError?.(e));
    this.chains.set(tableId, settled);
    void settled.finally(() => {
      if (this.chains.get(tableId) === settled) this.chains.delete(tableId);
    });
    return next;
  }

  /** Take a snapshot now (restore, end of an AI run, /changes), cancelling any pending timer. */
  snapshotNow(tableId: string): Promise<void> {
    const p = this.pending.get(tableId);
    if (p) {
      this.timers.clearTimeout(p.timer);
      this.pending.delete(tableId);
    }
    return this.exclusive(tableId, () => this.take(tableId));
  }

  stop(): void {
    for (const p of this.pending.values()) this.timers.clearTimeout(p.timer);
    this.pending.clear();
  }
}
