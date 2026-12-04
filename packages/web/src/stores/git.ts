import type { GitBranches, GitCommitInfo, GitDiff, GitHubStatus, GitStatus } from '@junto/shared';
import { create } from 'zustand';
import { api } from '../api/client';
import { useApp } from './app';

export type DiffTarget =
  | { kind: 'working' | 'staged'; path: string }
  | { kind: 'commit'; sha: string; path: string; from?: string };

type TableGit = {
  status: GitStatus | null;
  branches: GitBranches | null;
  log: GitCommitInfo[] | null;
  error: string | null;
  busy: string | null;
  diff: { target: DiffTarget; result: GitDiff | null } | null;
  openCommit: { sha: string; files: { status: string; path: string; origPath?: string }[] } | null;
  notice: string | null;
};

type State = {
  tables: Record<string, TableGit>;
  github: GitHubStatus | null;
};

type Actions = {
  refresh: (tableId: string) => Promise<void>;
  refreshGitHub: () => Promise<void>;
  run: (tableId: string, label: string, fn: () => Promise<unknown>) => Promise<boolean>;
  showDiff: (tableId: string, target: DiffTarget) => Promise<void>;
  closeDiff: (tableId: string) => void;
  openCommit: (tableId: string, sha: string | null) => Promise<void>;
  setNotice: (tableId: string, notice: string | null) => void;
};

const empty = (): TableGit => ({
  status: null,
  branches: null,
  log: null,
  error: null,
  busy: null,
  diff: null,
  openCommit: null,
  notice: null,
});
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export const useGit = create<State & Actions>()((set, get) => {
  const patch = (tableId: string, p: Partial<TableGit>) =>
    set((s) => ({
      tables: { ...s.tables, [tableId]: { ...(s.tables[tableId] ?? empty()), ...p } },
    }));
  const inflight = new Map<string, Promise<void>>();

  return {
    tables: {},
    github: null,

    refresh(tableId) {
      // Coalesce bursts of git.changed / fs.changed into one round of requests.
      const running = inflight.get(tableId);
      if (running) return running;
      const p = (async () => {
        try {
          const [status, branches, log] = await Promise.all([
            api.gitStatus(tableId),
            api.gitBranches(tableId),
            api.gitLog(tableId),
          ]);
          patch(tableId, { status, branches, log: log.commits, error: null });
          const d = get().tables[tableId]?.diff;
          if (d && d.target.kind !== 'commit') void get().showDiff(tableId, d.target);
        } catch (err) {
          patch(tableId, { error: message(err) });
        } finally {
          inflight.delete(tableId);
        }
      })();
      inflight.set(tableId, p);
      return p;
    },

    async refreshGitHub() {
      try {
        set({ github: await api.github() });
      } catch {
        // not fatal
      }
    },

    async run(tableId, label, fn) {
      patch(tableId, { busy: label, notice: null });
      try {
        const r = await fn();
        if (r && typeof r === 'object' && 'message' in r && typeof r.message === 'string')
          patch(tableId, { notice: r.message });
        await get().refresh(tableId);
        return true;
      } catch (err) {
        useApp.getState().setError(message(err));
        if (/Reconnect GitHub/.test(message(err))) void get().refreshGitHub();
        return false;
      } finally {
        patch(tableId, { busy: null });
      }
    },

    async showDiff(tableId, target) {
      patch(tableId, { diff: { target, result: get().tables[tableId]?.diff?.result ?? null } });
      try {
        const result =
          target.kind === 'commit'
            ? await api.gitCommitDiff(tableId, target.sha, target.path, target.from)
            : await api.gitDiff(tableId, target.path, target.kind === 'staged');
        patch(tableId, { diff: { target, result } });
      } catch (err) {
        patch(tableId, { diff: null });
        useApp.getState().setError(message(err));
      }
    },

    closeDiff: (tableId) => patch(tableId, { diff: null }),

    async openCommit(tableId, sha) {
      if (!sha) {
        patch(tableId, { openCommit: null });
        return;
      }
      try {
        const { files } = await api.gitCommitFiles(tableId, sha);
        patch(tableId, { openCommit: { sha, files } });
      } catch (err) {
        useApp.getState().setError(message(err));
      }
    },

    setNotice: (tableId, notice) => patch(tableId, { notice }),
  };
});
