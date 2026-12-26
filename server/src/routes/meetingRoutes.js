import express, { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { pool } from '../db.js';
import { requireActor, actorFor } from '../services/auditLog.js';
import { syncPortalMembers } from '../portalProvision.js';
import { getEmbedToken, isEmbedUser } from '../embed.js';
import { resolveCreatorId, createTaskRecord } from '../services/taskCreate.js';
import { transcribe, formatTranscriptPart, nameSpeakers, makeInfographic, makeRecap, MissingKeyError } from '../services/aiClient.js';
import { createHash } from 'node:crypto';
import { analyzeUploads } from '../services/recordingAnalysis.js';
import { enqueueRecordingJob, getRecordingJob, listOpenRecordingJobs, processRecordingJob, requeueRecordingJob, dismissRecordingJobs } from '../services/recordingJobs.js';
import {
  CHUNK_MAX_BYTES, saveChunk, readAudio, getTranscript, saveTranscript, finishUpload, getMeeting, listMeetings, splitTranscript, saveFormattedPart, replaceParticipants, replaceItems,
  ensureMeetingTables, sendMeetingSummary, parseStartedAt, maySeeMeeting, isMeetingManager,
} from '../services/meetings.js';
import { moveTargets, mayMoveTo, targetUsers, moveMeeting } from '../services/meetingMove.js';
import { resolveProjectId } from '../services/taskProjects.js';
import { markVoicesToLearn, voicesToLearn, getVoiceClip, learnVoice } from '../services/voiceSamples.js';

const router = Router();
const isUuid = (s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(s));

// No meetings inside Monday (Haim, 2026-12-20): there the person is whoever was picked in "מי את/ה?",
// with no sign-in, so anyone could pick a participant's name and read the transcript. Meetings are seen
// only on the site, after signing in. A voice note that becomes tasks still works there (it records,
// transcribes and analyzes as kind 'tasks', and creates tasks without a meeting).
const NOT_IN_MONDAY = 'את הפגישות רואים רק באתר מערכת המשימות, אחרי התחברות — לא מתוך Monday';
router.use((req, res, next) => {
  if (!isEmbedUser(req.user)) return next();
  const p = req.path;
  if (req.method === 'PUT' && p.startsWith('/audio/')) return next();
  if (req.method === 'POST' && p === '/transcribe') return next();
  if (req.method === 'POST' && p === '/analyze' && req.body?.kind === 'tasks') return next();
  if (req.method === 'POST' && p === '/create-tasks' && !req.body?.meeting_id) return next();
  // the lists answer empty, so screens that read them (the meeting filter, the recordings watcher) carry on
  if (req.method === 'GET' && (p === '/' || p === '/jobs')) return res.json([]);
  res.status(403).json({ error: NOT_IN_MONDAY, code: 'meetings-not-in-monday' });
});
router.use((req, res, next) => (req.method === 'GET' ? next() : requireActor(req, res, next)));

// Every meeting (Haim, 2026-12-20) — its summary, transcript, recap and every action on it — is only for
// its participants and whoever recorded it. Anyone else doesn't get it in the list, and gets a 403 when
// opening it by link. Its tasks stay visible (the tasks routes don't ask).
const PRIVATE_MSG = 'רק מי שהשתתף בפגישה הזאת יכול לראות אותה';
async function viewerId(req) {
  try {
    return (req.actor || (await actorFor(req))).userId || null;
  } catch {
    return null;
  }
}
// A "👁 מנהל פגישות" (set by the super admin in the portal — Haim, 2026-12-20) sees every meeting. The
// list is read from the portal at most once a minute (syncPortalMembers).
async function seesAll(req, userId) {
  if (!userId) return false;
  try {
    if (!(await getEmbedToken(req.tenantId))) await syncPortalMembers(req.tenantId);
  } catch {
    /* the last list read stays */
  }
  return isMeetingManager(req.tenantId, userId).catch(() => false);
}
// The meeting if this person may see it; otherwise answers (404 / 403) and returns null.
async function openMeeting(req, res, id = req.params.id) {
  if (!isUuid(id)) {
    res.status(404).json({ error: 'לא נמצא' });
    return null;
  }
  const m = await getMeeting(req.tenantId, id);
  if (!m) {
    res.status(404).json({ error: 'לא נמצא' });
    return null;
  }
  const viewer = await viewerId(req);
  if (!maySeeMeeting(m, viewer, { allMeetings: await seesAll(req, viewer) })) {
    res.status(403).json({ error: PRIVATE_MSG, code: 'meeting-private' });
    return null;
  }
  return m;
}

router.get('/', async (req, res) => {
  const viewer = await viewerId(req);
  res.json(await listMeetings(req.tenantId, req.query.q, viewer, { allMeetings: await seesAll(req, viewer) }));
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
//    `text` instead of an upload (kind 'tasks' only) = the words the browser already wrote while the person spoke.
// body: { upload_id | text, mime, kind, title?, hint?, participants?: [{ user_id?, name, phone? }] }
router.post('/analyze', async (req, res) => {
  const { upload_id, upload_ids, file_groups, mime, kind, title, hint, participants = [], no_tasks, started_at, project_id } = req.body || {};
  // one recording, or the pieces of a long one in order
  const text = kind === 'tasks' && typeof req.body?.text === 'string' ? req.body.text.trim().slice(0, 20000) : '';
  const ids = text ? [] : Array.isArray(upload_ids) && upload_ids.length ? upload_ids : [upload_id];
  if (!ids.every(isUuid) || !['meeting', 'tasks'].includes(kind)) return res.status(400).json({ error: 'בקשה לא תקינה' });
  try {
    // the meeting's project, picked in the recording window (Haim, 2026-12-19)
    const projectId = kind === 'meeting' ? await resolveProjectId(req.tenantId, project_id || null).catch(() => null) : null;
    const out = await analyzeUploads({
      tenantId: req.tenantId,
      creatorId: kind === 'meeting' ? await resolveCreatorId(req) : null,
      ids, text, fileGroups: file_groups, mime, kind, title, hint, participants, noTasks: no_tasks, startedAt: started_at, projectId,
    });
    res.status(kind === 'meeting' ? 201 : 200).json(out);
  } catch (err) {
    console.error('POST /api/meetings/analyze failed:', err);
    res.status(err.status || (err instanceof MissingKeyError ? 424 : 500)).json({ error: err.message });
  }
});

// Background processing (Haim, 2026-12-05): the recording is already uploaded; the server transcribes and
// summarizes it by itself (services/recordingJobs.js, kicked off here and finished by the cron if needed),
// creates the meeting, and the browser can be closed. body: { upload_ids, file_groups?, mime, title?, hint?, participants?, no_tasks? }
router.post('/jobs', async (req, res) => {
  const { upload_ids, file_groups, mime, title, hint, participants = [], no_tasks, started_at, project_id } = req.body || {};
  if (!Array.isArray(upload_ids) || !upload_ids.length || !upload_ids.every(isUuid)) return res.status(400).json({ error: 'בקשה לא תקינה' });
  const creatorId = await resolveCreatorId(req);
  const projectId = await resolveProjectId(req.tenantId, project_id || null).catch(() => null);
  const job = await enqueueRecordingJob(req.tenantId, creatorId, { upload_ids, file_groups, mime, title, hint, participants, no_tasks, started_at: parseStartedAt(started_at), project_id: projectId });
  // Not started here: on Vercel a function is frozen once it has answered, so work started after the answer
  // stalls (it claimed the job, then sat frozen, and the browser's /run found it taken — a 3-minute meeting
  // waited ~6 minutes for the cron, 2026-12-12). The browser's POST /jobs/:id/run does it, the cron backs it up.
  res.status(202).json(job);
});

router.get('/jobs', async (req, res) => {
  res.json(await listOpenRecordingJobs(req.tenantId));
});

// The browser starts the work and may leave: the request keeps running on the server (and the cron finishes
// whatever is left).
router.post('/jobs/:id/run', async (req, res) => {
  if (!isUuid(req.params.id) || !(await getRecordingJob(req.tenantId, req.params.id))) return res.status(404).json({ error: 'לא נמצא' });
  await processRecordingJob(req.params.id);
  res.json(await getRecordingJob(req.tenantId, req.params.id));
});

router.post('/jobs/dismiss-all', async (req, res) => {
  res.json({ dismissed: await dismissRecordingJobs(req.tenantId) });
});
router.post('/jobs/:id/dismiss', async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(404).json({ error: 'לא נמצא' });
  res.json({ dismissed: await dismissRecordingJobs(req.tenantId, req.params.id) });
});

router.post('/jobs/:id/retry', async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(404).json({ error: 'לא נמצא' });
  if (!(await requeueRecordingJob(req.tenantId, req.params.id))) return res.status(409).json({ error: 'העיבוד לא במצב של כישלון' });
  await processRecordingJob(req.params.id);
  res.json(await getRecordingJob(req.tenantId, req.params.id));
});

router.get('/jobs/:id', async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(404).json({ error: 'לא נמצא' });
  const job = await getRecordingJob(req.tenantId, req.params.id);
  if (!job) return res.status(404).json({ error: 'לא נמצא' });
  res.json(job);
});

