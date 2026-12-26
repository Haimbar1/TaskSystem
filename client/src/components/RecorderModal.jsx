import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { useAppContext } from '../context/AppContext.jsx';
import ActionItemsEditor from './ActionItemsEditor.jsx';
import VoiceInput, { appendSpoken } from './VoiceInput.jsx';
import { canSpeakLive, speakLive } from '../lib/liveSpeech.js';
import { splitAudioFile, MAX_SINGLE } from '../lib/audioSplit.js';
import { pickFromGoogleDrive } from '../lib/googleDrive.js';
import { startRecordingJob } from '../lib/recordingJobs.js';
import { setRecordingActive } from '../lib/activeRecording.js';
import { backupChunk, clearRecordingBackup, findRecordingBackup } from '../lib/recordingBackup.js';
import VoiceSampleButton from './VoiceSampleButton.jsx';
import ProjectPicker from './ProjectPicker.jsx';

// Record → questions → analysis → review.
//  1. record (MediaRecorder; the audio is kept in memory until it's uploaded)
//  2. "what is this?": a meeting (summary + participants + action items, saved in "פגישות", summary
//     can go out on WhatsApp) or a voice note (only tasks; nothing is saved as a meeting)
//  3. the answers that matter for that kind (meeting: title, participants; tasks: default
//     assignee / due date for what the recording doesn't say)
//  4. upload in pieces (a request is capped at ~4.5MB) and analyze
//  5. voice note: review the proposed tasks and create them; meeting: open the meeting page
// a recording is cut into pieces of this many seconds, each transcribed in a request of its own
const SEG_SECONDS = 600;
// A file's recording began its length before it was saved (lastModified); the earliest of several files.
// Without a readable length, the time it was saved.
function audioSeconds(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const a = new Audio();
    const done = (v) => { URL.revokeObjectURL(url); resolve(v); };
    a.preload = 'metadata';
    a.onloadedmetadata = () => done(Number.isFinite(a.duration) ? a.duration : 0);
    a.onerror = () => done(0);
    setTimeout(() => done(0), 5000);
    a.src = url;
  });
}
async function filesStartedAt(files) {
  const times = [];
  for (const f of files) {
    if (!f.lastModified) continue;
    times.push(f.lastModified - (await audioSeconds(f)) * 1000);
  }
  return times.length ? new Date(Math.min(...times)).toISOString() : null;
}
const fmt = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

