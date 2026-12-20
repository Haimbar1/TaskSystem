import { useEffect, useState } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import Nav from './components/Nav.jsx';
import Login from './pages/Login.jsx';
import CreateBusiness from './pages/CreateBusiness.jsx';
import TableView from './views/TableView.jsx';
import KanbanStatusView from './views/KanbanStatusView.jsx';
import KanbanAssigneeView from './views/KanbanAssigneeView.jsx';
import UsersView from './views/UsersView.jsx';
import WhatsAppSettingsView from './views/WhatsAppSettingsView.jsx';
import WhatsAppLogView from './views/WhatsAppLogView.jsx';
import EmbedSettingsView from './views/EmbedSettingsView.jsx';
import StatusSettingsView from './views/StatusSettingsView.jsx';
import AuditLogView from './views/AuditLogView.jsx';
import MeetingsView from './views/MeetingsView.jsx';
import MeetingDetailView from './views/MeetingDetailView.jsx';
import ProjectsView from './views/ProjectsView.jsx';
import WhatsAppSentToast from './components/WhatsAppSentToast.jsx';
import UploadToast from './components/UploadToast.jsx';
import RecordingJobsToast from './components/RecordingJobsToast.jsx';
import RecorderHost from './components/RecorderHost.jsx';
import MeetingJobsWatcher from './components/MeetingJobsWatcher.jsx';
import { HelpWidget } from './components/HelpWidget.tsx';
import { helpFetch } from './api.js';
import PendingTaskOpener from './components/PendingTaskOpener.jsx';
import ActingUserPrompt from './components/ActingUserPrompt.jsx';
import { initActingUser } from './actingUser.js';
import { AppProvider } from './context/AppContext.jsx';
import { api } from './api.js';

const API_URL = import.meta.env.VITE_API_URL || '';

function MeetingsNotInMonday() {
  return (
    <div className="max-w-xl mx-auto mt-10 bg-white border rounded-xl p-6 text-center space-y-2">
      <div className="text-3xl">🔒</div>
      <div className="font-semibold text-gray-800">את הפגישות רואים רק באתר מערכת המשימות, אחרי התחברות</div>
      <div className="text-sm text-gray-600">
        בתוך Monday לא מוצגות פגישות, סיכומים ותמלולים. המשימות שנוצרו מפגישות מופיעות כאן כרגיל.
      </div>
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // Single Sign-On from the unified Portal: a ?sso_token=... means the portal already
    // verified this user and is handing off a short-lived token. The server (not this
    // page) verifies it and sets the real session cookie, so just forward the whole
    // browser there — it redirects back here once logged in.
    const params = new URLSearchParams(window.location.search);
    const ssoToken = params.get('sso_token');
    if (ssoToken) {
      window.location.href = `${API_URL}/api/auth/sso?token=${encodeURIComponent(ssoToken)}`;
      return;
    }
    // Embedded in another system (e.g. Monday) with a per-business token — same hand-off.
    const embedToken = params.get('embed_token');
    if (embedToken) {
      window.location.href = `${API_URL}/api/auth/embed?token=${encodeURIComponent(embedToken)}`;
      return;
    }
    api
      .me()
      .then((res) => {
        initActingUser(res.user);
        setUser(res.user);
      }).catch(() => setUser(null)).finally(() => setLoading(false));
  }, []);

  if (loading) return null;
  if (!user) return <Login />;

  // Inside Monday the shared embed login stands in for the business admin (server tenantRoutes.js)
  const canManageUsers = user.role === 'admin' || user.is_super_admin || user.is_embed;

  return (
    <AppProvider user={user}>
      <div dir="rtl" className="min-h-screen bg-gray-50">
        <Nav />
        <main className="p-4 max-w-[1920px] mx-auto">
          <Routes>
            <Route path="/" element={<TableView />} />
            <Route path="/kanban/status" element={<KanbanStatusView />} />
            <Route path="/kanban/assignee" element={<KanbanAssigneeView />} />
            <Route path="/kanban/project" element={<Navigate to="/meetings" replace />} />
            {/* no meetings inside Monday — only on the site, after signing in (Haim, 2026-12-20) */}
            <Route path="/meetings" element={user.is_embed ? <MeetingsNotInMonday /> : <MeetingsView />} />
            <Route path="/meetings/:id" element={user.is_embed ? <MeetingsNotInMonday /> : <MeetingDetailView />} />
            <Route path="/projects" element={<ProjectsView />} />
            <Route
              path="/users"
              element={canManageUsers ? <UsersView embedded={!!(user.activeTenantHasEmbed || user.is_embed)} /> : <Navigate to="/" replace />}
            />
            <Route
              path="/whatsapp-settings"
              element={canManageUsers ? <WhatsAppSettingsView /> : <Navigate to="/" replace />}
            />
            <Route
              path="/whatsapp-log"
              element={canManageUsers ? <WhatsAppLogView /> : <Navigate to="/" replace />}
            />
            <Route
              path="/status-settings"
              element={canManageUsers ? <StatusSettingsView /> : <Navigate to="/" replace />}
            />
            <Route
              path="/audit-log"
              element={canManageUsers ? <AuditLogView /> : <Navigate to="/" replace />}
            />
            <Route
              path="/embed-settings"
              element={user.is_super_admin ? <EmbedSettingsView /> : <Navigate to="/" replace />}
            />
            <Route
              path="/signup"
              element={user.is_super_admin ? <CreateBusiness /> : <Navigate to="/" replace />}
            />
          </Routes>
        </main>
      </div>
      <WhatsAppSentToast />
      <UploadToast />
      <RecordingJobsToast />
      <RecorderHost />
      <MeetingJobsWatcher />
      {/* The help assistant (asks the CRM's help service through /api/help) */}
      <HelpWidget
        apiBase="/api/help"
        fetcher={helpFetch}
        title="העוזר של מערכת המשימות"
        subtitle="איך עושים את זה במערכת המשימות?"
        welcome="שלום! אני העוזר של מערכת המשימות — אסביר איך יוצרים משימה, משייכים אחראים, משנים סטטוס בקנבן, ומתי נשלחות הודעות וואטסאפ. כתבו שאלה, צרפו צילום מסך (📎), או בחרו שאלה:"
      />
      <PendingTaskOpener />
      {user.is_embed && <ActingUserPrompt />}
    </AppProvider>
  );
}
