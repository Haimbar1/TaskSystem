import express, { Router } from 'express';
import { pool } from '../db.js';
import { logActivity, previewPendingUpdate, sendPendingUpdate } from '../services/notifications.js';
import { EMBED_USER_EMAIL, isEmbedUser } from '../embed.js';
import { resolveCreatorId, createTaskRecord } from '../services/taskCreate.js';
import { wakeClaudeIfAssigned } from '../services/claudeWake.js';
import { takePendingTask } from './openTaskRoutes.js';
import { getStatuses, finalKeys } from '../services/taskStatuses.js';
import { actorFor, requireActor, recordAction, describeFieldChange, userNames } from '../services/auditLog.js';
import { listNotes, addNote } from '../services/taskNotes.js';
import {
  MAX_BYTES,
  MAX_THUMB_BYTES,
  IMAGE_TYPE_SQL,
  ensureTable as ensureAttachmentsTable,
  listAttachments,
  addAttachment,
  beginLarge,
  savePart,
  completeLarge,
  getPart,
  getAttachment,
  getRange,
  setThumb,
  getThumb,
  deleteAttachment,
} from '../services/taskAttachments.js';
import { PRIORITY_LABELS } from '../labels.js';
import { autoArchive, ensureArchiveSchema } from '../services/taskArchive.js';
import { ensureProjectSchema, resolveProjectId, ProjectError } from '../services/taskProjects.js';

const router = Router();
// Inside Monday every change says who made it (services/auditLog.js) — except creating a task,
// whose form names its creator itself (created_by below).
router.use((req, res, next) => (req.method === 'POST' && req.path === '/' ? next() : requireActor(req, res, next)));
// What PATCH may change (besides assignee_ids and archived): the keys go into the SQL as they are.
const EDITABLE = ['title', 'description', 'priority', 'due_date', 'status', 'project_id'];
const SORTABLE = ['title', 'status', 'priority', 'due_date', 'completed_at', 'created_at', 'creator_name', 'project_name'];

// The edit form sends every field back, so compare what it means: a DATE column comes back as a
// Date but is sent as "2026-09-14", and an empty description is null in one and '' in the other.
function sameValue(stored, sent) {
  const norm = (v) => {
    if (v == null || v === '') return '';
    if (v instanceof Date) {
      return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
    }
    return String(v);
  };
  return norm(stored) === norm(sent);
}

