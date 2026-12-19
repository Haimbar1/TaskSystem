import { Router } from 'express';
import { isEmbedUser } from '../embed.js';
import { recordAction, requireActor, actorFor } from '../services/auditLog.js';
import {
  listProjects,
  createProject,
  updateProject,
  deleteProject,
  importFromMonday,
  projectForMonday,
  ProjectError,
} from '../services/taskProjects.js';
import { listProjects as listMondayProjects, MondayError } from '../services/mondayProjects.js';

// The projects tasks belong to (services/taskProjects.js): anyone in the business can add one (also
// from the task window's "פרויקט" box) and rename it; putting away, deleting and importing from
// monday are for the business admins.
const router = Router();
router.use(requireActor);

const isAdmin = (user) => user.role === 'admin' || user.is_super_admin || isEmbedUser(user);

function fail(res, err, what) {
  if (err instanceof ProjectError || err instanceof MondayError) return res.status(err.status).json({ error: err.message });
  console.error(`${what} failed:`, err);
  res.status(500).json({ error: 'שגיאה בשמירת הפרויקט' });
}

router.get('/', async (req, res) => {
  try {
    res.json(await listProjects(req.tenantId, { includeArchived: req.query.archived === 'include' }));
  } catch (err) {
    fail(res, err, 'GET /api/task-projects');
  }
});

router.post('/', async (req, res) => {
  try {
    const actor = req.actor || (await actorFor(req));
    const { project, existed } = await createProject(req.tenantId, {
      name: req.body?.name,
      color: req.body?.color,
      created_by: actor.userId || req.user.id,
    });
    if (!existed) await recordAction(req, { action: 'project_created', details: project.name }); // never throws
    res.status(existed ? 200 : 201).json(project);
  } catch (err) {
    fail(res, err, 'POST /api/task-projects');
  }
});

// The projects in work on the business's monday board (the filtered list of the "פרויקטים" screen),
// for the "פרויקט" boxes: [{ id, name, project_id }] — project_id when it is already a project here.
// [] when the business has no board, or monday can't be read (the box then shows only the projects here).
router.get('/monday-options', async (req, res) => {
  try {
    const data = await listMondayProjects(req.tenantId, { scope: 'active' });
    const linked = await listProjects(req.tenantId, { includeArchived: true });
    const byMonday = new Map(linked.filter((p) => p.monday_item_id && !p.archived_at).map((p) => [String(p.monday_item_id), p.id]));
    const byName = new Map(linked.filter((p) => !p.archived_at).map((p) => [p.name.trim().toLowerCase(), p.id]));
    // each project name once (the board has several items per project — Haim, 2026-12-19); the item
    // already linked to a project here wins
    const out = new Map();
    for (const p of data.projects || []) {
      const name = String(p.name || '').replace(/\s+/g, ' ').trim();
      if (!name) continue;
      const key = name.toLowerCase();
      const row = { id: String(p.id), name, project_id: byMonday.get(String(p.id)) || byName.get(key) || null };
      if (!out.has(key) || (!out.get(key).project_id && row.project_id)) out.set(key, row);
    }
    res.json([...out.values()]);
  } catch (err) {
    if (!(err instanceof MondayError)) console.error('GET /api/task-projects/monday-options failed:', err);
    res.json([]);
  }
});

// Picking a monday project in a "פרויקט" box: { monday_item_id } → the project here for it (made if
// needed). Only a project that is on the business's own monday list is taken.
router.post('/from-monday', async (req, res) => {
  try {
    const id = String(req.body?.monday_item_id || '');
    const data = await listMondayProjects(req.tenantId, { scope: 'active' });
    let mp = (data.projects || []).find((p) => String(p.id) === id);
    if (!mp) mp = ((await listMondayProjects(req.tenantId, { scope: 'all' })).projects || []).find((p) => String(p.id) === id);
    if (!mp) return res.status(404).json({ error: 'הפרויקט לא נמצא בלוח במאנדיי' });
    const actor = req.actor || (await actorFor(req));
    const project = await projectForMonday(req.tenantId, mp, actor.userId || req.user.id);
    res.json(project);
  } catch (err) {
    fail(res, err, 'POST /api/task-projects/from-monday');
  }
});

// Brings the projects of the business's monday board ("פרויקטים" screen) in as projects here.
router.post('/import-monday', async (req, res) => {
  if (!isAdmin(req.user)) return res.status(403).json({ error: 'רק מנהלי העסק יכולים לייבא' });
  try {
    const data = await listMondayProjects(req.tenantId, { scope: req.body?.scope === 'all' ? 'all' : 'active' });
    const actor = req.actor || (await actorFor(req));
    const added = await importFromMonday(req.tenantId, data.projects, actor.userId || req.user.id);
    if (added.length) {
      await recordAction(req, { action: 'project_created', details: `ייבוא ממאנדיי: ${added.map((p) => p.name).join(', ').slice(0, 300)}` });
    }
    res.json({ added: added.length, projects: added });
  } catch (err) {
    fail(res, err, 'POST /api/task-projects/import-monday');
  }
});

// { name?, color?, archived? }: the name and color by anyone, putting away / bringing back by admins.
router.patch('/:id', async (req, res) => {
  const { name, color, archived } = req.body || {};
  if (archived !== undefined && !isAdmin(req.user)) return res.status(403).json({ error: 'רק מנהלי העסק יכולים להעביר פרויקט לארכיון' });
  try {
    const { before, project } = await updateProject(req.tenantId, req.params.id, { name, color, archived });
    const changes = [];
    if (before.name !== project.name) changes.push(`שם: ${before.name} ← ${project.name}`);
    if (!before.archived_at && project.archived_at) changes.push('הועבר לארכיון');
    if (before.archived_at && !project.archived_at) changes.push('הוחזר מהארכיון');
    if (changes.length) await recordAction(req, { action: 'project_updated', details: `${project.name}: ${changes.join(' · ')}` });
    res.json(project);
  } catch (err) {
    fail(res, err, 'PATCH /api/task-projects/:id');
  }
});

router.delete('/:id', async (req, res) => {
  if (!isAdmin(req.user)) return res.status(403).json({ error: 'רק מנהלי העסק יכולים למחוק פרויקט' });
  try {
    const { project, tasks } = await deleteProject(req.tenantId, req.params.id);
    await recordAction(req, { action: 'project_deleted', details: `${project.name}${tasks ? ` (${tasks} משימות נשארו בלי פרויקט)` : ''}` });
    res.json({ ok: true, tasks });
  } catch (err) {
    fail(res, err, 'DELETE /api/task-projects/:id');
  }
});

export default router;
