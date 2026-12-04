import type { Message } from '@junto/shared';
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  CardDecisionsContext,
  cardDecisions,
  decisionsKey,
  ReplacedCardsContext,
  replacedCards,
} from '../../lib/a2ui-blocks';

/**
 * Keep the previous value while its key is unchanged, so a chat update that changes no card (most of
 * them: new messages, streaming text) doesn't hand cards and messages a new object and redraw them.
 */
function useStable<T>(value: T, key: string): T {
  const [kept, setKept] = useState({ key, value });
  if (kept.key !== key) {
    setKept({ key, value });
    return value;
  }
  return kept.value;
}
import { formatDay, sameDay } from '../../lib/format';
import { useApp } from '../../stores/app';
import { MessageItem } from './MessageItem';
import { Button } from '../ui/button';

const NEAR_BOTTOM_PX = 120;
const GROUP_WINDOW_MS = 5 * 60_000;

function compactWith(prev: Message | undefined, m: Message): boolean {
  return (
    !!prev &&
    prev.kind === m.kind &&
    prev.authorUserId === m.authorUserId &&
    prev.aiOwnerId === m.aiOwnerId &&
    !m.replyTo &&
    m.createdAt - prev.createdAt < GROUP_WINDOW_MS &&
    sameDay(prev.createdAt, m.createdAt)
  );
}

/**
 * History with a button to load older messages, auto-scroll for new
 * messages when you're near the bottom, and a "New" divider above the first unread message.
 */
export function MessageList({
  tableId,
  dividerAfter,
}: {
  tableId: string;
  dividerAfter: string | null | undefined;
}) {
  const state = useApp((s) => s.messages[tableId]);
  const meId = useApp((s) => s.me?.id);
  const loadOlder = useApp((s) => s.loadOlder);
  const markRead = useApp((s) => s.markRead);
  const scroller = useRef<HTMLDivElement>(null);
  const items = state?.items ?? [];
  // Cards a newer card from the same AI replaced (same surface id): shown as replaced, not pressable.
  const stateItems = state?.items;
  const replacedNow = useMemo(() => replacedCards(stateItems ?? []), [stateItems]);
  const replaced = useStable(replacedNow, [...replacedNow].join('|'));
  // Cards someone pressed a button on: shown as decided (who chose what).
  const decisionsNow = useMemo(() => cardDecisions(stateItems ?? []), [stateItems]);
  const decisions = useStable(decisionsNow, decisionsKey(decisionsNow));
  const firstId = items[0]?.id;
  const lastId = items[items.length - 1]?.id;
  const prev = useRef({ firstId, lastId, height: 0, nearBottom: true });

  // Keep position when older messages are prepended; stick to the bottom for new ones.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const p = prev.current;
    if (p.firstId && firstId !== p.firstId && lastId === p.lastId) {
      el.scrollTop += el.scrollHeight - p.height;
    } else if (lastId !== p.lastId && (p.nearBottom || !p.lastId)) {
      el.scrollTop = el.scrollHeight;
    }
    prev.current = {
      firstId,
      lastId,
      height: el.scrollHeight,
      nearBottom: prev.current.nearBottom,
    };
  }, [firstId, lastId]);

  // Scroll to the bottom when switching tables.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
    prev.current.nearBottom = true;
  }, [tableId]);

  // Mark read when the newest message is visible and the window has focus.
  useEffect(() => {
    const tryMark = () => {
      if (document.hasFocus() && prev.current.nearBottom) markRead(tableId);
    };
    tryMark();
    window.addEventListener('focus', tryMark);
    return () => window.removeEventListener('focus', tryMark);
  }, [tableId, lastId, markRead]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
    prev.current.nearBottom = near;
    prev.current.height = el.scrollHeight;
    if (near && document.hasFocus()) markRead(tableId);
  };

  // Strictly in time order (from Sam): nothing is pinned to the bottom or folded away. A run posts its
  // text and its commands as separate messages as they happen, so they read in order where they are.
  const visible = items;

  const dividerIndex =
    dividerAfter === undefined
      ? -1
      : visible.findIndex(
          (m) =>
            (dividerAfter === null || m.id > dividerAfter) &&
            m.authorUserId !== meId &&
            m.kind !== 'ai_activity',
        );

  return (
    <ReplacedCardsContext.Provider value={replaced}>
      <CardDecisionsContext.Provider value={decisions}>
        <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto pb-2">
          <div className="mx-auto w-full max-w-4xl">
            {state?.hasMore === false && (
              <div className="px-4 py-6 text-center text-xs text-muted-foreground/70">
                This is the beginning of the table.
              </div>
            )}
            {state?.hasMore && (
              <div className="flex justify-center px-4 py-3">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={state.loadingOlder}
                  onClick={() => void loadOlder(tableId)}
                >
                  {state.loadingOlder ? 'Loading…' : 'Show more'}
                </Button>
              </div>
            )}
            {visible.map((m, i) => {
              const before = visible[i - 1];
              const newDay = !before || !sameDay(before.createdAt, m.createdAt);
              return (
                <Fragment key={m.id}>
                  {newDay && (
                    <div className="my-3 flex items-center gap-3 px-4 text-xs text-muted-foreground">
                      <div className="h-px flex-1 bg-border" />
                      <span className="rounded-full border px-2.5 py-0.5">
                        {formatDay(m.createdAt)}
                      </span>
                      <div className="h-px flex-1 bg-border" />
                    </div>
                  )}
                  {i === dividerIndex && (
                    <div className="my-1 flex items-center gap-2 px-4 text-xs font-semibold text-brand">
                      <div className="h-px flex-1 bg-brand/40" />
                      New
                    </div>
                  )}
                  <MessageItem
                    message={m}
                    compact={!newDay && i !== dividerIndex && compactWith(before, m)}
                    pressed={decisions.byPress.get(m.id)}
                  />
                </Fragment>
              );
            })}
            {!state && <div className="p-4 text-sm text-muted-foreground">Loading messages…</div>}
          </div>
        </div>
      </CardDecisionsContext.Provider>
    </ReplacedCardsContext.Provider>
  );
}
