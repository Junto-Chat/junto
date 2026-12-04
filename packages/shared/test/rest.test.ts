import { describe, expect, it } from 'vitest';
import {
  CreateMessage,
  CreateTable,
  LIMITS,
  Message,
  MessagePageQuery,
  newId,
  TableSlug,
  UpdateMe,
  UpdateTable,
  ReactionEmoji,
  capitalizeAiName,
} from '../src';

const message = () => ({
  id: newId(),
  tableId: newId(),
  kind: 'chat' as const,
  authorUserId: newId(),
  aiOwnerId: null,
  body: 'hello',
  meta: null,
  replyTo: null,
  runId: null,
  createdAt: Date.now(),
  editedAt: null,
});

describe('rest schemas', () => {
  it('parses a valid message', () => {
    expect(Message.parse(message()).body).toBe('hello');
  });

  it('rejects an unknown message kind', () => {
    expect(Message.safeParse({ ...message(), kind: 'shout' }).success).toBe(false);
  });

  it('limits message bodies by UTF-8 bytes, not characters', () => {
    const atLimit = 'a'.repeat(LIMITS.messageBodyBytes);
    expect(CreateMessage.safeParse({ body: atLimit }).success).toBe(true);
    expect(CreateMessage.safeParse({ body: `${atLimit}a` }).success).toBe(false);
    // 'é' is 2 bytes: half as many characters fit.
    const multiByte = 'é'.repeat(LIMITS.messageBodyBytes / 2 + 1);
    expect(CreateMessage.safeParse({ body: multiByte }).success).toBe(false);
  });

  it('rejects blank messages', () => {
    expect(CreateMessage.safeParse({ body: '   \n' }).success).toBe(false);
  });

  it('validates table slugs (they become directory names)', () => {
    for (const ok of ['a', 'my-table', 'api2', 'a'.repeat(40)]) {
      expect(TableSlug.safeParse(ok).success).toBe(true);
    }
    for (const bad of [
      '',
      '-a',
      'A',
      '../x',
      'a/b',
      '.hidden',
      '.junto-runtime',
      'a b',
      'a'.repeat(41),
    ]) {
      expect(TableSlug.safeParse(bad).success).toBe(false);
    }
  });

  it('CreateTable defaults repo to init-empty', () => {
    expect(CreateTable.parse({ name: ' x ' })).toEqual({ name: 'x', repo: {} });
  });

  it('MessagePageQuery coerces and bounds limit', () => {
    expect(MessagePageQuery.parse({})).toEqual({ limit: 50 });
    expect(MessagePageQuery.parse({ limit: '20' }).limit).toBe(20);
    expect(MessagePageQuery.safeParse({ limit: '101' }).success).toBe(false);
    expect(MessagePageQuery.safeParse({ before: 'x' }).success).toBe(false);
  });

  it('UpdateTable allows clearing retention with null', () => {
    expect(UpdateTable.parse({ retentionDays: null })).toEqual({ retentionDays: null });
    expect(UpdateTable.safeParse({ retentionDays: 0 }).success).toBe(false);
  });

  it('UpdateTable takes a raster data-URL icon or null, nothing else (ADR 0041)', () => {
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    expect(UpdateTable.parse({ icon: png })).toEqual({ icon: png });
    expect(UpdateTable.parse({ icon: null })).toEqual({ icon: null });
    for (const bad of [
      'data:image/svg+xml;base64,PHN2Zz4=',
      'https://example.com/x.png',
      'javascript:alert(1)',
      'data:image/png;base64,ab"cd',
      `data:image/png;base64,${'A'.repeat(60_000)}`,
    ])
      expect(UpdateTable.safeParse({ icon: bad }).success).toBe(false);
  });

  it('capitalizeAiName changes only the first letter', () => {
    expect(capitalizeAiName('chanice')).toBe('Chanice');
    expect(capitalizeAiName('mcBot')).toBe('McBot');
    expect(capitalizeAiName('ÿs')).toBe('Ÿs');
    expect(capitalizeAiName('🤖 bot')).toBe('🤖 bot');
    expect(capitalizeAiName('')).toBe('');
  });

  it('ReactionEmoji takes one emoji, not text (ADR 0042)', () => {
    for (const ok of ['👍', '❤️', '👍🏽', '🏳️‍🌈', '🇬🇧', '#️⃣'])
      expect(ReactionEmoji.safeParse(ok).success).toBe(true);
    for (const bad of ['', 'a', '1', '<b>', '👍 ok', '👍'.repeat(20)])
      expect(ReactionEmoji.safeParse(bad).success).toBe(false);
  });

  it('Message accepts long AI bodies but CreateMessage does not', () => {
    const long = 'a'.repeat(LIMITS.messageBodyBytes + 1);
    expect(Message.safeParse({ ...message(), kind: 'ai', body: long }).success).toBe(true);
    expect(CreateMessage.safeParse({ body: long }).success).toBe(false);
  });

  it('CreateTable accepts init-empty and clone', () => {
    expect(CreateTable.safeParse({ name: 'x', repo: {} }).success).toBe(true);
    expect(
      CreateTable.safeParse({ name: 'x', repo: { cloneUrl: 'https://github.com/a/b.git' } })
        .success,
    ).toBe(true);
    expect(CreateTable.safeParse({ name: 'x', repo: { cloneUrl: 'not a url' } }).success).toBe(
      false,
    );
  });

  it('UpdateMe strips unknown fields', () => {
    expect(UpdateMe.parse({ aiName: 'Bot', isAdmin: true })).toEqual({ aiName: 'Bot' });
  });
});
