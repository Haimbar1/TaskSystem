import { useEffect, useState } from 'react';

// Progress of file uploads to tasks (fed by uploadAttachment's 'upload-progress' events): a bar while a
// file goes up — a big video takes a while — a green line when it's attached, and a red one that
// stays until closed when it failed, with the reason.
const fmtMB = (b) => `${(b / 1024 / 1024).toFixed(1)}MB`;

export default function UploadToast() {
  const [items, setItems] = useState({});

  useEffect(() => {
    const timers = {};
    function onProgress(e) {
      const d = e.detail;
      setItems((prev) => ({ ...prev, [d.key]: d }));
      if (d.state === 'done' || d.state === 'cancelled') {
        timers[d.key] = setTimeout(() => setItems(({ [d.key]: _, ...rest }) => rest), 4000);
      }
    }
    window.addEventListener('upload-progress', onProgress);
    return () => {
      window.removeEventListener('upload-progress', onProgress);
      Object.values(timers).forEach(clearTimeout);
    };
  }, []);

  const list = Object.values(items);
  const busy = list.some((u) => u.state === 'uploading');
  // closing the tab mid-upload loses the file: ask first
  useEffect(() => {
    if (!busy) return undefined;
    const warn = (e) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);
  if (!list.length) return null;
  return (
    <div dir="rtl" className="fixed bottom-24 right-4 z-[200] w-80 max-w-[calc(100vw-2rem)] space-y-2">
      {list.map((u) => (
        <div
          key={u.key}
          role={u.state === 'error' ? 'alert' : 'status'}
          className={`rounded-lg shadow-lg border p-3 text-sm ${u.state === 'error' ? 'bg-red-50 border-red-300' : 'bg-white'}`}
        >
          <div className="flex items-center gap-2">
            <span aria-hidden>{u.state === 'done' ? '✅' : u.state === 'error' ? '⚠️' : u.state === 'cancelled' ? '🚫' : '⏳'}</span>
            <span className="truncate font-medium text-gray-800">{u.name}</span>
            <span className="text-xs text-gray-400 whitespace-nowrap ms-auto">{fmtMB(u.size)}</span>
          </div>
          {u.state === 'uploading' && (
            <>
              <div className="mt-2 h-2 bg-gray-200 rounded overflow-hidden">
                <div className="h-full bg-emerald-600 transition-all" style={{ width: `${Math.max(u.pct, 3)}%` }} />
              </div>
              <div className="flex items-center justify-between mt-1">
                <span className="text-xs text-gray-500">מעלה… {u.pct}% — אל תסגרו את הדף</span>
                <button
                  onClick={() => window.dispatchEvent(new CustomEvent('upload-cancel', { detail: { key: u.key } }))}
                  className="text-xs text-red-600 hover:underline"
                >
                  בטל העלאה
                </button>
              </div>
            </>
          )}
          {u.state === 'cancelled' && <div className="text-xs text-gray-500 mt-1">ההעלאה בוטלה</div>}
          {u.state === 'done' && <div className="text-xs text-emerald-700 mt-1">צורף למשימה</div>}
          {u.state === 'error' && (
            <>
              <div className="text-xs text-red-700 mt-1">ההעלאה נכשלה: {u.error}</div>
              <button
                onClick={() => setItems(({ [u.key]: _, ...rest }) => rest)}
                className="text-xs text-gray-500 mt-1"
              >
                סגור
              </button>
            </>
          )}
        </div>
      ))}
    </div>
  );
}
