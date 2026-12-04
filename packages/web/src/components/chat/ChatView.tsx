import { useState } from 'react';
import { useApp } from '../../stores/app';
import { SeatsMark } from '../brand/Logo';
import { Composer } from './Composer';
import { MessageList } from './MessageList';
import { TypingIndicator } from './TypingIndicator';
import { ConversationBar } from './ConversationBar';
import { WhisperPanel } from './WhisperPanel';
import { SessionsDrawer } from './SessionsDrawer';

export function ChatView() {
  const sessionsOpen = useApp((s) => s.sessionsOpen);
  const setSessionsOpen = useApp((s) => s.setSessionsOpen);
  const table = useApp((s) => s.tables.find((r) => r.id === s.currentTableId));
  // A prepared draft remounts the composer with that text.
  const draftNonce = useApp((s) =>
    s.draft && s.draft.tableId === s.currentTableId ? s.draft.nonce : 0,
  );
  // The read marker when the table was opened, so the "New" divider stays put while reading.
  const [opened, setOpened] = useState<{
    tableId: string;
    after: string | null | undefined;
  } | null>(null);
  if (table && opened?.tableId !== table.id) {
    setOpened({
      tableId: table.id,
      after: table.unreadCount > 0 ? table.lastReadMessageId : undefined,
    });
  }

  if (!table) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <SeatsMark className="size-14 text-foreground" />
        <h2 className="font-heading text-2xl font-bold">Pull up a chair</h2>
        <p className="max-w-sm text-sm text-muted-foreground">
          Create a table with the + next to Tables. Everyone brings their own AI; you all work on
          one shared workspace.
        </p>
      </div>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <ConversationBar tableId={table.id} />
      <WhisperPanel tableId={table.id} />
      {sessionsOpen && <SessionsDrawer onClose={() => setSessionsOpen(false)} />}
      <MessageList
        key={table.id}
        tableId={table.id}
        dividerAfter={opened?.tableId === table.id ? opened.after : undefined}
      />
      <TypingIndicator tableId={table.id} />
      <Composer
        key={`composer-${table.id}-${draftNonce}`}
        tableId={table.id}
        disabled={table.archived}
      />
    </div>
  );
}
