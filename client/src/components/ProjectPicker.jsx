import { useState } from 'react';
import { useAppContext } from '../context/AppContext.jsx';
import { useTaskProjects, addProject, projectColor, useMondayProjectOptions, projectFromMonday } from '../lib/taskProjects.js';

const NEW = '__new__';
const MONDAY = 'monday:';

// The "פרויקט" box (Haim, 2026-12-19): in the task window and on a meeting. Picks one of the
// business's projects, none, or "+ פרויקט חדש…", which asks for a name in place and adds it.
// A task whose project was put away still shows it (with "(בארכיון)") until another is picked.
// When the business has a monday projects board, the list IS its projects in work (the "פרויקטים"
// screen's filtered list) — picking one makes it a project here the first time (Haim, 2026-12-19) —
// plus the projects typed in by hand (marked ✍️), and "+ פרויקט ידני…" adds one that isn't on monday,
// such as "AI" (Haim, 2026-12-20); it is filtered and searched like any other.
export default function ProjectPicker({ value, onChange, currentName = '', className = '' }) {
  const { user } = useAppContext();
  const [projects] = useTaskProjects();
  const key = (n) => String(n || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const fromBoard = !!user?.hasProjectsBoard;
  const monday = useMondayProjectOptions(fromBoard); // null while loading
  // With a monday projects board, the names come from monday — the same list as the "פרויקטים" tab
  // (projects in work), each name once (Haim, 2026-12-19). A monday project already made a project here
  // is picked by its id; the others become one the first time they're picked. Without a board (or while
  // it can't be read) the projects kept here, each name once.
  const useMonday = fromBoard && monday?.length > 0;
  const options = [];
  const seen = new Set();
  if (useMonday) {
    for (const m of monday) {
      const k = key(m.name);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      options.push({ value: m.project_id || `${MONDAY}${m.id}`, name: m.name, id: m.project_id || null });
    }
    // and the projects typed in by hand, which aren't on monday ("AI", say — Haim, 2026-12-20)
    for (const p of projects) {
      const k = key(p.name);
      if (p.monday_item_id || !k || seen.has(k)) continue;
      seen.add(k);
      options.push({ value: p.id, name: `${p.name} ✍️`, id: p.id });
    }
  } else {
    for (const p of projects) {
      const k = key(p.name);
      if (seen.has(k) && p.id !== value) continue;
      seen.add(k);
      options.push({ value: p.id, name: p.name, id: p.id });
    }
  }
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save() {
    if (!name.trim()) return setAdding(false);
    setBusy(true);
    setError('');
    try {
      const p = await addProject(name.trim());
      onChange(p.id);
      setAdding(false);
      setName('');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (adding) {
    return (
      <div className={className}>
        <div className="flex gap-2">
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                save();
              }
              if (e.key === 'Escape') setAdding(false);
            }}
            placeholder={useMonday ? 'שם הפרויקט (למשל AI) — יישמר כאן, לא במאנדיי' : 'שם הפרויקט החדש'}
            className="w-full border rounded p-2"
          />
          <button type="button" onClick={save} disabled={busy} className="px-3 rounded bg-emerald-600 text-white text-sm disabled:opacity-50">
            {busy ? '…' : 'הוסף'}
          </button>
          <button type="button" onClick={() => setAdding(false)} className="px-2 rounded border text-sm text-gray-600">
            ביטול
          </button>
        </div>
        {error && <p className="text-red-600 text-xs mt-1">{error}</p>}
      </div>
    );
  }

  const listed = options.some((o) => o.value === value);
  const picked = projects.find((p) => p.id === value);
  return (
    <div className={`flex items-center gap-2 ${className}`}>
      {picked && <span className={`w-3 h-3 rounded-full shrink-0 ${projectColor(picked.color).bar}`} />}
      <select
        className="w-full border rounded p-2"
        value={value || ''}
        disabled={busy}
        onChange={async (e) => {
          const v = e.target.value;
          if (v === NEW) return setAdding(true);
          if (v.startsWith(MONDAY)) {
            setBusy(true);
            setError('');
            try {
              onChange((await projectFromMonday(v.slice(MONDAY.length))).id);
            } catch (err) {
              setError(err.message);
            } finally {
              setBusy(false);
            }
            return;
          }
          onChange(v || null);
        }}
      >
        <option value="">{fromBoard && monday === null ? 'טוען את הפרויקטים ממאנדיי…' : 'ללא פרויקט'}</option>
        {value && !listed && <option value={value}>{picked?.name || currentName || 'פרויקט'}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.name}
          </option>
        ))}
        {/* a project that isn't on monday can always be typed in by hand (Haim, 2026-12-20) */}
        <option value={NEW}>{useMonday ? '+ פרויקט ידני (לא ממאנדיי)…' : '+ פרויקט חדש…'}</option>
      </select>
      {busy && <span className="text-xs text-gray-500 shrink-0">שומר…</span>}
      {error && <span className="text-xs text-red-600">{error}</span>}
    </div>
  );
}

// The project's pill on a card / in a row.
export function ProjectPill({ name, color, className = '' }) {
  if (!name) return null;
  return (
    <span className={`inline-block text-xs px-2 py-0.5 rounded-full border whitespace-nowrap ${projectColor(color).pill} ${className}`}>
      📁 {name}
    </span>
  );
}
