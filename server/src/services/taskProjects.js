import { pool } from '../db.js';
import { ensureArchiveSchema } from './taskArchive.js';
import { ensureMeetingTables } from './meetings.js';
import { getStatuses, finalKeys } from './taskStatuses.js';

// Projects (Haim, 2026-12-19): a task can belong to one project of its business, and so can a
// meeting (its tasks then start in that project). The table, the Kanban by project and the search
// bar can show one project, and "סקירת פרויקט" lists a project's open tasks for the next meeting.
// Separate from the "פרויקטים" screen, which reads a monday board (services/mondayProjects.js); a
// monday project can be brought in here once ("ייבוא ממאנדיי"), and keeps its item id.

// Same as migrations/014_task_projects.sql (keep in sync), so a serverless deploy gets it on first use.
const SCHEMA = `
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
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS project_id UUID REFERENCES task_projects(id) ON DELETE SET NULL;`;

// The colors a project can have (the client's PROJECT_COLORS has the same keys).
export const PROJECT_COLORS = ['teal', 'blue', 'violet', 'pink', 'red', 'orange', 'amber', 'green', 'gray'];
export const NAME_MAX = 80;

let ready = false;
export async function ensureProjectSchema() {
  if (ready) return;
  await ensureArchiveSchema(); // tasks.archived_at, used by the counts
  await ensureMeetingTables(); // meetings must exist before its column is added
  await pool.query(SCHEMA);
  await backfillMeetingTaskProjects();
  ready = true;
}

// Once (Haim, 2026-12-20): tasks made from a meeting before the meeting got its project were left
// with no project, so the project showed "(0)". They join their meeting's project; done only once
// (a flag row), so a task someone later takes out of the project is not put back.
async function backfillMeetingTaskProjects() {
  await pool.query('CREATE TABLE IF NOT EXISTS app_flags (key TEXT PRIMARY KEY, set_at TIMESTAMPTZ NOT NULL DEFAULT now())');
  const { rows } = await pool.query(
    "INSERT INTO app_flags (key) VALUES ('meeting_task_projects_2026_12_20') ON CONFLICT DO NOTHING RETURNING key"
  );
  if (!rows.length) return;
  const r = await pool.query(
    `UPDATE tasks t SET project_id = m.project_id
       FROM meeting_action_items i JOIN meetings m ON m.id = i.meeting_id
      WHERE i.task_id = t.id AND t.project_id IS NULL AND m.project_id IS NOT NULL AND m.tenant_id = t.tenant_id`
  );
  if (r.rowCount) console.log(`[projects] ${r.rowCount} meeting tasks joined their meeting's project`);
}

const isUuid = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || ''));

export class ProjectError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// The business's projects, open ones first by name, with their task counts (archived tasks left out
// of "open" but counted in "total"): { id, name, color, archived_at, monday_item_id, open, done,
// overdue, total }. includeArchived: also the projects put away with "העבר לארכיון".
export async function listProjects(tenantId, { includeArchived = false } = {}) {
  await ensureProjectSchema();
  const finals = finalKeys(await getStatuses(tenantId));
  const { rows } = await pool.query(
    `SELECT p.id, p.name, p.color, p.archived_at, p.monday_item_id, p.created_at,
            count(t.id) FILTER (WHERE NOT (t.status = ANY($2::text[])))::int AS open,
            count(t.id) FILTER (WHERE t.status = ANY($2::text[]))::int AS done,
            count(t.id) FILTER (WHERE NOT (t.status = ANY($2::text[])) AND t.status <> 'paused'
                                AND t.due_date < (now() AT TIME ZONE 'Asia/Jerusalem')::date)::int AS overdue,
            count(t.id)::int AS total
       FROM task_projects p
       LEFT JOIN tasks t ON t.project_id = p.id AND t.tenant_id = p.tenant_id
      WHERE p.tenant_id = $1 ${includeArchived ? '' : 'AND p.archived_at IS NULL'}
      GROUP BY p.id
      ORDER BY (p.archived_at IS NOT NULL), lower(p.name)`,
    [tenantId, finals]
  );
  return rows;
}

export async function getProject(tenantId, id) {
  if (!isUuid(id)) return null;
  await ensureProjectSchema();
  const { rows } = await pool.query('SELECT * FROM task_projects WHERE id = $1 AND tenant_id = $2', [id, tenantId]);
  return rows[0] || null;
}

// For a task or meeting: '' / null → no project; a project of this business → its id; else an error.
export async function resolveProjectId(tenantId, value) {
  if (value == null || value === '') return null;
  const p = await getProject(tenantId, value);
  if (!p) throw new ProjectError('הפרויקט לא נמצא בעסק הזה', 400);
  return p.id;
}

function cleanName(name) {
  const n = String(name ?? '').replace(/\s+/g, ' ').trim();
  if (!n) throw new ProjectError('חובה לתת שם לפרויקט');
  if (n.length > NAME_MAX) throw new ProjectError(`שם הפרויקט ארוך מדי (עד ${NAME_MAX} תווים)`);
  return n;
}

const cleanColor = (c) => (PROJECT_COLORS.includes(c) ? c : 'teal');

