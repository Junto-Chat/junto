import { DEFAULT_REACTIONS, type Message } from '@junto/shared';
import { SmilePlus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import { cn } from '../../lib/cn';
import { useApp } from '../../stores/app';

/** Messages that take reactions (ADR 0042): people's messages and AI replies, not system lines. */
export function canReact(m: Message): boolean {
  return m.kind === 'chat' || (m.kind === 'ai' && !m.meta?.ai?.streaming);
}

function react(m: Message, emoji: string, on: boolean): void {
  const { setError } = useApp.getState();
  api
    .react(m.id, emoji, on)
    .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
}

/** The chips under a message: emoji and count; yours is highlighted, and clicking toggles it. */
export function ReactionChips({ message }: { message: Message }) {
  const me = useApp((s) => s.me);
  const users = useApp((s) => s.users);
  const list = message.reactions ?? [];
  if (list.length === 0) return null;
  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {list.map((r) => {
        const mine = !!me && r.userIds.includes(me.id);
        const names = r.userIds.map((id) => users[id]?.displayName ?? 'Someone').join(', ');
        return (
          <button
            key={r.emoji}
            type="button"
            onClick={() => react(message, r.emoji, !mine)}
            title={`${names} reacted ${r.emoji}`}
            aria-label={`${r.emoji} ${r.userIds.length}, ${mine ? 'remove your reaction' : 'react'}`}
            aria-pressed={mine}
            className={cn(
              'inline-flex h-6 items-center gap-1 rounded-full border px-2 text-xs tabular-nums',
              mine
                ? 'border-brand/50 bg-brand/15 text-foreground'
                : 'border-border bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground',
            )}
          >
            <span className="text-sm leading-none">{r.emoji}</span>
            {r.userIds.length}
          </button>
        );
      })}
    </div>
  );
}

/** The smiley button in a message's hover bar, opening the quick picks. */
export function ReactionPicker({ message }: { message: Message }) {
  const me = useApp((s) => s.me);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent | KeyboardEvent) => {
      if (
        e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)
      )
        setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);
  // The table's own five (Table settings), else the defaults.
  const picks =
    useApp((s) => s.tables.find((t) => t.id === message.tableId)?.reactions) ?? DEFAULT_REACTIONS;
  const mine = (emoji: string) =>
    !!me && !!message.reactions?.find((r) => r.emoji === emoji)?.userIds.includes(me.id);
  return (
    <div ref={box} className="relative inline-flex">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="Add reaction"
        aria-expanded={open}
        title="Add reaction"
        className="inline-flex items-center px-1.5 py-1 text-muted-foreground hover:text-foreground"
      >
        <SmilePlus className="size-3.5" />
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full z-20 mt-1 flex gap-0.5 rounded-lg border bg-popover p-1 shadow-md"
        >
          {picks.map((e) => (
            <button
              key={e}
              type="button"
              role="menuitem"
              onClick={() => {
                react(message, e, !mine(e));
                setOpen(false);
              }}
              className={cn(
                'flex size-8 items-center justify-center rounded-md text-lg hover:bg-accent',
                mine(e) && 'bg-brand/15',
              )}
            >
              {e}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
