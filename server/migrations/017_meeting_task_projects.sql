-- Same as backfillMeetingTaskProjects in src/services/taskProjects.js (keep in sync): tasks made from a
-- meeting before it got its project join the meeting's project, once.
CREATE TABLE IF NOT EXISTS app_flags (key TEXT PRIMARY KEY, set_at TIMESTAMPTZ NOT NULL DEFAULT now());
WITH flag AS (
  INSERT INTO app_flags (key) VALUES ('meeting_task_projects_2026_12_20') ON CONFLICT DO NOTHING RETURNING key
)
UPDATE tasks t SET project_id = m.project_id
  FROM meeting_action_items i JOIN meetings m ON m.id = i.meeting_id, flag
 WHERE i.task_id = t.id AND t.project_id IS NULL AND m.project_id IS NOT NULL AND m.tenant_id = t.tenant_id;
