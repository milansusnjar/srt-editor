import { AudioAnalysis } from "./audioAnalysis";

const DB_NAME = "srt-editor-audio-analysis";
const DB_VERSION = 1;
const STORE = "analysis";
const MAX_ENTRIES = 20;

interface StoredAnalysis {
  key: string;
  frameMs: number;
  durationMs: number;
  peaks: ArrayBuffer;
  energy: ArrayBuffer;
  createdAt: number;
}

function fileKey(file: File): string {
  return `${file.name}|${file.size}|${file.lastModified}`;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) {
        request.result.createObjectStore(STORE, { keyPath: "key" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open analysis cache"));
  });
}

export async function getCachedAnalysis(file: File): Promise<AudioAnalysis | null> {
  if (!("indexedDB" in globalThis)) return null;

  const db = await openDb();
  try {
    const stored = await new Promise<StoredAnalysis | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const request = tx.objectStore(STORE).get(fileKey(file));
      request.onsuccess = () => resolve(request.result as StoredAnalysis | undefined);
      request.onerror = () => reject(request.error ?? new Error("Could not read analysis cache"));
    });
    if (!stored) return null;
    return {
      frameMs: stored.frameMs,
      durationMs: stored.durationMs,
      peaks: new Float32Array(stored.peaks),
      energy: new Float32Array(stored.energy),
    };
  } finally {
    db.close();
  }
}

export async function putCachedAnalysis(file: File, analysis: AudioAnalysis): Promise<void> {
  if (!("indexedDB" in globalThis)) return;

  const db = await openDb();
  try {
    const entry: StoredAnalysis = {
      key: fileKey(file),
      frameMs: analysis.frameMs,
      durationMs: analysis.durationMs,
      peaks: analysis.peaks.buffer.slice(0) as ArrayBuffer,
      energy: analysis.energy.buffer.slice(0) as ArrayBuffer,
      createdAt: Date.now(),
    };

    const existing = await new Promise<StoredAnalysis[]>((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const request = tx.objectStore(STORE).getAll();
      request.onsuccess = () => resolve(request.result as StoredAnalysis[]);
      request.onerror = () => reject(request.error ?? new Error("Could not read analysis cache"));
    });
    const evict = existing
      .filter((item) => item.key !== entry.key)
      .sort((a, b) => a.createdAt - b.createdAt)
      .slice(0, Math.max(0, existing.length + 1 - MAX_ENTRIES))
      .map((item) => item.key);

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      for (const key of evict) tx.objectStore(STORE).delete(key);
      tx.objectStore(STORE).put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Could not write analysis cache"));
    });
  } finally {
    db.close();
  }
}
