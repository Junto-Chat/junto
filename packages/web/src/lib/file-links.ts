/** `path/to/file.ts:42` (optionally `:42:7`) in chat text becomes a link that opens the file. */
export const FILE_LINK =
  /(?<![\w/.-])((?:[\w.-]+\/)*[\w.-]+\.[A-Za-z][A-Za-z0-9]{0,9}):(\d{1,6})(?::\d{1,4})?(?![\w/])/g;

export type FileLinkPart =
  { type: 'text'; text: string } | { type: 'link'; path: string; line: number; text: string };

export function splitFileLinks(text: string): FileLinkPart[] {
  const parts: FileLinkPart[] = [];
  let last = 0;
  for (const m of text.matchAll(FILE_LINK)) {
    const path = m[1]!;
    if (path.startsWith('.') && !path.startsWith('./') && !path.includes('/')) continue; // e.g. ".5:3"
    if (/^\d+\.\d+$/.test(path)) continue; // version numbers like 1.2:3
    if (m.index > last) parts.push({ type: 'text', text: text.slice(last, m.index) });
    parts.push({ type: 'link', path: path.replace(/^\.\//, ''), line: Number(m[2]), text: m[0] });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ type: 'text', text: text.slice(last) });
  return parts;
}