// review: a finished voice-note job's { items, summary }, to go straight to the review step
// restore: opened from "שחזר וסכם" — the kept recording is restored at once and goes to the summary step
export default function RecorderModal({ onClose, initialKind = null, review = null, restore = false }) {
  const { user, bumpRefresh } = useAppContext();
  const navigate = useNavigate();
  const [step, setStep] = useState(review ? 'review' : 'record'); // record | questions | review | done
  const [recState, setRecState] = useState('idle'); // idle | recording | paused
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState('');
  const [kind, setKind] = useState(initialKind || 'meeting'); // 'meeting' (from פגישות) | 'tasks' (from the task views: a voice note that becomes tasks)
  const [users, setUsers] = useState([]);
  const [title, setTitle] = useState('');
  const [projectId, setProjectId] = useState(null); // the meeting's project, picked before the summary (Haim, 2026-12-19)
  const [hint, setHint] = useState('');
    const [picked, setPicked] = useState([]); // user ids
  const [guests, setGuests] = useState([]); // { name, phone }
  const [defaultAssignee, setDefaultAssignee] = useState('');
  const [defaultDue, setDefaultDue] = useState('');
  const [items, setItems] = useState(review?.items || []);
  const [summary, setSummary] = useState(review?.summary || '');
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
  const fileGroups = useRef([]); // several files uploaded together: [{ name, count of pieces }] — [] for one recording
  const uploaded = useRef([]); // per piece: its upload id once it is on the server (a retry doesn't send it again)
  const session = useRef(''); // id of this recording's backup in IndexedDB
  // when the meeting began: the recording's start, or for files the time they were recorded (Haim, 2026-12-15)
  const startedAt = useRef(null);
  const pieceNo = useRef(0);
  const [minimized, setMinimized] = useState(false); // the window is hidden, the recording goes on
  const [backup, setBackup] = useState(null); // an unfinished recording found from an earlier time
  const [interrupted, setInterrupted] = useState(false); // the phone took the microphone away (screen off / another app)
  const [gapNote, setGapNote] = useState(''); // said after the recording was reconnected
  const wakeLock = useRef(null);
  const lostAt = useRef(0);
  const recStateRef = useRef('idle');
  recStateRef.current = recState;
  // "הקלטת משימה חדשה": the words appear while the person speaks, can be corrected, and the task is made from
  // them — no audio is kept (Haim, 2026-12-26). A phone can't record and show words at once, so it is one or the
  // other; where live words don't work it records as before. talk: idle | on (listening) | off (stopped, text kept)
  const [talk, setTalk] = useState('idle');
  const [said, setSaid] = useState('');
  const saidRef = useRef('');
  saidRef.current = said;
  const live = useRef(null);
  const makeAfter = useRef(false); // "סיים" was pressed: make the task once the last words are in
  const recordNext = useRef(false); // nothing was heard live: the next start records
  const saidBox = useRef(null);
  // a recording waiting for its summary (step "questions") is kept like one being made (Haim, 2026-12-12: left at
  // the summary step and came back to nothing)
  const waiting = step === 'questions' && recState === 'idle';
  useEffect(() => { setRecordingActive(recState !== 'idle' || waiting || talk !== 'idle'); }, [recState, waiting, talk]);

  useEffect(() => {
    api.getUsers().then(setUsers).catch(() => {});
    if (restore) {
      findRecordingBackup().then((b) => {
        if (b?.pieces?.length) recover(b);
        else {
          clearRecordingBackup(); // whatever is left of it can't be restored: no banner for it any more
          setError('לא נמצאה בדפדפן הזה הקלטה לשחזור. אם ההקלטה כבר הועלתה — היא בעיבוד או כבר מופיעה בלשונית "פגישות" (ואם הסיכום נכשל — שם יש "נסה שוב").');
        }
      });
    } else if (!review) findRecordingBackup().then(setBackup);
    return () => {
      live.current?.abort();
      finishing.current = true; // the stopping tracks must not start another piece
      setRecordingActive(false);
      clearInterval(timer.current);
      stream.current?.getTracks().forEach((t) => t.stop());
      releaseScreen();
    };
  }, []);

  // A phone that goes to sleep stops the microphone (Haim, 2026-12-08: "the recording stops when the phone
  // sleeps"). While recording: keep the screen awake (Wake Lock — the browser drops it whenever the page is
  // hidden, so it is taken again on return), and if the microphone was cut anyway, reconnect it the moment
  // the person is back and say how much is missing.
  async function holdScreen() {
    try {
      if (!('wakeLock' in navigator) || wakeLock.current) return;
      const lock = await navigator.wakeLock.request('screen');
      wakeLock.current = lock;
      lock.addEventListener('release', () => { if (wakeLock.current === lock) wakeLock.current = null; });
    } catch { /* not supported / refused: the warning below still shows */ }
  }
  function releaseScreen() {
    const lock = wakeLock.current;
    wakeLock.current = null;
    lock?.release?.().catch(() => {});
    stopKeepAlive();
  }
  // Fallbacks for a phone without Wake Lock (older iPhone / some browsers) and for a screen that is locked:
  // a muted video playing from a canvas keeps the screen on, and on Android a silent looping sound keeps the
  // page (and its microphone) alive in the background. Not on iPhone: playing sound there takes the audio
  // session from the microphone.
  const keepAlive = useRef(null);
  function startKeepAlive() {
    if (keepAlive.current) return;
    const k = {};
    try {
      if (!('wakeLock' in navigator)) {
        const c = document.createElement('canvas');
        c.width = c.height = 2;
        const v = document.createElement('video');
        v.muted = true; v.loop = true; v.setAttribute('playsinline', ''); v.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none';
        v.srcObject = c.captureStream(1);
        document.body.appendChild(v);
        v.play().catch(() => {});
        k.video = v;
      }
      if (!/iPad|iPhone|iPod/.test(navigator.userAgent)) {
        const n = 8000, buf = new ArrayBuffer(44 + n * 2), dv = new DataView(buf);
        const w = (o, t) => [...t].forEach((ch, i) => dv.setUint8(o + i, ch.charCodeAt(0)));
        w(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
        dv.setUint16(22, 1, true); dv.setUint32(24, 8000, true); dv.setUint32(28, 16000, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
        w(36, 'data'); dv.setUint32(40, n * 2, true);
        const a = new Audio(URL.createObjectURL(new Blob([buf], { type: 'audio/wav' })));
        a.loop = true; a.volume = 0.01;
        a.play().catch(() => {});
        k.audio = a;
        if ('mediaSession' in navigator && window.MediaMetadata) navigator.mediaSession.metadata = new MediaMetadata({ title: 'מקליט פגישה…' });
      }
    } catch { /* best effort */ }
    keepAlive.current = k;
  }
  function stopKeepAlive() {
    const k = keepAlive.current;
    keepAlive.current = null;
    if (!k) return;
    k.video?.pause(); k.video?.remove();
    if (k.audio) { k.audio.pause(); URL.revokeObjectURL(k.audio.src); }
  }
  function watchStream(s) {
    s.getAudioTracks().forEach((t) => {
      const lost = () => {
        if (stream.current !== s || finishing.current) return;
        if (!lostAt.current) lostAt.current = Date.now();
        setInterrupted(true);
      };
      t.onended = lost;
      t.onmute = lost;
      t.onunmute = () => {
        if (stream.current !== s || t.readyState !== 'live') return;
        noteGap();
      };
    });
  }
  function noteGap() {
    if (lostAt.current) {
      const secs = Math.round((Date.now() - lostAt.current) / 1000);
      if (secs >= 3) setGapNote(`ההקלטה נקטעה כ-${secs >= 60 ? `${Math.round(secs / 60)} דקות` : `${secs} שניות`} (עברתם לאפליקציה אחרת או שמשהו אחר תפס את המיקרופון, למשל שיחת טלפון). ההקלטה חודשה והקטע החסר לא נשמר.`);
    }
    lostAt.current = 0;
    setInterrupted(false);
  }
  async function reconnect() {
    if (finishing.current || recStateRef.current !== 'recording') return;
    const live = stream.current?.getAudioTracks().some((t) => t.readyState === 'live' && !t.muted);
    if (live && recorder.current?.state === 'recording') { if (interruptedRef.current) noteGap(); return; }
    try {
      const fresh = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.current?.getTracks().forEach((t) => t.stop());
      stream.current = fresh;
      watchStream(fresh);
      // the cut piece is closed (its onstop starts the next one on the new stream); one already closed is replaced
      if (recorder.current && recorder.current.state !== 'inactive') recorder.current.stop();
      else startPiece();
      noteGap();
    } catch {
      setInterrupted(true); // a phone may need a tap on the button below to give the microphone back
    }
  }
  const interruptedRef = useRef(false);
  interruptedRef.current = interrupted;

  useEffect(() => {
    if (recState === 'idle') return undefined;
    holdScreen();
    startKeepAlive();
    const back = () => {
      if (document.visibilityState !== 'visible') return;
      holdScreen();
      reconnect();
    };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('pageshow', back);
    window.addEventListener('focus', back);
    return () => {
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('pageshow', back);
      window.removeEventListener('focus', back);
    };
  }, [recState]);

  // closing or refreshing the browser tab while recording asks first (switching tabs is fine)
  useEffect(() => {
    if (recState === 'idle' && !waiting && talk === 'idle') return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [recState, waiting, talk]);

  useLayoutEffect(() => {
    if (!live.current) return;
    live.current.typed(said);
    if (saidBox.current) saidBox.current.scrollTop = saidBox.current.scrollHeight;
  }, [said]);

  function begin() {
    if (initialKind === 'tasks' && canSpeakLive() && !recordNext.current) return speak();
    recordNext.current = false;
    return start();
  }
  function speak() {
    setError('');
    makeAfter.current = false;
    setTalk('on');
    holdScreen();
    live.current = speakLive({
      base: saidRef.current,
      join: appendSpoken,
      write: (text) => { saidRef.current = text; setSaid(text); },
      quietRounds: 8, // thinking what to say next doesn't end it
      onEnd: ({ failed, error: why }) => {
        live.current = null;
        releaseScreen();
        const text = saidRef.current.trim();
        if (!text) {
          setTalk('idle');
          if (failed) return start(); // no live words in this browser
          recordNext.current = true;
          return setError('לא נשמע דיבור. לחצו שוב על "התחל הקלטה" ונסו.');
        }
        setTalk('off');
        if (makeAfter.current) return analyze(text);
        if (why || failed) setError('ההקשבה נעצרה. מה שנאמר נשמר — אפשר ללחוץ על "המשך לדבר".');
      },
    });
  }
  function finishTalk() {
    if (!live.current) return analyze(said.trim());
    makeAfter.current = true;
    live.current.stop();
  }
  function cancelTalk() {
    if (said.trim() && !window.confirm('לבטל? מה שנאמר עד עכשיו יימחק.')) return false;
    live.current?.abort();
    live.current = null;
    releaseScreen();
    setSaid('');
    setError('');
    setTalk('idle');
    return true;
  }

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
    watchStream(stream.current);
    setInterrupted(false);
    setGapNote('');
    lostAt.current = 0;
    pieces.current = [];
    uploaded.current = [];
    finishing.current = false;
    session.current = crypto.randomUUID();
    startedAt.current = new Date().toISOString();
    pieceNo.current = 0;
    setBackup(null);
    clearRecordingBackup(); // an older unfinished recording is replaced by this one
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
        if (recorder.current?.state !== 'inactive') recorder.current.stop(); // its onstop starts the next piece
      }
    }, 1000);
  }
  // One MediaRecorder per piece: each is a complete file of its own (a webm cut in the middle can't be
  // played). A new one starts right after the last stops, every SEG_SECONDS and at the end.
  function startPiece() {
    // a low bitrate keeps an hour of speech around 10MB
    const r = new MediaRecorder(stream.current, { ...(mimeRef.current && { mimeType: mimeRef.current }), audioBitsPerSecond: 24000 });
    const got = [];
    const no = pieceNo.current++;
    r.ondataavailable = (e) => {
      if (!e.data.size) return;
      got.push(e.data);
      backupChunk(session.current, no, r.mimeType, e.data); // survives a crash or a closed tab
    };
    r.onstop = () => {
      if (got.length) pieces.current.push(new Blob(got, { type: r.mimeType || 'audio/webm' }));
      if (finishing.current) {
        stream.current.getTracks().forEach((t) => t.stop());
        goOn();
      } else if (stream.current.getAudioTracks().every((t) => t.readyState === 'ended')) {
        // the phone cut the microphone: a new recorder on a dead stream would stop at once, again and again
        if (!lostAt.current) lostAt.current = Date.now();
        setInterrupted(true);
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
  // throw the recording away (after a confirmation); nothing is kept
  function cancel() {
    if (!window.confirm('לבטל את ההקלטה? מה שהוקלט עד עכשיו יימחק.')) return;
    finishing.current = true;
    releaseScreen();
    setInterrupted(false);
    clearInterval(timer.current);
    const r = recorder.current;
    if (r) { r.onstop = null; r.ondataavailable = null; if (r.state !== 'inactive') r.stop(); }
    stream.current?.getTracks().forEach((t) => t.stop());
    pieces.current = [];
    clearRecordingBackup();
    setSeconds(0);
    setMinimized(false);
    setRecState('idle');
  }
  function recover(found = backup) {
    pieces.current = found.pieces;
    session.current = found.session;
    // the participants ticked during that recording come back with it
    try {
      const kept = JSON.parse(localStorage.getItem(`rec-people:${found.session}`) || 'null');
      if (kept) { setPicked(kept.picked || []); setGuests(kept.guests || []); }
    } catch { /* nothing kept */ }
    startedAt.current = found.startedAt ? new Date(found.startedAt).toISOString() : null;
    uploaded.current = [];
    setSeconds(0);
    setBackup(null);
    goOn();
  }
  function discardBackup() {
    clearRecordingBackup();
    setBackup(null);
  }

  function stop() {
    clearInterval(timer.current);
    finishing.current = true;
    releaseScreen();
    setInterrupted(false);
    if (recorder.current.state !== 'inactive') recorder.current.stop();
    else { stream.current?.getTracks().forEach((t) => t.stop()); goOn(); } // cut off and not reconnected: use what was kept
    setRecState('idle');
  }

  // A recording from Google Drive (Haim, 2026-12-05): connect, pick, download — then the same as a file
  // chosen from the computer.
  const [drive, setDrive] = useState(''); // '' | connecting | downloading
  async function pickFromDrive() {
    setError('');
    try {
      const files = await pickFromGoogleDrive(setDrive);
      setDrive('');
      if (files?.length) await handleAudioFiles(files);
    } catch (err) {
      setDrive('');
      setError(err.message || 'לא הצלחנו להביא את ההקלטה מגוגל דרייב');
    }
  }

  async function pickFile(e) {
    const files = [...(e.target.files || [])];
    e.target.value = '';
    if (!files.length) return;
    await handleAudioFiles(files);
  }

  // One or several files (Haim, 2026-12-05: "upload a few files, treat them all together, not by order — the
  // summary may be in the first one"): every file is split into pieces as before, and the files are kept
  // apart (fileGroups) so the summary reads them as a whole, in no particular order.
  async function handleAudioFiles(files) {
    setError('');
    const all = [];
    const groups = [];
    for (const f of files) {
      const parts = await splitAudioFile(f.type ? f : new File([f], f.name, { type: 'audio/mp4' }));
      if (parts.some((p) => p.size > MAX_SINGLE)) {
        return setError(`${files.length > 1 ? `הקובץ "${f.name}"` : 'הקובץ'} גדול מדי ואי אפשר לפצל אותו בדפדפן (רק mp3 ו-wav מתפצלים). אפשר להמיר אותו ל-mp3 או לחתוך אותו לחלקים של פחות מ-24MB.`);
      }
      all.push(...parts);
      groups.push({ name: f.name || '', count: parts.length });
    }
    pieces.current = all;
    fileGroups.current = groups;
    startedAt.current = await filesStartedAt(files);
    uploaded.current = [];
    setSeconds(0);
    goOn();
  }

  // After the audio is ready: a meeting asks its questions (name, participants); a task recording
  // goes straight on to analysis — nothing to ask, the person reviews the task afterwards (Haim, 2026-12-05).
  function goOn() {
    if (initialKind === 'tasks') analyze();
    else setStep('questions');
  }

  // Upload, transcription and summary run in the background (lib/recordingJobs.js, shown by
  // RecordingJobsToast) so the window can close and the person goes on working.
  // text: the words said live, instead of a recording
  function analyze(text) {
    const participants =
      kind === 'meeting'
        ? [
            ...picked.map((id) => ({ user_id: id, name: users.find((u) => u.id === id)?.name || '' })),
            ...guests.filter((g) => g.name.trim()),
          ]
        : [];
    startRecordingJob({
      text: typeof text === 'string' ? text : undefined,
      pieces: typeof text === 'string' ? [] : pieces.current,
      fileGroups: fileGroups.current.reduce((n, g) => n + g.count, 0) === pieces.current.length ? fileGroups.current : [],
      kind,
      title: title.trim(),
      projectId: kind === 'meeting' ? projectId : null,
      hint,
      participants,
      defaultAssignee,
      defaultDue,
      backupId: typeof text === 'string' ? undefined : session.current,
      startedAt: startedAt.current,
    });
    onClose();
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
  const [showPeople, setShowPeople] = useState(false); // the participants list while recording (folded)
  const [voices, setVoices] = useState({}); // user id -> when their voice sample was saved
  const [sampleOpen, setSampleOpen] = useState(null); // the user whose voice is being recorded now
  useEffect(() => {
    if (initialKind === 'tasks') return;
    api.getVoices().then((list) => setVoices(Object.fromEntries(list.map((v) => [v.id, v.voice_at])))).catch(() => {});
  }, []);
  // the people ticked while recording are kept with the recording's backup (restored by recover())
  useEffect(() => {
    if (!session.current || recState === 'idle') return;
    try { localStorage.setItem(`rec-people:${session.current}`, JSON.stringify({ picked, guests })); } catch { /* full: not kept */ }
  }, [picked, guests, recState]);

  // "מי משתתף?" — the people of the business as tick boxes and guests. Shown before the recording starts
  // (Haim, 2026-12-18: "when I press record I can't say who is in the meeting"), while recording (folded),
  // and again after "סיים" with whoever was already ticked.
  // A ticked person (or a named guest) with no voice sample gets "🎙 הקלט קול" to record one on the spot —
  // not while the meeting itself is recording (one microphone). A person's sample is saved for every meeting
  // (only their own, unless an admin); a guest's goes with this meeting only.
  const canRecordAll = user?.role === 'admin' || user?.is_super_admin || user?.is_embed;
  const sampleNow = recState === 'idle';
  const participantsPicker = (label) => (
    <div className="text-sm text-right">
      <div className="text-gray-700 mb-1">{label}</div>
      <div className="max-h-56 overflow-y-auto border rounded p-2 grid grid-cols-2 gap-1">
        {users.map((u) => {
          const missing = picked.includes(u.id) && !voices[u.id];
          return (
            <div key={u.id} className={missing && sampleOpen === u.id ? 'col-span-2' : ''}>
              <div className="flex items-center gap-1.5 text-sm flex-wrap">
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={picked.includes(u.id)} onChange={() => togglePick(u.id)} />
                  <span>{u.name}</span>
                </label>
                {!u.phone && <span className="text-xs text-amber-600">אין טלפון</span>}
                {picked.includes(u.id) && voices[u.id] && <span className="text-xs text-emerald-700" title="יש דגימת קול — יזוהה לפי הקול">🗣️✓</span>}
                {missing && sampleNow && (canRecordAll || u.id === user?.id) && (
                  <VoiceSampleButton
                    name={u.name}
                    onOpenChange={(open) => setSampleOpen((cur) => (open ? u.id : cur === u.id ? null : cur))}
                    onSave={async (b64) => {
                      await api.saveVoice(u.id, b64, 'audio/wav');
                      setVoices((v) => ({ ...v, [u.id]: new Date().toISOString() }));
                    }}
                  />
                )}
                {missing && !(canRecordAll || u.id === user?.id) && <span className="text-xs text-gray-400" title="רק הוא עצמו או מנהל יכולים להקליט את הקול שלו">אין דגימת קול</span>}
              </div>
            </div>
          );
        })}
      </div>
      {guests.map((g, i) => (
        <div key={i} className="mt-1 space-y-1">
          <div className="flex gap-1 items-center">
            <input placeholder="שם האורח" value={g.name} onChange={(e) => setGuests(guests.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} className="flex-1 border rounded px-2 py-1 text-sm" />
            <input placeholder="טלפון" dir="ltr" value={g.phone} onChange={(e) => setGuests(guests.map((x, j) => (j === i ? { ...x, phone: e.target.value } : x)))} className="w-32 border rounded px-2 py-1 text-sm" />
            {g.voice && <span className="text-xs text-emerald-700" title="יש דגימת קול לישיבה הזו">🗣️✓</span>}
          </div>
          {g.name.trim() && !g.voice && sampleNow && (
            <VoiceSampleButton name={g.name.trim()} onSave={async (b64) => setGuests((all) => all.map((x, j) => (j === i ? { ...x, voice: b64 } : x)))} />
          )}
        </div>
      ))}
      <button type="button" onClick={() => setGuests([...guests, { name: '', phone: '' }])} className="text-sm text-teal-700 hover:underline mt-1">+ אורח מחוץ למערכת</button>
    </div>
  );
  const peopleCount = picked.length + guests.filter((g) => g.name.trim()).length;

  if (minimized && (recState !== 'idle' || waiting)) {
    return (
      <button
        onClick={() => setMinimized(false)}
        dir="rtl"
        className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-full bg-red-600 hover:bg-red-500 text-white shadow-lg px-4 py-2"
      >
        {waiting ? (
          <span className="text-sm">📝 ההקלטה מחכה לסיכום — המשך</span>
        ) : (
          <>
            <span className={recState === 'recording' ? 'animate-pulse' : ''}>{recState === 'recording' ? '●' : '⏸'}</span>
            <span className="font-mono">{fmt(seconds)}</span>
            <span className="text-sm">חזרה להקלטה</span>
          </>
        )}
      </button>
    );
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-start sm:items-center justify-center p-3 overflow-y-auto" dir="rtl">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-lg overflow-hidden">
        <div className="h-1 bg-gradient-to-l from-teal-600 to-emerald-500" />
        <div className="flex items-center justify-between px-4 py-3 border-b">
          <h3 className="font-semibold text-gray-800">
            {step === 'review' || step === 'done' ? 'משימות מההקלטה' : initialKind === 'tasks' ? '🎙 הקלטת משימה חדשה' : '🎙 הקלטת פגישה חדשה'}
          </h3>
          {waiting ? (
            <div className="flex items-center gap-3">
              <button onClick={() => setMinimized(true)} className="text-gray-500 hover:text-gray-800 text-sm" title="ההקלטה נשמרת, אפשר לסכם אחר כך">מזער ▁</button>
              <button
                onClick={() => window.confirm('לסגור בלי לסכם?\nההקלטה נשארת שמורה בדפדפן הזה — כדי לסכם אחר כך: "פגישות" ← "שחזר וסכם".') && onClose()}
                className="text-gray-400 hover:text-gray-700 text-lg"
                aria-label="סגירה"
              >
                ✕
              </button>
            </div>
          ) : recState === 'idle' ? (
            <button onClick={() => (talk === 'idle' || cancelTalk()) && onClose()} className="text-gray-400 hover:text-gray-700 text-lg" aria-label="סגירה">✕</button>
          ) : (
            <button onClick={() => setMinimized(true)} className="text-gray-500 hover:text-gray-800 text-sm" title="ההקלטה ממשיכה ברקע">מזער ▁</button>
          )}
        </div>

        <div className="p-4 space-y-4">
          {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded p-2">{error}</div>}

          {step === 'record' && (
            <div className="text-center space-y-4">
              {backup && recState === 'idle' && (
                <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded p-3 space-y-2">
                  <div>נמצאה הקלטה שלא הסתיימה ({new Date(backup.at).toLocaleString('he-IL')}). אפשר לשחזר אותה ולהמשיך לסיכום.</div>
                  <div className="flex justify-center gap-2">
                    <button onClick={() => recover()} className="px-3 py-1.5 rounded bg-amber-600 hover:bg-amber-500 text-white">שחזר הקלטה</button>
                    <button onClick={discardBackup} className="px-3 py-1.5 rounded border">מחק</button>
                  </div>
                </div>
              )}
              {initialKind === 'tasks' ? (
                <div className="text-sm text-gray-600 space-y-1 text-right">
                  <p>תארו את המשימה בקול. אפשר להגיד:</p>
                  <ul className="list-disc ps-5 space-y-0.5">
                    <li><b>למי</b> המשימה ("המשימה היא לחיים ולמשה")</li>
                    <li><b>למתי</b> היא צריכה להיות מוכנה ("עד יום חמישי")</li>
                    <li>את <b>תיאור</b> המשימה — ואם יש כמה שלבים, אמרו אותם בסעיפים ("סעיף ראשון… סעיף שני…"), וכל סעיף יהפוך לתיבת סימון</li>
                  </ul>
                  <p>בסוף ההקלטה תוכלו לבדוק ולשנות הכול לפני שהמשימה נוצרת.</p>
                </div>
              ) : (
                <>
                  <p className="text-sm text-gray-600 text-right">הקליטו את הפגישה ותקבלו סיכום ותמלול. סמנו כבר עכשיו מי משתתף — כך המערכת יודעת מי מדבר בתמלול (אפשר גם לסמן בסוף).</p>
                  {/* the meeting's project, picked at the start (Haim, 2026-12-19); can be changed during and at the end */}
                  <div className="text-right text-sm">
                    <span className="text-gray-700">על איזה פרויקט הישיבה? (לא חובה)</span>
                    <ProjectPicker value={projectId} onChange={setProjectId} className="mt-1" />
                  </div>
                  {/* every meeting is seen only by its participants and whoever recorded it (Haim, 2026-12-20) */}
                  <p className="text-xs text-gray-500 text-right">🔒 רק מי שמסומן כמשתתף (ומי שמקליט) יראה את הפגישה, הסיכום והתמלול. המשימות שנוצרות ממנה יופיעו לכולם כרגיל.</p>
                  {recState === 'idle'
                    ? participantsPicker('מי משתתף בישיבה?')
                    : (
                      <div className="text-right">
                        <button type="button" onClick={() => setShowPeople((v) => !v)} className="text-sm text-teal-700 hover:underline">
                          👥 משתתפים ({peopleCount}) {showPeople ? '▲' : '▼'}
                        </button>
                        {showPeople && <div className="mt-1">{participantsPicker('מי משתתף? (אפשר להוסיף מי שהצטרף)')}</div>}
                      </div>
                    )}
                </>
              )}
              {talk !== 'idle' && (
                <div className="space-y-2">
                  <div className={`text-sm ${talk === 'on' ? 'text-red-600 animate-pulse' : 'text-amber-600'}`}>{talk === 'on' ? '● מקשיב — דברו, המילים נכתבות כאן' : 'ההקשבה נעצרה'}</div>
                  <textarea
                    ref={saidBox}
                    value={said}
                    onChange={(e) => setSaid(e.target.value)}
                    rows={7}
                    placeholder="המילים יופיעו כאן תוך כדי הדיבור…"
                    className="w-full border rounded p-2 text-base text-right resize-y"
                  />
                  <p className="text-xs text-gray-500">אפשר לתקן את הטקסט. המשימה תיווצר ממה שכתוב כאן.</p>
                  <div className="flex flex-wrap justify-center gap-2">
                    {talk === 'on' ? (
                      <button onClick={() => live.current?.stop()} className="px-4 py-2 rounded-lg border">השהה</button>
                    ) : (
                      <button onClick={speak} className="px-4 py-2 rounded-lg border">🎙 המשך לדבר</button>
                    )}
                    <button onClick={finishTalk} disabled={!said.trim()} className="px-5 py-2 rounded-lg bg-teal-700 hover:bg-teal-600 disabled:opacity-40 text-white font-medium">סיים</button>
                    <button onClick={cancelTalk} className="px-4 py-2 rounded-lg border border-red-300 text-red-700 hover:bg-red-50">בטל</button>
                  </div>
                </div>
              )}
              {talk === 'idle' && <div className="text-3xl font-mono text-gray-800">{fmt(seconds)}</div>}
              {recState === 'recording' && !interrupted && <div className="text-red-600 text-sm animate-pulse">● מקליט</div>}
              {recState !== 'idle' && interrupted && (
                <div className="text-sm text-red-800 bg-red-50 border border-red-300 rounded p-3 space-y-2">
                  <div className="font-medium">⚠️ ההקלטה נקטעה — הטלפון עצר את המיקרופון (אפליקציה אחרת פתוחה או שיחת טלפון)</div>
                  <button onClick={reconnect} className="px-4 py-1.5 rounded bg-red-600 hover:bg-red-500 text-white">חדש את ההקלטה</button>
                </div>
              )}
              {gapNote && !interrupted && <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded p-2">{gapNote}</div>}
              {recState === 'recording' && !interrupted && (
                <p className="text-xs text-gray-500">אפשר לנעול את המסך — ההקלטה ממשיכה. רק אל תעברו לאפליקציה אחרת או ללשונית אחרת, ואל תענו לשיחת טלפון באמצע — אז הטלפון עוצר את המיקרופון.</p>
              )}
              {recState === 'paused' && <div className="text-amber-600 text-sm">מושהה</div>}
              <div className="flex justify-center gap-2">
                {recState === 'idle' && talk === 'idle' && (
                  <button onClick={begin} className="px-5 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white font-medium">התחל הקלטה</button>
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
                {recState !== 'idle' && (
                  <button onClick={cancel} className="px-4 py-2 rounded-lg border border-red-300 text-red-700 hover:bg-red-50">בטל</button>
                )}
              </div>
              {recState === 'idle' && talk === 'idle' && (
                <div className="pt-2 border-t">
                  <input ref={fileInput} type="file" multiple accept="audio/*,.m4a,.mp3,.wav,.ogg,.webm,.aac,.mp4" onChange={pickFile} className="hidden" />
                  <div className="flex flex-wrap gap-2">
                    <button onClick={() => fileInput.current.click()} disabled={!!drive} className="px-4 py-2 rounded-lg border text-sm text-teal-700 hover:bg-teal-50 disabled:opacity-50">📁 העלאת קובץ הקלטה</button>
                    <button onClick={pickFromDrive} disabled={!!drive} className="px-4 py-2 rounded-lg border text-sm text-teal-700 hover:bg-teal-50 disabled:opacity-50">
                      {drive === 'connecting' ? '⏳ מתחבר לגוגל דרייב…' : drive === 'downloading' ? '⏳ מוריד את ההקלטה…' : '☁️ מגוגל דרייב'}
                    </button>
                  </div>
                  <p className="text-xs text-gray-400 mt-1">m4a, mp3, wav, ogg, webm — עד 25MB לקובץ. אפשר לבחור כמה קבצים יחד (מהמחשב או מגוגל דרייב): הם מסוכמים כמכלול אחד, לא לפי סדר</p>
                </div>
              )}
            </div>
          )}

          {step === 'questions' && (
            <div className="space-y-4">
              {kind === 'meeting' && (
                <>
                  <label className="block text-sm">
                    <span className="text-gray-700">שם הישיבה (אפשר להשאיר ריק, יוצע אוטומטית)</span>
                    <div className="mt-1 flex gap-2 items-center">
                      <input value={title} onChange={(e) => setTitle(e.target.value)} className="w-full border rounded px-2 py-1.5" />
                      <VoiceInput value={title} onChange={setTitle} />
                    </div>
                  </label>
                  <div className="block text-sm">
                    <span className="text-gray-700">{projectId ? 'הפרויקט של הישיבה (נבחר בתחילת ההקלטה — אפשר לתקן)' : 'על איזה פרויקט הישיבה? (לא חובה — אפשר גם אחר כך בדף הפגישה)'}</span>
                    <ProjectPicker value={projectId} onChange={setProjectId} className="mt-1" />
                    <span className="text-xs text-gray-500">המשימות שייווצרו מהישיבה ישויכו לפרויקט הזה</span>
                  </div>
                  {/* every meeting is seen only by its participants and whoever recorded it (Haim, 2026-12-20) */}
                  <p className="text-xs text-gray-500 text-right">🔒 רק מי שמסומן כמשתתף (ומי שמקליט) יראה את הפגישה, הסיכום והתמלול. המשימות שנוצרות ממנה יופיעו לכולם כרגיל.</p>
                  {participantsPicker(peopleCount ? 'מי השתתף? (סומנו בתחילת ההקלטה — אפשר לתקן; יקבלו את הסיכום בוואטסאפ)' : 'מי השתתף? (יקבלו את הסיכום בוואטסאפ)')}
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
                  <div className="mt-1 flex gap-2 items-center">
                    <input value={hint} onChange={(e) => setHint(e.target.value)} placeholder="למשל: ישיבת צוות מכירות, נושא הלקוח X" className="w-full border rounded px-2 py-1.5" />
                    <VoiceInput value={hint} onChange={setHint} />
                  </div>
                </label>
              )}

              <div className="flex justify-between">
                <button onClick={() => { if (!window.confirm('להקליט מחדש? ההקלטה הנוכחית תימחק ולא יהיה אפשר לשחזר אותה.')) return; clearRecordingBackup(); setStep('record'); setKind(initialKind || 'meeting'); setSeconds(0); }} className="px-3 py-2 text-sm text-gray-600 hover:underline">הקלט מחדש</button>
                <button onClick={analyze} className="px-5 py-2 rounded-lg bg-teal-700 hover:bg-teal-600 disabled:opacity-40 text-white font-medium">
                  {kind === 'meeting' ? 'צור סיכום' : 'צור משימות'}
                </button>
              </div>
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
