# 0031 — Files and images in chat

**Status:** Accepted (2026-11-24, requested by Sam)

## Context
People want to send screenshots and files to the table, including pasting a copied image straight into the
message box (as in Slack), and the AIs should be able to open what was sent.

## Decision
- **Sending:** the composer has a paperclip button, drag-and-drop and paste. Each file uploads as soon as it's
  added (`POST /api/tables/:id/uploads`, raw bytes as `application/octet-stream`, name and declared type in
  `x-junto-filename` / `x-junto-mime`), then the message is sent with `attachmentIds`. A message may be only
  attachments. Limits: 20 MB per file, 10 per message.
- **Storage:** the app's copy is `/data/uploads/<id>` (served from there, never from the workspace). A copy
  for the AIs goes to `/workspace/.junto-runtime/uploads/<table slug>/<id>-<name>`, written like other
  app writes into the AI-controlled volume: real directories only, created exclusively with `O_NOFOLLOW`,
  checked to be inside the folder. If that fails (e.g. a planted symlink) the upload still works without it.
- **Serving (`GET /api/uploads/:id`):** only PNG/JPEG/GIF/WebP, recognised by their bytes, are served inline
  with their image type. Everything else (SVG, HTML, PDF, …) is `application/octet-stream` with
  `Content-Disposition: attachment`. Always `X-Content-Type-Options: nosniff` and
  `Content-Security-Policy: default-src 'none'; sandbox`, so an upload can never run in junto's origin.
  Names are reduced to letters, digits, `. _ -`. Originals and thumbnails follow message visibility.
- **Thumbnails (`GET /api/uploads/:id?thumbnail=1`):** chat lazily loads cached WebP previews, up to 448 pixels
  per side. Previews are generated on first view, including for older attachments. Clicking opens the original,
  including animation where present.
- **Cross-site safety:** the origin check accepts `application/octet-stream` bodies on the upload route only;
  like JSON it can't be sent cross-site without a CORS preflight, which the server never approves.
- **Attaching:** only your own uploads to the same table, each to one message.
- **The AIs** get one line per file in their context: name, type, size and the workspace path, for the
  message that tags them and for the others since their last turn.

## Consequences
- AIs can open text-like files (logs, CSVs, code). To *see* an image, Claude Code would need it as image input;
  that's a follow-up (the helper would pass it to `claude -p`), once verified on the pinned CLI.
- Uploads are kept when messages are pruned by retention; pruning them too is a follow-up.
