import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { isRecordingActive } from '../lib/activeRecording.js';

// The messages system's icon is green (WhatsApp's color) — the 💬 emoji isn't.
const WA_ICON = (
  <svg viewBox="0 0 24 24" className="w-7 h-7">
    <path fill="#25D366" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2z" />
    <circle cx="8" cy="12" r="1.3" fill="#fff" />
    <circle cx="12" cy="12" r="1.3" fill="#fff" />
    <circle cx="16" cy="12" r="1.3" fill="#fff" />
  </svg>
);

const ICONS = { CRM: '📇', WHATSAPP: WA_ICON, TASKS: '✅', BOTAPP: '🤖', SITE: '🌐', PRICING: '🧮', SEOGEO: '🔎', SEO: '🔎', MARKETING: '📣', CAD: '📐', AUTOCAD: '📐', DXF: '📐', PURCHASING: '🛒', ONBOARDING: '🚀', TASKSYSTEM: '✅' };

// The marketing module (organic + paid posts) - a white megaphone on blue (Haim, 2026-11-19); by its
// key, or its name if the key was typed differently.
const isMarketingModule = (m) => String(m.key || '').toLowerCase() === 'marketing' || /פרסום|פירסום|שיווק/.test(m.name || '');

// Short labels — the portal's names start with "מערכת", which cut off the actual name.
const NAMES = { CRM: 'CRM', WHATSAPP: 'ואטסאפ', TASKS: 'משימות', BOTAPP: 'בוט' };
// no "מערכת" anywhere in the label (Haim, 2026-11-19)
const shortName = (m) => NAMES[m.key.toUpperCase()] || m.name.replace(/מערכת\s*/g, '').trim() || m.name;

export default function AppSwitcher() {
  const [isOpen, setIsOpen] = useState(false);
  const [modules, setModules] = useState(null);
  const [launchingKey, setLaunchingKey] = useState(null);
  const containerRef = useRef(null);

  useEffect(() => {
    if (!isOpen || modules !== null) return;
    api
      .getSwitcherModules()
      .then((res) => setModules(res.modules))
      .catch(() => setModules([]));
  }, [isOpen, modules]);

  useEffect(() => {
    if (!isOpen) return;
    const onClickOutside = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) setIsOpen(false);
    };
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, [isOpen]);

  async function handleLaunch(moduleKey) {
    // On a phone a page in a background tab loses the microphone, so even a new tab stops a recording:
    // ask first (Haim, 2026-12-12 — went to the CRM from this menu mid-meeting and the recording stopped)
    const phone = window.matchMedia?.('(pointer: coarse)').matches || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    if (isRecordingActive() && phone && !window.confirm('יש הקלטה פעילה.\nבטלפון, מעבר למערכת אחרת עוצר את המיקרופון — ההקלטה תיעצר עד שתחזרו לכאן, והקטע שבאמצע לא יוקלט.\n\nלעבור בכל זאת?')) return;
    setLaunchingKey(moduleKey);
    // Open the tab synchronously in direct response to the click (opening it after the
    // await gets popup-blocked). No 'noreferrer' flag: it makes window.open return null.
    const newTab = window.open('', '_blank');
    if (newTab) newTab.opener = null;
    try {
      const { redirectUrl } = await api.getSwitcherToken(moduleKey);
      if (newTab) newTab.location.href = redirectUrl;
      // no new tab (popup blocked): during a recording never leave this tab — leaving stops the microphone
      // (Haim, 2026-12-12: moved to the CRM mid-meeting and the recording stopped)
      else if (isRecordingActive()) {
        window.alert('יש הקלטה פעילה, ולכן המערכת לא תעבור באותה לשונית — זה יעצור את ההקלטה.\nהדפדפן חסם פתיחת לשונית חדשה: אשרו חלונות קופצים לאתר הזה ונסו שוב, או פתחו את ה-CRM בלשונית חדשה בעצמכם.');
        return;
      } else window.location.href = redirectUrl;
      setIsOpen(false);
    } catch {
      newTab?.close();
    } finally {
      setLaunchingKey(null);
    }
  }

  return (
    <div className="relative" ref={containerRef}>
      <button
        onClick={() => setIsOpen((v) => !v)}
        title="מעבר בין מערכות"
        className="p-2 rounded-lg text-teal-50 hover:bg-white/10 transition-colors"
      >
        <svg viewBox="0 0 24 24" className="w-5 h-5" fill="currentColor">
          {[4, 12, 20].flatMap((y) =>
            [4, 12, 20].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="2" />)
          )}
        </svg>
      </button>

      {isOpen && (
        <div className="absolute right-0 mt-2 w-64 max-w-[calc(100vw-1rem)] max-h-[70vh] overflow-y-auto bg-white text-gray-800 rounded-xl shadow-lg border border-gray-200 p-3 z-40">
          {modules === null ? (
            <p className="text-xs text-gray-400 text-center py-4">טוען...</p>
          ) : modules.length === 0 ? (
            <p className="text-xs text-gray-400 text-center py-4">אין מערכות נוספות זמינות</p>
          ) : (
            <div className="grid grid-cols-3 gap-2">
              <a
                href="https://portal.smartesek.com"
                onClick={(e) => {
                  const phone = window.matchMedia?.('(pointer: coarse)').matches;
                  if (isRecordingActive() && phone && !window.confirm('יש הקלטה פעילה. בטלפון, מעבר לפורטל עוצר את ההקלטה עד שתחזרו לכאן. לעבור בכל זאת?')) e.preventDefault();
                }}
                target="_blank"
                rel="noreferrer"
                title="מעבר לפורטל"
                className="flex flex-col items-center gap-1 p-2 rounded-lg hover:bg-gray-50 transition-colors"
              >
                <span className="text-2xl">🏠</span>
                <span className="text-[10px] text-gray-600 truncate w-full text-center">הפורטל</span>
              </a>
              {modules.map((m) => (
                <button
                  key={m.key}
                  onClick={() => handleLaunch(m.key)}
                  disabled={launchingKey === m.key}
                  title={m.name}
                  className="flex flex-col items-center gap-1 p-2 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-50"
                >
                  {isMarketingModule(m) ? (
                    <span className="w-8 h-8 rounded-lg bg-blue-600 text-white flex items-center justify-center">
                      <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m3 11 18-5v12L3 14v-3z" /><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6" /></svg>
                    </span>
                  ) : (
                    <span className="text-2xl">{ICONS[m.key.toUpperCase()] || m.icon || '🔗'}</span>
                  )}
                  <span className="text-xs text-gray-600 truncate w-full text-center">{shortName(m)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
