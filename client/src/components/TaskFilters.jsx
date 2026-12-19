import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { ensureActingUser, useActingUserId } from '../actingUser.js';
import { useAppContext } from '../context/AppContext.jsx';
import { EMPTY_FILTERS } from '../taskFilters.js';
import { useRecordingActive, openRecorder } from '../lib/activeRecording.js';
import { useTaskProjects, uniqueProjects, inProjectFilter } from '../lib/taskProjects.js';

// The task search bar, shared by the table and both Kanbans (state in AppContext, so it stays when
// switching views; see taskFilters.js).
const DATE_FIELDS = { due_date: 'תאריך יעד', created_at: 'תאריך יצירה', completed_at: 'תאריך ביצוע' };
const PERIODS = { all: 'כל התאריכים', week: 'השבוע', month: 'החודש', range: 'בין תאריכים' };
// By person: who is responsible for the task (its participants), who opened it, or either.
const WHO = { '': 'כל האנשים', assigned: 'באחריות', created: 'נפתחו ע״י', mine: 'נפתחו ע״י או באחריות' };

// Whom this login picked as "me" after "רק שלי" found nobody (one id per business; only an id
// that is in the current business's list counts).
const PICKED_KEY = (userId) => `tasks.pickedMe.${userId}`;
function readPickedMe(userId) {
  try {
    return JSON.parse(localStorage.getItem(PICKED_KEY(userId)) || '[]');
  } catch {
    return [];
  }
}
function rememberPickedMe(userId, id) {
  const ids = [id, ...readPickedMe(userId).filter((x) => x !== id)].slice(0, 20);
  try {
    localStorage.setItem(PICKED_KEY(userId), JSON.stringify(ids));
  } catch {}
  return ids;
}

// Read once per visit (not on every page change, which added a database request to each screen);
// a failed read is tried again next time.
let meetingsOnce = null;
function meetingsWithTasks() {
  if (!meetingsOnce) {
    meetingsOnce = api.getMeetings().then((list) => list.filter((m) => m.tasks > 0));
    meetingsOnce.catch(() => { meetingsOnce = null; });
  }
  return meetingsOnce;
}

