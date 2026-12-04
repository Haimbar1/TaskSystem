import { pool } from '../db.js';

// Files attached to a task ("קבצים מצורפים" in the task form): images, PDFs, anything. Kept in
// Postgres itself, since the server runs as Vercel serverless functions with no disk. Vercel caps a
// request body (and response) at about 4.5MB, so a file bigger than MAX_BYTES travels in parts of at
// most MAX_BYTES: uploaded part by part, then downloaded part by part (see "parts" below). There is no
// limit on the size of a file (videos too).

export const MAX_BYTES = 4 * 1024 * 1024; // one request's body

// Same as migrations/010_task_attachments.sql (keep in sync), so a serverless deploy creates it on first use.
const CREATE_TABLE = `
CREATE TABLE IF NOT EXISTS task_attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  author_name TEXT,
  via_monday BOOLEAN NOT NULL DEFAULT false,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  data BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS task_attachments_task_created ON task_attachments (task_id, created_at);
ALTER TABLE task_attachments ADD COLUMN IF NOT EXISTS thumb BYTEA;
-- A big file: data is empty, the bytes are in task_attachment_parts; ready turns true once all parts are in.
ALTER TABLE task_attachments ADD COLUMN IF NOT EXISTS parts INTEGER;
ALTER TABLE task_attachments ADD COLUMN IF NOT EXISTS ready BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE task_attachments ALTER COLUMN size_bytes TYPE BIGINT;
CREATE TABLE IF NOT EXISTS task_attachment_parts (
  attachment_id UUID NOT NULL REFERENCES task_attachments(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  data BYTEA NOT NULL,
  PRIMARY KEY (attachment_id, idx)
);`;

// The images the table shows a thumbnail of (TableView "תמונה"); the same list as INLINE_TYPES' images
// in routes/taskRoutes.js.
export const IMAGE_TYPE_SQL = "'^image/(png|jpe?g|gif|webp|bmp|avif)$'";
export const MAX_THUMB_BYTES = 200 * 1024;

let tableReady = false;
// Exported for the task list, which asks each task for its first image.
export async function ensureTable() {
  if (tableReady) return;
  await pool.query(CREATE_TABLE);
  tableReady = true;
}

const COLUMNS = 'id, user_id, author_name, via_monday, file_name, mime_type, size_bytes::float8 AS size_bytes, parts, created_at';

// Without the file contents — those come one at a time from getAttachment.
export async function listAttachments(taskId) {
  await ensureTable();
  const { rows } = await pool.query(
    `SELECT ${COLUMNS} FROM task_attachments WHERE task_id = $1 AND ready ORDER BY created_at`,
    [taskId]
  );
  return rows;
}

export async function addAttachment(taskId, actor, { fileName, mimeType, data }) {
  await ensureTable();
  const { rows } = await pool.query(
    `INSERT INTO task_attachments (task_id, user_id, author_name, via_monday, file_name, mime_type, size_bytes, data)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${COLUMNS}`,
    [taskId, actor.userId, actor.name, actor.viaMonday, fileName, mimeType, data.length, data]
  );
  return rows[0];
}

export async function getAttachment(taskId, attachmentId) {
  await ensureTable();
  const { rows } = await pool.query(
    `SELECT ${COLUMNS}, data FROM task_attachments WHERE id = $1 AND task_id = $2 AND ready`,
    [attachmentId, taskId]
  ).catch(() => ({ rows: [] })); // not a uuid
  return rows[0] || null;
}

// A small copy of an image, made by the browser that uploaded it (no image library on the server).
export async function setThumb(taskId, attachmentId, thumb) {
  await ensureTable();
  const { rowCount } = await pool.query(
    'UPDATE task_attachments SET thumb = $3 WHERE id = $1 AND task_id = $2',
    [attachmentId, taskId, thumb]
  ).catch(() => ({ rowCount: 0 }));
  return rowCount > 0;
}

// The small copy, or the image itself when it has none (uploaded before thumbnails existed).
export async function getThumb(taskId, attachmentId) {
  await ensureTable();
  const { rows } = await pool.query(
    `SELECT mime_type, thumb, CASE WHEN thumb IS NULL THEN data END AS data
     FROM task_attachments WHERE id = $1 AND task_id = $2 AND (mime_type ~* ${IMAGE_TYPE_SQL} OR thumb IS NOT NULL)`, // a video has a thumb only once the browser made one
    [attachmentId, taskId]
  ).catch(() => ({ rows: [] }));
  const row = rows[0];
  if (!row) return null;
  return row.thumb ? { mimeType: 'image/jpeg', data: row.thumb } : { mimeType: row.mime_type, data: row.data };
}

