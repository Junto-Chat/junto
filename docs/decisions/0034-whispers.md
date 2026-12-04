# 0034 — Whispers: a private conversation with your own AI

**Status:** Accepted (2026-11-25, requested by Sam)

## Context
Sometimes you want to think something through with your AI before saying it at the table. Sam's one hard
requirement: whispers must never reach the other AIs' context.

## Decision
- **Private messages:** a message can be private to one person (`messages.private_to`). A whisper you send, and
  everything your AI's whisper turn creates (live reply, activity log, final reply; `ai_runs.private_to`), is
  private to you.
- **Where privacy is enforced (server):**
  - the table's history query returns public messages only; `GET /api/tables/:id/whispers` returns only yours;
  - an AI's context reads "public plus this AI's owner's whispers" (`messages.after(…, viewerId)`), so another
    AI never gets them; a reply-to pointing at someone else's whisper is dropped from context;
  - the hub sends a private message's live events only to its owner, whatever the caller asked: one choke
    point for every live message;
  - a public reply to someone else's whisper is refused; whispers don't count as unread.
- **Notes about a whisper turn stay in the whisper** (e.g. "<AI> is offline" when the helper isn't running;
  fixed 2026-11-26, it used to land in the table's chat).
- **Turns:** sending a whisper always starts your AI's turn (no mention needed), in its normal session for that
  table, so it knows both the main thread and the whisper.
- **Sharing:** your AI ends with a card: `post_to_table {text}` posts it publicly as your AI
  (`POST /api/tables/:id/whispers/share`), `post_as_me {text}` puts it in your message box to edit, `not_now`.
- **UI:** a Whisper button next to Table settings and Changes opens a side panel; `/whisper <text>` sends one.
- **AI rules:** §6.1 WHISPERS: private, don't repeat it in the main thread unless the owner agrees, offer the card.

## Consequences
- What can't be hidden: if your AI changes files during a whisper, the "Workspace changed" post still appears
  (the workspace is shared); the conversation and its command log stay private.
- Your AI's later public replies could mention what was whispered; the prompt asks it not to without your OK.
