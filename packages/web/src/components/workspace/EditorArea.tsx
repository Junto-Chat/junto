import type { OnMount } from '@monaco-editor/react';
import type * as Monaco from 'monaco-editor';
import { useEffect, useRef } from 'react';
import { loadedMonaco } from '../../lib/monaco-lazy';
import { DiffEditor, Editor } from '../ui/lazy-monaco';
import { useWorkspace, type OpenFile } from '../../stores/workspace';
import { useMonacoTheme } from '../../lib/theme';
import { X } from 'lucide-react';

const basename = (p: string) => p.slice(p.lastIndexOf('/') + 1);

const EDITOR_OPTIONS = {
  minimap: { enabled: false },
  fontSize: 13,
  scrollBeyondLastLine: false,
  automaticLayout: true,
  tabSize: 2,
} as const;

export function EditorArea({ tableId }: { tableId: string }) {
  const tabs = useWorkspace((s) => s.tables[tableId]?.tabs ?? []);
  const active = useWorkspace((s) => s.tables[tableId]?.active ?? null);
  const files = useWorkspace((s) => s.tables[tableId]?.files ?? {});
  const { setActive, closeTab } = useWorkspace.getState();

  if (tabs.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-center text-sm text-muted-foreground">
        Open a file from the tree, or press Ctrl/⌘-P.
      </div>
    );
  }
  const file = active ? files[active] : undefined;
  return (
    <div className="flex h-full flex-col">
      <div
        className="flex shrink-0 overflow-x-auto border-b border-border bg-background"
        role="tablist"
      >
        {tabs.map((t) => {
          const f = files[t];
          const dirty = f?.kind === 'text' && f.dirty;
          return (
            <div
              key={t}
              role="tab"
              aria-selected={t === active}
              data-dirty={Boolean(dirty)}
              title={t}
              className={`group flex h-10 shrink-0 items-center gap-1.5 border-r border-border px-3 text-xs ${
                t === active
                  ? 'bg-background font-medium text-foreground shadow-[inset_0_-2px_0_var(--brand)]'
                  : 'text-muted-foreground hover:bg-accent/50'
              }`}
            >
              <button onClick={() => setActive(tableId, t)}>{basename(t)}</button>
              <button
                onClick={() => closeTab(tableId, t)}
                aria-label={`Close ${t}`}
                className="flex size-4 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                {dirty ? (
                  <span className="size-2 rounded-full bg-foreground/70 group-hover:hidden" />
                ) : null}
                <X className={`size-3 ${dirty ? 'hidden group-hover:block' : ''}`} />
              </button>
            </div>
          );
        })}
      </div>
      {active && file && <FileView key={active} tableId={tableId} path={active} file={file} />}
    </div>
  );
}

function FileView({ tableId, path, file }: { tableId: string; path: string; file: OpenFile }) {
  const monacoTheme = useMonacoTheme();
  const { save, resolveConflict, clearRevealLine } = useWorkspace.getState();
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const revealLine = 'revealLine' in file ? file.revealLine : undefined;

  useEffect(() => {
    const ed = editorRef.current;
    if (ed && revealLine) {
      ed.revealLineInCenter(revealLine);
      ed.setPosition({ lineNumber: revealLine, column: 1 });
      ed.focus();
      clearRevealLine(tableId, path);
    }
  }, [revealLine, tableId, path, clearRevealLine]);

  if (file.kind === 'loading')
    return <div className="p-4 text-sm text-muted-foreground">Loading…</div>;
  if (file.kind === 'error')
    return <div className="p-4 text-sm text-destructive">{file.message}</div>;
  if (file.kind !== 'text') {
    return (
      <div className="p-4 text-sm text-muted-foreground">
        {file.kind === 'binary'
          ? `Binary file (${file.size} bytes) isn't shown.`
          : `File is too large to open (${Math.round(file.size / 1024)} KB, limit 1 MB).`}
      </div>
    );
  }

  // A text file is only shown once its model exists, so Monaco has loaded by now.
  const loaded = loadedMonaco();
  if (!loaded) return <div className="p-4 text-sm text-muted-foreground">Loading editor…</div>;
  const uri = loaded.modelUri(tableId, path).toString();
  const { monaco } = loaded;
  const onMount: OnMount = (ed) => {
    editorRef.current = ed;
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void save(tableId, path));
    if (revealLine) {
      ed.revealLineInCenter(revealLine);
      ed.setPosition({ lineNumber: revealLine, column: 1 });
      clearRevealLine(tableId, path);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {file.conflict !== null && (
        <div
          className="flex shrink-0 flex-wrap items-center gap-2 border-b border-warning/40 bg-warning/10 px-3 py-1.5 text-xs text-warning"
          role="alert"
        >
          <span>This file changed on disk.</span>
          <button
            className="rounded-md bg-warning/20 px-2 py-0.5 font-medium hover:bg-warning/30"
            onClick={() => resolveConflict(tableId, path, 'reload')}
          >
            Reload
          </button>
          <button
            className="rounded-md bg-warning/20 px-2 py-0.5 font-medium hover:bg-warning/30"
            onClick={() =>
              resolveConflict(tableId, path, file.comparing ? 'close-compare' : 'compare')
            }
          >
            {file.comparing ? 'Close compare' : 'Compare'}
          </button>
          <button
            className="rounded-md bg-warning/20 px-2 py-0.5 font-medium hover:bg-warning/30"
            onClick={() => resolveConflict(tableId, path, 'keep')}
          >
            Keep mine
          </button>
        </div>
      )}
      <div className="min-h-0 flex-1">
        {file.comparing && file.conflict !== null ? (
          <DiffEditor
            theme={monacoTheme}
            original={file.conflict}
            modifiedModelPath={uri}
            originalModelPath={`${uri}.disk`}
            keepCurrentModifiedModel
            options={{ ...EDITOR_OPTIONS, renderSideBySide: true, originalEditable: false }}
          />
        ) : (
          <Editor
            theme={monacoTheme}
            path={uri}
            keepCurrentModel
            options={EDITOR_OPTIONS}
            onMount={onMount}
          />
        )}
      </div>
    </div>
  );
}
