import type { Review } from './types';

// Reviews live in IndexedDB on this device. If storage is blocked, the app still works without memory.
let db: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
  return (db ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('zevok', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('reviews', { keyPath: 'game.id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

async function run<T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const store = (await open()).transaction('reviews', mode).objectStore('reviews');
  return new Promise((resolve, reject) => {
    const req = op(store);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export const saveReview = (r: Review) => run('readwrite', (s) => s.put(r)).catch(() => undefined);
export const loadReviews = (): Promise<Review[]> => run('readonly', (s) => s.getAll()).catch(() => []);

export function getItem(key: string): string {
  try {
    return localStorage.getItem(`zevok:${key}`) ?? '';
  } catch {
    return '';
  }
}

export function setItem(key: string, value: string) {
  try {
    localStorage.setItem(`zevok:${key}`, value);
  } catch {
    // Private mode: the value just won't survive a reload.
  }
}
