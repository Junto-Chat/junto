import type { SetupRun, SetupState } from '@junto/shared';
import type { Db } from './index';

type Row = {
  id: string;
  table_id: string;
  reason: SetupRun['reason'];
  requested_by: string | null;
  state: SetupState;
  exit_code: number | null;
  started_at: number | null;
  ended_at: number | null;
  message_id: string | null;
  /** ADR 0040: e.g. "main @ 1a2b3c4" for a deploy. */
  detail?: string | null;
  created_at: number;
};
export type SetupRunRow = Row;

export function createSetupRuns(db: Db, now: () => number = Date.now) {
  const byId = db.prepare<[string], Row>('SELECT * FROM setup_runs WHERE id = ?');
  const last = db.prepare<[string], Row>(
    "SELECT * FROM setup_runs WHERE table_id = ? AND reason NOT IN ('down', 'deploy') ORDER BY id DESC LIMIT 1",
  );
  const insert = db.prepare(
    `INSERT INTO setup_runs (id, table_id, reason, requested_by, state, exit_code, started_at, ended_at, message_id, detail, created_at)
     VALUES (@id, @table_id, @reason, @requested_by, @state, @exit_code, @started_at, @ended_at, @message_id, @detail, @created_at)`,
  );
  const unfinished = db.prepare<[], { id: string }>(
    "SELECT id FROM setup_runs WHERE state IN ('requested', 'running') ORDER BY id DESC LIMIT 50",
  );
  const update = db.prepare(
    `UPDATE setup_runs SET state = @state, exit_code = @exit_code, started_at = @started_at, ended_at = @ended_at,
       message_id = COALESCE(@message_id, message_id) WHERE id = @id`,
  );
  return {
    get: (id: string) => byId.get(id),
    lastForTable: (tableId: string) => last.get(tableId),
    unfinishedIds: () => unfinished.all().map((r) => r.id),
    insert(r: Omit<Row, 'created_at'>): void {
      insert.run({ detail: null, ...r, created_at: now() });
    },
    update(
      r: Pick<Row, 'id' | 'state' | 'exit_code' | 'started_at' | 'ended_at'> & {
        message_id?: string | null;
      },
    ): void {
      update.run({ message_id: null, ...r });
    },
  };
}
export type SetupRuns = ReturnType<typeof createSetupRuns>;

export function toSetupRun(r: Row): SetupRun {
  return {
    id: r.id,
    tableId: r.table_id,
    reason: r.reason,
    requestedBy: r.requested_by,
    state: r.state,
    exitCode: r.exit_code,
    startedAt: r.started_at,
    endedAt: r.ended_at,
  };
}
