import { useEffect, useRef, useState } from 'react';
import { jpegToPdf } from '../lib/jpegPdf.js';
import { drawInfographic } from '../lib/infographicCanvas.js';

// The meeting as one picture (Haim, 2026-12-06): the problem, the conclusions and the tasks. The problem and the
// conclusions come from the summary's AI (meetings.infographic); the tasks are drawn from the screen's own list,
// so the picture always matches it. The PNG / PDF is drawn by lib/infographicCanvas.js in the same layout — change both together.
const F = "system-ui, 'Segoe UI', Arial, sans-serif";
const fmtDue = (d) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('he-IL', { day: 'numeric', month: 'short' }) : '');

function Section({ color, bg, icon, title, children }) {
  return (
    <div style={{ background: bg, borderRadius: 16, padding: '18px 20px', borderRight: `8px solid ${color}` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
        <span style={{ width: 38, height: 38, borderRadius: 19, background: color, color: '#fff', fontSize: 20, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{icon}</span>
        <span style={{ fontSize: 22, fontWeight: 800, color }}>{title}</span>
      </div>
      {children}
    </div>
  );
}

export function InfographicCard({ meeting, users, infographic, cardRef }) {
  const g = infographic || {};
  const tasks = meeting.items.filter((i) => !i.skip && i.title.trim());
  const nameOf = (i) => users.find((u) => u.id === i.assignee_user_id)?.name || '';
  const date = new Date(meeting.started_at || meeting.created_at).toLocaleDateString('he-IL', { dateStyle: 'long' });
  const people = meeting.participants.map((p) => p.name).filter(Boolean);
  return (
    <div ref={cardRef} dir="rtl" style={{ width: 800, boxSizing: 'border-box', background: '#f8fafc', fontFamily: F, color: '#0f172a', padding: 24, display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ background: 'linear-gradient(135deg,#0f766e,#0e7490)', color: '#fff', borderRadius: 18, padding: '22px 24px' }}>
        <div style={{ fontSize: 14, opacity: 0.85 }}>סיכום ישיבה · {date}</div>
        <div style={{ fontSize: 30, fontWeight: 800, lineHeight: 1.25, marginTop: 4 }}>{g.headline || meeting.title || 'ישיבה'}</div>
        {g.headline && meeting.title && g.headline !== meeting.title && <div style={{ fontSize: 15, opacity: 0.9, marginTop: 4 }}>{meeting.title}</div>}
        {people.length > 0 && <div style={{ fontSize: 14, opacity: 0.9, marginTop: 10 }}>👥 {people.join(' · ')}</div>}
      </div>

      {(g.problem || g.problem_points?.length > 0) && (
        <Section color="#dc2626" bg="#fef2f2" icon="⚠" title="הבעיה">
          {g.problem && <div style={{ fontSize: 18, lineHeight: 1.5 }}>{g.problem}</div>}
          {g.problem_points?.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
              {g.problem_points.map((p, i) => (
                <span key={i} style={{ background: '#fff', border: '1px solid #fecaca', color: '#991b1b', borderRadius: 999, padding: '6px 14px', fontSize: 15 }}>{p}</span>
              ))}
            </div>
          )}
        </Section>
      )}

      {g.conclusions?.length > 0 && (
        <Section color="#0f766e" bg="#f0fdfa" icon="✓" title="מסקנות והחלטות">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {g.conclusions.map((c, i) => (
              <div key={i} style={{ display: 'flex', gap: 12, alignItems: 'center', background: '#fff', borderRadius: 12, padding: '10px 14px' }}>
                <span style={{ flex: '0 0 auto', width: 30, height: 30, borderRadius: 15, background: '#0f766e', color: '#fff', fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{i + 1}</span>
                <span style={{ fontSize: 17, lineHeight: 1.4 }}>{c}</span>
              </div>
            ))}
          </div>
        </Section>
      )}

      {tasks.length > 0 && (
        <Section color="#2563eb" bg="#eff6ff" icon="☑" title={`משימות (${tasks.length})`}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {tasks.map((t, i) => (
              <div key={i} style={{ display: 'flex', gap: 12, alignItems: 'center', background: '#fff', borderRadius: 12, padding: '10px 14px' }}>
                <span style={{ flex: '0 0 auto', width: 22, height: 22, borderRadius: 6, border: '2px solid #2563eb' }} />
                <span style={{ flex: 1, fontSize: 17, fontWeight: 600, lineHeight: 1.4 }}>{t.title}</span>
                {nameOf(t) && <span style={{ flex: '0 0 auto', background: '#dbeafe', color: '#1e40af', borderRadius: 999, padding: '4px 12px', fontSize: 14 }}>👤 {nameOf(t)}</span>}
                {t.due_date && <span style={{ flex: '0 0 auto', background: '#fef3c7', color: '#92400e', borderRadius: 999, padding: '4px 12px', fontSize: 14 }}>📅 {fmtDue(t.due_date)}</span>}
              </div>
            ))}
          </div>
        </Section>
      )}
    </div>
  );
}

const toBlob = (canvas, type, q) =>
  new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('לא הצלחתי ליצור את הקובץ'))), type, q));
// the PDF as base64, for sending it with the WhatsApp summary (MeetingDetailView); null when it can't be made
export async function infographicPdfBase64(data) {
  try {
    const blob = new Blob([await cardToPdf(data)]);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  } catch {
    return null;
  }
}
async function cardToPdf(data) {
  const canvas = drawInfographic(data);
  const jpeg = new Uint8Array(await (await toBlob(canvas, 'image/jpeg', 0.9)).arrayBuffer());
  return jpegToPdf(jpeg, canvas.width, canvas.height);
}
// a browser error in English means nothing to the people using this: say it in Hebrew
const hebrewError = (e, fallback) => (/[\u0590-\u05FF]/.test(e?.message || '') ? e.message : `${fallback} — נסו שוב, או צלמו מסך של האינפוגרפיקה.`);
function saveFile(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

// The card is drawn 800px wide (that is the picture / PDF); on a narrow screen it is shown scaled down to fit
// (Haim, 2026-12-12: "the infographic comes out too big" — on a phone it was cut and scrolled sideways).
function FitWidth({ children }) {
  const outer = useRef(null);
  const inner = useRef(null);
  const [box, setBox] = useState({ scale: 1, height: 'auto' });
  useEffect(() => {
    const measure = () => {
      if (!outer.current || !inner.current) return;
      const scale = Math.min(1, outer.current.clientWidth / 800);
      setBox({ scale, height: inner.current.offsetHeight * scale });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(outer.current);
    ro.observe(inner.current);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={outer} style={{ width: '100%', height: box.height, overflow: 'hidden' }}>
      <div ref={inner} style={{ width: 800, transform: `scale(${box.scale})`, transformOrigin: 'top right' }}>
        {children}
      </div>
    </div>
  );
}

export default function MeetingInfographic({ meeting, users, infographic, onRegenerate, busy }) {
  const ref = useRef(null);
  const [err, setErr] = useState('');
  const base = `${(meeting.title || 'ישיבה').replace(/[\\/:*?"<>|]/g, ' ').trim()} - אינפוגרפיקה`;
  const download = async () => {
    setErr('');
    try {
      saveFile(await toBlob(drawInfographic({ meeting, users, infographic }), 'image/png'), `${base}.png`);
    } catch (e) {
      setErr(hebrewError(e, 'ההורדה נכשלה'));
    }
  };
  // "שתף כ-PDF": the phone's share menu (WhatsApp, mail…) with the PDF; where sharing files isn't possible
  // (most computers) the PDF is downloaded instead, to attach in WhatsApp Web
  const [sharing, setSharing] = useState(false);
  const sharePdf = async () => {
    setErr('');
    setSharing(true);
    try {
      const file = new File([await cardToPdf({ meeting, users, infographic })], `${base}.pdf`, { type: 'application/pdf' });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: meeting.title || 'סיכום ישיבה' }).catch((e) => {
          if (e?.name !== 'AbortError') throw e;
        });
      } else saveFile(file, file.name);
    } catch (e) {
      setErr(hebrewError(e, 'יצירת ה-PDF נכשלה'));
    } finally {
      setSharing(false);
    }
  };
  return (
    <div className="text-sm">
      <div className="flex items-center gap-2 mb-2 flex-wrap">
        <span className="text-gray-700 font-medium">אינפוגרפיקה — הסיכום בתמונה אחת</span>
        {infographic && (
          <button type="button" disabled={sharing} onClick={sharePdf} className="px-3 py-1 rounded-lg border border-green-600 bg-green-600 text-white disabled:opacity-50">
            {sharing ? '⏳ מכין קובץ PDF…' : '📤 שלח את האינפוגרפיקה כ-PDF (וואטסאפ)'}
          </button>
        )}
        {infographic && <button type="button" onClick={download} className="px-3 py-1 rounded-lg border bg-white text-teal-700">⬇ הורד כתמונה</button>}
        <button type="button" disabled={busy} onClick={onRegenerate} className="px-3 py-1 rounded-lg border bg-white disabled:opacity-40">
          {infographic ? '🔄 צור מחדש מהסיכום' : '✨ צור אינפוגרפיקה מהסיכום'}
        </button>
      </div>
      {infographic && (
        <p className="text-xs text-gray-500 mb-2">
          "שלח כ-PDF" הופך את האינפוגרפיקה שלמטה לקובץ PDF ופותח את תפריט השיתוף של הטלפון — בוחרים וואטסאפ ואת מי לשלוח אליו. במחשב הקובץ יורד, ומצרפים אותו בוואטסאפ ווב.
        </p>
      )}
      {err && <p className="text-red-700 mb-2">{err}</p>}
      {infographic ? (
        <div className="border rounded-xl bg-slate-50 p-2">
          <FitWidth>
            <InfographicCard meeting={meeting} users={users} infographic={infographic} cardRef={ref} />
          </FitWidth>
        </div>
      ) : (
        <p className="text-xs text-gray-500">אין עדיין אינפוגרפיקה לפגישה הזו.</p>
      )}
    </div>
  );
}