// Lays the transcript out for reading (paragraphs + a speaker each), one piece per request so a long meeting
// fits the time limit: body { part } from 0; the answer says how many pieces there are, the client goes on
// until done. A piece is built on the speakers already named in the earlier ones.
router.post('/:id/format-transcript', async (req, res) => {
  const part = Number(req.body?.part) || 0;
  try {
    const m = await openMeeting(req, res);
    if (!m) return;
    const parts = splitTranscript(m.transcript);
    if (!parts.length) return res.status(422).json({ error: 'אין תמלול לסדר' });
    if (part < 0 || part >= parts.length) return res.json({ done: true, total: parts.length });
    const known = part === 0 ? [] : [...new Set((m.transcript_formatted.match(/^[^\n|]{1,30}(?= \|\| )/gm) || []).map((x) => x.trim()))];
    const raw = await formatTranscriptPart(req.tenantId, parts[part], { participants: m.participants.map((p) => p.name).filter(Boolean), knownSpeakers: known });
    // "@@ משתתף א = חיים": a speaker of the earlier pieces was recognized in this one — renamed everywhere
    const renames = [];
    const voices = []; // [tag, name]: a voice of this piece named from the conversation (to learn it)
    const out = raw
      .split('\n')
      .filter((line) => {
        const v = line.match(/^\s*##\s*(?:קול\s*)?([A-Za-z0-9_]{1,12}-[a-z0-9]{3})\s*=\s*(.{1,40}?)\s*$/);
        if (v) { voices.push([v[1], v[2].trim()]); return false; }
        const r = line.match(/^\s*@@\s*(.{1,30}?)\s*=\s*(.{1,40}?)\s*$/);
        if (!r) return true;
        // only a speaker still called "משתתף …" is renamed: a name (above all one from a voice sample) stays
        if (known.includes(r[1]) && r[1].startsWith('משתתף') && r[2] && !r[2].includes('||')) renames.push([r[1], r[2]]);
        return false;
      })
      .join('\n')
      .trim();
    if (voices.length) await markVoicesToLearn(req.tenantId, m, voices).catch((err) => console.warn('[voices] could not mark voices to learn:', err?.message || err));
    if (part > 0 && renames.length) {
      let before = m.transcript_formatted;
      for (const [from, to] of renames) before = before.split('\n').map((l) => (l.startsWith(`${from} || `) ? `${to}${l.slice(from.length)}` : l)).join('\n');
      if (before !== m.transcript_formatted) await saveFormattedPart(req.tenantId, m.id, 0, before);
    }
    await saveFormattedPart(req.tenantId, m.id, part, out);
    // the last piece: anyone still "משתתף א/ב…" is named from the whole meeting (who is asked and answers)
    if (part === parts.length - 1) {
      const names = m.participants.map((p) => p.name).filter(Boolean);
      const done = await getMeeting(req.tenantId, m.id);
      const voiceNamed = [...new Set([...(m.transcript.matchAll(/\[קול: ([^\]]+)\]/g))].map((x) => x[1].trim()))];
      const renamed = await nameSpeakers(req.tenantId, done?.transcript_formatted || '', names, voiceNamed);
      if (renamed.length) {
        const text = done.transcript_formatted
          .split('\n')
          .map((l) => {
            const r = renamed.find(([from]) => l.startsWith(`${from} || `));
            return r ? `${r[1]}${l.slice(r[0].length)}` : l;
          })
          .join('\n');
        await saveFormattedPart(req.tenantId, m.id, 0, text);
      }
    }
    const last = part === parts.length - 1;
    res.json({ done: last, part, total: parts.length, learn: last ? await voicesToLearn(req.tenantId, m.id).catch(() => []) : [] });
  } catch (err) {
    console.error('POST /api/meetings/:id/format-transcript failed:', err);
    res.status(err instanceof MissingKeyError ? 424 : 500).json({ error: err.message });
  }
});

