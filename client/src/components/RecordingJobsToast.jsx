import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAppContext } from '../context/AppContext.jsx';
import RecorderModal from './RecorderModal.jsx';
import { dismissRecordingJob, retryRecordingJob, hasRunningRecordingJob } from '../lib/recordingJobs.js';

// Progress of recordings being uploaded, transcribed and summarized in the background
// (lib/recordingJobs.js): a bar while it works, a button to open the meeting (or review the tasks) when
// it is done, and the reason with "נסה שוב" when it failed. Bottom-left, away from the file uploads.
export default function RecordingJobsToast() {
  const { bumpRefresh } = useAppContext();
  const navigate = useNavigate();
  const [jobs, setJobs] = useState({});
  const [review, setReview] = useState(null); // a voice note's proposed tasks, opened for review

  useEffect(() => {
    function onJob(e) {
      const d = e.detail;
      setJobs((prev) => ({ ...prev, [d.key]: d }));
      if (d.state === 'done' && d.kind === 'meeting') bumpRefresh?.(); // the meetings list shows it
      // a task recording: its review window opens by itself when the text is ready (no button to press)
      if (d.state === 'done' && d.kind === 'tasks') setReview(d);
    }
    window.addEventListener('recording-job', onJob);
    return () => window.removeEventListener('recording-job', onJob);
  }, [bumpRefresh]);

  const list = Object.values(jobs);
  const running = list.some((j) => j.state === 'running');
  // the audio is only in this browser until it is on the server: closing the tab would lose it
  useEffect(() => {
    if (!running) return undefined;
    const warn = (e) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [running]);

  const close = (key) => {
    dismissRecordingJob(key);
    setJobs(({ [key]: _, ...rest }) => rest);
  };

  return (
    <>
      {review && (
        <RecorderModal
          review={review.result}
          onClose={() => {
            close(review.key);
            setReview(null);
          }}
        />
      )}
      {list.length > 0 && (
        <div dir="rtl" className="fixed bottom-4 left-4 z-[200] w-80 max-w-[calc(100vw-2rem)] space-y-2">
          {list.map((j) => (
            <div
              key={j.key}
              role={j.state === 'error' ? 'alert' : 'status'}
              className={`rounded-lg shadow-lg border p-3 text-sm ${j.state === 'error' ? 'bg-red-50 border-red-300' : 'bg-white'}`}
            >
              <div className="flex items-center gap-2 font-medium text-gray-800">
                <span aria-hidden>{j.state === 'done' ? '✅' : j.state === 'error' ? '⚠️' : '🎙'}</span>
                <span className="truncate">{j.title || (j.kind === 'meeting' ? 'ישיבה' : 'הודעה קולית')}</span>
              </div>
              {/* Haim, 2026-12-12 — "not sure whether to wait or leave": while uploading it says plainly to keep the
                  page open; once uploaded it says plainly that leaving is fine (the meetings page shows the progress) */}
              {j.state === 'running' && j.background && (
                <div className="mt-2 rounded bg-emerald-50 border border-emerald-200 p-2 text-xs text-emerald-900 space-y-1">
                  <div className="font-medium">✅ ההקלטה הועלתה ונשמרה בשרת</div>
                  <div>אפשר לצאת מהדף, לעבור מסך או לסגור את הטלפון — לא יקרה כלום. השרת מתמלל ומסכם לבד, והפגישה תופיע בלשונית "פגישות" כשתהיה מוכנה.</div>
                  <div className="flex gap-3 pt-1">
                    <button onClick={() => { close(j.key); navigate('/meetings'); }} className="px-3 py-1 rounded bg-teal-700 text-white">לפגישות</button>
                    <button onClick={() => close(j.key)} className="text-gray-500">הבנתי, סגור</button>
                  </div>
                </div>
              )}
              {j.state === 'running' && !j.background && (
                <>
                  <div className="mt-2 h-2 bg-gray-200 rounded overflow-hidden">
                    <div className="h-full bg-teal-600 transition-all" style={{ width: `${Math.max(j.pct, 3)}%` }} />
                  </div>
                  <div className="text-xs mt-1 text-amber-800 font-medium">
                    ⏳ {j.label} {j.pct}% — {j.kind === 'meeting' ? 'חכו עם הדף פתוח עד שההעלאה תסתיים (כמה שניות עד דקה). אפשר לעבור מסך במערכת, רק לא לסגור את הדף.' : 'אפשר להמשיך לעבוד, רק לא לסגור את הדף.'}
                  </div>
                </>
              )}
              {j.state === 'done' && (
                <div className="mt-2 flex items-center gap-3">
                  <span className="text-xs text-emerald-700">{j.kind === 'meeting' ? 'הסיכום מוכן' : 'המשימה מוכנה לבדיקה'}</span>
                  <button
                    onClick={() => {
                      if (j.kind === 'meeting') {
                        close(j.key);
                        navigate(`/meetings/${j.result.meetingId}`);
                      } else {
                        setReview(j);
                      }
                    }}
                    className="px-3 py-1 rounded bg-teal-700 text-white text-xs"
                  >
                    {j.kind === 'meeting' ? 'פתח את הפגישה' : 'בדוק את המשימה'}
                  </button>
                  <button onClick={() => close(j.key)} className="text-xs text-gray-400 ms-auto">סגור</button>
                </div>
              )}
              {j.state === 'error' && (
                <>
                  <div className="text-xs text-red-700 mt-1">{j.error}</div>
                  <div className="mt-2 flex gap-3">
                    <button onClick={() => retryRecordingJob(j.key)} className="px-3 py-1 rounded bg-teal-700 text-white text-xs">נסה שוב</button>
                    <button onClick={() => close(j.key)} className="text-xs text-gray-500">סגור</button>
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
