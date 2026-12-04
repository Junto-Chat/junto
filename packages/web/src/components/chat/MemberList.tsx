import type { AiAvatar } from '@junto/shared';
import { useApp } from '../../stores/app';
import { Avatar } from '../Avatar';

const AI_STATUS_LABEL = {
  offline: 'offline',
  idle: 'idle',
  thinking: 'thinking…',
  running: 'running…',
  error: 'error',
};

const AI_DOT: Record<keyof typeof AI_STATUS_LABEL, string> = {
  offline: 'bg-muted-foreground/40',
  idle: 'bg-success',
  thinking: 'bg-ai animate-pulse',
  running: 'bg-info animate-pulse',
  error: 'bg-destructive',
};

function AiRow(p: {
  aiName: string;
  aiAvatar: AiAvatar | null;
  status: keyof typeof AI_STATUS_LABEL;
  queue: number;
  userId: string;
}) {
  return (
    <div
      className="ml-8 mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground"
      data-testid={`ai-status-${p.userId}`}
    >
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${AI_DOT[p.status]}`} title={p.status} />
      <Avatar name={p.aiName} ai aiAvatar={p.aiAvatar} size={16} />
      <span className="min-w-0 truncate">{p.aiName}</span>
      {/* Offline needs no word: the grey dot says it. */}
      {p.status !== 'offline' && (
        <span className="shrink-0 whitespace-nowrap">· {AI_STATUS_LABEL[p.status]}</span>
      )}
      {p.queue > 0 && (
        <span className="shrink-0 whitespace-nowrap text-warning">· queued ({p.queue})</span>
      )}
    </div>
  );
}

export function MemberList() {
  // ai.status events are fresher than presence; presence is the fallback.
  const ai = useApp((s) => s.ai);
  const users = useApp((s) => s.users);
  const agents = useApp((s) => s.agents);
  const presence = useApp((s) => s.presence);
  const list = Object.values(users).sort(
    (a, b) =>
      Number(presence[b.id]?.online ?? false) - Number(presence[a.id]?.online ?? false) ||
      a.displayName.localeCompare(b.displayName),
  );
  return (
    <section className="pt-3">
      {/* Same header row and spacing as the Tables section above (its row holds a 24px + button). */}
      <div className="flex h-6 items-center px-2 pb-1">
        <h2 className="font-sans text-[13px] font-semibold text-muted-foreground">People</h2>
      </div>
      <ul className="space-y-2 px-2 pt-1.5">
        {list.map((u) => {
          const p = presence[u.id];
          return (
            <li key={u.id} className="text-sm">
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Avatar name={u.displayName} url={u.avatarUrl} size={22} />
                  <span
                    className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-sidebar ${
                      p?.online ? 'bg-success' : 'bg-muted-foreground/40'
                    }`}
                    title={p?.online ? 'online' : 'offline'}
                  />
                </div>
                <span className={p?.online ? 'font-medium' : 'text-muted-foreground'}>
                  {u.displayName}
                </span>
              </div>
              {/* ADR 0045: each of their agents (older servers: their one AI). */}
              {(() => {
                const own = Object.values(agents).filter((a) => a.ownerId === u.id);
                const rows = own.length ? own : [{ id: u.id, name: u.aiName, avatar: u.aiAvatar }];
                return rows.map((a) => (
                  <AiRow
                    key={a.id}
                    aiName={a.name}
                    aiAvatar={a.avatar}
                    status={
                      ai[a.id]?.status ??
                      (a.id === u.id ? p?.aiStatus : p?.helperConnected ? 'idle' : 'offline') ??
                      'offline'
                    }
                    queue={ai[a.id]?.queue ?? 0}
                    userId={a.id}
                  />
                ));
              })()}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
