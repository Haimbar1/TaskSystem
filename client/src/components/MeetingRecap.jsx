import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';

// "✨ תקציר" at the top of a meeting (Haim, 2026-12-17: "when I open a meeting later I don't remember a
// thing"): what it was about, who took part, the main points and the decisions — with how far its
// tasks got. Made by AI the first time the meeting is opened (server: POST /api/meetings/:id/recap) and
// kept; "🔄 תקציר חדש" makes it again, and it says so when the summary changed since.
// users + onAddParticipant(user): "+ הוספת משתתף" next to the participants — a meeting is seen only by its
// participants and whoever recorded it, so adding someone here lets them see it (Haim, 2026-12-20).
export default function MeetingRecap({ meeting, taskCount, onOpenTasks, users = [], onAddParticipant }) {
  const [recap, setRecap] = useState(meeting.recap || null);
  const [state, setState] = useState(''); // '' | 'making' | error text
  const [stale, setStale] = useState(false);
  const asked = useRef(false);
  const hasSource = !!(meeting.summary?.trim() || meeting.transcript?.trim());

  async function make(force) {
    setState('making');
    try {
      const r = await api.makeMeetingRecap(meeting.id, force);
      setRecap(r.recap);
      setStale(false);
      setState('');
    } catch (e) {
      setState(e.message || 'יצירת התקציר נכשלה');
    }
  }

  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    if (!meeting.recap) {
      if (hasSource) make(false);
    } else {
      api.getMeetingRecapBasis(meeting.id).then((r) => setStale(r.basis !== meeting.recap.based_on)).catch(() => {});
    }
  }, [meeting.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!hasSource && !recap) return null;
  const people = (meeting.participants || []).map((p) => p.name).filter(Boolean);
  const addable = onAddParticipant ? users.filter((u) => !(meeting.participants || []).some((p) => p.user_id === u.id)) : [];

  return (
    <div className="rounded-xl border border-violet-200 bg-gradient-to-l from-violet-50 via-white to-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-bold text-violet-900">✨ תקציר הישיבה</div>
        <div className="flex items-center gap-2 text-xs">
          {stale && state !== 'making' && <span className="text-amber-700">הסיכום השתנה מאז שהתקציר נכתב</span>}
          {recap && (
            <button
              type="button"
              disabled={state === 'making'}
              onClick={() => make(true)}
              className="px-2 py-1 rounded-md border border-violet-200 bg-white text-violet-800 hover:bg-violet-50 disabled:opacity-50"
            >
              🔄 תקציר חדש
            </button>
          )}
        </div>
      </div>

      {(people.length > 0 || addable.length > 0) && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-sm">
          <span className="text-gray-500">👥 השתתפו:</span>
          {people.map((n, i) => (
            <span key={i} className="px-2 py-0.5 rounded-full bg-teal-100 text-teal-900 text-xs font-medium">{n}</span>
          ))}
          {addable.length > 0 && (
            <select
              value=""
              onChange={(e) => {
                const u = addable.find((x) => x.id === e.target.value);
                if (u) onAddParticipant(u);
              }}
              title="רק המשתתפים (ומי שהקליט) רואים את הפגישה — מי שתוסיפו כאן יוכל לראות אותה"
              className="px-2 py-0.5 rounded-full border border-dashed border-teal-500 bg-white text-teal-800 text-xs font-medium cursor-pointer"
            >
              <option value="">+ הוספת משתתף</option>
              {addable.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      {state === 'making' && !recap && <div className="mt-2 text-sm text-gray-600 animate-pulse">✨ מכין תקציר של הישיבה…</div>}
      {state && state !== 'making' && (
        <div className="mt-2 text-sm text-red-700">
          {state}{' '}
          <button type="button" onClick={() => make(!!recap)} className="underline">נסה שוב</button>
        </div>
      )}

      {recap && (
        <div className={`mt-2 space-y-3 ${state === 'making' ? 'opacity-50' : ''}`}>
          {recap.topic && <div className="text-lg font-semibold text-gray-900 leading-snug">{recap.topic}</div>}


          <div className="grid gap-3 sm:grid-cols-2">
            {recap.points?.length > 0 && (
              <div>
                <div className="text-xs font-bold text-gray-500 mb-1">💡 העיקר</div>
                <ul className="space-y-1 text-sm text-gray-800">
                  {recap.points.map((p, i) => (
                    <li key={i} className="flex gap-2"><span className="text-violet-500">•</span><span>{p}</span></li>
                  ))}
                </ul>
              </div>
            )}
            {recap.decisions?.length > 0 && (
              <div>
                <div className="text-xs font-bold text-gray-500 mb-1">✅ הוחלט</div>
                <ul className="space-y-1 text-sm text-gray-800">
                  {recap.decisions.map((p, i) => (
                    <li key={i} className="flex gap-2"><span className="text-emerald-600">✓</span><span>{p}</span></li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {taskCount?.total > 0 && (
            <button type="button" onClick={onOpenTasks} className="text-sm text-teal-800 hover:underline">
              📋 {taskCount.done} מתוך {taskCount.total} משימות מהישיבה בוצעו — למעקב ←
            </button>
          )}
        </div>
      )}
    </div>
  );
}
