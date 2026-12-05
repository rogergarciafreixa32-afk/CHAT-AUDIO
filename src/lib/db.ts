/**
 * Persistent browser storage (IndexedDB) for GuionVoz Studio.
 *
 *  scripts : one record per script (text, participants, reduced narrative and the
 *            METADATA of its generated audios: `generatedAudio`).
 *  audio   : the actual WAV Blobs, one record per generated track, tagged with the
 *            id of the script that owns it. Deleting a script deletes its audios.
 *  clips   : raw per-phrase WAV clips returned by Gemini (cache so changing speed or
 *            mode does not spend API quota again). Also owned by one script.
 *  meta    : tiny key/value (e.g. "demo scripts already seeded").
 *
 * If IndexedDB is not available (some private modes) everything transparently falls
 * back to memory so the app keeps working during the session; `isPersistent()` tells
 * the UI to warn the user.
 */
import type { ScriptDocument } from '../shared/types';

const DB_NAME = 'guionvoz-studio';
const DB_VERSION = 1;

interface AudioRecord {
  key: string; // `${scriptId}::${trackId}`
  scriptId: string;
  trackId: string;
  blob: Blob;
  createdAt: number;
}

interface ClipRecord {
  key: string; // `${scriptId}::${hash}`
  scriptId: string;
  blob: Blob;
  createdAt: number;
}

interface MetaRecord {
  key: string;
  value: unknown;
}

// ---------------------------------------------------------------------------
// Backend selection
// ---------------------------------------------------------------------------

let dbPromise: Promise<IDBDatabase | null> | null = null;
let persistent = true;

const mem = {
  scripts: new Map<string, ScriptDocument>(),
  audio: new Map<string, AudioRecord>(),
  clips: new Map<string, ClipRecord>(),
  meta: new Map<string, unknown>(),
};

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      persistent = false;
      resolve(null);
      return;
    }
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      persistent = false;
      resolve(null);
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('scripts')) {
        db.createObjectStore('scripts', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('audio')) {
        const s = db.createObjectStore('audio', { keyPath: 'key' });
        s.createIndex('scriptId', 'scriptId', { unique: false });
      }
      if (!db.objectStoreNames.contains('clips')) {
        const s = db.createObjectStore('clips', { keyPath: 'key' });
        s.createIndex('scriptId', 'scriptId', { unique: false });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => {
      persistent = false;
      resolve(null);
    };
    req.onblocked = () => {
      persistent = false;
      resolve(null);
    };
  });
  return dbPromise;
}

