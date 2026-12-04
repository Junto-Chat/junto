import { makeEvent } from '@junto/shared';
import type { TableRow } from '../db/tables';
import { assertTableRoot } from '../fs/safe-path';
import type { Services } from '../services';
import { postSystem } from './repo-service';

/** A table's repo became ready (init/clone finished, or server boot): watch it, check config. */
export async function tableReady(
  svc: Services,
  table: TableRow,
  opts: { boot?: boolean } = {},
): Promise<void> {
  const root = await assertTableRoot(svc.config.workspaceDir, table.slug);
  if (svc.watchEnabled && !table.archived) await svc.watchers.start(table.id, root);
  // A silent baseline, so the first real change has a "before" and a fresh clone doesn't post
  // "500 files changed" (ADR 0012).
  if (!opts.boot || !(await svc.snap.hasShadow(table.id))) {
    await svc.snap.scheduler.exclusive(table.id, () => svc.snap.take(table, { silent: true }));
  }
  if (opts.boot) return;
  if (await svc.repos.needsDocker(root)) {
    postSystem(
      svc,
      table.id,
      "⚠️ This project needs Docker (`docker: required` in `.junto/config.yaml`), which isn't available in this workspace yet.",
    );
  }
  // SPEC F11: a repo that already has a setup script runs it when the table is created, if the
  // table runs setup by itself (ADR 0038, off by default).
  if (table.auto_setup === 1 && (await svc.setup.hasScript(table))) {
    await svc.setup.request(table, 'table-created', table.created_by).catch((e: unknown) => {
      postSystem(
        svc,
        table.id,
        `Couldn't request setup: ${e instanceof Error ? e.message : String(e)}`,
      );
    });
  }
}

/** Forward watcher batches to browsers. M4/M5 subscribe to the same emitter. */
export function wireWatchers(svc: Services): void {
  svc.watchers.on('change', ({ tableId, paths }) => {
    svc.hub.broadcast(makeEvent('fs.changed', { tableId, paths }, tableId));
    svc.snap.scheduler.onChange(tableId);
  });
  svc.watchers.on('git', ({ tableId }) => {
    svc.hub.broadcast(makeEvent('git.changed', { tableId }, tableId));
  });
}

/** On boot: watch every active table whose repo is ready and whose folder is sound. */
export async function startAllWatchers(
  svc: Services,
  log: (msg: string, err?: unknown) => void,
): Promise<void> {
  for (const table of svc.tables.active()) {
    if (table.repo_status === 'cloning') {
      // The server restarted mid-clone: the clone process is gone.
      svc.tables.setRepoStatus(table.id, 'error');
      postSystem(svc, table.id, 'Clone interrupted by a server restart. Create the table again.');
      continue;
    }
    if (table.repo_status !== 'ready') continue;
    await tableReady(svc, table, { boot: true }).catch((e: unknown) =>
      log(`not watching table ${table.slug}`, e),
    );
  }
}
