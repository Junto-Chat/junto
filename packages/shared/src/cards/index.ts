/*
 * Cards in AI replies (ADR 0029): fenced ```a2ui blocks (A2UI v1.0 messages) or ```card templates that
 * expand to them (ADR 0061). This module is light: the catalog checks live in ./check, which pulls in
 * the A2UI renderer core.
 */

export const CARD_CATALOG_ID = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json';

export type CardLang = 'a2ui' | 'card';
/** One fenced card in a reply: its language, the JSON inside, and where the whole fence sits. */
export type CardBlock = { lang: CardLang; source: string; start: number; end: number };

const FENCE = /^(`{3,}|~{3,})(a2ui|card)[^\n]*\n([\s\S]*?)\n\1[ \t]*$/gm;
type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);

/** Every fenced card in a reply, in order. */
export function cardBlocks(body: string): CardBlock[] {
  if (!body.includes('a2ui') && !body.includes('card')) return [];
  return [...body.matchAll(FENCE)].map((m) => ({
    lang: m[2] as CardLang,
    source: m[3] ?? '',
    start: m.index,
    end: m.index + m[0].length,
  }));
}

export const hasCard = (body: string): boolean => cardBlocks(body).length > 0;

/**
 * AIs sometimes leave a message's version out or write "v1.0"; the renderer only takes "1.0" and
 * would drop the whole card (ADR 0058). Any other version is left for the renderer to judge.
 */
export function withCardVersion(msg: unknown): unknown {
  if (!isRec(msg)) return msg;
  const v = msg.version;
  return v === undefined || v === 'v1.0' ? { ...msg, version: '1.0' } : msg;
}

const slug = (s: string, max = 40): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, max)
    .replace(/_+$/, '');

/**
 * A ```card template as A2UI messages (ADR 0061):
 * {"id"?, "text", "buttons": ["Yes", {"label","name"?,"context"?,"primary"?}, ...]}
 * "question" and "options" are taken for "text" and "buttons". A button's name defaults to its label
 * in snake_case, the card id to the text's; the first button is primary unless one says otherwise.
 * Throws an Error that says what is wrong.
 */
export function expandCardTemplate(value: unknown): unknown[] {
  if (!isRec(value)) throw new Error('a card template is one JSON object');
  const text = value.text ?? value.question;
  if (typeof text !== 'string' || !text.trim()) throw new Error('the card has no "text"');
  const raw = value.buttons ?? value.options;
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('the card has no "buttons"');
  const buttons = raw.map((b, i) => {
    const button: unknown = typeof b === 'string' ? { label: b } : b;
    if (!isRec(button) || typeof button.label !== 'string' || !button.label.trim())
      throw new Error(`button ${i + 1} has no "label"`);
    if (button.name !== undefined && typeof button.name !== 'string')
      throw new Error(`button ${i + 1}: "name" is not text`);
    if (button.context !== undefined && !isRec(button.context))
      throw new Error(`button ${i + 1}: "context" is not an object`);
    return {
      label: button.label,
      name: button.name || slug(button.label) || `option_${i + 1}`,
      context: button.context ?? {},
      primary: button.primary === true,
    };
  });
  if (!buttons.some((b) => b.primary)) buttons[0]!.primary = true;
  const surfaceId =
    typeof value.id === 'string' && value.id.trim() ? value.id : slug(text) || 'card';
  const components: Rec[] = [
    { id: 'root', component: 'Column', children: ['text', ...buttons.map((_, i) => `b${i}`)] },
    { id: 'text', component: 'Text', text },
  ];
  buttons.forEach((b, i) => {
    components.push(
      {
        id: `b${i}`,
        component: 'Button',
        child: `b${i}_label`,
        ...(b.primary ? { variant: 'primary' } : {}),
        action: { event: { name: b.name, context: b.context } },
      },
      { id: `b${i}_label`, component: 'Text', text: b.label },
    );
  });
  return [
    { version: '1.0', createSurface: { surfaceId, catalogId: CARD_CATALOG_ID } },
    { version: '1.0', updateComponents: { surfaceId, components } },
  ];
}

/** A card's A2UI messages, or why there are none. */
export function cardMessages(
  lang: CardLang,
  source: string,
): { messages: unknown[]; error?: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return { messages: [], error: 'not valid JSON' };
  }
  if (lang === 'a2ui') return { messages: Array.isArray(parsed) ? parsed : [parsed] };
  try {
    return { messages: expandCardTemplate(parsed) };
  } catch (e) {
    return { messages: [], error: (e as Error).message };
  }
}
