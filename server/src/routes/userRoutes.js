import { Router } from 'express';
import { pool } from '../db.js';
import { EMBED_USER_EMAIL, getEmbedToken, ensureOptionalUserEmail, isEmbedUser } from '../embed.js';
import { recordAction } from '../services/auditLog.js';
import { syncPortalMembers } from '../portalProvision.js';
import { isValidWhatsAppNumber } from '../services/whatsapp.js';
import { listVoices, saveVoice, deleteVoice, getVoiceAudio } from '../services/voiceSamples.js';
import { agentStatus, connectAgent, revokeAgent } from '../services/apiTokens.js';

const router = Router();

// Users are managed in the portal. The exception is an embedded business (see embed.js): its
// people never log in through the portal, so they're managed here instead — by a super admin, or
// by the business itself through its embed login (always scoped to req.tenantId, its own business).
async function requireEmbedUserAdmin(req, res, next) {
  if (!req.user.is_super_admin && !isEmbedUser(req.user)) {
    return res.status(403).json({ error: 'Not allowed' });
  }
  if (!(await getEmbedToken(req.tenantId))) {
    return res.status(403).json({ error: 'Users of this business are managed in the portal' });
  }
  next();
}

// The embed service user (see embed.js) isn't a person, so it's never listed or assignable.
router.get('/', async (req, res) => {
  // A portal business: first give a row to members who haven't signed in yet (not an embedded one).
  if (!(await getEmbedToken(req.tenantId))) await syncPortalMembers(req.tenantId);
  const { rows } = await pool.query(
    'SELECT id, name, email, phone, role FROM users WHERE tenant_id = $1 AND email IS DISTINCT FROM $2',
    [req.tenantId, EMBED_USER_EMAIL]
  );
  res.json(rows);
});

// 🤖 Claude as a user of the business (services/apiTokens.js): an admin connects it and gets its key
// once (to paste into Claude's secure form), makes a new one (the old stops working) or disconnects it.
const mayManageAgent = (req) => !req.viaApiToken && (req.user.is_super_admin || req.user.role === 'admin' || isEmbedUser(req.user));
router.get('/agent', async (req, res) => {
  if (!mayManageAgent(req)) return res.status(403).json({ error: 'Not allowed' });
  res.json(await agentStatus(req.tenantId));
});
router.post('/agent', async (req, res) => {
  if (!mayManageAgent(req)) return res.status(403).json({ error: 'Not allowed' });
  const { user, token } = await connectAgent(req.tenantId, isEmbedUser(req.user) ? null : req.user.id);
  await recordAction(req, { action: 'agent_key_created', details: user.name });
  res.json({ user, token });
});
router.delete('/agent/key', async (req, res) => {
  if (!mayManageAgent(req)) return res.status(403).json({ error: 'Not allowed' });
  const n = await revokeAgent(req.tenantId);
  if (n) await recordAction(req, { action: 'agent_key_revoked', details: 'Claude' });
  res.json({ revoked: n });
});

// Voice samples for recognizing speakers in meetings (services/voiceSamples.js). A person records their own;
// an admin (or the embed login / a super admin) may record anyone's — e.g. everyone in the room once.
const mayEditVoice = (req, id) =>
  req.user.is_super_admin || req.user.role === 'admin' || isEmbedUser(req.user) || id === req.user.id || id === req.get('x-acting-user');
