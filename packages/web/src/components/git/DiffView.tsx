import { DiffEditor } from '../ui/lazy-monaco';
import { useGit } from '../../stores/git';
import { useMonacoTheme } from '../../lib/theme';
import { X } from 'lucide-react';
import { Button } from '../ui/button';

export function DiffView({ tableId }: { tableId: string }) {
  const monacoTheme = useMonacoTheme();
  const diff = useGit((s) => s.tables[tableId]?.diff ?? null);
  const closeDiff = useGit((s) => s.closeDiff);
  if (!diff) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-sm text-muted-foreground">
        Click a changed file or a commit to see its diff.
      </div>
    );
  }
  const t = diff.target;
  const title =
    t.kind === 'commit'
      ? `${t.path} @ ${t.sha.slice(0, 7)}`
      : `${t.path} (${t.kind === 'staged' ? 'staged' : 'working tree'} vs HEAD)`;
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-10 items-center gap-2 border-b border-border px-3 text-xs text-foreground">
        <span className="truncate font-mono">{title}</span>
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-auto size-7 text-muted-foreground"
          onClick={() => closeDiff(tableId)}
          aria-label="Close diff"
        >
          <X />
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        {!diff.result && <div className="p-4 text-sm text-muted-foreground">Loading…</div>}
        {diff.result?.kind === 'binary' && (
          <div className="p-4 text-sm text-muted-foreground">Binary file: no text diff.</div>
        )}
        {diff.result?.kind === 'tooLarge' && (
          <div className="p-4 text-sm text-muted-foreground">
            Too large to diff here (over 1 MB).
          </div>
        )}
        {diff.result?.kind === 'text' && (
          <DiffEditor
            theme={monacoTheme}
            original={diff.result.original}
            modified={diff.result.modified}
            originalModelPath={`diff://${tableId}/original/${t.path}`}
            modifiedModelPath={`diff://${tableId}/modified/${t.path}`}
            options={{
              readOnly: true,
              originalEditable: false,
              minimap: { enabled: false },
              fontSize: 13,
              automaticLayout: true,
              renderSideBySide: false,
            }}
          />
        )}
      </div>
    </div>
  );
}
