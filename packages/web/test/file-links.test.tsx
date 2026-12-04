import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { splitFileLinks } from '../src/lib/file-links';
import { Markdown } from '../src/lib/markdown';

describe('file links', () => {
  it('finds path:line references', () => {
    const parts = splitFileLinks('see src/api.ts:42 and ./README.md:3:7, not v1.2:3 or 10.5:3');
    expect(parts.filter((p) => p.type === 'link')).toEqual([
      { type: 'link', path: 'src/api.ts', line: 42, text: 'src/api.ts:42' },
      { type: 'link', path: 'README.md', line: 3, text: './README.md:3:7' },
    ]);
  });

  it('ignores URLs and times', () => {
    expect(
      splitFileLinks('https://example.com/a.js:80 at 10:30').some((p) => p.type === 'link'),
    ).toBe(false);
  });

  it('renders as buttons in text and whole inline code, but not in code blocks or links', () => {
    const html = renderToStaticMarkup(
      <Markdown
        text={
          'edit `src/a.ts:3` and lib/b.py:10\n\n```\nsrc/c.ts:1\n```\n\n[x](https://e.com) [src/d.ts:4](https://e.com)'
        }
        renderMention={() => null}
        onFileLink={() => {}}
      />,
    );
    expect(html).toContain('title="Open src/a.ts at line 3"');
    expect(html).toContain('title="Open lib/b.py at line 10"');
    expect(html).not.toContain('Open src/c.ts');
    expect(html).not.toContain('Open src/d.ts');
  });
});
