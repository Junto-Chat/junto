import type { SessionInfo } from '@junto/shared';
import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { myMainAgent, useApp } from '../../stores/app';
import { X } from 'lucide-react';
import { Button } from '../ui/button';

/** Your AI's sessions in the current table: a new or compressed session, or resume a saved one (ADR 0020, 0037). */
export function SessionsDrawer({ onClose }: { onClose: () => void }) {
  const tableId = useApp((s) => s.currentTableId);
  // ADR 0045: /new and /compress apply to your main agent here.
  const aiName = useApp((s) => myMainAgent(s, s.currentTableId)?.name ?? s.me?.aiName ?? 'your AI');
  const [sessions, setSessions] = useState<SessionInfo[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = () => {
    if (tableId) void api.sessions(tableId).then((r) => setSessions(r.sessions));
  };
  useEffect(load, [tableId]);
  const fail = (e: unknown) =>
    useApp.getState().setError(e instanceof Error ? e.message : String(e));

  if (!tableId) return null;
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/40" onClick={onClose}>
      <aside
        className="h-full w-96 max-w-full overflow-y-auto border-l border-border bg-card p-4 text-sm"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Sessions"
      >
        <div className="mb-3 flex items-center">
          <h2 className="font-heading text-lg font-bold">{aiName}: sessions at this table</h2>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onClose}
            className="ml-auto text-muted-foreground"
            aria-label="Close"
          >
            <X />
          </Button>
        </div>
        <div className="mb-3 flex gap-2">
          <Button
            variant="secondary"
            size="sm"
            className="flex-1"
            onClick={() => void api.newSession(tableId).then(onClose, fail)}
            title="The next tag starts a fresh session that only sees the chat from now on"
          >
            New session
          </Button>
          <Button
            variant="secondary"
            size="sm"
            className="flex-1"
            onClick={() => void api.compressSession(tableId).then(onClose, fail)}
            title="Your AI writes a summary, then the next tag starts a fresh session with it"
          >
            Compress
          </Button>
        </div>
        {sessions === null && <div className="text-muted-foreground">Loading…</div>}
        {sessions?.length === 0 && (
          <div className="text-muted-foreground">No sessions yet: the first tag starts one.</div>
        )}
        <ul className="space-y-2">
          {sessions?.map((s) => (
            <li key={s.id} className="rounded-lg border border-border p-3">
              <div className="flex items-center gap-2">
                <span
                  className={`rounded px-1.5 text-xs ${s.status === 'active' ? 'bg-success/20 text-success' : 'bg-accent text-muted-foreground'}`}
                >
                  {s.status}
                </span>
                <span className="text-xs text-muted-foreground">
                  {new Date(s.startedAt).toLocaleString([], {
                    dateStyle: 'short',
                    timeStyle: 'short',
                  })}
                  {s.endedAt
                    ? ` – ${new Date(s.endedAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}`
                    : ''}
                </span>
                {s.resumable && (
                  <button
                    onClick={() => void api.resumeSession(tableId, s.id).then(load, fail)}
                    className="ml-auto rounded border border-border px-2 py-0.5 text-xs hover:bg-accent"
                  >
                    Resume
                  </button>
                )}
              </div>
              {s.handoffSummary && (
                <button
                  onClick={() => setOpen(open === s.id ? null : s.id)}
                  className="mt-1 text-xs text-muted-foreground hover:text-foreground"
                >
                  {open === s.id ? 'Hide summary' : 'Show summary'}
                </button>
              )}
              {open === s.id && s.handoffSummary && (
                <pre className="mt-1 whitespace-pre-wrap text-xs text-foreground">
                  {s.handoffSummary}
                </pre>
              )}
            </li>
          ))}
        </ul>
      </aside>
    </div>
  );
}
