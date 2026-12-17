import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { STATUS_COLOR_OPTIONS } from '../constants.js';
import { useAppContext } from '../context/AppContext.jsx';
import KanbanCard from '../components/KanbanCard.jsx';
import PageFrame from '../components/PageFrame.jsx';
import TaskFilters from '../components/TaskFilters.jsx';
import { filterParams } from '../taskFilters.js';
import TaskFormModal from '../components/TaskFormModal.jsx';
import KanbanSendUpdate, { sendKanbanUpdate, useKanbanSendUpdate } from '../components/KanbanSendUpdate.jsx';

const ARCHIVE_KEY = '__archive__';

export default function KanbanStatusView() {
  const { refreshKey, statuses, filters } = useAppContext();
  const [tasks, setTasks] = useState([]);
  const [savingIds, setSavingIds] = useState([]);
  const [editingTask, setEditingTask] = useState(null);
  const [markedId, setMarkedId] = useState(null); // the card last clicked / opened / dragged
  const [sendUpdate, setSendUpdate] = useKanbanSendUpdate();

  useEffect(() => {
    api.getTasks({ ...filterParams(filters), archived: 'include' }).then(setTasks).catch(console.error);
  }, [refreshKey, filters]);

  // The card moves at once and shows that it's saving; if the save fails it goes back to its old
  // column. With "שלח וואטסאפ על כל שינוי" ticked, the WhatsApp update follows the save.
  async function moveTask(taskId, newStatus) {
    const before = tasks.find((t) => String(t.id) === String(taskId));
    if (!before) return;
    const toArchive = newStatus === ARCHIVE_KEY;
    const wasArchived = !!before.archived_at;
    if (toArchive && wasArchived) return;
    if (!toArchive && !wasArchived && before.status === newStatus) return;
    // Only a completed task (in an ending status) can go to the archive.
    if (toArchive && !statuses.find((s) => s.key === before.status)?.is_final) {
      alert('רק משימה שהסתיימה אפשר להעביר לארכיון');
      return;
    }
    const patch = toArchive ? { archived: true } : wasArchived ? { archived: false, status: newStatus } : { status: newStatus };
    const optimistic = toArchive
      ? { ...before, archived_at: new Date().toISOString() }
      : { ...before, status: newStatus, archived_at: null };
    setTasks((prev) => prev.map((t) => (t.id === before.id ? optimistic : t)));
    setSavingIds((ids) => [...ids, before.id]);
    try {
      // The answer carries the completion date the server set or cleared.
      const updated = await api.updateTask(before.id, patch);
      setTasks((prev) => prev.map((t) => (t.id === before.id ? updated : t)));
      if (sendUpdate && !toArchive) sendKanbanUpdate(updated);
    } catch (err) {
      console.error(err);
      setTasks((prev) => prev.map((t) => (t.id === before.id ? before : t)));
      alert('העברת המשימה נכשלה — היא הוחזרה למקומה');
    } finally {
      setSavingIds((ids) => ids.filter((id) => id !== before.id));
    }
  }

  const archivedTasks = tasks.filter((t) => t.archived_at);

  return (
    <>
    <PageFrame title="קנבן לפי סטטוס" subtitle="גררי משימה בין עמודות כדי לעדכן את הסטטוס שלה · משימה שהסתיימה אפשר לגרור לעמודת הארכיון · לחיצה כפולה פותחת אותה" actions={<div className="flex flex-wrap items-center gap-3"><KanbanSendUpdate checked={sendUpdate} onChange={setSendUpdate} /><TaskFilters /></div>}>
      {/* One column per status of the business, in its order; scrolls sideways when there are many.
          On a phone the columns are about half as wide (--kanban-col in index.css), so most
          statuses fit on the screen. */}
      {/* the statuses are still loading (or being tried again): no board with only the archive column */}
      {!statuses.length ? (
        <div className="p-6 text-sm text-gray-500 animate-pulse">טוען את עמודות הסטטוס…</div>
      ) : (
      <div
        className="kanban-board grid gap-2 sm:gap-3 items-start overflow-x-auto"
        style={{ gridTemplateColumns: `repeat(${statuses.length + 1}, minmax(var(--kanban-col), 1fr))` }}
      >
        {statuses.map((status) => {
          const colTasks = tasks.filter((t) => !t.archived_at && t.status === status.key);
          const colors = STATUS_COLOR_OPTIONS[status.color] || STATUS_COLOR_OPTIONS.gray;
          return (
            <div
              key={status.key}
              className="bg-gray-50 border rounded-lg overflow-hidden min-h-[300px]"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => moveTask(e.dataTransfer.getData('taskId'), status.key)}
            >
              <div className={`h-1 ${colors.bar}`} />
              <div className="p-2">
                <div className="flex items-center justify-between mb-2 px-1">
                  <h3 className="font-bold text-sm text-gray-900">
                    {status.label}
                    {status.is_final && <span className="text-gray-400 font-normal"> ✓</span>}
                  </h3>
                  <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${colors.badge}`}>
                    {colTasks.length}
                  </span>
                </div>
                {colTasks.map((t) => (
                  <KanbanCard
                    key={t.id}
                    task={t}
                    showAssignees
                    saving={savingIds.includes(t.id)}
                    sending={sendUpdate}
                    marked={markedId === t.id}
                    onMark={() => setMarkedId(t.id)}
                    onOpen={() => { setMarkedId(t.id); setEditingTask(t); }}
                    onDragStart={(e) => e.dataTransfer.setData('taskId', t.id)}
                  />
                ))}
              </div>
            </div>
          );
        })}
        <div
          className="bg-gray-50 border rounded-lg overflow-hidden min-h-[300px]"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => moveTask(e.dataTransfer.getData('taskId'), ARCHIVE_KEY)}
        >
          <div className="h-1 bg-gray-400" />
          <div className="p-2">
            <div className="flex items-center justify-between mb-2 px-1">
              <h3 className="font-bold text-sm text-gray-900">📦 ארכיון</h3>
              <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-gray-200 text-gray-700">
                {archivedTasks.length}
              </span>
            </div>
                {archivedTasks.map((t) => (
                  <KanbanCard
                    key={t.id}
                    task={t}
                    showAssignees
                    saving={savingIds.includes(t.id)}
                    sending={sendUpdate}
                    marked={markedId === t.id}
                    onMark={() => setMarkedId(t.id)}
                    onOpen={() => { setMarkedId(t.id); setEditingTask(t); }}
                    onDragStart={(e) => e.dataTransfer.setData('taskId', t.id)}
                  />
                ))}
          </div>
        </div>
      </div>
      )}
    </PageFrame>

      {editingTask && (
        <TaskFormModal
          task={editingTask}
          onClose={() => setEditingTask(null)}
          onSaved={(updated) => setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)))}
          onDeleted={(taskId) => setTasks((prev) => prev.filter((t) => t.id !== taskId))}
        />
      )}
    </>
  );
}
