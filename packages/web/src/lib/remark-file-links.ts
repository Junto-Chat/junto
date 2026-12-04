import type { Parent, Root, RootContent } from 'mdast';
import { FILE_LINK, splitFileLinks } from './file-links';

/**
 * Turn `src/api.ts:42` (plain text or a whole inline-code span) into
 * `<span data-file-link="src/api.ts:42">`, rendered as a button that opens the file.
 * Links inside real Markdown links and code blocks are left alone.
 */
export function remarkFileLinks() {
  return (tree: Root) => walk(tree);
}

function linkNode(path: string, line: number, label: RootContent): RootContent {
  return {
    ...label,
    data: { hName: 'span', hProperties: { dataFileLink: `${path}:${line}` } },
  };
}

function walk(node: Parent): void {
  if (node.type === 'link' || node.type === 'linkReference') return;
  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i]!;
    if (child.type === 'inlineCode') {
      const parts = splitFileLinks(child.value);
      const only = parts.length === 1 ? parts[0] : undefined;
      if (only?.type === 'link') node.children[i] = linkNode(only.path, only.line, child);
    } else if (child.type === 'text') {
      if (!new RegExp(FILE_LINK.source).test(child.value)) continue;
      const parts = splitFileLinks(child.value);
      const nodes = parts.map((p): RootContent =>
        p.type === 'text'
          ? { type: 'text', value: p.text }
          : linkNode(p.path, p.line, { type: 'text', value: p.text }),
      );
      node.children.splice(i, 1, ...nodes);
      i += nodes.length - 1;
    } else if ('children' in child) {
      walk(child);
    }
  }
}
