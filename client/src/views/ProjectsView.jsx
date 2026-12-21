import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import PageFrame from '../components/PageFrame.jsx';

// "פרויקטים" (Haim, 2026-12-17): the business's projects from its monday.com board — each project
// with its status, and each of its items (פריטים) with its station (shown as "סטטוס"), its notes and
// the date it was last updated. The notes are written here and saved to the item's "הערות" column on
// the main monday board, so the next load reads them back from there. Later projects are to be
// linked to tasks. Server: routes/projectRoutes.js, services/mondayProjects.js. The board is set here
// by the business admin (⚙️ לוח מאנדיי).

const NO_STATION = 'ללא תחנה';

// "2026-12-22" → "22.12.26"
function formatDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  return m ? `${m[3]}.${m[2]}.${m[1].slice(2)}` : iso || '';
}

// By the item's number (server: splitItemNumber) — 1, 2, … 10, "6.1" after 6 — items without one last.
function byNumber(a, b) {
  const x = a.sortKey || [];
  const y = b.sortKey || [];
  if (!x.length !== !y.length) return x.length ? -1 : 1;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? -1) - (y[i] ?? -1);
    if (d) return d;
  }
  return (a.number || '').localeCompare(b.number || '', 'he') || (a.title || a.name).localeCompare(b.title || b.name, 'he');
}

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

// An item's notes: click to write; saved to monday when the box loses focus (or Ctrl+Enter), Esc cancels.
function NoteCell({ item, canEdit, onSaved }) {
  const notes = item.details?.notes || '';
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(notes);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const editable = canEdit && item.mainId;

  async function save() {
    if (value.trim() === notes.trim()) {
      setEditing(false);
      return;
    }
    setSaving(true);
    setError('');
    try {
      const saved = await api.saveProjectNote(item.mainId, value, item.name);
      onSaved(saved);
      setEditing(false);
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  if (editing) {
    return (
      <div className="w-full">
        <textarea
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => !saving && save()}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setValue(notes);
              setError('');
              setEditing(false);
            } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              save();
            }
          }}
          disabled={saving}
          rows={Math.min(14, Math.max(3, value.split('\n').reduce((n, line) => n + Math.ceil((line.length || 1) / 60), 0) + 1))}
          maxLength={2000}
          placeholder="הערה לפריט…"
          className="w-full resize-y rounded-md border border-teal-300 px-2 py-1 text-xs leading-5 focus:outline-none focus:ring-1 focus:ring-teal-500"
        />
        <div className="text-[11px] text-gray-400">{saving ? 'שומר במאנדיי…' : 'נשמר כשיוצאים מהתיבה · Esc לביטול'}</div>
        {error && <div className="text-[11px] text-red-600">{error}</div>}
      </div>
    );
  }
  if (!editable) return <div className="whitespace-pre-line text-xs leading-5 text-gray-600">{notes}</div>;
  return (
    <button
      type="button"
      onClick={() => {
        setValue(notes);
        setEditing(true);
      }}
      title="לחצו לכתיבת הערה — נשמרת במאנדיי"
      className="block w-full whitespace-pre-line rounded px-1 -mx-1 text-right text-xs leading-5 text-gray-600 hover:bg-teal-50"
    >
      {notes || <span className="text-gray-300">+ הערה</span>}
    </button>
  );
}

// The stations in monday's order (for the picker and the kanban's columns).
const stationOrder = (stations) =>
  Object.entries(stations)
    .sort((a, b) => (a[1].order ?? 999) - (b[1].order ?? 999))
    .map(([label]) => label);