// GET /api/tasks?status=new&assignee=<userId>&creator=<userId>&mine=<userId>&meeting=<meetingId>&project=<projectId|none>&sort=due_date&dir=asc&archived=include
// - project: only that project's tasks (services/taskProjects.js); 'none' = the tasks with no project
// - creator: only the tasks that person opened (created_by)
// - mine: the tasks that person opened OR is responsible for
// Archived tasks (services/taskArchive.js) only with archived=include, or when asked for by id.
// TODO: per-column filtering beyond status/assignee (the table view needs it
// on every column per the spec) — extend the WHERE-building below.
router.get('/', async (req, res) => {
  const { id, status, assignee, creator, mine, meeting, project, q, date_field, from, to, archived, sort = 'created_at', dir = 'desc' } = req.query;
  await autoArchive(req.tenantId);
  await ensureProjectSchema();
  const sortDir = dir === 'asc' ? 'ASC' : 'DESC';

  const params = [req.tenantId];
  let sortCol = SORTABLE.includes(sort) ? sort : 'created_at';
  // By the business's own status order (the Kanban columns), not alphabetically.
  if (sortCol === 'status') {
    params.push((await getStatuses(req.tenantId)).map((s) => s.key));
    sortCol = `array_position($${params.length}::text[], t.status)`;
  } else if (sortCol === 'creator_name') {
    sortCol = 'MAX(COALESCE(c.name, c.email))';
  } else if (sortCol === 'project_name') {
    sortCol = 'MAX(p.name)';
  }
  let where = 'WHERE t.tenant_id = $1';
  if (id) {
    params.push(id);
    where += ` AND t.id = $${params.length}`;
  }
  if (!id && archived !== 'include') where += ' AND t.archived_at IS NULL';
  if (status) {
    params.push(status);
    where += ` AND t.status = $${params.length}`;
  }
  // Also "באחריות" / "רק שלי" in the search bar.
  if (assignee) {
    params.push(assignee);
    where += ` AND EXISTS (SELECT 1 FROM task_assignees ta WHERE ta.task_id = t.id AND ta.user_id = $${params.length})`;
  }
  // "פותח המשימה" in the search bar (components/TaskFilters.jsx); ids that aren't uuids are ignored.
  const isUuid = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || ''));
  if (isUuid(creator)) {
    params.push(creator);
    where += ` AND t.created_by = $${params.length}`;
  }
  // The tasks made from a meeting's points ("📋 מעקב משימות" in the meeting, views/MeetingDetailView.jsx).
  if (isUuid(meeting)) {
    params.push(meeting);
    where += ` AND t.id IN (SELECT task_id FROM meeting_action_items WHERE meeting_id = $${params.length} AND task_id IS NOT NULL)`;
  }
  // "📁 פרויקט" in the search bar, the Kanban by project and "סקירת פרויקט" (Haim, 2026-12-19)
  if (project === 'none') where += ' AND t.project_id IS NULL';
  else if (project) {
    // one project id, or several joined by "," (the same project standing more than once in the list)
    const ids = String(project).split(',').filter(isUuid).slice(0, 50);
    if (ids.length) {
      params.push(ids);
      where += ` AND t.project_id = ANY($${params.length}::uuid[])`;
    }
  }
  if (isUuid(mine)) {
    params.push(mine);
    where += ` AND (t.created_by = $${params.length}
      OR EXISTS (SELECT 1 FROM task_assignees ma WHERE ma.task_id = t.id AND ma.user_id = $${params.length}))`;
  }
  // The search bar (components/TaskFilters.jsx): words in the title, description, notes or an
  // assignee's name, or (part of) the status or priority as it's shown…
  const text = String(q || '').trim();
  if (text) {
    params.push(`%${text.replace(/[\\%_]/g, '\\$&')}%`);
    const like = `$${params.length}`;
    const lower = text.toLowerCase();
    const shown = (labels) => labels.filter(([, label]) => label.toLowerCase().includes(lower)).map(([key]) => key);
    const statuses = await getStatuses(req.tenantId);
    params.push(shown(statuses.map((s) => [s.key, s.label])));
    const statusKeys = `$${params.length}`;
    params.push(shown(Object.entries(PRIORITY_LABELS)));
    const priorityKeys = `$${params.length}`;
    where += ` AND (t.title ILIKE ${like} OR t.description ILIKE ${like}
      OR EXISTS (SELECT 1 FROM task_notes n WHERE n.task_id = t.id AND n.body ILIKE ${like})
      OR EXISTS (SELECT 1 FROM task_projects sp WHERE sp.id = t.project_id AND sp.name ILIKE ${like})
      OR EXISTS (SELECT 1 FROM task_assignees sa JOIN users su ON su.id = sa.user_id
                 WHERE sa.task_id = t.id AND su.name ILIKE ${like})
      OR t.status = ANY(${statusKeys}::text[]) OR t.priority::text = ANY(${priorityKeys}::text[]))`;
  }
  // …and a period (inclusive days, Israel time) on the chosen date.
  const dateCol = {
    due_date: 't.due_date',
    created_at: "(t.created_at AT TIME ZONE 'Asia/Jerusalem')::date",
    completed_at: "(t.completed_at AT TIME ZONE 'Asia/Jerusalem')::date",
  }[date_field] || 't.due_date';
  const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
  if (isDay(from)) {
    params.push(from);
    where += ` AND ${dateCol} >= $${params.length}::date`;
  }
  if (isDay(to)) {
    params.push(to);
    where += ` AND ${dateCol} <= $${params.length}::date`;
  }

  // thumb_id: the task's first image, for the table's "תמונה" column (services/taskAttachments.js)
  await ensureAttachmentsTable();
  const { rows } = await pool.query(
    `SELECT t.*,
       (SELECT a.id FROM task_attachments a WHERE a.task_id = t.id AND a.mime_type ~* ${IMAGE_TYPE_SQL}
        ORDER BY a.created_at LIMIT 1) AS thumb_id,
       MAX(COALESCE(c.name, c.email)) AS creator_name,
       MAX(p.name) AS project_name, MAX(p.color) AS project_color,
       COALESCE(
         json_agg(json_build_object('id', u.id, 'name', u.name, 'email', u.email))
         FILTER (WHERE u.id IS NOT NULL), '[]'
       ) AS assignees
     FROM tasks t
     LEFT JOIN task_assignees ta ON ta.task_id = t.id
     LEFT JOIN users u ON u.id = ta.user_id
     LEFT JOIN users c ON c.id = t.created_by
     LEFT JOIN task_projects p ON p.id = t.project_id
     ${where}
     GROUP BY t.id
     ORDER BY ${sortCol} ${sortDir} NULLS LAST`,
    params
  );
  res.json(rows);
});

