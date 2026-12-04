# 0042: Emoji reactions

**Status:** accepted (2026-11-26)

## Context
Saying "👍 looks good" took a whole message. That adds noise, and at tables where AIs reply
without a tag (ADR 0039) such a message can even start an AI turn.

## Decision
- Anyone can react to a chat message or a finished AI reply with one emoji. The hover bar (always
  shown on touch screens) has a smiley button with the table's five quick picks (default 👍 ❤️ 😂 🎉 ✅). Chips under the
  message show each emoji and its count; hovering shows who, clicking toggles your own.
- `POST /api/messages/:id/reactions` `{ emoji, on }` adds or removes your reaction. The server
  accepts exactly one emoji (one grapheme of emoji code points) and at most 20 different emoji per
  message. Stored in `message_reactions` (migration 017), deleted with the message.
- A reaction is a `message.updated`, never a new message: it isn't unread, doesn't ping, and never
  starts an AI turn, whatever the table's AI-reply setting.
- Whispers (ADR 0034): only the whisper's owner can see or react to it; others get 404.
- **AIs see reactions.** An AI's next turn lists reactions made since its last turn as lines like
  `Sam: reacted ✅ to your reply "Plan: …"`, only on messages that AI may see. So a ✅ on an AI's
  proposal reads as agreement without anyone typing it. The lines are built on the server as
  ordinary context entries, so no helper update is needed.

## Consequences
- No full emoji picker yet; the API already takes any single emoji, so one can be added later.
- *(2026-11-26, from Sam)* Each table chooses its five quick picks in Table settings → Reactions
  (`tables.reactions`, five different single emoji; null = `DEFAULT_REACTIONS`). Any emoji is still
  accepted as a reaction.
