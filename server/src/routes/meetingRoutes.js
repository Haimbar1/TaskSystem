import express, { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { pool } from '../db.js';
import { requireActor } from '../services/auditLog.js';
import { resolveCreatorId, createTaskRecord } from '../services/taskCreate.js';
import { transcribe, analyze, matchUser, MissingKeyError } from '../services/aiClient.js';
import {
  CHUNK_MAX_BYTES, saveChunk, readAudio, getTranscript, saveTranscript, finishUpload, getMeeting, listMeetings, replaceParticipants, replaceItems,
  ensureMeetingTables, sendMeetingSummary,
} from '../services/meetings.js';

const router = Router();
const isUuid = (s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(s));
router.use((req, res, next) => (req.method === 'GET' ? next() : requireActor(req, res, next)));

router.get('/', async (req, res) => {
  res.json(await listMeetings(req.tenantId, req.query.q));
});

// One piece of a recording: the browser slices the audio into <= 3MB parts (PUT, raw bytes).
router.put('/audio/:uploadId/:idx', express.raw({ type: 'application/octet-stream', limit: CHUNK_MAX_BYTES }), async (req, res) => {
  const idx = Number(req.params.idx);
  if (!isUuid(req.params.uploadId) || !Number.isInteger(idx) || idx < 0 || !Buffer.isBuffer(req.body) || !req.body.length) {
    return res.status(400).json({ error: 'חתיכת הקלטה לא תקינה' });
  }
  await saveChunk(req.tenantId, req.params.uploadId, idx, req.body);
  res.json({ ok: true });
});

// One piece of a long recording (the browser cuts it into pieces of about 10 minutes): transcribed in
// a request of its own, so an hour doesn't have to fit in one. The transcript is kept for /analyze.
router.post('/transcribe', async (req, res) => {
  const { upload_id, mime } = req.body || {};
  if (!isUuid(upload_id)) return res.status(400).json({ error: 'בקשה לא תקינה' });
  try {
    if (!(await getTranscript(req.tenantId, upload_id))) {
      const audio = await readAudio(req.tenantId, upload_id);
      if (!audio) return res.status(400).json({ error: 'ההקלטה לא הועלתה' });
      // a piece with no speech (silence) just stays empty
      await saveTranscript(req.tenantId, upload_id, (await transcribe(req.tenantId, audio, mime)) || ' ');
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('POST /api/meetings/transcribe failed:', err);
    res.status(err instanceof MissingKeyError ? 424 : 500).json({ error: err.message });
  }
});

// After the recording and the questions: transcribes and analyzes it.
//  kind 'meeting' → saved as a meeting (with participants and action items) and returned;
//  kind 'tasks'   → a voice note: nothing is saved here, the proposed tasks are returned for review.
// body: { upload_id, mime, kind, title?, hint?, participants?: [{ user_id?, name, phone? }] }
router.post('/analyze', async (req, res) => {
  const { upload_id, upload_ids, file_groups, mime, kind, title, hint, participants = [], no_tasks } = req.body || {};
  // one recording, or the pieces of a long one in order
  const ids = Array.isArray(upload_ids) && upload_ids.length ? upload_ids : [upload_id];
  if (!ids.every(isUuid) || !['meeting', 'tasks'].includes(kind)) return res.status(400).json({ error: 'בקשה לא תקינה' });
  try {
    // a retry after a failed summary starts from the saved transcripts, not from the audio
    const parts = [];
    for (const id of ids) {
      let t = await getTranscript(req.tenantId, id);
      if (!t) {
        const audio = await readAudio(req.tenantId, id);
        if (!audio) return res.status(400).json({ error: 'ההקלטה לא הועלתה' });
        t = (await transcribe(req.tenantId, audio, mime)) || ' ';
        await saveTranscript(req.tenantId, id, t);
      }
      parts.push(t.trim());
    }
    // Several files uploaded together (Haim, 2026-12-05): each file's pieces are joined under its own heading,
    // and the summary is told they are in no particular order (the conclusions may be in the first one).
    const groups =
      Array.isArray(file_groups) && file_groups.length > 1 && file_groups.every((g) => Number.isInteger(g?.count) && g.count > 0) && file_groups.reduce((n, g) => n + g.count, 0) === parts.length
        ? file_groups
        : null;
    let transcript;
    if (groups) {
      let at = 0;
      transcript = groups
        .map((g, i) => {
          const text = parts.slice(at, at + g.count).filter(Boolean).join('\n\n');
          at += g.count;
          return `=== קובץ ${i + 1} מתוך ${groups.length}${g.name ? ` (${String(g.name).slice(0, 80)})` : ''} ===\n${text || '(לא זוהה דיבור בקובץ הזה)'}`;
        })
        .join('\n\n');
      if (!parts.some(Boolean)) transcript = '';
    } else {
      transcript = parts.filter(Boolean).join('\n\n');
    }
    if (!transcript) return res.status(422).json({ error: 'לא זוהה דיבור בהקלטה' });
    const { rows: users } = await pool.query(
      "SELECT id, name, phone FROM users WHERE tenant_id = $1 AND email IS DISTINCT FROM 'embed@service.local'",
      [req.tenantId]
    );
    const found = await analyze(req.tenantId, transcript, { kind, userNames: users.map((u) => u.name), hint, multiFile: groups ? groups.length : 0, noTasks: kind === 'meeting' && !!no_tasks });
    const items = (kind === 'meeting' && no_tasks ? [] : found.items).map((i) => {
      // a task can have several people in charge ("לחיים ולמשה"): all that match are kept for the review of a
      // voice note; a meeting's point keeps one assignee (the first)
      const ids = [...new Set(i.assignee_names.map((n) => matchUser(n, users)?.id).filter(Boolean))];
      return { title: i.title, description: i.description, assignee_user_id: ids[0] || null, assignee_user_ids: kind === 'tasks' ? ids : undefined, due_date: i.due_date };
    });
    if (kind === 'tasks') {
      for (const id of ids) await finishUpload(req.tenantId, id);
      return res.json({ kind, transcript, summary: found.summary, items });
    }

    // spoken names that aren't already picked become guests the user can complete with a phone
    const chosen = participants.map((p) => ({ user_id: p.user_id || null, name: p.name || '', phone: p.phone || '' }));
    for (const name of found.participants) {
      const u = matchUser(name, users);
      if (u ? chosen.some((c) => c.user_id === u.id) : chosen.some((c) => c.name === name)) continue;
      chosen.push(u ? { user_id: u.id, name: u.name, phone: '' } : { user_id: null, name, phone: '' });
    }
    const creatorId = await resolveCreatorId(req);
    const client = await pool.connect();
    let id;
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        'INSERT INTO meetings (tenant_id, title, summary, transcript, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id',
        [req.tenantId, String(title || '').trim() || found.title || 'ישיבה', found.summary, transcript, creatorId]
      );
      id = rows[0].id;
      await replaceParticipants(client, id, chosen);
      await replaceItems(client, id, items);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    for (const id of ids) await finishUpload(req.tenantId, id);
    res.status(201).json({ kind, meeting: await getMeeting(req.tenantId, id) });
  } catch (err) {
    console.error('POST /api/meetings/analyze failed:', err);
    res.status(err instanceof MissingKeyError ? 424 : 500).json({ error: err.message });
  }
});

router.get('/:id', async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(404).json({ error: 'לא נמצא' });
  const m = await getMeeting(req.tenantId, req.params.id);
  if (!m) return res.status(404).json({ error: 'לא נמצא' });
  res.json(m);
});