// The task a WhatsApp link asked to open (routes/openTaskRoutes.js), if it's in this business.
router.get('/pending-open', async (req, res) => {
  const taskId = takePendingTask(req, res);
  if (!taskId) return res.json({ taskId: null });
  const { rows } = await pool.query('SELECT id FROM tasks WHERE id = $1 AND tenant_id = $2', [taskId, req.tenantId]);
  res.json({ taskId: rows[0]?.id || null });
});

// The task's notes ("הערות ביצוע"), oldest first; see services/taskNotes.js.
router.get('/:id/notes', async (req, res) => {
  const { rows } = await pool.query('SELECT id FROM tasks WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenantId]);
  if (!rows[0]) return res.status(404).json({ error: 'Not found' });
  res.json(await listNotes(rows[0].id));
});

// Adds a note signed by whoever is acting (inside Monday: the one picked in "מי את/ה?").
router.post('/:id/notes', async (req, res) => {
  const body = String(req.body?.body ?? '').trim();
  if (!body) return res.status(400).json({ error: 'ההערה ריקה' });
  const { rows } = await pool.query('SELECT * FROM tasks WHERE id = $1 AND tenant_id = $2', [
    req.params.id,
    req.tenantId,
  ]);
  const task = rows[0];
  if (!task) return res.status(404).json({ error: 'Not found' });
  req.actor = await actorFor(req);
  if (req.actor.viaMonday && !req.actor.userId) {
    return res.status(400).json({ error: 'יש לבחור למעלה "מי את/ה?" כדי שיהיה ידוע מי כתב את ההערה' });
  }
  const note = await addNote(task.id, req.actor, body);
  await recordAction(req, { action: 'note_added', task, details: body.length > 80 ? `${body.slice(0, 80)}…` : body });
  // A note is usually meant for someone (Haim, 2026-11-15: "עמי, יצרת קשר…?" reached no one), so it
  // goes out on WhatsApp right away, with the task's other changes still waiting for an update.
  const userId = req.actor.userId || req.user.id;
  await logActivity({ task, userId, field: 'note', oldValue: null, newValue: body, eventType: 'field_changed' });
  const whatsappUpdate = await sendUpdateAndRecord(req, task);
  res.status(201).json({ ...note, whatsappUpdate });
});

// The task's files ("קבצים מצורפים"), oldest first, without their contents; see services/taskAttachments.js.
router.get('/:id/attachments', async (req, res) => {
  const { rows } = await pool.query('SELECT id FROM tasks WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenantId]);
  if (!rows[0]) return res.status(404).json({ error: 'Not found' });
  res.json(await listAttachments(rows[0].id));
});

// The file itself is the raw request body (always sent as application/octet-stream, so express.json
// never touches it — even a .json file); its name and type come in X-File-Name / X-File-Type.
router.post(
  '/:id/attachments',
  express.raw({ type: 'application/octet-stream', limit: MAX_BYTES }),
  async (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: 'הקובץ ריק' });
    let fileName = 'קובץ';
    try {
      fileName = decodeURIComponent(req.get('x-file-name') || '').trim().slice(0, 255) || fileName;
    } catch {}
    const mimeType = (req.get('x-file-type') || '').trim().slice(0, 120) || 'application/octet-stream';
    const { rows } = await pool.query('SELECT * FROM tasks WHERE id = $1 AND tenant_id = $2', [
      req.params.id,
      req.tenantId,
    ]);
    const task = rows[0];
    if (!task) return res.status(404).json({ error: 'Not found' });
    if (!(await checkAttachmentActor(req, res))) return;
    const attachment = await addAttachment(task.id, req.actor, { fileName, mimeType, data: req.body });
    await announceAttachment(req, task, fileName);
    res.status(201).json(attachment);
  }
);

