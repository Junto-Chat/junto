import { MessagesSquare, Square } from 'lucide-react';
import { useEffect } from 'react';
import { api } from '../../api/client';
import { useApp } from '../../stores/app';
import { Button } from '../ui/button';
import { AiRoster } from './AiRoster';

/**
 * Shown while the table's AIs are in a conversation (ADR 0033): which turn, whether it's planning, and a
 * Stop anyone at the table can press. Planning mode can be switched off here to let them build.
 */
export function ConversationBar({ tableId }: { tableId: string }) {
  const conv = useApp((s) => s.conversations[tableId]);
  const setError = useApp((s) => s.setError);
  useEffect(() => {
    void api.collab(tableId).then(
      (c) =>
        useApp.setState((s) => ({ conversations: { ...s.conversations, [tableId]: c.active } })),
      () => {},
    );
  }, [tableId]);
  if (!conv || conv.state !== 'active') return null;
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  return (
    <div className="mx-auto flex w-full max-w-4xl items-center gap-2 px-3 pt-2 text-xs md:px-4">
      <div className="flex flex-1 items-center gap-2 rounded-lg border bg-muted/50 px-3 py-1.5">
        <MessagesSquare className="size-3.5 shrink-0 text-ai" />
        <span className="font-medium">AI conversation</span>
        <span className="text-muted-foreground">
          turn {Math.min(conv.turns + 1, conv.maxTurns)} of {conv.maxTurns}
        </span>
        {conv.members && (
          <span className="hidden min-w-0 md:block">
            <AiRoster members={conv.members} size={16} />
          </span>
        )}
        {conv.planning && (
          <button
            type="button"
            onClick={() => void api.updateCollab(tableId, { planning: false }).catch(fail)}
            className="rounded border border-info/40 px-1.5 text-info hover:bg-accent"
            title="Planning mode: the AIs only discuss and plan. Click to let them build."
          >
            planning · let them build
          </button>
        )}
        <Button
          size="xs"
          variant="outline"
          className="ml-auto"
          onClick={() => void api.stopCollab(tableId).catch(fail)}
        >
          <Square className="size-3" />
          Stop
        </Button>
      </div>
    </div>
  );
}
