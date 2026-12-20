import { pool } from '../db.js';
import { whatsappCredentials } from '../tenantSecrets.js';
import { GRAPH_API_URL, toWhatsAppNumber, wabaOfPhone } from './whatsapp.js';
import { recordMessage } from './whatsappLog.js';
import { inSendWindowFor, nextSendTime, formatSendTime } from './sendWindow.js';
import { getMeetingTemplate } from './whatsappTemplates.js';
import { messageLink, defaultMessageLink } from './messageLink.js';
import { getStatuses, finalKeys } from './taskStatuses.js';
import { ensureProjectSchema } from './taskProjects.js';

// Same as migrations/012_meetings.sql (keep in sync), inlined so a serverless deploy creates the
// tables on first use.
const CREATE = `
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
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS transcript_formatted TEXT NOT NULL DEFAULT '';
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS infographic JSONB;
-- when the meeting itself started (the recording's start), not when it was transcribed (Haim, 2026-12-15);
-- empty for older meetings, which show created_at
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;
-- the AI recap shown at the top of the meeting (Haim, 2026-12-17): { topic, points, decisions, based_on }
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS recap JSONB;
-- "👁 מנהל פגישות" (Haim, 2026-12-20): who sees every meeting of the business — set by the super admin in
-- the portal, copied here by portalProvision.syncPortalMembers (by e-mail, so a super admin counts too)
CREATE TABLE IF NOT EXISTS meeting_managers (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  PRIMARY KEY (tenant_id, email)
);
-- (unused since every meeting is participants-only — Haim, 2026-12-20; kept so old deploys still match)
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS is_private BOOLEAN NOT NULL DEFAULT false;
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
CREATE TABLE IF NOT EXISTS meeting_transcripts (
  upload_id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  transcript TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Learning voices from meetings (Haim, 2026-12-18): per voice of a piece that has no sample, its longest
-- turn. When the transcript is laid out and that voice turns out to be a participant with no voice sample,
-- user_id is set and the browser cuts those seconds from the piece's audio (kept until then, at most a week)
-- and saves them as that person's sample.
CREATE TABLE IF NOT EXISTS meeting_voice_clips (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  upload_id UUID NOT NULL,
  meeting_id UUID REFERENCES meetings(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  start_s REAL NOT NULL,
  end_s REAL NOT NULL,
  mime TEXT,
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS meeting_voice_clips_meeting ON meeting_voice_clips (meeting_id);`;

let ready = false;
export async function ensureMeetingTables() {
  if (ready) return;
  await pool.query(CREATE);
  ready = true;
}

// Audio arrives in pieces (a request body is capped at ~4.5MB on Vercel).
export const CHUNK_MAX_BYTES = 4 * 1024 * 1024;

export async function saveChunk(tenantId, uploadId, idx, data) {
  await ensureMeetingTables();
  await pool.query(
    `INSERT INTO meeting_audio_chunks (upload_id, idx, tenant_id, data) VALUES ($1, $2, $3, $4)
     ON CONFLICT (upload_id, idx) DO UPDATE SET data = EXCLUDED.data`,
    [uploadId, idx, tenantId, data]
  );
}

// The uploaded audio, left in place: it is only deleted once its transcript is saved, so a failed
// transcription (a wrong key, say) can be retried without uploading the recording again.
export async function readAudio(tenantId, uploadId) {
  await ensureMeetingTables();
  const { rows } = await pool.query(
    'SELECT data FROM meeting_audio_chunks WHERE upload_id = $1 AND tenant_id = $2 ORDER BY idx',
    [uploadId, tenantId]
  );
  // kept a week, so a meeting whose summary failed (no AI credit, Haim 2026-12-12) can still be summarized
  await pool.query("DELETE FROM meeting_audio_chunks WHERE created_at < now() - interval '7 days'");
  await pool.query("DELETE FROM meeting_transcripts WHERE created_at < now() - interval '7 days'");
  await pool.query("DELETE FROM meeting_voice_clips WHERE created_at < now() - interval '7 days'");
  return rows.length ? Buffer.concat(rows.map((r) => r.data)) : null;
}