export default function TaskFilters() {
  const { filters, setFilters, user } = useAppContext();
  const [users, setUsers] = useState([]);
  const recActive = useRecordingActive();
  const [projects] = useTaskProjects();
  // meetings that tasks were made from, for "🗓 סינון לפי פגישה…" (Haim, 2026-12-17: filter the Kanban by meeting)
  const [meetings, setMeetings] = useState([]);
  useEffect(() => {
    api.getUsers().then(setUsers).catch(console.error);
    meetingsWithTasks().then(setMeetings).catch(() => {});
  }, []);
  // "Me": the logged-in person, or inside Monday whoever was picked in "מי את/ה?".
  const actingId = useActingUserId();
  // A super admin signs in with their own user record, which may not be their record in this
  // business (other id, other e-mail, even a shorter name — "חיים" for "חיים בר") — the tasks are
  // assigned to the business one. So "me" is the person in this business's list with my id, else
  // my e-mail, else my name, else the only one named as my first name, else whom I picked as me
  // here before (remembered on this device, see pickedMeIds).
  const norm = (v) => String(v || '').trim().toLowerCase();
  const [pickedIds, setPickedIds] = useState(() => readPickedMe(user?.id));
  const [pickingMe, setPickingMe] = useState(false);
  const firstName = norm(user?.name).split(/\s+/)[0];
  const sameFirst = firstName ? users.filter((u) => norm(u.name) === firstName) : [];
  const meInList = user?.is_embed
    ? users.find((u) => u.id === actingId)
    : users.find((u) => u.id === user?.id) ||
      (user?.email && users.find((u) => norm(u.email) === norm(user.email))) ||
      (user?.name && users.find((u) => norm(u.name) === norm(user.name))) ||
      (sameFirst.length === 1 ? sameFirst[0] : null) ||
      users.find((u) => pickedIds.includes(u.id));
  const meId = user?.is_embed ? actingId : meInList?.id || '';
  // Typing is applied after a short pause, not on every key.
  const [text, setText] = useState(filters.q);
  useEffect(() => {
    if (text === filters.q) return;
    const timer = setTimeout(() => setFilters((f) => ({ ...f, q: text })), 300);
    return () => clearTimeout(timer);
  }, [text]);

  const set = (patch) => setFilters((f) => ({ ...f, ...patch }));
  // "רק שלי" (Haim, 2026-12-17): one click shows only the tasks I'm responsible for; again to undo.
  const onlyMine = filters.who === 'assigned' && !!filters.whoId && filters.whoId === meId;
  async function toggleOnlyMine() {
    if (onlyMine) return set({ who: '', whoId: '' });
    // Inside Monday "who am I" is asked first if nobody was picked yet.
    const me = user?.is_embed ? await ensureActingUser().catch(() => '') : meId;
    // Not found in this business's list: open the person box to pick from (highlighted); the
    // person picked there is remembered as me in this business.
    setPickingMe(!me);
    set({ who: 'assigned', whoId: me || '' });
  }
  const active = filters.q || filters.period !== 'all' || filters.archived || filters.who || filters.meetingId || filters.projectId;
  const field = 'border rounded-lg px-2 py-1.5 text-sm bg-white';

  return (
    <div className="flex flex-wrap items-center gap-2">
      {/* Recording sits in the page, next to the search (Haim, 2026-12-05): speak a task, it is turned into tasks to review */}
      <button
        type="button"
        onClick={() => openRecorder('tasks')}
        disabled={recActive}
        title={recActive ? 'יש הקלטה פעילה — המשיכו אותה מהכפתור "חזרה להקלטה"' : 'הקלטה קולית שהופכת למשימות'}
        className="whitespace-nowrap px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-sm font-medium shadow-sm disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-red-600"
      >
        {recActive ? '● הקלטה פעילה…' : '🎙 הקלטת משימה חדשה'}
      </button>
      <input
        type="search"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="🔍 חיפוש: משימה, תיאור, הערות, אחראי, סטטוס, עדיפות"
        title="חיפוש בכותרת, בתיאור, בהערות, בשמות האחראים, בסטטוס ובעדיפות"
        className={`${field} w-full sm:w-80`}
      />
      <select value={filters.period} onChange={(e) => set({ period: e.target.value })} className={field}>
        {Object.entries(PERIODS).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      {filters.period !== 'all' && (
        <select value={filters.dateField} onChange={(e) => set({ dateField: e.target.value })} className={field}>
          {Object.entries(DATE_FIELDS).map(([value, label]) => (
            <option key={value} value={value}>
              לפי {label}
            </option>
          ))}
        </select>
      )}
      <button
        type="button"
        onClick={toggleOnlyMine}
        aria-pressed={onlyMine}
        title={onlyMine ? 'מציג רק משימות שבאחריותי — לחיצה מחזירה את כולן' : 'הצג רק משימות שאני אחראי/ת עליהן'}
        className={`whitespace-nowrap px-3 py-1.5 rounded-lg text-sm font-medium border ${
          onlyMine ? 'bg-blue-600 border-blue-600 text-white hover:bg-blue-500' : 'bg-white text-gray-700 hover:bg-gray-50'
        }`}
      >
        👤 רק שלי
      </button>
      <select
        value={filters.who}
        // Choosing a person filter starts with me (unless someone was already chosen).
        onChange={async (e) => {
          const who = e.target.value;
          if (!who) return set({ who, whoId: '' });
          if (filters.whoId) return set({ who });
          // Starts with "me" — inside Monday that's asked first if nobody was picked yet.
          const me = user?.is_embed ? await ensureActingUser().catch(() => '') : meId;
          set({ who, whoId: me || '' });
        }}
        className={field}
        title="סינון לפי מי שאחראי על המשימה, מי שפתח אותה, או אחד מהשניים"
      >
        {Object.entries(WHO).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      {filters.who && (
        <select
          value={filters.whoId}
          onChange={(e) => {
            const id = e.target.value;
            if (pickingMe && id) {
              setPickingMe(false);
              setPickedIds(rememberPickedMe(user?.id, id));
            }
            set({ whoId: id });
          }}
          className={`${field} ${filters.whoId ? '' : 'bg-amber-200'}`}
        >
          <option value="">בחר/י…</option>
          {users.map((u) => (
            <option key={u.id} value={u.id}>
              {u.id === meId ? `אני (${u.name || u.email})` : u.name || u.email}
            </option>
          ))}
        </select>
      )}
      {(meetings.length > 0 || filters.meetingId) && (
        <select
          value={filters.meetingId || ''}
          onChange={(e) => set({ meetingId: e.target.value })}
          className={`${field} max-w-[14rem] ${filters.meetingId ? 'bg-violet-100 border-violet-300' : ''}`}
          title="לא חובה: בוחרים פגישה כדי לראות רק את המשימות שנוצרו ממנה"
        >
          {/* empty = no meeting filter at all: every task, from a meeting or not (Haim, 2026-12-17) */}
          <option value="">🗓 סינון לפי פגישה…</option>
          {meetings.map((m) => (
            <option key={m.id} value={m.id}>
              {new Date(m.held_at || m.created_at).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric' })} · {m.title || 'ישיבה'} ({m.tasks_done}/{m.tasks})
            </option>
          ))}
        </select>
      )}
      {/* "📁 פרויקט" (Haim, 2026-12-19): one project's tasks, or the ones with no project */}
      {(projects.length > 0 || filters.projectId) && (
        <select
          value={filters.projectId || ''}
          onChange={(e) => set({ projectId: e.target.value })}
          className={`${field} max-w-[14rem] ${filters.projectId ? 'bg-teal-100 border-teal-300' : ''}`}
          title="לא חובה: בוחרים פרויקט כדי לראות רק את המשימות שלו"
        >
          <option value="">📁 כל הפרויקטים</option>
          <option value="none">ללא פרויקט</option>
          {uniqueProjects(projects).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} ({p.open})
            </option>
          ))}
          {filters.projectId && filters.projectId !== 'none' && !uniqueProjects(projects).some((p) => p.id === filters.projectId) && (
            <option value={filters.projectId}>{projects.find((p) => inProjectFilter(filters.projectId, p.id))?.name || 'פרויקט בארכיון'}</option>
          )}
        </select>
      )}
      {filters.period === 'range' && (
        <>
          <input type="date" value={filters.from} onChange={(e) => set({ from: e.target.value })} className={field} />
          <span className="text-sm text-gray-500">עד</span>
          <input type="date" value={filters.to} onChange={(e) => set({ to: e.target.value })} className={field} />
        </>
      )}
      {/* Archived tasks (a week after completion, or by hand) show only when asked for */}
      <label
        className="flex items-center gap-1.5 text-sm text-gray-700 cursor-pointer select-none"
        title="משימות שהסתיימו עוברות לארכיון שבוע אחרי הביצוע (או בלחיצה על 'העבר לארכיון' בחלון המשימה)"
      >
        <input type="checkbox" checked={!!filters.archived} onChange={(e) => set({ archived: e.target.checked })} />
        כולל ארכיון
      </label>
      {active && (
        <button
          type="button"
          onClick={() => {
            setText('');
            setFilters(EMPTY_FILTERS);
          }}
          className="px-2 py-1.5 rounded-lg text-sm text-gray-500 hover:bg-gray-100"
        >
          ✕ ניקוי
        </button>
      )}
    </div>
  );
}
