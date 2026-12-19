import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { useAppContext } from '../context/AppContext.jsx';
import KanbanCard from '../components/KanbanCard.jsx';
import PageFrame from '../components/PageFrame.jsx';
import TaskFilters from '../components/TaskFilters.jsx';
import { filterParams } from '../taskFilters.js';
import TaskFormModal from '../components/TaskFormModal.jsx';
import ProjectReviewModal from '../components/ProjectReviewModal.jsx';
import ProjectsManagerModal from '../components/ProjectsManagerModal.jsx';
import { useTaskProjects, projectColor } from '../lib/taskProjects.js';

const NO_PROJECT = '__none__';

// "קנבן לפי פרויקט" (Haim, 2026-12-19: "see everything by project"): a column per project, plus
// "ללא פרויקט". Dragging a card to another column moves the task to that project (only logged, no
// WhatsApp — like a priority change). Each column's "🔍 סקירה" opens the project review for the
// next meeting, and its "+" adds a task already in that project. The search bar works here too; with
// a project picked in it, only that project's column shows.
export default function KanbanProjectView() {
  const { refreshKey, filters } = useAppContext();
  const [projects] = useTaskProjects();
  const [tasks, setTasks] = useState([]);
  const [savingIds, setSavingIds] = useState([]);
  const [editingTask, setEditingTask] = useState(null);
  const [markedId, setMarkedId] = useState(null);
  const [reviewing, setReviewing] = useState(null);
  const [addingTo, setAddingTo] = useState(undefined); // a project id (or null) while "+" is open
  const [managing, setManaging] = useState(false);

  const reload = () => api.getTasks(filterParams(filters)).then(setTasks).catch(console.error);
  useEffect(() => {
    reload();
  }, [refreshKey, filters]);

  async function moveTask(taskId, columnId) {
    const before = tasks.find((t) => String(t.id) === String(taskId));
    if (!before) return;
    const projectId = columnId === NO_PROJECT ? null : columnId;
    if ((before.project_id || null) === projectId) return;
    const p = projects.find((x) => x.id === projectId);
    setTasks((prev) => prev.map((t) => (t.id === before.id ? { ...t, project_id: projectId, project_name: p?.name || null, project_color: p?.color || null } : t)));
    setSavingIds((ids) => [...ids, before.id]);
    try {
      const updated = await api.updateTask(before.id, { project_id: projectId });
      setTasks((prev) => prev.map((t) => (t.id === before.id ? { thumb_id: t.thumb_id, ...updated } : t)));
    } catch (err) {
      console.error(err);
      setTasks((prev) => prev.map((t) => (t.id === before.id ? before : t)));
      alert('העברת המשימה לפרויקט נכשלה — היא הוחזרה למקומה');
    } finally {
      setSavingIds((ids) => ids.filter((id) => id !== before.id));
    }
  }

  // A task whose project was put away still shows, in a column of its own name.
  const archivedCols = [];
  for (const t of tasks) {
    if (t.project_id && !projects.some((p) => p.id === t.project_id) && !archivedCols.some((c) => c.id === t.project_id)) {
      archivedCols.push({ id: t.project_id, name: `${t.project_name || 'פרויקט'} (בארכיון)`, color: 'gray', archived: true });
    }
  }
  let columns = [...projects, ...archivedCols, { id: NO_PROJECT, name: 'ללא פרויקט', color: 'gray' }];
  if (filters.projectId) columns = columns.filter((c) => (filters.projectId === 'none' ? c.id === NO_PROJECT : c.id === filters.projectId));

  return (
    <>
      <PageFrame
        title="קנבן לפי פרויקט"
        subtitle="גררו משימה בין פרויקטים כדי לשייך אותה · 🔍 סקירה מכינה פרויקט לישיבה הבאה · לחיצה כפולה פותחת משימה"
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={() => setManaging(true)} className="whitespace-nowrap px-3 py-1.5 rounded-lg border bg-white text-sm text-gray-700 hover:bg-gray-50">
              ⚙️ ניהול פרויקטים
            </button>
            <TaskFilters />
          </div>
        }
      >
        {projects.length === 0 && (
          <p className="mb-3 text-sm text-gray-600">
            עדיין אין פרויקטים. מוסיפים ב"⚙️ ניהול פרויקטים", או בשדה "פרויקט" בחלון של משימה.
          </p>
        )}
        <div
          className="kanban-board grid gap-2 sm:gap-3 items-start overflow-x-auto"
          style={{ gridTemplateColumns: `repeat(${columns.length || 1}, minmax(var(--kanban-col), 1fr))` }}
        >
          {columns.map((col) => {
            const colTasks = tasks.filter((t) => (col.id === NO_PROJECT ? !t.project_id : t.project_id === col.id));
            const isProject = col.id !== NO_PROJECT;
            return (
              <div
                key={col.id}
                className="bg-gray-50 border rounded-lg overflow-hidden min-h-[300px]"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => moveTask(e.dataTransfer.getData('taskId'), col.id)}
              >
                <div className={`h-1 ${projectColor(col.color).bar}`} />
                <div className="p-2">
                  <div className="flex items-center justify-between gap-1 mb-2 px-1">
                    <h3 className="font-semibold text-sm text-gray-700 truncate" title={col.name}>
                      {col.name}
                    </h3>
                    <div className="flex items-center gap-1 shrink-0">
                      {isProject && (
                        <button
                          type="button"
                          onClick={() => setReviewing(col)}
                          title="סקירת הפרויקט לישיבה הבאה"
                          className="text-xs px-1.5 py-0.5 rounded border bg-white text-teal-700 hover:bg-teal-50"
                        >
                          🔍 סקירה
                        </button>
                      )}
                      {!col.archived && (
                        <button
                          type="button"
                          onClick={() => setAddingTo(isProject ? col.id : null)}
                          title={isProject ? `משימה חדשה בפרויקט "${col.name}"` : 'משימה חדשה בלי פרויקט'}
                          className="text-xs w-6 h-6 rounded border bg-white text-emerald-700 hover:bg-emerald-50"
                        >
                          +
                        </button>
                      )}
                      <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">{colTasks.length}</span>
                    </div>
                  </div>
                  {colTasks.map((t) => (
                    <KanbanCard
                      key={t.id}
                      task={t}
                      showStatus
                      showProject={false}
                      saving={savingIds.includes(t.id)}
                      marked={markedId === t.id}
                      onMark={() => setMarkedId(t.id)}
                      onOpen={() => {
                        setMarkedId(t.id);
                        setEditingTask(t);
                      }}
                      onDragStart={(e) => e.dataTransfer.setData('taskId', t.id)}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </PageFrame>

      {editingTask && (
        <TaskFormModal
          task={editingTask}
          onClose={() => setEditingTask(null)}
          onSaved={(updated) => setTasks((prev) => prev.map((t) => (t.id === updated.id ? { thumb_id: t.thumb_id, ...updated } : t)))}
          onDeleted={(taskId) => setTasks((prev) => prev.filter((t) => t.id !== taskId))}
        />
      )}
      {addingTo !== undefined && <TaskFormModal defaultProjectId={addingTo} onClose={() => setAddingTo(undefined)} onCreated={reload} />}
      {reviewing && <ProjectReviewModal project={reviewing} onClose={() => setReviewing(null)} />}
      {managing && <ProjectsManagerModal onClose={() => setManaging(false)} />}
    </>
  );
}
