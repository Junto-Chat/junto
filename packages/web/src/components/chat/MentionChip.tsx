import type { MentionKind } from '@junto/shared';
import { agentInfo, useApp } from '../../stores/app';

export function MentionChip({ kind, userId }: { kind: MentionKind; userId: string }) {
  const user = useApp((s) => s.users[userId]);
  // ADR 0045: an AI mention names an agent.
  const agentName = useApp((s) => (kind === 'ai' ? agentInfo(s, userId)?.name : undefined));
  const meId = useApp((s) => s.me?.id);
  const name = (kind === 'ai' ? agentName : user?.displayName) ?? 'unknown';
  const isMe = userId === meId;
  return (
    <span
      className={`rounded px-1 py-px font-medium ${
        kind === 'ai'
          ? 'bg-ai/15 text-ai'
          : isMe
            ? 'bg-warning/15 text-warning'
            : 'bg-info/15 text-info'
      }`}
    >
      @{name}
    </span>
  );
}
