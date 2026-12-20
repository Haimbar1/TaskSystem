-- "🔒 רק למשתתפים" (Haim, 2026-12-20): a meeting only its participants (and whoever recorded it) can see —
-- the meeting, its summary and transcript. Its tasks stay visible as usual.
-- Same as the CREATE statements in src/services/meetings.js (keep in sync).
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS is_private BOOLEAN NOT NULL DEFAULT false;
