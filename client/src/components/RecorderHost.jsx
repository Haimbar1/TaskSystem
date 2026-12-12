import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import RecorderModal from './RecorderModal.jsx';
import { findRecordingBackup } from '../lib/recordingBackup.js';

// The one recorder of the app, mounted once in App.jsx outside the pages: a recording goes on while the
// person moves between the table, the kanbans, the meetings and the settings. Opened by openRecorder().
// When the app loads with an unfinished recording in the browser's backup (the tab was closed / the
// phone restarted mid-recording), a notice offers to recover it at once — no recording is ever lost silently.
export default function RecorderHost() {
  const [open_, setOpen] = useState(null); // null = closed | { kind: 'meeting'|'tasks', restore }
  const [found, setFound] = useState(null); // an unfinished recording from before
  const onMeetings = useLocation().pathname === '/meetings'; // that page shows its own banner

  useEffect(() => {
    const open = (e) => setOpen((o) => o || e.detail); // already open (recording): stays as it is
    window.addEventListener('open-recorder', open);
    findRecordingBackup().then((b) => b && setFound(b)).catch(() => {});
    // once a recording is on the server its kept copy is cleared: drop the notice too
    const recheck = () => findRecordingBackup().then((b) => { if (!b) setFound(null); }).catch(() => {});
    window.addEventListener('recording-job', recheck);
    return () => { window.removeEventListener('open-recorder', open); window.removeEventListener('recording-job', recheck); };
  }, []);

  return (
    <>
      {open_ && <RecorderModal initialKind={open_.kind} restore={open_.restore} onClose={() => setOpen(null)} />}
      {!open_ && found && !onMeetings && (
        <div dir="rtl" role="alert" className="fixed top-16 left-1/2 -translate-x-1/2 z-[150] w-[min(36rem,calc(100vw-2rem))] rounded-lg border border-amber-300 bg-amber-50 shadow-lg p-3 text-sm text-amber-900">
          <div className="font-medium">⚠️ נמצאה הקלטה שלא הסתיימה ({new Date(found.at).toLocaleString('he-IL')})</div>
          <div className="mt-2 flex gap-2">
            <button onClick={() => { setFound(null); setOpen({ kind: 'meeting', restore: true }); }} className="px-3 py-1.5 rounded bg-amber-600 hover:bg-amber-500 text-white">פתח ושחזר את ההקלטה</button>
            <button onClick={() => setFound(null)} className="px-3 py-1.5 rounded border border-amber-400 hover:bg-amber-100">אחר כך</button>
          </div>
        </div>
      )}
    </>
  );
}
