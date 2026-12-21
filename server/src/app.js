import express from 'express';
import cors from 'cors';
import session from 'express-session';
import pgSession from 'connect-pg-simple';
import { pool } from './db.js';
import passport from './auth/googleStrategy.js';
import authRoutes from './routes/authRoutes.js';
import taskRoutes from './routes/taskRoutes.js';
import userRoutes from './routes/userRoutes.js';
import cronRoutes from './routes/cronRoutes.js';
import tenantRoutes from './routes/tenantRoutes.js';
import whatsappWebhookRoutes from './routes/whatsappWebhookRoutes.js';
import openTaskRoutes from './routes/openTaskRoutes.js';
import helpRoutes from './routes/helpRoutes.js';
import meetingRoutes from './routes/meetingRoutes.js';
import dictationRoutes from './routes/dictationRoutes.js';
import googleDriveRoutes from './routes/googleDriveRoutes.js';
import projectRoutes from './routes/projectRoutes.js';
import taskProjectRoutes from './routes/taskProjectRoutes.js';
import { requireAuth } from './middleware/requireAuth.js';
import { requireTenant } from './middleware/tenant.js';
import { dropStaleEmbedSession } from './embed.js';
import { apiTokenAuth } from './middleware/apiToken.js';

export const app = express();

// Needed for secure cookies to work behind a platform's TLS-terminating
// proxy (Railway/Render/etc.) — without it, express-session sees a plain
// http request and refuses to set a `Secure` cookie at all.
app.set('trust proxy', 1);

app.use(cors({ origin: process.env.CLIENT_URL || 'http://localhost:5173', credentials: true }));
// (the help assistant can send a screenshot, a few MB)
app.use(express.json({ limit: '5mb' }));
const PgSessionStore = pgSession(session);

app.use(
  session({
    // Deployed as Vercel serverless functions — no in-memory state survives
    // between invocations, so sessions must live in Postgres instead of the
    // default MemoryStore (which only worked for the single long-running
    // dev/Railway process).
    store: new PgSessionStore({ pool, tableName: 'user_sessions', createTableIfMissing: true }),
    secret: process.env.SESSION_SECRET || 'change-me',
    resave: false,
    saveUninitialized: false,
    cookie: {
      maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days — otherwise it's a session
      // cookie that some browsers drop on their own schedule anyway.
      // Client and server live on different domains in production, so the
      // cookie must be SameSite=None (+ Secure, which None requires) or the
      // browser silently refuses to send it back on the API fetch() calls —
      // that's the "logged out on every refresh" symptom.
      secure: process.env.NODE_ENV === 'production',
      sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
    },
  })
);
app.use(passport.initialize());
app.use(passport.session());
app.use(dropStaleEmbedSession);
// Claude's key (Authorization: Bearer tsk_…) acts as the Claude user on a few routes (middleware/apiToken.js)
app.use(apiTokenAuth);

app.use('/api/auth', authRoutes);
// Super-admin only (each route checks req.user itself — no tenant to scope
// to yet when listing/creating businesses, see tenantRoutes.js).
app.use('/api/tenants', tenantRoutes);
// Called by n8n, not by a logged-in user — protected internally via CRON_SECRET.
app.use('/api/cron', cronRoutes);
// Called by Meta (delivery statuses), not a logged-in user — see whatsappWebhookRoutes.js.
app.use('/api/whatsapp', whatsappWebhookRoutes);
// The task link in WhatsApp messages — no login; see openTaskRoutes.js.
app.use('/api/open', openTaskRoutes);
app.use('/api/tasks', requireAuth, requireTenant, taskRoutes);
// Recorded meetings and voice notes → summary, tasks, WhatsApp (routes/meetingRoutes.js)
app.use('/api/meetings', requireAuth, requireTenant, meetingRoutes);
// Voice input for any text field (the microphone button): short audio in, text out
app.use('/api/dictation', requireAuth, requireTenant, dictationRoutes);
app.use('/api/google-drive', requireAuth, requireTenant, googleDriveRoutes);
// The business's projects from its monday.com board (routes/projectRoutes.js)
app.use('/api/projects', requireAuth, requireTenant, projectRoutes);
// The projects tasks and meetings belong to (routes/taskProjectRoutes.js, Haim 2026-12-19)
app.use('/api/task-projects', requireAuth, requireTenant, taskProjectRoutes);
app.use('/api/users', requireAuth, requireTenant, userRoutes);
// The help assistant (asks the CRM's help service — see routes/helpRoutes.js)
app.use('/api/help', requireAuth, requireTenant, helpRoutes);

app.get('/api/health', (req, res) => res.json({ ok: true }));
