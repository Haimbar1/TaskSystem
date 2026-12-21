import { useEffect, useState } from 'react';
import { api } from '../api.js';

const fmt = (v) => (v ? new Date(v).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' }) : '');

// 🤖 Claude as a user of the business (server/src/services/apiTokens.js): connect it once, give it
// tasks like anyone else; Claude reads them and updates status and notes with its key. Admins only
// (the card hides itself for everyone else). The key is shown once, right after it is made.
export default function AgentCard({ onChanged }) {
  const [status, setStatus] = useState(null);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  function load() {
    api.getAgent().then(setStatus).catch(() => setStatus(false));
  }
  useEffect(load, []);
  if (status === null || status === false) return null;

  async function connect() {
    if (status.key && !window.confirm('ליצור מפתח חדש? המפתח הקודם יפסיק לעבוד, וצריך יהיה למסור ל-Claude את החדש.')) return;
    setBusy(true);
    try {
      const r = await api.connectAgent();
      setToken(r.token);
      setCopied(false);
      load();
      onChanged?.();
    } catch (err) {
      window.alert('יצירת המפתח נכשלה');
      console.error(err);
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    if (!window.confirm('לנתק את Claude? המפתח יפסיק לעבוד מיד. המשתמש Claude והמשימות שלו נשארים.')) return;
    setBusy(true);
    try {
      await api.revokeAgent();
      setToken('');
      load();
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
    } catch {
      window.prompt('העתק את המפתח:', token);
    }
  }

  return (
    <div className="bg-white border rounded-xl shadow-sm p-4 space-y-2">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h2 className="font-semibold">🤖 Claude כמשתמש</h2>
        <div className="flex gap-2">
          <button onClick={connect} disabled={busy} className="bg-emerald-600 text-white rounded px-3 py-1.5 text-sm disabled:opacity-50">
            {status.key ? 'צור מפתח חדש' : 'חבר את Claude'}
          </button>
          {status.key && (
            <button onClick={revoke} disabled={busy} className="text-red-600 hover:underline text-sm">
              נתק
            </button>
          )}
        </div>
      </div>
      <p className="text-sm text-gray-600">
        Claude מופיע ברשימת האנשים כמו כל משתמש: משייכים אליו משימות (גם מפגישה), והוא קורא אותן, מבצע, מעדכן סטטוס
        וכותב הערה מה עשה. עם המפתח הוא יכול רק לקרוא פגישות ומשימות, לפתוח משימה, לעדכן משימה ולהוסיף הערה או קובץ —
        לא למחוק ולא לשנות הגדרות. Claude בודק את המשימות שלו כל 3 שעות, וגם מתעורר מיד כשמשייכים אליו משימה חדשה.
        משימה לא ברורה או כזו שצריכה אישור — הוא שואל בהערה ומחכה לתשובה.
      </p>
      <p className="text-sm">
        {status.key
          ? `✅ מחובר · מפתח מ-${fmt(status.key.created_at)}${status.key.last_used_at ? ` · שימוש אחרון ${fmt(status.key.last_used_at)}` : ' · עוד לא נעשה בו שימוש'}`
          : status.user
            ? '⚪ המשתמש Claude קיים, אין לו מפתח פעיל'
            : '⚪ עוד לא מחובר'}
      </p>
      {token && (
        <div className="border border-amber-300 bg-amber-50 rounded-lg p-3 space-y-2">
          <div className="text-sm font-semibold">המפתח (מוצג פעם אחת בלבד):</div>
          <div className="flex gap-2 items-center">
            <code dir="ltr" className="flex-1 bg-white border rounded px-2 py-1 text-xs break-all">{token}</code>
            <button onClick={copy} className="border rounded px-3 py-1 text-sm">{copied ? '✓ הועתק' : 'העתק'}</button>
          </div>
          <div className="text-xs text-gray-600">
            הדבק אותו רק בטופס המאובטח ש-Claude פותח לך (שם המארח tasks.smartesek.com) — לא בצ׳אט ולא בהודעה.
          </div>
        </div>
      )}
    </div>
  );
}