// Who is attaching: inside the Monday embed someone has to be picked first.
async function checkAttachmentActor(req, res) {
  req.actor = await actorFor(req);
  if (req.actor.viaMonday && !req.actor.userId) {
    res.status(400).json({ error: 'יש לבחור למעלה "מי את/ה?" כדי שיהיה ידוע מי צירף את הקובץ' });
    return false;
  }
  return true;
}

async function announceAttachment(req, task, fileName) {
  await recordAction(req, { action: 'attachment_added', task, details: fileName });
  // Told about with the task's next WhatsApp update.
  await logActivity({
    task,
    userId: req.actor.userId || req.user.id,
    field: 'attachment',
    oldValue: null,
    newValue: fileName,
    eventType: 'field_changed',
  });
}

async function taskOf(req) {
  const { rows } = await pool.query('SELECT * FROM tasks WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenantId]);
  return rows[0] || null;
}

// A file bigger than one request (a video, say) goes in parts: begin → PUT each part (at most
// MAX_BYTES) → complete. Only then does it show up in the task's files.
router.post('/:id/attachments/large', async (req, res) => {
  const task = await taskOf(req);
  if (!task) return res.status(404).json({ error: 'Not found' });
  const { file_name, mime_type, size, parts } = req.body || {};
  if (!Number.isInteger(size) || size <= 0 || !Number.isInteger(parts) || parts < 1) {
    return res.status(400).json({ error: 'בקשה לא תקינה' });
  }
  if (!(await checkAttachmentActor(req, res))) return;
  const id = await beginLarge(task.id, req.actor, {
    fileName: String(file_name || 'קובץ').trim().slice(0, 255) || 'קובץ',
    mimeType: String(mime_type || '').trim().slice(0, 120) || 'application/octet-stream',
    size,
    parts,
  });
  res.status(201).json({ id });
});

router.put(
  '/:id/attachments/:attachmentId/parts/:idx',
  express.raw({ type: 'application/octet-stream', limit: MAX_BYTES }),
  async (req, res) => {
    const task = await taskOf(req);
    if (!task) return res.status(404).json({ error: 'Not found' });
    const idx = Number(req.params.idx);
    if (!Number.isInteger(idx) || !Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'בקשה לא תקינה' });
    if (!(await savePart(task.id, req.params.attachmentId, idx, req.body))) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true });
  }
);

router.post('/:id/attachments/:attachmentId/complete', async (req, res) => {
  const task = await taskOf(req);
  if (!task) return res.status(404).json({ error: 'Not found' });
  const attachment = await completeLarge(task.id, req.params.attachmentId);
  if (!attachment) return res.status(409).json({ error: 'ההעלאה לא הושלמה, חלקים חסרים' });
  req.actor = await actorFor(req);
  await announceAttachment(req, task, attachment.file_name);
  res.status(201).json(attachment);
});

