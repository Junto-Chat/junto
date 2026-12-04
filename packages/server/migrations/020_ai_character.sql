-- ADR 0043: the owner's "character" notes for their AI (style, humour, appetite for risk). NULL = none.
ALTER TABLE users ADD COLUMN ai_character TEXT;
