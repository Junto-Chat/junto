# 0059 — A turn when a request is declined or fails

**Status:** Accepted (2026-12-16, requested by Sam)

## Context
- Push and deploy cards (ADR 0028) are decided after the AI's turn ended. The AI only heard the result the next
  time someone tagged it, so a declined or failed request sat there until then.
- A turn after every decision would often have nothing left to do. Sam chose failures and declines only.

## Decision
- When the owner declines a push or deploy card, or an approved one fails, the app posts a short note and queues a
  normal turn for the AI that asked. A request made in a whisper gets its note and turn in that whisper.
- A deploy script (ADR 0040) fails after its card says done. The approval remembers the script run, and a failure
  queues the turn then, once per approval.
- Successes queue nothing. A deploy dropped because its push failed is covered by the push's turn when the same AI
  asked for both; another AI gets its own.
- No turn is queued when the owner's helper is offline, the table is archived, or that AI already has a turn waiting
  there. The result is still in its next context.
- The turn is labelled as the app's report, not a task from the owner, and says not to repeat a declined request.

## Consequences
- The AI still can't push or deploy by itself: asking again makes a new card, so every repeat needs a human click.
- Script output is untrusted and isn't put in the note, only the exit code and the log's path.
- AI owners need `junto update` for the label. Older helpers show the note as a task.
