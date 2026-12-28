import type { Archive } from './archive';
import type { Review } from './types';

// Reviews and loaded game lists live in IndexedDB on this device. If storage is blocked, the app still works without memory.
// 'zevok' is the app's first name. It stays in the storage names so that saved reviews are not lost.
let db: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
  if (db) return db;
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('zevok', 2);
    req.onupgradeneeded = (e) => {
      if (e.oldVersion < 1) req.result.createObjectStore('reviews', { keyPath: 'game.id' });
      if (e.oldVersion < 2) req.result.createObjectStore('archives', { keyPath: 'nick' });
    };
    req.onsuccess = () => {
      // Let a newer version in another tab upgrade the storage.
      req.result.onversionchange = () => {
        req.result.close();
        db = undefined;
      };
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  });
  db = opening;
  // The next attempt opens it again.
  opening.catch(() => (db = undefined));
  return opening;
}

type Store = 'reviews' | 'archives';

async function run<T>(name: Store, mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const tx = (await open()).transaction(name, mode);
  return new Promise((resolve, reject) => {
    const req = op(tx.objectStore(name));
    // Only a completed transaction is on disk: a full disk can still abort it after the request succeeded.
    tx.oncomplete = () => resolve(req.result);
    tx.onabort = () => reject(tx.error);
  });
}

/** Reviews the browser refused to store. They are lost when the tab is closed, unless saving works later. */
export const refused = new Map<string, Review>();

/** Another tab may have searched deeper: its analysis stays, and only whose moves they are is taken from `r`. */
async function put(r: Review): Promise<Review> {
  const tx = (await open()).transaction('reviews', 'readwrite');
  return new Promise((resolve, reject) => {
    const store = tx.objectStore('reviews');
    const had: IDBRequest<Review | undefined> = store.get(r.game.id);
    let kept = r;
    had.onsuccess = () => {
      if (had.result && had.result.nodes > r.nodes) kept = { ...had.result, side: r.side, own: r.own };
      try {
        store.put(kept);
      } catch (e) {
        reject(e);
      }
    };
    tx.oncomplete = () => resolve(kept);
    tx.onabort = () => reject(tx.error);
  });
}

/** Resolves to what is stored now, or to nothing when the browser refused. */
export const saveReview = (r: Review): Promise<Review | undefined> =>
  put(r).then(
    (kept) => (refused.delete(r.game.id), kept),
    () => void refused.set(r.game.id, r),
  );
export const loadReview = (id: string): Promise<Review | undefined> => run('reviews', 'readonly', (s) => s.get(id)).catch(() => undefined);
export const deleteReview = (id: string) => run('reviews', 'readwrite', (s) => s.delete(id)).catch(() => undefined);
export const loadReviews = (): Promise<Review[]> => run('reviews', 'readonly', (s) => s.getAll()).catch(() => []);

export const saveArchive = (a: Archive) => run('archives', 'readwrite', (s) => s.put(a)).catch(() => undefined);
export const loadArchive = (nick: string): Promise<Archive | undefined> =>
  run('archives', 'readonly', (s) => s.get(nick)).catch(() => undefined);

/** What the browser refused to store: it still counts until the tab is closed. */
const memory = new Map<string, string>();

export function getItem(key: string): string {
  if (memory.has(key)) return memory.get(key)!;
  try {
    return localStorage.getItem(`zevok:${key}`) ?? '';
  } catch {
    return '';
  }
}

/** Every key that starts like this, stored or refused. */
export function keysOf(prefix: string): string[] {
  let stored: string[] = [];
  try {
    stored = Object.keys(localStorage).flatMap((k) => (k.startsWith(`zevok:${prefix}`) ? [k.slice(6)] : []));
  } catch {
    // Storage is blocked: only what this tab remembers.
  }
  return [...new Set([...stored, ...[...memory.keys()].filter((k) => k.startsWith(prefix))])];
}

export function removeItem(key: string) {
  memory.delete(key);
  try {
    localStorage.removeItem(`zevok:${key}`);
  } catch {
    // It was never stored.
  }
}

/** Whether the browser has the newest value of a key. */
export const isStored = (key: string) => !memory.has(key);

/** Returns whether it was saved. */
export function setItem(key: string, value: string): boolean {
  try {
    localStorage.setItem(`zevok:${key}`, value);
    memory.delete(key);
    return true;
  } catch {
    // Private mode or no space: the value just won't survive a reload.
    memory.set(key, value);
    return false;
  }
}
