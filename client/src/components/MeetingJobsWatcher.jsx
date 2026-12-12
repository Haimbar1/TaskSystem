import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { useAppContext } from '../context/AppContext.jsx';
import { isWatchingServerJob } from '../lib/recordingJobs.js';

// Says so when a meeting the server was summarizing is ready, on any screen (Haim, 2026-12-12: "I don't know the
// summary is ready until I refresh"). The jobs in progress are read every 10s (every minute when there are
// none, and at once when a recording is uploaded or the page is looked at again); a job that leaves the list
// is read once more: done = "✅ הפגישה סוכמה" with "פתח", failed = a red line to the meetings page. The ids
// watched are kept in the browser, so a meeting that finishes after a refresh is still announced.
// A job this page's own upload is still watching is left to RecordingJobsToast (no double notice).
const KEY = 'meeting-jobs-watched';
const loadWatched = () => {
  try { return new Map(JSON.parse(localStorage.getItem(KEY) || '[]')); } catch { return new Map(); }
};
const saveWatched = (m) => {
  try { localStorage.setItem(KEY, JSON.stringify([...m].slice(-20))); } catch { /* ignore */ }
};

export default function MeetingJobsWatcher() {
  const { bumpRefresh } = useAppContext();
  const navigate = useNavigate();
  const [notices, setNotices] = useState([]); // { id, title, state, meetingId, error }
  const watched = useRef(loadWatched()); // job id -> title

  useEffect(() => {
    let alive = true;
    let timer;
    let busy = false;
    const read = async () => {
      if (busy) return;
      busy = true;
      clearTimeout(timer);
      let working = 0;
      try {
        const list = await api.getRecordingJobs();
        if (!alive) return;
        const open = new Map(list.filter((j) => j.state !== 'error').map((j) => [j.id, j.title || 'ישיבה']));
        working = open.size;
        for (const [id] of [...watched.current]) {
          if (open.has(id)) continue;
          const title = watched.current.get(id);
          watched.current.delete(id);
          if (isWatchingServerJob(id)) continue; // the upload's own notice says it
          const j = await api.getRecordingJob(id).catch((e) => (/404|לא נמצא/.test(e?.message || '') ? { state: 'gone' } : null));
          if (!j) { watched.current.set(id, title); continue; } // couldn't read it: next time
          if (j.state === 'done' && j.meeting_id) {
            setNotices((n) => [...n.filter((x) => x.id !== id), { id, title, state: 'done', meetingId: j.meeting_id }]);
            navigator.vibrate?.(200);
            bumpRefresh?.();
          } else if (j.state === 'error') {
            setNotices((n) => [...n.filter((x) => x.id !== id), { id, title, state: 'error', error: j.error }]);
            bumpRefresh?.();
          }
        }
        for (const [id, title] of open) watched.current.set(id, title);
        saveWatched(watched.current);
      } catch {
        working = watched.current.size; // the network: try again soon
      } finally {
        busy = false;
        if (alive) timer = setTimeout(read, working ? 10000 : 60000);
      }
    };
    read();
    const soon = () => setTimeout(read, 1500);
    const onVisible = () => { if (document.visibilityState === 'visible') read(); };
    window.addEventListener('recording-job', soon);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      alive = false;
      clearTimeout(timer);
      window.removeEventListener('recording-job', soon);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [bumpRefresh]);

  if (!notices.length) return null;
  const close = (id) => setNotices((n) => n.filter((x) => x.id !== id));
  return (
    <div dir="rtl" className="fixed top-16 left-1/2 -translate-x-1/2 z-[210] w-[min(28rem,calc(100vw-2rem))] space-y-2">
      {notices.map((n) => (
        <div key={n.id} role="status" className={`rounded-lg shadow-lg border p-3 text-sm ${n.state === 'done' ? 'bg-green-50 border-green-300 text-green-900' : 'bg-red-50 border-red-300 text-red-900'}`}>
          <div className="flex items-start justify-between gap-2">
            <div className="font-medium">
              {n.state === 'done' ? `✅ הפגישה "${n.title}" תומללה וסוכמה` : `⚠️ הסיכום של "${n.title}" נכשל`}
            </div>
            <button onClick={() => close(n.id)} aria-label="סגור" className="text-gray-500 hover:text-gray-800">✕</button>
          </div>
          <div className="mt-2 flex gap-2">
            {n.state === 'done' ? (
              <button onClick={() => { close(n.id); navigate(`/meetings/${n.meetingId}`); }} className="px-3 py-1.5 rounded bg-green-600 hover:bg-green-500 text-white">פתח את הסיכום</button>
            ) : (
              <button onClick={() => { close(n.id); navigate('/meetings'); }} className="px-3 py-1.5 rounded bg-red-600 hover:bg-red-500 text-white">לפגישות — נסה שוב</button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
