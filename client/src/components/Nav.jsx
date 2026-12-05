import { useState } from 'react';
import { NavLink } from 'react-router-dom';
import { useAppContext } from '../context/AppContext.jsx';
import { api } from '../api.js';
import TaskFormModal from './TaskFormModal.jsx';
import RecorderModal from './RecorderModal.jsx';
import SettingsMenu from './SettingsMenu.jsx';
import AppSwitcher from './AppSwitcher.jsx';
import ActingUserPicker from './ActingUserPicker.jsx';

function inIframe() {
  try {
    return window.self !== window.top;
  } catch {
    return true; // cross-origin parent blocks access to window.top
  }
}

export default function Nav() {
  const { user, bumpRefresh } = useAppContext();
  const [showTaskForm, setShowTaskForm] = useState(false);
  const [showRecorder, setShowRecorder] = useState(false);

  // Inside Monday the shared embed login stands in for the business admin (server tenantRoutes.js)
  const canManageUsers = user?.role === 'admin' || user?.is_super_admin || user?.is_embed;
  // The embed login is shared by the whole browser, so opening the embed link replaces a real
  // login in other tabs too. Outside the iframe it can be logged out of; inside it, logging out
  // would strand the iframe on a login page Google won't render there.
  const showLogout = !user?.is_embed || !inIframe();
  const linkClass = ({ isActive }) =>
    `shrink-0 whitespace-nowrap px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
      isActive ? 'bg-white text-teal-900' : 'text-teal-50/80 hover:bg-white/10 hover:text-white'
    }`;

  async function handleLogout() {
    await api.logout();
    window.location.reload();
  }

  return (
    <>
      <nav className="bg-gradient-to-l from-teal-950 to-teal-900 text-white shadow-md">
        {/* On a phone the view links go to a row of their own below (scrolling sideways by
            themselves), so the bar is never wider than the screen and the page can't slide. */}
        <div className="max-w-[1920px] mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="flex items-center gap-2 sm:gap-3">
            {/* Embedded (shared business login): no portal identity to switch modules with. Its
                gear has only what applies there (SettingsMenu), and no log out inside the iframe. */}
            {!user?.is_embed && <AppSwitcher />}
            <SettingsMenu
              user={user}
              canManageUsers={canManageUsers}
              onLogout={showLogout ? handleLogout : null}
            />
            {/* The site's favicon (client/public/favicon.svg) doubles as the logo. */}
            <img src="/favicon.svg" alt="" className="w-9 h-9" />
            <div className="hidden sm:block">
              <div className="font-bold leading-tight">מערכת ניהול משימות</div>
              {user?.activeTenantName && (
                <div className="text-xs text-teal-100/70 leading-tight">{user.activeTenantName}</div>
              )}
            </div>
          </div>

          <div className="order-last w-full lg:order-none lg:w-auto flex items-center gap-1 overflow-x-auto">
            <NavLink to="/" end className={linkClass}>
              טבלה
            </NavLink>
            <NavLink to="/kanban/status" className={linkClass}>
              קנבן לפי סטטוס
            </NavLink>
            {/* Not on a phone (Haim, 2026-10-25) — the status Kanban covers it there. */}
            <NavLink to="/kanban/assignee" className={(s) => `hidden sm:block ${linkClass(s)}`}>
              קנבן לפי אחראי
            </NavLink>
            <NavLink to="/meetings" className={linkClass}>
              פגישות
            </NavLink>
            {/* The action log in the bar (Haim, 2026-10-28) — the business's people are in the gear
                menu ("משתמשי העסק (Monday)"). */}
            {canManageUsers && (
              <NavLink to="/audit-log" className={linkClass}>
                יומן פעולות
              </NavLink>
            )}
          </div>

          <div className="flex items-center gap-2">
            {/* Shared Monday login: who's using this device, for the action log. */}
            {user?.is_embed && <ActingUserPicker />}
            <button
              onClick={() => setShowRecorder(true)}
              title="הקלטת ישיבה או הודעה קולית"
              aria-label="הקלטה חדשה"
              className="whitespace-nowrap px-3 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-sm font-medium shadow-sm transition-colors"
            >
              🎙 <span className="hidden sm:inline">הקלטה חדשה</span>
            </button>
            <button
              onClick={() => setShowTaskForm(true)}
              className="whitespace-nowrap px-2.5 sm:px-3 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-white text-sm font-medium transition-colors"
            >
              + משימה חדשה
            </button>
            {showLogout && (
              <>
                <span className="hidden md:inline text-sm text-teal-100/80">
                  {user?.is_embed ? 'מחובר דרך Monday' : user?.name || user?.email}
                </span>
                <button
                  onClick={handleLogout}
                  className="whitespace-nowrap px-2.5 sm:px-3 py-2 rounded-lg border border-white/20 text-sm text-teal-50 hover:bg-white/10 transition-colors"
                >
                  התנתקות
                </button>
              </>
            )}
          </div>
        </div>
      </nav>

      {showRecorder && <RecorderModal onClose={() => setShowRecorder(false)} />}
      {showTaskForm && (
        <TaskFormModal
          onClose={() => setShowTaskForm(false)}
          onCreated={() => bumpRefresh()}
        />
      )}
    </>
  );
}
