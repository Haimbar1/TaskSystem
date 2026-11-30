import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { useAppContext } from '../context/AppContext.jsx';
import PageFrame from '../components/PageFrame.jsx';
import RecorderModal from '../components/RecorderModal.jsx';

// Only meetings are listed here; a voice note that just makes tasks is never saved as a meeting.
export default function MeetingsView() {
  const { refreshKey } = useAppContext();
  const [meetings, setMeetings] = useState(null);
  const [error, setError] = useState('');
  const [recording, setRecording] = useState(false);

  useEffect(() => {
    api.getMeetings().then(setMeetings).catch((e) => setError(e.message));
  }, [refreshKey]);

  return (
    <PageFrame
      title="פגישות"
      subtitle="ישיבות שהוקלטו: סיכום, משתתפים ונקודות לביצוע"
      actions={
        <button onClick={() => setRecording(true)} className="px-3 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-sm font-medium">
          🎙 הקלטה חדשה
        </button>
      }
    >
      {error && <div className="text-sm text-red-700 mb-2">{error}</div>}
      {meetings && !meetings.length && <p className="text-sm text-gray-500 p-4">עוד אין פגישות. הקליטו ישיבה וסמנו אותה כ"ישיבה".</p>}
      <div className="divide-y">
        {(meetings || []).map((m) => (
          <Link key={m.id} to={`/meetings/${m.id}`} className="flex flex-wrap items-center justify-between gap-2 px-2 py-3 hover:bg-gray-50">
            <div>
              <div className="font-medium text-gray-800">{m.title || 'ישיבה'}</div>
              <div className="text-xs text-gray-500">
                {new Date(m.created_at).toLocaleString('he-IL', { dateStyle: 'medium', timeStyle: 'short' })} · {m.participants} משתתפים
              </div>
            </div>
            <div className="text-xs text-gray-600 flex gap-3">
              <span>{m.tasks}/{m.items} משימות נוצרו</span>
              <span className={m.summary_sent_at ? 'text-emerald-700' : 'text-gray-400'}>{m.summary_sent_at ? '✓ נשלח בוואטסאפ' : 'לא נשלח'}</span>
            </div>
          </Link>
        ))}
      </div>
      {recording && <RecorderModal onClose={() => setRecording(false)} />}
    </PageFrame>
  );
}
