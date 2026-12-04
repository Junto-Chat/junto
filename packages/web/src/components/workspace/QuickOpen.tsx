import fuzzysort from 'fuzzysort';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useWorkspace } from '../../stores/workspace';

export function QuickOpen({ tableId }: { tableId: string }) {
  const open = useWorkspace((s) => s.quickOpen);
  // Mounted fresh each time it opens, so the query starts empty.
  return open ? <QuickOpenDialog tableId={tableId} /> : null;
}

function QuickOpenDialog({ tableId }: { tableId: string }) {
  const files = useWorkspace((s) => s.tables[tableId]?.quickFiles ?? null);
  const { setQuickOpen, loadQuickFiles, openFile } = useWorkspace.getState();
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const [pendingEnter, setPendingEnter] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (useWorkspace.getState().tables[tableId]?.quickFiles == null) void loadQuickFiles(tableId);
    input.current?.focus();
  }, [tableId, loadQuickFiles]);

  const results = useMemo(() => {
    if (!files) return [];
    if (!q) return files.slice(0, 50);
    return fuzzysort.go(q, files, { limit: 50 }).map((r) => r.target);
  }, [files, q]);

  if (pendingEnter && files !== null) {
    setPendingEnter(false);
    if (results[0]) {
      const first = results[0];
      queueMicrotask(() => {
        setQuickOpen(false);
        void openFile(tableId, first);
      });
    }
  }

  const choose = (path: string | undefined) => {
    if (!path) return;
    setQuickOpen(false);
    void openFile(tableId, path);
  };
  return (
    <div
      className="fixed inset-0 z-50 flex justify-center bg-black/40 pt-24"
      onClick={() => setQuickOpen(false)}
    >
      <div
        className="h-fit w-[36rem] max-w-[90vw] overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <input
          ref={input}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setQuickOpen(false);
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((a) => Math.min(a + 1, results.length - 1));
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            }
            if (e.key === 'Enter') {
              // Enter before the file list arrived: pick the top match once it does.
              if (files === null) setPendingEnter(true);
              else choose(results[active]);
            }
          }}
          placeholder="Go to file…"
          aria-label="Go to file"
          className="w-full border-b border-border bg-transparent px-4 py-2.5 text-sm outline-none"
        />
        <ul className="max-h-80 overflow-y-auto py-1" role="listbox">
          {files === null && (
            <li className="px-4 py-2 text-sm text-muted-foreground">Loading files…</li>
          )}
          {files !== null && results.length === 0 && (
            <li className="px-4 py-2 text-sm text-muted-foreground">No matching files.</li>
          )}
          {results.map((path, i) => (
            <li key={path} role="option" aria-selected={i === active}>
              <button
                onMouseEnter={() => setActive(i)}
                onClick={() => choose(path)}
                className={`w-full truncate px-4 py-1 text-left text-sm ${i === active ? 'bg-accent text-foreground' : 'text-foreground'}`}
              >
                <span>{path.slice(path.lastIndexOf('/') + 1)}</span>
                <span className="ml-2 text-xs text-muted-foreground">
                  {path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
