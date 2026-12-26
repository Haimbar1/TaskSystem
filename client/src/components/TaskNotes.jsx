import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import VoiceInput from './VoiceInput.jsx';

// "הערות ביצוע" in the task form (server/src/services/taskNotes.js): each note shows who wrote it
// and when — the server signs it, nobody types that in.
function formatTime(value) {
  return new Date(value).toLocaleString('he-IL', {
    timeZone: 'Asia/Jerusalem',
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

// No "add note" button (Haim, 2026-12-05): what is typed here is saved as a note together with the
// task, by "שמור" / "צור משימה" (TaskFormModal). `draft` / `setDraft` live in the form.
export default function TaskNotes({ taskId, draft, setDraft }) {
  const draftRef = useRef(null);
  const [notes, setNotes] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!taskId) return;
    api
      .getTaskNotes(taskId)
      .then(setNotes)
      .catch((err) => {
        console.error(err);
        setError('לא ניתן לטעון את ההערות');
      });
  }, [taskId]);

  return (
    <div>
      <div className="flex items-center gap-2 mb-1">
        <label className="block text-sm">הערות ביצוע</label>
        <VoiceInput value={draft} onChange={setDraft} field={draftRef} />
      </div>
      {notes?.length > 0 && (
        <div className="border rounded p-2 mb-2 max-h-56 overflow-y-auto space-y-2 bg-gray-50">
          {notes.map((n) => (
            <div key={n.id} className="bg-white border rounded p-2">
              <div className="text-xs text-gray-500 mb-1">
                <span className="font-medium text-gray-700">{n.author_name || '—'}</span>
                {n.via_monday && <span className="text-violet-700"> · דרך Monday</span>} · {formatTime(n.created_at)}
              </div>
              <div className="text-sm whitespace-pre-wrap">{n.body}</div>
            </div>
          ))}
        </div>
      )}
      <textarea
        ref={draftRef}
        className="w-full border rounded p-2 text-sm resize-y"
        rows={4}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder="מה נעשה, מה נשאר, מה חשוב לדעת…"
      />
      <p className="text-xs text-gray-400 mt-0.5">ההערה נשמרת עם לחיצה על "שמור". שם הכותב, התאריך והשעה נוספים אוטומטית.</p>
      {error && <p className="text-red-600 text-sm mt-1">{error}</p>}
    </div>
  );
}
