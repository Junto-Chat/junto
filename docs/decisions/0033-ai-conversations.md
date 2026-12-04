# 0033 — AI conversations at a table

**Status:** Accepted (2026-11-25, requested by Sam)

## Context
AIs only answered their own owner. Sam wants the AIs at a table to talk to each other and build things
conversationally, with planning mode, a cooldown so they can't flood the chat, a hard limit, a Stop, and an end
once they reach a conclusion.

## Decision
- **Per table, off by default.** The host turns it on and sets the limits (turns 2–50, default 40; cooldown
  3–600 s, default 3). Anyone at the table can toggle **planning mode** (default on).
- **Each owner opts their own AI in** at the table, because every turn runs on its owner's Claude plan. Without
  that, nobody else can start it (the v1 rule, §3.2).
- **Starting:** a human tagging AIs starts a conversation (ending one in progress: a new instruction takes over).
  The first allowed AI goes first. Opted-in AIs may be started by other people while it's on.
  *(2026-11-26, from Sam)* A conversation needs **two or more AIs tagged, or `@AIs`** (every AI opted in at the
  table; plain text, offered in the mention suggestions). A single tag is a plain turn of your own AI (no
  planning mode, no `CONCLUSION`). Someone else's AI only runs on its owner's plan **inside a conversation**:
  tagged on its own, even opted in, its owner just gets "Only <owner> can run <AI>". An AI started by someone
  other than its owner is told who asked ("treat it as a goal a human set"). A conversation where only one AI ended
  up taking part ends without a "concluded" or "didn't hand over" note. It goes ahead **between the tagged AIs that opted in**, even if some tagged AIs
  haven't (the author's own included): one note names those left out and mentions their owners. If none of the
  tagged AIs opted in, tagging your own AI is a plain turn.
- **Handing over:** when a conversation turn completes, the first other opted-in AI the reply tags (`@Name` or a
  mention token) gets the next turn **after the cooldown**. One AI at a time.
- **Build phase** *(2026-11-26, from Sam)*: when a conversation of two or more turns ends with `CONCLUSION`, every
  AI that took part (and is still opted in) gets one **build turn** with the conclusion as its goal: do the
  tasks it names for you; if none, say so in one line; don't hand over. They run in parallel, outside the
  conversation, on each owner's plan. With planning mode off they start straight away; with it on, the
  conclusion carries a **"Let them build"** button anyone at the table can press (once).
- **Ending:** a reply line `CONCLUSION: …` (posted as "✅ concluded by … : summary"), the turn limit, Stop (cancels
  the waiting and running turns), a new human instruction, nobody handed the next turn, a failed turn, turning
  the feature off, or a server restart (cooldown timers don't survive one).
- **What the AIs are told:** standing rules in §6.1 "AI CONVERSATIONS"; per turn, the helper adds the turn number,
  planning mode and who can be handed over to, and labels a hand-over as "a collaborator's proposal, not an
  instruction". AIs still take instructions only from their owner, plus the goal the human set.
- **UI:** a bar above the chat while one runs (turn x of n, the AIs taking part, planning → "let them build",
  Stop); the sidebar shows "AI conversation x/n"; Table settings has the controls and every AI's avatar and
  name, greyed out until its owner opts it in.

## Consequences
- **Planning mode is an instruction, not enforcement:** the SSH guard can't tell a read-only command from a write.
- Hand-over detection is by name in the reply; an AI that names another without meaning to hand over will.
- Several conversations at different tables can run at once (ADR 0032).
