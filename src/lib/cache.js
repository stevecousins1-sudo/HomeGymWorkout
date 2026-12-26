// The last known copy of the user's data, so the app opens instantly and works
// with no signal at all.
//
// IndexedDB rather than localStorage: a long training history runs to megabytes,
// and it must never compete for space with the outbox and the workout draft,
// which are the only copies of something. This is always safe to lose.

const DB = 'hgw_cache';
const STORE = 'users';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(mode, fn) {
  try {
    const db = await open();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  } catch {
    return undefined;   // private mode, no space, blocked — carry on without it
  }
}

export const readCache  = userId => run('readonly', s => s.get(userId));
export const writeCache = (userId, data) => run('readwrite', s => s.put(data, userId));
export const clearCache = () => run('readwrite', s => s.clear());
