import type { GitDiff, SnapshotFile } from '@junto/shared';
import { DiffEditor } from '../ui/lazy-monaco';
import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { useApp } from '../../stores/app';
import { useMonacoTheme } from '../../lib/theme';
import { X } from 'lucide-react';
import { Button } from '../ui/button';

const STATUS: Record<SnapshotFile['status'], string> = {
  A: 'added',
  M: 'modified',
  D: 'deleted',
  R: 'renamed',
  T: 'changed type',
};
const colour = (s: SnapshotFile['status']) =>
  s === 'A'
    ? 'text-success'
    : s === 'D'
      ? 'text-destructive'
      : s === 'R'
        ? 'text-info'
        : 'text-warning';

/**
 * The snapshot diff view for one change-feed message (SPEC F7): files on the left, a read-only
 * diff on the right, and "Restore this file to before this change". A merged message covers a
 * range of snapshots: `from` (first) .. `sid` (last), G18.
 */
export function ChangeFeedView({
  tableId,
  sid,
  from,
  onClose,
}: {
  tableId: string;
  sid: string;
  from?: string;
  onClose: () => void;
}) {
  const monacoTheme = useMonacoTheme();
  const [files, setFiles] = useState<SnapshotFile[] | null>(null);
  const [gone, setGone] = useState(false);
  const [active, setActive] = useState<SnapshotFile | null>(null);
  // Keyed by path, so switching files shows "Loading…" without resetting state in an effect.
  const [loaded, setLoaded] = useState<{ path: string; diff: GitDiff } | null>(null);
  const [restoring, setRestoring] = useState(false);

  useEffect(() => {
    api
      .snapshotFiles(tableId, sid, from)
      .then((r) => {
        setFiles(r.files);
        setActive(r.files[0] ?? null);
      })
      .catch(() => setGone(true));
  }, [tableId, sid, from]);

  useEffect(() => {
    if (!active) return;
    const path = active.path;
    api
      .snapshotFileDiff(tableId, sid, path, from)
      .then((diff) => setLoaded({ path, diff }))
      .catch(() => setLoaded({ path, diff: { kind: 'binary' } }));
  }, [tableId, sid, from, active]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const diff = loaded && active && loaded.path === active.path ? loaded.diff : null;

  const restore = () => {
    if (!active) return;
    const question =
      active.status === 'A'
        ? `${active.path} didn't exist before this change. Restoring will delete it. Continue?`
        : `Restore ${active.path} to how it was before this change?`;
    if (!confirm(question)) return;
    setRestoring(true);
    // A rename is undone by removing the new path and bringing back the old one.
    const paths =
      active.status === 'R' && active.oldPath ? [active.path, active.oldPath] : [active.path];
    paths
      .reduce<Promise<unknown>>(
        (p, path) => p.then(() => api.restoreFile(tableId, sid, path, from)),
        Promise.resolve(),
      )
      .then(() => onClose())
      .catch((err: unknown) =>
        useApp.getState().setError(err instanceof Error ? err.message : String(err)),
      )
      .finally(() => setRestoring(false));
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
      onClick={onClose}
    >
      <div
        className="flex h-[80vh] w-[min(1100px,95vw)] flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-lg"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Workspace changes"
      >
        <header className="flex items-center gap-2 border-b border-border px-4 py-2 text-sm">
          <span className="font-heading text-lg font-bold">Workspace changed</span>
          {files && (
            <span className="text-muted-foreground">
              {files.length} file{files.length === 1 ? '' : 's'}
            </span>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            className="ml-auto text-muted-foreground"
            onClick={onClose}
            aria-label="Close"
          >
            <X />
          </Button>
        </header>
        {gone ? (
          <div className="p-6 text-sm text-muted-foreground">
            This change is no longer available (snapshots are kept for a limited time).
          </div>
        ) : (
          <div className="flex min-h-0 flex-1">
            <ul className="w-64 shrink-0 overflow-y-auto border-r border-border py-1 text-sm">
              {files === null && <li className="px-3 py-1 text-muted-foreground">Loading…</li>}
              {files?.map((f) => (
                <li key={f.path}>
                  <button
                    onClick={() => setActive(f)}
                    className={`flex w-full items-center gap-2 px-3 py-1 text-left hover:bg-accent/60 ${active?.path === f.path ? 'bg-accent' : ''}`}
                    title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}
                  >
                    <span className={`w-3 font-mono text-xs ${colour(f.status)}`}>{f.status}</span>
                    <span className="min-w-0 flex-1 truncate">{f.path}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      <span className="text-success">+{f.insertions}</span>{' '}
                      <span className="text-destructive">−{f.deletions}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="flex min-w-0 flex-1 flex-col">
              {active && (
                <div className="flex items-center gap-2 border-b border-border px-3 py-1.5 text-xs">
                  <span className="truncate text-foreground">{active.path}</span>
                  <span className="text-muted-foreground">{STATUS[active.status]}</span>
                  <button
                    onClick={restore}
                    disabled={restoring}
                    className="ml-auto rounded border border-border px-2 py-0.5 hover:bg-accent disabled:opacity-50"
                  >
                    {restoring ? 'Restoring…' : 'Restore this file to before this change'}
                  </button>
                </div>
              )}
              <div className="min-h-0 flex-1">
                {active && !diff && (
                  <div className="p-4 text-sm text-muted-foreground">Loading…</div>
                )}
                {diff?.kind === 'binary' && (
                  <div className="p-4 text-sm text-muted-foreground">
                    Binary file: no text diff.
                  </div>
                )}
                {diff?.kind === 'tooLarge' && (
                  <div className="p-4 text-sm text-muted-foreground">Too large to diff here.</div>
                )}
                {diff?.kind === 'text' && active && (
                  <DiffEditor
                    theme={monacoTheme}
                    original={diff.original}
                    modified={diff.modified}
                    originalModelPath={`snap://${sid}/before/${active.path}`}
                    modifiedModelPath={`snap://${sid}/after/${active.path}`}
                    options={{
                      readOnly: true,
                      originalEditable: false,
                      minimap: { enabled: false },
                      fontSize: 13,
                      automaticLayout: true,
                    }}
                  />
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
