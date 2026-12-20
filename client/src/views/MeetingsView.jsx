import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { useAppContext } from '../context/AppContext.jsx';
import PageFrame from '../components/PageFrame.jsx';
import { useRecordingActive, openRecorder } from '../lib/activeRecording.js';
import { findRecordingBackup, clearRecordingBackup } from '../lib/recordingBackup.js';
import VoiceSamplesModal from '../components/VoiceSamplesModal.jsx';
import ProjectReviewModal from '../components/ProjectReviewModal.jsx';
import ProjectsManagerModal from '../components/ProjectsManagerModal.jsx';
import { ProjectPill } from '../components/ProjectPicker.jsx';
import { useTaskProjects, uniqueProjects, inProjectFilter } from '../lib/taskProjects.js';

// Only meetings are listed here; a voice note that just makes tasks is never saved as a meeting.
export default function MeetingsView() {
  const { refreshKey, bumpRefresh } = useAppContext();
  // "🔍 הכנה לישיבה על פרויקט" (Haim, 2026-12-19): a project's tasks laid out for the next meeting
  const [allProjects] = useTaskProjects();
  const projects = useMemo(() => uniqueProjects(allProjects), [allProjects]); // each project once
  const [reviewing, setReviewing] = useState(null);
  const [managing, setManaging] = useState(false); // "⚙️ ניהול פרויקטים" (moved here with the Kanban by project gone)
  // "📁 כל הפרויקטים" over the list (Haim, 2026-12-19): only the meetings about one project, or with none
  const [projectFilter, setProjectFilter] = useState('');
  const [meetings, setMeetings] = useState(null);
  const [error, setError] = useState('');
  const movedMsg = useLocation().state?.moved || ''; // a meeting was just moved to another business
  const recActive = useRecordingActive();
  const [voicesOpen, setVoicesOpen] = useState(false);
  // an unfinished recording kept in this browser (left before its summary): always offered here
  const [unfinished, setUnfinished] = useState(null);
  // Read again whenever a recording's upload moves on: the banner used to be read the moment the recorder
  // closed, before the upload finished and the kept copy was cleared, so it stayed on a recording that was
  // already on the server (Haim, 2026-12-12).
  useEffect(() => {
    if (recActive) return;
    const read = () => findRecordingBackup().then(setUnfinished).catch(() => {});
    read();
    window.addEventListener('recording-job', read);
    return () => window.removeEventListener('recording-job', read);
  }, [recActive]);
  const removeUnfinished = async () => {
    if (!window.confirm('להסיר את ההקלטה שלא סוכמה? היא תימחק מהדפדפן ולא יהיה אפשר לשחזר אותה.')) return;
    await clearRecordingBackup(unfinished?.session);
    setUnfinished(null);
  };
  const [q, setQ] = useState('');
  // Recordings the server is still summarizing, or that failed (Haim, 2026-12-12: left the page while the
  // summary was being made and found nothing when back): shown at the top, re-read every 10s while any is
  // working; when one is done the list of meetings is read again.
  const [jobs, setJobs] = useState([]);
  useEffect(() => {
    let alive = true;
    let timer;
    let prevWorking = 0;
    const read = () =>
      api
        .getRecordingJobs()
        .then((list) => {
          if (!alive) return;
          setJobs(list);
          const working = list.filter((j) => j.state !== 'error').length;
          if (working < prevWorking) bumpRefresh?.(); // one finished: it is a meeting now
          prevWorking = working;
          if (working) timer = setTimeout(read, 10000);
        })
        .catch(() => { if (alive) timer = setTimeout(read, 10000); }); // the network: try again, don't stop
    read();
    return () => { alive = false; clearTimeout(timer); };
  }, [refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const failed = jobs.filter((j) => j.state === 'error');
  const [showFailed, setShowFailed] = useState(false);
  // a short Hebrew reason (old jobs still carry Anthropic's English message)
  const failReason = (e) =>
    /credit balance|billing|נגמר הקרדיט/i.test(e || '') ? 'נגמר הקרדיט במפתח Anthropic — אחרי טעינת קרדיט לחצו "נסה שוב"' : e || 'שגיאה לא ידועה';
  const dismiss = (j) => {
    setJobs((list) => list.filter((x) => x.id !== j.id));
    api.dismissRecordingJob(j.id).catch(() => {});
  };
  const dismissAll = () => {
    if (!window.confirm(`להסיר את ${failed.length === 1 ? 'ההודעה' : `כל ${failed.length} ההודעות`} על סיכומים שנכשלו? הפגישות האלה לא יסוכמו.`)) return;
    setJobs((list) => list.filter((x) => x.state !== 'error'));
    api.dismissAllRecordingJobs().catch(() => {});
  };
  // a recording just uploaded (or finished) in this browser: the list is read again at once, so the
  // "⏳ בעיבוד" line shows without a refresh (Haim, 2026-12-12)
  useEffect(() => {
    const seen = new Set();
    const onJob = (e) => {
      const d = e.detail || {};
      if (d.kind !== 'meeting') return;
      const mark = `${d.key}:${d.background ? 'bg' : ''}:${d.state}`;
      if ((d.background || d.state === 'done') && !seen.has(mark)) {
        seen.add(mark);
        bumpRefresh?.();
      }
    };
    window.addEventListener('recording-job', onJob);
    return () => window.removeEventListener('recording-job', onJob);
  }, [bumpRefresh]);
  async function retryJob(j) {
    setJobs((list) => list.map((x) => (x.id === j.id ? { ...x, state: 'running', error: '' } : x)));
    api.retryRecordingJob(j.id).catch(() => {}).finally(() => bumpRefresh?.());
  }

  // search covers the title, the summary and the full transcript (what someone said)
  useEffect(() => {
    const t = setTimeout(() => api.getMeetings(q.trim()).then(setMeetings).catch((e) => setError(e.message)), q ? 300 : 0);
    return () => clearTimeout(t);
  }, [refreshKey, q]);

  // The one-line AI recap under each meeting (Haim, 2026-12-17: "a summary of the summary, so I know
  // which one to open"): the recap's topic. A meeting that has none yet gets it here, one at a time,
  // newest first — the same recap as at the top of the meeting (POST /api/meetings/:id/recap).
  const navigate = useNavigate();
  const tried = useRef(new Set());
  const [making, setMaking] = useState(null);
  useEffect(() => {
    if (!meetings || making) return;
    const next = meetings.find((m) => !m.recap_topic && m.has_text && !tried.current.has(m.id));
    if (!next) return;
    tried.current.add(next.id);
    setMaking(next.id);
    api
      .makeMeetingRecap(next.id)
      .then((r) => setMeetings((list) => list.map((x) => (x.id === next.id ? { ...x, recap_topic: r.recap?.topic || '' } : x))))
      .catch((e) => {
        // any failure (no AI key / credit, the database busy): stop for this visit, don't go on asking
        console.error(e);
        meetings.forEach((m) => tried.current.add(m.id));
      })
      .finally(() => setMaking(null));
  }, [meetings, making]);

  async function remove(m) {
    if (!window.confirm(`למחוק את הפגישה "${m.title || 'ישיבה'}"? משימות שנוצרו ממנה יישארו.`)) return;
    setError('');
    try {
      await api.deleteMeeting(m.id);
      setMeetings((list) => list.filter((x) => x.id !== m.id));
    } catch (e) {
      setError(e.message);
    }
  }

  return (
    <PageFrame
      title="פגישות"
      subtitle="ישיבות שהוקלטו: סיכום, משתתפים ונקודות לביצוע"
      actions={
        <div className="flex flex-wrap gap-2">
        {projects.length > 0 && (
          <select
            value=""
            onChange={(e) => setReviewing(projects.find((p) => p.id === e.target.value) || null)}
            className="px-2 py-2 rounded-lg border border-teal-600 text-teal-700 bg-white text-sm font-medium"
            title="המשימות של פרויקט אחד, מסודרות לסקירה בישיבה הבאה"
          >
            <option value="">🔍 הכנה לישיבה על פרויקט…</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.open} פתוחות{p.overdue ? `, ${p.overdue} באיחור` : ''})
              </option>
            ))}
          </select>
        )}
        <button onClick={() => setManaging(true)} className="px-3 py-2 rounded-lg border border-teal-600 text-teal-700 hover:bg-teal-50 text-sm font-medium" title="הוספה, שינוי שם, צבע, ארכיון וייבוא מהלוח במאנדיי">
          ⚙️ ניהול פרויקטים
        </button>
        <button onClick={() => setVoicesOpen(true)} className="px-3 py-2 rounded-lg border border-teal-600 text-teal-700 hover:bg-teal-50 text-sm font-medium" title="דגימת קול לכל משתתף — כדי לזהות מי מדבר בפגישות">
          🗣️ זיהוי קולות
        </button>
        <button
          onClick={() => openRecorder('meeting')}
          disabled={recActive}
          title={recActive ? 'יש הקלטה פעילה — המשיכו אותה מהכפתור "חזרה להקלטה"' : undefined}
          className="px-3 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-red-600"
        >
          {recActive ? '● הקלטה פעילה…' : '🎙 הקלטת פגישה חדשה'}
        </button>
        </div>
      }
    >
      {/* At the top (Haim, 2026-12-19): pick / filter by one project, next to the search — which also
          finds a project by its name. Each project once in the list. */}
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <select
          value={projectFilter}
          onChange={(e) => setProjectFilter(e.target.value)}
          className={`border rounded-lg px-2 py-2 text-sm max-w-[16rem] ${projectFilter ? 'bg-teal-100 border-teal-300' : 'bg-white'}`}
          title="רק הפגישות ששויכו לפרויקט מסוים"
        >
          <option value="">📁 כל הפרויקטים</option>
          <option value="none">ללא פרויקט</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} ({(meetings || []).filter((m) => inProjectFilter(p.id, m.project_id)).length})
            </option>
          ))}
        </select>
        {projectFilter && (
          <button type="button" onClick={() => setProjectFilter('')} className="px-2 py-1.5 rounded-lg text-sm text-gray-500 hover:bg-gray-100">
            ✕ ניקוי
          </button>
        )}
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="חיפוש בפגישות: שם פרויקט, כותרת, סיכום, או משהו שנאמר בתמלול"
          className="flex-1 min-w-[12rem] border rounded-lg px-3 py-2 text-sm"
        />
      </div>
      {unfinished && !recActive && (
        <div className="mb-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 flex flex-wrap items-center justify-between gap-2">
          <span>⚠️ יש הקלטה שלא סוכמה ({new Date(unfinished.at).toLocaleString('he-IL')}).</span>
          <div className="flex gap-2">
            <button onClick={() => openRecorder('meeting', { restore: true })} className="px-3 py-1.5 rounded bg-amber-600 hover:bg-amber-500 text-white">שחזר וסכם</button>
            <button onClick={removeUnfinished} className="px-3 py-1.5 rounded border border-amber-400 hover:bg-amber-100">🗑 הסר</button>
          </div>
        </div>
      )}
      {jobs.filter((j) => j.state !== 'error').map((j) => (
        <div key={j.id} className="mb-2 rounded-lg border border-teal-200 bg-teal-50 text-teal-900 p-3 text-sm">
          <div className="font-medium">
            ⏳ הפגישה בעיבוד — השרת מתמלל ומסכם: {j.title || 'ישיבה'} · {new Date(j.created_at).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' })}
          </div>
          <div className="text-xs mt-0.5">אפשר לצאת מהדף. הפגישה תופיע ברשימה כשתהיה מוכנה (בפגישה ארוכה זה יכול לקחת כמה דקות).</div>
        </div>
      ))}
      {failed.length > 0 && (
        <div className="mb-3 rounded-lg border border-red-300 bg-red-50 text-red-900 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 p-3">
            <button onClick={() => setShowFailed((v) => !v)} className="font-medium text-right">
              ⚠️ {failed.length === 1 ? 'סיכום אחד נכשל' : `${failed.length} סיכומים נכשלו`} {showFailed ? '▴' : '▾'}
            </button>
            <div className="flex gap-2">
              {failed.length > 1 && (
                <button onClick={() => failed.forEach(retryJob)} className="px-2.5 py-1 rounded bg-red-600 hover:bg-red-500 text-white">נסה שוב את כולם</button>
              )}
              <button onClick={dismissAll} className="px-2.5 py-1 rounded border border-red-300 hover:bg-red-100">🗑 הסר את כולם</button>
            </div>
          </div>
          {showFailed && (
            <div className="border-t border-red-200 divide-y divide-red-100">
              {failed.map((j) => (
                <div key={j.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <div className="min-w-0">
                    <div>{j.title || 'ישיבה'} · {new Date(j.created_at).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' })}</div>
                    <div className="text-xs text-red-700">{failReason(j.error)}</div>
                  </div>
                  <div className="flex gap-2">
                    <button onClick={() => retryJob(j)} className="px-2.5 py-1 rounded bg-red-600 hover:bg-red-500 text-white">נסה שוב</button>
                    <button onClick={() => dismiss(j)} className="px-2 py-1 rounded border border-red-300 hover:bg-red-100" title="הסר" aria-label="הסר">✕</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {movedMsg && <div className="text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded p-2 mb-2">{movedMsg}</div>}
      {error && <div className="text-sm text-red-700 mb-2">{error}</div>}
      {projectFilter && meetings?.length > 0 && !meetings.some((m) => inProjectFilter(projectFilter, m.project_id)) && (
        <p className="text-sm text-gray-500 p-4">אין פגישות ששויכו לפרויקט הזה. משייכים פגישה בשדה "פרויקט" בדף הפגישה.</p>
      )}
      {meetings && !meetings.length && (
        <p className="text-sm text-gray-500 p-4">{q.trim() ? 'לא נמצאה פגישה עם הטקסט הזה.' : 'עוד אין פגישות. הקליטו ישיבה וסמנו אותה כ"ישיבה".'}</p>
      )}
      <div className="divide-y">
        {(meetings || [])
          .filter((m) => inProjectFilter(projectFilter, m.project_id))
          .map((m) => (
          <div key={m.id} className="flex items-center hover:bg-gray-50">
          <Link to={`/meetings/${m.id}${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`} className="flex-1 flex flex-wrap items-center justify-between gap-2 px-2 py-3 min-w-0">
            <div>
              <div className="font-medium text-gray-800">
                {m.is_private && <span title="פגישה חסויה — רק המשתתפים רואים אותה">🔒 </span>}
                {m.title || 'ישיבה'}
                {m.project_name && <ProjectPill name={m.project_name} color={m.project_color} className="mr-2 align-middle" />}
              </div>
              <div className="text-xs text-gray-500">
                {new Date(m.held_at || m.created_at).toLocaleString('he-IL', { dateStyle: 'medium', timeStyle: 'short' })} · {m.participants} משתתפים
              </div>
              {m.recap_topic ? (
                <div className="text-sm text-gray-700 mt-1 max-w-2xl">✨ {m.recap_topic}</div>
              ) : making === m.id ? (
                <div className="text-xs text-violet-700 mt-1 animate-pulse">✨ מכין תקציר…</div>
              ) : null}
              {m.snippet && <div className="text-xs text-gray-600 mt-1 max-w-xl">…{m.snippet}…</div>}
            </div>
            <div className="text-xs text-gray-600 flex flex-wrap items-center gap-3">
              {/* where the meeting's tasks stand ("📋 מעקב משימות" in the meeting) */}
              {m.tasks > 0 ? (
                // straight to the meeting's tasks ("📋 מעקב משימות")
                <span
                  role="link"
                  tabIndex={0}
                  onClick={(e) => { e.preventDefault(); e.stopPropagation(); navigate(`/meetings/${m.id}?tab=tasks`); }}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); navigate(`/meetings/${m.id}?tab=tasks`); } }}
                  className="flex items-center gap-1.5 px-2 py-1 rounded-md border border-teal-200 bg-teal-50 hover:bg-teal-100 text-teal-900 cursor-pointer"
                  title={`${m.tasks_done} מתוך ${m.tasks} משימות בוצעו${m.tasks_overdue ? ` · ${m.tasks_overdue} באיחור` : ''} — לחיצה פותחת את מעקב המשימות`}
                >
                  <span>📋</span>
                  <span className="w-16 h-2 bg-gray-200 rounded-full overflow-hidden flex">
                    <span className="h-full bg-emerald-500" style={{ width: `${(m.tasks_done / m.tasks) * 100}%` }} />
                    {m.tasks_overdue > 0 && <span className="h-full bg-red-400" style={{ width: `${(m.tasks_overdue / m.tasks) * 100}%` }} />}
                  </span>
                  <span className={m.tasks_done === m.tasks ? 'text-emerald-700 font-medium' : ''}>
                    {m.tasks_done}/{m.tasks} בוצעו
                  </span>
                  {m.tasks_overdue > 0 && <span className="text-red-700">· {m.tasks_overdue} באיחור</span>}
                  <span className="text-teal-700">←</span>
                </span>
              ) : (
                <span>{m.items ? `${m.items} נקודות, עוד לא נוצרו משימות` : 'אין משימות'}</span>
              )}
              <span className={m.summary_sent_at ? 'text-emerald-700' : 'text-gray-400'}>{m.summary_sent_at ? '✓ נשלח בוואטסאפ' : 'לא נשלח'}</span>
            </div>
          </Link>
          <button
            type="button"
            title="מחק פגישה"
            aria-label="מחק פגישה"
            onClick={() => remove(m)}
            className="px-3 py-2 text-lg text-gray-400 hover:text-red-600"
          >
            🗑
          </button>
          </div>
        ))}
      </div>
      {voicesOpen && <VoiceSamplesModal onClose={() => setVoicesOpen(false)} />}
      {managing && <ProjectsManagerModal onClose={() => setManaging(false)} />}
      {reviewing && <ProjectReviewModal project={reviewing} onClose={() => setReviewing(null)} />}
    </PageFrame>
  );
}
