import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { useAppContext } from '../context/AppContext.jsx';

// "🗣️ זיהוי קולות" (Haim, 2026-12-12 — recognize who speaks by the voice, across meetings): each person
// records ~8 seconds once; a meeting's transcription then names their speech by their voice. Recorded here,
// turned into a 16kHz mono WAV in the browser (what the transcription model takes as a sample) and saved.
const SECONDS = 8;
const SENTENCE = 'שלום, קוראים לי ___. אני מקליט/ה את הקול שלי כדי שהמערכת תזהה אותי בפגישות. היום יום יפה, ואנחנו ממשיכים לעבוד יחד.';

async function toWav16k(blob) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
  ctx.close?.();
  const rate = 16000;
  const off = new OfflineAudioContext(1, Math.ceil(decoded.duration * rate), rate);
  const src = off.createBufferSource();
  src.buffer = decoded;
  src.connect(off.destination);
  src.start();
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
const toBase64 = (blob) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

export default function VoiceSamplesModal({ onClose }) {
  const { user } = useAppContext();
  const [users, setUsers] = useState([]);
  const [voices, setVoices] = useState({}); // user id -> voice_at
  const [rec, setRec] = useState(null); // { id, left } while recording
  const [draft, setDraft] = useState(null); // { id, wav, url } recorded, not yet saved
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const stopRef = useRef(null);

  const load = () => api.getVoices().then((list) => setVoices(Object.fromEntries(list.map((v) => [v.id, v.voice_at])))).catch((e) => setError(e.message));
  useEffect(() => {
    api.getUsers().then((u) => setUsers(u.filter((x) => x.name).sort((a, b) => a.name.localeCompare(b.name, 'he')))).catch((e) => setError(e.message));
    load();
    return () => stopRef.current?.();
  }, []);

  async function record(id) {
    setError('');
    setDraft(null);
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      return setError('אין גישה למיקרופון. אשרו הקלטה בדפדפן ונסו שוב.');
    }
    const chunks = [];
    const r = new MediaRecorder(stream);
    r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    let left = SECONDS;
    setRec({ id, left });
    const tick = setInterval(() => {
      left -= 1;
      setRec({ id, left });
      if (left <= 0) stop();
    }, 1000);
    const stop = () => {
      clearInterval(tick);
      if (r.state !== 'inactive') r.stop();
    };
    stopRef.current = stop;
    r.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      setRec(null);
      try {
        const wav = await toWav16k(new Blob(chunks, { type: r.mimeType || 'audio/webm' }));
        setDraft({ id, wav, url: URL.createObjectURL(wav) });
      } catch {
        setError('לא הצלחתי לעבד את ההקלטה. נסו שוב.');
      }
    };
    r.start();
  }

  async function save() {
    setBusy(draft.id);
    setError('');
    try {
      await api.saveVoice(draft.id, await toBase64(draft.wav), 'audio/wav');
      setDraft(null);
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  }

  async function remove(id) {
    if (!window.confirm('למחוק את דגימת הקול?')) return;
    setBusy(id);
    try {
      await api.deleteVoice(id);
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  }

  const canAll = user?.role === 'admin' || user?.is_super_admin || user?.is_embed;
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-start sm:items-center justify-center p-3 overflow-y-auto" dir="rtl">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-lg overflow-hidden">
        <div className="h-1 bg-gradient-to-l from-teal-600 to-emerald-500" />
        <div className="flex items-center justify-between px-4 py-3 border-b">
          <h3 className="font-semibold text-gray-800">🗣️ זיהוי קולות בפגישות</h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-700 text-lg" aria-label="סגירה">✕</button>
        </div>
        <div className="p-4 space-y-3 text-sm">
          <p className="text-gray-600">
            כל אחד מקליט פעם אחת {SECONDS} שניות של דיבור. מאותו רגע, בכל פגישה שהוא משתתף בה, המערכת תזהה את הקול שלו ותכתוב את שמו בתמלול. עד 4 אנשים בפגישה מזוהים לפי הקול (שאר הדוברים — לפי השיחה).
          </p>
          <div className="bg-gray-50 border rounded-lg p-2 text-gray-700">
            <div className="text-xs text-gray-500 mb-1">מה להקריא (או לדבר חופשי) — בשקט, קרוב לטלפון, בלי אנשים אחרים שמדברים:</div>
            {SENTENCE}
          </div>
          {error && <div className="text-red-700 bg-red-50 border border-red-200 rounded p-2">{error}</div>}
          <div className="divide-y border rounded-lg">
            {users.map((u) => {
              const mine = u.id === user?.id;
              const allowed = canAll || mine;
              const has = voices[u.id];
              const recording = rec?.id === u.id;
              const recorded = draft?.id === u.id;
              return (
                <div key={u.id} className="p-2 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="font-medium text-gray-800">{u.name}{mine ? ' (אני)' : ''}</div>
                      <div className={`text-xs ${has ? 'text-emerald-700' : 'text-gray-400'}`}>
                        {has ? `✓ יש דגימת קול (${new Date(has).toLocaleDateString('he-IL')})` : 'אין דגימת קול'}
                      </div>
                    </div>
                    {allowed && (
                      <div className="flex gap-2">
                        {recording ? (
                          <button onClick={() => stopRef.current?.()} className="px-3 py-1.5 rounded bg-red-600 text-white animate-pulse">● מקליט… {rec.left}</button>
                        ) : (
                          <button disabled={!!rec || !!busy} onClick={() => record(u.id)} className="px-3 py-1.5 rounded bg-red-600 hover:bg-red-500 text-white disabled:opacity-40">
                            🎙 {has ? 'הקלט מחדש' : 'הקלט'}
                          </button>
                        )}
                        {has && !recording && (
                          <button disabled={busy === u.id} onClick={() => remove(u.id)} className="px-2 py-1.5 rounded border text-gray-500 hover:text-red-600" title="מחק דגימה">🗑</button>
                        )}
                      </div>
                    )}
                  </div>
                  {recorded && (
                    <div className="flex flex-wrap items-center gap-2 bg-teal-50 border border-teal-200 rounded p-2">
                      <audio src={draft.url} controls className="h-8 max-w-full" />
                      <button disabled={busy === u.id} onClick={save} className="px-3 py-1.5 rounded bg-teal-600 hover:bg-teal-500 text-white disabled:opacity-50">
                        {busy === u.id ? 'שומר…' : '💾 שמור דגימה'}
                      </button>
                      <button onClick={() => setDraft(null)} className="px-2 py-1.5 text-gray-600 hover:underline">בטל</button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {!canAll && <p className="text-xs text-gray-500">אפשר להקליט רק את הקול שלך. מנהל/ת יכול/ה להקליט את כולם.</p>}
        </div>
      </div>
    </div>
  );
}
