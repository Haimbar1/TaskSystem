import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { useAppContext } from '../context/AppContext.jsx';
import ActionItemsEditor from './ActionItemsEditor.jsx';
import { splitAudioFile, MAX_SINGLE } from '../lib/audioSplit.js';

// Record → questions → analysis → review.
//  1. record (MediaRecorder; the audio is kept in memory until it's uploaded)
//  2. "what is this?": a meeting (summary + participants + action items, saved in "פגישות", summary
//     can go out on WhatsApp) or a voice note (only tasks; nothing is saved as a meeting)
//  3. the answers that matter for that kind (meeting: title, participants; tasks: default
//     assignee / due date for what the recording doesn't say)
//  4. upload in pieces (a request is capped at ~4.5MB) and analyze
//  5. voice note: review the proposed tasks and create them; meeting: open the meeting page
const CHUNK = 3 * 1024 * 1024;
// a recording is cut into pieces of this many seconds, each transcribed in a request of its own
const SEG_SECONDS = 600;
const fmt = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

export default function RecorderModal({ onClose, initialKind = null }) {
  const { user, bumpRefresh } = useAppContext();
  const navigate = useNavigate();
  const [step, setStep] = useState('record'); // record | questions | working | review | done
  const [recState, setRecState] = useState('idle'); // idle | recording | paused
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState('');
  const [kind, setKind] = useState(initialKind); // 'meeting' | 'tasks'
  const [users, setUsers] = useState([]);
  const [title, setTitle] = useState('');
  const [hint, setHint] = useState('');
  const [noTasks, setNoTasks] = useState(false); // a meeting: the summary only, no action items
  const [picked, setPicked] = useState([]); // user ids
  const [guests, setGuests] = useState([]); // { name, phone }
  const [defaultAssignee, setDefaultAssignee] = useState('');
  const [defaultDue, setDefaultDue] = useState('');
  const [items, setItems] = useState([]);
  const [summary, setSummary] = useState('');
  const [result, setResult] = useState('');
  const [busy, setBusy] = useState(false);
  const recorder = useRef(null);
  const chunks = useRef([]);
  const stream = useRef(null);
  const timer = useRef(null);
  const mimeRef = useRef('');
  const finishing = useRef(false);
  const pieceSecs = useRef(0);
  const pieces = useRef([]); // the recording's pieces (Blobs), in order
  const fileInput = useRef(null);
  const uploaded = useRef([]); // per piece: its upload id once it is on the server (a retry doesn't send it again)
  const [progress, setProgress] = useState('');

  useEffect(() => {
    api.getUsers().then(setUsers).catch(() => {});
    return () => {
      finishing.current = true; // the stopping tracks must not start another piece
      clearInterval(timer.current);
      stream.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  async function start() {
    setError('');
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError('אין גישה למיקרופון. אשרו הקלטה בדפדפן ונסו שוב.');
      return;
    }
    const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'].find((t) => window.MediaRecorder?.isTypeSupported?.(t));
    if (!window.MediaRecorder) return setError('הדפדפן לא תומך בהקלטה');
    mimeRef.current = mimeType;
    pieces.current = [];
    uploaded.current = [];
    finishing.current = false;
    startPiece();
    setSeconds(0);
    startTimer();
    setRecState('recording');
  }
  function startTimer() {
    pieceSecs.current = 0;
    timer.current = setInterval(() => {
      setSeconds((n) => n + 1);
      if (++pieceSecs.current >= SEG_SECONDS) {
        pieceSecs.current = 0;
        recorder.current.stop(); // its onstop starts the next piece
      }
    }, 1000);
  }
  // One MediaRecorder per piece: each is a complete file of its own (a webm cut in the middle can't be
  // played). A new one starts right after the last stops, every SEG_SECONDS and at the end.
  function startPiece() {
    // a low bitrate keeps an hour of speech around 10MB
    const r = new MediaRecorder(stream.current, { ...(mimeRef.current && { mimeType: mimeRef.current }), audioBitsPerSecond: 24000 });
    const got = [];
    r.ondataavailable = (e) => e.data.size && got.push(e.data);
    r.onstop = () => {
      if (got.length) pieces.current.push(new Blob(got, { type: r.mimeType || 'audio/webm' }));
      if (finishing.current) {
        stream.current.getTracks().forEach((t) => t.stop());
        setStep('questions');
      } else {
        startPiece();
      }
    };
    r.start(10000);
    recorder.current = r;
  }
  function pause() {
    recorder.current.pause();
    clearInterval(timer.current);
    setRecState('paused');
  }
  function resume() {
    recorder.current.resume();
    startTimer();
    setRecState('recording');
  }
  function stop() {
    clearInterval(timer.current);
    finishing.current = true;
    recorder.current.stop();
    setRecState('idle');
  }

  async function pickFile(e) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setError('');
    const parts = await splitAudioFile(f.type ? f : new File([f], f.name, { type: 'audio/mp4' }));
    if (parts.some((p) => p.size > MAX_SINGLE)) {
      return setError('הקובץ גדול מדי ואי אפשר לפצל אותו בדפדפן (רק mp3 ו-wav מתפצלים). אפשר להמיר אותו ל-mp3 או לחתוך אותו לחלקים של פחות מ-24MB.');
    }
    pieces.current = parts;
    uploaded.current = [];
    setSeconds(0);
    setStep('questions');
  }

  async function analyze() {
    setError('');
    setStep('working');
    try {
      // The server keeps each piece's audio (then its transcript) until the summary is made, so after a
      // failure "צור סיכום" again goes on from where it stopped: no new upload, no new transcription.
      const ids = [];
      for (let n = 0; n < pieces.current.length; n++) {
        const blob = pieces.current[n];
        const label = pieces.current.length > 1 ? ` (קטע ${n + 1} מתוך ${pieces.current.length})` : '';
        if (!uploaded.current[n]) {
          setProgress(`מעלה${label}…`);
          const id = crypto.randomUUID();
          for (let i = 0, off = 0; off < blob.size; i++, off += CHUNK) {
            await api.uploadMeetingAudio(id, i, blob.slice(off, off + CHUNK));
          }
          uploaded.current[n] = id;
        }
        setProgress(`מתמלל${label}…`);
        await api.transcribeRecording({ upload_id: uploaded.current[n], mime: blob.type });
        ids.push(uploaded.current[n]);
      }
      setProgress('מסכם…');
      const participants =
        kind === 'meeting'
          ? [
              ...picked.map((id) => ({ user_id: id, name: users.find((u) => u.id === id)?.name || '' })),
              ...guests.filter((g) => g.name.trim()),
            ]
          : [];
      const r = await api.analyzeRecording({ upload_ids: ids, mime: pieces.current[0]?.type, kind, title, hint, participants, no_tasks: kind === 'meeting' && noTasks });
      if (kind === 'meeting') {
        bumpRefresh();
        onClose();
        navigate(`/meetings/${r.meeting.id}`);
        return;
      }
      // what the recording didn't say gets the defaults from the questions
      setItems(
        r.items.map((it) => ({
          ...it,
          assignee_user_id: it.assignee_user_id || defaultAssignee || null,
          due_date: it.due_date || defaultDue || null,
        }))
      );
      setSummary(r.summary);
      setStep('review');
    } catch (err) {
      setError(err.message);
      setStep('questions');
    }
  }

  async function createTasks() {
    setBusy(true);
    setError('');
    try {
      const r = await api.createTasksFromItems({ items: items.filter((i) => !i.skip && i.title.trim()) });
      bumpRefresh();
      setResult(`נוצרו ${r.created} משימות${r.failed.length ? `, ${r.failed.length} נכשלו` : ''}`);
      setStep('done');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const togglePick = (id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-start sm:items-center justify-center p-3 overflow-y-auto" dir="rtl">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-lg overflow-hidden">
        <div className="h-1 bg-gradient-to-l from-teal-600 to-emerald-500" />
        <div className="flex items-center justify-between px-4 py-3 border-b">
          <h3 className="font-semibold text-gray-800">
            {step === 'review' || step === 'done' ? 'משימות מההקלטה' : '🎙 הקלטה'}
          </h3>
          {step !== 'working' && recState === 'idle' && (
            <button onClick={onClose} className="text-gray-400 hover:text-gray-700 text-lg" aria-label="סגירה">✕</button>
          )}
        </div>

        <div className="p-4 space-y-4">
          {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded p-2">{error}</div>}

          {step === 'record' && (
            <div className="text-center space-y-4">
              <p className="text-sm text-gray-600">הקליטו ישיבה, או הודעה קולית עם דברים שצריך לעשות. אחרי ההקלטה נשאל כמה שאלות.</p>
              <div className="text-3xl font-mono text-gray-800">{fmt(seconds)}</div>
              {recState === 'recording' && <div className="text-red-600 text-sm animate-pulse">● מקליט</div>}
              {recState === 'paused' && <div className="text-amber-600 text-sm">מושהה</div>}
              <div className="flex justify-center gap-2">
                {recState === 'idle' && (
                  <button onClick={start} className="px-5 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white font-medium">התחל הקלטה</button>
                )}
                {recState === 'recording' && (
                  <button onClick={pause} className="px-4 py-2 rounded-lg border">השהה</button>
                )}
                {recState === 'paused' && (
                  <button onClick={resume} className="px-4 py-2 rounded-lg border">המשך</button>
                )}
                {recState !== 'idle' && (
                  <button onClick={stop} className="px-5 py-2 rounded-lg bg-teal-700 hover:bg-teal-600 text-white font-medium">סיים</button>
                )}
              </div>
              {recState === 'idle' && (
                <div className="pt-2 border-t">
                  <input ref={fileInput} type="file" accept="audio/*,.m4a,.mp3,.wav,.ogg,.webm,.aac,.mp4" onChange={pickFile} className="hidden" />
                  <button onClick={() => fileInput.current.click()} className="px-4 py-2 rounded-lg border text-sm text-teal-700 hover:bg-teal-50">📁 העלאת קובץ הקלטה</button>
                  <p className="text-xs text-gray-400 mt-1">m4a, mp3, wav, ogg, webm — עד 25MB</p>
                </div>
              )}
            </div>
          )}

          {step === 'questions' && (
            <div className="space-y-4">
              <div>
                <div className="text-sm font-medium text-gray-700 mb-2">מה זו ההקלטה?{seconds > 0 && ` (${fmt(seconds)})`}</div>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    ['meeting', '👥 ישיבה', 'סיכום, משתתפים ונקודות לביצוע. נשמרת ברשימת הפגישות'],
                    ['tasks', '✅ משימות', 'הודעה קולית שהופכת למשימות בלבד, בלי רשומת ישיבה'],
                  ].map(([k, label, desc]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setKind(k)}
                      className={`text-right border rounded-lg p-3 ${kind === k ? 'border-teal-600 bg-teal-50' : 'hover:bg-gray-50'}`}
                    >
                      <div className="font-medium text-sm">{label}</div>
                      <div className="text-xs text-gray-500 mt-1">{desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              {kind === 'meeting' && (
                <>
                  <label className="block text-sm">
                    <span className="text-gray-700">שם הישיבה (אפשר להשאיר ריק, יוצע אוטומטית)</span>
                    <input value={title} onChange={(e) => setTitle(e.target.value)} className="mt-1 w-full border rounded px-2 py-1.5" />
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={noTasks} onChange={(e) => setNoTasks(e.target.checked)} />
                    <span className="text-gray-700">סיכום ותמלול בלבד, בלי משימות</span>
                  </label>
                  <div className="text-sm">
                    <div className="text-gray-700 mb-1">מי השתתף? (יקבלו את הסיכום בוואטסאפ)</div>
                    <div className="max-h-40 overflow-y-auto border rounded p-2 grid grid-cols-2 gap-1">
                      {users.map((u) => (
                        <label key={u.id} className="flex items-center gap-1.5 text-sm">
                          <input type="checkbox" checked={picked.includes(u.id)} onChange={() => togglePick(u.id)} />
                          <span>{u.name}</span>
                          {!u.phone && <span className="text-xs text-amber-600">אין טלפון</span>}
                        </label>
                      ))}
                    </div>
                    {guests.map((g, i) => (
                      <div key={i} className="flex gap-1 mt-1">
                        <input placeholder="שם האורח" value={g.name} onChange={(e) => setGuests(guests.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} className="flex-1 border rounded px-2 py-1 text-sm" />
                        <input placeholder="טלפון" dir="ltr" value={g.phone} onChange={(e) => setGuests(guests.map((x, j) => (j === i ? { ...x, phone: e.target.value } : x)))} className="w-32 border rounded px-2 py-1 text-sm" />
                      </div>
                    ))}
                    <button type="button" onClick={() => setGuests([...guests, { name: '', phone: '' }])} className="text-sm text-teal-700 hover:underline mt-1">+ אורח מחוץ למערכת</button>
                  </div>
                </>
              )}

              {kind === 'tasks' && (
                <>
                  <p className="text-xs text-gray-500">מה שלא יוזכר בהקלטה יקבל את הערכים האלה (אפשר להשאיר ריק ולמלא אחר כך):</p>
                  <label className="block text-sm">
                    <span className="text-gray-700">אחראי כברירת מחדל</span>
                    <select value={defaultAssignee} onChange={(e) => setDefaultAssignee(e.target.value)} className="mt-1 w-full border rounded px-2 py-1.5">
                      <option value="">— ללא —</option>
                      {users.map((u) => <option key={u.id} value={u.id}>{u.name}{u.id === user?.id ? ' (אני)' : ''}</option>)}
                    </select>
                  </label>
                  <label className="block text-sm">
                    <span className="text-gray-700">תאריך יעד כברירת מחדל</span>
                    <input type="date" value={defaultDue} onChange={(e) => setDefaultDue(e.target.value)} className="mt-1 w-full border rounded px-2 py-1.5" />
                  </label>
                </>
              )}

              {kind && (
                <label className="block text-sm">
                  <span className="text-gray-700">הקשר שיעזור להבין (אופציונלי)</span>
                  <input value={hint} onChange={(e) => setHint(e.target.value)} placeholder="למשל: ישיבת צוות מכירות, נושא הלקוח X" className="mt-1 w-full border rounded px-2 py-1.5" />
                </label>
              )}

              <div className="flex justify-between">
                <button onClick={() => { setStep('record'); setKind(initialKind); setSeconds(0); }} className="px-3 py-2 text-sm text-gray-600 hover:underline">הקלט מחדש</button>
                <button disabled={!kind} onClick={analyze} className="px-5 py-2 rounded-lg bg-teal-700 hover:bg-teal-600 disabled:opacity-40 text-white font-medium">
                  {kind === 'meeting' ? 'צור סיכום' : 'צור משימות'}
                </button>
              </div>
            </div>
          )}

          {step === 'working' && (
            <div className="text-center py-8 text-gray-600">
              <div className="animate-pulse text-2xl mb-2">⏳</div>
              {progress || 'מעלה…'} זה יכול לקחת כמה דקות להקלטה ארוכה. אל תסגרו את החלון.
            </div>
          )}

          {step === 'review' && (
            <div className="space-y-3">
              {summary && <p className="text-sm text-gray-600">{summary}</p>}
              {items.length === 0 && <p className="text-sm text-gray-500">לא זוהו משימות בהקלטה. אפשר להוסיף ידנית.</p>}
              <p className="text-xs text-gray-500">שדות מסומנים בצהוב לא זוהו בהקלטה — השלימו אותם, או השאירו ריקים ותשלימו במשימה.</p>
              <ActionItemsEditor items={items} users={users} onChange={setItems} disabled={busy} />
              <div className="flex justify-end">
                <button disabled={busy || !items.some((i) => !i.skip && i.title.trim())} onClick={createTasks} className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-medium">
                  {busy ? 'יוצר...' : `צור ${items.filter((i) => !i.skip && i.title.trim()).length} משימות`}
                </button>
              </div>
            </div>
          )}

          {step === 'done' && (
            <div className="text-center space-y-3 py-4">
              <div className="text-emerald-700 font-medium">{result}</div>
              <button onClick={onClose} className="px-5 py-2 rounded-lg bg-teal-700 text-white">סגירה</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
