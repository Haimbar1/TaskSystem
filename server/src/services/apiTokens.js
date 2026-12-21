import crypto from 'crypto';
import { pool } from '../db.js';

// Claude as a user of the task system (Haim, 2026-12-21): a person in the business named "Claude"
// (users.is_agent) that tasks can be assigned to, and one key (api_tokens) with which Claude reads
// meetings and tasks and updates them from its own work sessions, as that user. The key is shown once
// when made ("🤖 Claude" on the users screen); only its sha256 is kept. A new key revokes the old one.
// What a key may do is limited in middleware/apiToken.js.

export const PREFIX = 'tsk_';
export const AGENT_NAME = 'Claude';

let ready = false;
export async function ensureSchema() {
  if (ready) return;
  await pool.query(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS is_agent BOOLEAN NOT NULL DEFAULT false;
    CREATE TABLE IF NOT EXISTS api_tokens (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      created_by UUID REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_used_at TIMESTAMPTZ,
      revoked_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS api_tokens_user ON api_tokens (user_id);`);
  ready = true;
}

const hash = (token) => crypto.createHash('sha256').update(token).digest('hex');

export async function agentUser(tenantId) {
  await ensureSchema();
  const { rows } = await pool.query(
    'SELECT id, name, email, phone, role FROM users WHERE tenant_id = $1 AND is_agent ORDER BY created_at LIMIT 1',
    [tenantId]
  );
  return rows[0] || null;
}

// -> { user, key: { created_at, last_used_at } | null }
export async function agentStatus(tenantId) {
  const user = await agentUser(tenantId);
  if (!user) return { user: null, key: null };
  const { rows } = await pool.query(
    `SELECT created_at, last_used_at FROM api_tokens
     WHERE user_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1`,
    [user.id]
  );
  return { user, key: rows[0] || null };
}

// The Claude user (made the first time) and a new key for it; the old key stops working.
// -> { user, token } — the token itself is returned only here.
export async function connectAgent(tenantId, byUserId) {
  await ensureSchema();
  let user = await agentUser(tenantId);
  if (!user) {
    const { rows } = await pool.query(
      `INSERT INTO users (tenant_id, name, role, is_agent) VALUES ($1, $2, 'member', true)
       RETURNING id, name, email, phone, role`,
      [tenantId, AGENT_NAME]
    );
    user = rows[0];
  }
  const token = PREFIX + crypto.randomBytes(32).toString('base64url');
  await pool.query('UPDATE api_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [user.id]);
  await pool.query(
    'INSERT INTO api_tokens (tenant_id, user_id, token_hash, created_by) VALUES ($1, $2, $3, $4)',
    [tenantId, user.id, hash(token), byUserId || null]
  );
  return { user, token };
}

export async function revokeAgent(tenantId) {
  const user = await agentUser(tenantId);
  if (!user) return 0;
  const { rowCount } = await pool.query(
    'UPDATE api_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL',
    [user.id]
  );
  return rowCount;
}

// The user a key belongs to (never a super admin), or null.
export async function userForToken(token) {
  if (!token || !token.startsWith(PREFIX)) return null;
  await ensureSchema();
  const { rows } = await pool.query(
    `SELECT u.*, k.id AS api_token_id, k.last_used_at AS api_token_last_used FROM api_tokens k
     JOIN users u ON u.id = k.user_id AND u.tenant_id = k.tenant_id
     WHERE k.token_hash = $1 AND k.revoked_at IS NULL AND u.is_super_admin IS NOT TRUE`,
    [hash(token)]
  );
  const row = rows[0];
  if (!row) return null;
  const last = row.api_token_last_used ? new Date(row.api_token_last_used).getTime() : 0;
  if (Date.now() - last > 5 * 60 * 1000) {
    await pool.query('UPDATE api_tokens SET last_used_at = now() WHERE id = $1', [row.api_token_id]);
  }
  delete row.api_token_id;
  delete row.api_token_last_used;
  return row;
}
