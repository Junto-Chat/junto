import { newId, type ApprovalState } from '@junto/shared';
import type { Db } from './index';

/** ADR 0028: approval cards and per-table deploy hooks. */
export type ApprovalRow = {
  id: string;
  table_id: string;
  kind: 'push' | 'deploy';
  owner_id: string;
  run_id: string | null;
  branch: string | null;
  state: ApprovalState;
  message_id: string | null;
  created_at: number;
  decided_at: number | null;
  /** ADR 0059: the script deploy it started, until that ends. */
  setup_run_id: string | null;
};

export type DeployHookRow = {
  table_id: string;
  url_enc: Buffer;
  insecure: number;
  updated_by: string;
  updated_at: number;
};

export function createBrokerDb(db: Db, now: () => number = Date.now) {
  const byId = db.prepare<[string], ApprovalRow>('SELECT * FROM approvals WHERE id = ?');
  const insert = db.prepare(
    `INSERT INTO approvals (id, table_id, kind, owner_id, run_id, branch, state, message_id, created_at, decided_at)
     VALUES (@id, @table_id, @kind, @owner_id, @run_id, @branch, @state, @message_id, @created_at, NULL)`,
  );
  const setMessage = db.prepare('UPDATE approvals SET message_id = ? WHERE id = ?');
  // Only moves forward from the expected state, so two clicks can't both run the push.
  const transition = db.prepare(
    'UPDATE approvals SET state = @to, decided_at = COALESCE(decided_at, @now) WHERE id = @id AND state = @from',
  );
  const linkSetupRun = db.prepare('UPDATE approvals SET setup_run_id = ? WHERE id = ?');
  const takeSetupRun = db.prepare<[string], ApprovalRow>(
    'UPDATE approvals SET setup_run_id = NULL WHERE setup_run_id = ? RETURNING *',
  );
  const hook = db.prepare<[string], DeployHookRow>(
    'SELECT * FROM table_deploy_hooks WHERE table_id = ?',
  );
  const upsertHook = db.prepare(
    `INSERT INTO table_deploy_hooks (table_id, url_enc, insecure, updated_by, updated_at)
     VALUES (@table_id, @url_enc, @insecure, @updated_by, @now)
     ON CONFLICT(table_id) DO UPDATE SET url_enc = excluded.url_enc, insecure = excluded.insecure,
       updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
  );
  const removeHook = db.prepare('DELETE FROM table_deploy_hooks WHERE table_id = ?');
  const activePush = db.prepare<[string], ApprovalRow>(
    "SELECT * FROM approvals WHERE table_id = ? AND kind = 'push' AND state IN ('pending', 'running') LIMIT 1",
  );
  const queued = db.prepare<[string], ApprovalRow>(
    "SELECT * FROM approvals WHERE table_id = ? AND state = 'queued' ORDER BY created_at",
  );
  const decidedSince = db.prepare<[string, number], ApprovalRow>(
    `SELECT * FROM approvals WHERE table_id = ? AND decided_at > ? AND message_id IS NOT NULL
       AND state IN ('declined', 'done', 'failed') ORDER BY decided_at`,
  );

  return {
    approval: (id: string) => byId.get(id),
    createApproval(
      a: Omit<
        ApprovalRow,
        'id' | 'state' | 'message_id' | 'created_at' | 'decided_at' | 'setup_run_id'
      >,
      state: 'pending' | 'queued' = 'pending',
    ) {
      const row: ApprovalRow = {
        ...a,
        id: newId(),
        state,
        message_id: null,
        created_at: now(),
        decided_at: null,
        setup_run_id: null,
      };
      insert.run(row);
      return row;
    },
    setApprovalMessage: (id: string, messageId: string) => void setMessage.run(messageId, id),
    linkSetupRun: (id: string, setupRunId: string) => void linkSetupRun.run(setupRunId, id),
    /** The approval behind a script deploy that ended. Unlinks it, so it's reported once. */
    takeSetupRun: (setupRunId: string) => takeSetupRun.get(setupRunId),
    /** Compare-and-set; false if the approval wasn't in `from` (already decided, or a double click). */
    transition: (id: string, from: ApprovalState, to: ApprovalState) =>
      transition.run({ id, from, to, now: now() }).changes === 1,
    deployHook: (tableId: string) => hook.get(tableId),
    setDeployHook(tableId: string, urlEnc: Buffer, insecure: boolean, userId: string): void {
      upsertHook.run({
        table_id: tableId,
        url_enc: urlEnc,
        insecure: insecure ? 1 : 0,
        updated_by: userId,
        now: now(),
      });
    },
    removeDeployHook: (tableId: string) => void removeHook.run(tableId),
    /** A push to the default branch that's waiting for approval or running. */
    activePushFor: (tableId: string) => activePush.get(tableId),
    queuedFor: (tableId: string) => queued.all(tableId),
    /** Cards that got an outcome after `since` (so the AI hears how its requests ended). */
    decidedSince: (tableId: string, since: number) => decidedSince.all(tableId, since),
  };
}
export type BrokerDb = ReturnType<typeof createBrokerDb>;