export async function getTranscript(tenantId, uploadId) {
  await ensureMeetingTables();
  const { rows } = await pool.query('SELECT transcript FROM meeting_transcripts WHERE upload_id = $1 AND tenant_id = $2', [uploadId, tenantId]);
  return rows[0]?.transcript || '';
}

// The transcript is kept (a failed summary is retried from it, without transcribing again) and the audio goes.
// clips: voices of this piece to learn from (see meeting_voice_clips) — then the audio stays (a week at most).
export async function saveTranscript(tenantId, uploadId, transcript, { clips = [], mime = null } = {}) {
  await pool.query(
    `INSERT INTO meeting_transcripts (upload_id, tenant_id, transcript) VALUES ($1, $2, $3)
     ON CONFLICT (upload_id) DO UPDATE SET transcript = EXCLUDED.transcript`,
    [uploadId, tenantId, transcript]
  );
  if (clips.length) {
    await pool.query('DELETE FROM meeting_voice_clips WHERE upload_id = $1 AND tenant_id = $2', [uploadId, tenantId]);
    for (const c of clips) {
      await pool.query('INSERT INTO meeting_voice_clips (tenant_id, upload_id, tag, start_s, end_s, mime) VALUES ($1, $2, $3, $4, $5, $6)', [
        tenantId, uploadId, String(c.tag).slice(0, 40), c.start, c.end, mime,
      ]);
    }
  } else {
    await pool.query('DELETE FROM meeting_audio_chunks WHERE upload_id = $1 AND tenant_id = $2', [uploadId, tenantId]);
  }
}

// The meeting's voices to learn: once it is created, its pieces' clips are tied to it.
export async function attachVoiceClips(tenantId, meetingId, uploadIds) {
  await pool.query('UPDATE meeting_voice_clips SET meeting_id = $1 WHERE tenant_id = $2 AND upload_id = ANY($3)', [meetingId, tenantId, uploadIds]);
}

// The recording is done with: its meeting / tasks were produced.
export async function finishUpload(tenantId, uploadId) {
  await pool.query('DELETE FROM meeting_transcripts WHERE upload_id = $1 AND tenant_id = $2', [uploadId, tenantId]);
}

// A meeting with its participants and action items (due_date comes back as "YYYY-MM-DD").
// project_id / project_name: the project the meeting is about (services/taskProjects.js), if any.
export async function getMeeting(tenantId, id) {
  await ensureMeetingTables();
  await ensureProjectSchema();
  const { rows } = await pool.query(
    `SELECT m.id, m.title, m.summary, m.transcript, m.transcript_formatted, m.infographic, m.recap, m.created_at, m.started_at,
            COALESCE(m.started_at, m.created_at) AS held_at, m.summary_sent_at, m.created_by, u.name AS created_by_name,
            m.project_id, pr.name AS project_name, pr.color AS project_color
       FROM meetings m LEFT JOIN users u ON u.id = m.created_by
       LEFT JOIN task_projects pr ON pr.id = m.project_id
      WHERE m.id = $1 AND m.tenant_id = $2`,
    [id, tenantId]
  );
  if (!rows[0]) return null;
  const [p, i] = await Promise.all([
    pool.query('SELECT id, user_id, name, phone FROM meeting_participants WHERE meeting_id = $1 ORDER BY name', [id]),
    pool.query(
      `SELECT id, title, description, assignee_user_id, due_date, task_id FROM meeting_action_items
        WHERE meeting_id = $1 ORDER BY position`,
      [id]
    ),
  ]);
  return { ...rows[0], participants: p.rows, items: i.rows };
}

// q: free-text search over title, summary, the full transcript (what someone said) and the project's name; a match in the
// transcript / summary comes back as `snippet`, the words around the first hit.
// Every meeting is seen only by its participants and by whoever recorded it (Haim, 2026-12-20: "all the
// meetings are private — whoever wasn't in it doesn't see it, its summary or its transcript"; its tasks
// stay visible to everyone as usual).
export function maySeeMeeting(m, viewerId, { allMeetings = false } = {}) {
  if (!m || !viewerId) return false;
  if (allMeetings) return true;
  return m.created_by === viewerId || (m.participants || []).some((p) => p.user_id === viewerId);
}

