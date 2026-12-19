-- Projects that tasks (and meetings) belong to (Haim, 2026-12-19: "besides meetings, link a task to a
-- project, to go over a given project in the next meeting and to see everything by project").
-- Same as the SCHEMA in src/services/taskProjects.js (keep in sync).
CREATE TABLE IF NOT EXISTS task_projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT 'teal',
  monday_item_id TEXT,
  archived_at TIMESTAMPTZ,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS task_projects_tenant_name ON task_projects (tenant_id, lower(btrim(name)));
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS project_id UUID REFERENCES task_projects(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS tasks_tenant_project ON tasks (tenant_id, project_id);
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS project_id UUID REFERENCES task_projects(id) ON DELETE SET NULL;
