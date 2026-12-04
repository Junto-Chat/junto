# 0049 — A snappy UI: fewer redraws, smaller downloads

**Status:** Accepted (Sam: typing, scrolling and sending felt slow)

## Causes found
- Every chat update redrew every message. Each message read the card decisions from a React context
  whose value was rebuilt on any change to the list, which defeated `memo`. While an AI streams (an
  update every 150 ms) the browser re-rendered all messages' Markdown about 7 times a second.
- The message box cleared only after the POST returned, which came after the server's WebSocket echo
  and the full redraw it triggered.
- Monaco (about 4 MB) was in the main bundle, and the server sent everything uncompressed with no
  long-term caching (`tailscale serve` doesn't compress either).

## Decision
- A message gets its card decision as a prop. Card state (replaced/decided) keeps the same object
  until its content changes, so a streaming update redraws only the streaming message.
- The composer clears at once and restores the text, mentions and files if the send fails. Drafts
  save after a 400 ms pause in typing (and when leaving the table), not on every key.
- Monaco loads on first use (`lib/monaco-lazy.ts`, `components/ui/lazy-monaco.tsx`).
- The web build writes `.br` and `.gz` next to each file (`packages/web/precompress.ts`); the server
  sends them (`@fastify/static` `preCompressed`). Hashed files under `/assets/` are cached for a year
  (`immutable`); `index.html`, `sw.js` and icons are revalidated, so deploys still show at once.
- API responses over 1 KB are compressed (`@fastify/compress`, brotli quality 4).

## Measured
Chromium, 150 messages, an AI reply streaming every 150 ms, same server; median of 3 runs:

| | before | after |
|---|---|---|
| Blocked main thread while streaming (~6 s) | 21.7 s of long tasks | 0.8 s |
| Extra time to type 60 characters | 11.9 s | 0.8 s |
| Enter → message box empty | 7.4 s | 0.06 s |
| JavaScript to open the chat | 5.0 MB (sent uncompressed in production) | 0.93 MB, 236 KB brotli |
