import type { Message } from '@junto/shared';
import { useState } from 'react';
import { api } from '../../api/client';
import { useApp } from '../../stores/app';

/** "$0.04 · 3 turns · 42 s" under a finished reply, or a Stop button while it runs. */
export function AiReplyFooter({ message }: { message: Message }) {
  const meId = useApp((s) => s.me?.id);
  const ai = message.meta?.ai;
  if (!ai) return null;
  if (ai.streaming) {
    return (
      <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
        <span className="inline-flex gap-0.5" aria-label="working">
          <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-ai" />
          <span
            className="h-1.5 w-1.5 animate-bounce rounded-full bg-ai"
            style={{ animationDelay: '0.1s' }}
          />
          <span
            className="h-1.5 w-1.5 animate-bounce rounded-full bg-ai"
            style={{ animationDelay: '0.2s' }}
          />
        </span>
        {message.aiOwnerId === meId && message.runId && (
          <button
            onClick={() =>
              void api
                .cancelRun(message.runId!)
                .catch((e: unknown) => useApp.getState().setError(String(e)))
            }
            className="rounded border border-border px-2 py-0.5 text-foreground hover:border-destructive/40 hover:text-destructive"
          >
            Stop
          </button>
        )}
      </div>
    );
  }
  const parts = [
    ai.costUsd !== undefined ? `$${ai.costUsd.toFixed(ai.costUsd < 0.01 ? 4 : 2)}` : null,
    ai.numTurns !== undefined ? `${ai.numTurns} turn${ai.numTurns === 1 ? '' : 's'}` : null,
    ai.durationMs !== undefined ? `${Math.round(ai.durationMs / 1000)} s` : null,
  ].filter(Boolean);
  return parts.length ? (
    <div className="mt-0.5 text-xs text-muted-foreground/70">{parts.join(' · ')}</div>
  ) : null;
}

const STATUS_ICON = { running: '⏳', done: '✓', error: '✗', blocked: '⛔' } as const;

/** The collapsible activity log of one AI run. Outputs are untrusted: plain text only. */
export function ActivityLog({ message }: { message: Message }) {
  const entries = message.meta?.activity?.entries ?? [];
  const [open, setOpen] = useState<string | null>(null);
  const running = entries.some((e) => e.status === 'running');
  return (
    <details className="text-xs" open={running}>
      <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
        {entries.length} step{entries.length === 1 ? '' : 's'}
        {entries.some((e) => e.status === 'blocked') ? ' (some blocked)' : ''}
      </summary>
      <ul className="mt-1 space-y-0.5">
        {entries.map((e) => (
          <li key={e.id}>
            <button
              onClick={() => setOpen(open === e.id ? null : e.id)}
              className={`flex w-full items-start gap-1.5 text-left font-mono hover:text-foreground ${
                e.status === 'blocked'
                  ? 'text-warning'
                  : e.status === 'error'
                    ? 'text-destructive'
                    : 'text-muted-foreground'
              }`}
            >
              <span className="w-4 shrink-0">{STATUS_ICON[e.status]}</span>
              <span className="min-w-0 break-words">
                {e.status === 'blocked' ? `blocked: ${e.summary}` : e.summary}
              </span>
            </button>
            {open === e.id && e.output && (
              <pre className="mt-0.5 ml-5 max-h-64 overflow-auto rounded border border-border bg-background p-2 whitespace-pre-wrap text-foreground">
                {e.output}
              </pre>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
