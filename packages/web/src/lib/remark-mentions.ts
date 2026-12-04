import { splitMentions } from '@junto/shared';
import type { Parent, Root, RootContent } from 'mdast';

/**
 * Replace `<@user:ID>` / `<@ai:ID>` text with `<span data-mention="kind:ID">` elements, which the
 * Markdown renderer draws as chips. Tokens aren't HTML or autolinks, so they arrive as text.
 * Code spans and blocks aren't text nodes, so tokens inside code stay as written.
 */
export function remarkMentions() {
  return (tree: Root) => walk(tree);
}

function walk(node: Parent): void {
  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i]!;
    if (child.type === 'text') {
      const parts = splitMentions(child.value);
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
      walk(child);
    }
  }
}
