import { A2uiSurface } from '@a2ui/react';
import { injectStyles } from '@a2ui/react/styles';
import { MessageProcessor, type ActionPayload } from '@a2ui/web_core';
import { basicCatalog } from '@a2ui/web_core/catalogs/basic/v1';
import { CircleCheck } from 'lucide-react';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  cardButtons,
  CardDecisionsContext,
  matchPress,
  ReplacedCardsContext,
  type CardDecision,
} from '../../lib/a2ui-blocks';
import { describeCardError, repairCard } from '../../lib/a2ui-repair';
import { formatTime } from '../../lib/format';
import { useApp } from '../../stores/app';

/**
 * An interactive card an AI drew with A2UI (proof of concept). The AI's reply holds a fenced
 * ```a2ui block: a JSON array of A2UI messages (createSurface, updateComponents, updateDataModel).
 * A2UI is declarative: only basic-catalog components are drawn, never HTML or scripts.
 * Loaded lazily, so chats without cards don't pay for the renderer.
 *
 * Once someone presses a button the card is decided: its buttons animate away into a line saying
 * who chose what. The record is the press message, so everyone sees it, also after a reload.
 */
let stylesInjected = false;

export type A2uiAction = ActionPayload;

type Local = Omit<CardDecision, 'pressId'>;

export default function A2uiCard({
  source,
  onAction,
  messageId,
}: {
  source: string;
  onAction?: (action: A2uiAction) => void;
  messageId?: string;
}) {
  const replaced = useContext(ReplacedCardsContext);
  const decisions = useContext(CardDecisionsContext);
  const me = useApp((s) => s.me);
  // Pressed here, before (or without) a press message: decided at once.
  const [local, setLocal] = useState<Record<string, Local>>({});
  // The processor is made once; its action handler calls through this, kept current by an effect.
  const [bridge] = useState(() => {
    let fn = (_a: ActionPayload) => {};
    return { press: (a: ActionPayload) => fn(a), set: (f: typeof fn) => void (fn = f) };
  });
  useLayoutEffect(() => {
    bridge.set((a: ActionPayload) => {
      const button = matchPress(
        cardButtons(source, false).filter((b) => b.surfaceId === a.surfaceId),
        { name: a.name, context: a.context ?? null },
      );
      setLocal((l) => ({
        ...l,
        [a.surfaceId]: { label: button?.label ?? a.name, userId: me?.id ?? null, at: Date.now() },
      }));
      onAction?.(a);
    });
  });
  const [state] = useState(() => {
    const errors: string[] = [];
    const processor = new MessageProcessor([basicCatalog], (a: ActionPayload) => bridge.press(a), {
      errorHandler: (e: unknown) => errors.push(describeCardError(e)),
    });
    let messages: unknown[] = [];
    try {
      const parsed: unknown = JSON.parse(source);
      messages = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      errors.push('not valid JSON');
    }
    for (const m of repairCard(messages)) {
      for (const e of processor.processMessagesWithErrors([m])) errors.push(describeCardError(e));
    }
    // The tree starts at "root": without it the surface exists but draws nothing.
    for (const s of processor.model.surfacesMap.values())
      if (!s.componentsModel.get('root') && errors.length === 0)
        errors.push('no component has the id "root"');
    // The renderer both returns an error and hands it to the handler.
    return { processor, errors: [...new Set(errors)] };
  });
  useEffect(() => {
    if (!stylesInjected) {
      injectStyles();
      stylesInjected = true;
    }
  }, []);
  const all = Array.from(state.processor.model.surfacesMap.values());
  // A newer card from the same AI with the same surface id replaces this one: no buttons left to press.
  const isReplaced = (id: string) => !!messageId && replaced.has(`${messageId}:${id}`);
  const surfaces = all.filter((s) => !isReplaced(s.id));
  const decisionOf = (id: string): Local | undefined =>
    (messageId ? decisions.bySurface.get(`${messageId}:${id}`) : undefined) ?? local[id];
  if (all.length > 0 && surfaces.length === 0) {
    return (
      <div className="my-1 rounded-lg border border-dashed px-3 py-1.5 text-xs text-muted-foreground">
        Replaced by a newer card.
      </div>
    );
  }
  return (
    <div className="a2ui-card my-1 space-y-2 rounded-lg border bg-background p-3 text-foreground">
      {surfaces.map((s) => (
        <DecidableSurface key={s.id} decision={decisionOf(s.id)}>
          {/* PoC: the basic catalog is typed as web components; A2uiSurface is typed for React ones. */}
          <A2uiSurface surface={s as unknown as Parameters<typeof A2uiSurface>[0]['surface']} />
        </DecidableSurface>
      ))}
      {(surfaces.length === 0 || state.errors.length > 0) && (
        <div className="text-xs text-muted-foreground">
          {surfaces.length === 0 ? "Couldn't draw this card" : 'Parts of this card were skipped'}
          {state.errors.length > 0 && `: ${state.errors.slice(0, 3).join('; ')}`}
        </div>
      )}
    </div>
  );
}

const reducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * One surface: its buttons while open; once decided, "✓ Name chose “Label”". A decision made while
 * the card is on screen animates (the options fade and fold away, the choice slides in); one that
 * was already made when the card loaded just shows. The options stay viewable, read-only.
 */
function DecidableSurface({
  decision,
  children,
}: {
  decision: Local | undefined;
  children: React.ReactNode;
}) {
  const users = useApp((s) => s.users);
  const me = useApp((s) => s.me);
  const decidedAtMount = useRef(!!decision);
  const [phase, setPhase] = useState<'open' | 'leaving' | 'decided'>(decision ? 'decided' : 'open');
  const [showOptions, setShowOptions] = useState(false);
  const options = useRef<HTMLDivElement>(null);
  const summary = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!decision || phase !== 'open') return;
    const el = options.current;
    if (!el || reducedMotion()) {
      setPhase('decided');
      return;
    }
    setPhase('leaving');
    const anim = el.animate(
      [
        { opacity: 1, maxHeight: `${el.scrollHeight}px`, filter: 'blur(0)' },
        { opacity: 0, maxHeight: '0px', filter: 'blur(2px)' },
      ],
      { duration: 260, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' },
    );
    anim.onfinish = () => setPhase('decided');
    return () => anim.cancel();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once, when the decision arrives
  }, [decision]);

  useEffect(() => {
    if (phase !== 'decided' || decidedAtMount.current || reducedMotion()) return;
    summary.current?.animate(
      [
        { opacity: 0, transform: 'translateY(6px) scale(.97)' },
        { opacity: 1, transform: 'none' },
      ],
      { duration: 320, easing: 'cubic-bezier(.2,.8,.2,1)' },
    );
  }, [phase]);

  if (phase !== 'decided' || !decision) {
    return (
      // Keyed: the decided view must be a fresh element, not this one with the fade-out still applied.
      <div key="options" ref={options} className="overflow-hidden">
        {children}
      </div>
    );
  }
  const who =
    decision.userId && decision.userId === me?.id
      ? 'You'
      : (decision.userId && users[decision.userId]?.displayName) || 'Someone';
  return (
    <div key="decided">
      <div
        ref={summary}
        role="status"
        className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md bg-success/10 px-2.5 py-1.5 text-sm"
      >
        <CircleCheck className="size-4 shrink-0 text-success" aria-hidden />
        <span>
          <span className="font-medium">{who}</span> chose{' '}
          <span className="font-semibold">“{decision.label}”</span>
        </span>
        <time
          className="text-xs text-muted-foreground"
          dateTime={new Date(decision.at).toISOString()}
        >
          {formatTime(decision.at)}
        </time>
        <button
          type="button"
          onClick={() => setShowOptions((v) => !v)}
          className="ml-auto text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
        >
          {showOptions ? 'Hide options' : 'Show options'}
        </button>
      </div>
      {showOptions && (
        // Read-only: the decision is made.
        <div className="pointer-events-none mt-2 select-none opacity-50" aria-hidden inert>
          {children}
        </div>
      )}
    </div>
  );
}
