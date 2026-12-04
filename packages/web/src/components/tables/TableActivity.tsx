import { useEffect, useState } from 'react';
import { useApp } from '../../stores/app';

const AI_LABEL = { thinking: 'thinking…', running: 'running…' } as const;

/**
 * Who's busy at a table, for the sidebar: AIs thinking or running there, and people typing there
 * (not you). E.g. "Sid · thinking…, Stef typing…". Empty when nothing's happening.
 */
export function TableActivity({ tableId }: { tableId: string }) {
  const meId = useApp((s) => s.me?.id);
  const users = useApp((s) => s.users);
  const agents = useApp((s) => s.agents);
  const ai = useApp((s) => s.ai);
  const presence = useApp((s) => s.presence);
  const typing = useApp((s) => s.typing[tableId]);
  const conv = useApp((s) => s.conversations[tableId]);
  const [now, setNow] = useState(() => Date.now());
  // A new typing event has a future expiry, so it shows even if `now` is stale; the tick then expires it.
  const anyTyping = Object.values(typing ?? {}).some((until) => until > now);
  useEffect(() => {
    if (!anyTyping) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [anyTyping]);

  const parts: string[] = [];
  if (conv?.state === 'active')
    parts.push(`AI conversation ${Math.min(conv.turns + 1, conv.maxTurns)}/${conv.maxTurns}`);
  // ADR 0045: every agent (older servers: each person's one AI, whose id is theirs).
  const all = Object.values(agents).length
    ? Object.values(agents).map((a) => ({ id: a.id, owner: a.ownerId, name: a.name }))
    : Object.values(users).map((u) => ({ id: u.id, owner: u.id, name: u.aiName }));
  for (const agent of all) {
    // ai.status events are fresher than presence; presence is the fallback (e.g. after a reconnect).
    const a = ai[agent.id];
    const p = agent.id === agent.owner ? presence[agent.owner] : undefined;
    const status = a?.status ?? p?.aiStatus;
    const where = a ? a.tableIds : (p?.aiTableIds ?? (p?.aiTableId ? [p.aiTableId] : []));
    if ((status === 'thinking' || status === 'running') && where.includes(tableId))
      parts.push(`${agent.name} · ${AI_LABEL[status]}`);
  }
  for (const [id, until] of Object.entries(typing ?? {})) {
    if (id !== meId && until > now) parts.push(`${users[id]?.displayName ?? 'Someone'} typing…`);
  }
  if (parts.length === 0) return null;
  return (
    <span
      className="min-w-0 max-w-[55%] shrink truncate text-xs font-normal text-muted-foreground"
      title={parts.join(', ')}
    >
      {parts.join(', ')}
    </span>
  );
}
