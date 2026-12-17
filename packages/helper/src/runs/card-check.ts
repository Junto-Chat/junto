import { cardBlocks, type CardBlock } from '@junto/shared/cards';
import { brokenCards, drawCard } from '@junto/shared/cards/check';

/*
 * ADR 0061: before a reply is posted the helper checks its cards with the code the chat draws them
 * with. Free when they are fine; a broken one costs one short resumed turn that returns only the card.
 */

export type BrokenCard = { block: CardBlock; errors: string[] };

export { brokenCards };

/** What the AI is told when a card in its reply won't draw. Kept short: it is a paid turn. */
export function cardFixPrompt(broken: BrokenCard[]): string {
  const list = broken
    .map(
      (b, i) => `${broken.length > 1 ? `Card ${i + 1}: ` : ''}${b.errors.slice(0, 3).join('; ')}`,
    )
    .join('\n');
  return `[Junto card check] Your reply wasn't posted yet: ${broken.length > 1 ? 'these cards' : 'its card'} can't be drawn.
${list}
Reply with only the corrected fenced card block${broken.length > 1 ? 's, in order' : ''}, nothing else. Prefer a \`\`\`card template if it fits.`;
}

/**
 * The reply with each broken card swapped for the next working card in the fix reply. Broken cards
 * without a working replacement stay as they were (the chat names what is wrong). Null if nothing
 * was fixed.
 */
export function applyCardFixes(
  text: string,
  broken: BrokenCard[],
  fixReply: string,
): string | null {
  const fixes = cardBlocks(fixReply).filter(
    (b) => drawCard(b.lang, b.source.trim()).errors.length === 0,
  );
  const pairs = broken.slice(0, fixes.length).map((b, i) => [b.block, fixes[i]!] as const);
  if (pairs.length === 0) return null;
  let out = text;
  // From the end, so earlier positions stay valid.
  for (const [old, fix] of [...pairs].reverse())
    out = `${out.slice(0, old.start)}\`\`\`${fix.lang}\n${fix.source.trim()}\n\`\`\`${out.slice(old.end)}`;
  return out;
}