router.get('/voices', async (req, res) => {
  res.json(await listVoices(req.tenantId));
});
router.get('/:id/voice', async (req, res) => {
  if (!mayEditVoice(req, req.params.id)) return res.status(403).json({ error: 'אין הרשאה' });
  const v = await getVoiceAudio(req.tenantId, req.params.id);
  if (!v) return res.status(404).json({ error: 'אין דגימה' });
  res.type(v.mime).send(v.buffer);
});
router.put('/:id/voice', async (req, res) => {
  if (!mayEditVoice(req, req.params.id)) return res.status(403).json({ error: 'אפשר להקליט רק את הקול שלך (או מנהל/ת)' });
  const audio = Buffer.from(String(req.body?.audio || ''), 'base64');
  const mime = String(req.body?.mime || 'audio/wav');
  if (audio.length < 20000 || audio.length > 2_000_000 || !/^audio\//.test(mime)) return res.status(400).json({ error: 'הדגימה קצרה או ארוכה מדי — הקליטו 5 עד 10 שניות' });
  if (!(await saveVoice(req.tenantId, req.params.id, audio, mime))) return res.status(404).json({ error: 'Not found' });
  await recordAction(req, { action: 'voice_sample_saved', details: req.params.id });
  res.json({ ok: true });
});
router.delete('/:id/voice', async (req, res) => {
  if (!mayEditVoice(req, req.params.id)) return res.status(403).json({ error: 'אין הרשאה' });
  await deleteVoice(req.tenantId, req.params.id);
  res.json({ ok: true });
});

// Creates a user row (see requireEmbedUserAdmin for who may). These people don't log in, so
// email is optional; name is required instead (it's how they're shown everywhere).
// Phone is required — it's the only way notifications.js/whatsapp.js can
// reach this person, since WhatsApp sends are silently skipped without one.
router.post('/invite', requireEmbedUserAdmin, async (req, res) => {
  // req.tenantId already reflects whichever business a super admin has
  // switched to (see middleware/tenant.js) — so this always creates the
  // user in that business, no separate "which tenant" field needed.
  const name = String(req.body.name || '').trim();
  const phone = String(req.body.phone || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase() || null;
  if (!name || !phone) {
    return res.status(400).json({ error: 'name and phone are required' });
  }
  if (!isValidWhatsAppNumber(phone)) return res.status(400).json({ error: 'invalid phone number' });
  try {
    await ensureOptionalUserEmail();
    const { rows } = await pool.query(
      `INSERT INTO users (tenant_id, email, name, phone, role)
       VALUES ($1, $2, $3, $4, 'member') RETURNING id, name, email, phone, role`,
      [req.tenantId, email, name, phone]
    );
    await recordAction(req, { action: 'user_added', details: `${name} · ${phone}` });
    res.status(201).json(rows[0]);
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'User with this email already exists' });
    }
    throw err;
  }
});

// Updates an existing user's phone (and name). Embedded businesses (see requireEmbedUserAdmin)
// manage name + phone here. For a portal business the people come from the portal, which owns the
// name/email — so its admins may only complete the phone (the portal doesn't hold one), which is
// what WhatsApp notifications need. Email is never changed here: it's the identity key Google
// login matches on (see auth/googleStrategy.js).
router.patch('/:id', async (req, res) => {
  const embedded = !!(await getEmbedToken(req.tenantId));
  const allowed = embedded
    ? req.user.is_super_admin || isEmbedUser(req.user)
    : req.user.is_super_admin || req.user.role === 'admin';
  if (!allowed) return res.status(403).json({ error: 'Not allowed' });

  const { id } = req.params;
  const phone = String(req.body.phone || '').trim();
  if (!phone) return res.status(400).json({ error: 'phone is required' });
  if (!isValidWhatsAppNumber(phone)) return res.status(400).json({ error: 'invalid phone number' });
  const { rows: before } = await pool.query('SELECT name, phone FROM users WHERE id = $1 AND tenant_id = $2', [
    id,
    req.tenantId,
  ]);
  if (!before[0]) return res.status(404).json({ error: 'Not found' });
  const name = embedded ? String(req.body.name ?? before[0].name ?? '').trim() : before[0].name;
  const { rows } = await pool.query(
    `UPDATE users SET name = $1, phone = $2 WHERE id = $3 AND tenant_id = $4
     RETURNING id, name, email, phone, role`,
    [name, phone, id, req.tenantId]
  );
  await recordAction(req, {
    action: 'user_updated',
    details: `${before[0]?.name || '—'} · ${before[0]?.phone || '—'} ← ${rows[0].name || '—'} · ${rows[0].phone}`,
  });
  res.json(rows[0]);
});

// Deletes a user (see requireEmbedUserAdmin for who may). Their tasks and history stay: the
// references that don't cascade (task creator, activity log, uploaded files) are cleared first;
// assignments, watchers and notifications go with the user (ON DELETE CASCADE).
router.delete('/:id', requireEmbedUserAdmin, async (req, res) => {
  const { id } = req.params;
  if (id === req.user.id) return res.status(400).json({ error: 'Cannot delete yourself' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      'SELECT id, name, email FROM users WHERE id = $1 AND tenant_id = $2 AND email IS DISTINCT FROM $3 FOR UPDATE',
      [id, req.tenantId, EMBED_USER_EMAIL]
    );
    if (!rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Not found' });
    }
    await client.query('UPDATE tasks SET created_by = NULL WHERE created_by = $1', [id]);
    await client.query('UPDATE task_activity_log SET user_id = NULL WHERE user_id = $1', [id]);
    await client.query('UPDATE task_files SET uploaded_by = NULL WHERE uploaded_by = $1', [id]);
    await client.query('DELETE FROM users WHERE id = $1', [id]);
    await client.query('COMMIT');
    await recordAction(req, { action: 'user_deleted', details: rows[0].name || rows[0].email });
    res.status(204).end();
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('DELETE /api/users/:id failed:', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

export default router;
