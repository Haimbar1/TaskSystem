import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';

// The full transcript of a meeting, laid out for reading: a paragraph per turn with the speaker's icon and
// name (the server works the speakers out from the conversation, see aiClient.formatTranscriptPart — the
// recording itself doesn't tell voices apart), and a search with the number of hits and next / previous.
// The first time a meeting is opened without a laid-out version, it is made (piece by piece, with progress).

const ICONS = ['🧑‍💼', '👩‍💼', '👨‍🦰', '👩‍🦱', '🧔', '👱‍♀️', '🧑‍🦳', '👩‍🦰'];
const TINTS = ['bg-teal-100', 'bg-amber-100', 'bg-sky-100', 'bg-rose-100', 'bg-violet-100', 'bg-lime-100', 'bg-orange-100', 'bg-indigo-100'];

// "שם || טקסט" lines → [{ speaker, text }], a heading line → { heading }. Without the laid-out version: the raw
// text in paragraphs (a line break, or about three sentences).
export function parseTranscript(formatted, raw) {
  if (formatted && formatted.trim()) {
    return formatted.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      const i = l.indexOf(' || ');
      return i > 0 ? { speaker: l.slice(0, i).trim(), text: l.slice(i + 4).trim() } : { heading: l };
    });
  }
  const out = [];
  for (const para of String(raw || '').split(/\n+/).map((x) => x.trim()).filter(Boolean)) {
    if (/^(===|\[תורגם)/.test(para)) { out.push({ heading: para }); continue; }
    const sentences = para.match(/[^.!?]+[.!?]+\s*|[^.!?]+$/g) || [para];
    for (let k = 0; k < sentences.length; k += 3) out.push({ text: sentences.slice(k, k + 3).join('').trim() });
  }
  return out;
}

export const transcriptAsText = (blocks) => blocks.map((b) => (b.heading ? b.heading : b.speaker ? `${b.speaker}: ${b.text}` : b.text)).join('\n\n');

const escapeRe = (t) => t.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&');

