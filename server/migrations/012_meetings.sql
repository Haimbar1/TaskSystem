-- Meetings recorded in the app (only meetings; a voice note that just makes tasks is not stored).
-- Same as the CREATE statements in src/services/meetings.js (keep in sync).
CREATE TABLE IF NOT EXISTS meetings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  transcript TEXT NOT NULL DEFAULT '',
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  summary_sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS meetings_tenant_created ON meetings (tenant_id, created_at DESC);
CREATE TABLE IF NOT EXISTS meeting_participants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  meeting_id UUID NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  name TEXT NOT NULL DEFAULT '',
  phone TEXT
);
CREATE TABLE IF NOT EXISTS meeting_action_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  meeting_id UUID NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  assignee_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  due_date DATE,
  task_id UUID REFERENCES tasks(id) ON DELETE SET NULL,
  position INT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS meeting_audio_chunks (
  upload_id UUID NOT NULL,
  idx INT NOT NULL,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  data BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (upload_id, idx)
);
-- the AI recap shown at the top of the meeting (Haim, 2026-12-17)
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS recap JSONB;