// Is this person a "👁 מנהל פגישות" of the business (sees every meeting)?
export async function isMeetingManager(tenantId, userId) {
  if (!/^[0-9a-f-]{36}$/i.test(String(userId || ''))) return false;
  await ensureMeetingTables();
  const { rows } = await pool.query(
    `SELECT 1 FROM meeting_managers mm JOIN users u ON lower(u.email) = mm.email
      WHERE mm.tenant_id = $1 AND u.id = $2 LIMIT 1`,
    [tenantId, userId]
  );
  return !!rows[0];
}

// viewerId: the person looking (auditLog.actorFor) — only the meetings they took part in or recorded;
// allMeetings: a "👁 מנהל פגישות", who sees them all.
export async function listMeetings(tenantId, q = '', viewerId = null, { allMeetings = false } = {}) {
  await ensureMeetingTables();
  await ensureProjectSchema();
  const term = String(q || '').trim().slice(0, 100);
  // $2: the business's ending statuses, for the tracking counts (done / overdue tasks of each meeting)
  // $3: the viewer — only the meetings they took part in or recorded
  const params = [tenantId, finalKeys(await getStatuses(tenantId)), /^[0-9a-f-]{36}$/i.test(String(viewerId || '')) ? viewerId : null];
  let where = allMeetings
    ? ' AND $3::uuid IS NOT DISTINCT FROM $3::uuid'
    : ` AND (m.created_by = $3::uuid
                OR EXISTS (SELECT 1 FROM meeting_participants vp WHERE vp.meeting_id = m.id AND vp.user_id = $3::uuid))`;
  let snippet = "''::text AS snippet";
  if (term) {
    params.push(`%${term.replace(/[\\%_]/g, (c) => '\\' + c)}%`, term);
    where += ` AND (m.title ILIKE $4 OR m.summary ILIKE $4 OR m.transcript ILIKE $4
                  OR EXISTS (SELECT 1 FROM task_projects sp WHERE sp.id = m.project_id AND sp.name ILIKE $4))`;
    snippet = `(SELECT CASE WHEN position(lower($5) in lower(src)) > 0
                  THEN substr(src, greatest(position(lower($5) in lower(src)) - 60, 1), 160) ELSE '' END
                FROM (SELECT CASE WHEN m.transcript ILIKE $4 THEN m.transcript ELSE m.summary END AS src) s) AS snippet`;
  }
  const { rows } = await pool.query(
    `SELECT m.id, m.title, m.created_at, m.started_at, COALESCE(m.started_at, m.created_at) AS held_at, m.summary_sent_at, ${snippet},
            m.recap->>'topic' AS recap_topic, (m.summary <> '' OR m.transcript <> '') AS has_text,
            m.project_id, (SELECT pr.name FROM task_projects pr WHERE pr.id = m.project_id) AS project_name,
            (SELECT pr.color FROM task_projects pr WHERE pr.id = m.project_id) AS project_color,
            (SELECT count(*) FROM meeting_participants p WHERE p.meeting_id = m.id)::int AS participants,
            (SELECT count(*) FROM meeting_action_items i WHERE i.meeting_id = m.id)::int AS items,
            (SELECT count(*) FROM meeting_action_items i WHERE i.meeting_id = m.id AND i.task_id IS NOT NULL)::int AS tasks,
            (SELECT count(*) FROM meeting_action_items i JOIN tasks t ON t.id = i.task_id
              WHERE i.meeting_id = m.id AND t.status = ANY($2::text[]))::int AS tasks_done,
            (SELECT count(*) FROM meeting_action_items i JOIN tasks t ON t.id = i.task_id
              WHERE i.meeting_id = m.id AND NOT (t.status = ANY($2::text[])) AND t.status <> 'paused'
                AND t.due_date < (now() AT TIME ZONE 'Asia/Jerusalem')::date)::int AS tasks_overdue
       FROM meetings m WHERE m.tenant_id = $1${where} ORDER BY COALESCE(m.started_at, m.created_at) DESC LIMIT 200`,
    params
  );
  return rows;
}

