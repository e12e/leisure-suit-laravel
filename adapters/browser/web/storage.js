/**
 * Per-world IndexedDB persistence for Leisure Suit Laravel
 * with graceful localStorage and in-memory Map fallbacks.
 */

export const DB_NAME = "lsl-leftys-db";
export const DB_VERSION = 1;
export const STORE_NAME = "saves";
export const RECORD_KEY = "current";
export const DEFAULT_WORLD_ID = "leftys-bar";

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
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("Failed to open IndexedDB"));
    } catch (err) {
      reject(err);
    }
  });
}

function saveToFallback(obj, worldId = DEFAULT_WORLD_ID) {
  const key = recordKeyForWorld(worldId);
  const lsKey = localStorageKeyForWorld(worldId);
  const payload = obj === undefined ? null : obj;
  if (payload === null) {
    memoryFallback.delete(key);
  } else {
    memoryFallback.set(key, structuredClone(payload));
  }
  if (hasLocalStorage()) {
    try {
      if (payload === null) {
        globalThis.localStorage.removeItem(lsKey);
      } else {
        globalThis.localStorage.setItem(lsKey, JSON.stringify(payload));
      }
    } catch {
      // Ignore quota / security errors when falling back to memory.
    }
  }
}

function loadFromFallback(worldId = DEFAULT_WORLD_ID) {
  const key = recordKeyForWorld(worldId);
  const lsKey = localStorageKeyForWorld(worldId);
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
  if (!memoryFallback.has(key)) {
    return null;
  }
  return structuredClone(memoryFallback.get(key));
}

function clearFallback(worldId = DEFAULT_WORLD_ID) {
  const key = recordKeyForWorld(worldId);
  const lsKey = localStorageKeyForWorld(worldId);
  memoryFallback.delete(key);
  if (hasLocalStorage()) {
    try {
      globalThis.localStorage.removeItem(lsKey);
    } catch {
      // Ignore storage errors.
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

  let db;
  try {
    db = await openDatabase();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(obj, key);
      req.onerror = () => reject(req.error || new Error("IndexedDB put failed"));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("IndexedDB transaction failed"));
      tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
    });
    clearFallback(worldId);
  } catch {
    saveToFallback(obj, worldId);
  } finally {
    if (db) {
      db.close();
    }
  }
}

export async function loadState(worldId = DEFAULT_WORLD_ID) {
  const key = recordKeyForWorld(worldId);
  if (!hasIndexedDb()) {
    return loadFromFallback(worldId);
  }

  let db;
  try {
    db = await openDatabase();
    const result = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error || new Error("IndexedDB get failed"));
    });
    return result ?? loadFromFallback(worldId);
  } catch {
    return loadFromFallback(worldId);
  } finally {
    if (db) {
      db.close();
    }
  }
}

export async function clearState(worldId = DEFAULT_WORLD_ID) {
  const key = recordKeyForWorld(worldId);
  clearFallback(worldId);
  if (!hasIndexedDb()) {
    return;
  }

  let db;
  try {
    db = await openDatabase();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(key);
      req.onerror = () => reject(req.error || new Error("IndexedDB delete failed"));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("IndexedDB transaction failed"));
      tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
    });
  } catch {
    // Fallback already cleared.
  } finally {
    if (db) {
      db.close();
    }
  }
}
