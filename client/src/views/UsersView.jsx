import { useEffect, useState } from 'react';
import { api } from '../api.js';
import UserEditModal from '../components/UserEditModal.jsx';
import CloseSettingsButton from '../components/CloseSettingsButton.jsx';
import AgentCard from '../components/AgentCard.jsx';

const ROLE_LABELS = { admin: 'מנהל', member: 'חבר' };

// embedded: a Monday business (people managed here). Otherwise they come from the portal and only
// their phone is completed here, so there's no add/delete.
export default function UsersView({ embedded = false }) {
  const [users, setUsers] = useState([]);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [editingUser, setEditingUser] = useState(null);

  function load() {
    api.getUsers().then(setUsers).catch(console.error);
  }

  useEffect(load, []);

  async function handleSubmit(e) {
    e.preventDefault();
    if (!name.trim() || !phone.trim()) {
      setError('חובה להזין שם וטלפון (הטלפון משמש לשליחת נוטיפיקציות בוואטסאפ)');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await api.inviteUser({ email, name, phone });
      setName('');
      setEmail('');
      setPhone('');
      load();
    } catch (err) {
      setError('שגיאה בהוספת המשתמש (מייל קיים כבר, או טלפון לא תקין)');
      console.error(err);
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(u) {
    const label = u.name || u.email;
    if (!window.confirm(`למחוק את ${label}? המשימות שלו יישארו, בלי שיוך אליו.`)) return;
    try {
      await api.deleteUser(u.id);
      setUsers((prev) => prev.filter((x) => x.id !== u.id));
    } catch (err) {
      window.alert('שגיאה במחיקת המשתמש');
      console.error(err);
    }
  }

  function handleUserSaved(updated) {
    setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
  }

  return (
    <div className="space-y-4">
      <div className="bg-white border rounded-xl shadow-sm p-4">
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-semibold">{embedded ? 'הוספת משתמש' : 'משתמשי העסק'}</h2>
          <CloseSettingsButton />
        </div>
        {embedded && (
        <form onSubmit={handleSubmit} className="flex flex-wrap items-end gap-2">
          <div>
            <label className="block text-sm mb-1">
              שם <span className="text-red-600">*</span>
            </label>
            <input
              className="border rounded p-2"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div>
            <label className="block text-sm mb-1">
              מייל <span className="text-gray-400">(לא חובה)</span>
            </label>
            <input
              type="email"
              className="border rounded p-2"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div>
            <label className="block text-sm mb-1">
              טלפון <span className="text-red-600">*</span>
            </label>
            <input
              type="tel"
              placeholder="05XXXXXXXX"
              className="border rounded p-2"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </div>
          <button
            type="submit"
            disabled={saving}
            className="px-3 py-2 rounded-lg bg-emerald-600 text-white disabled:opacity-50"
          >
            {saving ? 'מוסיף…' : 'הוסף משתמש'}
          </button>
        </form>
        )}
        {error && <p className="text-red-600 text-sm mt-2">{error}</p>}
        <p className="text-gray-500 text-sm mt-2">
          {embedded
            ? 'משתמשי העסק נכנסים דרך Monday ולא מתחברים בעצמם, לכן מייל לא חובה. הטלפון חובה כדי שיוכלו לקבל התראות בוואטסאפ.'
            : 'המשתמשים מנוהלים בפורטל (הוספה, הסרה ושם), וחברים שעוד לא התחברו מתווספים לכאן אוטומטית. כאן משלימים לכל אחד טלפון כדי שיקבל התראות בוואטסאפ. אפשר לכתוב 050-1234567 או +972501234567, והמערכת ממירה לפורמט של וואטסאפ.'}
        </p>
      </div>

      <div className="overflow-x-auto">
      <table className="w-full bg-white border rounded-xl shadow-sm overflow-hidden">
        <thead>
          <tr>
            <th className="p-2 border-b text-right">שם</th>
            <th className="p-2 border-b text-right">מייל</th>
            <th className="p-2 border-b text-right">טלפון</th>
            <th className="p-2 border-b text-right">תפקיד</th>
            <th className="p-2 border-b"></th>
          </tr>
        </thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.id} className="border-b">
              <td className="p-2">{u.name}</td>
              <td className="p-2">{u.email}</td>
              <td className="p-2">
                {u.phone || <span className="text-red-600">חסר טלפון</span>}
              </td>
              <td className="p-2">{ROLE_LABELS[u.role] || u.role}</td>
              <td className="p-2">
                <button
                  onClick={() => setEditingUser(u)}
                  className="text-emerald-700 hover:underline text-sm"
                >
                  {embedded ? 'ערוך' : 'עדכן טלפון'}
                </button>
                {embedded && (
                  <button
                    onClick={() => handleDelete(u)}
                    className="text-red-600 hover:underline text-sm mr-3"
                  >
                    מחק
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>

      <AgentCard onChanged={load} />

      {editingUser && (
        <UserEditModal
          user={editingUser}
          nameEditable={embedded}
          onClose={() => setEditingUser(null)}
          onSaved={handleUserSaved}
        />
      )}
    </div>
  );
}