// Images and PDFs are served inline (thumbnails, opening in a tab); anything else only as a download,
// and nothing here may run as a page on the API's own site (an uploaded .html or .svg).
const INLINE_TYPES = /^(image\/(png|jpe?g|gif|webp|bmp|avif)|application\/pdf)$/i;
router.get('/:id/attachments/:attachmentId', async (req, res) => {
  const { rows } = await pool.query('SELECT id FROM tasks WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenantId]);
  if (!rows[0]) return res.status(404).json({ error: 'Not found' });
  const file = await getAttachment(rows[0].id, req.params.attachmentId);
  if (!file) return res.status(404).json({ error: 'Not found' });
  // A big file comes one part at a time (?part=N, the first when none is asked); X-Parts says how many.
  if (file.parts) {
    const idx = req.query.part === undefined ? 0 : Number(req.query.part);
    const part = Number.isInteger(idx) ? await getPart(file.id, idx) : null;
    if (!part) return res.status(404).json({ error: 'Not found' });
    res.set({
      'Content-Type': 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'X-Parts': String(file.parts),
      'X-File-Type': encodeURIComponent(file.mime_type),
      'Access-Control-Expose-Headers': 'X-Parts, X-File-Type',
      'Cache-Control': 'private, max-age=86400',
    });
    return res.send(part);
  }
  const inline = INLINE_TYPES.test(file.mime_type);
  res.set({
    'Content-Type': inline ? file.mime_type : 'application/octet-stream',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.file_name)}`,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    'Cache-Control': 'private, max-age=86400',
  });
  res.send(file.data);
});

// The image's small copy, made and sent by the browser right after the upload (JPEG, raw body).
router.put(
  '/:id/attachments/:attachmentId/thumb',
  express.raw({ type: 'application/octet-stream', limit: MAX_THUMB_BYTES }),
  async (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: 'empty' });
    const { rows } = await pool.query('SELECT id FROM tasks WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenantId]);
    if (!rows[0]) return res.status(404).json({ error: 'Not found' });
    if (!(await setThumb(rows[0].id, req.params.attachmentId, req.body))) return res.status(404).json({ error: 'Not found' });
    res.status(204).end();
  }
);

// A video/audio file played in the page: answered in ranges (206), at most RANGE_CAP bytes each, since a
// serverless answer is capped at ~4.5MB. The <video> asks for the next range as it plays or seeks.
const RANGE_CAP = 3 * 1024 * 1024;
router.get('/:id/attachments/:attachmentId/stream', async (req, res) => {
  const { rows } = await pool.query('SELECT id FROM tasks WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenantId]);
  if (!rows[0]) return res.status(404).json({ error: 'Not found' });
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.get('range') || '');
  let start = m && m[1] !== '' ? Number(m[1]) : 0;
  let end = m && m[2] !== '' ? Number(m[2]) : Infinity;
  if (m && m[1] === '' && m[2] !== '') return res.status(416).end(); // suffix ranges: not supported
  end = Math.min(end, start + RANGE_CAP - 1);
  const part = await getRange(rows[0].id, req.params.attachmentId, start, end);
  if (!part || !/^(video|audio)\//i.test(part.mimeType)) return res.status(404).json({ error: 'Not found' });
  res.status(206).set({
    'Content-Type': part.mimeType,
    'Content-Range': `bytes ${part.start}-${part.end}/${part.size}`,
    'Content-Length': String(part.buf.length),
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=86400',
  });
  res.send(part.buf);
});

router.get('/:id/attachments/:attachmentId/thumb', async (req, res) => {
  const { rows } = await pool.query('SELECT id FROM tasks WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenantId]);
  if (!rows[0]) return res.status(404).json({ error: 'Not found' });
  const thumb = await getThumb(rows[0].id, req.params.attachmentId);
  if (!thumb) return res.status(404).json({ error: 'Not found' });
  res.set({
    'Content-Type': thumb.mimeType,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=86400',
  });
  res.send(thumb.data);
});

router.delete('/:id/attachments/:attachmentId', async (req, res) => {
  const { rows } = await pool.query('SELECT id, title FROM tasks WHERE id = $1 AND tenant_id = $2', [
    req.params.id,
    req.tenantId,
  ]);
  const task = rows[0];
  if (!task) return res.status(404).json({ error: 'Not found' });
  const removed = await deleteAttachment(task.id, req.params.attachmentId);
  if (!removed) return res.status(404).json({ error: 'Not found' });
  await recordAction(req, { action: 'attachment_deleted', task, details: removed.file_name });
  res.status(204).end();
});

router.post('/', async (req, res) => {
  const { description, priority = 'normal', due_date, assignee_ids = [] } = req.body;
  const title = typeof req.body.title === 'string' ? req.body.title.trim() : req.body.title;

  // Logged in through an embed (shared service user): the real creator is picked in the form, so
  // they're the one recorded (and notified on later changes) instead of the service user.
  const creatorId = await resolveCreatorId(req);
  if (!creatorId) return res.status(400).json({ error: 'created_by is required' });

  try {
    const project_id = await resolveProjectId(req.tenantId, req.body.project_id);
    const task = await createTaskRecord(req, creatorId, { title, description, priority, due_date, assignee_ids, project_id });
    const whatsappUpdate = req.body.send_update ? await sendUpdateAndRecord(req, task) : null;
    res.status(201).json({ ...task, whatsappUpdate });
  } catch (err) {
    if (err instanceof ProjectError) return res.status(err.status).json({ error: err.message });
    console.error('POST /api/tasks failed:', err);
    res.status(500).json({ error: err.message });
  }
});

router.patch('/:id', async (req, res) => {
  const { id } = req.params;
  // { status?, priority?, title?, description?, due_date?, assignee_ids?, archived?, send_update? }
  const { assignee_ids, archived, send_update, ...fields } = req.body;
  for (const key of Object.keys(fields)) {
    if (!EDITABLE.includes(key)) return res.status(400).json({ error: `Unknown field ${key}` });
  }
  await ensureArchiveSchema();
  if (typeof fields.title === 'string') fields.title = fields.title.trim();
  if (fields.project_id !== undefined) {
    try {
      fields.project_id = await resolveProjectId(req.tenantId, fields.project_id);
    } catch (err) {
      return res.status(err.status || 400).json({ error: err.message });
    }
  }

  const { rows: existingRows } = await pool.query(
    'SELECT * FROM tasks WHERE id = $1 AND tenant_id = $2',
    [id, req.tenantId]
  );
  const existing = existingRows[0];
  if (!existing) return res.status(404).json({ error: 'Not found' });

  let finals = null;
  if (fields.status !== undefined || archived === true) {
    const statuses = await getStatuses(req.tenantId);
    if (fields.status !== undefined && !statuses.some((s) => s.key === fields.status)) {
      return res.status(400).json({ error: 'Unknown status' });
    }
    finals = finalKeys(statuses);
  }
  // Only a completed task (in an ending status) goes to the archive.
  if (archived === true && !finals.includes(fields.status ?? existing.status)) {
    return res.status(400).json({ error: 'רק משימה שהסתיימה אפשר להעביר לארכיון' });
  }
  const archiveChange =
    archived === true && !existing.archived_at ? 'archive' : archived === false && existing.archived_at ? 'unarchive' : null;

  const client = await pool.connect();
  let updated = existing;
  try {
    await client.query('BEGIN');

    if (Object.keys(fields).length > 0 || archiveChange) {
      const updates = [];
      const params = [];
      let i = 1;
      for (const [key, value] of Object.entries(fields)) {
        updates.push(`${key} = $${i}`);
        params.push(value);
        i++;
      }
      // Completed = in an ending status (בוצע, נדחה…). Moving into one stamps the date; being in
      // any other status clears it, even if the task was completed before.
      // Back in an open status = out of the archive too.
      if (finals && fields.status !== undefined) {
        if (!finals.includes(fields.status)) updates.push('completed_at = NULL', 'archived_at = NULL');
        else if (!finals.includes(existing.status) || !existing.completed_at) updates.push('completed_at = now()');
      }
      if (archiveChange === 'archive') updates.push('archived_at = now()');
      // Restored by hand: stays out of the archive until it's completed again (taskArchive.js).
      if (archiveChange === 'unarchive') updates.push('archived_at = NULL', 'unarchived_at = now()');
      params.push(id, req.tenantId);

      const { rows } = await client.query(
        `UPDATE tasks SET ${updates.join(', ')}, updated_at = now()
         WHERE id = $${i} AND tenant_id = $${i + 1} RETURNING *`,
        params
      );
      updated = rows[0];
    }

    let previousAssigneeIds = null;
    if (Array.isArray(assignee_ids)) {
      const { rows: prevRows } = await client.query(
        'SELECT user_id FROM task_assignees WHERE task_id = $1',
        [id]
      );
      previousAssigneeIds = prevRows.map((r) => r.user_id);

      await client.query('DELETE FROM task_assignees WHERE task_id = $1', [id]);
      for (const userId of assignee_ids) {
        await client.query(
          'INSERT INTO task_assignees (task_id, user_id) VALUES ($1, $2)',
          [id, userId]
        );
      }
    }

    await client.query('COMMIT');

    // Inside Monday: the person picked on this device, else the shared login (auditLog.js).
    req.actor = await actorFor(req);
    const actorId = req.actor.userId || req.user.id;

    if (archiveChange) {
      await recordAction(req, { action: archiveChange === 'archive' ? 'task_archived' : 'task_unarchived', task: updated });
    }

    // One activity-log entry per changed field. WhatsApp waits for "עדכן על שינויים"
    // (POST /:id/send-update below).
    for (const [key, value] of Object.entries(fields)) {
      if (!sameValue(existing[key], value)) {
        await recordAction(req, {
          action: 'task_updated',
          task: updated,
          details: await describeFieldChange(req.tenantId, key, existing[key], value),
        });
        await logActivity({
          task: updated,
          userId: actorId,
          field: key,
          oldValue: existing[key],
          newValue: value,
          eventType: key === 'status' ? 'status_changed' : 'field_changed',
        });
      }
    }

    if (previousAssigneeIds !== null) {
      const changed =
        previousAssigneeIds.length !== assignee_ids.length ||
        !previousAssigneeIds.every((uid) => assignee_ids.includes(uid));
      if (changed) {
        await recordAction(req, {
          action: 'task_updated',
          task: updated,
          details: `אחראים: ${await userNames(previousAssigneeIds)} ← ${await userNames(assignee_ids)}`,
        });
        await logActivity({
          task: updated,
          userId: actorId,
          field: 'assignees',
          oldValue: previousAssigneeIds.join(','),
          newValue: assignee_ids.join(','),
          eventType: 'assigned',
        });
        await wakeClaudeIfAssigned(req, updated || existing, assignee_ids.filter((uid) => !previousAssigneeIds.includes(uid)));
      }
    }

    const { rows: assigneeRows } = await pool.query(
      `SELECT u.id, u.name, u.email FROM task_assignees ta
       JOIN users u ON u.id = ta.user_id WHERE ta.task_id = $1`,
      [id]
    );
    const { rows: creatorRows } = await pool.query('SELECT COALESCE(name, email) AS name FROM users WHERE id = $1', [
      updated.created_by,
    ]);
    const { rows: projectRows } = updated.project_id
      ? await pool.query('SELECT name, color FROM task_projects WHERE id = $1', [updated.project_id])
      : { rows: [] };
    const whatsappUpdate = send_update ? await sendUpdateAndRecord(req, updated) : null;
    res.json({
      ...updated,
      assignees: assigneeRows,
      creator_name: creatorRows[0]?.name || null,
      project_name: projectRows[0]?.name || null,
      project_color: projectRows[0]?.color || null,
      whatsappUpdate,
    });
  } catch (err) {
    console.error('PATCH /api/tasks/:id failed:', err);
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// The task window's "עדכן על שינויים": the changes since the last WhatsApp update and who'd get it…
router.get('/:id/pending-update', async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM tasks WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenantId]);
  if (!rows[0]) return res.status(404).json({ error: 'Not found' });
  res.json(await previewPendingUpdate(rows[0]));
});

// …and sending it (services/notifications.js): { changes, recipientCount, whatsappMessages, sent }.
router.post('/:id/send-update', async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM tasks WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenantId]);
  const task = rows[0];
  if (!task) return res.status(404).json({ error: 'Not found' });
  req.actor = await actorFor(req);
  res.json(await sendUpdateAndRecord(req, task));
});

// Sends the task's pending WhatsApp update and notes in the activity log who got it. Called within
// the request that made the change (creating/saving with "שלח עדכון בוואטסאפ", adding a note), not as
// a second request from the browser: a phone closed right after "שמור" never sent that one.
// req.actor must already be set (actorFor). A failure is logged and returned, never thrown — the
// change itself was saved.
async function sendUpdateAndRecord(req, task) {
  let result;
  try {
    result = await sendPendingUpdate({ task, userId: req.actor.userId || req.user.id });
  } catch (err) {
    console.error(`WhatsApp update for task ${task.id} failed:`, err);
    return { changes: [], recipientCount: 0, whatsappMessages: [], sent: false, error: err.message };
  }
  if (result.changes.length) {
    const namesOf = (pick) => [...new Set(result.whatsappMessages.filter(pick).map((m) => m.recipientName))];
    const sentTo = namesOf((m) => m.sent);
    const heldFor = namesOf((m) => m.queued);
    const held = result.whatsappMessages.find((m) => m.queued);
    await recordAction(req, {
      action: 'task_updated',
      task,
      details: sentTo.length
        ? `עדכון וואטסאפ נשלח אל: ${sentTo.join(', ')}`
        : heldFor.length
          ? `עדכון וואטסאפ ממתין בתור (מחוץ לשעות השליחה) — יישלח ${held.sendAt} אל: ${heldFor.join(', ')}`
          : 'עדכון וואטסאפ — לא נשלח לאף אחד',
    });
  }
  return result;
}

router.delete('/:id', async (req, res) => {
  const { id } = req.params;
  // task_assignees/task_watchers/task_activity_log/notifications/task_files
  // all have ON DELETE CASCADE on task_id (see migrations/001_init.sql), so
  // deleting the task row is enough.
  const { rows } = await pool.query(
    'DELETE FROM tasks WHERE id = $1 AND tenant_id = $2 RETURNING id, title',
    [id, req.tenantId]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Not found' });
  await recordAction(req, { action: 'task_deleted', task: rows[0] });
  res.status(204).end();
});

export default router;