// A project with the same name (case and spaces aside) is the same project: creating it again
// returns the existing one (brought back from the archive if it was there).
export async function createProject(tenantId, { name, color, created_by = null, monday_item_id = null }) {
  await ensureProjectSchema();
  const n = cleanName(name);
  const { rows: same } = await pool.query(
    'SELECT * FROM task_projects WHERE tenant_id = $1 AND lower(btrim(name)) = lower($2)',
    [tenantId, n]
  );
  if (same[0]) {
    if (!same[0].archived_at) return { project: same[0], existed: true };
    const { rows } = await pool.query('UPDATE task_projects SET archived_at = NULL WHERE id = $1 RETURNING *', [same[0].id]);
    return { project: rows[0], existed: true };
  }
  const { rows } = await pool.query(
    `INSERT INTO task_projects (tenant_id, name, color, created_by, monday_item_id)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [tenantId, n, cleanColor(color), created_by, monday_item_id]
  );
  return { project: rows[0], existed: false };
}

// { name?, color?, archived? }
export async function updateProject(tenantId, id, patch = {}) {
  const existing = await getProject(tenantId, id);
  if (!existing) throw new ProjectError('הפרויקט לא נמצא', 404);
  const sets = [];
  const params = [];
  if (patch.name !== undefined) {
    const n = cleanName(patch.name);
    const { rows: clash } = await pool.query(
      'SELECT id FROM task_projects WHERE tenant_id = $1 AND lower(btrim(name)) = lower($2) AND id <> $3',
      [tenantId, n, existing.id]
    );
    if (clash[0]) throw new ProjectError(`כבר יש פרויקט בשם "${n}"`);
    params.push(n);
    sets.push(`name = $${params.length}`);
  }
  if (patch.color !== undefined) {
    params.push(cleanColor(patch.color));
    sets.push(`color = $${params.length}`);
  }
  if (patch.archived === true) sets.push('archived_at = COALESCE(archived_at, now())');
  if (patch.archived === false) sets.push('archived_at = NULL');
  if (!sets.length) return { before: existing, project: existing };
  params.push(existing.id);
  const { rows } = await pool.query(`UPDATE task_projects SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING *`, params);
  return { before: existing, project: rows[0] };
}

// Deleting a project leaves its tasks and meetings in place, without a project (ON DELETE SET NULL).
export async function deleteProject(tenantId, id) {
  const existing = await getProject(tenantId, id);
  if (!existing) throw new ProjectError('הפרויקט לא נמצא', 404);
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM tasks WHERE project_id = $1', [existing.id]);
  await pool.query('DELETE FROM task_projects WHERE id = $1 AND tenant_id = $2', [existing.id, tenantId]);
  return { project: existing, tasks: rows[0].n };
}

// The names of projects by id, for the action log and the WhatsApp change lines.
export async function projectName(id) {
  if (!isUuid(id)) return '';
  await ensureProjectSchema();
  const { rows } = await pool.query('SELECT name FROM task_projects WHERE id = $1', [id]);
  return rows[0]?.name || '';
}

// A monday project picked in a "פרויקט" box (Haim, 2026-12-19: "always pick the meeting's project from
// the filtered monday list"): the project here that has its item id, else the one with its name (which
// then gets the id), else a new one.
export async function projectForMonday(tenantId, mp, createdBy = null) {
  await ensureProjectSchema();
  const id = String(mp.id);
  const { rows: byId } = await pool.query('SELECT * FROM task_projects WHERE tenant_id = $1 AND monday_item_id = $2 LIMIT 1', [tenantId, id]);
  if (byId[0]) {
    if (!byId[0].archived_at) return byId[0];
    const { rows } = await pool.query('UPDATE task_projects SET archived_at = NULL WHERE id = $1 RETURNING *', [byId[0].id]);
    return rows[0];
  }
  const { project } = await createProject(tenantId, { name: String(mp.name || '').slice(0, NAME_MAX), created_by: createdBy, monday_item_id: id });
  if (!project.monday_item_id) {
    const { rows } = await pool.query('UPDATE task_projects SET monday_item_id = $2 WHERE id = $1 RETURNING *', [project.id, id]);
    return rows[0];
  }
  return project;
}

// "ייבוא ממאנדיי": each project of the business's monday board that isn't here yet (by its item id,
// else by name) becomes a project here. `mondayProjects`: [{ id, name }] from mondayProjects.listProjects.
export async function importFromMonday(tenantId, mondayProjects, createdBy = null) {
  await ensureProjectSchema();
  const { rows: have } = await pool.query('SELECT monday_item_id, lower(btrim(name)) AS key FROM task_projects WHERE tenant_id = $1', [tenantId]);
  const ids = new Set(have.map((r) => r.monday_item_id).filter(Boolean));
  const names = new Set(have.map((r) => r.key));
  const added = [];
  for (const mp of mondayProjects || []) {
    const name = String(mp?.name || '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
    if (!name || ids.has(String(mp.id)) || names.has(name.toLowerCase())) continue;
    const { project } = await createProject(tenantId, { name, created_by: createdBy, monday_item_id: String(mp.id) });
    names.add(name.toLowerCase());
    added.push(project);
  }
  return added;
}