export async function isPersistent(): Promise<boolean> {
  await openDb();
  return persistent;
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB error'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction error'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

// ---------------------------------------------------------------------------
// Scripts
// ---------------------------------------------------------------------------

export async function dbListScripts(): Promise<ScriptDocument[]> {
  const db = await openDb();
  let all: ScriptDocument[];
  if (!db) {
    all = Array.from(mem.scripts.values());
  } else {
    const tx = db.transaction('scripts', 'readonly');
    all = (await reqToPromise(tx.objectStore('scripts').getAll())) as ScriptDocument[];
  }
  return all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function dbGetScript(id: string): Promise<ScriptDocument | null> {
  const db = await openDb();
  if (!db) return mem.scripts.get(id) ?? null;
  const tx = db.transaction('scripts', 'readonly');
  const rec = await reqToPromise(tx.objectStore('scripts').get(id));
  return (rec as ScriptDocument | undefined) ?? null;
}

export async function dbPutScript(doc: ScriptDocument): Promise<void> {
  const db = await openDb();
  if (!db) {
    mem.scripts.set(doc.id, doc);
    return;
  }
  const tx = db.transaction('scripts', 'readwrite');
  tx.objectStore('scripts').put(doc);
  await txDone(tx);
}

/**
 * Atomic read-modify-write of a single script (one readwrite transaction), so that
 * concurrent writers (e.g. user edits vs. audio generation) never overwrite each other.
 * `mutate` returns the new document, or null to leave it untouched.
 */
export async function dbUpdateScript(
  id: string,
  mutate: (current: ScriptDocument) => ScriptDocument | null
): Promise<ScriptDocument | null> {
  const db = await openDb();
  if (!db) {
    const cur = mem.scripts.get(id);
    if (!cur) return null;
    const next = mutate(cur);
    if (next) mem.scripts.set(id, next);
    return next;
  }
  const tx = db.transaction('scripts', 'readwrite');
  const store = tx.objectStore('scripts');
  const cur = (await reqToPromise(store.get(id))) as ScriptDocument | undefined;
  if (!cur) {
    await txDone(tx);
    return null;
  }
  const next = mutate(cur);
  if (next) store.put(next);
  await txDone(tx);
  return next;
}

export async function dbDeleteScript(id: string): Promise<boolean> {
  const existed = (await dbGetScript(id)) !== null;
  if (!existed) return false;
  await dbDeleteAllAudioForScript(id);
  await dbDeleteClipsForScript(id);
  const db = await openDb();
  if (!db) {
    mem.scripts.delete(id);
    return true;
  }
  const tx = db.transaction('scripts', 'readwrite');
  tx.objectStore('scripts').delete(id);
  await txDone(tx);
  return true;
}

// ---------------------------------------------------------------------------
// Audio tracks (Blobs) — owned by a script
// ---------------------------------------------------------------------------

const audioKey = (scriptId: string, trackId: string) => `${scriptId}::${trackId}`;

export async function dbPutAudio(
  scriptId: string,
  trackId: string,
  blob: Blob
): Promise<void> {
  const rec: AudioRecord = {
    key: audioKey(scriptId, trackId),
    scriptId,
    trackId,
    blob,
    createdAt: Date.now(),
  };
  const db = await openDb();
  if (!db) {
    mem.audio.set(rec.key, rec);
    return;
  }
  const tx = db.transaction('audio', 'readwrite');
  tx.objectStore('audio').put(rec);
  await txDone(tx);
}

export async function dbGetAudio(
  scriptId: string,
  trackId: string
): Promise<Blob | null> {
  const key = audioKey(scriptId, trackId);
  const db = await openDb();
  if (!db) return mem.audio.get(key)?.blob ?? null;
  const tx = db.transaction('audio', 'readonly');
  const rec = (await reqToPromise(tx.objectStore('audio').get(key))) as
    | AudioRecord
    | undefined;
  return rec?.blob ?? null;
}

export async function dbDeleteAudioTracks(
  scriptId: string,
  trackIds: string[]
): Promise<void> {
  if (trackIds.length === 0) return;
  const db = await openDb();
  if (!db) {
    for (const t of trackIds) mem.audio.delete(audioKey(scriptId, t));
    return;
  }
  const tx = db.transaction('audio', 'readwrite');
  const store = tx.objectStore('audio');
  for (const t of trackIds) store.delete(audioKey(scriptId, t));
  await txDone(tx);
}

async function deleteByScriptIndex(
  storeName: 'audio' | 'clips',
  scriptId: string
): Promise<void> {
  const db = await openDb();
  if (!db) {
    const map = storeName === 'audio' ? mem.audio : mem.clips;
    for (const [k, v] of Array.from(map.entries())) {
      if (v.scriptId === scriptId) map.delete(k);
    }
    return;
  }
  const tx = db.transaction(storeName, 'readwrite');
  const index = tx.objectStore(storeName).index('scriptId');
  const keys = (await reqToPromise(
    index.getAllKeys(IDBKeyRange.only(scriptId))
  )) as IDBValidKey[];
  const store = tx.objectStore(storeName);
  for (const k of keys) {
    // index.getAllKeys returns the PRIMARY keys of matching records
    store.delete(k);
  }
  await txDone(tx);
}

export async function dbDeleteAllAudioForScript(scriptId: string): Promise<void> {
  await deleteByScriptIndex('audio', scriptId);
}

// ---------------------------------------------------------------------------
// Raw clips cache — owned by a script
// ---------------------------------------------------------------------------

const clipKey = (scriptId: string, hash: string) => `${scriptId}::${hash}`;

export async function dbPutClip(
  scriptId: string,
  hash: string,
  blob: Blob
): Promise<void> {
  const rec: ClipRecord = {
    key: clipKey(scriptId, hash),
    scriptId,
    blob,
    createdAt: Date.now(),
  };
  const db = await openDb();
  if (!db) {
    mem.clips.set(rec.key, rec);
    return;
  }
  const tx = db.transaction('clips', 'readwrite');
  tx.objectStore('clips').put(rec);
  await txDone(tx);
}

export async function dbGetClip(
  scriptId: string,
  hash: string
): Promise<Blob | null> {
  const key = clipKey(scriptId, hash);
  const db = await openDb();
  if (!db) return mem.clips.get(key)?.blob ?? null;
  const tx = db.transaction('clips', 'readonly');
  const rec = (await reqToPromise(tx.objectStore('clips').get(key))) as
    | ClipRecord
    | undefined;
  return rec?.blob ?? null;
}

export async function dbDeleteClipsForScript(scriptId: string): Promise<void> {
  await deleteByScriptIndex('clips', scriptId);
}

export async function dbClearAllClips(): Promise<void> {
  const db = await openDb();
  if (!db) {
    mem.clips.clear();
    return;
  }
  const tx = db.transaction('clips', 'readwrite');
  tx.objectStore('clips').clear();
  await txDone(tx);
}

// ---------------------------------------------------------------------------
// Meta + storage diagnostics
// ---------------------------------------------------------------------------

export async function dbGetMeta<T>(key: string): Promise<T | undefined> {
  const db = await openDb();
  if (!db) return mem.meta.get(key) as T | undefined;
  const tx = db.transaction('meta', 'readonly');
  const rec = (await reqToPromise(tx.objectStore('meta').get(key))) as
    | MetaRecord
    | undefined;
  return rec?.value as T | undefined;
}

export async function dbSetMeta(key: string, value: unknown): Promise<void> {
  const db = await openDb();
  if (!db) {
    mem.meta.set(key, value);
    return;
  }
  const tx = db.transaction('meta', 'readwrite');
  tx.objectStore('meta').put({ key, value } satisfies MetaRecord);
  await txDone(tx);
}

/**
 * Ask the browser not to evict our data under storage pressure.
 * Safe to call repeatedly; returns whether storage is now persistent.
 */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (!navigator.storage?.persist) return false;
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

export interface StorageUsage {
  usageBytes: number | null;
  quotaBytes: number | null;
  persisted: boolean | null;
  idbAvailable: boolean;
}

export async function getStorageUsage(): Promise<StorageUsage> {
  const idbAvailable = await isPersistent();
  let usageBytes: number | null = null;
  let quotaBytes: number | null = null;
  let persisted: boolean | null = null;
  try {
    const est = await navigator.storage?.estimate?.();
    usageBytes = est?.usage ?? null;
    quotaBytes = est?.quota ?? null;
    persisted = (await navigator.storage?.persisted?.()) ?? null;
  } catch {
    // ignore
  }
  return { usageBytes, quotaBytes, persisted, idbAvailable };
}
