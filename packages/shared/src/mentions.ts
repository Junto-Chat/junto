import { z } from 'zod';
import { Ulid } from './ids';

/**
 * Mentions are stored in message bodies as tokens (ADR 0007):
 *   <@user:01J…>  a human
 *   <@ai:01J…>    that user's AI (the ID is the owner's user ID)
 */
export const MentionKind = z.enum(['user', 'ai']);
export type MentionKind = z.infer<typeof MentionKind>;

export const Mention = z.object({ kind: MentionKind, userId: Ulid });
export type Mention = z.infer<typeof Mention>;

const TOKEN = /<@(user|ai):([0-9A-HJKMNP-TV-Z]{26})>/g;

export function formatMention(kind: MentionKind, userId: string): string {
  return `<@${kind}:${userId}>`;
}

/** All mentions in a body, in order of first appearance, without duplicates. */
export function parseMentions(body: string): Mention[] {
  const seen = new Set<string>();
  const out: Mention[] = [];
  for (const [, kind, userId] of body.matchAll(TOKEN)) {
    const key = `${kind}:${userId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind: kind as MentionKind, userId: userId! });
  }
  return out;
}

export type MentionNames = (mention: Mention) => string | undefined;

/** Replace tokens with plain `@Name` text (for Claude, notifications, previews). */
export function renderMentions(body: string, names: MentionNames): string {
  return body.replace(TOKEN, (_whole, kind: MentionKind, userId: string) => {
    return `@${names({ kind, userId }) ?? 'unknown'}`;
  });
}

/** Split a body into text and mention parts, for renderers that draw chips. */
export type MentionPart = { type: 'text'; text: string } | { type: 'mention'; mention: Mention };

export function splitMentions(body: string): MentionPart[] {
  const parts: MentionPart[] = [];
  let last = 0;
  for (const m of body.matchAll(TOKEN)) {
    if (m.index > last) parts.push({ type: 'text', text: body.slice(last, m.index) });
    parts.push({ type: 'mention', mention: { kind: m[1] as MentionKind, userId: m[2]! } });
    last = m.index + m[0].length;
  }
  if (last < body.length) parts.push({ type: 'text', text: body.slice(last) });
  return parts;
}

/**
 * `@AIs` (any case) in a message: start an AI conversation with every AI opted in at the table
 * (ADR 0033). Plain text, not a token: typed, or picked from the mention suggestions.
 */
export function mentionsAllAis(body: string): boolean {
  return /(^|[\s(])@AIs\b/i.test(body);
}
