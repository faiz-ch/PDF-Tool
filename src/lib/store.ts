/*
 * Autosave: keeps the current work in the browser's own database (IndexedDB) on this computer,
 * so a reload or an accidentally closed tab restores everything. Nothing is uploaded anywhere.
 *
 *   files   the uploaded files (images already converted to PDF)
 *   thumbs  rendered thumbnails, so pages appear instantly after a reload
 *   state   pages, rotations, groups and settings
 *   analysis text read from each page, so it is never read twice
 *
 * Saved work expires 7 days after the last change, and "Start over" erases it at once,
 * because these are often personal documents on shared office computers.
 */
import type { Group, LimitSetting, PageAnalysis, PageItem, Source } from './types';

const DB_NAME = 'pdf-grouper';
const DB_VERSION = 2; // 2: adds page analysis (OCR text)
const STATE_KEY = 'session';
export const EXPIRY_DAYS = 7;
const EXPIRY_MS = EXPIRY_DAYS * 24 * 60 * 60 * 1000;

export type SavedPage = Omit<PageItem, 'thumb' | 'thumbError'>;

export interface SavedState {
  version: 1;
  savedAt: number;
  pages: SavedPage[];
  groups: Group[];
  defaultLimit: LimitSetting;
}

interface SavedFile {
  id: string;
  name: string;
  pageCount: number;
  data: Blob;
}

export interface Restored {
  state: SavedState;
  sources: Source[];
  thumbs: Map<string, Blob>; // key: thumbKey()
  analyses: Map<string, PageAnalysis>; // key: thumbKey()
  missingFiles: number;
}

export type StoreStatus =
  | { kind: 'starting' }
  | { kind: 'saved'; at: number }
  | { kind: 'saving' }
  | { kind: 'partial'; message: string } // some files could not be stored
  | { kind: 'other-tab' } // another tab owns the saved session
  | { kind: 'unavailable'; message: string };

export const thumbKey = (sourceId: string, pageIndex: number) => `${sourceId}:${pageIndex}`;

/* ---------- Minimal promise wrapper around IndexedDB ---------- */

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === 'undefined') return reject(new Error('This browser does not support saving.'));
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const name of ['files', 'thumbs', 'state', 'analysis']) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Saving is blocked in this browser window.'));
      req.onblocked = () => reject(new Error('Saving is blocked by another open tab.'));
    });
    dbPromise.catch(() => (dbPromise = null));
  }
  return dbPromise;
}

function run<T>(
  stores: string[],
  mode: IDBTransactionMode,
  body: (tx: IDBTransaction) => IDBRequest<T> | void,
): Promise<T | undefined> {
  return openDb().then(
    (db) =>
      new Promise<T | undefined>((resolve, reject) => {
        const tx = db.transaction(stores, mode);
        const req = body(tx);
        tx.oncomplete = () => resolve(req ? req.result : undefined);
        tx.onerror = () => reject(tx.error ?? new Error('Saving failed'));
        tx.onabort = () => reject(tx.error ?? new Error('Saving failed'));
      }),
  );
}

function getAll<T>(store: string): Promise<{ key: IDBValidKey; value: T }[]> {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const out: { key: IDBValidKey; value: T }[] = [];
        const req = db.transaction(store, 'readonly').objectStore(store).openCursor();
        req.onsuccess = () => {
          const c = req.result;
          if (!c) return resolve(out);
          out.push({ key: c.key, value: c.value as T });
          c.continue();
        };
        req.onerror = () => reject(req.error);
      }),
  );
}

export const isQuotaError = (e: unknown) =>
  (e as DOMException)?.name === 'QuotaExceededError' || /quota/i.test(String((e as Error)?.message ?? ''));

/* ---------- Public API ---------- */

/** Confirms storage works in this window (it may not in some private / incognito windows). */
export async function checkStorage(): Promise<string | null> {
  try {
    await run(['state'], 'readonly', (tx) => tx.objectStore('state').get(STATE_KEY));
    return null;
  } catch (e) {
    return String((e as Error)?.message || e);
  }
}

/** True if there is room for `bytes` more (best effort; the browser has the final say). */
export async function hasRoomFor(bytes: number): Promise<boolean> {
  try {
    const est = await navigator.storage?.estimate?.();
    if (!est?.quota) return true;
    return (est.usage ?? 0) + bytes < est.quota * 0.9;
  } catch {
    return true;
  }
}

export async function saveFile(src: Source): Promise<void> {
  const rec: SavedFile = {
    id: src.id,
    name: src.name,
    pageCount: src.pageCount,
    data: new Blob([src.bytes as BlobPart], { type: 'application/pdf' }),
  };
  await run(['files'], 'readwrite', (tx) => tx.objectStore('files').put(rec, src.id));
}

export async function saveThumbs(items: { key: string; blob: Blob }[]): Promise<void> {
  if (items.length === 0) return;
  await run(['thumbs'], 'readwrite', (tx) => {
    const st = tx.objectStore('thumbs');
    for (const it of items) st.put(it.blob, it.key);
  });
}

