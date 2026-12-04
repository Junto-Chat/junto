# 0047 — Keeping AI token usage down: per-session compression, measured

**Status:** Accepted (Sam). Replaces the first draft of this ADR, which compressed all of an owner's
sessions at a table whenever one of them crossed the threshold.

## Where the cost comes from
Every model request re-sends the whole session, and a turn makes one request per tool call. So a
turn costs roughly *session size × requests*. Re-sent input is cheap when it comes from the provider's
prompt cache (about 0.1× for Claude), but cache entries expire when idle: after 5 minutes, or after
an hour for the 1-hour entries Claude Code writes today (they cost 2× plain input to write, against
1.25× for 5-minute entries). In a chat, tags are often further apart than that. The first request
of such a turn writes the whole session back into the cache. Sessions grow mostly from tool output, not chat.

## Decision
1. **Each session compresses on its own.** Sessions are billed separately, so a big session doesn't
   make a small one cost more, and compressing a small one spends a summary run for no gain. When an
   AI's latest context count reaches the table's threshold, only that AI's session gets a handoff.
   Its turns wait for it. The owner's other AIs carry on.
2. **Compress straight after the turn that crossed the threshold**, while the cache is warm, so the
   summary run reads the session at cache price. The check also runs when the owner sends a message and
   before a queued turn starts (helper offline at the time, older helpers, a failed handoff stays failed
   for that measurement).
3. **Default threshold 50,000 tokens** (was 100,000). The handoff summary plus the last 20 messages
   carries most of what matters, and every request after that is about half the price.
4. **Less tool output in sessions.** Claude Code runs with `BASH_MAX_OUTPUT_LENGTH=15000` (default
   30,000, cut in the middle; the user's own value wins), and the §6.1 prompt tells the AI to filter
   output on the server. Changing the prompt refreshes each Claude session once (ADR 0035).
5. **Measure.** Runs record cache reads and writes as well as fresh input and output. Table settings
   show each person their own AIs' cost and token split for the last 1/7/30 days, plus each current
   session's size.

`/compress` is for your main AI at the table, as in ADR 0037.

## Not done (yet)
- Sub-agents for broad exploration would keep big reads out of the main session, but the helper
  only gives Claude the Bash tool. Allowing the Task tool is a guard change to decide on its own.
- Choosing a cheaper model per agent already works (agent settings). Once we have the usage numbers,
  we can decide whether to suggest it.

Measuring context: Claude Code uses the latest main request's input, cache and output. Codex reads
the latest request's reported usage from its saved thread. OpenCode uses its latest step. Gemini CLI
reports usage for the whole turn, which can overestimate context when a turn makes several requests.
