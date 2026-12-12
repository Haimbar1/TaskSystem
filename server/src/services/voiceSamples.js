import { pool } from '../db.js';

// Voice samples (Haim, 2026-12-12 — "recognize by the voice across meetings"): a few seconds of a person
// speaking, kept per user. A meeting's transcription sends the samples of its participants (up to 4 — the
// transcription model's limit) so their speech is labeled with their name in every meeting.
// Stored as a WAV (16kHz mono, recorded and converted in the browser); never leaves the server but to OpenAI.
let ready = false;
async function ensure() {
  if (ready) return;
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS voice_sample BYTEA,
                    ADD COLUMN IF NOT EXISTS voice_mime TEXT,
                    ADD COLUMN IF NOT EXISTS voice_at TIMESTAMPTZ`);
  ready = true;
}

export const MAX_SPEAKERS = 4;

export async function listVoices(tenantId) {
  await ensure();
  const { rows } = await pool.query('SELECT id, voice_at FROM users WHERE tenant_id = $1 AND voice_sample IS NOT NULL', [tenantId]);
  return rows;
}

export async function saveVoice(tenantId, userId, buffer, mime) {
  await ensure();
  const { rowCount } = await pool.query(
    'UPDATE users SET voice_sample = $3, voice_mime = $4, voice_at = now() WHERE id = $1 AND tenant_id = $2',
    [userId, tenantId, buffer, mime]
  );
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