// Learning a voice from the meeting (Haim, 2026-12-18): the browser takes the piece's audio, cuts the clip's
// seconds (the server has no audio decoder), and sends the 16kHz WAV back. Only for a participant with no
// voice sample yet (see voiceSamples.voicesToLearn).
router.get('/:id/voice-clips/:clipId/audio', async (req, res) => {
  if (!isUuid(req.params.id) || !isUuid(req.params.clipId)) return res.status(404).json({ error: 'לא נמצא' });
  if (!(await openMeeting(req, res))) return;
  const clip = await getVoiceClip(req.tenantId, req.params.id, req.params.clipId);
  if (!clip) return res.status(404).json({ error: 'לא נמצא' });
  const audio = await readAudio(req.tenantId, clip.upload_id);
  if (!audio) return res.status(410).json({ error: 'ההקלטה כבר נמחקה' });
  res.set('Content-Type', clip.mime || 'audio/webm');
  res.set('Cache-Control', 'no-store');
  res.send(audio);
});
router.post('/:id/voice-clips/:clipId/learn', async (req, res) => {
  if (!isUuid(req.params.id) || !isUuid(req.params.clipId)) return res.status(404).json({ error: 'לא נמצא' });
  if (!(await openMeeting(req, res))) return;
  const clip = await getVoiceClip(req.tenantId, req.params.id, req.params.clipId);
  if (!clip) return res.status(404).json({ error: 'לא נמצא' });
  const buf = Buffer.from(String(req.body?.audio_base64 || ''), 'base64');
  // a WAV of 2–12 seconds at 16kHz mono 16-bit
  if (buf.length < 64000 || buf.length > 400000 || buf.toString('ascii', 0, 4) !== 'RIFF') return res.status(400).json({ error: 'דגימה לא תקינה' });
  res.json({ learned: await learnVoice(req.tenantId, req.params.id, clip, buf) });
});

