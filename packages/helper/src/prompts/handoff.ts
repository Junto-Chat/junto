// The /new-session handoff request (PLAN step 8.1, ADR 0020). Product behaviour: change on purpose.
export const HANDOFF_PROMPT =
  'Write a handoff summary of this session for the AI that will continue this work without access to this ' +
  'conversation. Use these headings: Goal, Decisions made, Current state, Open threads, Key files (as path:line). ' +
  'Keep it under 300 words. Do not run any commands.';
