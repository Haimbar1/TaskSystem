import { Router } from 'express';
import { isEmbedUser } from '../embed.js';
import { recordAction, requireActor, actorFor } from '../services/auditLog.js';
import {
  listProjects,
  createProject,
  updateProject,
  deleteProject,
  importFromMonday,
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
