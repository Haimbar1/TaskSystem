import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { PRIORITY_LABELS, STATUS_COLOR_OPTIONS, OVERDUE_ROW } from '../constants.js';
import { useAppContext } from '../context/AppContext.jsx';
import AssigneePicker from '../components/AssigneePicker.jsx';
import { sendKanbanUpdate } from '../components/KanbanSendUpdate.jsx';
import TaskFormModal from '../components/TaskFormModal.jsx';
import TaskThumb from '../components/TaskThumb.jsx';
import { formatDate, isOverdue } from '../utils.js';
import PageFrame from '../components/PageFrame.jsx';
import TaskFilters from '../components/TaskFilters.jsx';
import { filterParams } from '../taskFilters.js';
import ArchivedBadge from '../components/ArchivedBadge.jsx';
import { ProjectPill } from '../components/ProjectPicker.jsx';

// TODO: per-column filtering (the spec asks for sort + filter on every
// column) — only sorting is wired up so far.
// The row the user last clicked keeps the hover shade (a bit darker) plus a green bar on its start
// edge, so after closing the edit window they can see where they were (Haim, 2026-12-05).
const MARKED_ROW =
  '[&>td]:shadow-[inset_0_0_0_999px_rgba(0,0,0,0.09)] [&:hover>td]:shadow-[inset_0_0_0_999px_rgba(0,0,0,0.09)] ' +
  '[&>td:first-child]:shadow-[inset_-5px_0_0_0_#059669,inset_0_0_0_999px_rgba(0,0,0,0.09)] [&:hover>td:first-child]:shadow-[inset_-5px_0_0_0_#059669,inset_0_0_0_999px_rgba(0,0,0,0.09)] font-medium';

