import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { canSpeakLive, speakLive } from '../lib/liveSpeech.js';

// "🎤" next to a text field (Haim, 2026-12-05: "people are too lazy to type today"): press, speak, press
// again. The words appear in the field while the person speaks (Haim, 2026-12-26; lib/liveSpeech.js), after
// what is already there. Where the browser can't do that, the speech is recorded and transcribed at the end
// (server/src/routes/dictationRoutes.js). Works for every field that takes free text: `value` / `onChange`
// are the field's, `field` = a ref to it (not needed for an <input> right next to the button).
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
  if (/\s$/.test(current)) return current + add;
  // dictated lines (tick-box items) start on a new line of their own
  return `${current}${add.includes('\n') ? '\n' : ' '}${add}`;
}

export default function VoiceInput({ value, onChange, onStart, field, checklist = false, disabled = false, className = '' }) {
  const [state, setState] = useState('idle'); // idle | live | recording | sending
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState('');
  const recorder = useRef(null);
  const stream = useRef(null);
  const chunks = useRef([]);
  const timer = useRef(null);
  const cancelled = useRef(false);
  const root = useRef(null);
  const live = useRef(null);
  const recordNext = useRef(false); // nothing was heard live: the next press records instead
  const speechDone = useRef(false); // the words are already in the field, only being corrected
  const [undo, setUndo] = useState(null); // { before, after } of the last correction
  const latest = useRef({});
  latest.current = { value: value || '', onChange };

  // The newest words stay in sight, and what the person types meanwhile is kept
  useLayoutEffect(() => {
    if (!live.current) return;
    live.current.typed(value || '');
    const el = field?.current || root.current?.parentElement?.querySelector('input:not([type="checkbox"])');
    if (!el) return;
    if (el.tagName === 'TEXTAREA') el.scrollTop = el.scrollHeight;
    else el.scrollLeft = getComputedStyle(el).direction === 'rtl' ? -el.scrollWidth : el.scrollWidth;
  }, [value]);

  const release = () => {
    clearInterval(timer.current);
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  };
  useEffect(() => () => {
    cancelled.current = true;
    live.current?.abort();
    if (recorder.current?.state === 'recording') recorder.current.stop();
    release();
  }, []);

  function start() {
    setError('');
    setUndo(null);
    onStart?.();
    if (!canSpeakLive() || recordNext.current) {
      recordNext.current = false;
      return record();
    }
    const base = latest.current.value;
    setState('live');
    live.current = speakLive({
      base,
      join: appendSpoken,
      write: (text) => latest.current.onChange(text),
      onEnd: async ({ text, said, edited, failed, error: why }) => {
        live.current = null;
        if (failed) return record();
        if (!said) {
          recordNext.current = true;
          setError('לא זוהה דיבור — לחצו שוב ונסו');
          return setState('idle');
        }
        if (why) setError('ההכתבה נעצרה — לחצו שוב כדי להמשיך');
        // words heard wrong are corrected; in the task description separate things also become tick-box lines
        if (!edited) {
          speechDone.current = true;
          setState('sending');
          try {
            const { text: fixed } = await api.polishDictation({ text: said, before: base, checklist });
            // only if nobody touched the text meanwhile
            const after = appendSpoken(base, fixed);
            if (fixed && after !== text && latest.current.value === text) {
              latest.current.onChange(after);
              setUndo({ before: text, after });
            }
          } catch (err) {
            console.warn('correcting the dictation failed:', err); // the words themselves are already in the field
          }
        }
        setState('idle');
      },
    });
  }

  async function record() {
    speechDone.current = false;
    setState('idle');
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
        const { text } = await api.dictate(blob, { checklist });
        if (!String(text || '').trim()) setError('לא זוהה דיבור');
        else latest.current.onChange(appendSpoken(latest.current.value, text));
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
    if (state === 'live') live.current?.stop();
    else if (state === 'recording') recorder.current?.stop();
    else if (state === 'idle') start();
  }

  const recording = state === 'recording';
  const speaking = state === 'live';
  const mmss = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  return (
    <span ref={root} className={`inline-flex items-center gap-2 ${className}`}>
      <button
        type="button"
        onClick={toggle}
        // keeps the cursor in the field
        onMouseDown={(e) => e.preventDefault()}
        disabled={disabled || state === 'sending'}
        title={speaking ? 'לחצו לסיום ההכתבה' : recording ? 'לחצו כדי לעצור ולתמלל' : 'הקלטה קולית — לחצו, דברו, ולחצו שוב לעצירה'}
        aria-label={recording || speaking ? 'עצור הקלטה' : 'הקלטה קולית'}
        className={
          recording || speaking
            ? 'inline-flex items-center gap-1.5 text-sm font-medium px-3 py-1 rounded bg-red-600 text-white hover:bg-red-700 shadow whitespace-nowrap'
            : 'text-sm px-2 py-0.5 rounded border border-gray-300 text-gray-600 hover:bg-gray-50 whitespace-nowrap disabled:opacity-40'
        }
      >
        {state === 'sending' ? (
          speechDone.current ? 'מתקן…' : 'מתמלל…'
        ) : speaking ? (
          <>
            <span className="inline-block w-2.5 h-2.5 bg-white rounded-sm animate-pulse" />
            סיום
          </>
        ) : recording ? (
          <>
            <span className="inline-block w-2.5 h-2.5 bg-white rounded-sm" />
            סיימתי — עצור ({mmss})
          </>
        ) : (
          '🎤'
        )}
      </button>
      {recording && (
        <span className="text-xs text-red-600 font-medium inline-flex items-center gap-1">
          <span className="inline-block w-2 h-2 rounded-full bg-red-600 animate-pulse" />
          מקליט… דברו, ולחצו על הכפתור האדום כשתסיימו
        </span>
      )}
      {undo && state === 'idle' && value === undo.after && (
        <button
          type="button"
          onClick={() => {
            onChange(undo.before);
            setUndo(null);
          }}
          title="הטקסט תוקן אוטומטית אחרי ההכתבה — לחצו כדי להחזיר את המילים כמו שנקלטו"
          className="text-xs text-gray-500 underline hover:text-gray-700 whitespace-nowrap"
        >
          ↩️ בטל תיקון
        </button>
      )}
      {error && <span className="text-xs text-red-600">{error}</span>}
    </span>
  );
}
