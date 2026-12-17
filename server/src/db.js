import pg from 'pg';
import dotenv from 'dotenv';
dotenv.config();

// DATE columns (due_date) come back as the plain "2026-09-14" they hold. As a JS Date they became
// local midnight, which the client read in UTC — a day early ("Sept/13"), and the edit form then
// saved that earlier day back.
pg.types.setTypeParser(1082, (value) => value);

// One shared connection pool for the whole server, scoped per-request to a
// tenant via req.tenantId (see middleware/tenant.js) — every query that
// touches tenant data must filter by it explicitly.
// Getting a connection when the shared database is briefly full ("too many clients already",
// Haim 2026-12-17: every screen showed "API error 500") is tried again a few times with a short
// wait; a query that already reached the database is never re-sent. pool.query() goes through it
// too (pg-pool calls connect(callback) inside). Same as the CRM's server/db.ts.
function withConnectRetry(p) {
  const rawConnect = p.connect.bind(p);
  const connectWithRetry = async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await rawConnect();
      } catch (err) {
        if (attempt >= 4 || !isTransientConnectError(err)) throw err;
        console.warn(`[pg] connect failed (${err?.code || err?.message}), retrying`);
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1) + Math.floor(Math.random() * 300)));
      }
    }
  };
  p.connect = (cb) => {
    if (!cb) return connectWithRetry();
    connectWithRetry().then((c) => cb(undefined, c, (e) => c.release(e)), (err) => cb(err));
  };
  return p;
}
function isTransientConnectError(err) {
  const code = String(err?.code || '');
  if (['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', '53300', '57P03', '08001', '08006'].includes(code)) return true;
  return /timeout exceeded when trying to connect|Connection terminated|too many (clients|connections)|remaining connection slots/i.test(String(err?.message || ''));
}

export const pool = withConnectRetry(new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL?.includes('sslmode=require')
    ? { rejectUnauthorized: false }
    : undefined,
  // Eight apps share one Postgres: few connections per serverless instance, released fast
  // (default was 10 per instance -> "too many clients already").
  max: 3,
  idleTimeoutMillis: 8000,
  connectionTimeoutMillis: 10000,
}));
pool.on('error', (err) => console.error('[pg] idle client error:', err.message));