// The review screen saves the whole meeting: { title, summary, participants, items }
router.patch('/:id', async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(404).json({ error: 'לא נמצא' });
  const existing = await getMeeting(req.tenantId, req.params.id);
  if (!existing) return res.status(404).json({ error: 'לא נמצא' });
  const { title, summary, participants, items } = req.body || {};
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('UPDATE meetings SET title = $1, summary = $2 WHERE id = $3', [
      typeof title === 'string' ? title.trim() : existing.title,
      typeof summary === 'string' ? summary : existing.summary,
      existing.id,
    ]);
    if (Array.isArray(participants)) await replaceParticipants(client, existing.id, participants);
    if (Array.isArray(items)) await replaceItems(client, existing.id, items);
    await client.query('COMMIT');
    res.json(await getMeeting(req.tenantId, existing.id));
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

router.delete('/:id', async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(404).json({ error: 'לא נמצא' });
  await ensureMeetingTables();
  await pool.query('DELETE FROM meetings WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenantId]);
  res.status(204).end();
});

// Turns reviewed action items into tasks. body: { meeting_id?, items: [{ id?, title, description,
// assignee_user_id?, due_date? }] }. A missing assignee / due date simply stays empty (the user can
// fill them in the task); with meeting_id the items are linked to the tasks they became.
router.post('/create-tasks', async (req, res) => {
  const { meeting_id, items } = req.body || {};
  if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'אין משימות ליצירה' });
  const creatorId = await resolveCreatorId(req);
  if (!creatorId) return res.status(400).json({ error: 'created_by is required' });
  if (meeting_id && !(isUuid(meeting_id) && (await getMeeting(req.tenantId, meeting_id)))) {
    return res.status(404).json({ error: 'הישיבה לא נמצאה' });
  }
  const { rows: tenantUsers } = await pool.query('SELECT id FROM users WHERE tenant_id = $1', [req.tenantId]);
  const valid = new Set(tenantUsers.map((u) => u.id));
  const created = [];
  const failed = [];
  for (const it of items) {
    const title = String(it.title || '').trim();
    if (!title) continue;
    try {
      const task = await createTaskRecord(req, creatorId, {
        title,
        description: it.description || null,
        due_date: /^\d{4}-\d{2}-\d{2}$/.test(it.due_date || '') ? it.due_date : null,
        assignee_ids: (Array.isArray(it.assignee_user_ids) ? it.assignee_user_ids : [it.assignee_user_id]).filter((x) => x && valid.has(x)),
      });
      created.push(task);
      if (meeting_id && isUuid(it.id)) {
        await pool.query('UPDATE meeting_action_items SET task_id = $1 WHERE id = $2 AND meeting_id = $3', [task.id, it.id, meeting_id]);
      }
    } catch (err) {
      console.error('create task from meeting failed:', err);
      failed.push(title);
    }
  }
  res.status(created.length ? 201 : 500).json({ created: created.length, failed, tasks: created });
});

router.post('/:id/send-summary', async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(404).json({ error: 'לא נמצא' });
  const m = await getMeeting(req.tenantId, req.params.id);
  if (!m) return res.status(404).json({ error: 'לא נמצא' });
  if (!m.participants.length) return res.status(400).json({ error: 'אין משתתפים' });
  res.json(await sendMeetingSummary(req.tenantId, m));
});

export default router;