// "העבר לעסק אחר": the businesses this person may move a meeting to, and the people of one of them.
router.get('/move-targets', async (req, res) => {
  res.json(await moveTargets(req));
});
router.get('/move-targets/:tenantId/users', async (req, res) => {
  if (!isUuid(req.params.tenantId) || !(await mayMoveTo(req, req.params.tenantId))) return res.status(403).json({ error: 'אין גישה לעסק הזה' });
  res.json(await targetUsers(req.params.tenantId));
});
// body: { tenant_id, participants: [{ user_id?, name, phone? }] } — the participants picked from the new business
router.post('/:id/move', async (req, res) => {
  const { tenant_id, participants } = req.body || {};
  if (!isUuid(req.params.id)) return res.status(404).json({ error: 'לא נמצא' });
  if (!isUuid(tenant_id) || !(await mayMoveTo(req, tenant_id))) return res.status(403).json({ error: 'אין גישה לעסק הזה' });
  if (!(await openMeeting(req, res))) return;
  try {
    const ok = await moveMeeting(req.tenantId, req.params.id, tenant_id, Array.isArray(participants) ? participants : []);
    if (!ok) return res.status(404).json({ error: 'לא נמצא' });
    const { rows } = await pool.query('SELECT name FROM tenants WHERE id = $1', [tenant_id]);
    console.log(`[meeting] ${req.params.id} moved from business ${req.tenantId} to ${tenant_id} by ${req.user.email}`);
    res.json({ ok: true, tenant_id, tenant_name: rows[0]?.name || '' });
  } catch (err) {
    console.error('POST /api/meetings/:id/move failed:', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/:id', async (req, res) => {
  const m = await openMeeting(req, res);
  if (m) res.json(m);
});

// The review screen saves the whole meeting: { title, summary, participants, items, project_id? }
// project_id: the project the meeting is about ('' / null = none; not sent = unchanged). Its tasks
// start in that project (create-tasks below).
router.patch('/:id', async (req, res) => {
  const existing = await openMeeting(req, res);
  if (!existing) return;
  const { title, summary, participants, items, started_at } = req.body || {};
  let projectId = existing.project_id;
  if (req.body?.project_id !== undefined) {
    try {
      projectId = await resolveProjectId(req.tenantId, req.body.project_id);
    } catch (err) {
      return res.status(err.status || 400).json({ error: err.message });
    }
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('UPDATE meetings SET title = $1, summary = $2, started_at = $3, project_id = $5 WHERE id = $4', [
      typeof title === 'string' ? title.trim() : existing.title,
      typeof summary === 'string' ? summary : existing.summary,
      // "מועד הישיבה": sent → that time (empty → back to when it was recorded); not sent → unchanged
      started_at === undefined ? existing.started_at : parseStartedAt(started_at),
      existing.id,
      projectId,
    ]);
    if (Array.isArray(participants)) await replaceParticipants(client, existing.id, participants);
    if (Array.isArray(items)) await replaceItems(client, existing.id, items);
    // The meeting's project changed: its tasks already made follow it — those that were in the old
    // project or in none; a task someone moved to another project stays there (Haim, 2026-12-20).
    if ((projectId || null) !== (existing.project_id || null)) {
      await client.query(
        `UPDATE tasks SET project_id = $1
          WHERE tenant_id = $2
            AND id IN (SELECT task_id FROM meeting_action_items WHERE meeting_id = $3 AND task_id IS NOT NULL)
            AND (project_id IS NULL OR project_id IS NOT DISTINCT FROM $4::uuid)`,
        [projectId || null, req.tenantId, existing.id, existing.project_id || null]
      );
    }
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
  if (!(await openMeeting(req, res))) return;
  await ensureMeetingTables();
  await pool.query('DELETE FROM meetings WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenantId]);
  res.status(204).end();
});

// Turns reviewed action items into tasks. body: { meeting_id?, project_id?, items: [{ id?, title, description,
// assignee_user_id?, due_date? }] }. A missing assignee / due date simply stays empty (the user can
// fill them in the task); with meeting_id the items are linked to the tasks they became. The tasks go
// into project_id when sent, else into the meeting's project (Haim, 2026-12-19).
router.post('/create-tasks', async (req, res) => {
  const { meeting_id, items } = req.body || {};
  if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'אין משימות ליצירה' });
  const creatorId = await resolveCreatorId(req);
  if (!creatorId) return res.status(400).json({ error: 'created_by is required' });
  const meeting = meeting_id ? await openMeeting(req, res, meeting_id) : null;
  if (meeting_id && !meeting) return;
  let projectId = meeting?.project_id || null;
  if (req.body?.project_id !== undefined) {
    try {
      projectId = await resolveProjectId(req.tenantId, req.body.project_id);
    } catch (err) {
      return res.status(err.status || 400).json({ error: err.message });
    }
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
        project_id: projectId,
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

// (Re)makes the infographic from the saved summary — for older meetings and after the summary was rewritten.
router.post('/:id/infographic', async (req, res) => {
  const m = await openMeeting(req, res);
  if (!m) return;
  if (!m.summary.trim()) return res.status(400).json({ error: 'אין סיכום ליצירת אינפוגרפיקה' });
  try {
    const infographic = await makeInfographic(req.tenantId, m.summary, m.title);
    await pool.query('UPDATE meetings SET infographic = $1 WHERE id = $2', [JSON.stringify(infographic), m.id]);
    res.json({ infographic });
  } catch (err) {
    res.status(err instanceof MissingKeyError ? 400 : 500).json({ error: err.message });
  }
});

// The AI recap at the top of the meeting (aiClient.js makeRecap). Made the first time the meeting is
// opened (the page asks for it when there is none) and kept; `based_on` = a hash of the summary it was
// made from, so the page can tell when the summary changed since. ?force=1 makes it again.
const recapBasis = (m) => createHash('md5').update(`${m.title}\n${m.summary.trim() || m.transcript}`).digest('hex').slice(0, 16);
router.post('/:id/recap', async (req, res) => {
  const m = await openMeeting(req, res);
  if (!m) return;
  if (m.recap && !req.query.force) return res.json({ recap: m.recap });
  if (!m.summary.trim() && !m.transcript.trim()) return res.status(400).json({ error: 'אין סיכום או תמלול ליצירת תקציר' });
  try {
    const recap = { ...(await makeRecap(req.tenantId, m)), based_on: recapBasis(m), made_at: new Date().toISOString() };
    await pool.query('UPDATE meetings SET recap = $1 WHERE id = $2', [JSON.stringify(recap), m.id]);
    res.json({ recap });
  } catch (err) {
    res.status(err instanceof MissingKeyError ? 400 : 500).json({ error: err.message });
  }
});
// Whether the summary (or title) changed since the recap was made.
router.get('/:id/recap-basis', async (req, res) => {
  const m = await openMeeting(req, res);
  if (!m) return;
  res.json({ basis: recapBasis(m) });
});

router.post('/:id/send-summary', async (req, res) => {
  const m = await openMeeting(req, res);
  if (!m) return;
  if (!m.participants.length) return res.status(400).json({ error: 'אין משתתפים' });
  // the infographic PDF drawn by the browser, base64 (optional; up to ~3 MB)
  let pdf = null;
  const b64 = typeof req.body?.pdf === 'string' ? req.body.pdf : '';
  if (b64 && b64.length < 4_000_000) {
    const buf = Buffer.from(b64, 'base64');
    if (buf.subarray(0, 5).toString() === '%PDF-') pdf = buf;
  }
  res.json(await sendMeetingSummary(req.tenantId, m, { pdf, pdfName: req.body?.pdf_name }));
});

export default router;
