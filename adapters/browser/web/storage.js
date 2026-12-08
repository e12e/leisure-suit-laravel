/**
 * Per-world IndexedDB persistence for Leisure Suit Laravel
 * with graceful localStorage and in-memory Map fallbacks.
 */

export const DB_NAME = "lsl-leftys-db";
export const DB_VERSION = 3;
export const STORE_NAME = "saves";
export const OUTBOX_STORE = "outbox";
export const SITE_META_STORE = "site_meta";
export const USER_MEDIA_STORE = "user_media";
export const RECORD_KEY = "current";
export const DEFAULT_WORLD_ID = "default";

const memoryFallback = new Map();

export function normalizeWorldId(worldId) {
  if (typeof worldId === "string") {
    const trimmed = worldId.trim();
    if (trimmed) {
      return trimmed;
    }
  }
  return DEFAULT_WORLD_ID;
}

export function recordKeyForWorld(worldId = DEFAULT_WORLD_ID) {
  return `${RECORD_KEY}:${normalizeWorldId(worldId)}`;
}

function localStorageKeyForWorld(worldId = DEFAULT_WORLD_ID) {
  return `${DB_NAME}:${STORE_NAME}:${recordKeyForWorld(worldId)}`;
}

function hasIndexedDb() {
  return (
    typeof globalThis !== "undefined" &&
    typeof globalThis.indexedDB !== "undefined" &&
    globalThis.indexedDB !== null
  );
}

function hasLocalStorage() {
  try {
    return (
      typeof globalThis !== "undefined" &&
      typeof globalThis.localStorage !== "undefined" &&
      globalThis.localStorage !== null
    );
  } catch {
    return false;
  }
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    try {
      const req = globalThis.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
        if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
          db.createObjectStore(OUTBOX_STORE, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(SITE_META_STORE)) {
          db.createObjectStore(SITE_META_STORE);
        }
        if (!db.objectStoreNames.contains(USER_MEDIA_STORE)) {
          db.createObjectStore(USER_MEDIA_STORE, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("Failed to open IndexedDB"));
    } catch (err) {
      reject(err);
    }
  });
}

function readFallbackJson(memKey, lsKey, defaultVal = null) {
  if (hasLocalStorage()) {
    try {
      const raw = globalThis.localStorage.getItem(lsKey);
      if (raw) {
        return JSON.parse(raw);
      }
    } catch {
      // Ignore malformed JSON or storage errors.
    }
  }
  if (!memoryFallback.has(memKey)) {
    return defaultVal;
  }
  return structuredClone(memoryFallback.get(memKey));
}

function writeFallbackJson(memKey, lsKey, val) {
  if (val === null || val === undefined) {
    memoryFallback.delete(memKey);
    if (hasLocalStorage()) {
      try {
        globalThis.localStorage.removeItem(lsKey);
      } catch {
        // Ignore storage errors.
      }
    }
    return;
  }
  memoryFallback.set(memKey, structuredClone(val));
  if (hasLocalStorage()) {
    try {
      globalThis.localStorage.setItem(lsKey, JSON.stringify(val));
    } catch {
      // Ignore quota / security errors when falling back to memory.
    }
  }
}

function saveToFallback(obj, worldId = DEFAULT_WORLD_ID) {
  writeFallbackJson(recordKeyForWorld(worldId), localStorageKeyForWorld(worldId), obj ?? null);
}

function loadFromFallback(worldId = DEFAULT_WORLD_ID) {
  return readFallbackJson(recordKeyForWorld(worldId), localStorageKeyForWorld(worldId), null);
}

function clearFallback(worldId = DEFAULT_WORLD_ID) {
  writeFallbackJson(recordKeyForWorld(worldId), localStorageKeyForWorld(worldId), null);
}

async function withStore(storeName, mode, runner) {
  let db;
  try {
    db = await openDatabase();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      let resultVal;
      let settled = false;
      const done = (val) => {
        if (!settled) {
          settled = true;
          resolve(val);
        }
      };
      const fail = (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      };
      const req = runner(store);
      if (req && typeof req === "object") {
        req.onsuccess = () => {
          resultVal = req.result;
          if (mode === "readonly") {
            done(resultVal);
          }
        };
        req.onerror = () => fail(req.error || new Error(`IndexedDB ${storeName} failed`));
      }
      tx.oncomplete = () => done(resultVal);
      tx.onerror = () => fail(tx.error || new Error(`IndexedDB ${storeName} transaction failed`));
      tx.onabort = () => fail(tx.error || new Error(`IndexedDB ${storeName} transaction aborted`));
    });
  } finally {
    if (db) {
      db.close();
    }
  }
}

export async function saveState(obj, worldId = DEFAULT_WORLD_ID) {
  if (obj === null || obj === undefined) {
    return clearState(worldId);
  }
  const key = recordKeyForWorld(worldId);
  if (!hasIndexedDb()) {
    saveToFallback(obj, worldId);
    return;
  }
  try {
    await withStore(STORE_NAME, "readwrite", (s) => s.put(obj, key));
    clearFallback(worldId);
  } catch {
    saveToFallback(obj, worldId);
  }
}

