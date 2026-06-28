import type { PlaybackMode, PreparedPlayback } from "./videoPrepTypes";

const DB_NAME = "srt-editor-video-prep";
const DB_VERSION = 1;
const STORE = "prepared";
const MAX_CACHE_BYTES = 200 * 1024 * 1024;

function fileKey(file: File): string {
  return `${file.name}|${file.size}|${file.lastModified}`;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE);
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
      request.onsuccess = () => {
        const value = request.result as PreparedPlayback | Blob | undefined;
        if (!value) {
          resolve(null);
          return;
        }
        if (value instanceof Blob) {
          resolve({ blob: value, mode: "video" });
          return;
        }
        resolve(value);
      };
      request.onerror = () => reject(request.error ?? new Error("Could not read video cache"));
    });
  } finally {
    db.close();
  }
}

export async function putCachedPreparedVideo(file: File, prepared: PreparedPlayback): Promise<void> {
  if (!("indexedDB" in globalThis)) return;
  if (prepared.blob.size > MAX_CACHE_BYTES) return;

  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(prepared, fileKey(file));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Could not write video cache"));
    });
  } finally {
    db.close();
  }
}
