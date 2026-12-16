import type { Message } from '@junto/shared';
import { createContext } from 'react';

/** Fenced ```a2ui / ~~~a2ui blocks in a reply (ADR 0029). */
const FENCE = /^(`{3,}|~{3,})a2ui[^\n]*\n([\s\S]*?)\n\1[ \t]*$/gm;

/** The parsed A2UI messages of every fenced card in a reply. */
function cardMessages(body: string): unknown[] {
  const out: unknown[] = [];
  for (const m of body.matchAll(FENCE)) {
    try {
      const parsed: unknown = JSON.parse(m[2] ?? '');
      out.push(...(Array.isArray(parsed) ? (parsed as unknown[]) : [parsed]));
    } catch {
      continue;
    }
  }
  return out;
}

/**
 * AIs sometimes leave a message's version out or write "v1.0"; the renderer only takes "1.0" and
 * would drop the whole card (ADR 0058). Any other version is left for the renderer to judge.
 */
export function withCardVersion(msg: unknown): unknown {
  if (!isRec(msg)) return msg;
  const v = msg.version;
  return v === undefined || v === 'v1.0' ? { ...msg, version: '1.0' } : msg;
}

/** The surface ids a reply's cards draw (createSurface / updateComponents), in order. */
export function cardSurfaceIds(body: string): string[] {
  const ids: string[] = [];
  for (const msg of cardMessages(body)) {
    if (!msg || typeof msg !== 'object') continue;
    for (const key of ['createSurface', 'updateComponents'] as const) {
      const id = (msg as Record<string, { surfaceId?: unknown } | undefined>)[key]?.surfaceId;
      if (typeof id === 'string' && !ids.includes(id)) ids.push(id);
    }
  }
  return ids;
}

/**
 * A card is replaced when the same AI later sends a card with the same surface id (the A2UI way to
 * redraw a surface). Returns `${messageId}:${surfaceId}` for every replaced one. Messages oldest first.
 */
export function replacedCards(messages: Message[]): Set<string> {
  const latest = new Map<string, string>(); // `${owner}:${surfaceId}` → message id
  const replaced = new Set<string>();
  for (const m of messages) {
    if (m.kind !== 'ai' || !m.aiOwnerId || !m.body.includes('a2ui')) continue;
    for (const sid of cardSurfaceIds(m.body)) {
      const key = `${m.aiOwnerId}:${sid}`;
      const prev = latest.get(key);
      if (prev && prev !== m.id) replaced.add(`${prev}:${sid}`);
      latest.set(key, m.id);
    }
  }
  return replaced;
}

/** Provided by the message list; read by each card. */
export const ReplacedCardsContext = createContext<Set<string>>(new Set());

// ---- Decided cards ---------------------------------------------------------
// Pressing a card button posts "I pressed **name** on X's card with `{context}`." (a reply to the card;
// in a whisper, the next message). That message is the record of the decision: the card shows who
// chose what instead of its buttons, for everyone and after a reload.

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);

/** One button on a card: its surface, action and the text on it. */
export type CardButton = { surfaceId: string; name: string; context: Rec; label: string };

/** Every button in a reply's (or one card source's) A2UI, with its visible label. */
export function cardButtons(source: string, fenced = true): CardButton[] {
  let msgs: unknown[];
  if (fenced) msgs = cardMessages(source);
  else {
    try {
      const parsed: unknown = JSON.parse(source);
      msgs = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      return [];
    }
  }
  const buttons: CardButton[] = [];
  for (const msg of msgs) {
    const upd = isRec(msg) && isRec(msg.updateComponents) ? msg.updateComponents : undefined;
    if (!upd || typeof upd.surfaceId !== 'string' || !Array.isArray(upd.components)) continue;
    const comps = upd.components.filter(isRec);
    const byId = new Map(comps.map((c) => [c.id, c]));
    const textOf = (id: unknown, depth = 0): string => {
      const c = byId.get(id);
      if (!c || depth > 5) return '';
      if (typeof c.text === 'string') return c.text;
      if (Array.isArray(c.children))
        return c.children
          .map((k) => textOf(k, depth + 1))
          .filter(Boolean)
          .join(' ');
      return textOf(c.child, depth + 1);
    };
    for (const c of comps) {
      if (c.component !== 'Button' || !isRec(c.action) || !isRec(c.action.event)) continue;
      const ev = c.action.event;
      if (typeof ev.name !== 'string') continue;
      buttons.push({
        surfaceId: upd.surfaceId,
        name: ev.name,
        context: isRec(ev.context) ? ev.context : {},
        label: textOf(c.child) || ev.name,
      });
    }
  }
  return buttons;
}

/** A press message's action name and context (null if it isn't one). */
export function parsePress(body: string): { name: string; context: Rec | null } | null {
  const m = /I pressed \*\*([^*\n]+)\*\* on [^\n]*?card(?: with `([\s\S]*)`)?\.\s*$/.exec(body);
  if (!m) return null;
  let context: Rec | null = null;
  if (m[2]) {
    try {
      const v: unknown = JSON.parse(m[2]);
      if (isRec(v)) context = v;
    } catch {
      // Cut at 500 characters: match on the name alone.
    }
  }
  return { name: m[1]!, context };
}

const same = (a: Rec, b: Rec) => {
  const norm = (r: Rec) =>
    JSON.stringify(
      Object.keys(r)
        .sort()
        .map((k) => [k, r[k]]),
    );
  return norm(a) === norm(b);
};

/** Which button a press was: matching name and context, else the first with that name. */
export function matchPress(buttons: CardButton[], press: { name: string; context: Rec | null }) {
  const named = buttons.filter((b) => b.name === press.name);
  if (press.context) {
    const exact = named.find((b) => same(b.context, press.context!));
    if (exact) return exact;
  }
  // No exact match (context cut at 500 characters, or computed): the first button with that name.
  return named[0];
}

export type CardDecision = {
  /** The button's label (what was chosen). */
  label: string;
  userId: string | null;
  at: number;
  pressId: string;
};

/**
 * Decided cards: `${cardMessageId}:${surfaceId}` → the latest press on it, and the same decision by
 * the press message's id (so the press can be shown as an announcement). Messages oldest first.
 */
export function cardDecisions(messages: Message[]) {
  const bySurface = new Map<string, CardDecision & { cardId: string }>();
  const byPress = new Map<string, CardDecision & { cardId: string; cardOwnerId: string | null }>();
  const byId = new Map(messages.map((m) => [m.id, m]));
  let lastCard: Message | undefined; // for whispers, whose presses aren't replies
  for (const m of messages) {
    if (m.kind === 'ai' && m.body.includes('a2ui') && cardSurfaceIds(m.body).length > 0) {
      lastCard = m;
      continue;
    }
    if (m.kind !== 'chat' || !m.body.includes('I pressed')) continue;
    const press = parsePress(m.body);
    if (!press) continue;
    const card = m.replyTo ? byId.get(m.replyTo) : m.privateTo ? lastCard : undefined;
    if (!card || card.kind !== 'ai') continue;
    const button = matchPress(cardButtons(card.body), press);
    if (!button) continue;
    const d = {
      label: button.label,
      userId: m.authorUserId,
      at: m.createdAt,
      pressId: m.id,
      cardId: card.id,
    };
    bySurface.set(`${card.id}:${button.surfaceId}`, d);
    byPress.set(m.id, { ...d, cardOwnerId: card.aiOwnerId });
  }
  return { bySurface, byPress };
}
export type CardDecisions = ReturnType<typeof cardDecisions>;
export type PressDecision = NonNullable<ReturnType<CardDecisions['byPress']['get']>>;

/** What identifies a set of decisions: the same presses on the same cards. */
export function decisionsKey(d: CardDecisions): string {
  return [...d.byPress.entries()].map(([press, x]) => `${press}>${x.cardId}:${x.label}`).join('|');
}

/** Provided by the message list and the whisper panel; read by cards and press messages. */
export const CardDecisionsContext = createContext<CardDecisions>({
  bySurface: new Map(),
  byPress: new Map(),
});
