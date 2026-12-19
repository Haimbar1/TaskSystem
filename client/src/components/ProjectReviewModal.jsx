import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { EMPTY_FILTERS } from '../taskFilters.js';
import { PRIORITY_LABELS, STATUS_COLOR_OPTIONS } from '../constants.js';
import { useAppContext } from '../context/AppContext.jsx';
import { formatDate, isOverdue } from '../utils.js';
import { projectColor, inProjectFilter } from '../lib/taskProjects.js';
import TaskFormModal from './TaskFormModal.jsx';

// "🔍 סקירת פרויקט" (Haim, 2026-12-19: "to go over a given project in the next meeting"): one
// project's tasks laid out for the meeting — what is late first, then what is open by status, then
// what was done in the last two weeks — with the meetings held about it. "📋 העתקת סדר יום" copies it
// as text (for WhatsApp or the meeting invite); a task opens with a click; "קנבן" opens the status
// Kanban showing only this project.
const RECENT_DAYS = 14;

export default function ProjectReviewModal({ project, onClose }) {
  const { statuses, statusLabel, refreshKey, setFilters } = useAppContext();
  const navigate = useNavigate();
  const [tasks, setTasks] = useState(null);
  const [meetings, setMeetings] = useState([]);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null);
  const [adding, setAdding] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    api
      .getTasks({ project: project.id, archived: 'include', sort: 'due_date', dir: 'asc' })
      .then(setTasks)
      .catch((e) => setError(e.message));
  }, [project.id, refreshKey]);
  useEffect(() => {
    api
      .getMeetings()
      .then((list) => setMeetings(list.filter((m) => inProjectFilter(project.id, m.project_id))))
      .catch(() => {});
  }, [project.id]);

  const isFinal = (t) => !!statuses.find((s) => s.key === t.status)?.is_final;
  const groups = useMemo(() => {
    const list = tasks || [];
    const since = Date.now() - RECENT_DAYS * 24 * 60 * 60 * 1000;
    const open = list.filter((t) => !isFinal(t));
    const late = open.filter((t) => isOverdue(t, statuses));
    const byStatus = statuses
      .filter((s) => !s.is_final)
      .map((s) => ({ status: s, tasks: open.filter((t) => t.status === s.key && !late.includes(t)) }))
      .filter((g) => g.tasks.length);
    const recentDone = list.filter((t) => isFinal(t) && t.completed_at && new Date(t.completed_at).getTime() >= since);
    return { late, byStatus, recentDone, open: open.length, done: list.length - open.length, total: list.length };
  }, [tasks, statuses]);

  const who = (t) => (t.assignees || []).map((a) => a.name || a.email).join(', ');
  const line = (t) =>
    `• ${t.title}${who(t) ? ` — ${who(t)}` : ''}${t.due_date ? ` (יעד ${formatDate(t.due_date)})` : ''}`;

  async function copyAgenda() {
    const parts = [`סקירת פרויקט: ${project.name}`, `${groups.open} משימות פתוחות · ${groups.late.length} באיחור`];
    if (groups.late.length) parts.push('', '⚠️ באיחור:', ...groups.late.map(line));
    for (const g of groups.byStatus) parts.push('', `${g.status.label}:`, ...g.tasks.map(line));
    if (groups.recentDone.length) parts.push('', `✅ בוצע ב-${RECENT_DAYS} הימים האחרונים:`, ...groups.recentDone.map((t) => `• ${t.title}`));
    try {
      await navigator.clipboard.writeText(parts.join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setError('ההעתקה נכשלה — הדפדפן לא איפשר גישה ללוח');
    }
  }

  function openInKanban() {
    setFilters({ ...EMPTY_FILTERS, projectId: project.id });
    onClose();
    navigate('/kanban/status');
  }

  const row = (t, late = false) => {
    const s = statuses.find((x) => x.key === t.status);
    return (
      <button
        type="button"
        key={t.id}
        onClick={() => setEditing(t)}
        className={`w-full text-right flex flex-wrap items-center gap-x-3 gap-y-1 px-2 py-1.5 rounded border mb-1 hover:shadow-sm ${
          late ? 'bg-red-50 border-red-200' : 'bg-white'
        }`}
      >
        <span className="font-medium text-gray-900 flex-1 min-w-[10rem]">{t.title}</span>
        <span className={`text-xs px-2 py-0.5 rounded-full ${(STATUS_COLOR_OPTIONS[s?.color] || STATUS_COLOR_OPTIONS.gray).badge}`}>
          {statusLabel(t.status)}
        </span>
        {t.priority && t.priority !== 'normal' && <span className="text-xs text-gray-600">{PRIORITY_LABELS[t.priority]}</span>}
        {who(t) && <span className="text-xs text-gray-600">👤 {who(t)}</span>}
        {t.due_date && (
          <span className={`text-xs ${late ? 'text-red-700 font-semibold' : 'text-gray-600'}`}>
            יעד {formatDate(t.due_date)}
            {late && ' · באיחור'}
          </span>
        )}
      </button>
    );
  };

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-40 p-4">
      <div className="bg-white rounded-lg w-full max-w-3xl max-h-[90vh] overflow-y-auto">
        <div className={`h-1.5 rounded-t-lg ${projectColor(project.color).bar}`} />
        <div className="p-4 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-lg font-bold">🔍 סקירת פרויקט: {project.name}</h2>
              {tasks && (
                <p className="text-sm text-gray-600">
                  {groups.open} פתוחות · {groups.late.length} באיחור · {groups.done} הסתיימו
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={copyAgenda} disabled={!tasks} className="px-3 py-1.5 rounded-lg border border-teal-600 text-teal-700 text-sm hover:bg-teal-50 disabled:opacity-50">
                {copied ? '✓ הועתק' : '📋 העתקת סדר יום'}
              </button>
              <button type="button" onClick={openInKanban} className="px-3 py-1.5 rounded-lg border text-sm text-gray-700 hover:bg-gray-50">
                קנבן לפי סטטוס
              </button>
              <button type="button" onClick={() => setAdding(true)} className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-sm">
                + משימה בפרויקט
              </button>
              <button type="button" onClick={onClose} aria-label="סגירה" className="w-8 h-8 rounded-full text-gray-500 hover:bg-gray-100 text-lg">
                ✕
              </button>
            </div>
          </div>

          {error && <p className="text-red-600 text-sm">{error}</p>}
          {!tasks && !error && <p className="text-sm text-gray-500">טוען…</p>}
          {tasks && !tasks.length && <p className="text-sm text-gray-500">אין עדיין משימות בפרויקט הזה.</p>}

          {groups.late.length > 0 && (
            <section>
              <h3 className="font-semibold text-red-700 mb-1">⚠️ באיחור ({groups.late.length})</h3>
              {groups.late.map((t) => row(t, true))}
            </section>
          )}
          {groups.byStatus.map((g) => (
            <section key={g.status.key}>
              <h3 className="font-semibold text-gray-800 mb-1">
                {g.status.label} ({g.tasks.length})
              </h3>
              {g.tasks.map((t) => row(t))}
            </section>
          ))}
          {groups.recentDone.length > 0 && (
            <section>
              <h3 className="font-semibold text-emerald-700 mb-1">
                ✅ בוצע ב-{RECENT_DAYS} הימים האחרונים ({groups.recentDone.length})
              </h3>
              {groups.recentDone.map((t) => row(t))}
            </section>
          )}

          {meetings.length > 0 && (
            <section className="border-t pt-3">
              <h3 className="font-semibold text-gray-800 mb-1">🗓 פגישות על הפרויקט</h3>
              <ul className="text-sm space-y-1">
                {meetings.map((m) => (
                  <li key={m.id}>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        navigate(`/meetings/${m.id}`);
                      }}
                      className="text-teal-700 hover:underline"
                    >
                      {new Date(m.held_at || m.created_at).toLocaleDateString('he-IL')} · {m.title || 'ישיבה'}
                    </button>
                    {m.tasks > 0 && <span className="text-gray-500"> ({m.tasks_done}/{m.tasks} משימות בוצעו)</span>}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>

      {editing && (
        <TaskFormModal
          task={editing}
          onClose={() => setEditing(null)}
          onSaved={(updated) => setTasks((prev) => (prev || []).map((t) => (t.id === updated.id ? updated : t)).filter((t) => inProjectFilter(project.id, t.project_id)))}
          onDeleted={(id) => setTasks((prev) => (prev || []).filter((t) => t.id !== id))}
        />
      )}
      {adding && (
        <TaskFormModal
          defaultProjectId={project.ids?.[0] || project.id}
          onClose={() => setAdding(false)}
          onCreated={() => api.getTasks({ project: project.id, archived: 'include', sort: 'due_date', dir: 'asc' }).then(setTasks).catch(() => {})}
        />
      )}
    </div>
  );
}
