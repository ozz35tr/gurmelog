const CACHE_DB_NAME = 'gourmand_firestore_cache_v1';
const CACHE_DB_VERSION = 1;
const CACHE_STORE_NAME = 'snapshots';

interface CacheRecord<T> {
  key: string;
  fetchedAt: number;
  etag?: string;
  data: T;
}

const memorySnapshots = new Map<string, CacheRecord<unknown>>();
let dbPromise: Promise<IDBDatabase | null> | null = null;

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (dbPromise) {
    return dbPromise;
  }

  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(CACHE_DB_NAME, CACHE_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(CACHE_STORE_NAME)) {
          db.createObjectStore(CACHE_STORE_NAME, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });

  return dbPromise;
}

export async function readCacheSnapshot<T>(key: string): Promise<CacheRecord<T> | null> {
  const mem = memorySnapshots.get(key) as CacheRecord<T> | undefined;
  if (mem) {
    return mem;
  }

  const db = await openCacheDb();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(CACHE_STORE_NAME, 'readonly');
      const store = tx.objectStore(CACHE_STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        const record = req.result as CacheRecord<T> | undefined;
        if (record && typeof record.fetchedAt === 'number' && record.data !== undefined) {
          memorySnapshots.set(key, record);
          resolve(record);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

const REVIEWS_KEY_PREFIX = 'gourmand_turso_reviews_v1_';
const MAX_CACHED_REVIEW_SNAPSHOTS = 80;
const REVIEW_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const PRUNE_COOLDOWN_MS = 5 * 60 * 1000;
let lastPruneAt = 0;

function pruneOldReviewSnapshots(db: IDBDatabase, now = Date.now()): void {
  if (now - lastPruneAt < PRUNE_COOLDOWN_MS) return;
  lastPruneAt = now;

  try {
    const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
    const store = tx.objectStore(CACHE_STORE_NAME);
    const req = store.getAll();
    req.onsuccess = () => {
      const records = Array.isArray(req.result)
        ? (req.result as Array<CacheRecord<unknown>>)
        : [];
      const reviewRecords: Array<CacheRecord<unknown>> = [];
      for (const rec of records) {
        if (!rec || typeof rec.key !== 'string') continue;
        if (rec.key.startsWith(REVIEWS_KEY_PREFIX)) {
          if (typeof rec.fetchedAt !== 'number' || now - rec.fetchedAt > REVIEW_CACHE_MAX_AGE_MS) {
            store.delete(rec.key);
            memorySnapshots.delete(rec.key);
          } else {
            reviewRecords.push(rec);
          }
        }
      }
      if (reviewRecords.length > MAX_CACHED_REVIEW_SNAPSHOTS) {
        reviewRecords.sort((a, b) => a.fetchedAt - b.fetchedAt);
        const excess = reviewRecords.length - MAX_CACHED_REVIEW_SNAPSHOTS;
        for (let i = 0; i < excess; i += 1) {
          store.delete(reviewRecords[i].key);
          memorySnapshots.delete(reviewRecords[i].key);
        }
      }
    };
  } catch {
    // Ignore non-critical background pruning failure
  }
}

export async function writeCacheSnapshot<T>(
  key: string,
  data: T,
  fetchedAt = Date.now(),
  etag?: string
): Promise<void> {
  const record: CacheRecord<T> = etag ? { key, fetchedAt, etag, data } : { key, fetchedAt, data };
  memorySnapshots.set(key, record);

  const db = await openCacheDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(CACHE_STORE_NAME);
      store.put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });

  if (key.startsWith(REVIEWS_KEY_PREFIX)) {
    pruneOldReviewSnapshots(db, fetchedAt);
  }
}

export async function deleteCacheSnapshot(key: string): Promise<void> {
  memorySnapshots.delete(key);
  const db = await openCacheDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(CACHE_STORE_NAME);
      store.delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearCacheSnapshots(): Promise<void> {
  memorySnapshots.clear();
  const db = await openCacheDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(CACHE_STORE_NAME);
      store.clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}
