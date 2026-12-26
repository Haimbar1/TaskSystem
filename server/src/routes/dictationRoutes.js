import express, { Router } from 'express';
import { requireActor } from '../services/auditLog.js';
import { pool } from '../db.js';
import { transcribe, polishDictation, MissingKeyError } from '../services/aiClient.js';

// Voice input for any text field ("🎤" button, client/src/components/VoiceInput.jsx; Haim, 2026-12-05:
// "people are too lazy to type"): the browser sends a short recording (raw bytes, up to ~4MB, which is
// several minutes of speech), the answer is the text to put into the field. Nothing is stored.
const router = Router();

// The business's people and projects, so their names are written right
async function knownNames(tenantId) {
  try {
    const { rows } = await pool.query(
      `(SELECT name FROM users WHERE tenant_id = $1 AND name <> '' AND email IS DISTINCT FROM 'embed@service.local' LIMIT 100)
       UNION (SELECT name FROM task_projects WHERE tenant_id = $1 AND name <> '' LIMIT 100)`,
      [tenantId]
    );
    return rows.map((r) => r.name);
  } catch (err) {
    console.warn('[dictation] names not read:', err.message);
    return [];
  }
}

// Words dictated live in the browser (client/src/lib/liveSpeech.js), corrected once the person stops;
// checklist (a task description) = separate things said also become lines with tick boxes.
router.post('/polish', requireActor, async (req, res) => {
  const text = String(req.body?.text || '').trim().slice(0, 8000);
  if (!text) return res.status(400).json({ error: 'אין טקסט' });
  const names = await knownNames(req.tenantId);
  res.json({ text: await polishDictation(req.tenantId, text, { checklist: Boolean(req.body.checklist), before: String(req.body.before || ''), names }) });
});

router.post('/', requireActor, express.raw({ type: () => true, limit: '4mb' }), async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'לא התקבלה הקלטה' });
  const mime = String(req.headers['content-type'] || 'audio/webm').split(';')[0];
  try {
    let text = await transcribe(req.tenantId, req.body, mime, { language: 'he' });
    // ?checklist=1 = the task description
    if (text.trim()) text = await polishDictation(req.tenantId, text, { checklist: req.query.checklist === '1', names: await knownNames(req.tenantId) });
    res.json({ text });
  } catch (err) {
    console.error('POST /api/dictation failed:', err);
    res.status(err instanceof MissingKeyError ? 424 : 500).json({ error: err.message });
  }
});

export default router;
