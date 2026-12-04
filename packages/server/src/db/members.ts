import type { Db } from './index';

export function createMembers(db: Db, now: () => number = Date.now) {
  // Only ever moves forward: an older ID than the stored one is ignored (PLAN step 2.9).
  const markRead = db.prepare(
    `INSERT INTO table_members (table_id, user_id, joined_at, last_read_message_id)
     VALUES (@tableId, @userId, @now, @messageId)
     ON CONFLICT(table_id, user_id) DO UPDATE SET last_read_message_id = excluded.last_read_message_id
     WHERE table_members.last_read_message_id IS NULL
        OR excluded.last_read_message_id > table_members.last_read_message_id`,
  );
  return {
    markRead(tableId: string, userId: string, messageId: string): boolean {
      return markRead.run({ tableId, userId, messageId, now: now() }).changes > 0;
    },
  };
}
export type Members = ReturnType<typeof createMembers>;
