import type { AiAvatar } from '@junto/shared';
import { AI_AVATAR_STYLE } from '../lib/ai-avatars';
import { initials } from '../lib/format';

export function Avatar({
  name,
  url,
  size = 32,
  ai = false,
  aiAvatar = null,
}: {
  name: string;
  url?: string | null;
  size?: number;
  ai?: boolean;
  /** The owner's preset (Settings, Profile); null = the default AI mark. */
  aiAvatar?: AiAvatar | null;
}) {
  const style = { width: size, height: size, fontSize: size * 0.4 };
  if (url && !ai) {
    return (
      <img
        src={url}
        alt=""
        style={style}
        className="shrink-0 rounded-full object-cover"
        referrerPolicy="no-referrer"
      />
    );
  }
  const preset = ai ? AI_AVATAR_STYLE[aiAvatar ?? 'spark'] : null;
  const emoji = ai && aiAvatar !== null && aiAvatar !== 'spark';
  return (
    <div
      style={emoji ? { ...style, fontSize: size * 0.6 } : style}
      aria-hidden
      className={`flex shrink-0 items-center justify-center font-semibold ${
        preset ? `rounded-full ${preset.tile}` : 'rounded-full bg-brand/15 text-brand'
      }`}
    >
      {preset ? preset.glyph : initials(name)}
    </div>
  );
}
