import { pool } from '../db.js';
import { EMBED_USER_EMAIL, isEmbedUser } from '../embed.js';
import { getStatuses } from './taskStatuses.js';
import { actorFor, recordAction, userNames } from './auditLog.js';
import { logActivity } from './notifications.js';
import { wakeClaudeIfAssigned } from './claudeWake.js';
import { ensureProjectSchema } from './taskProjects.js';

// Who is recorded as the creator: the logged-in user, or — inside an embed (shared service user) —
// the real person picked in the form (created_by). Returns null when an embed request has none.
export async function resolveCreatorId(req) {
  if (!isEmbedUser(req.user)) return req.user.id;
  const { rows } = await pool.query(
    'SELECT id FROM users WHERE id = $1 AND tenant_id = $2 AND email IS DISTINCT FROM $3',
    [req.body?.created_by || null, req.tenantId, EMBED_USER_EMAIL]
  );
  return rows[0]?.id || null;
}

// Creates one task (in the business's first status) with its assignees, and writes the audit and
// activity log. Shared by POST /api/tasks and the meetings screen. Throws on a DB error.
// project_id: already checked to be this business's (taskProjects.resolveProjectId), or null.
export async function createTaskRecord(req, creatorId, { title, description, priority = 'normal', due_date, assignee_ids = [], project_id = null }) {
  const [firstStatus] = await getStatuses(req.tenantId);
  if (project_id) await ensureProjectSchema();
  const client = await pool.connect();
  let task;
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO tasks (tenant_id, title, description, priority, due_date, created_by, status, project_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [req.tenantId, title, description, priority, due_date || null, creatorId, firstStatus.key, project_id || null]
    );
    task = rows[0];
    for (const userId of assignee_ids) {
      await client.query('INSERT INTO task_assignees (task_id, user_id) VALUES ($1, $2)', [task.id, userId]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  // Inside Monday nobody may have picked "who am I" yet; the creator picked in the form did it.
  req.actor = await actorFor(req);
  if (req.actor.viaMonday && !req.actor.userId) {
    req.actor = { ...req.actor, userId: creatorId, name: await userNames([creatorId]) };
  }
  await recordAction(req, {
    action: 'task_created',
    task,
    details: assignee_ids.length ? `אחראים: ${await userNames(assignee_ids)}` : null,
  });
  await logActivity({ task, userId: creatorId, field: 'created', oldValue: null, newValue: null, eventType: 'assigned' });
  await wakeClaudeIfAssigned(req, task, assignee_ids);
  return task;
}
