# 0052 — Resume recent measured provider threads

Sam approved retaining short provider threads for immediate follow-ups and showing cached input
separately in the usage view. This revises the fresh-thread default in ADR 0051.

A follow-up can resume when the last run succeeded less than five minutes ago and the provider
reported fewer than 60,000 context tokens. Its visibility, provider, model, effort, auth and
instructions must match. The helper sends the current request, workspace changes, chat and
reactions the previous prompt missed, and approval updates. It reuses the earlier thread for
project instructions, the stored handoff and previous work. The five-minute window is a heuristic.
Providers control their cache lifetimes.

Other turns use the bounded fresh prompt. A provider without a context measurement uses the
fresh prompt. If resume fails because the thread is unavailable on the laptop, the helper
retries in a fresh thread with the bounded chat tail. Compression always summarizes bounded
chat in a fresh thread and public compression uses public chat. The table's configured automatic
compression threshold still applies, with a default of 50,000 context tokens.

The new run metadata is optional. Mixed versions retain the behavior of the older bounded or
legacy context protocol. The first measured turn on updated versions establishes a candidate.

The usage view shows new input, cache reads, cache writes and output. Codex's turn input total
includes cached reads, so the helper splits the total using the reported cache counts. Claude
Code already supplies separate traffic counts. Input totals without a breakdown, including
older Codex records, appear separately. Cache tokens still count toward context size.
