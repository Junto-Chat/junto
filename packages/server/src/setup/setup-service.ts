import { promises as fs } from 'node:fs';
import path from 'node:path';
import { makeEvent, newId, RunnerStatus, type SetupMeta, type SetupState } from '@junto/shared';
import { watch, type FSWatcher } from 'chokidar';
import stripAnsi from 'strip-ansi';
import type { TableRow } from '../db/tables';
import { toSetupRun, type SetupRunRow } from '../db/setup-runs';
import {
  assertOpenedInside,
  assertTableRoot,
  assertRuntimeDir,
  O,
  resolveInside,
} from '../fs/safe-path';
import { readTailSafe, readUntrusted } from '../fs/untrusted';
import { conflict } from '../http-errors';
import type { Services } from '../services';

const MAX_STATUS_BYTES = 4 * 1024;
const OUTPUT_TAIL_BYTES = 64 * 1024;
const RUN_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const RESCAN_MS = 10_000;
/** Old container-start runs found at boot aren't announced again. */
const ANNOUNCE_WINDOW_MS = 24 * 60 * 60 * 1000;

type Reason = SetupRunRow['reason'];
/** ADR 0040: what a deploy run checks out and runs. */
export type DeployJob = { commit: string; branch: string; script: string; detail: string };

/** Plain text only: no ANSI, no control characters except newline and tab. */
// Intentional: this regex exists to remove control characters from untrusted output.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = new RegExp('[\\u0000-\\u0008\\u000b-\\u001f\\u007f]', 'g');

export function cleanOutput(text: string): string {
  return stripAnsi(text)
    .replace(/\r(?!\n)/g, '\n')
    .replace(CONTROL_CHARS, '');
}

function describe(
  state: SetupState,
  run: { startedAt: number | null; endedAt: number | null; exitCode: number | null },
  who: string | null,
  reason: Reason,
  detail: string | null = null,
): string {
  if (reason === 'deploy') {
    // ADR 0040: the table's deploy script.
    const what = detail ? ` ${detail}` : '';
    switch (state) {
      case 'requested':
        return `🚀 Deploy${what} requested${who ? ` by ${who}` : ''}…`;
      case 'running':
        return `🚀 Deploying${what}…`;
      case 'succeeded': {
        const secs =
          run.startedAt && run.endedAt
            ? Math.max(1, Math.round((run.endedAt - run.startedAt) / 1000))
            : null;
        return `✅ Deployed${what}${secs ? ` in ${secs} s` : ''}`;
      }
      case 'failed':
        return `❌ Deploy${what} failed${run.exitCode !== null && run.exitCode !== undefined ? ` (exit ${run.exitCode})` : ''}`;
    }
  }
  if (reason === 'down') {
    // ADR 0038: stopping the services setup started.
    switch (state) {
      case 'requested':
        return `⏳ Stopping this table's services${who ? ` (asked by ${who})` : ''}…`;
      case 'running':
        return "⏳ Stopping this table's services…";
      case 'succeeded':
        return "⏹ This table's services are stopped";
      case 'failed':
        return `❌ Stopping services failed${run.exitCode !== null && run.exitCode !== undefined ? ` (exit ${run.exitCode})` : ''}`;
    }
  }
  switch (state) {
    case 'requested':
      return `⏳ Setup requested${who ? ` by ${who}` : ''}…`;
    case 'running':
      return '⏳ Setup running…';
    case 'succeeded': {
      const secs =
        run.startedAt && run.endedAt
          ? Math.max(1, Math.round((run.endedAt - run.startedAt) / 1000))
          : null;
      return `✅ Setup succeeded${secs ? ` in ${secs} s` : ''}`;
    }
    case 'failed':
      return `❌ Setup failed${run.exitCode !== null && run.exitCode !== undefined ? ` (exit ${run.exitCode})` : ''}`;
  }
}

/**
 * The app side of the setup mailbox (ADR 0008). The app never executes workspace code: it writes
 * a request file and reads the runner's results back as untrusted data.
 */
export interface SetupService {
  hasScript(table: TableRow): Promise<boolean>;
  request(
    table: TableRow,
    reason: Reason,
    userId: string | null,
    job?: DeployJob,
  ): Promise<SetupRunRow>;
  status(
    table: TableRow,
  ): Promise<{ hasScript: boolean; lastRun: ReturnType<typeof toSetupRun> | null }>;
  /** ADR 0038: tell the runner which tables run setup by themselves on container start. */
  writeAutoList(): Promise<void>;
  start(poll: boolean): Promise<void>;
  processRun(id: string, initial: boolean): Promise<void>;
  stop(): Promise<void>;
}