export default function TableView() {
  const { refreshKey, statusLabel, statuses, filters } = useAppContext();
  const [tasks, setTasks] = useState([]);
  const [users, setUsers] = useState([]);
  const [sort, setSort] = useState({ col: 'created_at', dir: 'desc' });
  const [editingTask, setEditingTask] = useState(null);
  const [markedId, setMarkedId] = useState(null); // the row last clicked / opened, stays shaded

  useEffect(() => {
    api.getTasks({ sort: sort.col, dir: sort.dir, ...filterParams(filters) }).then(setTasks).catch(console.error);
  }, [sort, refreshKey, filters]);

  useEffect(() => {
    api.getUsers().then(setUsers).catch(console.error);
  }, []);

  function toggleSort(col) {
    setSort((s) => ({ col, dir: s.col === col && s.dir === 'asc' ? 'desc' : 'asc' }));
  }

  // Shown at once; the save replaces it when it answers, or undoes it. Saving doesn't message
  // anyone by itself, so the WhatsApp update follows — the new person hears about the task
  // (Haim, 2026-10-27).
  async function updateAssignees(taskId, assigneeIds) {
    const before = tasks.find((t) => t.id === taskId);
    const assignees = users.filter((u) => assigneeIds.includes(u.id));
    setTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, assignees } : t)));
    try {
      const updated = await api.updateTask(taskId, { assignee_ids: assigneeIds });
      setTasks((prev) => prev.map((t) => (t.id === taskId ? updated : t)));
      sendKanbanUpdate(updated);
    } catch (err) {
      console.error(err);
      setTasks((prev) => prev.map((t) => (t.id === taskId ? before : t)));
      alert('עדכון האחראים נכשל');
    }
  }

  // Each row in its status's color; past its due date (and not finished / paused) — red (Haim, 2026-10-26)
  function rowColor(t) {
    if (isOverdue(t, statuses)) return OVERDUE_ROW;
    const color = statuses.find((s) => s.key === t.status)?.color;
    return (STATUS_COLOR_OPTIONS[color] || STATUS_COLOR_OPTIONS.gray).row;
  }

  // The saved task as the server returns it has no thumb_id (only the list adds it); keep the row's.
  function handleSaved(updated) {
    setTasks((prev) => prev.map((t) => (t.id === updated.id ? { thumb_id: t.thumb_id, ...updated } : t)));
  }

  function handleDeleted(taskId) {
    setTasks((prev) => prev.filter((t) => t.id !== taskId));
  }

  const UNSORTABLE = ['image', 'assignees'];
  const columns = [
    ['title', 'המשימה'],
    ['image', 'תמונה'],
    ['project_name', 'פרויקט'],
    ['priority', 'עדיפות'],
    ['due_date', 'תאריך יעד'],
    ['status', 'סטטוס'],
    ['assignees', 'אחראים'],
    ['creator_name', 'פותח המשימה'],
    ['completed_at', 'תאריך ביצוע'],
    ['created_at', 'תאריך יצירה'],
  ];

  return (
    <>
      <PageFrame title="כל המשימות" subtitle={`${tasks.length} משימות`} actions={<TaskFilters />}>
      {/* On a phone: one card per task, so every task shows without sliding sideways. */}
      <div className="sm:hidden space-y-2">
        {tasks.map((t) => (
          <div
            key={t.id}
            onClick={() => { setMarkedId(t.id); setEditingTask(t); }}
            className={`border rounded-lg p-3 space-y-1.5 cursor-pointer ${rowColor(t) || 'bg-white'} ${markedId === t.id ? 'ring-2 ring-emerald-600' : ''}`}
          >
            <div className="flex items-start gap-2">
              <div className="flex-1 min-w-0 text-right font-medium text-emerald-700 break-words">
                {t.title}
                {t.archived_at && <ArchivedBadge />}
              </div>
              <TaskThumb task={t} size="w-10 h-10" />
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-gray-600">
              <span>{statusLabel(t.status)}</span>
              {t.project_name && <ProjectPill name={t.project_name} color={t.project_color} />}
              <span>עדיפות: {PRIORITY_LABELS[t.priority]}</span>
              {t.due_date && (
                <span className={isOverdue(t, statuses) ? 'text-red-700 font-semibold' : ''}>
                  יעד: {formatDate(t.due_date)}{isOverdue(t, statuses) ? ' (באיחור)' : ''}
                </span>
              )}
              {t.completed_at && <span>בוצע: {formatDate(t.completed_at)}</span>}
              <span>נוצר: {formatDate(t.created_at)}</span>
              {t.creator_name && <span>נפתח ע״י: {t.creator_name}</span>}
            </div>
            <div onClick={(e) => e.stopPropagation()}>
              <AssigneePicker
                users={users}
                selectedIds={(t.assignees || []).map((a) => a.id)}
                onChange={(ids) => updateAssignees(t.id, ids)}
              />
            </div>
          </div>
        ))}
      </div>
      {/* Wider than a phone: the table scrolls sideways inside its frame, not the whole page. */}
      <div className="hidden sm:block overflow-x-auto">
      <table className="w-full whitespace-nowrap">
        <thead>
          <tr>
            {columns.map(([key, label]) => (
              <th
                key={key}
                onClick={() => !UNSORTABLE.includes(key) && toggleSort(key)}
                className={`p-2 border-b text-right select-none ${!UNSORTABLE.includes(key) ? 'cursor-pointer' : ''}`}
              >
                {label} {sort.col === key ? (sort.dir === 'asc' ? '↑' : '↓') : ''}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {tasks.map((t) => (
            // A click anywhere on the row opens the task, except on its people (Haim, 2026-11-04)
            <tr
              key={t.id}
              onClick={() => { setMarkedId(t.id); setEditingTask(t); }}
              // Hover shade as a shadow on the cells — a filter (brightness) on the row would make it
              // the frame for the assignee list's fixed position, and the list would vanish in it.
              className={`group border-b cursor-pointer [&:hover>td]:shadow-[inset_0_0_0_999px_rgba(0,0,0,0.05)] ${rowColor(t)} ${markedId === t.id ? MARKED_ROW : ''}`}
            >
              <td className="p-2">
                <span className="text-emerald-700 group-hover:underline">{t.title}</span>
                {t.archived_at && <ArchivedBadge />}
              </td>
              <td className="p-1">
                <TaskThumb task={t} />
              </td>
              <td className="p-2">{t.project_name ? <ProjectPill name={t.project_name} color={t.project_color} /> : <span className="text-gray-400">—</span>}</td>
              <td className="p-2">{PRIORITY_LABELS[t.priority]}</td>
              <td className={`p-2 ${isOverdue(t, statuses) ? 'text-red-700 font-semibold' : ''}`}>
                {formatDate(t.due_date)}
                {isOverdue(t, statuses) && <span className="mr-1 text-xs">(באיחור)</span>}
              </td>
              <td className="p-2">{statusLabel(t.status)}</td>
              <td className="p-2 cursor-default" onClick={(e) => e.stopPropagation()}>
                <AssigneePicker
                  users={users}
                  selectedIds={(t.assignees || []).map((a) => a.id)}
                  onChange={(ids) => updateAssignees(t.id, ids)}
                />
              </td>
              <td className="p-2">{t.creator_name || '—'}</td>
              <td className="p-2">{formatDate(t.completed_at)}</td>
              <td className="p-2">{formatDate(t.created_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      </PageFrame>

      {editingTask && (
        <TaskFormModal
          task={editingTask}
          onClose={() => setEditingTask(null)}
          onSaved={handleSaved}
          onDeleted={handleDeleted}
        />
      )}
    </>
  );
}
