import { pool } from '../db.js';
import { transcribe, analyze, matchUser } from './aiClient.js';
import { speakersForMeeting, MAX_SPEAKERS } from './voiceSamples.js';
import { ensureProjectSchema } from './taskProjects.js';
import { attachVoiceClips, getTranscript, readAudio, saveTranscript, finishUpload, getMeeting, replaceParticipants, replaceItems, parseStartedAt } from './meetings.js';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Transcribes (what isn't yet) and analyzes the pieces of a recording. Shared by POST /api/meetings/analyze
// (the browser waits) and the background jobs (services/recordingJobs.js — nobody waits).
//  kind 'meeting' → saved as a meeting (participants + action items) → { kind, meeting }
//  kind 'tasks'   → nothing saved, the proposed tasks are returned → { kind, transcript, summary, items }
// fileGroups: several files uploaded together — how many pieces each has, so each is read as its own file.
// A run that is too late to transcribe one more piece inside the function's 300s (voices take up to ~3.5
// minutes a piece): the job goes back to the queue and the next run goes on from this piece.
export class ContinueLater extends Error {}

// runStartedAt (background jobs only): when this run began — a piece is not started after 60s into the run.
export async function analyzeUploads({ tenantId, creatorId, ids, fileGroups, mime, kind, title, hint, participants = [], noTasks, startedAt = null, runStartedAt = null, projectId = null, isPrivate = false }) {
  const parts = [];
  // the participants' voice samples, so their speech is named by their voice (read once, only if needed)
  let speakers = null;
  for (const id of ids) {
    let t = await getTranscript(tenantId, id);
    if (!t) {
      if (runStartedAt && kind === 'meeting' && Date.now() - runStartedAt > 60000) {
        throw new ContinueLater(`piece ${ids.indexOf(id) + 1}/${ids.length} goes to the next run`);
      }
      const audio = await readAudio(tenantId, id);
      if (!audio) throw new HttpError(400, 'ההקלטה לא הועלתה');
      if (kind === 'meeting' && speakers === null) {
        speakers = await speakersForMeeting(tenantId, participants.map((p) => p.user_id)).catch((err) => {
          console.warn('[voices] could not read the voice samples:', err?.message || err);
          return [];
        });
        // a guest's sample, recorded in the recording window for this meeting only (Haim, 2026-12-18)
        for (const p of participants) {
          const name = String(p.name || '').trim();
          if (p.user_id || !name || typeof p.voice !== 'string' || !/^[A-Za-z0-9+/=]{1000,}$/.test(p.voice)) continue;
          if (speakers.length >= MAX_SPEAKERS || speakers.some((s) => s.name === name)) continue;
          speakers.push({ name, dataUrl: `data:audio/wav;base64,${p.voice}` });
        }
      }
      const t0 = Date.now();
      console.log(`[recording] transcribing piece ${ids.indexOf(id) + 1}/${ids.length} (${Math.round(audio.length / 1024)} KB, ${speakers?.length || 0} voices)`);
      let clips = [];
      t = (await transcribe(tenantId, audio, mime, { diarize: kind === 'meeting', speakers: speakers || [], onClips: (c) => { clips = c; } })) || ' ';
      console.log(`[recording] piece ${ids.indexOf(id) + 1} transcribed in ${Math.round((Date.now() - t0) / 1000)}s${t.includes('[קול') ? ' (voices told apart)' : ' (no voices)'}`);
      await saveTranscript(tenantId, id, t, { clips, mime });
    }
    parts.push(t.trim());
  }
  // Several files uploaded together (Haim, 2026-12-05): each file's pieces are joined under its own heading,
  // and the summary is told they are in no particular order (the conclusions may be in the first one).
  const groups =
    Array.isArray(fileGroups) && fileGroups.length > 1 && fileGroups.every((g) => Number.isInteger(g?.count) && g.count > 0) && fileGroups.reduce((n, g) => n + g.count, 0) === parts.length
      ? fileGroups
      : null;
  let transcript;
  if (groups) {
    let at = 0;
    transcript = groups
      .map((g, i) => {
        const text = parts.slice(at, at + g.count).filter(Boolean).join('\n\n');
        at += g.count;
        return `=== קובץ ${i + 1} מתוך ${groups.length}${g.name ? ` (${String(g.name).slice(0, 80)})` : ''} ===\n${text || '(לא זוהה דיבור בקובץ הזה)'}`;
      })
      .join('\n\n');
    if (!parts.some(Boolean)) transcript = '';
  } else {
    transcript = parts.filter(Boolean).join('\n\n');
  }
  if (!transcript) throw new HttpError(422, 'לא זוהה דיבור בהקלטה');
  // the summary takes up to ~1.5 minutes: a late run leaves it to the next one (every piece is saved)
  if (runStartedAt && Date.now() - runStartedAt > 190000) throw new ContinueLater('the summary goes to the next run');
  const { rows: users } = await pool.query(
    "SELECT id, name, phone FROM users WHERE tenant_id = $1 AND email IS DISTINCT FROM 'embed@service.local'",
    [tenantId]
  );
  const a0 = Date.now();
  console.log(`[recording] summarizing (${transcript.length} chars)`);
  const found = await analyze(tenantId, transcript, { kind, userNames: users.map((u) => u.name), hint, multiFile: groups ? groups.length : 0, noTasks: kind === 'meeting' && !!noTasks });
  console.log(`[recording] summarized in ${Math.round((Date.now() - a0) / 1000)}s`);
  const items = (kind === 'meeting' && noTasks ? [] : found.items).map((i) => {
    // a task can have several people in charge ("לחיים ולמשה"): all that match are kept for the review of a
    // voice note; a meeting's point keeps one assignee (the first)
    const aids = [...new Set(i.assignee_names.map((n) => matchUser(n, users)?.id).filter(Boolean))];
    return { title: i.title, description: i.description, assignee_user_id: aids[0] || null, assignee_user_ids: kind === 'tasks' ? aids : undefined, due_date: i.due_date };
  });
  if (kind === 'tasks') {
    for (const id of ids) await finishUpload(tenantId, id);
    return { kind, transcript, summary: found.summary, items };
  }

  // spoken names that aren't already picked become guests the user can complete with a phone
  const chosen = participants.map((p) => ({ user_id: p.user_id || null, name: p.name || '', phone: p.phone || '' }));
  for (const name of found.participants) {
    const u = matchUser(name, users);
    if (u ? chosen.some((c) => c.user_id === u.id) : chosen.some((c) => c.name === name)) continue;
    chosen.push(u ? { user_id: u.id, name: u.name, phone: '' } : { user_id: null, name, phone: '' });
  }
  // the project picked when the recording was made (Haim, 2026-12-19) — only if it is still this business's
  const project = /^[0-9a-f-]{36}$/i.test(String(projectId || '')) ? projectId : null;
  if (project) await ensureProjectSchema();
  const client = await pool.connect();
  let id;
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      project
        ? `INSERT INTO meetings (tenant_id, title, summary, transcript, created_by, infographic, started_at, project_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, (SELECT id FROM task_projects WHERE id = $8::uuid AND tenant_id = $1)) RETURNING id`
        : 'INSERT INTO meetings (tenant_id, title, summary, transcript, created_by, infographic, started_at) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
      [tenantId, String(title || '').trim() || found.title || 'ישיבה', found.summary, transcript, creatorId, found.infographic ? JSON.stringify(found.infographic) : null, parseStartedAt(startedAt), ...(project ? [project] : [])]
    );
    id = rows[0].id;
    // "🔒 רק למשתתפים", ticked in the recording window (Haim, 2026-12-20)
    if (isPrivate) await client.query('UPDATE meetings SET is_private = true WHERE id = $1', [id]);
    await replaceParticipants(client, id, chosen);
    await replaceItems(client, id, items);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  await attachVoiceClips(tenantId, id, ids).catch((err) => console.warn('[voices] could not keep the clips:', err?.message || err));
  for (const uid of ids) await finishUpload(tenantId, uid);
  return { kind, meeting: await getMeeting(tenantId, id) };
}