export function createSetupService(svc: Services): SetupService {
  const { workspaceDir } = svc.config;
  let watcher: FSWatcher | undefined;
  let rescan: NodeJS.Timeout | undefined;
  const pending = new Map<string, NodeJS.Timeout>();

  /** Create .junto-runtime/setup/{requests,runs} if missing (dev; the workspace entrypoint does it in prod). */
  async function runtimeDirs(): Promise<{ requests: string; runs: string }> {
    const wsReal = await fs.realpath(workspaceDir);
    for (const rel of [
      '.junto-runtime',
      '.junto-runtime/setup',
      '.junto-runtime/setup/requests',
      '.junto-runtime/setup/runs',
    ]) {
      await fs.mkdir(path.join(wsReal, rel)).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'EEXIST') throw e;
      });
    }
    return {
      requests: await assertRuntimeDir(workspaceDir, 'setup', 'requests'),
      runs: await assertRuntimeDir(workspaceDir, 'setup', 'runs'),
    };
  }

  async function hasScript(table: TableRow): Promise<boolean> {
    try {
      const root = await assertTableRoot(workspaceDir, table.slug);
      const p = await resolveInside(root, '.junto/setup.sh');
      return (await fs.lstat(p)).isFile();
    } catch {
      return false;
    }
  }

  function upsertMessage(row: SetupRunRow, meta: SetupMeta, who: string | null): string {
    const body = describe(
      meta.state,
      { startedAt: row.started_at, endedAt: row.ended_at, exitCode: row.exit_code },
      who,
      row.reason,
      row.detail ?? null,
    );
    if (row.message_id) {
      const message = svc.messages.setContent(row.message_id, body, { setup: meta });
      if (message) {
        svc.hub.broadcast(makeEvent('message.updated', { message }, row.table_id));
        return message.id;
      }
    }
    const message = svc.messages.create({
      tableId: row.table_id,
      kind: 'system',
      body,
      meta: { setup: meta },
    });
    svc.hub.broadcast(makeEvent('message.created', { message }, row.table_id));
    return message.id;
  }

  /** Read one run's status + output tail (UNTRUSTED) and reflect it in the DB and the table. */
  async function processRun(id: string, initial: boolean): Promise<void> {
    if (!RUN_ID.test(id)) return;
    const { runs } = await runtimeDirs();
    const raw = await readUntrusted(runs, `${id}/status.json`, MAX_STATUS_BYTES);
    if (raw === null) return;
    let status: RunnerStatus;
    try {
      const parsed = RunnerStatus.safeParse(JSON.parse(raw));
      if (!parsed.success || parsed.data.id !== id) return;
      status = parsed.data;
    } catch {
      return;
    }
    const table = svc.tables.getBySlug(status.table);
    if (!table) return;
    let row = svc.setupRuns.get(id);
    if (row && row.table_id !== table.id) return; // a forged status can't move a run to another table
    if (!row) {
      if (initial && status.endedAt && svc.now() - status.endedAt > ANNOUNCE_WINDOW_MS) return;
      const requester =
        status.requestedBy && svc.users.get(status.requestedBy) ? status.requestedBy : null;
      svc.setupRuns.insert({
        id,
        table_id: table.id,
        reason: status.reason,
        requested_by: requester,
        state: status.state,
        exit_code: status.exitCode ?? null,
        started_at: status.startedAt,
        ended_at: status.endedAt ?? null,
        message_id: null,
      });
    } else if (
      row.state === status.state &&
      (row.state === 'succeeded' || row.state === 'failed')
    ) {
      return; // already final and shown
    }
    svc.setupRuns.update({
      id,
      state: status.state,
      exit_code: status.exitCode ?? null,
      started_at: status.startedAt,
      ended_at: status.endedAt ?? null,
    });
    row = svc.setupRuns.get(id)!;
    const tail = await readTailSafe(runs, `${id}/output.log`, OUTPUT_TAIL_BYTES);
    const meta: SetupMeta = {
      runId: id,
      state: status.state,
      exitCode: status.exitCode ?? null,
      output:
        cleanOutput(tail?.text ?? '') + (status.error ? `\n[${cleanOutput(status.error)}]` : ''),
      outputTruncated: tail?.truncated ?? false,
    };
    const messageId = upsertMessage(row, meta, null);
    svc.setupRuns.update({
      id,
      state: status.state,
      exit_code: row.exit_code,
      started_at: row.started_at,
      ended_at: row.ended_at,
      message_id: messageId,
    });
    if (status.state === 'succeeded' || status.state === 'failed')
      svc.broker.onScriptDeployEnded(id, status.state === 'succeeded', row.exit_code);
  }

  const schedule = (id: string, initial: boolean) => {
    clearTimeout(pending.get(id));
    pending.set(
      id,
      setTimeout(() => {
        pending.delete(id);
        processRun(id, initial).catch(() => {});
      }, 300),
    );
  };

  return {
    hasScript,

    /** Drop a request into the mailbox and announce it in the table. */
    async request(
      table: TableRow,
      reason: Reason,
      userId: string | null,
      job?: DeployJob,
    ): Promise<SetupRunRow> {
      if (table.repo_status !== 'ready') throw conflict(`repo is ${table.repo_status}`);
      // `down` stops what setup started, so it works even if the script has since been removed. A
      // deploy runs its own script from the commit.
      if (reason !== 'down' && reason !== 'deploy' && !(await hasScript(table)))
        throw conflict('This repo has no .junto/setup.sh yet.');
      const { requests } = await runtimeDirs();
      const id = newId();
      const tmp = path.join(requests, `.tmp-${id}`);
      const fh = await fs.open(tmp, O.O_WRONLY | O.O_CREAT | O.O_EXCL | O.O_NOFOLLOW, 0o644);
      try {
        await assertOpenedInside(fh, requests);
        const deploy = job ? { commit: job.commit, branch: job.branch, script: job.script } : {};
        await fh.writeFile(
          JSON.stringify({ id, table: table.slug, reason, requestedBy: userId, ...deploy }),
        );
      } finally {
        await fh.close().catch(() => {});
      }
      await fs.rename(tmp, path.join(requests, `${id}.json`));
      svc.setupRuns.insert({
        id,
        table_id: table.id,
        reason,
        requested_by: userId,
        state: 'requested',
        exit_code: null,
        started_at: null,
        ended_at: null,
        message_id: null,
        detail: job?.detail ?? null,
      });
      const row = svc.setupRuns.get(id)!;
      const who = userId ? (svc.users.get(userId)?.display_name ?? null) : null;
      const messageId = upsertMessage(
        row,
        { runId: id, state: 'requested', exitCode: null, output: '', outputTruncated: false },
        who,
      );
      svc.setupRuns.update({
        id,
        state: 'requested',
        exit_code: null,
        started_at: null,
        ended_at: null,
        message_id: messageId,
      });
      return svc.setupRuns.get(id)!;
    },

    async writeAutoList() {
      await runtimeDirs();
      const dir = await assertRuntimeDir(workspaceDir, 'setup');
      const tables = svc.tables
        .active()
        .filter((t) => t.auto_setup === 1)
        .map((t) => t.slug);
      const id = newId();
      const tmp = path.join(dir, `.tmp-${id}`);
      const fh = await fs.open(tmp, O.O_WRONLY | O.O_CREAT | O.O_EXCL | O.O_NOFOLLOW, 0o644);
      try {
        await assertOpenedInside(fh, dir);
        await fh.writeFile(JSON.stringify({ tables }));
      } finally {
        await fh.close().catch(() => {});
      }
      await fs.rename(tmp, path.join(dir, 'auto.json'));
    },

    async status(table: TableRow) {
      const last = svc.setupRuns.lastForTable(table.id);
      return { hasScript: await hasScript(table), lastRun: last ? toSetupRun(last) : null };
    },

    /** Watch runs/ for status changes (runs the runner started itself show up here too). */
    async start(poll: boolean): Promise<void> {
      const { runs } = await runtimeDirs();
      await this.writeAutoList();
      watcher = watch(runs, {
        depth: 2,
        followSymlinks: false,
        usePolling: poll,
        interval: 1000,
        ignoreInitial: false,
      });
      watcher.on('all', (event, p) => {
        const rel = path.relative(runs, p).split(path.sep);
        // A new run folder: its status.json may be written before chokidar watches the folder,
        // so process the run when the folder appears too (the read happens 300 ms later).
        if (rel.length === 1 && event === 'addDir') schedule(rel[0]!, false);
        if (rel.length === 2 && (rel[1] === 'status.json' || rel[1] === 'output.log'))
          schedule(rel[0]!, false);
      });
      // Safety net for missed events: re-read runs that aren't finished yet.
      rescan = setInterval(() => {
        for (const id of svc.setupRuns.unfinishedIds()) schedule(id, false);
      }, RESCAN_MS);
      rescan.unref();
      await new Promise<void>((resolve) => watcher!.once('ready', () => resolve()));
      // Initial scan: reflect runs that happened while the app was down.
      for (const id of await fs.readdir(runs).catch(() => [])) schedule(id, true);
    },

    /** For tests: process a run now. */
    processRun,

    async stop(): Promise<void> {
      clearInterval(rescan);
      for (const t of pending.values()) clearTimeout(t);
      pending.clear();
      await watcher?.close();
    },
  };
}
