import { Lock, SendHorizontal, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import { CardDecisionsContext, cardDecisions } from '../../lib/a2ui-blocks';
import {
  applyPicks,
  findMentionQuery,
  insertMention,
  whisperMentionCandidates,
  type MentionPick,
} from '../../lib/mention-input';
import { myMainAgent, useApp } from '../../stores/app';
import { Button } from '../ui/button';
import { Textarea } from '../ui/form';
import { Sheet } from '../ui/sheet';
import { MessageItem } from './MessageItem';

/** Whisper (ADR 0034): a private side conversation with your own AIs at this table. */
export function WhisperPanel({ tableId }: { tableId: string }) {
  const open = useApp((s) => s.whisperOpen);
  const setOpen = useApp((s) => s.setWhisperOpen);
  const me = useApp((s) => s.me);
  const agents = useApp((s) => s.agents);
  const aiName = useApp((s) => myMainAgent(s, tableId)?.name ?? s.me?.aiName ?? 'your AI');
  const items = useApp((s) => s.whispers[tableId]);
  // Cards in the whisper that were answered: shown as decided.
  const decisions = useMemo(() => cardDecisions(items ?? []), [items]);
  const { loadWhispers, sendWhisper, setError } = useApp.getState();
  const [text, setText] = useState('');
  const [picks, setPicks] = useState<MentionPick[]>([]);
  const [query, setQuery] = useState<ReturnType<typeof findMentionQuery>>(null);
  const [active, setActive] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const pendingCaret = useRef<number | null>(null);
  const candidates = query
    ? whisperMentionCandidates(me?.id, query.query, Object.values(agents))
    : [];
  const selected = Math.min(active, candidates.length - 1);
  const updateQuery = (value: string, caret: number) => {
    setQuery(findMentionQuery(value, caret));
    setActive(0);
  };
  const pick = (i: number) => {
    const candidate = candidates[i];
    const el = area.current;
    if (!candidate || !query || !el) return;
    const next = insertMention(text, query.start, el.selectionStart, candidate);
    pendingCaret.current = next.caret;
    setText(next.text);
    setPicks((current) => [...current, next.pick]);
    setQuery(null);
  };
  useLayoutEffect(() => {
    const el = area.current;
    if (el && pendingCaret.current !== null) {
      el.focus();
      el.setSelectionRange(pendingCaret.current, pendingCaret.current);
      pendingCaret.current = null;
    }
  }, [text]);
  const [sending, setSending] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) void loadWhispers(tableId).catch(() => {});
  }, [open, tableId, loadWhispers]);
  useLayoutEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [items, open]);
  if (!me) return null;
  const send = () => {
    const body = applyPicks(text, picks).trim();
    if (!body || sending) return;
    setSending(true);
    // ADR 0037: `/new` and `/compress` work here too, and their notes stay in the whisper.
    const command =
      body === '/new' || body === '/new-session'
        ? api.newSession
        : body === '/compress'
          ? api.compressSession
          : null;
    (command ? command(tableId, true) : sendWhisper(tableId, body))
      .then(() => {
        setText('');
        setPicks([]);
        setQuery(null);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setSending(false));
  };
  return (
    <Sheet
      open={open}
      onClose={() => {
        setQuery(null);
        setOpen(false);
      }}
      side="right"
      label="Whisper"
      className="w-[30rem] max-w-full bg-background"
    >
      <header className="flex items-start gap-3 border-b px-4 py-3">
        <Lock className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0">
          <h2 className="font-heading text-base font-bold">Whisper</h2>
          <p className="text-xs text-muted-foreground">
            Private to you and your AIs. Tag an AI to reply, or leave it untagged for {aiName}.
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-auto text-muted-foreground"
          onClick={() => {
            setQuery(null);
            setOpen(false);
          }}
          aria-label="Close"
        >
          <X />
        </Button>
      </header>
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto py-2">
        {(items ?? []).length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-muted-foreground">
            Nothing whispered yet. Ask {aiName} something privately.
          </p>
        ) : (
          (items ?? [])
            .filter((m) => m.kind !== 'ai_activity')
            .map((m) => (
              <CardDecisionsContext.Provider key={m.id} value={decisions}>
                <MessageItem message={m} compact={false} pressed={decisions.byPress.get(m.id)} />
              </CardDecisionsContext.Provider>
            ))
        )}
      </div>
      <form
        className="relative flex items-end gap-2 border-t p-3"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        {candidates.length > 0 && (
          <ul
            className="absolute bottom-full left-3 z-10 mb-1 w-72 max-w-[calc(100%-1.5rem)] rounded-lg border bg-popover py-1 text-popover-foreground shadow-lg"
            role="listbox"
            aria-label="Your AIs"
          >
            {candidates.map((candidate, i) => (
              <li key={candidate.userId} role="option" aria-selected={i === selected}>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(i)}
                  className={`block w-full rounded-sm px-3 py-1.5 text-left text-sm hover:bg-accent ${i === selected ? 'bg-accent' : ''}`}
                >
                  {candidate.label}
                </button>
              </li>
            ))}
          </ul>
        )}
        <Textarea
          ref={area}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            updateQuery(e.target.value, e.target.selectionStart);
          }}
          onClick={(e) => updateQuery(text, e.currentTarget.selectionStart)}
          onBlur={(e) => {
            if (!e.currentTarget.form?.contains(e.relatedTarget)) setQuery(null);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (candidates.length > 0) {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                setActive(
                  (selected + (e.key === 'ArrowDown' ? 1 : -1) + candidates.length) %
                    candidates.length,
                );
                return;
              }
              if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
                e.preventDefault();
                pick(selected);
                return;
              }
              if (e.key === 'Escape') {
                e.stopPropagation();
                setQuery(null);
                return;
              }
            }
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          rows={Math.min(6, Math.max(2, text.split('\n').length))}
          placeholder="Type a whisper. @ to tag an AI."
          aria-label="Whisper"
          className="resize-none"
        />
        <Button
          type="submit"
          size="icon-sm"
          className="size-9 rounded-full"
          disabled={!text.trim() || sending}
          aria-label="Send whisper"
        >
          <SendHorizontal />
        </Button>
      </form>
    </Sheet>
  );
}
