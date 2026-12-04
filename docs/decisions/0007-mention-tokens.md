# 0007 — Mention token format, and a users endpoint

**Status:** Accepted (2026-11-20)

## Context
SPEC F3 has `@mentions` for humans and AIs but didn't say how they're stored (PLAN G8). Matching display names such
as "Sam's Claude" in free text breaks on renames and on names with spaces or apostrophes. Rendering mentions, the
member list and message authors also needs everyone's current names, which no REST endpoint returned.

## Decision
- Mentions are tokens in the message body: `<@user:<ULID>>` for a human, `<@ai:<ULID>>` for a user's AI (the ULID is
  the **owner's** user ID; each user has exactly one AI in v1).
- `packages/shared/src/mentions.ts` is the only implementation: `formatMention`, `parseMentions` (deduplicated),
  `renderMentions(body, lookup)` (plain `@Name` text, used by the helper for Claude and for notifications).
- On `POST /messages` the server stores `meta.mentions = parseMentions(body)`, keeping only IDs of real users. Unread
  mention badges query that list.
- The composer inserts `@Name` while typing and swaps it for the token on send. The UI renders tokens as chips via a
  small remark plugin (tokens aren't HTML or autolinks, so Markdown passes them through as text).
- New endpoint `GET /api/users` (SPEC §8.1): every known user with `id, displayName, avatarUrl, aiName`.

## Consequences
- Renaming a person or their AI updates every past mention automatically.
- Raw message bodies contain IDs; anything that shows a body outside the UI must call `renderMentions`.
