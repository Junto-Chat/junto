import type {
  Agent,
  AiAvatar,
  AiStatus,
  ConversationState,
  Me,
  Message,
  PresenceEntry,
  PublicUser,
  Table,
  ServerToWeb,
  UpdateTable,
  WebToServer,
} from '@junto/shared';
import { create } from 'zustand';
import { api } from '../api/client';
import type { SocketStatus } from '../api/ws';

export type SettingsTab = 'profile' | 'appearance' | 'table' | 'server';

export type TableMessages = {
  items: Message[];
  hasMore: boolean;
  loadingOlder: boolean;
  compressionCutoff?: string;
  compressionTriggerId?: string;
};

type State = {
  me: Me | null;
  /** The Room's name (the whole room server, ADR 0027). */
  roomName: string | null;
  users: Record<string, PublicUser>;
  /** ADR 0045: everyone's AI agents by id (a person's first agent has their id). */
  agents: Record<string, Agent>;
  tables: Table[];
  showArchived: boolean;
  currentTableId: string | null;
  messages: Record<string, TableMessages>;
  presence: Record<string, PresenceEntry>;
  /** tableId → userId → expiry timestamp */
  typing: Record<string, Record<string, number>>;
  replyTo: Message | null;
  /** Bumped on ports.updated so the ports list refetches. */
  portsVersion: number;
  /** Each table's live AI conversation (ADR 0033), from conversation.updated events and fetches. */
  conversations: Record<string, ConversationState | null>;
  /** The Settings dialog, open on this tab (null = closed). */
  settingsTab: SettingsTab | null;
  /** Whispers (ADR 0034): this user's private conversation with their AI, per table. Never in `messages`. */
  whispers: Record<string, Message[]>;
  whisperOpen: boolean;
  /** Your AI's sessions at the current table (`/sessions`, ADR 0020). */
  sessionsOpen: boolean;
  setSessionsOpen: (open: boolean) => void;
  setWhisperOpen: (open: boolean) => void;
  loadWhispers: (tableId: string) => Promise<void>;
  sendWhisper: (tableId: string, body: string) => Promise<void>;
  openSettings: (tab: SettingsTab | null) => void;
  /** ownerId → AI status and queue length (ai.status events). */
  ai: Record<string, { status: AiStatus; queue: number; tableIds: string[] }>;
  /** A prepared composer text (e.g. "Ask my AI to create a setup script"). */
  draft: {
    tableId: string;
    nonce: number;
    text: string;
    picks: { label: string; token: string }[];
  } | null;
  socket: SocketStatus;
  error: string | null;
  send: (event: WebToServer) => void;
};

type Actions = {
  bootstrap: () => Promise<void>;
  setSender: (send: (event: WebToServer) => void) => void;
  setSocketStatus: (s: SocketStatus) => void;
  refetchAll: () => Promise<void>;
  loadTables: () => Promise<void>;
  refreshUsers: () => Promise<void>;
  refreshAgents: () => Promise<void>;
  setShowArchived: (v: boolean) => Promise<void>;
  selectTable: (tableId: string | null) => void;
  loadLatest: (tableId: string) => Promise<void>;
  loadOlder: (tableId: string) => Promise<void>;
  sendMessage: (
    tableId: string,
    body: string,
    attachmentIds?: string[],
    opts?: { noAi?: boolean },
  ) => Promise<void>;
  createTable: (name: string, cloneUrl?: string) => Promise<Table>;
  updateTable: (id: string, patch: UpdateTable) => Promise<void>;
  markRead: (tableId: string) => void;
  setReplyTo: (m: Message | null) => void;
  setDraft: (d: State['draft']) => void;
  sendTyping: (tableId: string) => void;
  applyEvent: (event: ServerToWeb) => void;
  setError: (e: string | null) => void;
};

const TYPING_TTL_MS = 5_000;
let tablesSeq = 0;
/** /t/<slug>; /r/<slug> (before tables were called tables) still works. */
export const TABLE_PATH = /^\/[tr]\/([a-z0-9-]+)$/;

