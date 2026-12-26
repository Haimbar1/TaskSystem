import { ensureActingUser, getActingUserId, setActingUserId } from './actingUser.js';

const API_URL = import.meta.env.VITE_API_URL || '';

// Inside Monday a change waits for "מי את/ה?" when nobody was picked on this device yet
// (actingUser.js) — except the people list itself, where the first people are added.
const asksWhoAmI = (path, options) =>
  (options.method || 'GET') !== 'GET' && !path.startsWith('/api/auth/') && !path.startsWith('/api/users');

async function request(path, options = {}, retried = false) {
  if (asksWhoAmI(path, options)) await ensureActingUser();
  const actingUser = getActingUserId();
  const res = await fetch(`${API_URL}${path}`, {
    credentials: 'include',
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(actingUser && { 'X-Acting-User': actingUser }),
      ...options.headers,
    },
  });
  // A read that failed on the server side (e.g. the shared database briefly full) is tried again
  // twice, a second or two apart, before the screen shows an error. Changes are never re-sent.
  if (res.status >= 500 && (options.method || 'GET') === 'GET' && (retried === false || typeof retried === 'number') && (retried || 0) < 2) {
    await new Promise((r) => setTimeout(r, 1200 * ((retried || 0) + 1)));
    return request(path, options, (retried || 0) + 1);
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    // The remembered person is gone (e.g. removed from the business): ask again, once.
    if (body?.code === 'acting-user-required' && !retried) {
      setActingUserId('', { remember: false });
      return request(path, options, true);
    }
    throw new Error(body?.error || `API error ${res.status}`);
  }
  if (res.status === 204) return null;
  return res.json();
}

// "עדכן על שינויים" sends the WhatsApp update server-side and returns the messages as
// `whatsappMessages`; announce them so WhatsAppSentToast can tell the user who got one.
function announceWhatsApp(result) {
  if (result?.whatsappMessages?.length) {
    window.dispatchEvent(new CustomEvent('whatsapp-sent', { detail: result.whatsappMessages }));
  }
  return result;
}
// The same for a save or a note that sent the update along with it.
function announceUpdate(saved) {
  if (saved?.whatsappUpdate) announceWhatsApp(saved.whatsappUpdate);
  return saved;
}

// For the help assistant (components/HelpWidget.tsx): a plain fetch with this site's login cookie
export const helpFetch = (path, init = {}) => fetch(`${API_URL}${path}`, { credentials: 'include', ...init });

