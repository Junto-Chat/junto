# 0039 — AIs can reply without a tag

**Status:** Accepted (2026-11-26, from Sam)

## Context
Tagging your own AI on every message is tedious when you are mostly talking to it. But at a shared table you
also talk to people, and an AI answering everything would talk over them.

## Decision
1. **Table setting** `tables.ai_replies`: `tagged` (default, as before) or `always`. It applies to everyone at the
   table, and each person's **own** AI answers **their** untagged messages (only you can run your AI, §3.2).
2. **Wait for a pause.** The run starts 3 s after the author's last message, and 4 s after their last typing ping
   (the composer pings every second at these tables, so about 3 s after they stop). A burst of messages becomes
   one run (the trigger is the last one; the others are in "new messages"). A run still waiting to start at that
   table absorbs new messages rather than queueing a second run. A tag of your own AI cancels the wait: its run
   reads everything.
3. **Not for the AI:** a message that mentions a person (not yourself), replies to a person's message, or is sent
   with the composer's "<AI> will reply" chip switched off (`noAi`). These still reach the AI's next turn as
   context, so you can talk it over with Steph and then say "go ahead".
4. **Unchanged:** whispers always start a turn; tags work as before; AI conversations (ADR 0033) start only from
   tags, and no untagged reply starts while one is running. With the author's helper offline nothing happens
   (no "offline" note for every message).

## Consequences
More runs, so more usage on each person's own plan. The wait is in the app's memory: a restart drops a pending
untagged reply (the messages still reach the next turn).
