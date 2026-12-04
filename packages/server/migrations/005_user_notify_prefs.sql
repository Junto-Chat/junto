-- PLAN G12 / SPEC F9: per-user notification preferences (JSON).
ALTER TABLE users ADD COLUMN notify_prefs TEXT;