export const api = {
  getGoogleDriveConfig: () => request('/api/google-drive/config'),
  getTasks: (params = {}) => request(`/api/tasks?${new URLSearchParams(params)}`),
  getPendingTask: () => request('/api/tasks/pending-open'),
  // With send_update: true the server also sends the WhatsApp update ({ ...task, whatsappUpdate }).
  createTask: (data) => request('/api/tasks', { method: 'POST', body: JSON.stringify(data) }).then(announceUpdate),
  updateTask: (id, data) =>
    request(`/api/tasks/${id}`, { method: 'PATCH', body: JSON.stringify(data) }).then(announceUpdate),
  getPendingUpdate: (id) => request(`/api/tasks/${id}/pending-update`),
  sendTaskUpdate: (id) => request(`/api/tasks/${id}/send-update`, { method: 'POST' }).then(announceWhatsApp),
  deleteTask: (id) => request(`/api/tasks/${id}`, { method: 'DELETE' }),
  getTaskNotes: (id) => request(`/api/tasks/${id}/notes`),
  // A note goes out on WhatsApp as soon as it's added ({ ...note, whatsappUpdate }).
  addTaskNote: (id, body) =>
    request(`/api/tasks/${id}/notes`, { method: 'POST', body: JSON.stringify({ body }) }).then(announceUpdate),
  getTaskAttachments: (id) => request(`/api/tasks/${id}/attachments`),
  // The file goes as the raw body (see server/src/routes/taskRoutes.js), its name/type in headers.
  addTaskAttachment: (id, file) =>
    request(`/api/tasks/${id}/attachments`, {
      method: 'POST',
      body: file,
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-File-Name': encodeURIComponent(file.name || 'קובץ'),
        'X-File-Type': file.type || 'application/octet-stream',
      },
    }),
  setTaskAttachmentThumb: (id, attachmentId, blob) =>
    request(`/api/tasks/${id}/attachments/${attachmentId}/thumb`, {
      method: 'PUT',
      body: blob,
      headers: { 'Content-Type': 'application/octet-stream' },
    }),
  deleteTaskAttachment: (id, attachmentId) =>
    request(`/api/tasks/${id}/attachments/${attachmentId}`, { method: 'DELETE' }),
  // The file's contents as a Blob — fetched with the login cookie, so it works for <img> and links
  // through URL.createObjectURL (inside Monday too, where a plain <img src> to the API may lack it).
  // thumb: the small copy (the table's "תמונה" column) instead of the file itself.
  getTaskAttachmentBlob: async (id, attachmentId, { thumb = false } = {}) => {
    const path = `/api/tasks/${id}/attachments/${attachmentId}${thumb ? '/thumb' : ''}`;
    const res = await fetch(`${API_URL}${path}`, { credentials: 'include' });
    if (!res.ok) throw new Error(`API error ${res.status}`);
    // A big file (a video) comes in parts: the first is this answer, the rest are asked for by number.
    const parts = Number(res.headers.get('X-Parts')) || 0;
    if (!parts) return res.blob();
    const type = decodeURIComponent(res.headers.get('X-File-Type') || '') || 'application/octet-stream';
    const blobs = [await res.blob()];
    for (let i = 1; i < parts; i++) {
      const r = await fetch(`${API_URL}${path}?part=${i}`, { credentials: 'include' });
      if (!r.ok) throw new Error(`API error ${r.status}`);
      blobs.push(await r.blob());
    }
    return new Blob(blobs, { type });
  },
  // Where a <video> can play the file from, in ranges (server: .../stream); the login cookie goes with it.
  attachmentStreamUrl: (id, attachmentId) => `${API_URL}/api/tasks/${id}/attachments/${attachmentId}/stream`,
  // A file bigger than one request: begin, send each part, complete (server/src/routes/taskRoutes.js).
  beginLargeAttachment: (id, file, parts) =>
    request(`/api/tasks/${id}/attachments/large`, {
      method: 'POST',
      body: JSON.stringify({ file_name: file.name || 'קובץ', mime_type: file.type || '', size: file.size, parts }),
    }),
  addTaskAttachmentPart: (id, attachmentId, idx, blob) =>
    request(`/api/tasks/${id}/attachments/${attachmentId}/parts/${idx}`, {
      method: 'PUT',
      body: blob,
      headers: { 'Content-Type': 'application/octet-stream' },
    }),
  completeLargeAttachment: (id, attachmentId) =>
    request(`/api/tasks/${id}/attachments/${attachmentId}/complete`, { method: 'POST' }),
  // Meetings and voice notes (server/src/routes/meetingRoutes.js). created_by is only used inside an
  // embed, where the shared login needs to be told who is acting.
  // The projects tasks and meetings belong to (server routes/taskProjectRoutes.js)
  getTaskProjects: (includeArchived = false) => request(`/api/task-projects${includeArchived ? '?archived=include' : ''}`),
  createTaskProject: (data) => request('/api/task-projects', { method: 'POST', body: JSON.stringify(data) }),
  updateTaskProject: (id, data) => request(`/api/task-projects/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteTaskProject: (id) => request(`/api/task-projects/${id}`, { method: 'DELETE' }),
  getMondayProjectOptions: () => request('/api/task-projects/monday-options'),
  projectFromMonday: (mondayItemId) => request('/api/task-projects/from-monday', { method: 'POST', body: JSON.stringify({ monday_item_id: mondayItemId }) }),
  importMondayProjects: () => request('/api/task-projects/import-monday', { method: 'POST', body: '{}' }),
  getMeetings: (q = '') => request(`/api/meetings${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  // learning a voice from a meeting: the piece's audio (a Blob), and the cut 16kHz WAV sent back
  meetingVoiceClipAudio: async (id, clipId) => {
    const actingUser = getActingUserId();
    const res = await fetch(`${API_URL}/api/meetings/${id}/voice-clips/${clipId}/audio`, { credentials: 'include', headers: actingUser ? { 'X-Acting-User': actingUser } : {} });
    if (!res.ok) throw new Error(`API error ${res.status}`);
    return res.blob();
  },
  learnMeetingVoice: (id, clipId, audio_base64) => request(`/api/meetings/${id}/voice-clips/${clipId}/learn`, { method: 'POST', body: JSON.stringify({ audio_base64 }) }),
  formatMeetingTranscript: (id, part) => request(`/api/meetings/${id}/format-transcript`, { method: 'POST', body: JSON.stringify({ part }) }),
  getMeeting: (id) => request(`/api/meetings/${id}`),
  updateMeeting: (id, data) => request(`/api/meetings/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteMeeting: (id) => request(`/api/meetings/${id}`, { method: 'DELETE' }),
  getMeetingMoveTargets: () => request('/api/meetings/move-targets'),
  getMeetingMoveTargetUsers: (tenantId) => request(`/api/meetings/move-targets/${tenantId}/users`),
  moveMeeting: (id, data) => request(`/api/meetings/${id}/move`, { method: 'POST', body: JSON.stringify(data) }),
  uploadMeetingAudio: (uploadId, idx, blob) =>
    request(`/api/meetings/audio/${uploadId}/${idx}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: blob,
    }),
  // Voice input for a text field: a short recording in, the text out (server/src/routes/dictationRoutes.js)
  dictate: (blob, { checklist = false } = {}) =>
    request(`/api/dictation${checklist ? '?checklist=1' : ''}`, { method: 'POST', headers: { 'Content-Type': blob.type || 'audio/webm' }, body: blob }),
  structureDictation: (text) => request('/api/dictation/checklist', { method: 'POST', body: JSON.stringify({ text }) }),
  enqueueRecordingJob: (data) =>
    request('/api/meetings/jobs', { method: 'POST', body: JSON.stringify({ created_by: getActingUserId() || undefined, ...data }) }),
  runRecordingJob: (id) => request(`/api/meetings/jobs/${id}/run`, { method: 'POST', body: JSON.stringify({ created_by: getActingUserId() || undefined }) }),
  getRecordingJob: (id) => request(`/api/meetings/jobs/${id}`),
  getRecordingJobs: () => request('/api/meetings/jobs'),
  dismissRecordingJob: (id) => request(`/api/meetings/jobs/${id}/dismiss`, { method: 'POST' }),
  dismissAllRecordingJobs: () => request('/api/meetings/jobs/dismiss-all', { method: 'POST' }),
  retryRecordingJob: (id) => request(`/api/meetings/jobs/${id}/retry`, { method: 'POST' }),
  transcribeRecording: (data) => request('/api/meetings/transcribe', { method: 'POST', body: JSON.stringify(data) }),
  analyzeRecording: (data) =>
    request('/api/meetings/analyze', { method: 'POST', body: JSON.stringify({ created_by: getActingUserId() || undefined, ...data }) }),
  createTasksFromItems: (data) =>
    request('/api/meetings/create-tasks', { method: 'POST', body: JSON.stringify({ created_by: getActingUserId() || undefined, ...data }) }),
  makeMeetingRecap: (id, force = false) => request(`/api/meetings/${id}/recap${force ? '?force=1' : ''}`, { method: 'POST' }),
  getMeetingRecapBasis: (id) => request(`/api/meetings/${id}/recap-basis`),
  makeMeetingInfographic: (id) => request(`/api/meetings/${id}/infographic`, { method: 'POST' }),
  sendMeetingSummary: (id, body = {}) => request(`/api/meetings/${id}/send-summary`, { method: 'POST', body: JSON.stringify(body) }),
  getUsers: () => request('/api/users'),
  // 🤖 Claude as a user (components/AgentCard.jsx)
  getAgent: () => request('/api/users/agent'),
  connectAgent: () => request('/api/users/agent', { method: 'POST' }),
  revokeAgent: () => request('/api/users/agent/key', { method: 'DELETE' }),
  getVoices: () => request('/api/users/voices'),
  saveVoice: (id, audio, mime) => request(`/api/users/${id}/voice`, { method: 'PUT', body: JSON.stringify({ audio, mime }) }),
  deleteVoice: (id) => request(`/api/users/${id}/voice`, { method: 'DELETE' }),
  inviteUser: (data) => request('/api/users/invite', { method: 'POST', body: JSON.stringify(data) }),
  updateUser: (id, data) => request(`/api/users/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteUser: (id) => request(`/api/users/${id}`, { method: 'DELETE' }),
  getSwitcherTenants: () => request('/api/auth/switcher/tenants'),
  getSwitchTenantToken: (portalTenantId) =>
    request('/api/auth/switcher/tenant', { method: 'POST', body: JSON.stringify({ portalTenantId }) }),
  createTenant: (data) => request('/api/tenants', { method: 'POST', body: JSON.stringify(data) }),
  getWhatsAppSettings: () => request('/api/tenants/whatsapp-settings'),
  updateWhatsAppSettings: (data) =>
    request('/api/tenants/whatsapp-settings', { method: 'PATCH', body: JSON.stringify(data) }),
  getOverdueCheck: () => request('/api/tenants/overdue-check'),
  setOverdueCheckHour: (hour) =>
    request('/api/tenants/overdue-check', { method: 'PUT', body: JSON.stringify({ hour }) }),
  setWhatsAppAnyHour: (anyHour) =>
    request('/api/tenants/overdue-check', { method: 'PUT', body: JSON.stringify({ any_hour: anyHour }) }),
  runOverdueCheck: () => request('/api/tenants/overdue-check/run', { method: 'POST' }),
  getMeetingTemplate: () => request('/api/tenants/meeting-template'),
  updateMeetingTemplate: (data) => request('/api/tenants/meeting-template', { method: 'PUT', body: JSON.stringify(data) }),
  getWhatsAppTemplates: () => request('/api/tenants/whatsapp-templates'),
  updateWhatsAppTemplates: (settings) =>
    request('/api/tenants/whatsapp-templates', { method: 'PUT', body: JSON.stringify({ settings }) }),
  getWhatsAppSources: () => request('/api/tenants/whatsapp-sources'),
  takeWhatsAppFrom: ({ origin, tenant_id, whatsapp_phone_number_id }) =>
    request('/api/tenants/whatsapp-settings/take-from', {
      method: 'POST',
      body: JSON.stringify({ origin, sourceTenantId: tenant_id, phoneNumberId: whatsapp_phone_number_id }),
    }),
  getWhatsAppLog: (q = '') =>
    request(`/api/tenants/whatsapp-log${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`, { cache: 'no-store' }),
  deleteWhatsAppLogMessage: (id) => request(`/api/tenants/whatsapp-log/${id}`, { method: 'DELETE' }),
  getAuditLog: () => request('/api/tenants/audit-log'),
  getTaskStatuses: () => request('/api/tenants/task-statuses'),
  updateTaskStatuses: (statuses) =>
    request('/api/tenants/task-statuses', { method: 'PUT', body: JSON.stringify({ statuses }) }),
  getEmbedToken: () => request('/api/tenants/embed-token'),
  rotateEmbedToken: () => request('/api/tenants/embed-token', { method: 'POST' }),
  clearEmbedToken: () => request('/api/tenants/embed-token', { method: 'DELETE' }),
  switchTenant:(tenantId) => request('/api/auth/switch-tenant', { method: 'POST', body: JSON.stringify({ tenantId }) }),
  me: () => request('/api/auth/me'),
  // The "פרויקטים" screen: projects + their items' stations from the business's monday board
  getProjects: ({ scope = 'active', fresh = false } = {}) => request(`/api/projects?scope=${scope}${fresh ? '&fresh=1' : ''}`),
  getProjectsSettings: () => request('/api/projects/settings'),
  saveProjectNote: (mainId, notes, itemName) =>
    request(`/api/projects/items/${mainId}/notes`, { method: 'PUT', body: JSON.stringify({ notes, item_name: itemName }) }),
  saveProjectStation: (subId, mainId, station, itemName) =>
    request(`/api/projects/items/${subId}/station`, { method: 'PUT', body: JSON.stringify({ station, main_id: mainId, item_name: itemName }) }),
  saveProjectsSettings: (data) => request('/api/projects/settings', { method: 'PUT', body: JSON.stringify(data) }),
  getSwitcherModules: () => request('/api/auth/switcher/modules'),
  getSwitcherToken: (moduleKey) =>
    request('/api/auth/switcher/token', { method: 'POST', body: JSON.stringify({ moduleKey }) }),
  logout: () => request('/api/auth/logout', { method: 'POST' }),
};
