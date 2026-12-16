import { splitAiMentions } from '@junto/shared';
import type { Parent, Root, RootContent } from 'mdast';

export type AiName = { id: string; name: string };

/**
 * Replace `<@user:ID>` / `<@ai:ID>` text with `<span data-mention="kind:ID">` elements, which the
 * Markdown renderer draws as chips. Tokens aren't HTML or autolinks, so they arrive as text.
 * AIs write plain "@Name", so their replies also pass `ais` to find those.
 * Code spans and blocks aren't text nodes, so tokens inside code stay as written.
 */
export function remarkMentions({ ais = [] }: { ais?: AiName[] } = {}) {
  return (tree: Root) => walk(tree, ais);
}

function walk(node: Parent, ais: AiName[]): void {
  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i]!;
    if (child.type === 'text') {
      const parts = splitAiMentions(child.value, ais);
      if (!parts.some((p) => p.type === 'mention')) continue;
      const nodes = parts.map((p) =>
        p.type === 'text'
          ? { type: 'text' as const, value: p.text }
          : {
              type: 'text' as const,
              value: '@mention',
              data: {
                hName: 'span',
                hProperties: { dataMention: `${p.mention.kind}:${p.mention.userId}` },
              },
            },
      );
      node.children.splice(i, 1, ...(nodes as RootContent[]));
      i += nodes.length - 1;
    } else if ('children' in child) {
      walk(child, ais);
    }
  }
}
