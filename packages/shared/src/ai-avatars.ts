import { z } from 'zod';

/**
 * Preset AI avatars members pick in Settings → Profile (SPEC F9). Ids only: the glyphs and colours
 * live in the web app. Presets, not uploads, so there's nothing user-supplied to render.
 */
export const AI_AVATARS = [
  'spark',
  'robot',
  'owl',
  'fox',
  'cat',
  'octopus',
  'rocket',
  'brain',
  'ghost',
  'alien',
  'dragon',
  'wizard',
] as const;

export const AiAvatar = z.enum(AI_AVATARS);
export type AiAvatar = z.infer<typeof AiAvatar>;
