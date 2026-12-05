import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';

// "🎤" next to a text field (Haim, 2026-12-05: "people are too lazy to type today"): press, speak, press
// again — the speech is transcribed (server/src/routes/dictationRoutes.js) and handed to onText, which
// adds it to the field. Works for every field that takes free text.
const MAX_SECONDS = 240; // stops by itself: the server takes up to 4MB of audio

function pickMime() {
  const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  return types.find((t) => window.MediaRecorder?.isTypeSupported?.(t)) || '';
}

// Adds dictated text after what is already in the field (a space, or a new line after a line break).
export function appendSpoken(current, text) {
  const add = String(text || '').trim();
  if (!add) return current || '';
  if (!current) return add;
  return /\s$/.test(current) ? current + add : `${current} ${add}`;
}

export default function VoiceInput({ onText, disabled = false, className = '' }) {
  const [state, setState] = useState('idle'); // idle | recording | sending
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState('');
  const recorder = useRef(null);
  const stream = useRef(null);
  const chunks = useRef([]);
  const timer = useRef(null);
  const cancelled = useRef(false);

  const release = () => {
    clearInterval(timer.current);
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  };
  useEffect(() => () => {
    cancelled.current = true;
    if (recorder.current?.state === 'recording') recorder.current.stop();
    release();
  }, []);

  async function start() {
    setError('');
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      setError('הדפדפן הזה לא תומך בהקלטה');
      return;
    }
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError('אין הרשאה למיקרופון — אשרו אותה בדפדפן');
      return;
    }
    const mimeType = pickMime();
    const rec = new MediaRecorder(stream.current, mimeType ? { mimeType } : undefined);
    chunks.current = [];
    cancelled.current = false;
    rec.ondataavailable = (e) => e.data?.size && chunks.current.push(e.data);
    rec.onstop = async () => {
      release();
      const blob = new Blob(chunks.current, { type: rec.mimeType || mimeType || 'audio/webm' });
      if (cancelled.current || !blob.size) return setState('idle');
      setState('sending');
      try {
        const { text } = await api.dictate(blob);
        if (!String(text || '').trim()) setError('לא זוהה דיבור');
        else onText(text.trim());
      } catch (err) {
        setError(err.message || 'התמלול נכשל');
      } finally {
        setState('idle');
      }
    };
    recorder.current = rec;
    rec.start();
    setSeconds(0);
    setState('recording');
    timer.current = setInterval(() => {
      setSeconds((s) => {
        if (s + 1 >= MAX_SECONDS && rec.state === 'recording') rec.stop();
        return s + 1;
      });
    }, 1000);
  }

  function toggle() {
    if (state === 'recording') recorder.current?.stop();
    else if (state === 'idle') start();
  }

  const recording = state === 'recording';
  const mmss = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  return (
    <span className={`inline-flex items-center gap-1 ${className}`}>
      <button
        type="button"
        onClick={toggle}
        // keeps the cursor in the field
        onMouseDown={(e) => e.preventDefault()}
        disabled={disabled || state === 'sending'}
        title={recording ? 'לחצו כדי לעצור ולתמלל' : 'הקלטה קולית — לחצו, דברו, ולחצו שוב לעצירה'}
        aria-label={recording ? 'עצור הקלטה' : 'הקלטה קולית'}
        className={`text-sm px-2 py-0.5 rounded border whitespace-nowrap disabled:opacity-40 ${
          recording ? 'border-red-500 bg-red-50 text-red-700 animate-pulse' : 'border-gray-300 text-gray-600 hover:bg-gray-50'
        }`}
      >
        {state === 'sending' ? 'מתמלל…' : recording ? `⏹ ${mmss}` : '🎤'}
      </button>
      {error && <span className="text-xs text-red-600">{error}</span>}
    </span>
  );
}
