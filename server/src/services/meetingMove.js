import jwt from 'jsonwebtoken';
import { pool } from '../db.js';
import { EMBED_USER_EMAIL, getEmbedToken, isEmbedUser } from '../embed.js';
import { syncPortalMembers } from '../portalProvision.js';
import { replaceParticipants } from './meetings.js';

// Moving a meeting that was recorded in the wrong business (Haim, 2026-12-15: "I created a meeting in
// the wrong business by mistake — I need to move it to another one and then pick the new business's
// participants"). The meeting moves with its summary, transcript and infographic; its participants are
// the ones picked from the new business (guests stay); a point's assignee is matched by e-mail in the
// new business (else left empty). Tasks already created from it stay in the old business.

const PORTAL_URL = process.env.PORTAL_URL || 'https://portal.smartesek.com';

// The portal businesses this person may open the task system in (best effort: [] on any failure).
async function portalTenantIds(email) {
  const secret = process.env.SSO_SHARED_SECRET;
  if (!secret || !email) return [];
  try {
    const token = jwt.sign({ email }, secret, { expiresIn: '30s' });
    const res = await fetch(`${PORTAL_URL}/api/sso/tenants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, moduleKey: 'TASKS' }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return (data.tenants || []).map((t) => Number(t.id)).filter(Boolean);
  } catch {
    return [];
  }
}

// The other businesses (already in the task system) this person may move a meeting to: every one for a
// super admin; otherwise those where their e-mail has a user, plus those the portal lets them open.
// Inside Monday (one shared login) there are none.
export async function moveTargets(req) {
  if (isEmbedUser(req.user)) return [];
  const email = String(req.user.email || '').toLowerCase().trim();
  let rows;
  if (req.user.is_super_admin) {
    ({ rows } = await pool.query('SELECT id, name FROM tenants WHERE id <> $1 ORDER BY name', [req.tenantId]));
  } else {
    const portalIds = await portalTenantIds(email);
    const hasPortalCol = (
      await pool.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'tenants' AND column_name = 'portal_tenant_id'")
    ).rows.length;
    ({ rows } = await pool.query(
      `SELECT id, name FROM tenants t
        WHERE t.id <> $1
          AND (EXISTS (SELECT 1 FROM users u WHERE u.tenant_id = t.id AND lower(u.email) = $2)
               ${hasPortalCol ? 'OR t.portal_tenant_id = ANY($3::int[])' : ''})
        ORDER BY name`,
      hasPortalCol ? [req.tenantId, email, portalIds] : [req.tenantId, email]
    ));
  }
  return rows;
}

export async function mayMoveTo(req, tenantId) {
  return (await moveTargets(req)).some((t) => t.id === tenantId);
}

// The people of the target business, as the "משתתפים" list shows them.
export async function targetUsers(tenantId) {
  if (!(await getEmbedToken(tenantId))) await syncPortalMembers(tenantId);
  const { rows } = await pool.query(
    'SELECT id, name, email, phone FROM users WHERE tenant_id = $1 AND email IS DISTINCT FROM $2 ORDER BY name',
    [tenantId, EMBED_USER_EMAIL]
  );
  return rows;
}

// participants: [{ user_id?, name, phone? }] — users must belong to the target business; guests (no
// user_id) are kept as they are.
export async function moveMeeting(fromTenantId, meetingId, toTenantId, participants = []) {
  const users = await targetUsers(toTenantId);
  const byId = new Map(users.map((u) => [u.id, u]));
  const byEmail = new Map(users.filter((u) => u.email).map((u) => [u.email.toLowerCase(), u]));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rowCount } = await client.query('UPDATE meetings SET tenant_id = $1 WHERE id = $2 AND tenant_id = $3', [
      toTenantId, meetingId, fromTenantId,
    ]);
    if (!rowCount) {
      await client.query('ROLLBACK');
      return false;
    }
    await replaceParticipants(
      client,
      meetingId,
      participants
        .filter((p) => !p.user_id || byId.has(p.user_id))
        .map((p) => (p.user_id ? { user_id: p.user_id, name: byId.get(p.user_id).name, phone: '' } : p))
    );
    // points not yet turned into tasks: the same person (by e-mail) in the new business, or nobody
    const { rows: items } = await client.query(
      `SELECT i.id, lower(u.email) AS email FROM meeting_action_items i LEFT JOIN users u ON u.id = i.assignee_user_id
        WHERE i.meeting_id = $1 AND i.task_id IS NULL AND i.assignee_user_id IS NOT NULL`,
      [meetingId]
    );
    for (const it of items) {
      await client.query('UPDATE meeting_action_items SET assignee_user_id = $1 WHERE id = $2', [byEmail.get(it.email)?.id || null, it.id]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  // the recording that made it, so its "ready" notice opens the meeting where it now is (no table: fine)
  await pool.query('UPDATE recording_jobs SET tenant_id = $1 WHERE meeting_id = $2', [toTenantId, meetingId]).catch(() => {});
  return true;
}
