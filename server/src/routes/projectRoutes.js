import { Router } from 'express';
import { isEmbedUser } from '../embed.js';
import { recordAction, requireActor } from '../services/auditLog.js';
import { listProjects, getProjectsBoardId, setProjectsBoardId, saveItemNote, saveItemStation, MondayError } from '../services/mondayProjects.js';

// The "פרויקטים" screen: the business's projects from its monday.com board (services/mondayProjects.js).
const router = Router();

const isAdmin = (user) => user.role === 'admin' || user.is_super_admin || isEmbedUser(user);

router.get('/', async (req, res) => {
  try {
    const data = await listProjects(req.tenantId, {
      scope: req.query.scope === 'all' ? 'all' : 'active',
      fresh: req.query.fresh === '1',
    });
    res.json(data);
  } catch (err) {
    if (err instanceof MondayError) {
      return res.status(err.status).json({ error: err.message, code: err.status === 412 ? 'no-board' : undefined });
    }
    console.error('GET /api/projects failed:', err);
    res.status(500).json({ error: 'שגיאה בטעינת הפרויקטים' });
  }
});

router.get('/settings', async (req, res) => {
  res.json({ board_id: await getProjectsBoardId(req.tenantId), can_edit: isAdmin(req.user) });
});

// The business admin sets which monday board holds the projects.
router.put('/settings', requireActor, async (req, res) => {
  if (!isAdmin(req.user)) return res.status(403).json({ error: 'Admins only' });
  const error = await setProjectsBoardId(req.tenantId, req.body?.board_id);
  if (error) return res.status(400).json({ error });
  await recordAction(req, { action: 'settings_changed', details: `לוח הפרויקטים במאנדיי: ${String(req.body?.board_id || '').trim() || 'הוסר'}` }); // never throws
  res.json({ board_id: await getProjectsBoardId(req.tenantId) });
});

// Notes on an item, written here and saved to its row's "הערות" column on the main monday board.
router.put('/items/:mainId/notes', requireActor, async (req, res) => {
  try {
    const saved = await saveItemNote(req.tenantId, req.params.mainId, req.body?.notes);
    const item = String(req.body?.item_name || '').slice(0, 120);
    await recordAction(req, { action: 'project_note', details: `${item || `פריט ${req.params.mainId}`}: ${saved.notes ? saved.notes.slice(0, 200) : '(ההערה נמחקה)'}` }); // never throws
    res.json(saved);
  } catch (err) {
    if (err instanceof MondayError) return res.status(err.status).json({ error: err.message });
    console.error('PUT /api/projects/items/:id/notes failed:', err);
    res.status(500).json({ error: 'שמירת ההערה נכשלה' });
  }
});

// The item's station, changed here (kanban drag or the table) and written to monday.
router.put('/items/:subId/station', requireActor, async (req, res) => {
  try {
    const saved = await saveItemStation(req.tenantId, { subId: req.params.subId, mainId: req.body?.main_id, station: req.body?.station });
    const item = String(req.body?.item_name || '').slice(0, 120);
    await recordAction(req, { action: 'project_station', details: `${item || `פריט ${req.params.subId}`}: תחנה ← ${saved.station}` }); // never throws
    res.json(saved);
  } catch (err) {
    if (err instanceof MondayError) return res.status(err.status).json({ error: err.message });
    console.error('PUT /api/projects/items/:id/station failed:', err);
    res.status(500).json({ error: 'שינוי התחנה נכשל' });
  }
});

export default router;