export default function TranscriptPanel({ meeting, initialQuery = '', onFormatted, setMsg }) {
  const { id, title, transcript, transcript_formatted } = meeting;
  const [q, setQ] = useState(initialQuery);
  const [cur, setCur] = useState(0);
  const [progress, setProgress] = useState(null); // { part, total } while the layout is being made
  const [err, setErr] = useState('');
  const box = useRef(null);
  const started = useRef(false);

  const blocks = useMemo(() => parseTranscript(transcript_formatted, transcript), [transcript_formatted, transcript]);
  const speakers = useMemo(() => [...new Set(blocks.map((b) => b.speaker).filter(Boolean))], [blocks]);
  const term = q.trim();
  const re = useMemo(() => (term ? new RegExp(escapeRe(term), 'gi') : null), [term]);
  const total = useMemo(() => (re ? blocks.reduce((n, b) => n + ((b.text || b.heading || '').match(re) || []).length, 0) : 0), [blocks, re]);

  useEffect(() => setCur(0), [term, transcript_formatted]);
  useEffect(() => {
    if (total) box.current?.querySelector(`[data-m="${cur}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [cur, total, term]);

  async function format() {
    setErr('');
    try {
      let part = 0;
      for (;;) {
        setProgress({ part, total: progress?.total || 0 });
        const r = await api.formatMeetingTranscript(id, part);
        setProgress({ part: part + 1, total: r.total });
        if (r.done) break;
        part += 1;
      }
      const fresh = await api.getMeeting(id);
      onFormatted(fresh.transcript_formatted);
    } catch (e) {
      setErr(e.message);
    } finally {
      setProgress(null);
    }
  }

  // made once, the first time the meeting is opened
  useEffect(() => {
    if (started.current || !transcript.trim() || transcript_formatted.trim()) return;
    started.current = true;
    format();
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const step = (d) => total && setCur((c) => (c + d + total) % total);
  let n = 0; // running number of the hit being drawn
  const mark = (text) => {
    if (!re || !text) return text;
    return text.split(new RegExp(`(${escapeRe(term)})`, 'gi')).map((p, i) => {
      if (i % 2 === 0) return p;
      const k = n++;
      return <mark key={i} data-m={k} className={k === cur ? 'bg-orange-400 text-white rounded px-0.5' : 'bg-yellow-200 rounded px-0.5'}>{p}</mark>;
    });
  };

  const text = transcriptAsText(blocks);
  const busy = !!progress;

  return (
    <div className="text-sm border rounded-lg bg-gray-50">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 p-3 border-b bg-white rounded-t-lg">
        <span className="font-semibold text-gray-800">תמלול מלא</span>
        {text.trim() && (
          <>
            <button type="button" onClick={() => navigator.clipboard?.writeText(text).then(() => setMsg('התמלול הועתק'))} className="text-teal-700 hover:underline">
              העתק
            </button>
            <button
              type="button"
              onClick={() => {
                const a = document.createElement('a');
                a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
                a.download = `${(title || 'תמלול').replace(/[\\/:*?"<>|]/g, ' ').trim()}.txt`;
                a.click();
                URL.revokeObjectURL(a.href);
              }}
              className="text-teal-700 hover:underline"
            >
              הורד כקובץ
            </button>
            <button type="button" disabled={busy} onClick={format} className="text-teal-700 hover:underline disabled:opacity-40">
              {transcript_formatted.trim() ? '↻ סדר מחדש' : '✨ סדר את התמלול'}
            </button>
            <div className="mr-auto flex items-center gap-1">
              <input
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), step(e.shiftKey ? -1 : 1))}
                placeholder="חיפוש בתמלול"
                className="border rounded px-2 py-1 w-44"
              />
              {term && (
                <>
                  <span className="text-xs text-gray-600 min-w-[4.5rem] text-center">{total ? `${cur + 1} מתוך ${total}` : 'אין תוצאות'}</span>
                  <button type="button" disabled={!total} onClick={() => step(-1)} title="הקודם (Shift+Enter)" className="px-2 py-1 border rounded bg-white disabled:opacity-40">▲</button>
                  <button type="button" disabled={!total} onClick={() => step(1)} title="הבא (Enter)" className="px-2 py-1 border rounded bg-white disabled:opacity-40">▼</button>
                </>
              )}
            </div>
          </>
        )}
      </div>

      {progress && (
        <div className="px-3 py-2 text-xs text-teal-800 bg-teal-50 border-b">
          מסדר את התמלול לפסקאות ודוברים… {progress.total ? `${Math.min(progress.part, progress.total)}/${progress.total}` : ''}
        </div>
      )}
      {err && (
        <div className="px-3 py-2 text-xs text-red-700 bg-red-50 border-b">
          סידור התמלול לא הצליח: {err} <button type="button" onClick={format} className="underline mr-1">נסה שוב</button>
        </div>
      )}
      {speakers.length > 1 && (
        <div className="px-3 py-2 text-xs text-gray-500 border-b">
          הדוברים מופרדים לפי הקול, והשמות נקבעים לפי השיחה (למשל: מי שעונה כשפונים אליו בשם). ייתכנו טעויות. בפגישות שהוקלטו לפני 12.12.2026 הזיהוי הוא לפי התוכן בלבד.
        </div>
      )}

      {blocks.length ? (
        <div ref={box} className="p-3 max-h-[32rem] overflow-y-auto space-y-3">
          {blocks.map((b, i) =>
            b.heading ? (
              <div key={i} className="text-xs font-medium text-gray-500 border-b pb-1 pt-2">{mark(b.heading)}</div>
            ) : (
              <div key={i} className="flex gap-2 items-start">
                {b.speaker && (
                  <span className={`shrink-0 w-8 h-8 rounded-full flex items-center justify-center text-lg ${TINTS[speakers.indexOf(b.speaker) % TINTS.length]}`} title={b.speaker}>
                    {ICONS[speakers.indexOf(b.speaker) % ICONS.length]}
                  </span>
                )}
                <div className="min-w-0 flex-1 leading-relaxed">
                  {b.speaker && <div className="text-xs font-semibold text-gray-700">{b.speaker}</div>}
                  <p className="text-gray-800 whitespace-pre-wrap">{mark(b.text)}</p>
                </div>
              </div>
            )
          )}
        </div>
      ) : (
        !busy && <p className="p-3 text-gray-500">לא נשמר תמלול לפגישה הזו.</p>
      )}
    </div>
  );
}
