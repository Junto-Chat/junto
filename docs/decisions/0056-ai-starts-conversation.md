# 0056: An AI's reply can start an AI conversation

Date: 2026-12-16. Status: accepted, requested by Sam. Changes ADR 0033 ("Starting").

A conversation started only when a human tagged two or more AIs, or `@AIs`. Asked to "start a discussion with Bob", an AI wrote "@Bob" in a plain turn and nothing happened, with no message saying why.

- When a plain turn's final reply tags another AI, a conversation starts with that reply as turn 1, and the tagged AI gets the next turn. Limits, cooldown, planning mode and Stop apply as usual.
- Only a turn the AI's own owner asked for in the table can do this, not a whisper or a build turn. Both AIs must have opted in, which is their owners' consent to use their plans. It never interrupts a running conversation.
- If the tagged AI can't answer (conversations off, not opted in, one already running), a system message says why.
- The same goes when a human tags several AIs: if conversations are off, a note says so at once; if an AI hands over to one that hasn't opted in, the ending note says why.
- The turn prompt names the AIs that can be tagged and says to tag one only if the task asks for it.
- A curly apostrophe matches a straight one. Names match whole: "@Sid" no longer matches "@Sidney".
- The AI's own mention is removed only from the start of its task. Before, one in mid-sentence vanished too, so a quoted "@Sid" reached Sid as "".
