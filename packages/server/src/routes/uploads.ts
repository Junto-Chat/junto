import { Attachment, AttachmentIdParams, LIMITS, TableIdParams, UploadQuery } from '@junto/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { firstHeader } from '../auth/identity';
import { badRequest } from '../http-errors';
import type { Services } from '../services';
import { readUpload, saveUpload } from '../uploads/upload-service';

/** Files and images in chat (ADR 0031). */
export function registerUploadRoutes(app: FastifyInstance, svc: Services): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  // Raw bytes, only on the upload route (the origin check refuses this type anywhere else).
  app.addContentTypeParser(
    'application/octet-stream',
    { parseAs: 'buffer', bodyLimit: LIMITS.uploadBytes },
    (_req, body, done) => done(null, body),
  );

  r.post(
    '/api/tables/:id/uploads',
    {
      schema: { params: TableIdParams, response: { 201: Attachment } },
      bodyLimit: LIMITS.uploadBytes,
    },
    async (req, reply) => {
      if (!Buffer.isBuffer(req.body)) throw badRequest('send the file as application/octet-stream');
      let name = 'file';
      try {
        name = decodeURIComponent(firstHeader(req, 'x-junto-filename') ?? 'file');
      } catch {
        // keep the default
      }
      const mime = firstHeader(req, 'x-junto-mime') ?? '';
      const a = await saveUpload(svc, req.params.id, req.user!.id, req.body, name, mime);
      void reply.code(201);
      return a;
    },
  );

  r.get(
    '/api/uploads/:id',
    { schema: { params: AttachmentIdParams, querystring: UploadQuery } },
    async (req, reply) => {
      const thumbnail = req.query.thumbnail === '1';
      const { row, bytes, publicMessage } = await readUpload(
        svc,
        req.params.id,
        req.user!.id,
        thumbnail,
      );
      // Only byte-checked raster images are shown inline; everything else (SVG, HTML, PDFs, …) downloads,
      // so an upload can never run in junto's origin.
      const inline = row.image === 1;
      const name = thumbnail ? 'thumbnail.webp' : row.name;
      const disposition = `${inline ? 'inline' : 'attachment'}; filename="${name}"`;
      const mime = thumbnail ? 'image/webp' : inline ? row.mime : 'application/octet-stream';
      return reply
        .header('content-type', mime)
        .header('content-disposition', disposition)
        .header('x-content-type-options', 'nosniff')
        .header('content-security-policy', "default-src 'none'; sandbox")
        .header(
          'cache-control',
          publicMessage ? 'private, max-age=31536000, immutable' : 'private, no-store',
        )
        .send(bytes);
    },
  );
}
