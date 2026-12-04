import { describe, expect, it } from 'vitest';
import { formatMention, newId, parseMentions, renderMentions, splitMentions } from '../src';

const john = newId();
const stef = newId();

describe('mentions', () => {
  it('formats tokens', () => {
    expect(formatMention('user', john)).toBe(`<@user:${john}>`);
    expect(formatMention('ai', john)).toBe(`<@ai:${john}>`);
  });

  it('parses tokens in order, deduplicated, ignoring malformed ones', () => {
    const body = `hi <@ai:${john}> and <@user:${stef}>, again <@ai:${john}> <@bot:${john}> <@user:abc> <@user:${john.toLowerCase()}>`;
    expect(parseMentions(body)).toEqual([
      { kind: 'ai', userId: john },
      { kind: 'user', userId: stef },
    ]);
    expect(parseMentions('no mentions @John')).toEqual([]);
  });

  it('treats the same user as human and as AI separately', () => {
    expect(parseMentions(`<@user:${john}> <@ai:${john}>`)).toHaveLength(2);
  });

  it('renders plain text names, with a fallback for unknown users', () => {
    const names = (m: { kind: string; userId: string }) =>
      m.userId === john ? (m.kind === 'ai' ? "John's Claude" : 'John') : undefined;
    expect(renderMentions(`<@ai:${john}> ask <@user:${john}> and <@user:${stef}>`, names)).toBe(
      "@John's Claude ask @John and @unknown",
    );
  });

  it('splits a body into text and mention parts', () => {
    expect(splitMentions(`a <@user:${john}> b`)).toEqual([
      { type: 'text', text: 'a ' },
      { type: 'mention', mention: { kind: 'user', userId: john } },
      { type: 'text', text: ' b' },
    ]);
    expect(splitMentions(`<@ai:${stef}>`)).toEqual([
      { type: 'mention', mention: { kind: 'ai', userId: stef } },
    ]);
    expect(splitMentions('')).toEqual([]);
  });
});
