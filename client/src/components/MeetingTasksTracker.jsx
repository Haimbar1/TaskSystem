import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { EMPTY_FILTERS } from '../taskFilters.js';
import { api } from '../api.js';
import { STATUS_COLOR_OPTIONS } from '../constants.js';
import { useAppContext } from '../context/AppContext.jsx';
import { isOverdue } from '../utils.js';
import KanbanCard from './KanbanCard.jsx';
import TaskFormModal from './TaskFormModal.jsx';

// "📋 מעקב משימות" of a meeting (Haim, 2026-12-17: follow up a meeting's tasks, ready for the next
// meeting): how far along they are, and a small Kanban of just these tasks by status — drag a card
// to change its status, double click opens it. Archived ones are counted and shown in their status.
// `items`: the meeting's points; the ones not yet made into tasks are listed under the board.
// `onCount(done, total)`: for the tab's label. `onTasks(list)`: every time the tasks change here (a card
// moved, a task saved), so the meeting page's copy — the status next to each point, the task a point
// opens — is never left behind (Haim, 2026-12-21: moved to בביצוע, and back on the meeting it read חדש).
export default function MeetingTasksTracker({ meetingId, meetingTitle, items, users, onGoToItems, onCount, onTasks }) {
  const { statuses, refreshKey, setFilters } = useAppContext();
  const navigate = useNavigate();
  // the big Kanban, showing only this meeting's tasks ("🗓 סינון לפי פגישה…" box in the search bar)
  const openInKanban = (path = '/kanban/status') => {
    setFilters({ ...EMPTY_FILTERS, meetingId: meetingId });
    navigate(path);
  };
  const [tasks, setTasks] = useState(null);
  const [error, setError] = useState('');
  const [savingIds, setSavingIds] = useState([]);
  const [editing, setEditing] = useState(null);
  const [markedId, setMarkedId] = useState(null);
  const [copied, setCopied] = useState(false);

  // when each card was last moved here: a reload asked for before that answers with the old status,
  // and must not put the card back in its old column
  const movedAt = useRef({});
  useEffect(() => {
    const asked = Date.now();
    api
      .getTasks({ meeting: meetingId, archived: 'include', sort: 'due_date', dir: 'asc' })
      .then((fresh) =>
        setTasks((prev) =>
          fresh.map((t) => ((movedAt.current[t.id] || 0) >= asked ? prev?.find((x) => x.id === t.id) || t : t))
        )
      )
      .catch((e) => setError(e.message));
  }, [meetingId, refreshKey]);

  const isFinal = (t) => !!statuses.find((s) => s.key === t.status)?.is_final;
  const list = tasks || [];
  const done = list.filter(isFinal).length;
  const overdue = list.filter((t) => isOverdue(t, statuses)).length;
  const open = list.length - done;
  const noOne = list.filter((t) => !isFinal(t) && !(t.assignees || []).length).length;
  const pct = list.length ? Math.round((done / list.length) * 100) : 0;
  useEffect(() => {
    if (!tasks) return;
    onCount?.(done, list.length);
    onTasks?.(tasks);
  }, [tasks, done]); // eslint-disable-line react-hooks/exhaustive-deps

  async function move(taskId, status) {
    const before = list.find((t) => String(t.id) === String(taskId));
    if (!before || before.status === status) return;
    movedAt.current[before.id] = Date.now();
    setTasks((prev) => prev.map((t) => (t.id === before.id ? { ...t, status } : t)));
    setSavingIds((ids) => [...ids, before.id]);
    try {
      // an archived task moved back to an open status comes out of the archive (as in the big Kanban)
      const reopen = before.archived_at && !statuses.find((s) => s.key === status)?.is_final;
      const updated = await api.updateTask(before.id, reopen ? { status, archived: false } : { status });
      setTasks((prev) => prev.map((t) => (t.id === before.id ? updated : t)));
    } catch (e) {
      setTasks((prev) => prev.map((t) => (t.id === before.id ? before : t)));
      alert('העברת המשימה נכשלה — היא הוחזרה למקומה');
    } finally {
      setSavingIds((ids) => ids.filter((id) => id !== before.id));
    }
  }

  // A short status of every task, to paste into the next meeting's agenda or a WhatsApp group.
  function copyStatus() {
    const name = (t) => (t.assignees || []).map((a) => a.name).join(', ');
    const due = (t) => (t.due_date ? ` · יעד ${new Date(String(t.due_date).slice(0, 10)).toLocaleDateString('he-IL')}` : '');
    const lines = statuses
      .map((s) => {
        const of = list.filter((t) => t.status === s.key);
        if (!of.length) return null;
        return [`*${s.label}* (${of.length})`, ...of.map((t) => `${isFinal(t) ? '✅' : isOverdue(t, statuses) ? '🔴' : '▫️'} ${t.title}${name(t) ? ` — ${name(t)}` : ''}${due(t)}`)].join('\n');
      })
      .filter(Boolean);
    const text = [`📋 מעקב משימות — ${meetingTitle || 'ישיבה'}`, `בוצעו ${done} מתוך ${list.length}${overdue ? ` · ${overdue} באיחור` : ''}`, '', ...lines].join('\n');
    navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  const notYet = (items || []).filter((i) => !i.task_id && i.title?.trim());
  if (error) return <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded p-2">{error}</div>;
  if (!tasks) return <div className="text-sm text-gray-500 p-4">טוען את המשימות…</div>;

  return (
    <div className="space-y-4">
      {list.length === 0 ? (
        <div className="rounded-xl border border-dashed p-6 text-center text-sm text-gray-600">
          עוד לא נוצרו משימות מהפגישה הזו.
          {notYet.length > 0 && (
            <>
              {' '}יש {notYet.length} נקודות לביצוע שמחכות —{' '}
              <button type="button" onClick={onGoToItems} className="text-teal-700 underline font-medium">
                ליצירת המשימות
              </button>
            </>
          )}
        </div>
      ) : (
        <>
          {/* where the meeting's tasks stand, at a glance */}
          <div className="rounded-xl border bg-gradient-to-l from-teal-50 to-white p-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <div className="text-3xl font-bold text-gray-900">
                  {pct}% <span className="text-base font-medium text-gray-600">בוצעו</span>
                </div>
                <div className="text-sm text-gray-600 mt-0.5">
                  {done} מתוך {list.length} משימות הסתיימו
                </div>
              </div>
              <div className="flex flex-wrap gap-2 text-sm">
                <span className="px-3 py-1 rounded-full bg-emerald-100 text-emerald-800 font-medium">✅ {done} בוצעו</span>
                <span className="px-3 py-1 rounded-full bg-sky-100 text-sky-800 font-medium">⏳ {open} פתוחות</span>
                {overdue > 0 && <span className="px-3 py-1 rounded-full bg-red-100 text-red-800 font-medium">🔴 {overdue} באיחור</span>}
                <button
                  type="button"
                  onClick={copyStatus}
                  title="מעתיק רשימה קצרה של כל המשימות והמצב שלהן — להדבקה בסדר היום של הפגישה הבאה או בוואטסאפ"
                  className="px-3 py-1 rounded-full border bg-white hover:bg-gray-50 text-gray-700"
                >
                  {copied ? '✓ הועתק' : '📋 העתק סטטוס לפגישה הבאה'}
                </button>
              </div>
            </div>
            <div className="h-3 bg-gray-200 rounded-full overflow-hidden mt-3 flex">
              <div className="h-full bg-emerald-500 transition-all" style={{ width: `${pct}%` }} />
              {overdue > 0 && <div className="h-full bg-red-400" style={{ width: `${(overdue / list.length) * 100}%` }} />}
            </div>
          </div>

          {/* tasks nobody is responsible for: assigned by dragging, in the assignee Kanban filtered to this meeting */}
          {noOne > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              <span>👤 {noOne === 1 ? 'משימה אחת בלי אחראי' : `${noOne} משימות בלי אחראי`}</span>
              <button type="button" onClick={() => openInKanban('/kanban/assignee')} className="font-medium text-teal-800 hover:underline">
                לשיוך בגרירה בקנבן לפי אחראי ←
              </button>
            </div>
          )}

          {/* a small Kanban of just this meeting's tasks */}
          <div
            className="grid gap-2 items-start overflow-x-auto pb-1"
            style={{ gridTemplateColumns: `repeat(${statuses.length}, minmax(170px, 1fr))` }}
          >
            {statuses.map((s) => {
              const col = list.filter((t) => t.status === s.key);
              const colors = STATUS_COLOR_OPTIONS[s.color] || STATUS_COLOR_OPTIONS.gray;
              return (
                <div
                  key={s.key}
                  className="bg-gray-50 border rounded-lg overflow-hidden min-h-[140px]"
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => move(e.dataTransfer.getData('taskId'), s.key)}
                >
                  <div className={`h-1 ${colors.bar}`} />
                  <div className="p-2">
                    <div className="flex items-center justify-between mb-2 px-1">
                      <h3 className="font-bold text-sm text-gray-900">
                        {s.label}
                        {s.is_final && <span className="text-gray-400 font-normal"> ✓</span>}
                      </h3>
                      <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${colors.badge}`}>{col.length}</span>
                    </div>
                    {col.map((t) => (
                      <KanbanCard
                        key={t.id}
                        task={t}
                        showAssignees
                        saving={savingIds.includes(t.id)}
                        marked={markedId === t.id}
                        onMark={() => setMarkedId(t.id)}
                        onOpen={() => { setMarkedId(t.id); setEditing(t); }}
                        onDragStart={(e) => e.dataTransfer.setData('taskId', t.id)}
                      />
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-gray-500">גוררים משימה בין העמודות כדי לעדכן את הסטטוס · לחיצה כפולה פותחת אותה</p>
            <button type="button" onClick={() => openInKanban()} className="text-sm text-teal-700 hover:underline">
              פתח בקנבן הגדול, מסונן לפגישה הזו ←
            </button>
          </div>
        </>
      )}

      {list.length > 0 && notYet.length > 0 && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
          <div className="font-medium text-amber-900">
            {notYet.length} נקודות מהפגישה עוד לא הפכו למשימה:
          </div>
          <ul className="list-disc pr-5 mt-1 text-amber-900">
            {notYet.map((i, n) => (
              <li key={i.id || n}>
                {i.title}
                {i.assignee_user_id && users?.length ? ` — ${users.find((u) => u.id === i.assignee_user_id)?.name || ''}` : ''}
              </li>
            ))}
          </ul>
          <button type="button" onClick={onGoToItems} className="mt-2 text-teal-700 underline font-medium">
            ליצירת המשימות
          </button>
        </div>
      )}

      {editing && (
        <TaskFormModal
          task={editing}
          onClose={() => setEditing(null)}
          onSaved={(updated) => {
            movedAt.current[updated.id] = Date.now();
            setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
          }}
          onDeleted={(taskId) => setTasks((prev) => prev.filter((t) => t.id !== taskId))}
        />
      )}
    </div>
  );
}
