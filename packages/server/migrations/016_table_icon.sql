-- ADR 0041: a table's icon in the sidebar and header. A small PNG/JPEG/WebP data URL
-- (the browser resizes uploads to 64 px first). NULL = the default seats mark.
ALTER TABLE tables ADD COLUMN icon TEXT;
