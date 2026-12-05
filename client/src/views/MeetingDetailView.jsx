import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import { useAppContext } from '../context/AppContext.jsx';
import PageFrame from '../components/PageFrame.jsx';
import ActionItemsEditor from '../components/ActionItemsEditor.jsx';
import VoiceInput, { appendSpoken } from '../components/VoiceInput.jsx';

// the searched words, marked in the transcript
function highlight(text, q) {
  const t = q.trim();
  if (!t) return text;
  const esc = t.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&');
  const parts = text.split(new RegExp(`(${esc})`, 'gi'));
  return parts.map((p, i) => (i % 2 ? <mark key={i} className="bg-yellow-200">{p}</mark> : p));
}

const toDate = (v) => (v ? String(v).slice(0, 10) : null);

export default function MeetingDetailView() {
  const { id } = useParams();
  const [sp] = useSearchParams();
  const found = sp.get('q') || ''; // arrived from a search: the transcript opens with the words marked
  const navigate = useNavigate();
  const { bumpRefresh } = useAppContext();
  const [m, setM] = useState(null);
  const [users, setUsers] = useState([]);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = (data) => setM({ ...data, items: data.items.map((i) => ({ ...i, due_date: toDate(i.due_date) })) });
  useEffect(() => {
    api.getMeeting(id).then(load).catch((e) => setError(e.message));
    api.getUsers().then(setUsers).catch(() => {});
  }, [id]);

  async function run(fn, okMsg) {
    setBusy(true);
    setError('');
    setMsg('');
    try {
      await fn();
      if (okMsg) setMsg(okMsg);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const save = async () => load(await api.updateMeeting(id, { title: m.title, summary: m.summary, participants: m.participants, items: m.items }));
  const set = (patch) => setM({ ...m, ...patch });
  const togglePerson = (u) =>
    set({
      participants: m.participants.some((p) => p.user_id === u.id)
        ? m.participants.filter((p) => p.user_id !== u.id)
        : [...m.participants, { user_id: u.id, name: u.name, phone: '' }],
    });

  if (error && !m) return <div className="p-4 text-red-700">{error}</div>;
  if (!m) return null;
  const guests = m.participants.filter((p) => !p.user_id);
  const pending = m.items.filter((i) => !i.task_id && !i.skip && i.title.trim());

  // the unchecked points stay in the meeting but don't become tasks (saving gives them new ids: matched by title)
  const createTasks = () =>
    run(async () => {
      const skipped = new Set(m.items.filter((i) => i.skip).map((i) => i.title.trim()));
      await save();
      const cur = await api.getMeeting(id);
      const r = await api.createTasksFromItems({ meeting_id: id, items: cur.items.filter((i) => !i.task_id && !skipped.has(i.title.trim())) });
      bumpRefresh();
      load(await api.getMeeting(id));
      setMsg(`נוצרו ${r.created} משימות${r.failed.length ? `, ${r.failed.length} נכשלו` : ''}`);
    });

  return (
    <PageFrame
      title={m.title || 'ישיבה'}
      subtitle={`${new Date(m.created_at).toLocaleString('he-IL', { dateStyle: 'medium', timeStyle: 'short' })}${m.created_by_name ? ` · ${m.created_by_name}` : ''}`}
      actions={<button onClick={() => navigate('/meetings')} className="text-sm text-teal-700 hover:underline">← כל הפגישות</button>}
    >
      <div className="space-y-5 max-w-3xl">
        {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded p-2">{error}</div>}
        {msg && <div className="text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded p-2">{msg}</div>}

        <label className="block text-sm">
          <span className="text-gray-700">כותרת</span>
          <div className="mt-1 flex gap-2 items-center">
            <input value={m.title} onChange={(e) => set({ title: e.target.value })} className="w-full border rounded px-2 py-1.5" />
            <VoiceInput onText={(t) => set({ title: appendSpoken(m.title, t) })} />
          </div>
        </label>
        <label className="block text-sm">
          <span className="text-gray-700">סיכום</span> <VoiceInput onText={(t) => set({ summary: appendSpoken(m.summary, t) })} />
          <textarea value={m.summary} onChange={(e) => set({ summary: e.target.value })} rows={16} className="mt-1 w-full border rounded px-2 py-1.5" />
        </label>

        <div className="text-sm">
          <div className="text-gray-700 mb-1">משתתפים</div>
          <div className="border rounded p-2 grid grid-cols-2 sm:grid-cols-3 gap-1">
            {users.map((u) => (
              <label key={u.id} className="flex items-center gap-1.5">
                <input type="checkbox" checked={m.participants.some((p) => p.user_id === u.id)} onChange={() => togglePerson(u)} />
                <span>{u.name}</span>
                {!u.phone && <span className="text-xs text-amber-600">אין טלפון</span>}
              </label>
            ))}
          </div>
          {guests.map((g, i) => (
            <div key={i} className="flex gap-1 mt-1">
              <input value={g.name} placeholder="שם" onChange={(e) => set({ participants: m.participants.map((p) => (p === g ? { ...p, name: e.target.value } : p)) })} className="flex-1 border rounded px-2 py-1 text-sm" />
              <input value={g.phone || ''} placeholder="טלפון" dir="ltr" onChange={(e) => set({ participants: m.participants.map((p) => (p === g ? { ...p, phone: e.target.value } : p)) })} className={`w-36 border rounded px-2 py-1 text-sm ${g.phone ? '' : 'border-amber-400 bg-amber-50'}`} />
              <button onClick={() => set({ participants: m.participants.filter((p) => p !== g) })} className="text-gray-400 hover:text-red-600 px-1">✕</button>
            </div>
          ))}
          <button onClick={() => set({ participants: [...m.participants, { user_id: null, name: '', phone: '' }] })} className="text-sm text-teal-700 hover:underline mt-1">+ אורח מחוץ למערכת</button>
        </div>

        {m.items.length === 0 ? (
          <button
            type="button"
            onClick={() => set({ items: [{ title: '', description: '', assignee_user_id: null, due_date: null }] })}
            className="text-sm text-teal-700 hover:underline"
          >
            + הוסף משימה מהישיבה (לא זוהו משימות בהקלטה)
          </button>
        ) : (
          <div className="text-sm">
            <div className="text-gray-700 mb-1">נקודות לביצוע ומעקב</div>
            {pending.length > 0 && (
              <div className="mb-2 rounded-lg border border-emerald-300 bg-emerald-50 p-3">
                <div className="font-medium text-emerald-900">זוהו {pending.length} משימות בישיבה. ליצור אותן?</div>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button disabled={busy} onClick={createTasks} className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-sm font-medium">
                    כן, צור משימות
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => run(async () => { set({ items: m.items.filter((i) => i.task_id) }); await api.updateMeeting(id, { title: m.title, summary: m.summary, participants: m.participants, items: m.items.filter((i) => i.task_id) }); load(await api.getMeeting(id)); })}
                    className="px-3 py-1.5 rounded-lg border bg-white text-sm"
                  >
                    לא, בלי משימות
                  </button>
                </div>
                <p className="text-xs text-gray-500 mt-1">אפשר גם לערוך למטה, או לבטל סימון בנקודות שלא צריך.</p>
              </div>
            )}
            <p className="text-xs text-gray-500 mb-2">שדות צהובים לא זוהו בהקלטה. אפשר להשלים כאן לפני יצירת המשימות.</p>
            <ActionItemsEditor items={m.items} users={users} onChange={(items) => set({ items })} disabled={busy} />
          </div>
        )}

        <div className="flex flex-wrap gap-2 pt-2 border-t">
          <button disabled={busy} onClick={() => run(save, 'נשמר')} className="px-4 py-2 rounded-lg border text-sm">שמור</button>
          <button
            disabled={busy || !pending.length}
            onClick={createTasks}
            className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-sm font-medium"
          >
            צור {pending.length} משימות
          </button>
          <button
            disabled={busy || !m.participants.length}
            onClick={() =>
              run(async () => {
                await save();
                const r = await api.sendMeetingSummary(id);
                load(await api.getMeeting(id));
                if (r.error) throw new Error(r.error);
                if (r.held) return setMsg(`מחוץ לשעות השליחה. אפשר לשלוח ${r.sendAt}`);
                const ok = r.results.filter((x) => x.ok).map((x) => x.name);
                const bad = r.results.filter((x) => !x.ok);
                setMsg(`נשלח ל: ${ok.join(', ') || '—'}${bad.length ? ` · לא נשלח: ${bad.map((x) => `${x.name} (${x.error})`).join(', ')}` : ''}`);
              })
            }
            className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-600 disabled:opacity-40 text-white text-sm font-medium"
          >
            {m.summary_sent_at ? 'שלח שוב בוואטסאפ' : 'שלח סיכום בוואטסאפ'}
          </button>
          <button
            disabled={busy}
            onClick={() => window.confirm('למחוק את הפגישה? משימות שנוצרו ממנה יישארו.') && run(async () => { await api.deleteMeeting(id); navigate('/meetings'); })}
            className="px-4 py-2 rounded-lg text-sm text-red-600 hover:bg-red-50 mr-auto"
          >
            מחק
          </button>
        </div>

        <div className="text-sm border rounded-lg p-3 bg-gray-50">
          <div className="flex flex-wrap items-center gap-3 mb-2">
            <span className="font-medium text-gray-800">תמלול מלא</span>
            {m.transcript.trim() && (
              <>
                <button
                  type="button"
                  onClick={() => navigator.clipboard?.writeText(m.transcript).then(() => setMsg('התמלול הועתק'))}
                  className="text-teal-700 hover:underline"
                >
                  העתק
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const a = document.createElement('a');
                    a.href = URL.createObjectURL(new Blob([m.transcript], { type: 'text/plain;charset=utf-8' }));
                    a.download = `${(m.title || 'תמלול').replace(/[\\/:*?"<>|]/g, ' ').trim()}.txt`;
                    a.click();
                    URL.revokeObjectURL(a.href);
                  }}
                  className="text-teal-700 hover:underline"
                >
                  הורד כקובץ
                </button>
              </>
            )}
          </div>
          {m.transcript.trim() ? (
            <p className="whitespace-pre-wrap text-gray-700 max-h-96 overflow-y-auto">{highlight(m.transcript, found)}</p>
          ) : (
            <p className="text-gray-500">לא נשמר תמלול לפגישה הזו.</p>
          )}
        </div>
      </div>
    </PageFrame>
  );
}