export async function deleteAttachment(taskId, attachmentId) {
  await ensureTable();
  const { rows } = await pool.query(
    'DELETE FROM task_attachments WHERE id = $1 AND task_id = $2 RETURNING file_name',
    [attachmentId, taskId]
  ).catch(() => ({ rows: [] }));
  return rows[0] || null;
}

// A file bigger than one request: the row is created first (not ready, so not listed), then the parts
// arrive one by one, then completeLarge makes it ready.
export async function beginLarge(taskId, actor, { fileName, mimeType, size, parts }) {
  await ensureTable();
  // abandoned uploads (the browser closed half way) go after a day
  await pool.query("DELETE FROM task_attachments WHERE NOT ready AND created_at < now() - interval '1 day'");
  const { rows } = await pool.query(
    `INSERT INTO task_attachments (task_id, user_id, author_name, via_monday, file_name, mime_type, size_bytes, data, parts, ready)
     VALUES ($1, $2, $3, $4, $5, $6, $7, ''::bytea, $8, false) RETURNING id`,
    [taskId, actor.userId, actor.name, actor.viaMonday, fileName, mimeType, size, parts]
  );
  return rows[0].id;
}

export async function savePart(taskId, attachmentId, idx, data) {
  await ensureTable();
  const { rows } = await pool.query(
    'SELECT parts FROM task_attachments WHERE id = $1 AND task_id = $2 AND NOT ready',
    [attachmentId, taskId]
  ).catch(() => ({ rows: [] }));
  if (!rows[0] || idx < 0 || idx >= rows[0].parts) return false;
  await pool.query(
    `INSERT INTO task_attachment_parts (attachment_id, idx, data) VALUES ($1, $2, $3)
     ON CONFLICT (attachment_id, idx) DO UPDATE SET data = EXCLUDED.data`,
    [attachmentId, idx, data]
  );
  return true;
}

// null when parts are missing (the row stays not ready).
export async function completeLarge(taskId, attachmentId) {
  await ensureTable();
  const { rows } = await pool.query(
    `UPDATE task_attachments a SET ready = true
      WHERE a.id = $1 AND a.task_id = $2 AND NOT a.ready
        AND (SELECT count(*) FROM task_attachment_parts p WHERE p.attachment_id = a.id) = a.parts
      RETURNING ${COLUMNS}`,
    [attachmentId, taskId]
  ).catch(() => ({ rows: [] }));
  return rows[0] || null;
}

export async function getPart(attachmentId, idx) {
  const { rows } = await pool.query('SELECT data FROM task_attachment_parts WHERE attachment_id = $1 AND idx = $2', [attachmentId, idx]);
  return rows[0]?.data || null;
}

// A byte range of a file (for a <video> that plays without downloading it all): { mimeType, size, buf }
// with buf = bytes start..end (end is cut to the file's size). A big file is read from the one or two
// parts that cover the range; null when there is no such file.
export async function getRange(taskId, attachmentId, start, end) {
  await ensureTable();
  const { rows } = await pool.query(
    'SELECT id, mime_type, size_bytes::float8 AS size, parts FROM task_attachments WHERE id = $1 AND task_id = $2 AND ready',
    [attachmentId, taskId]
  ).catch(() => ({ rows: [] }));
  const f = rows[0];
  if (!f || start >= f.size) return null;
  end = Math.min(end, f.size - 1);
  let buf;
  if (!f.parts) {
    const r = await pool.query('SELECT substring(data FROM $2::int FOR $3::int) AS buf FROM task_attachments WHERE id = $1', [f.id, start + 1, end - start + 1]);
    buf = r.rows[0].buf;
  } else {
    const first = await pool.query('SELECT octet_length(data) AS n FROM task_attachment_parts WHERE attachment_id = $1 AND idx = 0', [f.id]);
    const partSize = Number(first.rows[0]?.n);
    if (!partSize) return null;
    const a = Math.floor(start / partSize);
    const b = Math.floor(end / partSize);
    const r = await pool.query(
      'SELECT data FROM task_attachment_parts WHERE attachment_id = $1 AND idx BETWEEN $2 AND $3 ORDER BY idx',
      [f.id, a, b]
    );
    const all = Buffer.concat(r.rows.map((x) => x.data));
    buf = all.subarray(start - a * partSize, end - a * partSize + 1);
  }
  return { mimeType: f.mime_type, size: f.size, start, end, buf };
}
