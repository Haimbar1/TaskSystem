import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import { useAppContext } from '../context/AppContext.jsx';
import PageFrame from '../components/PageFrame.jsx';
import TranscriptPanel from '../components/TranscriptPanel.jsx';
import ActionItemsEditor from '../components/ActionItemsEditor.jsx';
import MeetingInfographic, { infographicPdfBase64 } from '../components/MeetingInfographic.jsx';
import MoveMeetingDialog from '../components/MoveMeetingDialog.jsx';
import MeetingTasksTracker from '../components/MeetingTasksTracker.jsx';
import MeetingRecap from '../components/MeetingRecap.jsx';
import TaskFormModal from '../components/TaskFormModal.jsx';
import ProjectPicker, { ProjectPill } from '../components/ProjectPicker.jsx';
import ProjectReviewModal from '../components/ProjectReviewModal.jsx';
import { useTaskProjects } from '../lib/taskProjects.js';
import VoiceInput, { appendSpoken } from '../components/VoiceInput.jsx';
import { useRecordingActive, openRecorder } from '../lib/activeRecording.js';

const toDate = (v) => (v ? String(v).slice(0, 10) : null);
// a moment ↔ the "YYYY-MM-DDTHH:mm" of a datetime-local field, in the local time zone
const toLocalInput = (v) => {
  if (!v) return '';
  const d = new Date(v);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

export default function MeetingDetailView() {
  const { id } = useParams();
  const [sp, setSp] = useSearchParams();
  // two tabs (Haim, 2026-12-17): the meeting itself, and "📋 מעקב משימות" — where its tasks stand
  const tab = sp.get('tab') === 'tasks' ? 'tasks' : 'details';
  const setTab = (t) => setSp((prev) => { const n = new URLSearchParams(prev); if (t === 'tasks') n.set('tab', 'tasks'); else n.delete('tab'); return n; }, { replace: true });
  const [taskById, setTaskById] = useState({}); // the meeting's tasks, for the links on its points
  const [openTask, setOpenTask] = useState(null);
  const [taskCount, setTaskCount] = useState(null); // { done, total } from the tracking tab
  const found = sp.get('q') || ''; // arrived from a search: the transcript opens with the words marked
  const navigate = useNavigate();
  const { bumpRefresh, user, statuses, refreshKey } = useAppContext();
  const [moveOpen, setMoveOpen] = useState(false);
  const [projects] = useTaskProjects();
  const [reviewProject, setReviewProject] = useState(false);
  const recActive = useRecordingActive();
  const [m, setM] = useState(null);
  const [users, setUsers] = useState([]);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // 'idle' | 'dirty' (edited, not yet sent) | 'saving' | 'saved' | 'error': edits are saved by themselves a moment
  // after the last keystroke, and this shows where it stands (Haim, 2026-12-05: "no sign that it was saved")
  const [saveState, setSaveState] = useState('idle');
  const [savedAt, setSavedAt] = useState(null);
  const latest = useRef(null);

  const load = (data) => setM({ ...data, items: data.items.map((i) => ({ ...i, due_date: toDate(i.due_date) })) });
  useEffect(() => {
    api.getMeeting(id).then(load).catch((e) => setError(e.message));
    api.getUsers().then(setUsers).catch(() => {});
  }, [id]);
  // how far the meeting's tasks got, for the recap and the tab's label (before the tab is opened)
  useEffect(() => {
    if (!statuses.length) return;
    api
      .getTasks({ meeting: id, archived: 'include' })
      .then((list) => {
        setTaskCount({ done: list.filter((t) => statuses.find((s) => s.key === t.status)?.is_final).length, total: list.length });
        setTaskById(Object.fromEntries(list.map((t) => [t.id, t])));
      })
      .catch(() => {});
  }, [id, statuses, refreshKey]);

  latest.current = m;
  const payload = (x) => ({ title: x.title, summary: x.summary, participants: x.participants, items: x.items, started_at: x.started_at || null, project_id: x.project_id || null, is_private: !!x.is_private });
  // Saves without reloading the screen from the answer, so what is being typed is never replaced.
  useEffect(() => {
    if (saveState !== 'dirty') return undefined;
    const t = setTimeout(async () => {
      const sent = latest.current;
      setSaveState('saving');
      try {
        await api.updateMeeting(id, payload(sent));
        setSavedAt(new Date());
        setSaveState(latest.current === sent ? 'saved' : 'dirty'); // edited again meanwhile: once more
      } catch (e) {
        setError(`השמירה האוטומטית נכשלה: ${e.message}`);
        setSaveState('error');
      }
    }, 1200);
    return () => clearTimeout(t);
  }, [saveState, m, id]); // eslint-disable-line react-hooks/exhaustive-deps
  // leaving with something not yet sent: warn (closing the tab) or send it (moving to another page)
  const pending_ = useRef(false);
  pending_.current = saveState === 'dirty' || saveState === 'error';
  useEffect(() => {
    const warn = (e) => pending_.current && (e.preventDefault(), (e.returnValue = ''));
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
      if (pending_.current && latest.current) api.updateMeeting(id, payload(latest.current)).catch(() => {});
    };
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function run(fn, okMsg) {
    setBusy(true);
    setError('');
    setMsg('');
    try {
      await fn();
      if (okMsg) setMsg(okMsg);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const save = async () => {
    load(await api.updateMeeting(id, payload(m)));
    setSavedAt(new Date());
    setSaveState('saved');
  };
  const set = (patch) => {
    setM({ ...m, ...patch });
    // the transcript layout is saved by the server itself, not an edit of the person
    if (Object.keys(patch).some((k) => k !== 'transcript_formatted')) setSaveState('dirty');
  };
  const togglePerson = (u) =>
    set({
      participants: m.participants.some((p) => p.user_id === u.id)
        ? m.participants.filter((p) => p.user_id !== u.id)
        : [...m.participants, { user_id: u.id, name: u.name, phone: '' }],
    });

  if (error && !m)
    return (
      <div className="p-4 text-red-700 space-y-3">
        <div>{error}</div>
        <button onClick={() => navigate('/meetings')} className="px-3 py-2 rounded-lg border border-teal-600 text-teal-700 hover:bg-teal-50 text-sm">→ חזרה לכל הפגישות</button>
      </div>
    );
  if (!m) return null;
  const guests = m.participants.filter((p) => !p.user_id);
  const pending = m.items.filter((i) => !i.task_id && !i.skip && i.title.trim());
  const tasksMade = m.items.filter((i) => i.task_id).length;

  // the unchecked points stay in the meeting but don't become tasks (saving gives them new ids: matched by title)
  const createTasks = () =>
    run(async () => {
      const skipped = new Set(m.items.filter((i) => i.skip).map((i) => i.title.trim()));
      await save();
      const cur = await api.getMeeting(id);
      const r = await api.createTasksFromItems({ meeting_id: id, items: cur.items.filter((i) => !i.task_id && !skipped.has(i.title.trim())) });
      bumpRefresh();
      load(await api.getMeeting(id));
      setMsg(`נוצרו ${r.created} משימות${r.failed.length ? `, ${r.failed.length} נכשלו` : ''} · המעקב אחריהן בלשונית "📋 מעקב משימות"`);
    });

  return (
    <PageFrame
      title={
        <span className="flex flex-wrap items-center gap-2">
          {/* the meeting's project, at the very top (Haim, 2026-12-19) */}
          {m.project_id && (m.project_name || projects.find((p) => p.id === m.project_id)?.name) && (
            <ProjectPill
              name={projects.find((p) => p.id === m.project_id)?.name || m.project_name}
              color={projects.find((p) => p.id === m.project_id)?.color || m.project_color}
              className="text-sm"
            />
          )}
          <span>{m.title || 'ישיבה'}</span>
          {m.is_private && (
            <span className="text-xs px-2 py-0.5 rounded-full border border-amber-300 bg-amber-50 text-amber-800 whitespace-nowrap" title="רק המשתתפים רואים את הפגישה הזאת">
              🔒 חסויה
            </span>
          )}
        </span>
      }
      subtitle={`${new Date(m.started_at || m.created_at).toLocaleString('he-IL', { dateStyle: 'medium', timeStyle: 'short' })}${m.created_by_name ? ` · ${m.created_by_name}` : ''}`}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {/* a clear way out of a meeting, and a new recording from here (Haim, 2026-12-12) */}
          <button onClick={() => navigate('/meetings')} className="px-3 py-2 rounded-lg border border-teal-600 text-teal-700 hover:bg-teal-50 text-sm font-medium">
            → חזרה לכל הפגישות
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
      <div className={`space-y-5 ${tab === 'tasks' ? '' : 'max-w-3xl'}`}>
        {/* fixed to the screen (not sticky: the page frame clips overflow), so it is seen wherever the page is scrolled */}
        <div className="fixed bottom-4 left-4 z-40">
          <span
            className={`text-sm rounded-full px-4 py-2 border bg-white shadow-lg ${
              saveState === 'error' ? 'text-red-700 border-red-300' : saveState === 'saved' ? 'text-emerald-700 border-emerald-300' : 'text-gray-600'
            }`}
          >
            {saveState === 'dirty' && '● יש שינויים, נשמר עוד רגע…'}
            {saveState === 'saving' && '⏳ שומר…'}
            {saveState === 'saved' && `✓ נשמר${savedAt ? ` ${savedAt.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}` : ''}`}
            {saveState === 'error' && (
              <>
                ⚠ לא נשמר <button type="button" onClick={() => { setError(''); setSaveState('dirty'); }} className="underline mr-1">נסה שוב</button>
              </>
            )}
            {saveState === 'idle' && (savedAt ? '✓ נשמר' : 'השינויים נשמרים אוטומטית')}
          </span>
        </div>
        {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded p-2">{error}</div>}
        {msg && <div className="text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded p-2">{msg}</div>}

        <MeetingRecap key={m.id} meeting={m} taskCount={taskCount} onOpenTasks={() => setTab('tasks')} />

        <div className="flex gap-1 border-b" role="tablist">
          {[
            ['details', '📝 הפגישה'],
            ['tasks', `📋 מעקב משימות${(taskCount?.total ?? tasksMade) ? ` (${taskCount ? `${taskCount.done}/${taskCount.total}` : tasksMade})` : ''}`],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
              className={`px-4 py-2 -mb-px text-sm font-medium border-b-2 ${
                tab === key ? 'border-teal-600 text-teal-800' : 'border-transparent text-gray-500 hover:text-gray-800'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === 'tasks' ? (
          <MeetingTasksTracker
            meetingId={id}
            meetingTitle={m.title}
            items={m.items}
            users={users}
            onCount={(done, total) => setTaskCount({ done, total })}
            onGoToItems={() => {
              setTab('details');
              setTimeout(() => document.getElementById('meeting-items')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
            }}
          />
        ) : (
        <>

        <label className="block text-sm">
          <span className="text-gray-700">כותרת</span>
          <div className="mt-1 flex gap-2 items-center">
            <input value={m.title} onChange={(e) => set({ title: e.target.value })} className="w-full border rounded px-2 py-1.5" />
            <VoiceInput onText={(t) => set({ title: appendSpoken(m.title, t) })} />
          </div>
        </label>
        {/* when the meeting took place: the recording's start; older meetings show when they were summarized
            until a time is set here (Haim, 2026-12-15) */}
        <label className="block text-sm">
          <span className="text-gray-700">מועד הישיבה</span>
          <div className="mt-1 flex flex-wrap gap-2 items-center">
            <input
              type="datetime-local"
              value={toLocalInput(m.started_at || m.created_at)}
              onChange={(e) => e.target.value && set({ started_at: new Date(e.target.value).toISOString() })}
              className="border rounded px-2 py-1.5"
            />
            {!m.started_at && <span className="text-xs text-amber-700">זו שעת התמלול — אפשר לתקן לשעה שבה הישיבה התחילה</span>}
          </div>
        </label>
        {/* the project the meeting is about (Haim, 2026-12-19): its tasks are created in that project */}
        <div className="block text-sm">
          <span className="text-gray-700">פרויקט</span>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <ProjectPicker
              value={m.project_id || null}
              onChange={(id) => set({ project_id: id })}
              currentName={m.project_name || ''}
              className="max-w-sm flex-1"
            />
            {m.project_id && (
              <button type="button" onClick={() => setReviewProject(true)} className="px-2 py-1.5 rounded border border-teal-600 text-teal-700 hover:bg-teal-50 text-xs">
                🔍 סקירת הפרויקט
              </button>
            )}
          </div>
          <span className="text-xs text-gray-500">משימות שייווצרו מהישיבה ישויכו לפרויקט הזה</span>
        </div>
        {/* "🔒 פגישה חסויה" (Haim, 2026-12-20): only the participants (and whoever recorded it) see the meeting */}
        <label className="flex items-start gap-2 text-sm cursor-pointer">
          <input type="checkbox" checked={!!m.is_private} onChange={(e) => set({ is_private: e.target.checked })} className="mt-1" />
          <span>
            🔒 <b>פגישה חסויה — רק המשתתפים יראו אותה</b>
            <span className="block text-xs text-gray-500">
              מי שלא ברשימת המשתתפים (וגם לא הקליט את הפגישה) לא יראה אותה ברשימת הפגישות, ולא את הסיכום והתמלול. המשימות שנוצרו ממנה יופיעו כרגיל.
            </span>
          </span>
        </label>
        <label className="block text-sm">
          <span className="text-gray-700">סיכום</span> <VoiceInput onText={(t) => set({ summary: appendSpoken(m.summary, t) })} />
          <textarea value={m.summary} onChange={(e) => set({ summary: e.target.value })} rows={16} className="mt-1 w-full border rounded px-2 py-1.5" />
        </label>

        <MeetingInfographic
          meeting={m}
          users={users}
          infographic={m.infographic}
          busy={busy}
          onRegenerate={() =>
            run(async () => {
              await save();
              const r = await api.makeMeetingInfographic(id);
              setM((prev) => ({ ...prev, infographic: r.infographic }));
            }, 'האינפוגרפיקה עודכנה')
          }
        />

        <div className="text-sm">
          <div className="text-gray-700 mb-1">משתתפים</div>
          <div className="border rounded p-2 grid grid-cols-2 sm:grid-cols-3 gap-1">
            {users.map((u) => (
              <label key={u.id} className="flex items-center gap-1.5">
                <input type="checkbox" checked={m.participants.some((p) => p.user_id === u.id)} onChange={() => togglePerson(u)} />
                <span>{u.name}</span>
                {!u.phone && <span className="text-xs text-amber-600">אין טלפון</span>}
              </label>
            ))}
          </div>
          {guests.map((g, i) => (
            <div key={i} className="flex gap-1 mt-1">
              <input value={g.name} placeholder="שם" onChange={(e) => set({ participants: m.participants.map((p) => (p === g ? { ...p, name: e.target.value } : p)) })} className="flex-1 border rounded px-2 py-1 text-sm" />
              <input value={g.phone || ''} placeholder="טלפון" dir="ltr" onChange={(e) => set({ participants: m.participants.map((p) => (p === g ? { ...p, phone: e.target.value } : p)) })} className={`w-36 border rounded px-2 py-1 text-sm ${g.phone ? '' : 'border-amber-400 bg-amber-50'}`} />
              <button onClick={() => set({ participants: m.participants.filter((p) => p !== g) })} className="text-gray-400 hover:text-red-600 px-1">✕</button>
            </div>
          ))}
          <button onClick={() => set({ participants: [...m.participants, { user_id: null, name: '', phone: '' }] })} className="text-sm text-teal-700 hover:underline mt-1">+ אורח מחוץ למערכת</button>
        </div>

        {m.items.length === 0 ? (
          <button
            type="button"
            onClick={() => set({ items: [{ title: '', description: '', assignee_user_id: null, due_date: null }] })}
            className="text-sm text-teal-700 hover:underline"
          >
            + הוסף משימה מהישיבה (לא זוהו משימות בהקלטה)
          </button>
        ) : (
          <div className="text-sm" id="meeting-items">
            <div className="text-gray-700 mb-1">נקודות לביצוע ומעקב</div>
            {pending.length > 0 && (
              <div className="mb-2 rounded-lg border border-emerald-300 bg-emerald-50 p-3">
                <div className="font-medium text-emerald-900">זוהו {pending.length} משימות בישיבה. ליצור אותן?</div>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button disabled={busy} onClick={createTasks} className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-sm font-medium">
                    כן, צור משימות
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => run(async () => { set({ items: m.items.filter((i) => i.task_id) }); await api.updateMeeting(id, { title: m.title, summary: m.summary, participants: m.participants, items: m.items.filter((i) => i.task_id) }); load(await api.getMeeting(id)); })}
                    className="px-3 py-1.5 rounded-lg border bg-white text-sm"
                  >
                    לא, בלי משימות
                  </button>
                </div>
                <p className="text-xs text-gray-500 mt-1">אפשר גם לערוך למטה, או לבטל סימון בנקודות שלא צריך.</p>
              </div>
            )}
            <p className="text-xs text-gray-500 mb-2">שדות צהובים לא זוהו בהקלטה. אפשר להשלים כאן לפני יצירת המשימות.</p>
            <ActionItemsEditor
              items={m.items}
              users={users}
              onChange={(items) => set({ items })}
              disabled={busy}
              tasks={taskById}
              onOpenTask={(taskId) =>
                taskById[taskId]
                  ? setOpenTask(taskById[taskId])
                  : api.getTasks({ id: taskId }).then((rows) => (rows[0] ? setOpenTask(rows[0]) : setError('המשימה לא נמצאה — אולי נמחקה'))).catch((e) => setError(e.message))
              }
            />
          </div>
        )}

        <div className="flex flex-wrap gap-2 pt-2 border-t">
          <button disabled={busy} onClick={() => run(save, 'נשמר')} className="px-4 py-2 rounded-lg border text-sm">שמור</button>
          <button
            disabled={busy || !pending.length}
            onClick={createTasks}
            className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-sm font-medium"
          >
            צור {pending.length} משימות
          </button>
          <button
            disabled={busy || !m.participants.length}
            onClick={() =>
              run(async () => {
                await save();
                // the infographic goes with it as a PDF (Haim, 2026-12-12), drawn here in the browser
                const pdf = m.infographic ? await infographicPdfBase64({ meeting: m, users, infographic: m.infographic }) : null;
                const r = await api.sendMeetingSummary(id, pdf ? { pdf, pdf_name: `${m.title || 'ישיבה'} - סיכום` } : {});
                load(await api.getMeeting(id));
                if (r.error) throw new Error(r.error);
                if (r.held) return setMsg(`מחוץ לשעות השליחה. אפשר לשלוח ${r.sendAt}`);
                const ok = r.results.filter((x) => x.ok).map((x) => x.name);
                const bad = r.results.filter((x) => !x.ok);
                const pdfBad = r.results.filter((x) => x.ok && x.pdfError);
                const pdfLine = r.pdfError
                  ? ` · ⚠️ ${r.pdfError}`
                  : r.pdfMode === 'header'
                    ? ' · 📄 האינפוגרפיקה צורפה כ-PDF'
                    : r.pdfMode === 'separate'
                      ? ` · 📄 האינפוגרפיקה נשלחה כ-PDF בהודעה נפרדת${pdfBad.length ? ` (לא נשלחה ל: ${pdfBad.map((x) => x.name).join(', ')})` : ''} — מגיעה רק למי שכתב למספר העסק ב-24 השעות האחרונות`
                      : '';
                setMsg(`נשלח ל: ${ok.join(', ') || '—'}${bad.length ? ` · לא נשלח: ${bad.map((x) => `${x.name} (${x.error})`).join(', ')}` : ''}${pdfLine}`);
              })
            }
            className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-600 disabled:opacity-40 text-white text-sm font-medium"
          >
            {m.summary_sent_at ? 'שלח שוב בוואטסאפ' : 'שלח סיכום בוואטסאפ'}
          </button>
          {!user?.is_embed && (
            <button
              disabled={busy}
              onClick={() => run(async () => { await save(); setMoveOpen(true); })}
              className="px-4 py-2 rounded-lg border border-teal-600 text-teal-700 hover:bg-teal-50 text-sm mr-auto"
            >
              העבר לעסק אחר
            </button>
          )}
          <button
            disabled={busy}
            onClick={() => window.confirm('למחוק את הפגישה כולה (סיכום, משתתפים ותמלול)? משימות שנוצרו ממנה יישארו.') && run(async () => { await api.deleteMeeting(id); navigate('/meetings'); })}
            className={`px-4 py-2 rounded-lg text-sm text-red-600 hover:bg-red-50 ${user?.is_embed ? 'mr-auto' : ''}`}
          >
            מחק את הפגישה
          </button>
        </div>

        {reviewProject && m.project_id && (
          <ProjectReviewModal
            project={projects.find((p) => p.id === m.project_id) || { id: m.project_id, name: m.project_name || 'פרויקט', color: m.project_color }}
            onClose={() => setReviewProject(false)}
          />
        )}
        {openTask && (
          <TaskFormModal
            task={openTask}
            onClose={() => setOpenTask(null)}
            onSaved={() => bumpRefresh()}
            onDeleted={() => { bumpRefresh(); api.getMeeting(id).then(load).catch(() => {}); }}
          />
        )}

        {moveOpen && (
          <MoveMeetingDialog
            meeting={m}
            users={users}
            onClose={() => setMoveOpen(false)}
            onMoved={(r) => {
              pending_.current = false;
              setSaveState('idle');
              navigate('/meetings', { state: { moved: `הפגישה "${m.title || 'ישיבה'}" הועברה לעסק ${r.tenant_name}. היא מופיעה עכשיו בפגישות של העסק הזה.` } });
            }}
          />
        )}

        <TranscriptPanel meeting={m} initialQuery={found} onFormatted={(f) => setM((prev) => ({ ...prev, transcript_formatted: f }))} setMsg={setMsg} />
        </>
        )}
      </div>
    </PageFrame>
  );
}
