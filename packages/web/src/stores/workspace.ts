import type { SetupStatus, TreeEntry } from '@junto/shared';
import { create } from 'zustand';
import { api } from '../api/client';
import type * as Monaco from 'monaco-editor';
import { loadedMonaco, loadMonaco } from '../lib/monaco-lazy';
import { useApp } from './app';

export type OpenFile =
  | {
      kind: 'text';
      dirty: boolean;
      /** Disk content that differs from unsaved edits (shows the conflict banner). */
      conflict: string | null;
      comparing: boolean;
      revealLine?: number;
    }
  | { kind: 'binary' | 'tooLarge'; size: number }
  | { kind: 'error'; message: string }
  | { kind: 'loading'; revealLine?: number };

export type TableWorkspace = {
  trees: Record<string, TreeEntry[]>;
  expanded: Record<string, true>;
  tabs: string[];
  active: string | null;
  files: Record<string, OpenFile>;
  quickFiles: string[] | null;
  setup: SetupStatus | null;
};

type State = {
  tables: Record<string, TableWorkspace>;
  quickOpen: boolean;
};

type Actions = {
  ensureTable: (tableId: string) => void;
  toggleDir: (tableId: string, path: string) => Promise<void>;
  refreshDir: (tableId: string, path: string) => Promise<void>;
  openFile: (tableId: string, path: string, line?: number) => Promise<void>;
  closeTab: (tableId: string, path: string) => void;
  setActive: (tableId: string, path: string) => void;
  save: (tableId: string, path: string) => Promise<void>;
  resolveConflict: (
    tableId: string,
    path: string,
    action: 'reload' | 'keep' | 'compare' | 'close-compare',
  ) => void;
  onFsChanged: (tableId: string, paths: string[]) => void;
  createEntry: (tableId: string, kind: 'create' | 'mkdir', path: string) => Promise<void>;
  renameEntry: (tableId: string, from: string, to: string) => Promise<void>;
  deleteEntry: (tableId: string, path: string) => Promise<void>;
  setQuickOpen: (open: boolean) => void;
  loadQuickFiles: (tableId: string) => Promise<void>;
  refreshSetup: (tableId: string) => Promise<void>;
  clearRevealLine: (tableId: string, path: string) => void;
};

const emptyTable = (): TableWorkspace => ({
  trees: {},
  expanded: { '': true },
  tabs: [],
  active: null,
  files: {},
  quickFiles: null,
  setup: null,
});

/** Saved alternative-version per model, to tell whether a tab has unsaved changes. */
const saved = new Map<string, number>();

const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const showError = (err: unknown) =>
  useApp.getState().setError(err instanceof Error ? err.message : String(err));

