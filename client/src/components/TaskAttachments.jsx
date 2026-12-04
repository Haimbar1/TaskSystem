import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';

// "קבצים מצורפים" in the task form (server/src/services/taskAttachments.js): pick files, drop them
// here, or paste (Ctrl+V) a screenshot or copied file anywhere in the task window. Images show as
// thumbnails; clicking one opens it large. In a new task (no taskId yet) the files wait here and
// TaskFormModal uploads them with uploadAttachment once the task is created.

const PART = 4_000_000; // just under the server's 4MB (MAX_BYTES) per request
const PARALLEL = 3; // parts in flight at once (the server keeps only a few DB connections per instance)
const THUMB_SIZE = 480; // px, the longer side of the table's thumbnail (shown at 40–48px, sharp on retina)
export const isVideo = (a) => /^video\//i.test(a.mime_type ?? a.type ?? '');
export const isImage = (a) => /^image\/(png|jpe?g|gif|webp|bmp|avif)$/i.test(a.mime_type ?? a.type ?? '');

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatTime(value) {
  return new Date(value).toLocaleString('he-IL', {
    timeZone: 'Asia/Jerusalem',
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

// A pasted screenshot is always called "image.png"; give it a name worth keeping.
function nameForPasted(file) {
  if (file.name && file.name !== 'image.png') return file;
  const ext = (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
  const stamp = new Date().toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '-');
  return new File([file], `צילום-מסך_${stamp}.${ext}`, { type: file.type });
}

// A small JPEG of an image (the server has no image library), or null if the browser can't read it.
async function makeThumb(file) {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, THUMB_SIZE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; // transparent PNGs on white, not black
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
  } catch {
    return null;
  }
}

// Tries again after 1, 2, 4, 8, 15s — a request that fails for a moment shouldn't end the upload.
async function withRetry(fn, waits = [1000, 2000, 4000, 8000, 15000], isCancelled = () => false) {
  for (let attempt = 0; ; attempt++) {
    if (isCancelled()) throw new Error('ההעלאה בוטלה');
    try {
      return await fn();
    } catch (err) {
      if (attempt >= waits.length || isCancelled()) throw err;
      await new Promise((r) => setTimeout(r, waits[attempt]));
    }
  }
}

// A frame of a video as a small JPEG (the browser decodes it; null when it can't, e.g. some .mkv codecs).
async function makeVideoThumb(fileOrUrl, credentials = false) {
  const isUrl = typeof fileOrUrl === 'string';
  const url = isUrl ? fileOrUrl : URL.createObjectURL(fileOrUrl);
  try {
    const video = document.createElement('video');
    if (credentials) video.crossOrigin = 'use-credentials';
    video.muted = true;
    video.preload = 'auto';
    video.playsInline = true;
    video.src = url;
    const once = (ev) => new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timeout')), 10000);
      video.addEventListener(ev, () => (clearTimeout(t), resolve()), { once: true });
      video.addEventListener('error', () => (clearTimeout(t), reject(new Error('video error'))), { once: true });
    });
    await once('loadeddata');
    const scale = Math.min(1, THUMB_SIZE / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    // The first frame is often black: try 10%, 25%, 50% into the video and keep the first that isn't dark.
    const dur = video.duration || 2;
    for (const at of [0.1, 0.25, 0.5]) {
      video.currentTime = dur * at;
      await once('seeked');
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let sum = 0;
      for (let i = 0; i < px.length; i += 16) sum += px[i] + px[i + 1] + px[i + 2];
      if (sum / (px.length / 16) / 3 > 25) break;
    }
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  } catch {
    return null;
  } finally {
    if (!isUrl) URL.revokeObjectURL(url);
  }
}

// A video played in the page (a popup window comes up blank, and phones block it). Saved files play
// from the server in ranges, so nothing big is downloaded first.
export function VideoViewer({ src, name, credentials, onClose }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && (e.stopPropagation(), onClose());
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[100] bg-black/85 flex flex-col items-center justify-center p-4" onClick={onClose}>
      <video
        src={src}
        controls
        autoPlay
        playsInline
        crossOrigin={credentials ? 'use-credentials' : undefined}
        className="max-w-full max-h-[80vh] rounded shadow-lg bg-black"
        onClick={(e) => e.stopPropagation()}
      />
      <div className="mt-3 flex items-center gap-3 text-white text-sm" onClick={(e) => e.stopPropagation()}>
        <span className="truncate max-w-[60vw]">{name}</span>
        <button type="button" onClick={onClose} className="underline">סגור</button>
      </div>
      <p className="text-xs text-white/60 mt-2">אם הווידאו לא מנגן, הדפדפן לא תומך בפורמט שלו (קורה עם mkv) — עדיף להעלות mp4.</p>
    </div>
  );
}

