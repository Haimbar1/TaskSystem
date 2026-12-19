import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { PROJECT_COLORS } from '../constants.js';
import { useAppContext } from '../context/AppContext.jsx';
import { reloadProjects, projectColor } from '../lib/taskProjects.js';

// "⚙️ ניהול פרויקטים" (Kanban by project): add, rename and color the projects tasks belong to;
// the business admins also put one away ("העבר לארכיון" — its tasks keep it, it just leaves the
// pickers and the board), delete one (its tasks stay, without a project), and bring in the projects
// of the business's monday board ("ייבוא ממאנדיי", once a board is set on the "פרויקטים" screen).
export default function ProjectsManagerModal({ onClose }) {
  const { user, bumpRefresh } = useAppContext();
  const isAdmin = user?.role === 'admin' || user?.is_super_admin || user?.is_embed;
  const [list, setList] = useState(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [editName, setEditName] = useState('');

  const load = () => api.getTaskProjects(true).then(setList).catch((e) => setError(e.message));
  useEffect(() => {
    load();
  }, []);

  async function run(fn, done = '') {
    setBusy(true);
    setError('');
    setMsg('');
    try {
      await fn();
      await load();
      await reloadProjects().catch(() => {});
      bumpRefresh();
      if (done) setMsg(done);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  const add = () => name.trim() && run(async () => { await api.createTaskProject({ name: name.trim() }); setName(''); });
  const rename = (p) =>
    run(async () => {
      if (editName.trim() && editName.trim() !== p.name) await api.updateTaskProject(p.id, { name: editName.trim() });
      setEditingId(null);
    });
  const remove = (p) => {
    const note = p.total ? ` ${p.total} המשימות שבו יישארו, בלי פרויקט.` : '';
    if (!window.confirm(`למחוק את הפרויקט "${p.name}"?${note} לא ניתן לשחזר.`)) return;
    run(() => api.deleteTaskProject(p.id), `הפרויקט "${p.name}" נמחק`);
  };
  const importMonday = () =>
    run(async () => {
      const r = await api.importMondayProjects();
      setMsg(r.added ? `נוספו ${r.added} פרויקטים מהלוח במאנדיי` : 'כל הפרויקטים מהלוח במאנדיי כבר כאן');
    });

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-40 p-4">
      <div className="bg-white rounded-lg w-full max-w-xl max-h-[90vh] overflow-y-auto p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold">⚙️ ניהול פרויקטים</h2>
          <button type="button" onClick={onClose} aria-label="סגירה" className="w-8 h-8 rounded-full text-gray-500 hover:bg-gray-100 text-lg">
            ✕
          </button>
        </div>

        <div className="flex gap-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && add()}
            placeholder="שם פרויקט חדש"
            className="flex-1 border rounded px-2 py-1.5"
          />
          <button type="button" onClick={add} disabled={busy || !name.trim()} className="px-3 py-1.5 rounded bg-emerald-600 text-white text-sm disabled:opacity-50">
            + הוסף
          </button>
        </div>
        {isAdmin && user?.hasProjectsBoard && (
          <button type="button" onClick={importMonday} disabled={busy} className="text-sm text-teal-700 hover:underline disabled:opacity-50">
            ⬇ ייבוא הפרויקטים מהלוח במאנדיי
          </button>
        )}

        {error && <p className="text-red-600 text-sm">{error}</p>}
        {msg && <p className="text-emerald-700 text-sm">{msg}</p>}
        {!list && !error && <p className="text-sm text-gray-500">טוען…</p>}
        {list && !list.length && <p className="text-sm text-gray-500">אין עדיין פרויקטים. מוסיפים כאן, או ישר מחלון המשימה (שדה "פרויקט").</p>}

        <ul className="divide-y">
          {(list || []).map((p) => (
            <li key={p.id} className={`py-2 flex flex-wrap items-center gap-2 ${p.archived_at ? 'opacity-60' : ''}`}>
              <span className={`w-3 h-3 rounded-full shrink-0 ${projectColor(p.color).bar}`} />
              {editingId === p.id ? (
                <input
                  autoFocus
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') rename(p);
                    if (e.key === 'Escape') setEditingId(null);
                  }}
                  onBlur={() => rename(p)}
                  className="flex-1 border rounded px-2 py-1 text-sm"
                />
              ) : (
                <button
                  type="button"
                  onClick={() => { setEditingId(p.id); setEditName(p.name); }}
                  title="לחיצה לשינוי השם"
                  className="flex-1 text-right font-medium hover:underline"
                >
                  {p.name}
                  {p.archived_at && <span className="text-xs text-gray-500"> (בארכיון)</span>}
                </button>
              )}
              <span className="text-xs text-gray-500">{p.open} פתוחות · {p.total} סה״כ</span>
              <select
                value={p.color}
                onChange={(e) => run(() => api.updateTaskProject(p.id, { color: e.target.value }))}
                className="border rounded px-1 py-0.5 text-xs"
                title="צבע"
              >
                {Object.entries(PROJECT_COLORS).map(([key, c]) => (
                  <option key={key} value={key}>
                    {c.label}
                  </option>
                ))}
              </select>
              {isAdmin && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => run(() => api.updateTaskProject(p.id, { archived: !p.archived_at }))}
                    className="text-xs px-2 py-0.5 rounded border text-gray-700 hover:bg-gray-50"
                  >
                    {p.archived_at ? 'החזר מהארכיון' : 'העבר לארכיון'}
                  </button>
                  <button type="button" disabled={busy} onClick={() => remove(p)} className="text-xs px-2 py-0.5 rounded border border-red-300 text-red-600 hover:bg-red-50">
                    מחק
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
