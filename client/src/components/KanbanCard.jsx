import { PRIORITY_COLORS, PRIORITY_LABELS, STATUS_COLOR_OPTIONS } from '../constants.js';
import { useAppContext } from '../context/AppContext.jsx';
import { isOverdue } from '../utils.js';
import ArchivedBadge from './ArchivedBadge.jsx';
import { ProjectPill } from './ProjectPicker.jsx';
import { isDoneLine, isItemLine, isLegacyList } from '../descriptionLines.js';

// Ticked / total item lines of the description (the same marks the edit window shows as boxes).
function checklistProgress(description) {
  if (!description) return null;
  const legacy = isLegacyList(description);
  const items = description.split('\n').filter((l) => isItemLine(l, legacy));
  if (!items.length) return null;
  return { done: items.filter(isDoneLine).length, total: items.length };
}

// A phone has no double click (and no drag here), so one tap opens the task (Haim, 2026-11-04).
const isTouch = () => typeof window !== 'undefined' && window.matchMedia?.('(hover: none)').matches;

// `saving`: the card was just moved and the server hasn't answered yet — it already sits in its
// new column, dimmed, and can't be dragged again. `sending`: a WhatsApp update goes out with it.
// `showStatus`: a pill with the task's status, for boards whose columns aren't statuses.
// `marked`: the card the user last clicked / opened / dragged, so they can find where they were
// after closing the edit window (Haim, 2026-12-05). An overdue task (utils.js isOverdue) is red, with "באיחור" on its due date.
// `showProject` (on by default): the task's project pill — off on the board whose columns are projects.
export default function KanbanCard({ task, onDragStart, onOpen, showAssignees = false, showStatus = false, showProject = true, saving = false, sending = false, marked = false, onMark }) {
  const { statuses, statusLabel } = useAppContext();
  const overdue = isOverdue(task, statuses);
  const status = statuses.find((s) => s.key === task.status);
  const statusColors = STATUS_COLOR_OPTIONS[status?.color] || STATUS_COLOR_OPTIONS.gray;
  const progress = checklistProgress(task.description);
  const pct = progress ? Math.round((progress.done / progress.total) * 100) : 0;
  return (
    <div
      draggable={!saving}
      onDragStart={(e) => { onMark?.(); onDragStart?.(e); }}
      onDoubleClick={saving ? undefined : onOpen}
      onClick={saving ? undefined : () => { onMark?.(); if (isTouch()) onOpen?.(); }}
      title="גרירה להעברה, לחיצה כפולה לפתיחה"
      className={`border rounded-lg p-2 sm:p-2.5 mb-2 break-words shadow-sm transition-shadow space-y-2 ${
        overdue ? 'bg-red-50 border-red-300' : 'bg-white'
      } ${marked ? 'ring-2 ring-emerald-600 ring-offset-1 shadow-lg' : ''} ${saving ? 'opacity-60 cursor-wait border-emerald-300' : 'cursor-move hover:shadow-md'}`}
    >
      <div className="text-[15px] font-bold text-gray-900">
        {task.title}
        {task.archived_at && <ArchivedBadge />}
      </div>
      {progress && (
        <div title={`${progress.done} מתוך ${progress.total} סעיפים סומנו`}>
          <div className="flex items-center justify-between text-xs font-bold text-gray-800">
            <span>✔ {progress.done}/{progress.total} סעיפים</span>
            <span>{pct}%</span>
          </div>
          <div className="h-2 bg-gray-200 rounded-full overflow-hidden mt-1">
            <div className={`h-full ${progress.done === progress.total ? 'bg-emerald-500' : 'bg-teal-600'}`} style={{ width: `${pct}%` }} />
          </div>
        </div>
      )}
      {saving && <div className="text-xs text-emerald-700">{sending ? 'שומר ושולח עדכון…' : 'שומר…'}</div>}
      <div className="flex items-center flex-wrap gap-1">
        {showProject && task.project_name && <ProjectPill name={task.project_name} color={task.project_color} />}
        {showStatus && task.status && (
          <span className={`text-xs px-2 py-0.5 rounded-full ${statusColors.badge}`}>
            {statusLabel(task.status)}
          </span>
        )}
        {task.priority && (
          <span
            className={`text-xs px-2 py-0.5 rounded-full ${
              PRIORITY_COLORS[task.priority] || PRIORITY_COLORS.normal
            }`}
          >
            {PRIORITY_LABELS[task.priority] || task.priority}
          </span>
        )}
        {task.due_date && (
          <span
            className={`text-xs px-2 py-0.5 rounded-full ${
              overdue ? 'bg-red-100 text-red-700 font-semibold' : 'bg-gray-100 text-gray-800 font-medium'
            }`}
          >
            {new Date(task.due_date).toLocaleDateString('he-IL')}
            {overdue && ' · באיחור'}
          </span>
        )}
      </div>
      {task.creator_name && <div className="text-xs text-gray-700">נפתח ע״י {task.creator_name}</div>}
      {showAssignees && (task.assignees || []).length > 0 && (
        <div className="flex items-center flex-wrap gap-1">
          {task.assignees.map((a) => (
            <span
              key={a.id}
              className="text-xs px-2 py-0.5 rounded-full bg-teal-100 text-teal-900 font-medium"
            >
              {a.name || a.email}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
