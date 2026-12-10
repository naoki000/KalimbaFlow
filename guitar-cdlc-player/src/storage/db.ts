import type { SongInfo } from '../types/song';
import type { SessionStats } from '../engine/score';

// Separate database name: GitHub Pages projects of the same user share one origin.
const DB_NAME = 'guitar-cdlc-player';
const DB_VERSION = 1;

export interface FileRecord {
  id: string;
  name: string;
  size: number;
  addedAt: number;
  blob: Blob;
}

export interface SongRecord extends SongInfo {
  art?: Blob;
  favorite: boolean;
  importedAt: number;
  lastPlayed: number;
  playCount: number;
  /** arrangement id -> best score / accuracy */
  bestScore: Record<string, number>;
  bestAccuracy: Record<string, number>;
}

export interface HistoryRecord {
  id?: number;
  songId: string;
  arrangementId: string;
  date: number;
  accuracy: number;
  score: number;
  difficulty: number;
  rate: number;
  inputMode: string;
  stats: SessionStats;
}

type StoreName = 'files' | 'songs' | 'history';

let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('songs')) db.createObjectStore('songs', { keyPath: 'id' }).createIndex('fileId', 'fileId');
      if (!db.objectStoreNames.contains('history')) db.createObjectStore('history', { keyPath: 'id', autoIncrement: true }).createIndex('songId', 'songId');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Database upgrade blocked by another tab'));
  });
  return dbPromise;
}

function wrap<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function store(name: StoreName, mode: IDBTransactionMode = 'readonly'): Promise<IDBObjectStore> {
  return (await open()).transaction(name, mode).objectStore(name);
}

export const db = {
  async get<T>(name: StoreName, key: IDBValidKey): Promise<T | undefined> {
    return wrap((await store(name)).get(key)) as Promise<T | undefined>;
  },
  async all<T>(name: StoreName): Promise<T[]> {
    return wrap((await store(name)).getAll()) as Promise<T[]>;
  },
  async byIndex<T>(name: StoreName, index: string, key: IDBValidKey): Promise<T[]> {
    return wrap((await store(name)).index(index).getAll(key)) as Promise<T[]>;
  },
  async put<T>(name: StoreName, value: T): Promise<IDBValidKey> {
    return wrap((await store(name, 'readwrite')).put(value));
  },
  async delete(name: StoreName, key: IDBValidKey): Promise<void> {
    await wrap((await store(name, 'readwrite')).delete(key));
  },
  async clear(name: StoreName): Promise<void> {
    await wrap((await store(name, 'readwrite')).clear());
  },
};

export interface StorageInfo {
  usage: number;
  quota: number;
  persisted: boolean;
  persistSupported: boolean;
}

export async function storageInfo(): Promise<StorageInfo> {
  const est = navigator.storage?.estimate ? await navigator.storage.estimate() : {};
  const persisted = navigator.storage?.persisted ? await navigator.storage.persisted() : false;
  return { usage: est.usage ?? 0, quota: est.quota ?? 0, persisted, persistSupported: !!navigator.storage?.persist };
}

/** Asks the browser not to evict our data. iPadOS may still clear data of unused web apps. */
export async function requestPersistence(): Promise<boolean> {
  try {
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}
