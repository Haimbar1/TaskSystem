import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { useAppContext } from '../context/AppContext.jsx';
import PageFrame from '../components/PageFrame.jsx';
import { useRecordingActive, openRecorder } from '../lib/activeRecording.js';
import { findRecordingBackup } from '../lib/recordingBackup.js';

// Only meetings are listed here; a voice note that just makes tasks is never saved as a meeting.
export default function MeetingsView() {
  const { refreshKey } = useAppContext();
  const [meetings, setMeetings] = useState(null);
  const [error, setError] = useState('');
  const recActive = useRecordingActive();
  // an unfinished recording kept in this browser (left before its summary): always offered here
  const [unfinished, setUnfinished] = useState(null);
  useEffect(() => {
    if (recActive) return;
    findRecordingBackup().then(setUnfinished).catch(() => {});
  }, [recActive]);
  const [q, setQ] = useState('');

  // search covers the title, the summary and the full transcript (what someone said)
  useEffect(() => {
    const t = setTimeout(() => api.getMeetings(q.trim()).then(setMeetings).catch((e) => setError(e.message)), q ? 300 : 0);
    return () => clearTimeout(t);
  }, [refreshKey, q]);

  async function remove(m) {
    if (!window.confirm(`למחוק את הפגישה "${m.title || 'ישיבה'}"? משימות שנוצרו ממנה יישארו.`)) return;
    setError('');
    try {
      await api.deleteMeeting(m.id);
      setMeetings((list) => list.filter((x) => x.id !== m.id));
    } catch (e) {
      setError(e.message);
    }
  }

  return (
    <PageFrame
      title="פגישות"
      subtitle="ישיבות שהוקלטו: סיכום, משתתפים ונקודות לביצוע"
      actions={
        <button
          onClick={() => openRecorder('meeting')}
          disabled={recActive}
          title={recActive ? 'יש הקלטה פעילה — המשיכו אותה מהכפתור "חזרה להקלטה"' : undefined}
          className="px-3 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-red-600"
        >
          {recActive ? '● הקלטה פעילה…' : '🎙 הקלטת פגישה חדשה'}
        </button>
      }
    >
      <input
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="חיפוש בפגישות: כותרת, סיכום, או משהו שנאמר בתמלול"
        className="w-full border rounded-lg px-3 py-2 text-sm mb-2"
      />
      {unfinished && !recActive && (
        <div className="mb-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 flex flex-wrap items-center justify-between gap-2">
          <span>⚠️ יש הקלטה שלא סוכמה ({new Date(unfinished.at).toLocaleString('he-IL')}).</span>
          <button onClick={() => openRecorder('meeting')} className="px-3 py-1.5 rounded bg-amber-600 hover:bg-amber-500 text-white">שחזר וסכם</button>
        </div>
      )}
      {error && <div className="text-sm text-red-700 mb-2">{error}</div>}
      {meetings && !meetings.length && (
        <p className="text-sm text-gray-500 p-4">{q.trim() ? 'לא נמצאה פגישה עם הטקסט הזה.' : 'עוד אין פגישות. הקליטו ישיבה וסמנו אותה כ"ישיבה".'}</p>
      )}
      <div className="divide-y">
        {(meetings || []).map((m) => (
          <div key={m.id} className="flex items-center hover:bg-gray-50">
          <Link to={`/meetings/${m.id}${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`} className="flex-1 flex flex-wrap items-center justify-between gap-2 px-2 py-3 min-w-0">
            <div>
              <div className="font-medium text-gray-800">{m.title || 'ישיבה'}</div>
              <div className="text-xs text-gray-500">
                {new Date(m.created_at).toLocaleString('he-IL', { dateStyle: 'medium', timeStyle: 'short' })} · {m.participants} משתתפים
              </div>
              {m.snippet && <div className="text-xs text-gray-600 mt-1 max-w-xl">…{m.snippet}…</div>}
            </div>
            <div className="text-xs text-gray-600 flex gap-3">
              <span>{m.tasks}/{m.items} משימות נוצרו</span>
              <span className={m.summary_sent_at ? 'text-emerald-700' : 'text-gray-400'}>{m.summary_sent_at ? '✓ נשלח בוואטסאפ' : 'לא נשלח'}</span>
            </div>
          </Link>
          <button
            type="button"
            title="מחק פגישה"
            aria-label="מחק פגישה"
            onClick={() => remove(m)}
            className="px-3 py-2 text-lg text-gray-400 hover:text-red-600"
          >
            🗑
          </button>
          </div>
        ))}
      </div>
    </PageFrame>
  );
}
