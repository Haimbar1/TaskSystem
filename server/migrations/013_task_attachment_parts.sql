-- Big task files (videos) travel in parts, since one request is capped at ~4.5MB on Vercel; the same
-- statements run at runtime in src/services/taskAttachments.js — keep the two in sync.
ALTER TABLE task_attachments ADD COLUMN IF NOT EXISTS parts INTEGER;
ALTER TABLE task_attachments ADD COLUMN IF NOT EXISTS ready BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE task_attachments ALTER COLUMN size_bytes TYPE BIGINT;
CREATE TABLE IF NOT EXISTS task_attachment_parts (
  attachment_id UUID NOT NULL REFERENCES task_attachments(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  data BYTEA NOT NULL,
  PRIMARY KEY (attachment_id, idx)
);