export const useWorkspace = create<State & Actions>()((set, get) => {
  const patchTable = (tableId: string, fn: (r: TableWorkspace) => Partial<TableWorkspace>) =>
    set((s) => {
      const r = s.tables[tableId] ?? emptyTable();
      return { tables: { ...s.tables, [tableId]: { ...r, ...fn(r) } } };
    });
  const patchFile = (tableId: string, path: string, fn: (f: OpenFile | undefined) => OpenFile) =>
    patchTable(tableId, (r) => ({ files: { ...r.files, [path]: fn(r.files[path]) } }));

  /** The open file's editor model, if Monaco has loaded and the model exists. */
  function getModel(tableId: string, path: string): Monaco.editor.ITextModel | null {
    const m = loadedMonaco();
    return m ? m.monaco.editor.getModel(m.modelUri(tableId, path)) : null;
  }

  function getOrCreateModel(
    { monaco, modelUri }: Awaited<ReturnType<typeof loadMonaco>>,
    tableId: string,
    path: string,
    content: string,
  ) {
    const uri = modelUri(tableId, path);
    let model = monaco.editor.getModel(uri);
    if (!model) {
      model = monaco.editor.createModel(content, undefined, uri);
      model.onDidChangeContent(() => {
        const dirty = model!.getAlternativeVersionId() !== saved.get(uri.toString());
        const f = get().tables[tableId]?.files[path];
        if (f?.kind === 'text' && f.dirty !== dirty)
          patchFile(tableId, path, () => ({ ...f, dirty }));
      });
    }
    return model;
  }

  function markSaved(tableId: string, path: string) {
    const model = getModel(tableId, path);
    if (model) saved.set(model.uri.toString(), model.getAlternativeVersionId());
  }

  /** Replace a clean model's content, keeping the undo stack and roughly the cursor. */
  function replaceContent(model: Monaco.editor.ITextModel, text: string) {
    model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null);
  }

  async function refetchOpen(tableId: string, path: string) {
    let r;
    let m;
    try {
      [m, r] = await Promise.all([loadMonaco(), api.file(tableId, path)]);
    } catch (err) {
      if (!get().tables[tableId]?.files[path]) return; // closed meanwhile
      patchFile(tableId, path, () => ({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      }));
      return;
    }
    // Decide with the state as it is NOW: the user may have typed during the request.
    const current = get().tables[tableId]?.files[path];
    if (!current) return; // tab closed meanwhile
    if (r.kind !== 'text') {
      patchFile(tableId, path, () => ({ kind: r.kind, size: r.size }));
      return;
    }
    const uri = m.modelUri(tableId, path);
    const existed = !!m.monaco.editor.getModel(uri);
    const model = getOrCreateModel(m, tableId, path, r.content);
    // Unsaved edits are judged from the model itself, not from a possibly stale flag.
    const dirty = existed && model.getAlternativeVersionId() !== saved.get(uri.toString());
    const revealLine = 'revealLine' in current ? current.revealLine : undefined;
    const base =
      current.kind === 'text'
        ? current
        : { kind: 'text' as const, dirty: false, conflict: null, comparing: false, revealLine };
    if (model.getValue() === r.content) {
      // First load, our own save echoing back, or someone saved the same text.
      markSaved(tableId, path);
      patchFile(tableId, path, () => ({ ...base, dirty: false, conflict: null }));
    } else if (!dirty) {
      replaceContent(model, r.content);
      markSaved(tableId, path);
      patchFile(tableId, path, () => ({ ...base, dirty: false, conflict: null }));
    } else {
      // SPEC F5: "This file changed on disk. Reload / Compare / Keep mine".
      patchFile(tableId, path, () => ({ ...base, dirty: true, conflict: r.content }));
    }
  }

  return {
    tables: {},
    quickOpen: false,

    ensureTable(tableId) {
      if (get().tables[tableId]) return;
      patchTable(tableId, () => emptyTable());
      void get().refreshDir(tableId, '');
      void get().refreshSetup(tableId);
    },

    async toggleDir(tableId, path) {
      const r = get().tables[tableId];
      if (r?.expanded[path]) {
        patchTable(tableId, (x) => {
          const expanded = { ...x.expanded };
          delete expanded[path];
          return { expanded };
        });
        return;
      }
      patchTable(tableId, (x) => ({ expanded: { ...x.expanded, [path]: true } }));
      await get().refreshDir(tableId, path);
    },

    async refreshDir(tableId, path) {
      try {
        const t = await api.tree(tableId, path);
        patchTable(tableId, (r) => ({ trees: { ...r.trees, [path]: t.entries } }));
      } catch {
        // The folder may be gone; drop it from the tree.
        patchTable(tableId, (r) => {
          const trees = { ...r.trees };
          const expanded = { ...r.expanded };
          delete trees[path];
          if (path !== '') delete expanded[path];
          return { trees, expanded };
        });
      }
    },

    async openFile(tableId, path, line) {
      get().ensureTable(tableId);
      const r = get().tables[tableId]!;
      // Expand the folders leading to the file so it's visible in the tree.
      const parts = path.split('/').slice(0, -1);
      for (let i = 1; i <= parts.length; i++) {
        const dir = parts.slice(0, i).join('/');
        if (!get().tables[tableId]?.expanded[dir]) void get().toggleDir(tableId, dir);
      }
      patchTable(tableId, (x) => ({
        tabs: x.tabs.includes(path) ? x.tabs : [...x.tabs, path],
        active: path,
      }));
      const existing = r.files[path];
      if (existing?.kind === 'text') {
        if (line) patchFile(tableId, path, () => ({ ...existing, revealLine: line }));
        return;
      }
      patchFile(tableId, path, () => ({ kind: 'loading', revealLine: line }));
      await refetchOpen(tableId, path);
    },

    closeTab(tableId, path) {
      const f = get().tables[tableId]?.files[path];
      if (f?.kind === 'text' && f.dirty && !confirm(`Discard unsaved changes to ${path}?`)) return;
      const model = getModel(tableId, path);
      if (model) saved.delete(model.uri.toString());
      model?.dispose();
      patchTable(tableId, (r) => {
        const tabs = r.tabs.filter((t) => t !== path);
        const files = { ...r.files };
        delete files[path];
        const idx = r.tabs.indexOf(path);
        const active =
          r.active === path ? (tabs[Math.min(idx, tabs.length - 1)] ?? null) : r.active;
        return { tabs, files, active };
      });
    },

    setActive: (tableId, path) => patchTable(tableId, () => ({ active: path })),

    async save(tableId, path) {
      const model = getModel(tableId, path);
      const f = get().tables[tableId]?.files[path];
      if (!model || f?.kind !== 'text') return;
      const version = model.getAlternativeVersionId();
      try {
        // Last write wins in v1 (SPEC F5): "Keep mine" + save overwrites the disk version.
        await api.putFile(tableId, path, model.getValue());
        saved.set(model.uri.toString(), version);
        const cur = get().tables[tableId]?.files[path];
        if (cur?.kind === 'text') {
          patchFile(tableId, path, () => ({
            ...cur,
            dirty: model.getAlternativeVersionId() !== version,
            conflict: null,
            comparing: false,
          }));
        }
      } catch (err) {
        showError(err);
      }
    },

    resolveConflict(tableId, path, action) {
      const f = get().tables[tableId]?.files[path];
      if (f?.kind !== 'text') return;
      const model = getModel(tableId, path);
      switch (action) {
        case 'reload':
          if (model && f.conflict !== null) {
            replaceContent(model, f.conflict);
            markSaved(tableId, path);
          }
          patchFile(tableId, path, () => ({
            ...f,
            dirty: false,
            conflict: null,
            comparing: false,
          }));
          return;
        case 'keep':
          patchFile(tableId, path, () => ({ ...f, conflict: null, comparing: false }));
          return;
        case 'compare':
          patchFile(tableId, path, () => ({ ...f, comparing: true }));
          return;
        case 'close-compare':
          patchFile(tableId, path, () => ({ ...f, comparing: false }));
          return;
      }
    },

    onFsChanged(tableId, paths) {
      const r = get().tables[tableId];
      if (!r) return;
      const dirs = new Set<string>();
      for (const p of paths) {
        const parent = parentOf(p);
        if (r.expanded[parent] || r.trees[parent]) dirs.add(parent);
        if (r.trees[p]) dirs.add(p);
      }
      for (const d of dirs) void get().refreshDir(tableId, d);
      for (const p of paths) if (r.files[p]) void refetchOpen(tableId, p);
      // Adds/deletes change the quick-open list.
      if (get().quickOpen) void get().loadQuickFiles(tableId);
      else patchTable(tableId, () => ({ quickFiles: null }));
      if (paths.some((p) => p === '.junto/setup.sh' || p === '.junto'))
        void get().refreshSetup(tableId);
    },

    async createEntry(tableId, kind, path) {
      try {
        await api.fsOp(tableId, { op: kind, path });
        await get().refreshDir(tableId, parentOf(path));
        if (kind === 'create') await get().openFile(tableId, path);
      } catch (err) {
        showError(err);
      }
    },

    async renameEntry(tableId, from, to) {
      try {
        await api.fsOp(tableId, { op: 'rename', path: from, to });
        await Promise.all([
          get().refreshDir(tableId, parentOf(from)),
          get().refreshDir(tableId, parentOf(to)),
        ]);
        // Re-point open tabs under the old path.
        for (const t of get().tables[tableId]?.tabs ?? []) {
          if (t === from || t.startsWith(`${from}/`)) {
            const next = to + t.slice(from.length);
            get().closeTab(tableId, t);
            void get().openFile(tableId, next);
          }
        }
      } catch (err) {
        showError(err);
      }
    },

    async deleteEntry(tableId, path) {
      try {
        await api.fsOp(tableId, { op: 'delete', path });
        await get().refreshDir(tableId, parentOf(path));
        for (const t of get().tables[tableId]?.tabs ?? []) {
          if (t === path || t.startsWith(`${path}/`)) {
            const model = getModel(tableId, t);
            if (model) saved.delete(model.uri.toString());
            model?.dispose();
            patchTable(tableId, (r) => {
              const files = { ...r.files };
              delete files[t];
              const tabs = r.tabs.filter((x) => x !== t);
              return { tabs, files, active: r.active === t ? (tabs[0] ?? null) : r.active };
            });
          }
        }
      } catch (err) {
        showError(err);
      }
    },

    setQuickOpen: (quickOpen) => set({ quickOpen }),

    async loadQuickFiles(tableId) {
      try {
        const { files } = await api.files(tableId);
        patchTable(tableId, () => ({ quickFiles: files }));
      } catch (err) {
        showError(err);
      }
    },

    async refreshSetup(tableId) {
      try {
        const setup = await api.setupStatus(tableId);
        patchTable(tableId, () => ({ setup }));
      } catch {
        // not fatal
      }
    },

    clearRevealLine(tableId, path) {
      const f = get().tables[tableId]?.files[path];
      if (f && 'revealLine' in f && f.revealLine !== undefined)
        patchFile(tableId, path, () => ({ ...f, revealLine: undefined }));
    },
  };
});
