import { formatMention, newId, type Me, type Message, type Table } from '@junto/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp } from '../src/stores/app';

const meId = newId();
const otherId = newId();
const me: Me = {
  id: meId,
  login: 'me@x.y',
  displayName: 'Me',
  avatarUrl: null,
  aiName: "Me's Claude",
  aiAvatar: null,
  gitName: null,
  gitEmail: null,
  isHost: false,
  notifyPrefs: { mentions: true, aiTagAttempts: true, runs: true, setupFailures: true },
  aiCharacter: '',
};
const table = (id: string): Table => ({
  id,
  slug: 'r',
  name: 'r',
  repoPath: '/workspace/r',
  remoteUrl: null,
  defaultBranch: 'main',
  retentionDays: null,
  archived: false,
  autoSetup: false,
  aiReplies: 'tagged',
  autoCompressTokens: 100_000,
  reactions: ['👍', '❤️', '😂', '🎉', '✅'],
  icon: null,
  createdBy: meId,
  createdAt: 1,
  repoStatus: 'ready',
  unreadCount: 0,
  hasUnreadMention: false,
  lastReadMessageId: null,
});
const msg = (tableId: string, author: string, body = 'x'): Message => ({
  id: newId(),
  tableId,
  kind: 'chat',
  authorUserId: author,
  aiOwnerId: null,
  body,
  meta: body.includes('<@') ? { mentions: [{ kind: 'user', userId: meId }] } : null,
  replyTo: null,
  runId: null,
  createdAt: Date.now(),
  editedAt: null,
});
const created = (m: Message) => ({
  type: 'message.created' as const,
  tableId: m.tableId,
  payload: { message: m },
  ts: Date.now(),
});

describe('app store events', () => {
  const tableId = newId();
  beforeEach(() => {
    useApp.setState({
      me,
      tables: [table(tableId)],
      messages: { [tableId]: { items: [], hasMore: false, loadingOlder: false } },
      typing: {},
    });
  });

  it('appends new messages once (REST echo + WS event)', () => {
    const m = msg(tableId, otherId);
    useApp.getState().applyEvent(created(m));
    useApp.getState().applyEvent(created(m));
    expect(useApp.getState().messages[tableId]!.items).toHaveLength(1);
    expect(useApp.getState().tables[0]!.unreadCount).toBe(1);
  });

  it('counts mentions of me and ignores my own messages for unread', () => {
    useApp.getState().applyEvent(created(msg(tableId, meId)));
    expect(useApp.getState().tables[0]!.unreadCount).toBe(0);
    useApp
      .getState()
      .applyEvent(created(msg(tableId, otherId, `hey ${formatMention('user', meId)}`)));
    expect(useApp.getState().tables[0]).toMatchObject({ unreadCount: 1, hasUnreadMention: true });
  });

  it('keeps messages sorted by id', () => {
    const a = msg(tableId, otherId, 'a');
    const b = msg(tableId, otherId, 'b');
    useApp.getState().applyEvent(created(b));
    useApp.getState().applyEvent(created(a));
    expect(useApp.getState().messages[tableId]!.items.map((m) => m.body)).toEqual(['a', 'b']);
  });

  it('tracks typing for others and clears it when they post', () => {
    useApp.getState().applyEvent({ type: 'typing', tableId, payload: { userId: otherId }, ts: 1 });
    useApp.getState().applyEvent({ type: 'typing', tableId, payload: { userId: meId }, ts: 1 });
    expect(Object.keys(useApp.getState().typing[tableId] ?? {})).toEqual([otherId]);
    useApp.getState().applyEvent(created(msg(tableId, otherId)));
    expect(useApp.getState().typing[tableId]).toEqual({});
  });
});
