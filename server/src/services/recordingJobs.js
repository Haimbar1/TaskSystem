import { pool } from '../db.js';
import { MissingKeyError } from './aiClient.js';
import { ensureMeetingTables } from './meetings.js';
import { analyzeUploads, ContinueLater } from './recordingAnalysis.js';

// Recordings processed by the server on its own (Haim, 2026-12-05): once the audio is uploaded the browser
// can be closed — the server transcribes every piece, summarizes, and creates the meeting with the action
// items the AI proposed; the meeting's leader opens it later to assign / approve them.
// A job is started by POST /api/meetings/jobs/:id/run (the browser) and, if that is cut off or the function
// hits its time limit, picked up again by the cron (/api/cron/process-recordings, every minute). Progress is
// kept per piece (meeting_transcripts), so every attempt goes on from where the last one stopped.
const LEASE_SECONDS = 330; // a bit above the function's 300s
const MAX_ATTEMPTS = 4;

const CREATE = `
CREATE TABLE IF NOT EXISTS recording_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  params JSONB NOT NULL,
  state TEXT NOT NULL DEFAULT 'queued',
  error TEXT NOT NULL DEFAULT '',
  attempts INT NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  meeting_id UUID REFERENCES meetings(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS recording_jobs_open ON recording_jobs (state, locked_until);`;

let ready = false;
async function ensure() {
  if (ready) return;
  await ensureMeetingTables();
  await pool.query(CREATE);
  ready = true;
}

const PUBLIC = 'id, state, error, meeting_id, attempts, created_at, updated_at, params->>\'title\' AS title';

export async function enqueueRecordingJob(tenantId, creatorId, params) {
  await ensure();
  const { rows } = await pool.query(
    `INSERT INTO recording_jobs (tenant_id, created_by, params) VALUES ($1, $2, $3) RETURNING ${PUBLIC}`,
    [tenantId, creatorId, JSON.stringify(params)]
  );
  return rows[0];
}

export async function getRecordingJob(tenantId, id) {
  await ensure();
  const { rows } = await pool.query(`SELECT ${PUBLIC} FROM recording_jobs WHERE id = $1 AND tenant_id = $2`, [id, tenantId]);
  return rows[0] || null;
}

// jobs still working or failed in the last two days (not yet a meeting)
export async function listOpenRecordingJobs(tenantId) {
  await ensure();
  const { rows } = await pool.query(
    `SELECT ${PUBLIC} FROM recording_jobs
      WHERE tenant_id = $1 AND state IN ('queued','running','error') AND created_at > now() - interval '7 days'
      ORDER BY created_at DESC`,
    [tenantId]
  );
  return rows;
}

// Takes the job for this run (the lease keeps two runs from working on it at once).
async function claim(id) {
  const { rows } = await pool.query(
    `UPDATE recording_jobs
        SET state = 'running', attempts = attempts + 1, locked_until = now() + ($2 || ' seconds')::interval, updated_at = now()
      WHERE id = $1 AND (state = 'queued' OR (state = 'running' AND locked_until < now()))
      RETURNING id, tenant_id, created_by, params, attempts`,
    [id, String(LEASE_SECONDS)]
  );
  return rows[0] || null;
}

// Runs one job to the end (or to its failure). Returns the job's state.
// runStartedAt: when this function run began (the cron runs several jobs in one run).
export async function processRecordingJob(id, runStartedAt = Date.now()) {
  await ensure();
  const job = await claim(id);
  if (!job) {
    console.log(`[recording] job ${id}: not taken (already running elsewhere or finished)`);
    return null;
  }
  console.log(`[recording] job ${id}: started, attempt ${job.attempts}`);
  const p = job.params || {};
  try {
    const out = await analyzeUploads({
      tenantId: job.tenant_id,
      creatorId: job.created_by,
      ids: p.upload_ids,
      fileGroups: p.file_groups,
      mime: p.mime,
      kind: 'meeting',
      title: p.title,
      hint: p.hint,
      participants: p.participants || [],
      noTasks: p.no_tasks,
      startedAt: p.started_at,
      projectId: p.project_id || null,
      isPrivate: p.is_private === true,
      runStartedAt,
    });
    console.log(`[recording] job ${id}: done`);
    await pool.query(`UPDATE recording_jobs SET state = 'done', error = '', meeting_id = $2, locked_until = NULL, updated_at = now() WHERE id = $1`, [id, out.meeting.id]);
    return 'done';
  } catch (err) {
    if (err instanceof ContinueLater) {
      // not a failure: this run is out of time; the next run (the cron, within a minute) goes on from here
      console.log(`[recording] job ${id}: ${err.message}`);
      await pool.query(`UPDATE recording_jobs SET state = 'queued', attempts = GREATEST(attempts - 1, 0), locked_until = NULL, updated_at = now() WHERE id = $1`, [id]);
      return 'later';
    }
    console.error('recording job failed:', id, err);
    // a missing key, no speech or lost audio won't fix itself; anything else (a timeout, a busy AI) is tried again
    const final = err instanceof MissingKeyError || [400, 422].includes(err.status) || job.attempts >= MAX_ATTEMPTS;
    await pool.query(
      `UPDATE recording_jobs SET state = $2, error = $3, locked_until = NULL, updated_at = now() WHERE id = $1`,
      [id, final ? 'error' : 'queued', String(err.message || err).slice(0, 500)]
    );
    return final ? 'error' : 'queued';
  }
}

// "נסה שוב" on a failed job (the meetings page): queued again from the start of its attempts; the pieces
// already transcribed are kept (meeting_transcripts, a day), so it goes on from where it stopped.
export async function requeueRecordingJob(tenantId, id) {
  await ensure();
  const { rowCount } = await pool.query(
    `UPDATE recording_jobs SET state = 'queued', attempts = 0, error = '', locked_until = NULL, updated_at = now()
      WHERE id = $1 AND tenant_id = $2 AND state = 'error'`,
    [id, tenantId]
  );
  return rowCount > 0;
}

// "✕" / "הסר את כולם" on failed jobs (Haim, 2026-12-12): hidden from the meetings page for good. The audio
// and transcripts are left to expire as usual. id null = every failed job of the business.
export async function dismissRecordingJobs(tenantId, id = null) {
  await ensure();
  const { rowCount } = await pool.query(
    `UPDATE recording_jobs SET state = 'dismissed', updated_at = now()
      WHERE tenant_id = $1 AND state = 'error' AND ($2::uuid IS NULL OR id = $2::uuid)`,
    [tenantId, id]
  );
  return rowCount;
}

// The cron: every job waiting or whose run died. Stops starting new ones near the function's limit.
export async function processDueRecordingJobs(budgetMs = 240000) {
  await ensure();
  const started = Date.now();
  const done = [];
  while (Date.now() - started < budgetMs) {
    const { rows } = await pool.query(
      `SELECT id FROM recording_jobs WHERE state = 'queued' OR (state = 'running' AND locked_until < now()) ORDER BY created_at LIMIT 1`
    );
    if (!rows[0]) break;
    const state = await processRecordingJob(rows[0].id, started);
    done.push({ id: rows[0].id, state });
    if (state === 'later') break; // this run is out of time: the next cron run takes it on
  }
  return done;
}
