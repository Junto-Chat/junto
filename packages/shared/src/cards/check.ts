import { MessageProcessor, type ActionPayload } from '@a2ui/web_core';
import { basicCatalog } from '@a2ui/web_core/catalogs/basic/v1';
import { cardBlocks, cardMessages, withCardVersion, type CardBlock, type CardLang } from './index';

/*
 * The renderer is all-or-nothing: one unknown property or style value (a Text with variant "h3")
 * drops every component in the message, so the whole card is blank (ADR 0060). Cards are written by
 * AIs, so small slips are fixed before drawing. The chat draws cards with drawCard, and the helper
 * checks a reply's cards with the same code before posting it (ADR 0061). Kept apart from ./index:
 * it pulls in the renderer core, which the web app only loads with the first card.
 */

type Rec = Record<string, unknown>;
type Issue = { code: string; path: (string | number)[]; keys?: string[] };
type Schema = {
  safeParse(v: unknown): { success: boolean; error?: { issues: Issue[] } };
};
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);

/** The object at a path inside a component, if there is one. */
function recordAt(root: Rec, path: (string | number)[]): Rec | undefined {
  let at: unknown = root;
  for (const key of path) at = isRec(at) || Array.isArray(at) ? (at as Rec)[key] : undefined;
  return isRec(at) ? at : undefined;
}

/**
 * Drops the properties the catalog rejects, if what is left is a valid component. Otherwise (something
 * required is missing or wrong) it is returned as it was, and the renderer says what is wrong.
 */
export function repairComponent(comp: unknown): unknown {
  if (!isRec(comp) || typeof comp.component !== 'string') return comp;
  const schema = (basicCatalog.components as ReadonlyMap<string, { schema: unknown }>).get(
    comp.component,
  )?.schema as Schema | undefined;
  if (!schema) return comp;
  const { id, component, ...rest } = comp;
  const props = structuredClone(rest);
  // Dropping one property can reveal another problem, so check again a few times.
  for (let round = 0; round < 4; round++) {
    const result = schema.safeParse(props);
    if (result.success) return { id, component, ...props };
    for (const issue of result.error?.issues ?? []) {
      if (issue.code === 'unrecognized_keys') {
        const target = recordAt(props, issue.path);
        for (const key of issue.keys ?? []) if (target) delete target[key];
      } else if (issue.path.length > 0) {
        const target = recordAt(props, issue.path.slice(0, -1));
        if (target) delete target[issue.path[issue.path.length - 1]!];
      }
    }
  }
  return comp;
}

/** A card's messages, ready for the renderer: version, catalog and component slips fixed. */
export function repairCard(messages: unknown[]): unknown[] {
  return messages.flatMap((raw) => {
    const msg = withCardVersion(raw);
    if (!isRec(msg)) return [msg];
    const out: Rec = { ...msg };
    if (isRec(out.createSurface)) {
      const { root: _root, ...create } = out.createSurface;
      // Junto ships one catalog, so any other id is a slip.
      out.createSurface = { ...create, catalogId: basicCatalog.id };
    }
    if (isRec(out.updateComponents) && Array.isArray(out.updateComponents.components)) {
      const components = out.updateComponents.components.map(repairComponent);
      out.updateComponents = { ...out.updateComponents, components };
    }
    // Each message may do one thing: split one that creates and fills the surface at once.
    if (out.createSurface && out.updateComponents) {
      const { updateComponents, ...create } = out;
      return [create, { version: out.version, updateComponents }];
    }
    return [out];
  });
}

/** The renderer's error as text: either an Error or `{ error: { message } }`. */
export function describeCardError(e: unknown): string {
  const inner = isRec(e) && isRec(e.error) ? e.error : e;
  if (inner && typeof inner === 'object' && 'message' in inner) return String(inner.message);
  return typeof inner === 'string' ? inner : 'unknown problem';
}

/**
 * A card ready to draw: the processor holding its surfaces, its messages after any template was
 * expanded, and what is wrong with it (empty when it draws as written, after repairs).
 */
export function drawCard(lang: CardLang, source: string, onAction?: (a: ActionPayload) => void) {
  const errors: string[] = [];
  const processor = new MessageProcessor([basicCatalog], (a: ActionPayload) => onAction?.(a), {
    errorHandler: (e: unknown) => errors.push(describeCardError(e)),
  });
  const { messages, error } = cardMessages(lang, source);
  if (error) errors.push(error);
  for (const m of repairCard(messages)) {
    for (const e of processor.processMessagesWithErrors([m])) errors.push(describeCardError(e));
  }
  // The tree starts at "root": without it the surface exists but draws nothing.
  for (const s of processor.model.surfacesMap.values())
    if (!s.componentsModel.get('root') && errors.length === 0)
      errors.push('no component has the id "root"');
  if (!error && processor.model.surfacesMap.size === 0 && errors.length === 0)
    errors.push('it has no createSurface message');
  // The renderer both returns an error and hands it to the handler.
  return { processor, messages, errors: [...new Set(errors)] };
}

/** The cards in a reply that won't draw cleanly, with what is wrong with each. */
export function brokenCards(body: string): { block: CardBlock; errors: string[] }[] {
  return cardBlocks(body).flatMap((block) => {
    const { errors } = drawCard(block.lang, block.source.trim());
    return errors.length > 0 ? [{ block, errors }] : [];
  });
}
