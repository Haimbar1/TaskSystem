import { useEffect, useRef, useState } from 'react';

// A voice sample recorded on the spot (Haim, 2026-12-18 — "if someone's voice sample is missing, guests
// especially, show it so they record one now"): ~8 seconds, turned into a 16kHz mono WAV in the browser
// (what the transcription model takes as a sample), listened to, then handed to onSave(base64Wav).
export const SAMPLE_SECONDS = 8;
export const SAMPLE_SENTENCE = 'שלום, קוראים לי ___. אני מקליט/ה את הקול שלי כדי שהמערכת תזהה אותי בפגישות. היום יום יפה, ואנחנו ממשיכים לעבוד יחד.';

// cut: { from, to } in seconds — only that stretch of the audio (learning a voice from a meeting recording)
export async function toWav16k(blob, cut = null) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
  ctx.close?.();
  const rate = 16000;
  const from = cut ? Math.max(0, Math.min(cut.from, decoded.duration)) : 0;
  const to = cut ? Math.max(from, Math.min(cut.to, decoded.duration)) : decoded.duration;
  if (to - from < 1) throw new Error('הקטע קצר מדי');
  const off = new OfflineAudioContext(1, Math.ceil((to - from) * rate), rate);
  const src = off.createBufferSource();
  src.buffer = decoded;
  src.connect(off.destination);
  src.start(0, from, to - from);
  const pcm = (await off.startRendering()).getChannelData(0);
  const buf = new ArrayBuffer(44 + pcm.length * 2);
  const v = new DataView(buf);
  const w = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 0x7fff, true);
  return new Blob([buf], { type: 'audio/wav' });
}

export const toBase64 = (blob) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

// Records SAMPLE_SECONDS from the microphone -> a WAV Blob. onTick(secondsLeft); returns { done, stop }.
export function recordSample(onTick) {
  let stop = () => {};
  const done = (async () => {
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      throw new Error('אין גישה למיקרופון. אשרו הקלטה בדפדפן ונסו שוב.');
    }
    const chunks = [];
    const r = new MediaRecorder(stream);
    r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const ended = new Promise((resolve) => (r.onstop = resolve));
    let left = SAMPLE_SECONDS;
    onTick?.(left);
    const tick = setInterval(() => {
      left -= 1;
      onTick?.(left);
      if (left <= 0) stop();
    }, 1000);
    stop = () => {
      clearInterval(tick);
      if (r.state !== 'inactive') r.stop();
    };
    r.start();
    await ended;
    stream.getTracks().forEach((t) => t.stop());
    try {
      return await toWav16k(new Blob(chunks, { type: r.mimeType || 'audio/webm' }));
    } catch {
      throw new Error('לא הצלחתי לעבד את ההקלטה. נסו שוב.');
    }
  })();
  return { done, stop: () => stop() };
}

// The 🎙 next to a name that has no sample: records, plays it back, "💾 שמור" -> onSave(base64Wav).
export default function VoiceSampleButton({ name, onSave, disabled, onOpenChange }) {
  const [open, setOpenState] = useState(false);
  const setOpen = (v) => { setOpenState(v); onOpenChange?.(v); };
  const [left, setLeft] = useState(null); // seconds left while recording
  const [draft, setDraft] = useState(null); // { b64, url }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const stopRef = useRef(null);
  useEffect(() => () => stopRef.current?.(), []);

  async function record() {
    setError('');
    setDraft(null);
    const rec = recordSample(setLeft);
    stopRef.current = rec.stop;
    try {
      const wav = await rec.done;
      setDraft({ b64: await toBase64(wav), url: URL.createObjectURL(wav) });
    } catch (e) {
      setError(e.message);
    } finally {
      setLeft(null);
      stopRef.current = null;
    }
  }
  async function save() {
    setBusy(true);
    setError('');
    try {
      await onSave(draft.b64);
      setOpen(false);
      setDraft(null);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen(true)}
        title={`אין דגימת קול ל${name} — הקליטו עכשיו ${SAMPLE_SECONDS} שניות כדי שיזוהה לפי הקול`}
        className="text-xs px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 hover:bg-amber-200 disabled:opacity-40 whitespace-nowrap"
      >
        🎙 הקלט קול
      </button>
    );
  }
  return (
    <div className="col-span-2 bg-amber-50 border border-amber-200 rounded p-2 space-y-2 text-sm">
      <div className="text-gray-700">
        <b>{name}</b> — דגימת קול ({SAMPLE_SECONDS} שניות, בשקט, קרוב לטלפון). להקריא: <span className="text-gray-600">{SAMPLE_SENTENCE}</span>
      </div>
      {error && <div className="text-red-700">{error}</div>}
      <div className="flex flex-wrap items-center gap-2">
        {left != null ? (
          <button type="button" onClick={() => stopRef.current?.()} className="px-3 py-1 rounded bg-red-600 text-white animate-pulse">● מקליט… {left}</button>
        ) : (
          <button type="button" onClick={record} disabled={busy} className="px-3 py-1 rounded bg-red-600 hover:bg-red-500 text-white disabled:opacity-40">
            🎙 {draft ? 'הקלט שוב' : 'התחל'}
          </button>
        )}
        {draft && left == null && (
          <>
            <audio src={draft.url} controls className="h-8 max-w-full" />
            <button type="button" onClick={save} disabled={busy} className="px-3 py-1 rounded bg-teal-600 hover:bg-teal-500 text-white disabled:opacity-50">
              {busy ? 'שומר…' : '💾 שמור'}
            </button>
          </>
        )}
        <button type="button" onClick={() => { stopRef.current?.(); setOpen(false); setDraft(null); }} className="px-2 py-1 text-gray-600 hover:underline">סגור</button>
      </div>
    </div>
  );
}
