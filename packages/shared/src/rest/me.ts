import { z } from 'zod';
import { AiAvatar } from '../ai-avatars';

/** AI names start with a capital letter: "chanice" → "Chanice". Only the first letter changes. */
export function capitalizeAiName(name: string): string {
  const [first = '', ...rest] = [...name];
  return first.toLocaleUpperCase() + rest.join('');
}
import { Ulid } from '../ids';
import { NotifyPrefs } from './m8';

/** GET /api/me (SPEC §3.2, §5 users). */
export const Me = z.object({
  id: Ulid,
  login: z.string().min(1),
  displayName: z.string(),
  avatarUrl: z.string().nullable(),
  aiName: z.string(),
  /** Preset id; null = the default AI mark. */
  aiAvatar: AiAvatar.nullable(),
  gitName: z.string().nullable(),
  gitEmail: z.string().nullable(),
  isHost: z.boolean(),
  notifyPrefs: NotifyPrefs,
  /** ADR 0043: your notes on your AI's character; only you see them. */
  aiCharacter: z.string(),
});
export type Me = z.infer<typeof Me>;

/** ADR 0043: how long the character notes may be. */
export const AI_CHARACTER_MAX = 1000;

/** PATCH /api/me (SPEC §8.1). */
export const UpdateMe = z.object({
  displayName: z.string().trim().min(1).max(100).optional(),
  aiName: z.string().trim().min(1).max(100).optional(),
  /** null resets to the default AI mark. */
  aiAvatar: AiAvatar.nullable().optional(),
  gitName: z.string().trim().min(1).max(200).optional(),
  gitEmail: z.email().max(320).optional(),
  notifyPrefs: NotifyPrefs.optional(),
  /** Empty clears it. */
  aiCharacter: z.string().trim().max(AI_CHARACTER_MAX).optional(),
});
export type UpdateMe = z.infer<typeof UpdateMe>;

/** One entry of GET /api/users (ADR 0007). */
export const PublicUser = z.object({
  id: Ulid,
  displayName: z.string(),
  avatarUrl: z.string().nullable(),
  aiName: z.string(),
  aiAvatar: AiAvatar.nullable(),
});
export type PublicUser = z.infer<typeof PublicUser>;

export const UserList = z.object({ users: z.array(PublicUser) });
export type UserList = z.infer<typeof UserList>;
