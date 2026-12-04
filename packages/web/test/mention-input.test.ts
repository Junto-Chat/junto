import { newId, type PublicUser } from '@junto/shared';
import { describe, expect, it } from 'vitest';
import {
  applyPicks,
  findMentionQuery,
  insertMention,
  mentionCandidates,
} from '../src/lib/mention-input';

const john: PublicUser = {
  id: newId(),
  displayName: 'John',
  avatarUrl: null,
  aiName: "John's Claude",
  aiAvatar: null,
};
const stef: PublicUser = {
  id: newId(),
  displayName: 'Stéf',
  avatarUrl: null,
  aiName: "Stéf's Claude",
  aiAvatar: null,
};

describe('mention input', () => {
  it('finds the query right after @', () => {
    expect(findMentionQuery('hi @jo', 6)).toEqual({ query: 'jo', start: 3 });
    expect(findMentionQuery('@', 1)).toEqual({ query: '', start: 0 });
    expect(findMentionQuery('mail a@b', 8)).toBeNull(); // not after whitespace
    expect(findMentionQuery('hi @jo there', 12)).toBeNull();
  });

  it('lists humans and AIs matching the query', () => {
    expect(mentionCandidates([john, stef], 'claude').map((c) => c.label)).toEqual([
      "John's Claude",
      "Stéf's Claude",
    ]);
    expect(mentionCandidates([john, stef], 'jo').map((c) => [c.kind, c.label])).toEqual([
      ['user', 'John'],
      ['ai', "John's Claude"],
    ]);
  });

  it('inserts a label and swaps it for a token on send', () => {
    const [ai] = mentionCandidates([john], "john's");
    const res = insertMention('hey @john', 4, 9, ai!);
    expect(res.text).toBe("hey @John's Claude ");
    expect(res.caret).toBe(res.text.length);
    const humanPick = insertMention('', 0, 0, mentionCandidates([john], 'John')[0]!).pick;
    // Longest labels first, so "@John" doesn't eat the start of "@John's Claude".
    expect(applyPicks("@John's Claude and @John, again @John", [humanPick, res.pick])).toBe(
      `<@ai:${john.id}> and <@user:${john.id}>, again <@user:${john.id}>`,
    );
  });

  it('leaves text alone when the label was deleted', () => {
    const pick = insertMention('', 0, 0, mentionCandidates([john], 'John')[0]!).pick;
    expect(applyPicks('no mention', [pick])).toBe('no mention');
  });
});

describe('@AIs (ADR 0033)', () => {
  const u = {
    id: '01JD0000000000000000000001',
    displayName: 'Sam',
    avatarUrl: null,
    aiName: 'Sid',
    aiAvatar: null,
  };
  it('is offered for "@a…" and inserted as plain text', () => {
    const [first] = mentionCandidates([u], 'ai');
    expect(first).toMatchObject({ label: 'AIs', all: true });
    expect(mentionCandidates([u], '').some((c) => c.all)).toBe(false);
    const r = insertMention('@ai', 0, 3, first!);
    expect(r.text).toBe('@AIs ');
    expect(r.pick).toEqual({ label: '@AIs', token: '@AIs' });
  });
});