export async function saveAnalyses(items: { key: string; analysis: PageAnalysis }[]): Promise<void> {
  if (items.length === 0) return;
  await run(['analysis'], 'readwrite', (tx) => {
    const st = tx.objectStore('analysis');
    for (const it of items) st.put(it.analysis, it.key);
  });
}

/** Forgets all page analysis (used when the reading language changes). */
export async function clearAnalyses(): Promise<void> {
  await run(['analysis'], 'readwrite', (tx) => tx.objectStore('analysis').clear());
}

export async function saveState(state: SavedState): Promise<void> {
  await run(['state'], 'readwrite', (tx) => tx.objectStore('state').put(state, STATE_KEY));
}

/** Erases everything saved by the tool on this computer. */
export async function clearAll(): Promise<void> {
  await run(['files', 'thumbs', 'state', 'analysis'], 'readwrite', (tx) => {
    for (const n of ['files', 'thumbs', 'state', 'analysis']) tx.objectStore(n).clear();
  });
}

/** Removes stored files and thumbnails that no saved page refers to any more. */
export async function pruneFiles(keepSourceIds: Set<string>): Promise<void> {
  const files = await getAll<SavedFile>('files');
  const thumbs = await getAll<Blob>('thumbs');
  const analyses = await getAll<PageAnalysis>('analysis');
  const unused = (key: IDBValidKey) => !keepSourceIds.has(String(key).split(':')[0]);
  const dropFiles = files.filter((f) => !keepSourceIds.has(String(f.key)));
  const dropThumbs = thumbs.filter((t) => unused(t.key));
  const dropAnalyses = analyses.filter((a) => unused(a.key));
  if (!dropFiles.length && !dropThumbs.length && !dropAnalyses.length) return;
  await run(['files', 'thumbs', 'analysis'], 'readwrite', (tx) => {
    for (const f of dropFiles) tx.objectStore('files').delete(f.key);
    for (const t of dropThumbs) tx.objectStore('thumbs').delete(t.key);
    for (const a of dropAnalyses) tx.objectStore('analysis').delete(a.key);
  });
}

/**
 * Loads saved work. Returns null when there is none, it is older than 7 days
 * (it is then erased), or it is from an incompatible version.
 */
export async function loadSession(): Promise<Restored | null> {
  const state = (await run<SavedState>(['state'], 'readonly', (tx) => tx.objectStore('state').get(STATE_KEY))) as
    | SavedState
    | undefined;
  if (!state || state.version !== 1) {
    if (state) await clearAll();
    return null;
  }
  if (Date.now() - state.savedAt > EXPIRY_MS) {
    await clearAll();
    return null;
  }
  const files = await getAll<SavedFile>('files');
  const byId = new Map(files.map((f) => [String(f.key), f.value]));
  const needed = new Set(state.pages.map((p) => p.sourceId));
  const sources: Source[] = [];
  let missingFiles = 0;
  for (const id of needed) {
    const f = byId.get(id);
    if (!f) {
      missingFiles++;
      continue;
    }
    sources.push({ id: f.id, name: f.name, pageCount: f.pageCount, bytes: new Uint8Array(await f.data.arrayBuffer()) });
  }
  const have = new Set(sources.map((s) => s.id));
  const thumbs = new Map<string, Blob>();
  for (const t of await getAll<Blob>('thumbs')) if (have.has(String(t.key).split(':')[0])) thumbs.set(String(t.key), t.value);
  const analyses = new Map<string, PageAnalysis>();
  for (const a of await getAll<PageAnalysis>('analysis'))
    if (have.has(String(a.key).split(':')[0]) && a.value?.v === 1) analyses.set(String(a.key), a.value);

  // Pages whose file could not be stored are dropped, and so are their places in groups.
  const pages = state.pages.filter((p) => have.has(p.sourceId));
  const live = new Set(pages.map((p) => p.id));
  const groups = state.groups.map((g) => ({ ...g, pageIds: g.pageIds.filter((id) => live.has(id)) }));
  return { state: { ...state, pages, groups }, sources, thumbs, analyses, missingFiles };
}

/**
 * Only one tab at a time saves the session; a second tab would otherwise overwrite the first.
 * Resolves true when this tab holds the lock (kept until the tab closes).
 */
let lockPromise: Promise<boolean> | null = null;

export function acquireTabLock(): Promise<boolean> {
  if (!lockPromise) lockPromise = requestLock();
  return lockPromise;
}

function requestLock(): Promise<boolean> {
  const locks = (navigator as Navigator & { locks?: LockManager }).locks;
  if (!locks) return Promise.resolve(true);
  return new Promise((resolve) => {
    locks
      .request('pdf-grouper-session', { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(false);
          return undefined;
        }
        resolve(true);
        return new Promise<void>(() => {}); // held for the life of the tab
      })
      .catch(() => resolve(true));
  });
}

/** Human-friendly "3 minutes ago". */
export function timeAgo(at: number) {
  const s = Math.round((Date.now() - at) / 1000);
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}
