// The action items of a meeting / voice note: title, assignee and due date per row. What the
// recording didn't say (no assignee, no date) is highlighted so the person fills it in before the
// tasks are created. A checkbox per row (it.skip, kept only here) leaves that point out of the tasks.
import AssigneePicker from './AssigneePicker.jsx';
import VoiceInput, { appendSpoken } from './VoiceInput.jsx';

export default function ActionItemsEditor({ items, users, onChange, disabled = false }) {
  const set = (i, patch) => onChange(items.map((it, j) => (j === i ? { ...it, ...patch } : it)));
  const remove = (i) => onChange(items.filter((_, j) => j !== i));
  const missing = 'border-amber-400 bg-amber-50';
  return (
    <div className="space-y-2">
      {items.map((it, i) => {
        const locked = disabled || Boolean(it.task_id);
        return (
          <div key={it.id || i} className={`border rounded-lg p-2 bg-white space-y-2 ${it.skip ? 'opacity-50' : ''}`}>
            <div className="flex gap-2 items-center">
              {!it.task_id && (
                <input
                  type="checkbox"
                  checked={!it.skip}
                  disabled={disabled}
                  onChange={(e) => set(i, { skip: !e.target.checked })}
                  title="כלול ביצירת המשימות"
                  className="w-4 h-4"
                />
              )}
              <input
                value={it.title}
                disabled={locked}
                onChange={(e) => set(i, { title: e.target.value })}
                className="flex-1 border rounded px-2 py-1 text-sm"
                placeholder="מה צריך לעשות"
              />
              {!locked && <VoiceInput onText={(t) => set(i, { title: appendSpoken(it.title, t) })} />}
              {it.task_id ? (
                <span className="text-xs text-emerald-700 self-center whitespace-nowrap">✓ נוצרה משימה</span>
              ) : (
                <button type="button" onClick={() => remove(i)} disabled={disabled} className="text-gray-400 hover:text-red-600 px-1" title="הסר">
                  ✕
                </button>
              )}
            </div>
            {Array.isArray(it.assignee_user_ids) && (
              // a voice-note task: its description, with the tick-box lines ("☐ ") the speech was split into
              <textarea
                value={it.description || ''}
                disabled={locked}
                onChange={(e) => set(i, { description: e.target.value })}
                rows={Math.min(8, Math.max(2, (it.description || '').split('\n').length))}
                placeholder="תיאור המשימה"
                className="w-full border rounded px-2 py-1 text-sm resize-y"
              />
            )}
            <div className="flex flex-wrap gap-2">
              {Array.isArray(it.assignee_user_ids) ? (
                // a voice-note task: one or more people in charge
                <span className={`rounded ${it.assignee_user_ids.length ? '' : `border ${missing}`}`}>
                  <AssigneePicker users={users} selectedIds={it.assignee_user_ids} onChange={(ids) => set(i, { assignee_user_ids: ids })} block />
                </span>
              ) : (
              <select
                value={it.assignee_user_id || ''}
                disabled={locked}
                onChange={(e) => set(i, { assignee_user_id: e.target.value || null })}
                className={`border rounded px-2 py-1 text-sm ${it.assignee_user_id ? '' : missing}`}
              >
                <option value="">אחראי: לא זוהה — בחרו</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>{u.name}</option>
                ))}
              </select>
              )}
              <input
                type="date"
                value={it.due_date || ''}
                disabled={locked}
                onChange={(e) => set(i, { due_date: e.target.value || null })}
                className={`border rounded px-2 py-1 text-sm ${it.due_date ? '' : missing}`}
                title={it.due_date ? 'תאריך יעד' : 'תאריך יעד לא זוהה — בחרו'}
              />
            </div>
          </div>
        );
      })}
      {!disabled && (
        <button type="button" onClick={() => onChange([...items, { title: '', description: '', assignee_user_id: null, due_date: null }])} className="text-sm text-teal-700 hover:underline">
          + הוסף נקודה
        </button>
      )}
    </div>
  );
}
