import { newId } from '@junto/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Markdown } from '../src/lib/markdown';

const render = (text: string) =>
  renderToStaticMarkup(
    <Markdown text={text} renderMention={(kind, id) => <b data-chip={`${kind}:${id}`} />} />,
  );

describe('chat markdown', () => {
  it('renders mention tokens as chips, but not inside code', () => {
    const id = newId();
    const html = render(`hi <@ai:${id}> and \`<@user:${id}>\``);
    expect(html).toContain(`data-chip="ai:${id}"`);
    expect(html).not.toContain(`data-chip="user:${id}"`);
    expect(html).toContain(`&lt;@user:${id}&gt;`);
  });

  it('renders plain AI names as chips when given the AIs, but not inside code', () => {
    const [sid, two, stef] = [newId(), newId(), newId()];
    const ais = [
      { id: sid, name: 'Sid' },
      { id: two, name: 'Sid Two' },
      { id: stef, name: "Stef's Claude" },
    ];
    const chips = (text: string, list?: typeof ais) =>
      [
        ...renderToStaticMarkup(
          <Markdown
            text={text}
            renderMention={(kind, id) => <b data-chip={`${kind}:${id}`} />}
            {...(list ? { ais: list } : {})}
          />,
        ).matchAll(/data-chip="ai:(\w+)"/g),
      ].map((m) => m[1]);
    expect(chips('**@sid**, over to you. @Sid Two and @Stef’s Claude next', ais)).toEqual([
      sid,
      two,
      stef,
    ]);
    expect(chips('`@Sid` @Sidney me@sid.dev Sid', ais)).toEqual([]);
    expect(chips('@Sid')).toEqual([]);
  });

  it('does not render raw HTML', () => {
    const html = render('<img src=x onerror=alert(1)> <script>alert(1)</script>');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script');
  });

  it('drops javascript: links and opens others in a new tab', () => {
    expect(render('[x](javascript:alert(1))')).not.toContain('javascript:');
    const html = render('[site](https://example.com)');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it('highlights fenced code with a language and supports GFM tables', () => {
    expect(render('```ts\nconst a = 1;\n```')).toContain('hljs');
    expect(render('| a | b |\n|---|---|\n| 1 | 2 |')).toContain('<table>');
  });
});
