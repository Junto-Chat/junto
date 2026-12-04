import type { AiAvatar } from '@junto/shared';

/** How each preset AI avatar looks (ids: packages/shared/src/ai-avatars.ts). */
export const AI_AVATAR_STYLE: Record<AiAvatar, { glyph: string; label: string; tile: string }> = {
  spark: { glyph: '✦', label: 'Spark', tile: 'bg-ai/15 text-ai' },
  robot: { glyph: '🤖', label: 'Robot', tile: 'bg-info/15' },
  owl: { glyph: '🦉', label: 'Owl', tile: 'bg-warning/15' },
  fox: { glyph: '🦊', label: 'Fox', tile: 'bg-orange-500/20' },
  cat: { glyph: '🐱', label: 'Cat', tile: 'bg-yellow-500/20' },
  octopus: { glyph: '🐙', label: 'Octopus', tile: 'bg-pink-500/20' },
  rocket: { glyph: '🚀', label: 'Rocket', tile: 'bg-indigo-500/20' },
  brain: { glyph: '🧠', label: 'Brain', tile: 'bg-rose-500/20' },
  ghost: { glyph: '👻', label: 'Ghost', tile: 'bg-muted-foreground/30' },
  alien: { glyph: '👽', label: 'Alien', tile: 'bg-lime-500/20' },
  dragon: { glyph: '🐉', label: 'Dragon', tile: 'bg-success/15' },
  wizard: { glyph: '🧙', label: 'Wizard', tile: 'bg-purple-500/20' },
};
