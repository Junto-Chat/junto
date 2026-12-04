CREATE INDEX ai_runs_completed_handoffs ON ai_runs(table_id, owner_id, trigger_message_id)
  WHERE mode = 'handoff' AND status = 'completed';
