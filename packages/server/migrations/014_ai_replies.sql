-- ADR 0039: whether AIs answer their owner's messages at this table without a tag ('always') or only when
-- tagged ('tagged', the default).
ALTER TABLE tables ADD COLUMN ai_replies TEXT NOT NULL DEFAULT 'tagged';
