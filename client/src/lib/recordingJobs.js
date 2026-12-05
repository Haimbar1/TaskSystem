import { api } from '../api.js';
import { clearRecordingBackup } from './recordingBackup.js';

// A recording is uploaded, transcribed and summarized in the background, so the person can go on
// working (RecordingJobsToast shows the progress and the result). The job lives here, outside any
// screen, until it is dismissed; its audio stays in memory until the summary is made.
// opts: { pieces: Blob[], kind: 'meeting'|'tasks', title, hint, participants, noTasks,
//         defaultAssignee, defaultDue, backupId }
const CHUNK = 3 * 1024 * 1024;
const jobs = new Map();

function emit(job) {
  const { key, kind, title, state, pct, label, error, result } = job;
  window.dispatchEvent(new CustomEvent('recording-job', { detail: { key, kind, title, state, pct, label, error, result } }));
}

export const hasRunningRecordingJob = () => [...jobs.values()].some((j) => j.state === 'running');

export function startRecordingJob(opts) {
  const job = { ...opts, key: crypto.randomUUID(), uploaded: [], state: 'running', pct: 0, label: 'מתחיל…', error: '', result: null };
  jobs.set(job.key, job);
  run(job);
  return job.key;
}

export function retryRecordingJob(key) {
  const job = jobs.get(key);
  if (job && job.state === 'error') run(job);
}

export function dismissRecordingJob(key) {
  jobs.delete(key);
}

async function run(job) {
  job.state = 'running';
  job.error = '';
  const n = job.pieces.length;
  const total = 2 * n + 1; // per piece: upload + transcription; then the summary
  const report = (done, label) => {
    job.pct = Math.min(99, Math.round((done / total) * 100));
    job.label = label;
    emit(job);
  };
  try {
    const ids = [];
    for (let p = 0; p < n; p++) {
      const blob = job.pieces[p];
      const where = n > 1 ? ` (קטע ${p + 1} מתוך ${n})` : '';
      // The server keeps each piece's audio (then its transcript) until the summary is made, so a retry
      // goes on from where it stopped: no new upload, no new transcription.
      if (!job.uploaded[p]) {
        const id = crypto.randomUUID();
        const chunks = Math.max(1, Math.ceil(blob.size / CHUNK));
        for (let i = 0; i < chunks; i++) {
          report(2 * p + i / chunks, `מעלה${where}…`);
          await api.uploadMeetingAudio(id, i, blob.slice(i * CHUNK, (i + 1) * CHUNK));
        }
        job.uploaded[p] = id;
      }
      report(2 * p + 1, `מתמלל${where}…`);
      await api.transcribeRecording({ upload_id: job.uploaded[p], mime: blob.type });
      ids.push(job.uploaded[p]);
    }
    report(2 * n, 'מסכם…');
    const r = await api.analyzeRecording({
      upload_ids: ids,
      // several files uploaded together: how many pieces each has, so the server reads them as separate files
      file_groups: job.fileGroups?.length > 1 ? job.fileGroups : undefined,
      mime: job.pieces[0]?.type,
      kind: job.kind,
      title: job.title,
      hint: job.hint,
      participants: job.participants,
    });
    job.result =
      job.kind === 'meeting'
        ? { meetingId: r.meeting.id }
        : {
            summary: r.summary,
            // what the recording didn't say gets the defaults from the questions
            items: r.items.map((it) => ({
              ...it,
              assignee_user_ids: it.assignee_user_ids?.length ? it.assignee_user_ids : job.defaultAssignee ? [job.defaultAssignee] : [],
              due_date: it.due_date || job.defaultDue || null,
            })),
          };
    job.state = 'done';
    job.pct = 100;
    job.pieces = []; // the audio is no longer needed
    if (job.backupId) clearRecordingBackup(job.backupId); // nor the local backup
  } catch (err) {
    console.error('recording job failed', err);
    // "the recording wasn't uploaded": the server no longer has a piece's audio (a retry after it was cleaned
    // up, another server instance…) — the audio is still here, so send it all again, once, by itself
    if (/לא הועלתה/.test(String(err?.message)) && !job.reuploaded && job.pieces?.length) {
      job.reuploaded = true;
      job.uploaded = [];
      return run(job);
    }
    job.state = 'error';
    job.error = err.message || 'שגיאה לא ידועה';
  }
  emit(job);
}
