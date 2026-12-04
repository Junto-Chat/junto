import { DEFAULT_REACTIONS, ReactionEmoji, type Table, type UpdateTable } from '@junto/shared';
import { useState } from 'react';
import { cn } from '../../lib/cn';
import { Button } from '../ui/button';
import { SettingsSection } from '../ui/form';

/** Common picks to fill a slot with; any emoji can also be typed or pasted into a slot. */
// prettier-ignore
const PALETTE = [
  '👍', '👎', '❤️', '😂', '🎉', '✅', '❌', '👀', '🚀', '🔥', '💯', '🙏', '👏', '🤔', '😅', '😍',
  '😮', '😢', '😡', '🙌', '💪', '🤝', '⭐', '⚡', '🐛', '🛠️', '📌', '⏳', '🧪', '🚢', '💡', '☕',
];

const segment = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
/** The last single emoji in what was typed or pasted, or null. */
function lastEmoji(text: string): string | null {
  const parts = [...segment.segment(text)].map((s) => s.segment);
  for (let i = parts.length - 1; i >= 0; i--) {
    if (ReactionEmoji.safeParse(parts[i]).success) return parts[i]!;
  }
  return null;
}

/** ADR 0042: the five quick reactions offered under messages at this table. */
export function ReactionSettings({
  table,
  update,
}: {
  table: Table;
  update: (patch: UpdateTable) => void;
}) {
  const [picks, setPicks] = useState<string[]>(table.reactions);
  const [slot, setSlot] = useState(0);
  const put = (i: number, emoji: string) => {
    setPicks((p) => p.map((e, j) => (j === i ? emoji : e)));
    setSlot((i + 1) % picks.length);
  };
  const unique = new Set(picks).size === picks.length;
  const dirty = picks.join() !== table.reactions.join();
  const isDefault = table.reactions.join() === DEFAULT_REACTIONS.join();
  return (
    <SettingsSection
      title="Reactions"
      description="The five emoji offered when someone reacts to a message here. Pick a slot, then an emoji below, or type or paste any emoji into it."
    >
      <div className="flex flex-wrap items-center gap-2">
        {picks.map((e, i) => (
          <input
            key={i}
            value={e}
            aria-label={`Reaction ${i + 1}`}
            onFocus={() => setSlot(i)}
            onChange={(ev) => {
              const next = lastEmoji(ev.target.value);
              if (next) put(i, next);
            }}
            className={cn(
              'size-10 rounded-lg border bg-background text-center text-xl outline-none',
              slot === i ? 'border-brand ring-2 ring-brand/30' : 'border-input',
            )}
          />
        ))}
        <div className="ml-auto flex gap-2">
          {!isDefault && (
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              onClick={() => {
                setPicks([...DEFAULT_REACTIONS]);
                update({ reactions: null });
              }}
            >
              Reset
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            disabled={!dirty || !unique}
            onClick={() => update({ reactions: picks })}
          >
            Save
          </Button>
        </div>
      </div>
      {!unique && <p className="text-xs text-destructive">Pick five different emoji.</p>}
      <div className="flex flex-wrap gap-0.5" aria-label="Emoji to choose from">
        {PALETTE.map((e) => (
          <button
            key={e}
            type="button"
            onClick={() => put(slot, e)}
            className="flex size-8 items-center justify-center rounded-md text-lg hover:bg-accent"
            aria-label={`Use ${e}`}
          >
            {e}
          </button>
        ))}
      </div>
    </SettingsSection>
  );
}
