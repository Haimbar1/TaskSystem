import { pool } from '../db.js';
import { ensureMeetingTables } from './meetings.js';

// Voice samples (Haim, 2026-12-12 — "recognize by the voice across meetings"): a few seconds of a person
// speaking, kept per user. A meeting's transcription sends the samples of its participants (up to 4 — the
// transcription model's limit) so their speech is labeled with their name in every meeting.
// Stored as a WAV (16kHz mono, recorded and converted in the browser); never leaves the server but to OpenAI.
let ready = false;
async function ensure() {
  if (ready) return;
  // voice_from_meeting: the meeting a sample was learned from (empty = recorded on purpose)
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS voice_sample BYTEA,
                    ADD COLUMN IF NOT EXISTS voice_mime TEXT,
                    ADD COLUMN IF NOT EXISTS voice_at TIMESTAMPTZ,
                    ADD COLUMN IF NOT EXISTS voice_from_meeting UUID`);
  ready = true;
}

export const MAX_SPEAKERS = 4;

export async function listVoices(tenantId) {
  await ensure();
  await ensureMeetingTables(); // meetings.is_private
  // a private meeting's name isn't shown here (only its participants see it — Haim, 2026-12-20)
  const { rows } = await pool.query(
    `SELECT u.id, u.voice_at, u.voice_from_meeting, CASE WHEN m.is_private THEN 'פגישה חסויה' ELSE m.title END AS voice_meeting_title
       FROM users u LEFT JOIN meetings m ON m.id = u.voice_from_meeting
      WHERE u.tenant_id = $1 AND u.voice_sample IS NOT NULL`,
    [tenantId]
  );
  return rows;
}

export async function saveVoice(tenantId, userId, buffer, mime) {
  await ensure();
  const { rowCount } = await pool.query(
    'UPDATE users SET voice_sample = $3, voice_mime = $4, voice_at = now(), voice_from_meeting = NULL WHERE id = $1 AND tenant_id = $2',
    [userId, tenantId, buffer, mime]
  );
  return rowCount > 0;
}

// ---- Learning voices from meetings (Haim, 2026-12-18) ----
// A voice sample is what decides: a person who has one is never learned again (their sample isn't touched);
// only people with no sample learn one, from a meeting where the conversation made clear which voice is theirs.

// voices: [[tag, name]] named by the transcript layout. Ties each to a participant (a system user) with no sample.
export async function markVoicesToLearn(tenantId, meeting, voices) {
  await ensure();
  for (const [tag, name] of voices) {
    const p = meeting.participants.find((x) => x.user_id && String(x.name || '').trim() === name);
    if (!p) continue;
    await pool.query(
      `UPDATE meeting_voice_clips c SET user_id = $4
         FROM users u
        WHERE c.tenant_id = $1 AND c.meeting_id = $2 AND c.tag = $3 AND u.id = $4 AND u.tenant_id = $1 AND u.voice_sample IS NULL`,
      [tenantId, meeting.id, tag, p.user_id]
    );
  }
}

// Per person still without a sample: the longest clip of their voice in this meeting whose audio is still kept.
export async function voicesToLearn(tenantId, meetingId) {
  await ensure();
  const { rows } = await pool.query(
    `SELECT DISTINCT ON (c.user_id) c.id, c.user_id, u.name, c.start_s AS start, c.end_s AS "end"
       FROM meeting_voice_clips c JOIN users u ON u.id = c.user_id
      WHERE c.tenant_id = $1 AND c.meeting_id = $2 AND u.voice_sample IS NULL
        AND EXISTS (SELECT 1 FROM meeting_audio_chunks a WHERE a.upload_id = c.upload_id)
      ORDER BY c.user_id, (c.end_s - c.start_s) DESC`,
    [tenantId, meetingId]
  );
  return rows;
}

export async function getVoiceClip(tenantId, meetingId, clipId) {
  await ensure();
  const { rows } = await pool.query(
    'SELECT id, upload_id, user_id, mime, start_s, end_s FROM meeting_voice_clips WHERE id = $1 AND tenant_id = $2 AND meeting_id = $3 AND user_id IS NOT NULL',
    [clipId, tenantId, meetingId]
  );
  return rows[0] || null;
}

// The browser cut the clip and sends it as a 16kHz WAV: saved as the person's sample — only if they still
// have none (a sample recorded on purpose, or learned earlier, is never replaced).
export async function learnVoice(tenantId, meetingId, clip, buffer) {
  await ensure();
  const { rowCount } = await pool.query(
    `UPDATE users SET voice_sample = $3, voice_mime = 'audio/wav', voice_at = now(), voice_from_meeting = $4
      WHERE id = $1 AND tenant_id = $2 AND voice_sample IS NULL`,
    [clip.user_id, tenantId, buffer, meetingId]
  );
  await pool.query('DELETE FROM meeting_voice_clips WHERE tenant_id = $1 AND meeting_id = $2 AND user_id = $3', [tenantId, meetingId, clip.user_id]);
  return rowCount > 0;
}

export async function deleteVoice(tenantId, userId) {
  await ensure();
  await pool.query('UPDATE users SET voice_sample = NULL, voice_mime = NULL, voice_at = NULL WHERE id = $1 AND tenant_id = $2', [userId, tenantId]);
}

export async function getVoiceAudio(tenantId, userId) {
  await ensure();
  const { rows } = await pool.query('SELECT voice_sample, voice_mime FROM users WHERE id = $1 AND tenant_id = $2', [userId, tenantId]);
  return rows[0]?.voice_sample ? { buffer: rows[0].voice_sample, mime: rows[0].voice_mime || 'audio/wav' } : null;
}

// The known speakers for a meeting: its participants (system users) that have a sample; with none of them,
// every user of the business with a sample when they are 4 or fewer. -> [{ name, dataUrl }]
export async function speakersForMeeting(tenantId, participantUserIds = []) {
  await ensure();
  const ids = [...new Set(participantUserIds.filter(Boolean))];
  let { rows } = ids.length
    ? await pool.query('SELECT name, voice_sample, voice_mime FROM users WHERE tenant_id = $1 AND id = ANY($2) AND voice_sample IS NOT NULL', [tenantId, ids])
    : { rows: [] };
  if (!rows.length) {
    const all = await pool.query('SELECT name, voice_sample, voice_mime FROM users WHERE tenant_id = $1 AND voice_sample IS NOT NULL LIMIT 5', [tenantId]);
    if (all.rows.length <= MAX_SPEAKERS) rows = all.rows;
  }
  const seen = new Set();
  return rows
    .filter((r) => r.name && !seen.has(r.name) && seen.add(r.name))
    .slice(0, MAX_SPEAKERS)
    .map((r) => ({ name: r.name, dataUrl: `data:${r.voice_mime || 'audio/wav'};base64,${Buffer.from(r.voice_sample).toString('base64')}` }));
}
