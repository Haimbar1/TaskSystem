import { useEffect, useState } from 'react';
import { api } from '../api.js';

// "העבר לעסק אחר": a meeting recorded in the wrong business moves to another one, and its participants are
// picked again from the new business's people (Haim, 2026-12-15). People of this business who are also in
// the new one (same e-mail, else same name) start checked; guests from outside the system stay as they are.
export default function MoveMeetingDialog({ meeting, users, onClose, onMoved }) {
  const [targets, setTargets] = useState(null);
  const [tenantId, setTenantId] = useState('');
  const [people, setPeople] = useState(null);
  const [picked, setPicked] = useState(new Set());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.getMeetingMoveTargets().then(setTargets).catch((e) => setError(e.message));
  }, []);

  useEffect(() => {
    if (!tenantId) return;
    setPeople(null);
    setError('');
    api
      .getMeetingMoveTargetUsers(tenantId)
      .then((list) => {
        setPeople(list);
        const was = meeting.participants.filter((p) => p.user_id).map((p) => users.find((u) => u.id === p.user_id) || { name: p.name });
        const emails = new Set(was.map((u) => (u.email || '').toLowerCase()).filter(Boolean));
        const names = new Set(was.map((u) => (u.name || '').trim()).filter(Boolean));
        setPicked(new Set(list.filter((u) => (u.email && emails.has(u.email.toLowerCase())) || names.has((u.name || '').trim())).map((u) => u.id)));
      })
      .catch((e) => setError(e.message));
  }, [tenantId]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (id) => setPicked((s) => {
    const n = new Set(s);
    n.has(id) ? n.delete(id) : n.add(id);
    return n;
  });
  const guests = meeting.participants.filter((p) => !p.user_id && (p.name || '').trim());
  const hasTasks = meeting.items.some((i) => i.task_id);

  const move = async () => {
    setBusy(true);
    setError('');
    try {
      const participants = [
        ...people.filter((u) => picked.has(u.id)).map((u) => ({ user_id: u.id, name: u.name })),
        ...guests.map((g) => ({ user_id: null, name: g.name, phone: g.phone || '' })),
      ];
      const r = await api.moveMeeting(meeting.id, { tenant_id: tenantId, participants });
      onMoved(r);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 space-y-4" dir="rtl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">העברת הפגישה לעסק אחר</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-700 text-xl leading-none">✕</button>
        </div>

        {targets === null && !error && <div className="text-sm text-gray-500">טוען עסקים…</div>}
        {targets && targets.length === 0 && <div className="text-sm text-gray-600">אין עסק אחר שאפשר להעביר אליו.</div>}
        {targets && targets.length > 0 && (
          <label className="block text-sm">
            <span className="text-gray-700">לאיזה עסק להעביר?</span>
            <select value={tenantId} onChange={(e) => setTenantId(e.target.value)} className="mt-1 w-full border rounded px-2 py-1.5 bg-white">
              <option value="">בחרו עסק…</option>
              {targets.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          </label>
        )}

        {tenantId && people === null && !error && <div className="text-sm text-gray-500">טוען את האנשים בעסק…</div>}
        {tenantId && people && (
          <div className="text-sm">
            <div className="text-gray-700 mb-1">משתתפים מהעסק החדש</div>
            {people.length === 0 ? (
              <div className="text-gray-500">אין אנשים בעסק הזה עדיין.</div>
            ) : (
              <div className="border rounded p-2 grid grid-cols-2 gap-1">
                {people.map((u) => (
                  <label key={u.id} className="flex items-center gap-1.5">
                    <input type="checkbox" checked={picked.has(u.id)} onChange={() => toggle(u.id)} />
                    <span>{u.name}</span>
                    {!u.phone && <span className="text-xs text-amber-600">אין טלפון</span>}
                  </label>
                ))}
              </div>
            )}
            {guests.length > 0 && <div className="text-xs text-gray-500 mt-1">אורחים מחוץ למערכת עוברים כמו שהם: {guests.map((g) => g.name).join(', ')}</div>}
          </div>
        )}

        <ul className="text-xs text-gray-500 list-disc pr-4 space-y-0.5">
          <li>הסיכום, התמלול והאינפוגרפיקה עוברים עם הפגישה.</li>
          <li>אחראים לנקודות לביצוע נשמרים אם הם גם בעסק החדש; אחרת יישארו ריקים להשלמה.</li>
          {hasTasks && <li>משימות שכבר נוצרו מהפגישה נשארות בעסק הנוכחי.</li>}
          <li>אחרי ההעברה הפגישה תופיע ברשימת הפגישות של העסק החדש.</li>
        </ul>

        {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded p-2">{error}</div>}

        <div className="flex gap-2 justify-end pt-1">
          <button onClick={onClose} className="px-4 py-2 rounded-lg border text-sm">ביטול</button>
          <button
            disabled={busy || !tenantId || !people}
            onClick={move}
            className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-600 disabled:opacity-40 text-white text-sm font-medium"
          >
            {busy ? 'מעביר…' : 'העבר את הפגישה'}
          </button>
        </div>
      </div>
    </div>
  );
}
