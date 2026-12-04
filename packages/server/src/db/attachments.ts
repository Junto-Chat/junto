import type { Db } from './index';

/** ADR 0031: an uploaded file, attached to at most one message. */
export type AttachmentRow = {
  id: string;
  table_id: string;
  uploader_id: string;
  name: string;
  mime: string;
  size: number;
  image: number;
  workspace_name: string | null;
  message_id: string | null;
  created_at: number;
};

export function createAttachments(db: Db, now: () => number = Date.now) {
  const insert = db.prepare(
    `INSERT INTO attachments (id, table_id, uploader_id, name, mime, size, image, workspace_name, message_id, created_at)
     VALUES (@id, @table_id, @uploader_id, @name, @mime, @size, @image, @workspace_name, NULL, @created_at)`,
  );
  const byId = db.prepare<[string], AttachmentRow>('SELECT * FROM attachments WHERE id = ?');
  // Claim for a message only if still unattached (so one upload can't be attached twice).
  const attach = db.prepare(
    'UPDATE attachments SET message_id = ? WHERE id = ? AND message_id IS NULL',
  );
  return {
    create(a: Omit<AttachmentRow, 'message_id' | 'created_at'>): AttachmentRow {
      const row = { ...a, message_id: null, created_at: now() };
      insert.run(row);
      return row;
    },
    get: (id: string) => byId.get(id),
    attach: (id: string, messageId: string) => attach.run(messageId, id).changes === 1,
  };
}
export type Attachments = ReturnType<typeof createAttachments>;
