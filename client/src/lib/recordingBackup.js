// A recording is saved to the browser's IndexedDB while it is made (every chunk, every 10 seconds), so a
// crash, a refresh, a closed tab or a dead battery loses at most the last few seconds. The next time the
// recorder opens it offers to recover it. The backup is deleted when the recording is cancelled or
// discarded, or once its summary has been made (lib/recordingJobs.js).
const DB = 'tasksystem-recordings';
const STORE = 'chunks';

function open() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('no indexedDB'));
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { autoIncrement: true });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const done = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = tx.onabort = () => reject(tx.error);
});

// best effort: a failed backup must never break the recording itself
export async function backupChunk(session, piece, mime, blob) {
  try {
    const db = await open();
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).add({ session, piece, mime, blob, at: Date.now() });
    await done(tx);
    db.close();
  } catch { /* ignore */ }
}

export async function clearRecordingBackup(session) {
  try {
    const db = await open();
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    store.openCursor().onsuccess = (e) => {
      const c = e.target.result;
      if (!c) return;
      if (!session || c.value.session === session) c.delete();
      c.continue();
    };
    await done(tx);
    db.close();
  } catch { /* ignore */ }
}

// -> { session, pieces: Blob[], at } of the latest unfinished recording, or null
export async function findRecordingBackup() {
  try {
    const db = await open();
    const rows = await new Promise((resolve, reject) => {
      const r = db.transaction(STORE).objectStore(STORE).getAll();
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    db.close();
    if (!rows.length) return null;
    const latest = rows.reduce((a, b) => (b.at > a.at ? b : a)).session;
    const mine = rows.filter((r) => r.session === latest); // already in the order they were added
    const byPiece = new Map();
    for (const r of mine) {
      if (!byPiece.has(r.piece)) byPiece.set(r.piece, { mime: r.mime, blobs: [] });
      byPiece.get(r.piece).blobs.push(r.blob);
    }
    const pieces = [...byPiece.entries()].sort((a, b) => a[0] - b[0]).map(([, p]) => new Blob(p.blobs, { type: p.mime || 'audio/webm' }));
    // startedAt: about when the recording began (its first saved part), the meeting's time
    return { session: latest, pieces, at: Math.max(...mine.map((r) => r.at)), startedAt: Math.min(...mine.map((r) => r.at)) - 10000 }; // a part is saved every 10s
  } catch {
    return null;
  }
}