export async function loadState(worldId = DEFAULT_WORLD_ID) {
  const key = recordKeyForWorld(worldId);
  if (!hasIndexedDb()) {
    return loadFromFallback(worldId);
  }
  try {
    const result = await withStore(STORE_NAME, "readonly", (s) => s.get(key));
    return result ?? loadFromFallback(worldId);
  } catch {
    return loadFromFallback(worldId);
  }
}

export async function clearState(worldId = DEFAULT_WORLD_ID) {
  const key = recordKeyForWorld(worldId);
  clearFallback(worldId);
  if (!hasIndexedDb()) {
    return;
  }
  try {
    await withStore(STORE_NAME, "readwrite", (s) => s.delete(key));
  } catch {
    // Fallback already cleared.
  }
}

const OUTBOX_MEM_KEY = `${OUTBOX_STORE}:list`;
const OUTBOX_LS_KEY = `${DB_NAME}:${OUTBOX_STORE}:list`;

function readOutboxFallback() {
  const raw = readFallbackJson(OUTBOX_MEM_KEY, OUTBOX_LS_KEY, []);
  return Array.isArray(raw) ? raw : [];
}

function writeOutboxFallback(items) {
  writeFallbackJson(OUTBOX_MEM_KEY, OUTBOX_LS_KEY, items);
}

export async function listOfflineEdits() {
  if (!hasIndexedDb()) {
    return readOutboxFallback();
  }
  try {
    const items = await withStore(OUTBOX_STORE, "readonly", (s) => s.getAll());
    return Array.isArray(items) ? items : readOutboxFallback();
  } catch {
    return readOutboxFallback();
  }
}

export async function enqueueOfflineEdit(entry) {
  const cleanSlug = String(entry?.slug || "").trim().toLowerCase();
  if (!cleanSlug) {
    throw new Error("Offline edit requires a slug.");
  }
  const existing = await listOfflineEdits();
  const prev = existing.find((item) => item.slug === cleanSlug && item.status !== "conflict");

  const nextEntry = {
    id: entry.id || prev?.id || `edit:${cleanSlug}`,
    slug: cleanSlug,
    isExisting: prev ? prev.isExisting : entry.isExisting !== false,
    expectedVersion: prev?.expectedVersion !== undefined ? prev.expectedVersion : entry.expectedVersion,
    baseState: prev?.baseState ? prev.baseState : (entry.baseState ? structuredClone(entry.baseState) : null),
    payload: structuredClone(entry.payload || {}),
    status: entry.status || "pending",
    ...(entry.remoteSite ? { remoteSite: structuredClone(entry.remoteSite) } : {}),
    ...(entry.mergeResult ? { mergeResult: structuredClone(entry.mergeResult) } : {}),
    updatedAt: new Date().toISOString(),
  };

  if (!hasIndexedDb()) {
    const filtered = existing.filter((i) => i.id !== nextEntry.id);
    filtered.push(nextEntry);
    writeOutboxFallback(filtered);
    return nextEntry;
  }
  try {
    await withStore(OUTBOX_STORE, "readwrite", (s) => s.put(nextEntry));
  } catch {
    const filtered = existing.filter((i) => i.id !== nextEntry.id);
    filtered.push(nextEntry);
    writeOutboxFallback(filtered);
  }
  return nextEntry;
}

export async function updateOfflineEdit(entry) {
  if (!entry?.id) {
    return null;
  }
  const nextEntry = { ...structuredClone(entry), updatedAt: new Date().toISOString() };
  if (!hasIndexedDb()) {
    const items = readOutboxFallback().map((i) => (i.id === nextEntry.id ? nextEntry : i));
    writeOutboxFallback(items);
    return nextEntry;
  }
  try {
    await withStore(OUTBOX_STORE, "readwrite", (s) => s.put(nextEntry));
  } catch {
    const items = readOutboxFallback().map((i) => (i.id === nextEntry.id ? nextEntry : i));
    writeOutboxFallback(items);
  }
  return nextEntry;
}

export async function removeOfflineEdit(id) {
  if (!id) {
    return;
  }
  const nextFallback = readOutboxFallback().filter((i) => i.id !== id);
  writeOutboxFallback(nextFallback);
  if (!hasIndexedDb()) {
    return;
  }
  try {
    await withStore(OUTBOX_STORE, "readwrite", (s) => s.delete(id));
  } catch {
    // Fallback already updated
  }
}

export async function saveSiteSyncMeta(slug, meta) {
  const cleanSlug = String(slug || "").trim().toLowerCase();
  if (!cleanSlug || !meta) {
    return;
  }
  const memKey = `${SITE_META_STORE}:${cleanSlug}`;
  const lsKey = `${DB_NAME}:${SITE_META_STORE}:${cleanSlug}`;
  const payload = { ...structuredClone(meta), slug: cleanSlug, updatedAt: new Date().toISOString() };
  if (!hasIndexedDb()) {
    writeFallbackJson(memKey, lsKey, payload);
    return;
  }
  try {
    await withStore(SITE_META_STORE, "readwrite", (s) => s.put(payload, cleanSlug));
    writeFallbackJson(memKey, lsKey, null);
  } catch {
    writeFallbackJson(memKey, lsKey, payload);
  }
}

