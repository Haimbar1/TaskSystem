import { useEffect, useState } from 'react';
import { api } from '../api.js';

// The Meta template the meeting summary goes out on (server/src/services/whatsappTemplates.js
// getMeetingTemplate). Its text is fixed in the code, so it needs exactly four variables:
// {{1}} name, {{2}} meeting title, {{3}} executive summary, {{4}} link. Super admin only.
const TEXT = 'שלום {{1}},\nסיכום הישיבה *{{2}}*:\n{{3}}\nהסיכום המלא ונקודות לביצוע:\n{{4}}';
const varCount = (body) => Math.max(0, ...[...String(body || '').matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1])));

export default function MeetingTemplateSettings() {
  const [saved, setSaved] = useState(null);
  const [name, setName] = useState('');
  const [language, setLanguage] = useState('he');
  const [approved, setApproved] = useState([]);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.getMeetingTemplate().then((t) => {
      setSaved(t);
      setName(t.name);
      setLanguage(t.language);
    }).catch((e) => setMsg(e.message));
    // the approved templates with four variables are the ones that fit
    api.getWhatsAppTemplates().then((d) => setApproved((d.approved_meeting || d.approved || []).filter((t) => varCount(t.body) === 4))).catch(() => {});
  }, []);

  if (!saved) return msg ? <p className="text-sm text-red-600 mt-5">{msg}</p> : null;

  async function save(reset = false) {
    setBusy(true);
    setMsg('');
    try {
      const t = await api.updateMeetingTemplate(reset ? { name: '' } : { name, language });
      setSaved(t);
      setName(t.name);
      setLanguage(t.language);
      setMsg('נשמר');
    } catch (e) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-8 border rounded-lg p-4 bg-white" dir="rtl">
      <h3 className="font-semibold text-gray-800">תבנית וואטסאפ לסיכום ישיבה</h3>
      <p className="text-sm text-gray-500 mt-1">
        התבנית ששולחת את סיכום הישיבה למשתתפים. היא צריכה להיות מאושרת ב-Meta, בשפה שמצוינת כאן, ובדיוק עם ארבעה משתנים:
        {' '}{'{{1}}'} שם, {'{{2}}'} כותרת הישיבה, {'{{3}}'} תקציר, {'{{4}}'} קישור.
      </p>
      <p className="text-sm text-gray-500 mt-1">
        📄 האינפוגרפיקה נשלחת עם הסיכום כקובץ PDF. כדי שהקובץ יגיע לכולם תמיד — צרו (במערכת הוואטסאפ, מסך התבניות) עותק של התבנית עם כותרת מסוג "מסמך" ובחרו אותו כאן (מסומן "📄 עם PDF"). בתבנית בלי כותרת כזו הקובץ נשלח בהודעה נפרדת, ומגיע רק למי שכתב למספר העסק ב-24 השעות האחרונות.
      </p>
      <div className="flex flex-wrap gap-2 mt-3 items-end">
        <label className="text-sm">
          <span className="text-gray-700">שם התבנית</span>
          <input list="meeting-templates" dir="ltr" value={name} onChange={(e) => setName(e.target.value.trim())} className="mt-1 block border rounded px-2 py-1.5 w-64" />
          <datalist id="meeting-templates">{approved.map((t) => <option key={t.id} value={t.name}>{t.language}{t.documentHeader ? ' · 📄 עם PDF' : ''}</option>)}</datalist>
        </label>
        <label className="text-sm">
          <span className="text-gray-700">שפה</span>
          <input dir="ltr" value={language} onChange={(e) => setLanguage(e.target.value.trim())} className="mt-1 block border rounded px-2 py-1.5 w-24" />
        </label>
        <button disabled={busy || !name} onClick={() => save()} className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-sm">שמור</button>
        {!saved.isDefault && <button disabled={busy} onClick={() => save(true)} className="px-3 py-2 text-sm text-gray-600 hover:underline">חזרה לברירת המחדל</button>}
        {msg && <span className="text-sm text-gray-600">{msg}</span>}
      </div>
      <details className="mt-3 text-sm text-gray-600">
        <summary className="cursor-pointer">הטקסט ליצירת התבנית ב-Meta</summary>
        <pre className="mt-2 whitespace-pre-wrap bg-gray-50 border rounded p-2 text-xs">{TEXT}</pre>
      </details>
    </section>
  );
}
