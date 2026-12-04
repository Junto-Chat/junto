# 0051 — Bounded chat context for each provider turn

Sam approved shorter instructions, a smaller chat window and dropping provider tool history between
turns. Junto keeps its saved sessions and compression workflow. Updated helpers start a fresh provider
thread using a short instruction prefix, recent visible chat, a file change list and the full current
request. Oversized project instruction files are listed by path.

The 6,000-character limit on recent chat is a provider-independent proxy for input size. Ordinary
turns do not call a summarizer. Manual and threshold-triggered compression summarize bounded chat.
A saved handoff stays within its Junto session, and a reset persists its chat cutoff. A public
handoff uses public chat only.

Recent replies carry task progress across tags. Details in older messages or previous tool outputs
may need to be checked in the table or workspace. A provider may cache the stable prefix, and actual
billing savings depend on its accounting and how much context the older thread carried.

The helper requests this context through an optional run-context query parameter and checks the
response flag before skipping provider resume. This supports updates to the room and helper in
either order. Message IDs remain internal ordering keys.
