import { z } from 'zod';
import { Ulid } from '../ids';

/**
 * ADR 0042: the quick picks offered under every message, unless the table chose its own five. Any single
 * emoji is accepted as a reaction.
 */
export const DEFAULT_REACTIONS = ['👍', '❤️', '😂', '🎉', '✅'] as const;
export const REACTION_PICKS = 5;
/** Different emoji on one message, at most. */
export const MAX_REACTION_KINDS = 20;

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** One emoji (with skin tones, ZWJ sequences, flags, keycaps), nothing else. */
export const ReactionEmoji = z
  .string()
  .min(1)
  .max(32)
  .regex(
    /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u200d|\ufe0f|\u20e3|[#*0-9])+$/u,
    'not an emoji',
  )
  .refine(
    (s) =>
      /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(s) &&
      [...graphemes.segment(s)].length === 1,
    'must be one emoji',
  );

/** One emoji on a message, and who reacted with it (oldest first). */
export const Reaction = z.object({ emoji: ReactionEmoji, userIds: z.array(Ulid) });
export type Reaction = z.infer<typeof Reaction>;

/** POST /api/messages/:id/reactions — add or remove your own reaction. */
export const SetReaction = z.object({ emoji: ReactionEmoji, on: z.boolean() });
export type SetReaction = z.infer<typeof SetReaction>;

export const MessageIdParams = z.object({ id: Ulid });

/** A table's five quick reactions (Table settings), all different. */
export const ReactionSet = z
  .array(ReactionEmoji)
  .length(REACTION_PICKS)
  .refine((a) => new Set(a).size === a.length, 'pick five different emoji');
