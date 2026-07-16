import type { PlaybackMode, PreparedPlayback } from "./videoPrepTypes";

const DB_NAME = "srt-editor-video-prep";
// v2: databases created by older builds lack the "prepared-index" store; the
// version bump makes onupgradeneeded fire and create whatever is missing.
const DB_VERSION = 2;
const STORE = "prepared";
const INDEX_STORE = "prepared-index";
const MAX_CACHE_BYTES = 200 * 1024 * 1024;
const MAX_TOTAL_CACHE_BYTES = 600 * 1024 * 1024;

export interface PreparedVideoCacheEntry {
  key: string;
  name: string;
  blobSize: number;
  mode: PlaybackMode;
  createdAt: number;
}

function fileKey(file: File): string {
  return `${file.name}|${file.size}|${file.lastModified}`;
}

export function preparedVideoCacheKey(file: File): string {
  return fileKey(file);
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) {
        request.result.createObjectStore(STORE);
      }
      if (!request.result.objectStoreNames.contains(INDEX_STORE)) {
        request.result.createObjectStore(INDEX_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open video cache"));
  });
}

export async function getCachedPreparedVideo(file: File): Promise<PreparedPlayback | null> {
  if (!("indexedDB" in globalThis)) return null;

  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const request = tx.objectStore(STORE).get(fileKey(file));
      request.onsuccess = () => resolve((request.result as PreparedPlayback | undefined) ?? null);
      request.onerror = () => reject(request.error ?? new Error("Could not read video cache"));
    });
  } finally {
    db.close();
  }
}

export async function getPreparedVideoCacheIndex(): Promise<Map<string, PreparedVideoCacheEntry>> {
  if (!("indexedDB" in globalThis)) return new Map();

  const db = await openDb();
  try {
    const entries = await new Promise<PreparedVideoCacheEntry[]>((resolve, reject) => {
      const tx = db.transaction(INDEX_STORE, "readonly");
      const request = tx.objectStore(INDEX_STORE).getAll();
      request.onsuccess = () => resolve(request.result as PreparedVideoCacheEntry[]);
      request.onerror = () => reject(request.error ?? new Error("Could not read video cache index"));
    });
    return new Map(entries.map((entry) => [entry.key, entry]));
  } finally {
    db.close();
  }
}

/** Oldest entries to delete so that existing + incoming bytes fit MAX_TOTAL_CACHE_BYTES. */
export function keysToEvict(entries: PreparedVideoCacheEntry[], incomingKey: string, incomingBytes: number): string[] {
  const others = entries
    .filter((entry) => entry.key !== incomingKey)
    .sort((a, b) => a.createdAt - b.createdAt);
  let total = incomingBytes + others.reduce((sum, entry) => sum + entry.blobSize, 0);

  const evict: string[] = [];
  for (const entry of others) {
    if (total <= MAX_TOTAL_CACHE_BYTES) break;
    evict.push(entry.key);
    total -= entry.blobSize;
  }
  return evict;
}

export async function putCachedPreparedVideo(file: File, prepared: PreparedPlayback): Promise<void> {
  if (!("indexedDB" in globalThis)) return;
  if (prepared.blob.size > MAX_CACHE_BYTES) return;

  const db = await openDb();
  const key = fileKey(file);
  try {
    const entries = await new Promise<PreparedVideoCacheEntry[]>((resolve, reject) => {
      const tx = db.transaction(INDEX_STORE, "readonly");
      const request = tx.objectStore(INDEX_STORE).getAll();
      request.onsuccess = () => resolve(request.result as PreparedVideoCacheEntry[]);
      request.onerror = () => reject(request.error ?? new Error("Could not read video cache index"));
    });
    const evict = keysToEvict(entries, key, prepared.blob.size);

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE, INDEX_STORE], "readwrite");
      for (const staleKey of evict) {
        tx.objectStore(STORE).delete(staleKey);
        tx.objectStore(INDEX_STORE).delete(staleKey);
      }
      tx.objectStore(STORE).put(prepared, key);
      tx.objectStore(INDEX_STORE).put(
        {
          key,
          name: file.name,
          blobSize: prepared.blob.size,
          mode: prepared.mode,
          createdAt: Date.now(),
        } satisfies PreparedVideoCacheEntry,
        key,
      );
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Could not write video cache"));
    });
  } finally {
    db.close();
  }
}
