-- (Unused: since 2026-12-20 every meeting is seen only by its participants and whoever recorded it, with
-- no per-meeting setting. Kept so databases that already ran it match.)
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS is_private BOOLEAN NOT NULL DEFAULT false;