export async function loadSiteSyncMeta(slug) {
  const cleanSlug = String(slug || "").trim().toLowerCase();
  if (!cleanSlug) {
    return null;
  }
  const memKey = `${SITE_META_STORE}:${cleanSlug}`;
  const lsKey = `${DB_NAME}:${SITE_META_STORE}:${cleanSlug}`;
  if (!hasIndexedDb()) {
    return readFallbackJson(memKey, lsKey, null);
  }
  try {
    const res = await withStore(SITE_META_STORE, "readonly", (s) => s.get(cleanSlug));
    return res ?? readFallbackJson(memKey, lsKey, null);
  } catch {
    return readFallbackJson(memKey, lsKey, null);
  }
}

const USER_MEDIA_MEM_PREFIX = `${USER_MEDIA_STORE}:item:`;

function serializeFallbackMedia(entry) {
  const clone = { ...entry };
  if (clone.bytes instanceof ArrayBuffer) {
    clone.bytes = Array.from(new Uint8Array(clone.bytes));
    clone._bytesType = "array";
  } else if (clone.bytes instanceof Uint8Array) {
    clone.bytes = Array.from(clone.bytes);
    clone._bytesType = "array";
  }
  return clone;
}

function hydrateFallbackMedia(raw) {
  if (!raw || typeof raw !== "object") return null;
  const out = { ...raw };
  if (out._bytesType === "array" && Array.isArray(out.bytes)) {
    out.bytes = new Uint8Array(out.bytes).buffer;
    delete out._bytesType;
  }
  return out;
}

export async function saveUserMedia(entry) {
  const id = String(entry?.id || "").trim();
  if (!id) {
    throw new Error("User media entry requires an id.");
  }
  const record = {
    ...entry,
    id,
    kind: String(entry?.kind || "attachment").trim() || "attachment",
    updatedAt: entry?.updatedAt || new Date().toISOString(),
  };
  const memKey = `${USER_MEDIA_MEM_PREFIX}${id}`;
  memoryFallback.set(memKey, record);

  if (!hasIndexedDb()) {
    try {
      if (hasLocalStorage() && (!record.byteSize || Number(record.byteSize) <= 256 * 1024)) {
        globalThis.localStorage.setItem(`${DB_NAME}:${memKey}`, JSON.stringify(serializeFallbackMedia(record)));
      }
    } catch {
      // Ignore quota errors in localStorage fallback
    }
    return record;
  }
  try {
    await withStore(USER_MEDIA_STORE, "readwrite", (s) => s.put(record));
  } catch {
    // Kept in memoryFallback
  }
  return record;
}

export async function loadUserMedia(id) {
  const cleanId = String(id || "").trim();
  if (!cleanId) return null;
  const memKey = `${USER_MEDIA_MEM_PREFIX}${cleanId}`;

  if (hasIndexedDb()) {
    try {
      const res = await withStore(USER_MEDIA_STORE, "readonly", (s) => s.get(cleanId));
      if (res) return res;
    } catch {
      // Fall through to memory/localStorage
    }
  }
  if (memoryFallback.has(memKey)) {
    return memoryFallback.get(memKey);
  }
  if (hasLocalStorage()) {
    try {
      const raw = globalThis.localStorage.getItem(`${DB_NAME}:${memKey}`);
      if (raw) return hydrateFallbackMedia(JSON.parse(raw));
    } catch {
      // Ignore parse errors
    }
  }
  return null;
}

export async function listUserMedia(kind = "") {
  const wantKind = String(kind || "").trim();
  const matchesKind = (item) => !wantKind || String(item?.kind || "") === wantKind;
  if (hasIndexedDb()) {
    try {
      const items = await withStore(USER_MEDIA_STORE, "readonly", (s) => s.getAll());
      if (Array.isArray(items)) {
        return items.filter(matchesKind);
      }
    } catch {
      // Fall through
    }
  }
  const out = [];
  for (const [key, val] of memoryFallback.entries()) {
    if (key.startsWith(USER_MEDIA_MEM_PREFIX) && matchesKind(val)) {
      out.push(val);
    }
  }
  return out;
}

export async function deleteUserMedia(id) {
  const cleanId = String(id || "").trim();
  if (!cleanId) return;
  const memKey = `${USER_MEDIA_MEM_PREFIX}${cleanId}`;
  memoryFallback.delete(memKey);
  if (hasLocalStorage()) {
    try {
      globalThis.localStorage.removeItem(`${DB_NAME}:${memKey}`);
    } catch {
      // Ignore
    }
  }
  if (!hasIndexedDb()) return;
  try {
    await withStore(USER_MEDIA_STORE, "readwrite", (s) => s.delete(cleanId));
  } catch {
    // Already removed from fallback
  }
}