function mergeMessages(existing: Message[], incoming: Message[]): Message[] {
  const byId = new Map(existing.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function mentionsMe(m: Message, meId: string | undefined): boolean {
  return !!meId && (m.meta?.mentions ?? []).some((x) => x.userId === meId);
}

export const useApp = create<State & Actions>()((set, get) => ({
  me: null,
  roomName: null,
  users: {},
  agents: {},
  tables: [],
  showArchived: false,
  currentTableId: null,
  messages: {},
  presence: {},
  typing: {},
  replyTo: null,
  ai: {},
  portsVersion: 0,
  conversations: {},
  settingsTab: null,
  whispers: {},
  whisperOpen: false,
  sessionsOpen: false,
  setSessionsOpen: (sessionsOpen) => set({ sessionsOpen }),
  setWhisperOpen: (whisperOpen) => set({ whisperOpen }),
  async loadWhispers(tableId) {
    const page = await api.whispers(tableId);
    set((s) => ({
      whispers: {
        ...s.whispers,
        [tableId]: mergeMessages(s.whispers[tableId] ?? [], page.messages),
      },
    }));
  },
  async sendWhisper(tableId, body) {
    const m = await api.whisper(tableId, body);
    set((s) => ({
      whispers: { ...s.whispers, [tableId]: mergeMessages(s.whispers[tableId] ?? [], [m]) },
    }));
  },
  openSettings: (settingsTab) => set({ settingsTab }),
  draft: null,
  socket: 'connecting',
  error: null,
  send: () => {},

  async bootstrap() {
    const [me] = await Promise.all([
      api.me(),
      get().refreshUsers(),
      get().refreshAgents(),
      get().loadTables(),
    ]);
    set({ me });
    void api
      .serverSettings()
      .then((s) => set({ roomName: s.roomName }))
      .catch(() => {});
    // Deep link: /t/<slug>
    const slug = TABLE_PATH.exec(location.pathname)?.[1];
    const table = get().tables.find((r) => r.slug === slug) ?? get().tables[0];
    // Don't override a table the user already picked (or created) while we were loading.
    if (table && !get().currentTableId) get().selectTable(table.id);
  },

  setSender: (send) => set({ send }),
  setSocketStatus: (socket) => set({ socket }),

  async refetchAll() {
    // After a reconnect: reload everything visible instead of replaying events.
    await Promise.all([get().refreshUsers(), get().refreshAgents(), get().loadTables()]);
    const tableId = get().currentTableId;
    if (tableId) await get().loadLatest(tableId);
  },

  async loadTables() {
    // Requests can finish out of order (a slow first load vs. a later refresh): keep the newest.
    const seq = ++tablesSeq;
    const { tables } = await api.tables(get().showArchived);
    if (seq === tablesSeq) set({ tables });
  },

  async refreshUsers() {
    const { users } = await api.users();
    set({ users: Object.fromEntries(users.map((u) => [u.id, u])) });
  },

  async refreshAgents() {
    // Older servers have no agents API: everyone's AI is their only agent.
    const list = await api.agents().then(
      (r) => r.agents,
      () => [],
    );
    set({ agents: Object.fromEntries(list.map((a) => [a.id, a])) });
  },

  async setShowArchived(v) {
    set({ showArchived: v });
    await get().loadTables();
  },

  selectTable(tableId) {
    set({ currentTableId: tableId, replyTo: null });
    const table = get().tables.find((r) => r.id === tableId);
    const path = table ? `/t/${table.slug}` : '/';
    if (location.pathname !== path) history.pushState(null, '', path);
    if (tableId)
      void get()
        .loadLatest(tableId)
        .catch((err: unknown) => get().setError(String(err)));
  },

  async loadLatest(tableId) {
    const page = await api.messages(tableId);
    set((s) => {
      const current = s.messages[tableId];
      const cutoff = page.compressionCutoff;
      const trigger = page.compressionTriggerId ?? cutoff;
      if (current?.compressionTriggerId && current.compressionTriggerId > (trigger ?? ''))
        return {};
      const preserveHistory = current && current.compressionTriggerId === trigger;
      const existing = current?.items ?? [];
      return {
        messages: {
          ...s.messages,
          [tableId]: {
            items: mergeMessages(
              !preserveHistory && cutoff ? existing.filter((m) => m.id >= cutoff) : existing,
              page.messages,
            ),
            hasMore: preserveHistory ? current.hasMore : page.hasMore,
            loadingOlder: preserveHistory ? current.loadingOlder : false,
            ...(cutoff ? { compressionCutoff: cutoff } : {}),
            ...(trigger ? { compressionTriggerId: trigger } : {}),
          },
        },
      };
    });
  },

  async loadOlder(tableId) {
    const current = get().messages[tableId];
    if (!current || !current.hasMore || current.loadingOlder) return;
    set((s) => ({ messages: { ...s.messages, [tableId]: { ...current, loadingOlder: true } } }));
    try {
      const page = await api.messages(tableId, current.items[0]?.id ?? current.compressionCutoff);
      set((s) => {
        const latest = s.messages[tableId];
        if (!latest || latest.compressionTriggerId !== current.compressionTriggerId) return {};
        return {
          messages: {
            ...s.messages,
            [tableId]: {
              ...latest,
              items: mergeMessages(latest.items, page.messages),
              hasMore: page.hasMore,
              loadingOlder: false,
            },
          },
        };
      });
    } catch (err) {
      set((s) => {
        const latest = s.messages[tableId];
        if (!latest || latest.compressionTriggerId !== current.compressionTriggerId) return {};
        return {
          messages: { ...s.messages, [tableId]: { ...latest, loadingOlder: false } },
          error: String(err),
        };
      });
    }
  },

  async sendMessage(tableId, body, attachmentIds, opts) {
    const replyTo = get().replyTo;
    const message = await api.postMessage(tableId, {
      body,
      ...(opts?.noAi ? { noAi: true } : {}),
      ...(attachmentIds?.length ? { attachmentIds } : {}),
      ...(replyTo && replyTo.tableId === tableId ? { replyTo: replyTo.id } : {}),
    });
    set({ replyTo: null });
    get().applyEvent({ type: 'message.created', tableId, payload: { message }, ts: Date.now() });
  },

  async createTable(name, cloneUrl) {
    const table = cloneUrl
      ? await api.createTableFromRepo(name, cloneUrl)
      : await api.createTable(name);
    await get().loadTables();
    get().selectTable(table.id);
    return table;
  },

  async updateTable(id, patch) {
    await api.updateTable(id, patch);
    await get().loadTables();
    if (patch.archived && get().currentTableId === id && !get().showArchived) {
      get().selectTable(get().tables[0]?.id ?? null);
    }
  },

  markRead(tableId) {
    const items = get().messages[tableId]?.items;
    const last = items?.[items.length - 1];
    const table = get().tables.find((r) => r.id === tableId);
    if (!last || !table) return;
    if (table.lastReadMessageId && table.lastReadMessageId >= last.id && table.unreadCount === 0)
      return;
    get().send({
      type: 'table.read',
      tableId,
      payload: { lastReadMessageId: last.id },
      ts: Date.now(),
    });
    set((s) => ({
      tables: s.tables.map((r) =>
        r.id === tableId
          ? { ...r, unreadCount: 0, hasUnreadMention: false, lastReadMessageId: last.id }
          : r,
      ),
    }));
  },

  setReplyTo: (replyTo) => set({ replyTo }),
  setDraft: (draft) => set({ draft }),

  sendTyping(tableId) {
    get().send({ type: 'typing', tableId, payload: {}, ts: Date.now() });
  },

  applyEvent(event) {
    const meId = get().me?.id;
    switch (event.type) {
      case 'message.created': {
        const m = event.payload.message;
        if (meId && m.meta?.handoff?.ownerId === meId && get().currentTableId === m.tableId) {
          void get()
            .loadLatest(m.tableId)
            .catch((err: unknown) => get().setError(String(err)));
        }
        if (m.privateTo) {
          set((s) => ({
            whispers: {
              ...s.whispers,
              [m.tableId]: mergeMessages(s.whispers[m.tableId] ?? [], [m]),
            },
          }));
          return;
        }
        const known = get().tables.some((r) => r.id === m.tableId);
        if (!known) {
          void get().loadTables();
          return;
        }
        const already = get().messages[m.tableId]?.items.some((x) => x.id === m.id);
        // Clone progress is announced with system messages: pick up the new repo status.
        if (
          m.kind === 'system' &&
          get().tables.find((r) => r.id === m.tableId)?.repoStatus === 'cloning'
        ) {
          void get().loadTables();
        }
        set((s) => {
          const tableMsgs = s.messages[m.tableId];
          const fromMe = m.authorUserId === meId;
          return {
            messages: tableMsgs
              ? {
                  ...s.messages,
                  [m.tableId]: { ...tableMsgs, items: mergeMessages(tableMsgs.items, [m]) },
                }
              : s.messages,
            tables:
              already || fromMe
                ? s.tables
                : s.tables.map((r) =>
                    r.id === m.tableId && m.kind !== 'ai_activity'
                      ? {
                          ...r,
                          unreadCount: r.unreadCount + 1,
                          hasUnreadMention: r.hasUnreadMention || mentionsMe(m, meId),
                        }
                      : r,
                  ),
            // A message from someone ends their typing indicator.
            typing: m.authorUserId
              ? {
                  ...s.typing,
                  [m.tableId]: Object.fromEntries(
                    Object.entries(s.typing[m.tableId] ?? {}).filter(([u]) => u !== m.authorUserId),
                  ),
                }
              : s.typing,
          };
        });
        return;
      }
      case 'message.updated': {
        const m = event.payload.message;
        if (m.privateTo) {
          set((s) => ({
            whispers: {
              ...s.whispers,
              [m.tableId]: mergeMessages(s.whispers[m.tableId] ?? [], [m]),
            },
          }));
          return;
        }
        set((s) => {
          const tableMsgs = s.messages[m.tableId];
          if (!tableMsgs || m.id < (tableMsgs.items[0]?.id ?? tableMsgs.compressionCutoff ?? ''))
            return {};
          return {
            messages: {
              ...s.messages,
              [m.tableId]: { ...tableMsgs, items: mergeMessages(tableMsgs.items, [m]) },
            },
          };
        });
        return;
      }
      case 'conversation.updated':
        set((s) => ({
          conversations: {
            ...s.conversations,
            [event.payload.tableId]: event.payload.conversation,
          },
        }));
        return;
      case 'ports.updated':
        set((s) => ({ portsVersion: s.portsVersion + 1 }));
        return;
      case 'ai.status': {
        const { ownerId, agentId, status, queue, tableId, tableIds } = event.payload;
        // Older servers send only tableId (one table at a time), and no agentId (their only AI).
        const where = tableIds ?? (tableId ? [tableId] : []);
        const id = agentId ?? ownerId;
        set((s) => ({ ai: { ...s.ai, [id]: { status, queue, tableIds: where } } }));
        return;
      }
      case 'agents.updated':
        set({ agents: Object.fromEntries(event.payload.agents.map((a) => [a.id, a])) });
        return;
      case 'presence.updated': {
        set({ presence: Object.fromEntries(event.payload.users.map((u) => [u.userId, u])) });
        // Presence is also the signal that names may have changed.
        void get().refreshUsers();
        return;
      }
      case 'typing': {
        const tableId = event.tableId;
        if (!tableId || event.payload.userId === meId) return;
        set((s) => ({
          typing: {
            ...s.typing,
            [tableId]: { ...s.typing[tableId], [event.payload.userId]: Date.now() + TYPING_TTL_MS },
          },
        }));
        return;
      }
      default:
        // ai.status and fs.changed arrive in later milestones.
        return;
    }
  },

  setError: (error) => set({ error }),
}));

/**
 * ADR 0045: an agent's name and avatar by id, falling back to a person's AI (their first agent has their
 * id, and older servers have no agents list).
 */
export function agentInfo(
  s: Pick<State, 'agents' | 'users'>,
  id: string,
): { id: string; ownerId: string; name: string; avatar: AiAvatar | null } | null {
  const a = s.agents[id];
  if (a) return { id, ownerId: a.ownerId, name: a.name, avatar: a.avatar };
  const u = s.users[id];
  return u ? { id, ownerId: u.id, name: u.aiName, avatar: u.aiAvatar } : null;
}

/** Which of my agents answers my untagged messages and whispers at this table. */
export function myMainAgent(
  s: Pick<State, 'agents' | 'users' | 'me' | 'tables'>,
  tableId: string | null,
): { id: string; name: string; avatar: AiAvatar | null } | null {
  if (!s.me) return null;
  const chosen = tableId ? s.tables.find((t) => t.id === tableId)?.myMainAgentId : null;
  const a = (chosen && s.agents[chosen]) || s.agents[s.me.id];
  return a
    ? { id: a.id, name: a.name, avatar: a.avatar }
    : { id: s.me.id, name: s.me.aiName, avatar: s.me.aiAvatar };
}
