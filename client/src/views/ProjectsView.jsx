import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import PageFrame from '../components/PageFrame.jsx';

// "פרויקטים" (Haim, 2026-12-17): the business's projects from its monday.com board — each project
// with its status, and each of its items (פריטים) with the station (תחנה) it is at. Read only for
// now; later projects are to be linked to tasks. Server: routes/projectRoutes.js,
// services/mondayProjects.js. The board is set here by the business admin (⚙️ לוח מאנדיי).

const NO_STATION = 'ללא תחנה';

function textOn(hex) {
  if (!/^#[0-9a-f]{6}$/i.test(hex || '')) return '#fff';
  const n = parseInt(hex.slice(1), 16);
  const lum = ((n >> 16) & 255) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114;
  return lum > 160 ? '#323338' : '#fff';
}

function Pill({ label, color, count, active, onClick }) {
  const bg = color || '#c4c4c4';
  const Tag = onClick ? 'button' : 'span';
  return (
    <Tag
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      style={{ backgroundColor: bg, color: textOn(bg) }}
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${
        active ? 'ring-2 ring-offset-1 ring-gray-800' : ''
      } ${onClick ? 'cursor-pointer hover:opacity-90' : ''}`}
    >
      {label}
      {count != null && <b>{count}</b>}
    </Tag>
  );
}

function BoardSettings({ boardId, onSaved, onCancel }) {
  const [value, setValue] = useState(boardId || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    setSaving(true);
    setError('');
    try {
      await api.saveProjectsSettings({ board_id: value });
      onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="rounded-lg border border-teal-200 bg-teal-50/50 p-3 mb-3">
      <div className="text-sm font-medium text-gray-700 mb-1">לוח הפרויקטים במאנדיי</div>
      <p className="text-xs text-gray-500 mb-2">
        מספר הלוח מופיע בכתובת שלו במאנדיי: monday.com/boards/<b>מספר</b>. בלוח: פריט לכל פרויקט, עמודת "סטטוס פרויקט",
        ותתי־פריטים (הפריטים של הפרויקט) עם עמודת "תחנה".
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="למשל 7187344699"
          dir="ltr"
          className="w-48 rounded-lg border px-3 py-1.5 text-sm"
        />
        <button onClick={save} disabled={saving} className="rounded-lg bg-teal-700 px-3 py-1.5 text-sm text-white hover:bg-teal-600 disabled:opacity-50">
          {saving ? 'שומר…' : 'שמירה'}
        </button>
        {onCancel && (
          <button onClick={onCancel} className="rounded-lg px-3 py-1.5 text-sm text-gray-600 hover:bg-gray-100">
            ביטול
          </button>
        )}
      </div>
      {error && <div className="mt-2 text-xs text-red-600">{error}</div>}
    </div>
  );
}

export default function ProjectsView() {
  const [settings, setSettings] = useState(null); // { board_id, can_edit }
  const [editing, setEditing] = useState(false);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [scope, setScope] = useState('active');
  const [q, setQ] = useState('');
  const [stationFilter, setStationFilter] = useState('');
  const [showEmpty, setShowEmpty] = useState(false);
  const [open, setOpen] = useState(() => new Set());

  const loadSettings = () => api.getProjectsSettings().then(setSettings).catch((e) => setError(e.message));
  useEffect(() => {
    loadSettings();
  }, []);

  function load(fresh = false) {
    if (!settings?.board_id) return;
    setLoading(true);
    setError('');
    api
      .getProjects({ scope, fresh })
      .then(setData)
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }
  useEffect(() => {
    load();
  }, [settings?.board_id, scope]); // eslint-disable-line react-hooks/exhaustive-deps

  const stations = data?.stations || {};
  const order = (s) => stations[s]?.order ?? 999;
  const colorOf = (s) => stations[s]?.color;
  const byStation = (a, b) => order(a[0]) - order(b[0]);

  const projects = data?.projects || [];
  const emptyCount = projects.filter((p) => !p.items.length).length;
  const totals = useMemo(() => {
    const t = {};
    projects.forEach((p) => p.items.forEach((it) => (t[it.station] = (t[it.station] || 0) + 1)));
    return Object.entries(t).sort(byStation);
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const visible = useMemo(() => {
    const s = q.trim().toLowerCase();
    return projects.filter((p) => {
      if (!showEmpty && !p.items.length) return false;
      if (stationFilter && !p.items.some((it) => it.station === stationFilter)) return false;
      return !s || p.name.toLowerCase().includes(s) || p.items.some((it) => it.name.toLowerCase().includes(s));
    });
  }, [data, q, stationFilter, showEmpty]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (id) =>
    setOpen((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });

  const actions = settings?.board_id ? (
    <div className="flex flex-wrap items-center gap-2">
      {emptyCount > 0 && (
        <button
          onClick={() => setShowEmpty((v) => !v)}
          title="פרויקטים בלוח שאין בהם פריטים (לרוב רשומות כפולות)"
          className={`rounded-lg px-3 py-1.5 text-sm ${showEmpty ? 'bg-gray-700 text-white' : 'text-gray-600 hover:bg-gray-100'}`}
        >
          {showEmpty ? 'הסתר ריקים' : `הצג ריקים (${emptyCount})`}
        </button>
      )}
      <button
        onClick={() => setScope((s) => (s === 'active' ? 'all' : 'active'))}
        disabled={loading}
        className={`rounded-lg px-3 py-1.5 text-sm ${scope === 'all' ? 'bg-gray-700 text-white' : 'text-gray-600 hover:bg-gray-100'}`}
      >
        {scope === 'all' ? 'רק פעילים' : 'כולל סגורים'}
      </button>
      <button onClick={() => load(true)} disabled={loading} title="רענון ממאנדיי" className="rounded-lg px-2 py-1.5 text-sm hover:bg-gray-100 disabled:opacity-50">
        🔄
      </button>
      {settings.can_edit && (
        <button onClick={() => setEditing((v) => !v)} title="איזה לוח במאנדיי" className="rounded-lg px-2 py-1.5 text-sm hover:bg-gray-100">
          ⚙️ לוח מאנדיי
        </button>
      )}
    </div>
  ) : null;

  const subtitle = data
    ? `${data.board.name} · ${visible.length} פרויקטים · ${projects.reduce((n, p) => n + p.items.length, 0)} פריטים`
    : 'הפרויקטים מלוח מאנדיי — הסטטוס של כל פרויקט והתחנה של כל פריט';

  return (
    <PageFrame title="פרויקטים" subtitle={subtitle} actions={actions}>
      {settings && !settings.board_id ? (
        settings.can_edit ? (
          <BoardSettings boardId="" onSaved={loadSettings} />
        ) : (
          <div className="py-10 text-center text-sm text-gray-500">עדיין לא הוגדר לוח פרויקטים במאנדיי. מנהל העסק מגדיר אותו במסך הזה.</div>
        )
      ) : (
        <>
          {editing && (
            <BoardSettings
              boardId={settings?.board_id}
              onSaved={() => {
                setEditing(false);
                setData(null);
                loadSettings();
              }}
              onCancel={() => setEditing(false)}
            />
          )}

          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="🔍 חיפוש לפי שם פרויקט או פריט…"
            className="mb-3 w-full rounded-lg border px-3 py-2 text-sm"
          />

          {totals.length > 0 && (
            <div className="mb-3 flex flex-wrap items-center gap-1.5">
              {totals.map(([st, n]) => (
                <Pill key={st} label={st} count={n} color={colorOf(st)} active={stationFilter === st} onClick={() => setStationFilter(stationFilter === st ? '' : st)} />
              ))}
              {stationFilter && (
                <button onClick={() => setStationFilter('')} className="px-2 text-xs text-gray-500 hover:text-gray-800">
                  נקה סינון ✕
                </button>
              )}
            </div>
          )}

          {error ? (
            <div className="py-8 text-center">
              <div className="mb-3 text-sm text-red-600">{error}</div>
              <button onClick={() => load(true)} className="rounded-lg bg-teal-700 px-3 py-1.5 text-sm text-white hover:bg-teal-600">
                נסה שוב
              </button>
            </div>
          ) : !data || loading ? (
            <div className="py-12 text-center text-sm text-gray-500">טוען פרויקטים ממאנדיי…</div>
          ) : visible.length === 0 ? (
            <div className="py-12 text-center text-sm text-gray-400">לא נמצאו פרויקטים</div>
          ) : (
            <div className="space-y-1.5">
              {visible.map((p) => {
                const isOpen = open.has(p.id);
                const counts = {};
                p.items.forEach((it) => (counts[it.station] = (counts[it.station] || 0) + 1));
                const items = p.items
                  .filter((it) => !stationFilter || it.station === stationFilter)
                  .sort((a, b) => order(a.station) - order(b.station) || a.name.localeCompare(b.name, 'he'));
                return (
                  <div key={p.id} className={`overflow-hidden rounded-lg border ${isOpen ? 'border-teal-300' : 'border-gray-200'}`}>
                    <button
                      type="button"
                      onClick={() => toggle(p.id)}
                      className={`flex w-full flex-wrap items-center gap-2 px-3 py-2.5 text-right ${isOpen ? 'bg-teal-50' : 'bg-white hover:bg-gray-50'}`}
                    >
                      <span className="w-4 text-xs text-gray-400">{isOpen ? '▲' : '▼'}</span>
                      <span className="min-w-[140px] text-sm font-semibold text-gray-800">{p.name}</span>
                      {p.status && <Pill label={p.status} color={data.statusColors?.[p.status]} />}
                      {data.scope === 'all' && p.group && <span className="text-xs text-gray-400">{p.group}</span>}
                      <span className="flex flex-1 flex-wrap justify-end gap-1">
                        {Object.entries(counts)
                          .sort(byStation)
                          .map(([st, n]) => (
                            <Pill key={st} label={st} count={n} color={colorOf(st)} />
                          ))}
                        {!p.items.length && <span className="text-xs text-gray-400">אין פריטים</span>}
                      </span>
                    </button>
                    {isOpen && (
                      <div className="border-t border-teal-100 bg-white px-3 pb-2">
                        <table className="w-full text-sm">
                          <thead>
                            <tr className="text-right text-xs text-gray-500">
                              <th className="py-2 font-medium">פריט</th>
                              <th className="w-44 py-2 font-medium">תחנה</th>
                            </tr>
                          </thead>
                          <tbody>
                            {items.map((it) => (
                              <tr key={it.id} className="border-t border-gray-100">
                                <td className="py-2 pl-3 text-gray-700">{it.name}</td>
                                <td className="py-2">
                                  <Pill label={it.station} color={it.station === NO_STATION ? '' : colorOf(it.station)} />
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        <a href={p.url} target="_blank" rel="noreferrer" className="mt-1 inline-block text-xs text-teal-700 hover:underline">
                          פתח במאנדיי ↗
                        </a>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </PageFrame>
  );
}
