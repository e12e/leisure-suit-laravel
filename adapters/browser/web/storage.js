/**
 * IndexedDB persistence for Lefty's CRUD Bar with graceful localStorage fallback.
 */

export const DB_NAME = "lsl-leftys-db";
export const DB_VERSION = 1;
export const STORE_NAME = "saves";
export const RECORD_KEY = "current";

const LOCAL_STORAGE_KEY = `${DB_NAME}:${STORE_NAME}:${RECORD_KEY}`;
let memoryFallback = null;

function hasIndexedDb() {
  return typeof globalThis !== "undefined" && typeof globalThis.indexedDB !== "undefined" && globalThis.indexedDB !== null;
}

function hasLocalStorage() {
  try {
    return typeof globalThis !== "undefined" && typeof globalThis.localStorage !== "undefined" && globalThis.localStorage !== null;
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

function saveToFallback(obj) {
  const payload = obj === undefined ? null : obj;
  memoryFallback = payload === null ? null : structuredClone(payload);
  if (hasLocalStorage()) {
    try {
      if (payload === null) {
        globalThis.localStorage.removeItem(LOCAL_STORAGE_KEY);
      } else {
        globalThis.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(payload));
      }
    } catch {
      // Ignore quota / security errors when falling back to memory.
    }
  }
}

function loadFromFallback() {
  if (hasLocalStorage()) {
    try {
      const raw = globalThis.localStorage.getItem(LOCAL_STORAGE_KEY);
      if (raw) {
        return JSON.parse(raw);
      }
    } catch {
      // Ignore malformed JSON or storage errors.
    }
  }
  return memoryFallback ? structuredClone(memoryFallback) : null;
}

function clearFallback() {
  memoryFallback = null;
  if (hasLocalStorage()) {
    try {
      globalThis.localStorage.removeItem(LOCAL_STORAGE_KEY);
    } catch {
      // Ignore storage errors.
    }
  }
}

export async function saveState(obj) {
  if (!hasIndexedDb()) {
    saveToFallback(obj);
    return;
  }

  let db;
  try {
    db = await openDatabase();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(obj, RECORD_KEY);
      req.onerror = () => reject(req.error || new Error("IndexedDB put failed"));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("IndexedDB transaction failed"));
      tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
    });
  } catch {
    saveToFallback(obj);
  } finally {
    if (db) {
      db.close();
    }
  }
}

export async function loadState() {
  if (!hasIndexedDb()) {
    return loadFromFallback();
  }

  let db;
  try {
    db = await openDatabase();
    const result = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(RECORD_KEY);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error || new Error("IndexedDB get failed"));
    });
    return result ?? loadFromFallback();
  } catch {
    return loadFromFallback();
  } finally {
    if (db) {
      db.close();
    }
  }
}

export async function clearState() {
  clearFallback();
  if (!hasIndexedDb()) {
    return;
  }

  let db;
  try {
    db = await openDatabase();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(RECORD_KEY);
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
