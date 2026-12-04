import type { Message, ServerToWeb } from '@junto/shared';
import { useApp } from '../stores/app';

/**
 * Browser notifications (SPEC F3/F9): only while the tab is hidden, only for what the user enabled,
 * and never asking for permission on page load.
 */
export function notifyFor(e: ServerToWeb): void {
  if (
    typeof Notification === 'undefined' ||
    Notification.permission !== 'granted' ||
    !document.hidden
  )
    return;
  const { me, users, tables } = useApp.getState();
  if (!me) return;
  const prefs = me.notifyPrefs;
  const table = (id: string) => tables.find((r) => r.id === id)?.name ?? 'Junto';
  const show = (title: string, body: string) =>
    new Notification(title, { body: body.slice(0, 200), tag: title });
  const mentionsMe = (m: Message) => (m.meta?.mentions ?? []).some((x) => x.userId === me.id);

  if (e.type === 'message.created') {
    const m = e.payload.message;
    if (m.authorUserId === me.id) return;
    if (m.kind === 'system' && /^Only .* can run /.test(m.body) && mentionsMe(m)) {
      if (prefs.aiTagAttempts) show(`#${table(m.tableId)}`, m.body);
      return;
    }
    if (m.kind === 'chat' && mentionsMe(m) && prefs.mentions) {
      const who = m.authorUserId ? (users[m.authorUserId]?.displayName ?? 'Someone') : 'Someone';
      show(`${who} in #${table(m.tableId)}`, m.body.replace(/<@(user|ai):[0-9A-Z]{26}>/g, '@…'));
    }
  }
  if (e.type === 'message.updated') {
    const m = e.payload.message;
    if (
      m.kind === 'ai' &&
      m.aiOwnerId === me.id &&
      m.meta?.ai &&
      !m.meta.ai.streaming &&
      prefs.runs
    ) {
      show(
        `${me.aiName} ${m.meta.ai.status === 'completed' ? 'finished' : m.meta.ai.status}`,
        m.body,
      );
    }
    if (m.meta?.setup?.state === 'failed' && prefs.setupFailures)
      show(`Setup failed in #${table(m.tableId)}`, m.body);
  }
}

/** "(3) Junto": total unread across tables, also on the installed app's icon (ADR 0044). */
export function updateTitle(): void {
  const n = useApp.getState().tables.reduce((sum, r) => sum + r.unreadCount, 0);
  document.title = n > 0 ? `(${n}) Junto` : 'Junto';
  const nav = navigator as Navigator & {
    setAppBadge?: (n: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };
  void (n > 0 ? nav.setAppBadge?.(n) : nav.clearAppBadge?.())?.catch(() => {});
}
