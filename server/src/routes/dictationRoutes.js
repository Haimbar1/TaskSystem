import express, { Router } from 'express';
import { requireActor } from '../services/auditLog.js';
import { transcribe, structureAsChecklist, MissingKeyError } from '../services/aiClient.js';

// Voice input for any text field ("🎤" button, client/src/components/VoiceInput.jsx; Haim, 2026-12-05:
// "people are too lazy to type"): the browser sends a short recording (raw bytes, up to ~4MB, which is
// several minutes of speech), the answer is the text to put into the field. Nothing is stored.
const router = Router();

router.post('/', requireActor, express.raw({ type: () => true, limit: '4mb' }), async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'לא התקבלה הקלטה' });
  const mime = String(req.headers['content-type'] || 'audio/webm').split(';')[0];
  try {
    let text = await transcribe(req.tenantId, req.body, mime, { language: 'he' });
    // ?checklist=1 (the task description): separate things said become lines with tick boxes
    if (req.query.checklist === '1' && text.trim()) text = await structureAsChecklist(req.tenantId, text);
    res.json({ text });
  } catch (err) {
    console.error('POST /api/dictation failed:', err);
    res.status(err instanceof MissingKeyError ? 424 : 500).json({ error: err.message });
  }
});

export default router;
