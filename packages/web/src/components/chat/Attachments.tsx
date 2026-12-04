import type { Attachment } from '@junto/shared';
import { Download, Image as ImageIcon } from 'lucide-react';
import { useState } from 'react';
import { formatBytes } from './Composer';

/**
 * Files and images on a message (ADR 0031). Images (byte-checked PNG/JPEG/GIF/WebP) show inline and
 * open full size in a new tab; everything else is a download, never rendered.
 */
export function Attachments({ items }: { items: Attachment[] }) {
  const images = items.filter((a) => a.image);
  const files = items.filter((a) => !a.image);
  return (
    <div className="mt-1.5 space-y-1.5">
      {images.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {images.map((a) => (
            <ImageAttachment key={a.id} attachment={a} />
          ))}
        </div>
      )}
      {files.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {files.map((a) => (
            <a
              key={a.id}
              href={`/api/uploads/${a.id}`}
              download={a.name}
              className="inline-flex max-w-full items-center gap-2 rounded-lg border bg-muted/50 px-2.5 py-1.5 text-xs hover:bg-accent"
            >
              <Download className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{a.name}</span>
              <span className="shrink-0 text-muted-foreground">{formatBytes(a.size)}</span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

function ImageAttachment({ attachment }: { attachment: Attachment }) {
  const { id, name, size } = attachment;
  const original = `/api/uploads/${id}`;
  const [unavailable, setUnavailable] = useState(false);
  return (
    <a
      href={original}
      target="_blank"
      rel="noopener noreferrer"
      title={`${name} · ${formatBytes(size)}`}
      className="flex aspect-video w-56 max-w-full items-center justify-center overflow-hidden rounded-lg border bg-muted/30"
    >
      {unavailable ? (
        <span className="flex min-w-0 items-center gap-2 px-2 text-xs text-muted-foreground">
          <ImageIcon className="size-4 shrink-0" />
          <span className="truncate">Open {name}</span>
        </span>
      ) : (
        <img
          src={`${original}?thumbnail=1`}
          alt={name}
          loading="lazy"
          decoding="async"
          onError={() => setUnavailable(true)}
          className="size-full object-contain"
        />
      )}
    </a>
  );
}
