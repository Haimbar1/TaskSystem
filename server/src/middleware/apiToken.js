import { userForToken, PREFIX } from '../services/apiTokens.js';

// A request with "Authorization: Bearer tsk_…" (services/apiTokens.js: Claude's key) acts as the key's
// user, without a login session, and only on the routes below: read meetings, tasks, people and
// projects; open a task, change one (status, fields, assignees), add a note or a file. Anything else
// (deleting, settings, WhatsApp, other businesses) is refused, whatever the user's role.
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ALLOWED = {
  GET: [
    /^\/api\/auth\/me$/,
    /^\/api\/tasks(\/.*)?$/,
    new RegExp(`^/api/meetings(/${UUID})?$`, 'i'),
    /^\/api\/users$/,
    /^\/api\/task-projects(\/.*)?$/,
  ],
  POST: [
    /^\/api\/tasks$/,
    new RegExp(`^/api/tasks/${UUID}/notes$`, 'i'),
    new RegExp(`^/api/tasks/${UUID}/attachments$`, 'i'),
  ],
  PATCH: [new RegExp(`^/api/tasks/${UUID}$`, 'i')],
};

export function allowedForToken(method, path) {
  return (ALLOWED[method] || []).some((re) => re.test(path));
}

export async function apiTokenAuth(req, res, next) {
  const m = (req.get('authorization') || '').match(/^Bearer\s+(\S+)$/i);
  if (!m || !m[1].startsWith(PREFIX)) return next();
  try {
    const user = await userForToken(m[1]);
    if (!user) return res.status(401).json({ error: 'Invalid or revoked API key' });
    const path = (req.originalUrl || req.url).split('?')[0];
    if (!allowedForToken(req.method, path)) {
      return res.status(403).json({ error: 'Not allowed with an API key' });
    }
    req.user = user;
    req.isAuthenticated = () => true;
    req.viaApiToken = true;
    next();
  } catch (err) {
    next(err);
  }
}
