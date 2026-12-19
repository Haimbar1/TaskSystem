import { useState } from 'react';
import { useTaskProjects, addProject, projectColor } from '../lib/taskProjects.js';

const NEW = '__new__';

// The "פרויקט" box (Haim, 2026-12-19): in the task window and on a meeting. Picks one of the
// business's projects, none, or "+ פרויקט חדש…", which asks for a name in place and adds it.
// A task whose project was put away still shows it (with "(בארכיון)") until another is picked.
export default function ProjectPicker({ value, onChange, currentName = '', className = '' }) {
  const [projects] = useTaskProjects();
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
            placeholder="שם הפרויקט החדש"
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

  const listed = projects.some((p) => p.id === value);
  const picked = projects.find((p) => p.id === value);
  return (
    <div className={`flex items-center gap-2 ${className}`}>
      {picked && <span className={`w-3 h-3 rounded-full shrink-0 ${projectColor(picked.color).bar}`} />}
      <select
        className="w-full border rounded p-2"
        value={value || ''}
        onChange={(e) => (e.target.value === NEW ? setAdding(true) : onChange(e.target.value || null))}
      >
        <option value="">ללא פרויקט</option>
        {value && !listed && <option value={value}>{currentName || 'פרויקט'} (בארכיון)</option>}
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
        <option value={NEW}>+ פרויקט חדש…</option>
      </select>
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