// A meeting's start time from the browser: a real past moment (an ISO string), else null.
export function parseStartedAt(v) {
  if (!v) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime()) || d.getTime() > Date.now() + 5 * 60 * 1000 || d.getFullYear() < 2000) return null;
  return d.toISOString();
}

// Replaces a meeting's participants / action items (the review screen sends the whole list).
export async function replaceParticipants(client, meetingId, participants = []) {
  await client.query('DELETE FROM meeting_participants WHERE meeting_id = $1', [meetingId]);
  for (const p of participants) {
    if (!String(p.name || '').trim() && !p.user_id) continue;
    await client.query('INSERT INTO meeting_participants (meeting_id, user_id, name, phone) VALUES ($1, $2, $3, $4)', [
      meetingId, p.user_id || null, String(p.name || '').trim(), String(p.phone || '').trim() || null,
    ]);
  }
}

export async function replaceItems(client, meetingId, items = []) {
  // items already turned into tasks keep their link: only the not-yet-created ones are rewritten
  await client.query('DELETE FROM meeting_action_items WHERE meeting_id = $1 AND task_id IS NULL', [meetingId]);
  let position = 0;
  for (const it of items) {
    if (it.task_id || !String(it.title || '').trim()) continue;
    await client.query(
      `INSERT INTO meeting_action_items (meeting_id, title, description, assignee_user_id, due_date, position)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [meetingId, it.title.trim(), it.description || '', it.assignee_user_id || null, it.due_date || null, position++]
    );
  }
}

// Meta wants one line per variable (no newlines/tabs), and the field is limited.
const oneLine = (s, max) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max) || '—';
// The WhatsApp message carries one line per variable, so it gets only the "תקציר מנהלים" part of the
// structured summary (the full one is behind the link); an older free-text summary goes as it is.
export function executiveSummary(summary) {
  const m = String(summary || '').match(/תקציר מנהלים:?\s*([\s\S]*?)(?:\n\s*\n|\n(?:מהלך הדיון|מסקנות והחלטות|משימות):|$)/);
  return (m?.[1] || summary || '').trim();
}
const TEMPLATE = {
  // name / language: the business's own (the "הגדרות וואטסאפ" screen), see getMeetingTemplate

  // {{1}} שלום, {{2}} כותרת הישיבה, {{3}} סיכום בשורה אחת, {{4}} קישור לסיכום המלא
  body: 'שלום {{1}},\nסיכום הישיבה *{{2}}*:\n{{3}}\nהסיכום המלא ונקודות לביצוע:\n{{4}}',
};

// Sends the summary to every participant that has a phone (a system user's phone, or the one typed
// for a guest), through the approved `meeting_summary` template, and logs each message.
// Returns { held?, sendAt?, results: [{ name, ok, error? }] }; { error } when WhatsApp isn't set up.
// The infographic PDF goes with the summary (Haim, 2026-12-12: "attach it to the WhatsApp summary, no extra
// click"). The browser draws it (lib/infographicCanvas.js) and sends it with the request; it is uploaded to
// Meta once and then:
//  - a template with a PDF ("מסמך") header → the PDF is the message's header: reaches everyone, always;
//  - any other template → the PDF follows as its own message. Meta delivers such a message only to someone
//    who wrote to the business number in the last 24 hours, so it may not reach everyone.
async function uploadPdf(accessToken, phoneNumberId, pdf, filename) {
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', 'application/pdf');
  form.append('file', new Blob([pdf], { type: 'application/pdf' }), filename);
  const res = await fetch(`${GRAPH_API_URL}/${phoneNumberId}/media`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
    body: form,
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.id) throw new Error(data?.error?.error_user_msg || data?.error?.message || `HTTP ${res.status}`);
  return data.id;
}

// does the template have a PDF header? (null when it can't be read)
async function templateHasDocumentHeader(values, tpl) {
  try {
    const waba = (await wabaOfPhone({ accessToken: values.whatsapp_access_token, phoneNumberId: values.whatsapp_phone_number_id, wabaId: values.whatsapp_waba_id })) || values.whatsapp_waba_id;
    if (!waba) return null;
    const res = await fetch(`${GRAPH_API_URL}/${waba}/message_templates?name=${encodeURIComponent(tpl.name)}&fields=name,language,components`, {
      headers: { Authorization: `Bearer ${values.whatsapp_access_token}` },
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return null;
    const t = (data.data || []).find((x) => x.name === tpl.name && x.language === tpl.language) || (data.data || [])[0];
    return (t?.components || []).some((c) => c.type === 'HEADER' && c.format === 'DOCUMENT');
  } catch {
    return null;
  }
}

const metaError = (data, res) =>
  data?.error ? [data.error.code && `(${data.error.code})`, data.error.error_user_msg || data.error.message].filter(Boolean).join(' ') : `HTTP ${res.status}`;

export async function sendMeetingSummary(tenantId, meeting, { pdf = null, pdfName = '' } = {}) {
  const tpl = await getMeetingTemplate(tenantId);
  const { values } = await whatsappCredentials(tenantId);
  const accessToken = values.whatsapp_access_token;
  const phoneNumberId = values.whatsapp_phone_number_id;
  if (!accessToken || !phoneNumberId) return { error: 'לא הוגדר וואטסאפ לעסק (הפורטל ← מזהים וחיבורים)' };
  if (!(await inSendWindowFor(tenantId))) {
    return { held: true, sendAt: formatSendTime(nextSendTime()), results: [] };
  }
  const base = await messageLink(tenantId);
  const link = base === defaultMessageLink() ? `${base}meetings/${meeting.id}` : base;
  const { rows: users } = await pool.query(
    'SELECT id, name, phone FROM users WHERE tenant_id = $1 AND id = ANY($2)',
    [tenantId, meeting.participants.map((p) => p.user_id).filter(Boolean)]
  );
  const byId = new Map(users.map((u) => [u.id, u]));
  const results = [];
  const filename = `${(pdfName || meeting.title || 'סיכום ישיבה').replace(/[\\/:*?"<>|]/g, ' ').trim().slice(0, 80)}.pdf`;
  const docHeader = await templateHasDocumentHeader(values, tpl);
  let mediaId = null;
  let pdfError = null;
  if (pdf) {
    try {
      mediaId = await uploadPdf(accessToken, phoneNumberId, pdf, filename);
    } catch (err) {
      pdfError = `האינפוגרפיקה לא הועלתה לוואטסאפ: ${err.message}`;
      console.warn('[meeting summary] pdf upload failed:', err.message);
    }
  }
  if (docHeader && !mediaId) {
    return { error: pdfError || 'תבנית הסיכום שנבחרה מצרפת קובץ PDF, ואין לפגישה הזו אינפוגרפיקה. צרו אינפוגרפיקה ("✨ צור אינפוגרפיקה מהסיכום") ושלחו שוב.' };
  }
  for (const p of meeting.participants) {
    const u = p.user_id ? byId.get(p.user_id) : null;
    const name = u?.name || p.name;
    const phone = u?.phone || p.phone;
    const logBase = { tenantId, taskTitle: meeting.title, userId: u?.id, recipientName: name, eventType: 'meeting_summary', templateName: tpl.name };
    if (!phone) {
      await recordMessage({ ...logBase, status: 'skipped', error: 'אין מספר טלפון' });
      results.push({ name, ok: false, error: 'אין מספר טלפון' });
      continue;
    }
    const params = [oneLine(name, 60), oneLine(meeting.title, 80), oneLine(executiveSummary(meeting.summary), 700), ` ${link}`];
    const to = toWhatsAppNumber(phone);
    let wamid = null;
    let error = null;
    try {
      const res = await fetch(`${GRAPH_API_URL}/${phoneNumberId}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to,
          type: 'template',
          template: {
            name: tpl.name,
            language: { code: tpl.language },
            components: [
              ...(docHeader ? [{ type: 'header', parameters: [{ type: 'document', document: { id: mediaId, filename } }] }] : []),
              { type: 'body', parameters: params.map((text) => ({ type: 'text', text })) },
            ],
          },
        }),
        signal: AbortSignal.timeout(10000),
      });
      const data = await res.json().catch(() => null);
      if (res.ok) wamid = data?.messages?.[0]?.id || null;
      else error = metaError(data, res);
    } catch (err) {
      error = err?.message || 'network error';
    }
    // the PDF as its own message, right after the summary (a template without a PDF header)
    let pdfSent = docHeader && !error ? 'header' : null;
    let pdfFail = null;
    if (!error && mediaId && !docHeader) {
      try {
        const r2 = await fetch(`${GRAPH_API_URL}/${phoneNumberId}/messages`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'document', document: { id: mediaId, filename } }),
          signal: AbortSignal.timeout(10000),
        });
        const d2 = await r2.json().catch(() => null);
        if (r2.ok) pdfSent = 'separate';
        else pdfFail = metaError(d2, r2);
        await recordMessage({ ...logBase, eventType: 'meeting_infographic', templateName: null, to, text: `📄 ${filename}`, wamid: d2?.messages?.[0]?.id || null, status: r2.ok ? 'accepted' : 'failed', error: pdfFail });
      } catch (err) {
        pdfFail = err?.message || 'network error';
      }
    }
    await recordMessage({
      ...logBase,
      to,
      text: TEMPLATE.body.replace(/\{\{(\d+)\}\}/g, (m, n) => params[Number(n) - 1] ?? m),
      wamid,
      status: error ? 'failed' : 'accepted',
      error,
    });
    results.push({ name, ok: !error, error: error || undefined, pdf: pdfSent || undefined, pdfError: pdfFail || undefined });
  }
  if (results.some((r) => r.ok)) {
    await pool.query('UPDATE meetings SET summary_sent_at = now() WHERE id = $1', [meeting.id]);
  }
  return { results, pdfError: pdfError || undefined, pdfMode: mediaId ? (docHeader ? 'header' : 'separate') : undefined };
}

// The transcript laid out for reading (paragraphs, a speaker per paragraph), made piece by piece
// (see aiClient.formatTranscriptPart). Part 0 starts it over, the next parts are added to the end.
export const TRANSCRIPT_PART_CHARS = 6000;
export function splitTranscript(text) {
  const parts = [];
  let cur = '';
  for (const para of String(text || '').split(/\n+/)) {
    if (cur && cur.length + para.length > TRANSCRIPT_PART_CHARS) {
      parts.push(cur);
      cur = '';
    }
    // a very long run without line breaks is cut at sentence ends
    let rest = para;
    while (rest.length > TRANSCRIPT_PART_CHARS) {
      let cut = rest.lastIndexOf('. ', TRANSCRIPT_PART_CHARS);
      if (cut < TRANSCRIPT_PART_CHARS / 2) cut = rest.lastIndexOf(' ', TRANSCRIPT_PART_CHARS);
      if (cut < 1) cut = TRANSCRIPT_PART_CHARS;
      if (cur) { parts.push(cur); cur = ''; }
      parts.push(rest.slice(0, cut + 1).trim());
      rest = rest.slice(cut + 1);
    }
    cur += (cur ? '\n' : '') + rest;
  }
  if (cur.trim()) parts.push(cur);
  return parts.filter((x) => x.trim());
}
export async function saveFormattedPart(tenantId, meetingId, part, text) {
  await pool.query(
    `UPDATE meetings SET transcript_formatted = CASE WHEN $3 = 0 THEN $4 ELSE transcript_formatted || E'\n' || $4 END
      WHERE id = $1 AND tenant_id = $2`,
    [meetingId, tenantId, part, text]
  );
}
