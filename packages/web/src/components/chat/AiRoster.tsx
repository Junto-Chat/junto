import { Avatar } from '../Avatar';
import { cn } from '../../lib/cn';
import { useApp } from '../../stores/app';

/**
 * Every AI in the room for an AI conversation (ADR 0033): the ones taking part at this table with their
 * avatar and name, the ones that haven't opted in greyed out. One entry per agent (ADR 0045).
 */
export function AiRoster({ members, size = 18 }: { members: string[]; size?: number }) {
  const users = useApp((s) => s.users);
  const agents = useApp((s) => s.agents);
  const list = Object.values(agents).length
    ? Object.values(agents).map((a) => ({
        id: a.id,
        name: a.name,
        avatar: a.avatar,
        owner: users[a.ownerId]?.displayName ?? 'its owner',
      }))
    : Object.values(users).map((u) => ({
        id: u.id,
        name: u.aiName,
        avatar: u.aiAvatar,
        owner: u.displayName,
      }));
  const all = list.sort(
    (a, b) =>
      Number(members.includes(b.id)) - Number(members.includes(a.id)) ||
      a.name.localeCompare(b.name),
  );
  if (all.length === 0) return null;
  return (
    <ul className="flex flex-wrap items-center gap-x-3 gap-y-1" aria-label="AIs in conversations">
      {all.map((a) => {
        const on = members.includes(a.id);
        return (
          <li
            key={a.id}
            className={cn('flex items-center gap-1.5', !on && 'opacity-45 grayscale')}
            title={on ? `${a.name} takes part` : `${a.name} hasn't opted in (${a.owner} can)`}
          >
            <Avatar name={a.name} ai aiAvatar={a.avatar} size={size} />
            <span className={cn('text-xs', on ? 'font-medium' : 'text-muted-foreground')}>
              {a.name}
            </span>
            <span className="sr-only">{on ? '(taking part)' : "(hasn't opted in)"}</span>
          </li>
        );
      })}
    </ul>
  );
}