// Uploads one file, and for an image its thumbnail too (a failed thumbnail only means the table
// loads the full image instead).
export async function uploadAttachment(taskId, file) {
  // Progress goes out as a window event (UploadToast shows it wherever the person is — also after the
  // task window has closed and the files of a new task are still going up).
  const key = crypto.randomUUID();
  const report = (state, pct = 0, error = '') =>
    window.dispatchEvent(new CustomEvent('upload-progress', { detail: { key, name: file.name, size: file.size, state, pct, error } }));
  let cancelled = false;
  const onCancel = (e) => {
    if (e.detail?.key === key) cancelled = true;
  };
  window.addEventListener('upload-cancel', onCancel);
  const stopped = () => cancelled;
  let attachmentId = null;
  report('uploading', 0);
  try {
    let saved;
    if (file.size <= PART) {
      saved = await withRetry(() => api.addTaskAttachment(taskId, file), undefined, stopped);
    } else {
      const parts = Math.ceil(file.size / PART);
      const { id } = await withRetry(() => api.beginLargeAttachment(taskId, file, parts), undefined, stopped);
      attachmentId = id;
      let next = 0;
      let done = 0;
      // PARALLEL workers each take the next part until none is left; one failing part stops them all.
      const worker = async () => {
        while (next < parts && !cancelled) {
          const i = next++;
          // A busy server / flaky connection gets several retries per part, each after a longer wait.
          try {
            await withRetry(() => api.addTaskAttachmentPart(taskId, id, i, file.slice(i * PART, (i + 1) * PART)), undefined, stopped);
          } catch (err) {
            next = parts;
            throw new Error(`חלק ${i + 1} מתוך ${parts} נכשל: ${err.message}`);
          }
          report('uploading', Math.round((++done / parts) * 100));
        }
      };
      await Promise.all(Array.from({ length: Math.min(PARALLEL, parts) }, worker));
      saved = await withRetry(() => api.completeLargeAttachment(taskId, id), undefined, stopped);
    }
    if (isImage(saved) || isVideo(saved)) {
      const thumb = await (isImage(saved) ? makeThumb(file) : makeVideoThumb(file));
      if (thumb) await api.setTaskAttachmentThumb(taskId, saved.id, thumb).catch(console.error);
    }
    report('done', 100);
    return saved;
  } catch (err) {
    if (cancelled) {
      // the half-uploaded file goes from the database too
      if (attachmentId) api.deleteTaskAttachment(taskId, attachmentId).catch(console.error);
      report('cancelled');
      throw Object.assign(new Error('ההעלאה בוטלה'), { cancelled: true });
    }
    console.error('upload failed', file.name, err);
    report('error', 0, err.message || 'שגיאה לא ידועה');
    throw err;
  } finally {
    window.removeEventListener('upload-cancel', onCancel);
  }
}

// An image open large on a dark background; Esc or a click outside closes it.
export function ImageLightbox({ url, name, onClose }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && (e.stopPropagation(), onClose());
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[100] bg-black/80 flex flex-col items-center justify-center p-4" onClick={onClose}>
      {url ? (
        <img
          src={url}
          alt={name}
          className="max-w-full max-h-[85vh] object-contain rounded shadow-lg"
          onClick={(e) => e.stopPropagation()}
        />
      ) : (
        <span className="text-white text-sm">טוען…</span>
      )}
      <div className="mt-3 flex items-center gap-3 text-white text-sm" onClick={(e) => e.stopPropagation()}>
        <span className="truncate max-w-[60vw]">{name}</span>
        {url && (
          <a href={url} download={name} className="underline">
            הורד
          </a>
        )}
        <button type="button" onClick={onClose} className="underline">
          סגור
        </button>
      </div>
    </div>
  );
}

