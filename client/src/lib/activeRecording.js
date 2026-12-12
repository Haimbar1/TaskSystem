import { useEffect, useState } from 'react';

// Whether a recording is going on right now (recording or paused), anywhere in the app. The "🎙 הקלטת…"
// buttons are disabled while it is (Haim, 2026-12-12: pressing "הקלטת פגישה" again stopped the recording).
let active = false;

export const isRecordingActive = () => active;

export function setRecordingActive(on) {
  if (active === !!on) return;
  active = !!on;
  window.dispatchEvent(new CustomEvent('recording-active', { detail: active }));
}

export function useRecordingActive() {
  const [on, setOn] = useState(active);
  useEffect(() => {
    const h = (e) => setOn(e.detail);
    window.addEventListener('recording-active', h);
    setOn(active);
    return () => window.removeEventListener('recording-active', h);
  }, []);
  return on;
}

// The recorder lives at the top of the app (RecorderHost in App.jsx), not inside a page, so moving to
// another page / module never stops a recording (Haim, 2026-12-12: "moved to another module mid-meeting and
// lost it"). Every "🎙 הקלטת…" button opens it through here.
export function openRecorder(kind, { restore = false } = {}) {
  window.dispatchEvent(new CustomEvent('open-recorder', { detail: { kind: kind === 'tasks' ? 'tasks' : 'meeting', restore } }));
}
