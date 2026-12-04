# 0046 — An AI's run posts its messages in time order

**Status:** Accepted (2026-11-26, from Sam). Replaces the "pinned reply" and "work log" parts of earlier notes.

## Context
A run's reply was one message, edited as it streamed and pinned to the bottom of the chat (pending approval
cards too). When it finished, the reply was re-posted at the bottom and the original folded into a "worked
for" line with its commands. Things moved, which was hard to follow.

## Decision
1. **Nothing moves.** The client shows messages strictly in time order: no pinning, no folding.
2. **A run posts as it goes:** the start message ("thinking…", with Stop) where the AI was tagged; each stretch
   of text as its own message, closed when the AI starts a command; each batch of commands as its own row
   (a late result updates its own row); text after commands starts a new message at the bottom.
3. **The final reply** is a new message at the bottom, unless the AI's last text is still the newest message,
   which then becomes the reply. It's the agent's **last** stretch of text (the helper sends only that; for
   older helpers the server drops the text it already posted).
4. **The start message**, if nothing was written into it, becomes "worked for 1m 12s · 5 commands" in place.
   A stopped or failed run's note goes at the bottom (in the start message if nothing happened since).

## Consequences
If someone posts while the AI writes its final text, that text shows twice: where it was being written and as
the reply at the bottom. The AI's session marks the final reply as seen, so its next turn starts after it.