// taskId: an existing task (uploads at once). Without it: pending/onPendingChange hold the files
// for the new task. onChange: the task's files changed (the table's thumbnail may be different).
export default function TaskAttachments({ taskId, pending, onPendingChange, onChange }) {
  const isNew = !taskId;
  const [saved, setSaved] = useState(isNew ? [] : null);
  const [urls, setUrls] = useState({}); // attachment id -> object URL, for images
  const [uploading, setUploading] = useState(0);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(null); // the image open large
  const [video, setVideo] = useState(null); // { src, name, credentials, revoke } the video playing
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef(null);
  const rootRef = useRef(null);
  const urlsRef = useRef({});

  // A waiting file looks like a saved one, with the File itself in `file`.
  const items = isNew
    ? (pending || []).map((p) => ({
        id: p.key,
        file_name: p.file.name,
        mime_type: p.file.type || 'application/octet-stream',
        size_bytes: p.file.size,
        created_at: p.addedAt,
        file: p.file,
      }))
    : saved;

  useEffect(() => {
    if (isNew) return;
    api
      .getTaskAttachments(taskId)
      .then(setSaved)
      .catch((err) => {
        console.error(err);
        setError('לא ניתן לטעון את הקבצים');
      });
  }, [taskId]);

  function keepUrl(id, url) {
    urlsRef.current[id] = url;
    setUrls({ ...urlsRef.current });
  }

  // Thumbnails: each image is read once, kept as an object URL until the form closes.
  useEffect(() => {
    for (const a of items || []) {
      if ((!isImage(a) && !isVideo(a)) || urlsRef.current[a.id]) continue;
      if (a.file) {
        if (isVideo(a)) continue;
        keepUrl(a.id, URL.createObjectURL(a.file));
        continue;
      }
      urlsRef.current[a.id] = 'loading';
      api
        .getTaskAttachmentBlob(taskId, a.id, { thumb: isVideo(a) }) // a video: only its small picture, if it has one
        .then((blob) => keepUrl(a.id, URL.createObjectURL(blob)))
        .catch(async () => {
          if (!isVideo(a)) return delete urlsRef.current[a.id];
          // A video uploaded before thumbnails (or whose picture failed): make it now from the stream
          // and keep it on the server for next time.
          urlsRef.current[a.id] = 'none';
          const thumb = await makeVideoThumb(api.attachmentStreamUrl(taskId, a.id), !!import.meta.env.VITE_API_URL);
          if (!thumb) return;
          keepUrl(a.id, URL.createObjectURL(thumb));
          api.setTaskAttachmentThumb(taskId, a.id, thumb).catch(console.error);
        });
    }
  }, [items, taskId]);
  useEffect(
    () => () => Object.values(urlsRef.current).forEach((u) => u !== 'loading' && URL.revokeObjectURL(u)),
    []
  );

  async function add(files) {
    setError('');
    const ok = files;
    if (isNew) {
      const now = new Date().toISOString();
      onPendingChange?.((prev) => [...(prev || []), ...ok.map((file) => ({ key: crypto.randomUUID(), file, addedAt: now }))]);
      return;
    }
    for (const file of ok) {
      setUploading((n) => n + 1);
      try {
        const a = await uploadAttachment(taskId, file);
        if (isImage(a)) keepUrl(a.id, URL.createObjectURL(file));
        setSaved((prev) => [...(prev || []), a]);
        onChange?.();
      } catch (err) {
        if (!err.cancelled) setError(`"${file.name}" לא צורף: ${err.message}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  }

  // Paste or drop files anywhere in the task window — but text pasted into a field stays text.
  // A file dropped anywhere else on the page is ignored, instead of the browser opening it in place
  // of the system.
  const addRef = useRef(add);
  addRef.current = add;
  useEffect(() => {
    const form = rootRef.current?.closest('[data-task-form]') || document;
    const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
    let depth = 0; // dragenter/leave fire for every child the drag passes over
    function onPaste(e) {
      const files = [...(e.clipboardData?.files || [])];
      if (!files.length) return;
      e.preventDefault();
      addRef.current(files.map(nameForPasted));
    }
    function onEnter(e) {
      if (!hasFiles(e)) return;
      depth += 1;
      setDragging(true);
    }
    function onLeave(e) {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setDragging(false);
    }
    function onOver(e) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
    function onDrop(e) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      if (e.dataTransfer.files.length) addRef.current([...e.dataTransfer.files]);
    }
    function blockOutside(e) {
      if (hasFiles(e) && !form.contains?.(e.target)) {
        e.preventDefault();
        if (e.type === 'dragover') e.dataTransfer.dropEffect = 'none';
      }
    }
    form.addEventListener('paste', onPaste);
    form.addEventListener('dragenter', onEnter);
    form.addEventListener('dragleave', onLeave);
    form.addEventListener('dragover', onOver);
    form.addEventListener('drop', onDrop);
    window.addEventListener('dragover', blockOutside);
    window.addEventListener('drop', blockOutside);
    return () => {
      form.removeEventListener('paste', onPaste);
      form.removeEventListener('dragenter', onEnter);
      form.removeEventListener('dragleave', onLeave);
      form.removeEventListener('dragover', onOver);
      form.removeEventListener('drop', onDrop);
      window.removeEventListener('dragover', blockOutside);
      window.removeEventListener('drop', blockOutside);
    };
  }, []);

  async function open(a) {
    if (isImage(a) && urls[a.id] && urls[a.id] !== 'loading') return setPreview(a);
    if (isVideo(a)) {
      if (a.file) {
        const src = URL.createObjectURL(a.file);
        return setVideo({ src, name: a.file_name, revoke: true });
      }
      return setVideo({ src: api.attachmentStreamUrl(taskId, a.id), name: a.file_name, credentials: !!import.meta.env.VITE_API_URL });
    }
    // Opened before the fetch so the browser doesn't treat it as a popup.
    const win = window.open('', '_blank');
    try {
      const blob = a.file || (await api.getTaskAttachmentBlob(taskId, a.id));
      const url = URL.createObjectURL(blob);
      const viewable = isImage(a) || a.mime_type === 'application/pdf' || /^(video|audio)\//.test(a.mime_type || '');
      if (viewable && win) {
        win.location.href = url;
      } else {
        win?.close();
        const link = document.createElement('a');
        link.href = url;
        link.download = a.file_name;
        link.click();
      }
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      win?.close();
      setError(`לא ניתן לפתוח את "${a.file_name}"`);
    }
  }

  async function remove(a) {
    if (isNew) {
      onPendingChange?.((prev) => prev.filter((p) => p.key !== a.id));
      if (preview?.id === a.id) setPreview(null);
      return;
    }
    if (!window.confirm(`למחוק את "${a.file_name}"?`)) return;
    try {
      await api.deleteTaskAttachment(taskId, a.id);
      setSaved((prev) => prev.filter((x) => x.id !== a.id));
      if (preview?.id === a.id) setPreview(null);
      onChange?.();
    } catch (err) {
      setError(err.message || 'שגיאה במחיקת הקובץ');
    }
  }

  const images = (items || []).filter((a) => isImage(a) || isVideo(a));
  const others = (items || []).filter((a) => !isImage(a) && !isVideo(a));

  return (
    <div ref={rootRef}>
      {/* While files are dragged over the task window: it all is the drop zone. pointer-events-none
          so the drag events keep reaching the form underneath. */}
      {dragging && (
        <div className="fixed inset-0 z-[90] pointer-events-none flex items-center justify-center bg-emerald-900/30">
          <div className="rounded-2xl border-4 border-dashed border-emerald-400 bg-white/95 px-8 py-6 text-center shadow-xl">
            <div className="text-3xl mb-1">📎</div>
            <div className="font-bold text-emerald-800">שחררו כאן כדי לצרף למשימה</div>
            <div className="text-xs text-gray-500 mt-1">תמונות, PDF, וידאו או כל קובץ, בלי הגבלת גודל</div>
          </div>
        </div>
      )}
      <label className="block text-sm mb-1">קבצים מצורפים</label>

      {images.length > 0 && (
        <div className="flex flex-wrap gap-2 mb-2">
          {images.map((a) => (
            <div key={a.id} className="relative group">
              <button
                type="button"
                onClick={() => open(a)}
                title={a.file ? a.file_name : `${a.file_name} · ${a.author_name || '—'} · ${formatTime(a.created_at)}`}
                className={`block w-32 h-32 border rounded overflow-hidden ${isVideo(a) ? 'bg-black' : 'bg-gray-100'}`}
              >
                {urls[a.id] && urls[a.id] !== 'loading' && urls[a.id] !== 'none' ? (
                  <img src={urls[a.id]} alt={a.file_name} className={`w-full h-full ${isVideo(a) ? 'object-contain' : 'object-cover'}`} />
                ) : isVideo(a) ? (
                  <span className="text-4xl text-white/70" aria-hidden>🎬</span>
                ) : (
                  <span className="text-xs text-gray-400">טוען…</span>
                )}
                {isVideo(a) && (
                  <span aria-hidden className="absolute inset-0 flex items-center justify-center pointer-events-none">
                    <span className="w-10 h-10 rounded-full bg-black/55 text-white flex items-center justify-center text-lg pl-0.5">▶</span>
                  </span>
                )}
              </button>
              {isVideo(a) && <div className="w-32 truncate text-xs text-gray-500 mt-0.5" dir="ltr">{a.file_name}</div>}
              <button
                type="button"
                onClick={() => remove(a)}
                title="מחק"
                className="absolute top-1 left-1 w-6 h-6 rounded-full bg-white/90 border text-red-600 text-xs leading-none opacity-0 group-hover:opacity-100 focus:opacity-100"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}

      {others.length > 0 && (
        <div className="border rounded divide-y mb-2">
          {others.map((a) => (
            <div key={a.id} className="flex items-center gap-2 p-2 text-sm">
              <span aria-hidden>{a.mime_type === 'application/pdf' ? '📄' : '📎'}</span>
              <button type="button" onClick={() => open(a)} className="text-emerald-700 hover:underline truncate text-start">
                {a.file_name}
              </button>
              <span className="text-xs text-gray-400 whitespace-nowrap">
                {formatSize(a.size_bytes)}
                {!a.file && ` · ${a.author_name || '—'} · ${formatTime(a.created_at)}`}
              </span>
              <button type="button" onClick={() => remove(a)} title="מחק" className="ms-auto text-red-600 text-xs">
                ✕
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-gray-400">
          אפשר גם לגרור קבצים לכל מקום בחלון המשימה, או להדביק (Ctrl+V) צילום מסך. קבצים גדולים (וידאו) עולים בחלקים, אז ההעלאה יכולה לקחת זמן.
          {isNew && items.length > 0 && ' הקבצים יעלו עם יצירת המשימה.'}
        </p>
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={uploading > 0}
          className="px-3 py-1.5 rounded-lg border border-emerald-600 text-emerald-700 text-sm whitespace-nowrap disabled:opacity-40"
        >
          {uploading > 0 ? 'מעלה…' : 'צרף קובץ'}
        </button>
        <input
          ref={inputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            add([...e.target.files]);
            e.target.value = '';
          }}
        />
      </div>
      {error && <p role="alert" className="text-red-700 text-sm mt-2 bg-red-50 border border-red-300 rounded p-2">⚠️ {error}</p>}

      {video && (
        <VideoViewer
          src={video.src}
          name={video.name}
          credentials={video.credentials}
          onClose={() => {
            if (video.revoke) URL.revokeObjectURL(video.src);
            setVideo(null);
          }}
        />
      )}
      {preview && urls[preview.id] && (
        <ImageLightbox url={urls[preview.id]} name={preview.file_name} onClose={() => setPreview(null)} />
      )}
    </div>
  );
}
