import { api } from '../api.js';

// Pick an audio file from the person's Google Drive and download it as a File (Haim, 2026-12-05).
// All in the browser: Google Identity Services gives a token for this tab (read-only Drive access, kept
// only in memory — "connecting" = Google's sign-in popup), the Google Picker shows their Drive, and the
// file is downloaded with that token. Nothing about Drive is stored on our server.

const SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const AUDIO_TYPES = [
  'audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/x-m4a', 'audio/m4a', 'audio/wav', 'audio/x-wav', 'audio/wave',
  'audio/ogg', 'audio/webm', 'audio/aac', 'audio/x-aac', 'video/mp4', 'video/webm',
].join(',');

const loadScript = (src) =>
  new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve();
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('לא ניתן לטעון את גוגל. בדקו את החיבור לאינטרנט (או חוסם פרסומות) ונסו שוב.'));
    document.head.appendChild(s);
  });

// the token, kept for the page's life (it lasts about an hour)
let token = null;
let tokenUntil = 0;

function getToken(clientId) {
  if (token && Date.now() < tokenUntil) return Promise.resolve(token);
  return new Promise((resolve, reject) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPE,
      callback: (r) => {
        if (r.error || !r.access_token) return reject(new Error(r.error === 'access_denied' ? 'ההתחברות לגוגל דרייב בוטלה' : `ההתחברות לגוגל נכשלה (${r.error || 'ללא תשובה'})`));
        token = r.access_token;
        tokenUntil = Date.now() + (Number(r.expires_in) || 3000) * 1000 - 60_000;
        resolve(token);
      },
      error_callback: (e) => reject(new Error(e?.type === 'popup_closed' ? 'ההתחברות לגוגל דרייב בוטלה' : 'החלון של גוגל נחסם — אפשרו חלונות קופצים לאתר ונסו שוב')),
    });
    client.requestAccessToken();
  });
}

function showPicker(accessToken, apiKey) {
  return new Promise((resolve) => {
    const g = window.google.picker;
    const view = new g.DocsView(g.ViewId.DOCS).setMimeTypes(AUDIO_TYPES).setIncludeFolders(true).setSelectFolderEnabled(false);
    const recent = new g.DocsView(g.ViewId.DOCS).setMimeTypes(AUDIO_TYPES).setOwnedByMe(false).setIncludeFolders(true); // shared with me
    const picker = new g.PickerBuilder()
      .addView(view)
      .addView(recent)
      .enableFeature(g.Feature.SUPPORT_DRIVES)
      .enableFeature(g.Feature.MULTISELECT_ENABLED)
      .setOAuthToken(accessToken)
      .setDeveloperKey(apiKey)
      .setLocale('iw')
      .setTitle('בחרו הקלטה מגוגל דרייב')
      .setCallback((data) => {
        if (data.action === g.Action.PICKED) resolve(data.docs);
        else if (data.action === g.Action.CANCEL) resolve(null);
      })
      .build();
    picker.setVisible(true);
  });
}

// onStatus('connecting' | 'downloading'); resolves an array of Files (one or several), or null when the person closed the window.
// Throws an Error with a message fit to show.
export async function pickFromGoogleDrive(onStatus = () => {}) {
  const cfg = await api.getGoogleDriveConfig().catch(() => ({}));
  if (!cfg.clientId || !cfg.apiKey) {
    throw new Error('החיבור לגוגל דרייב עוד לא הוגדר באתר (חסר מפתח Google Picker). פנו למנהל המערכת.');
  }
  onStatus('connecting');
  await Promise.all([loadScript('https://accounts.google.com/gsi/client'), loadScript('https://apis.google.com/js/api.js')]);
  await new Promise((resolve, reject) => window.gapi.load('picker', { callback: resolve, onerror: () => reject(new Error('לא ניתן לטעון את בחירת הקבצים של גוגל')) }));
  const accessToken = await getToken(cfg.clientId);
  const docs = await showPicker(accessToken, cfg.apiKey);
  if (!docs?.length) return null;
  onStatus('downloading');
  const files = [];
  for (const doc of docs) {
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(doc.id)}?alt=media&supportsAllDrives=true`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) {
      if (res.status === 401) token = null;
      throw new Error(res.status === 403 ? `אין הרשאה להוריד את "${doc.name}" מגוגל דרייב` : `ההורדה של "${doc.name}" מגוגל דרייב נכשלה (${res.status})`);
    }
    const blob = await res.blob();
    files.push(new File([blob], doc.name || 'הקלטה', { type: doc.mimeType || blob.type || '' }));
  }
  return files;
}
