-- AI names start with a capital letter ("chanice" → "Chanice"). New names are capitalised on save
-- (capitalizeAiName in packages/shared/src/rest/me.ts); this fixes existing ones. upper() is ASCII-only
-- in SQLite, which covers the common case; others are fixed the next time they're saved.
UPDATE users SET ai_name = upper(substr(ai_name, 1, 1)) || substr(ai_name, 2)
WHERE substr(ai_name, 1, 1) BETWEEN 'a' AND 'z';
