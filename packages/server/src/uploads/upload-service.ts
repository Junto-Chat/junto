import { promises as fs } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { newId, type Attachment } from '@junto/shared';
import type { AttachmentRow } from '../db/attachments';
import { assertOpenedInside, assertRuntimeDir, O, PathError } from '../fs/safe-path';
import { badRequest, notFound } from '../http-errors';
import type { Services } from '../services';
import { createFileSafe, mkdirSafe, writeFileSafe } from '../fs/safe-fs';
import { assertTableRoot } from '../fs/safe-path';

/** The image types shown inline, recognised by their bytes (never by name or declared type). */
export function sniffImage(
  b: Buffer,
): 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | null {
  if (
    b.length >= 8 &&
    b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 6 && /^GIF8[79]a$/.test(b.subarray(0, 6).toString('latin1'))) return 'image/gif';
  if (
    b.length >= 12 &&
    b.subarray(0, 4).toString('latin1') === 'RIFF' &&
    b.subarray(8, 12).toString('latin1') === 'WEBP'
  )
    return 'image/webp';
  return null;
}

/** A display name that is safe as a file name: letters, digits, . _ - (spaces become _). */
export function safeName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? '';
  const clean = base
    .normalize('NFKD')
    .replace(/[^\w.\- ]+/g, '')
    .replace(/\s+/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 100);
  return clean || 'file';
}

export const toAttachment = (a: AttachmentRow): Attachment => ({
  id: a.id,
  name: a.name,
  mime: a.mime,
  size: a.size,
  image: a.image === 1,
});

const uploadsDir = (svc: Services) => path.join(svc.config.dataDir, 'uploads');

/**
 * The AIs' copy, in /workspace/.junto-runtime/uploads/<slug>/. The workspace is AI-controlled, so every
 * folder is checked to be a real directory (no symlinks) and the file is created exclusively, without
 * following links, then checked to be inside the folder.
 */
async function writeWorkspaceCopy(svc: Services, slug: string, fileName: string, bytes: Buffer) {
  const runtime = await assertRuntimeDir(svc.config.workspaceDir).catch(async (e) => {
    if (!(e instanceof PathError)) throw e;
    await fs.mkdir(path.join(svc.config.workspaceDir, '.junto-runtime'));
    return assertRuntimeDir(svc.config.workspaceDir);
  });
  for (const sub of [['uploads'], ['uploads', slug]]) {
    await fs.mkdir(path.join(runtime, ...sub)).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'EEXIST') throw e;
    });
  }
  const dir = await assertRuntimeDir(svc.config.workspaceDir, 'uploads', slug);
  const fh = await fs.open(
    path.join(dir, fileName),
    O.O_WRONLY | O.O_CREAT | O.O_EXCL | O.O_NOFOLLOW,
    0o644,
  );
  try {
    await assertOpenedInside(fh, dir);
    await fh.writeFile(bytes);
  } finally {
    await fh.close();
  }
}

export async function saveUpload(
  svc: Services,
  tableId: string,
  userId: string,
  bytes: Buffer,
  rawName: string,
  declaredMime: string,
): Promise<Attachment> {
  const table = svc.tables.get(tableId);
  if (!table) throw notFound('table not found');
  if (bytes.length === 0) throw badRequest('empty file');
  const id = newId();
  const name = safeName(rawName);
  const image = sniffImage(bytes);
  const mime =
    image ??
    (/^[\w.+-]+\/[\w.+-]+$/.test(declaredMime) ? declaredMime : 'application/octet-stream');
  await fs.mkdir(uploadsDir(svc), { recursive: true, mode: 0o700 });
  await fs.writeFile(path.join(uploadsDir(svc), id), bytes, { mode: 0o600, flag: 'wx' });
  // Best effort: the chat works without the AIs' copy (e.g. a table still cloning).
  const workspaceName = `${id}-${name}`;
  const copied = await writeWorkspaceCopy(svc, table.slug, workspaceName, bytes)
    .then(() => true)
    .catch((e: unknown) => {
      svc.log?.('upload: workspace copy failed', e);
      return false;
    });
  const row = svc.attachments.create({
    id,
    table_id: tableId,
    uploader_id: userId,
    name,
    mime,
    size: bytes.length,
    image: image ? 1 : 0,
    workspace_name: copied ? workspaceName : null,
  });
  return toAttachment(row);
}

const thumbnailsInFlight = new Map<string, Promise<Buffer>>();

/** Generate previews on demand, including for uploads from before thumbnails were added. */
async function readThumbnail(original: string): Promise<Buffer> {
  const cached = `${original}.thumb.webp`;
  const existing = await fs.readFile(cached).catch(() => undefined);
  if (existing) return existing;
  const pending = thumbnailsInFlight.get(cached);
  if (pending) return pending;

  const generate = async () => {
    // Cap decoding work and use the first frame of animated images.
    const bytes = await sharp(original, { limitInputPixels: 40_000_000, pages: 1 })
      .autoOrient()
      .resize(448, 448, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 76 })
      .toBuffer();
    const temporary = `${cached}-${newId()}`;
    try {
      await fs.writeFile(temporary, bytes, { mode: 0o600, flag: 'wx' });
      await fs.rename(temporary, cached);
    } catch {
      // The preview still works if the cache is unavailable.
      await fs.rm(temporary, { force: true }).catch(() => {});
    }
    return bytes;
  };
  const job = generate().finally(() => thumbnailsInFlight.delete(cached));
  thumbnailsInFlight.set(cached, job);
  return job;
}

/** Serve either size from the app's copy, with the same visibility as the message. */
export async function readUpload(svc: Services, id: string, viewerId: string, thumbnail: boolean) {
  const row = svc.attachments.get(id);
  if (!row || (thumbnail && row.image !== 1)) throw notFound('file not found');
  const message = row.message_id ? svc.messages.get(row.message_id) : undefined;
  const publicMessage = !!message && !message.privateTo;
  if (!publicMessage && (message?.privateTo ?? row.uploader_id) !== viewerId) {
    throw notFound('file not found');
  }
  const original = path.join(uploadsDir(svc), row.id);
  const bytes = await (thumbnail ? readThumbnail(original) : fs.readFile(original)).catch(() => {
    throw notFound('file not found');
  });
  return { row, bytes, publicMessage };
}

/** Where the AIs find a file in the workspace (for their context). */
export const workspacePath = (slug: string, a: AttachmentRow) =>
  a.workspace_name ? `/workspace/.junto-runtime/uploads/${slug}/${a.workspace_name}` : null;

/**
 * ADR 0050: a file an AI made (Codex's images) also goes into the repo, under generated/, so the AIs and
 * the editor can use it. Never overwrites: a name that's taken gets the upload id. Returns the path.
 */
export async function copyIntoRepo(svc: Services, a: AttachmentRow): Promise<string | null> {
  const table = svc.tables.get(a.table_id);
  if (!table || table.repo_status !== 'ready') return null;
  const root = await assertTableRoot(svc.config.workspaceDir, table.slug);
  await mkdirSafe(root, 'generated').catch(() => {});
  const bytes = await fs.readFile(path.join(uploadsDir(svc), a.id));
  const ext = path.extname(a.name);
  for (const name of [a.name, `${path.basename(a.name, ext)}-${a.id.slice(-8)}${ext}`]) {
    const rel = `generated/${name}`;
    try {
      await createFileSafe(root, rel);
    } catch {
      continue; // taken (or not allowed): try the next name
    }
    await writeFileSafe(root, rel, bytes);
    return rel;
  }
  return null;
}
