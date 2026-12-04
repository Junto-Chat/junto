-- SPEC F9: the AI avatar preset a member picks in Settings (packages/shared/src/ai-avatars.ts). NULL = default.
ALTER TABLE users ADD COLUMN ai_avatar TEXT;
