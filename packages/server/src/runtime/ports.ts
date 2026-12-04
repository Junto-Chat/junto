import { promises as fs } from 'node:fs';
import path from 'node:path';
import { makeEvent, PortsFile, type Port, type Served } from '@junto/shared';
import { watch, type FSWatcher } from 'chokidar';
import { assertRuntimeDir } from '../fs/safe-path';
import { readUntrusted } from '../fs/untrusted';
import type { Services } from '../services';

/**
 * The workspace's listening ports (SPEC F8): /workspace/.junto-runtime/ports.json, written by the
 * AI-controlled container, read here as untrusted display data (symlink-safe, ≤ 64 KB, Zod).
 */
export interface PortsService {
  get(): State;
  load(): Promise<void>;
  start(poll: boolean): Promise<void>;
  stop(): Promise<void> | undefined;
}

/** Listening ports plus what `tailscale serve` exposes (both untrusted display data). */
type State = { ts: number | null; ports: Port[]; served: Served[] };

export function createPortsService(svc: Services): PortsService {
  let current: State = { ts: null, ports: [], served: [] };
  let watcher: FSWatcher | undefined;
  let warned = false;

  async function load(): Promise<void> {
    let next: State = { ts: null, ports: [], served: [] };
    try {
      const dir = await assertRuntimeDir(svc.config.workspaceDir);
      const raw = await readUntrusted(dir, 'ports.json', 64 * 1024);
      if (raw) {
        const parsed = PortsFile.safeParse(JSON.parse(raw));
        if (parsed.success) next = { ...parsed.data, served: parsed.data.served ?? [] };
        else if (!warned) {
          warned = true;
          svc.log?.('ports.json is invalid; showing no ports');
        }
      }
    } catch {
      // no runtime folder (dev) or unreadable: no ports
    }
    const changed =
      JSON.stringify([next.ports, next.served]) !== JSON.stringify([current.ports, current.served]);
    current = next;
    if (changed)
      svc.hub.broadcast(makeEvent('ports.updated', { ts: current.ts, ports: current.ports }));
  }

  return {
    get: () => current,
    load,
    async start(poll: boolean): Promise<void> {
      const wsReal = await fs.realpath(svc.config.workspaceDir).catch(() => null);
      if (!wsReal) return;
      await load();
      watcher = watch(path.join(wsReal, '.junto-runtime'), {
        depth: 0,
        followSymlinks: false,
        usePolling: poll,
        interval: 2000,
        ignoreInitial: true,
      });
      watcher.on('all', (_e, p) => {
        if (path.basename(p) === 'ports.json') void load();
      });
    },
    stop: () => watcher?.close(),
  };
}