// An item's station: click the tag to pick another — saved to monday (Haim, 2026-12-21).
function StationCell({ item, stations, canEdit, onChange }) {
  const [open, setOpen] = useState(false);
  const color = item.station === NO_STATION ? '' : stations[item.station]?.color;
  if (!canEdit) return <Pill label={item.station} color={color} />;
  return (
    <div className="relative inline-block">
      <button type="button" onClick={() => setOpen((v) => !v)} title="לחצו לשינוי התחנה — נשמר במאנדיי" className="inline-flex items-center gap-1">
        <Pill label={item.station} color={color} />
        <span className="text-[10px] text-gray-400">▾</span>
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="absolute right-0 z-20 mt-1 max-h-72 w-48 overflow-y-auto rounded-lg border border-gray-200 bg-white p-1 shadow-lg">
            {stationOrder(stations).map((label) => (
              <button
                key={label}
                type="button"
                onClick={() => {
                  setOpen(false);
                  if (label !== item.station) onChange(item, label);
                }}
                className={`flex w-full items-center rounded px-2 py-1 text-right hover:bg-gray-50 ${label === item.station ? 'bg-gray-50' : ''}`}
              >
                <Pill label={label} color={stations[label]?.color} />
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// A project's items as a kanban by station: a column per station in monday's order; drag a card to
// another column to change its station in monday (Haim, 2026-12-21).
function StationKanban({ items, stations, canEdit, onChange, hideEmpty }) {
  const [over, setOver] = useState(null);
  // "הסתר תחנות ריקות" (Haim, 2026-12-21): only the stations with items
  const cols = stationOrder(stations).filter((l) => !hideEmpty || items.some((it) => it.station === l));
  if (items.some((it) => it.station === NO_STATION)) cols.unshift(NO_STATION);
  return (
    <div className="flex gap-2 overflow-x-auto py-2">
      {cols.map((label) => {
        const list = items.filter((it) => it.station === label);
        const color = label === NO_STATION ? '#c4c4c4' : stations[label]?.color || '#c4c4c4';
        return (
          <div
            key={label}
            onDragOver={(e) => {
              if (!canEdit || label === NO_STATION) return;
              e.preventDefault();
              setOver(label);
            }}
            onDragLeave={() => setOver((o) => (o === label ? null : o))}
            onDrop={(e) => {
              e.preventDefault();
              setOver(null);
              const it = items.find((x) => x.id === e.dataTransfer.getData('text/plain'));
              if (it && it.station !== label) onChange(it, label);
            }}
            className={`flex w-max shrink-0 flex-col rounded-lg bg-gray-50 ${list.length ? 'max-w-[10rem]' : ''} ${over === label ? 'ring-2 ring-teal-500' : ''}`}
          >
            <div className="flex items-center justify-between gap-2 whitespace-nowrap rounded-t-lg px-2 py-1.5 text-xs font-semibold" style={{ backgroundColor: color, color: textOn(color) }}>
              <span>{label}</span>
              <span>{list.length}</span>
            </div>
            <div className="flex min-h-[3rem] flex-col gap-1.5 p-1">
              {list.map((it) => (
                <div
                  key={it.id}
                  draggable={canEdit}
                  onDragStart={(e) => e.dataTransfer.setData('text/plain', it.id)}
                  className={`rounded-md border border-gray-200 bg-white px-1.5 py-1 text-xs leading-4 shadow-sm ${canEdit ? 'cursor-grab active:cursor-grabbing' : ''}`}
                >
                  <div className="text-gray-800">
                    {it.number && <b className="ml-1 font-semibold">{it.number}</b>}
                    {it.title ?? it.name}
                  </div>
                  {it.details?.notes && <div className="mt-1 line-clamp-3 whitespace-pre-line text-[11px] text-gray-500">{it.details.notes}</div>}
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// How ready a project is, 0–1 (Haim, 2026-12-17: the projects are listed least ready first): each
// item's station along monday's station order up to "תם ונשלם" (0 = "מדידות" (else the first station), 1 = done;
// "פרויקט סגור" counts as done), averaged over the items. Items on hold or cancelled (stations after
// "תם ונשלם") are left out; an item without a station counts as 0. null = nothing to count.
function readiness(items, stations) {
  const orders = Object.values(stations).map((s) => s.order).filter((o) => o != null && o < 999);
  if (!orders.length) return null;
  const doneLabel = Object.keys(stations).find((l) => /תם ונשלם/.test(l));
  const done = doneLabel ? stations[doneLabel].order : Math.max(...orders);
  // "מדידות" is the starting point (0%) — stations before it count as 0 too; the percent starts
  // after it (Haim, 2026-12-21). A board with no such station starts at its first station.
  // (the last of them when there are several, e.g. "לפני מדידה" and "מדידות")
  const measureOrders = Object.keys(stations)
    .filter((l) => /מדיד/.test(l) && stations[l].order != null && stations[l].order < done)
    .map((l) => stations[l].order);
  const first = measureOrders.length ? Math.max(...measureOrders) : Math.min(...orders);
  const span = Math.max(1, done - first);
  const scores = [];
  for (const it of items) {
    const o = stations[it.station]?.order;
    if (o == null) scores.push(0);
    else if (o <= done) scores.push(Math.max(0, o - first) / span);
    else if (/סגור/.test(it.station)) scores.push(1);
  }
  return scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null;
}

// A project's items by station, as one horizontal bar: a segment per station, its width its share
// of the items, in monday's station order and colors (as the station tags). Hover = name + count.
function StationBar({ items, stations }) {
  if (!items.length) return null;
  const counts = {};
  items.forEach((it) => (counts[it.station] = (counts[it.station] || 0) + 1));
  const parts = Object.entries(counts)
    .map(([station, n]) => ({ station, n, color: station === NO_STATION ? '#c4c4c4' : stations[station]?.color || '#c4c4c4' }))
    .sort((a, b) => (stations[a.station]?.order ?? 999) - (stations[b.station]?.order ?? 999));
  const label = parts.map((p) => `${p.station}: ${p.n}`).join(', ');
  return (
    <span role="img" aria-label={`תחנות: ${label}`} className="flex h-3 w-44 shrink-0 gap-[2px] overflow-hidden rounded sm:w-56" dir="rtl">
      {parts.map((p) => (
        <span
          key={p.station}
          title={`${p.station}: ${p.n} (${Math.round((p.n / items.length) * 100)}%)`}
          style={{ flexGrow: p.n, flexBasis: 0, backgroundColor: p.color }}
          className="min-w-[4px] first:rounded-r last:rounded-l hover:opacity-80"
        />
      ))}
    </span>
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
  const [showEmpty, setShowEmpty] = useState(false);
  const [open, setOpen] = useState(() => new Set());
  const [asList, setAsList] = useState(() => new Set()); // projects shown as a list (the kanban is the default)
  const [stationError, setStationError] = useState('');
  const [hideEmpty, setHideEmpty] = useState(false); // kanban: hide the stations with no items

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
  const colorOf = (s) => stations[s]?.color;
  // the item details from the main board (server: DETAIL_FIELDS in services/mondayProjects.js)
  const detailKeys = new Set((data?.detailFields || []).map((f) => f.key));
  const has = (key) => detailKeys.has(key);

  // a note saved to monday → shown on every item of that main board row
  const noteSaved = (mainId, saved) =>
    setData((d) => ({
      ...d,
      projects: d.projects.map((p) => ({
        ...p,
        items: p.items.map((it) => (it.mainId === mainId ? { ...it, details: { ...it.details, ...saved } } : it)),
      })),
    }));

  // a station picked on the screen: shown at once, saved to monday, put back if monday refused
  const setStation = (subId, station) =>
    setData((d) => ({
      ...d,
      projects: d.projects.map((p) => ({ ...p, items: p.items.map((it) => (it.id === subId ? { ...it, station } : it)) })),
    }));
  async function changeStation(item, station) {
    const before = item.station;
    setStationError('');
    setStation(item.id, station);
    try {
      await api.saveProjectStation(item.id, item.mainId, station, item.name);
    } catch (e) {
      setStation(item.id, before);
      setStationError(`${item.name}: ${e.message}`);
    }
  }

  const projects = data?.projects || [];
  const emptyCount = projects.filter((p) => !p.items.length).length;

  const visible = useMemo(() => {
    const s = q.trim().toLowerCase();
    return projects
      .filter((p) => {
        if (!showEmpty && !p.items.length) return false;
        return !s || p.name.toLowerCase().includes(s) || p.items.some((it) => it.name.toLowerCase().includes(s));
      })
      .map((p) => ({ ...p, ready: readiness(p.items, stations) }))
      // least ready first; projects with nothing to count last
      .sort((a, b) => (a.ready ?? 2) - (b.ready ?? 2) || a.name.localeCompare(b.name, 'he'));
  }, [data, q, showEmpty]); // eslint-disable-line react-hooks/exhaustive-deps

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
        {scope === 'all' ? 'רק בעבודה' : 'כולל סגורים'}
      </button>
      <button
        onClick={() => load(true)}
        disabled={loading}
        title="קורא מחדש את הלוח ממאנדיי עכשיו"
        className="flex items-center gap-1.5 rounded-lg border border-teal-600 px-3 py-1.5 text-sm text-teal-700 hover:bg-teal-50 disabled:opacity-60"
      >
        <span className={loading ? 'inline-block animate-spin' : 'inline-block'}>⟳</span>
        {loading ? 'מרענן...' : 'רענון'}
      </button>
      {settings.can_edit && (
        <button onClick={() => setEditing((v) => !v)} title="איזה לוח במאנדיי" className="rounded-lg px-2 py-1.5 text-sm hover:bg-gray-100">
          ⚙️ לוח מאנדיי
        </button>
      )}
    </div>
  ) : null;

  const subtitle = data
    ? `${data.board.name} · ${visible.length} פרויקטים · ${projects.reduce((n, p) => n + p.items.length, 0)} פריטים${
        data.currentGroups?.length ? ` · רק בעבודה (${data.currentGroups.join(', ')})` : ''
      }`
    : 'הפרויקטים מלוח מאנדיי — הסטטוס של כל פרויקט ושל כל פריט, עם הערות';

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
                const items = [...p.items].sort(byNumber);
                return (
                  <div key={p.id} className={`overflow-hidden rounded-lg border ${isOpen ? 'border-teal-300' : 'border-gray-200'}`}>
                    <button
                      type="button"
                      onClick={() => toggle(p.id)}
                      className={`flex w-full flex-wrap items-center gap-2 px-3 py-2.5 text-right ${isOpen ? 'bg-teal-50' : 'bg-white hover:bg-gray-50'}`}
                    >
                      <span className="w-4 text-xs text-gray-400">{isOpen ? '▲' : '▼'}</span>
                      <span className="w-52 truncate text-sm font-semibold text-gray-800" title={p.name}>{p.name}</span>
                      <span className="flex w-20">{p.status && <Pill label={p.status} color={data.statusColors?.[p.status]} />}</span>
                      <span className="w-16 text-xs text-gray-400">
                        {p.items.length ? `${p.items.length} פריטים` : 'אין פריטים'}
                      </span>
                      <StationBar items={p.items} stations={stations} />
                      <span className="w-9 text-xs tabular-nums text-gray-500" title="מוכנות: ממוצע התחנות של הפריטים בדרך ל״תם ונשלם״">
                        {p.ready != null ? `${Math.round(p.ready * 100)}%` : ''}
                      </span>
                      {data.scope === 'all' && p.group && <span className="text-xs text-gray-400">{p.group}</span>}
                    </button>
                    {isOpen && (
                      <div className="border-t border-teal-100 bg-white px-3 pb-2">
                        <div className="mt-2 inline-flex overflow-hidden rounded-lg border-2 border-teal-700">
                          {[['kanban', 'קנבן'], ['list', 'רשימה']].map(([key, label]) => {
                            const active = (key === 'list') === asList.has(p.id);
                            return (
                              <button
                                key={key}
                                type="button"
                                onClick={() =>
                                  setAsList((prev) => {
                                    const next = new Set(prev);
                                    key === 'list' ? next.add(p.id) : next.delete(p.id);
                                    return next;
                                  })
                                }
                                className={`px-5 py-1.5 text-sm font-semibold ${active ? 'bg-teal-700 text-white' : 'bg-white text-teal-800 hover:bg-teal-50'}`}
                              >
                                {label}
                              </button>
                            );
                          })}
                        </div>
                        {!asList.has(p.id) && (
                          <button
                            type="button"
                            onClick={() => setHideEmpty((v) => !v)}
                            className={`mr-2 rounded-lg border px-3 py-1.5 text-sm ${hideEmpty ? 'border-gray-700 bg-gray-700 text-white' : 'border-gray-300 text-gray-700 hover:bg-gray-100'}`}
                          >
                            {hideEmpty ? 'הצג תחנות ריקות' : 'הסתר תחנות ריקות'}
                          </button>
                        )}
                        {stationError && <div className="mt-1 text-xs text-red-600">שינוי התחנה לא נשמר — {stationError}</div>}
                        {!asList.has(p.id) ? (
                          <StationKanban items={items} stations={stations} canEdit={data.canEditStation} onChange={changeStation} hideEmpty={hideEmpty} />
                        ) : (
                        <div className="overflow-x-auto">
                          <table className="text-sm">
                            <thead>
                              <tr className="whitespace-nowrap text-right text-xs text-gray-500">
                                <th className="py-2 pl-6 font-medium">פריט</th>
                                <th className="py-2 pl-4 font-medium">סטטוס</th>
                                {has('notes') && <th className="w-[30rem] min-w-[18rem] py-2 pl-4 font-medium">הערות</th>}
                                {has('updated') && <th className="py-2 font-medium">עודכן</th>}
                              </tr>
                            </thead>
                            <tbody>
                              {items.map((it) => {
                                const d = it.details || {};
                                const stale = d.updated && Date.now() - new Date(d.updated).getTime() > 14 * 86400000;
                                return (
                                  <tr key={it.id} className="border-t border-gray-100 align-top">
                                    <td className="py-2 pl-6 text-gray-700">
                                      {it.number && <b className="ml-1.5 font-semibold text-gray-900">{it.number}</b>}
                                      {it.title ?? it.name}
                                    </td>
                                    <td className="py-2 pl-4">
                                      <StationCell item={it} stations={stations} canEdit={data.canEditStation} onChange={changeStation} />
                                    </td>
                                    {has('notes') && (
                                      <td className="w-[30rem] min-w-[18rem] py-2 pl-4">
                                        <NoteCell item={it} canEdit={data.canEditNotes} onSaved={(saved) => noteSaved(it.mainId, saved)} />
                                      </td>
                                    )}
                                    {has('updated') && (
                                      <td className={`whitespace-nowrap py-2 text-xs ${stale ? 'text-red-600' : 'text-gray-400'}`}
                                        title={stale ? 'לא עודכן יותר משבועיים' : undefined}>
                                        {d.updated ? formatDate(d.updated) : ''}
                                      </td>
                                    )}
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                        )}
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
