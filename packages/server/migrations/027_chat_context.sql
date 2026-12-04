ALTER TABLE ai_sessions ADD COLUMN context_after_message_id TEXT;
ALTER TABLE ai_sessions ADD COLUMN context_handoff TEXT;
ALTER TABLE ai_sessions ADD COLUMN context_handoff_private INTEGER NOT NULL DEFAULT 1;

-- Recover reset boundaries where the original /new notice still exists.
UPDATE ai_sessions AS s
SET context_after_message_id = (
  SELECT m.id FROM messages AS m
  JOIN users AS u ON u.id = s.owner_id
  JOIN agents AS a ON a.id = s.agent_id
  WHERE m.table_id = s.table_id AND m.kind = 'system'
    AND m.created_at BETWEEN s.started_at - 1000 AND s.started_at
    AND m.body = u.display_name || ' started a new session for ' || a.name || ': it only sees the chat from here on.'
  ORDER BY m.id DESC LIMIT 1
);

-- Existing compressions created the next session immediately after archiving the source.
UPDATE ai_sessions AS next
SET (context_after_message_id, context_handoff) = (
  SELECT prev.last_seen_message_id, prev.handoff_summary FROM ai_sessions AS prev
  WHERE prev.table_id = next.table_id AND prev.agent_id = next.agent_id AND prev.id < next.id
    AND prev.handoff_summary IS NOT NULL AND prev.ended_at BETWEEN next.started_at - 1000 AND next.started_at
    AND EXISTS (SELECT 1 FROM ai_runs WHERE session_id = prev.id AND mode = 'handoff' AND status = 'completed')
  ORDER BY prev.id DESC LIMIT 1
)
WHERE next.context_after_message_id IS NULL;
