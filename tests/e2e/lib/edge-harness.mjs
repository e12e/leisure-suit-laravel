import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(THIS_DIR, "../../..");
export const EDGE_DIR = path.join(REPO_ROOT, "adapters", "edge", "cloudflare");
export const EDGE_SCHEMA_PATH = path.join(EDGE_DIR, "schema.sql");
export const EDGE_CONFIG_PATH = path.join(EDGE_DIR, "cloudflare.config.ts");
export const EDGE_WORKER_PATH = path.join(EDGE_DIR, "src", "worker.js");
export const EDGE_PKG_PATH = path.join(EDGE_DIR, "package.json");
export const DIST_JS_ENTRY_PATH = path.join(REPO_ROOT, "dist", "js-entry.js");
export const BROWSER_WEB_DIR = path.join(REPO_ROOT, "adapters", "browser", "web");
export const DIST_DIR = path.join(REPO_ROOT, "dist");

export const DEFAULT_EDGE_ORIGIN = "https://lsl-edge.example.workers.dev";
export const DEFAULT_EDGE_RP_ID = "lsl-edge.example.workers.dev";
export const DEFAULT_BYOK_MASTER_KEY = "lsl-e2e-master-key-000000000000000000000001";

export const ALLOWED_UPSTREAM_HOSTS = Object.freeze([
  "generativelanguage.googleapis.com",
  "openrouter.ai",
  "api.cloudflare.com",
  "api.github.com",
  "neocities.org",
]);

const MIME_BY_EXT = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "application/javascript; charset=utf-8"],
  [".mjs", "application/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".webmanifest", "application/manifest+json; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".webp", "image/webp"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".txt", "text/plain; charset=utf-8"],
  [".lsl", "text/plain; charset=utf-8"],
]);

let cachedWebAuthnHelpers = null;
let cachedWorkerPromise = null;
let harnessClientCounter = 0;

export function getWebAuthnHelpers() {
  if (!cachedWebAuthnHelpers) {
    const requireFromEdge = createRequire(pathToFileURL(EDGE_PKG_PATH).href);
    const { isoBase64URL, isoCBOR } = requireFromEdge("@simplewebauthn/server/helpers");
    cachedWebAuthnHelpers = { isoBase64URL, isoCBOR };
  }
  return cachedWebAuthnHelpers;
}

export async function loadEdgeWorker() {
  if (!cachedWorkerPromise) {
    cachedWorkerPromise = (async () => {
      if (!fs.existsSync(DIST_JS_ENTRY_PATH)) {
        throw new Error("dist/js-entry.js not found; run scripts/build-browser.rkt before invoking Edge worker");
      }
      if (!fs.existsSync(EDGE_WORKER_PATH)) {
        throw new Error(`Edge worker entrypoint not found at ${EDGE_WORKER_PATH}`);
      }
      const mod = await import(pathToFileURL(EDGE_WORKER_PATH).href);
      if (!mod?.default || typeof mod.default.fetch !== "function") {
        throw new Error("Edge worker module does not export default { fetch() }");
      }
      return mod.default;
    })().catch((err) => {
      cachedWorkerPromise = null;
      throw err;
    });
  }
  return cachedWorkerPromise;
}

export function readEdgeSchemaSql() {
  return fs.readFileSync(EDGE_SCHEMA_PATH, "utf8");
}

export function readEdgeCloudflareConfig() {
  return fs.readFileSync(EDGE_CONFIG_PATH, "utf8");
}

function normalizeD1Value(value) {
  if (value instanceof Uint8Array) {
    return Array.from(value);
  }
  return value;
}

function normalizeD1Row(row) {
  if (!row || typeof row !== "object") {
    return null;
  }
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = normalizeD1Value(v);
  }
  return out;
}

function validateBindParams(params) {
  for (let i = 0; i < params.length; i += 1) {
    if (params[i] === undefined) {
      throw new TypeError(`D1_TYPE_ERROR: Type 'undefined' not supported for bind parameter ${i + 1}`);
    }
  }
}

export function ensureTrackCSchema(db) {
  const sqlite = db?._sqlite || db;
  if (!sqlite || typeof sqlite.exec !== "function") {
    throw new Error("ensureTrackCSchema requires a D1 shim or DatabaseSync instance");
  }

  const row = sqlite
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'auth_challenges'")
    .get();
  if (row && typeof row.sql === "string" && !row.sql.includes("'step_up'")) {
    sqlite.exec("PRAGMA foreign_keys = OFF;");
    sqlite.exec("BEGIN IMMEDIATE;");
    try {
      sqlite.exec(`
        CREATE TABLE auth_challenges__trackc_mig (
          id TEXT PRIMARY KEY,
          challenge TEXT NOT NULL UNIQUE,
          ceremony TEXT NOT NULL CHECK (ceremony IN ('registration', 'authentication', 'step_up')),
          user_id TEXT,
          handle TEXT,
          display_name TEXT,
          passkey_user_id TEXT,
          expected_uv TEXT NOT NULL DEFAULT 'preferred' CHECK (expected_uv IN ('required', 'preferred', 'discouraged')),
          expires_at INTEGER NOT NULL,
          consumed_at INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO auth_challenges__trackc_mig (
          id, challenge, ceremony, user_id, handle, display_name, passkey_user_id, expected_uv, expires_at, consumed_at, created_at
        )
        SELECT id, challenge, ceremony, user_id, handle, display_name, passkey_user_id, expected_uv, expires_at, consumed_at, created_at
        FROM auth_challenges;
        DROP TABLE auth_challenges;
        ALTER TABLE auth_challenges__trackc_mig RENAME TO auth_challenges;
        CREATE INDEX IF NOT EXISTS idx_auth_challenges_expires ON auth_challenges(expires_at);
      `);
      sqlite.exec("COMMIT;");
    } catch (err) {
      sqlite.exec("ROLLBACK;");
      sqlite.exec("PRAGMA foreign_keys = ON;");
      throw err;
    }
    sqlite.exec("PRAGMA foreign_keys = ON;");
  }

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS user_secrets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      provider TEXT NOT NULL CHECK (provider IN (
        'gemini',
        'openrouter',
        'cloudflare_pages',
        'github_pages',
        'neocities'
      )),
      scheme TEXT NOT NULL DEFAULT 'worker-hkdf-v1' CHECK (scheme IN ('worker-hkdf-v1', 'webauthn-prf-v1')),
      bound_credential_id TEXT NOT NULL REFERENCES passkey_credentials(id) ON DELETE CASCADE,
      key_version INTEGER NOT NULL DEFAULT 1,
      iv_b64 TEXT NOT NULL,
      ciphertext_b64 TEXT NOT NULL,
      key_hint TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_used_at TEXT,
      UNIQUE (user_id, provider)
    );

    CREATE TABLE IF NOT EXISTS step_up_grants (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      credential_id TEXT NOT NULL REFERENCES passkey_credentials(id) ON DELETE CASCADE,
      scope TEXT NOT NULL CHECK (scope IN ('vault_write', 'deploy', 'ai_generate')),
      grant_hash TEXT NOT NULL UNIQUE,
      expires_at INTEGER NOT NULL,
      consumed_at INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS site_assets (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      site_slug TEXT NOT NULL,
      room_id TEXT NOT NULL DEFAULT '',
      asset_kind TEXT NOT NULL CHECK (asset_kind IN ('plate', 'sprite', 'attachment')),
      mime_type TEXT NOT NULL CHECK (mime_type IN ('image/png', 'image/webp', 'image/jpeg')),
      byte_size INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      r2_key TEXT NOT NULL UNIQUE,
      prompt_summary TEXT NOT NULL DEFAULT '',
      provider TEXT NOT NULL DEFAULT 'gemini',
      model TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS site_deployments (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      site_slug TEXT NOT NULL,
      target TEXT NOT NULL CHECK (target IN ('github_pages', 'cloudflare_pages', 'neocities')),
      destination_url TEXT NOT NULL DEFAULT '',
      external_ref TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
      detail TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_user_secrets_user ON user_secrets(user_id);
    CREATE INDEX IF NOT EXISTS idx_step_up_grants_expires ON step_up_grants(expires_at);
    CREATE INDEX IF NOT EXISTS idx_site_assets_owner_slug ON site_assets(owner_user_id, site_slug);
    CREATE INDEX IF NOT EXISTS idx_site_deployments_owner_slug ON site_deployments(owner_user_id, site_slug);
  `);
}

export function createD1Shim(options = {}) {
  const {
    schemaSql = readEdgeSchemaSql(),
    extraSql = "",
    includeTrackCFallback = false,
  } = options;

  const sqlite = new DatabaseSync(":memory:");
  let closed = false;
  sqlite.exec("PRAGMA foreign_keys = ON;");
  if (typeof schemaSql === "string" && schemaSql.trim()) {
    sqlite.exec(schemaSql);
  }
  if (typeof extraSql === "string" && extraSql.trim()) {
    sqlite.exec(extraSql);
  }

  function createBoundStatement(sql, boundParams = []) {
    const stmt = sqlite.prepare(sql);
    return {
      _sql: sql,
      _params: boundParams,
      bind(...args) {
        validateBindParams(args);
        return createBoundStatement(sql, args);
      },
      async first(columnName) {
        const row = stmt.get(...boundParams);
        if (row === undefined) {
          return null;
        }
        const normalized = normalizeD1Row(row);
        if (typeof columnName === "string") {
          return Object.hasOwn(normalized, columnName) ? normalized[columnName] : null;
        }
        return normalized;
      },
      async all() {
        const rows = stmt.all(...boundParams).map(normalizeD1Row);
        return {
          results: rows,
          success: true,
          meta: { duration: 0, changes: 0, last_row_id: 0 },
        };
      },
      async run() {
        const info = stmt.run(...boundParams);
        return {
          results: [],
          success: true,
          meta: {
            duration: 0,
            changes: Number(info.changes ?? 0),
            last_row_id: Number(info.lastInsertRowid ?? 0),
          },
        };
      },
      async raw(rawOptions = {}) {
        const rows = stmt.all(...boundParams).map(normalizeD1Row);
        const cols = stmt.columns().map((c) => c.name);
        const dataRows = rows.map((r) => cols.map((c) => r[c]));
        if (rawOptions?.columnNames) {
          return [cols, ...dataRows];
        }
        return dataRows;
      },
    };
  }

  const db = {
    _sqlite: sqlite,
    prepare(sql) {
      return createBoundStatement(sql, []);
    },
    async batch(statements) {
      sqlite.exec("BEGIN IMMEDIATE;");
      try {
        const results = [];
        for (const bound of statements) {
          const stmt = sqlite.prepare(bound._sql);
          const hasCols = stmt.columns().length > 0;
          if (hasCols) {
            const rows = stmt.all(...bound._params).map(normalizeD1Row);
            results.push({
              results: rows,
              success: true,
              meta: { duration: 0, changes: 0, last_row_id: 0 },
            });
          } else {
            const info = stmt.run(...bound._params);
            results.push({
              results: [],
              success: true,
              meta: {
                duration: 0,
                changes: Number(info.changes ?? 0),
                last_row_id: Number(info.lastInsertRowid ?? 0),
              },
            });
          }
        }
        sqlite.exec("COMMIT;");
        return results;
      } catch (err) {
        sqlite.exec("ROLLBACK;");
        throw err;
      }
    },
    async exec(sql) {
      sqlite.exec(sql);
      return { count: 1, duration: 0 };
    },
    hasTable(name) {
      const found = sqlite
        .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(String(name));
      return Boolean(found);
    },
    hasIndex(name) {
      const found = sqlite
        .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'index' AND name = ?")
        .get(String(name));
      return Boolean(found);
    },
    listTables() {
      return sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all()
        .map((r) => r.name);
    },
    close() {
      if (!closed) {
        closed = true;
        sqlite.close();
      }
    },
  };

  if (includeTrackCFallback) {
    ensureTrackCSchema(db);
  }

  return db;
}

function buildR2Meta(entry) {
  const writeHttpMetadata = (headers) => {
    if (!headers || typeof headers.set !== "function") return;
    const hm = entry.httpMetadata || {};
    if (hm.contentType) headers.set("content-type", hm.contentType);
    if (hm.contentLanguage) headers.set("content-language", hm.contentLanguage);
    if (hm.contentDisposition) headers.set("content-disposition", hm.contentDisposition);
    if (hm.contentEncoding) headers.set("content-encoding", hm.contentEncoding);
    if (hm.cacheControl) headers.set("cache-control", hm.cacheControl);
  };

  return {
    key: entry.key,
    version: entry.version,
    size: entry.bytes.byteLength,
    etag: entry.etag,
    httpEtag: `"${entry.etag}"`,
    checksums: { sha256: entry.sha256Buf.slice(0) },
    uploaded: new Date(entry.uploaded.getTime()),
    httpMetadata: { ...entry.httpMetadata },
    customMetadata: { ...entry.customMetadata },
    writeHttpMetadata,
  };
}

async function coerceToBytes(value) {
  if (value === null || value === undefined) {
    return new Uint8Array(0);
  }
  if (typeof value === "string") {
    return new TextEncoder().encode(value);
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value.slice(0));
  }
  if (typeof ReadableStream !== "undefined" && value instanceof ReadableStream) {
    return new Uint8Array(await new Response(value).arrayBuffer());
  }
  if (typeof value.arrayBuffer === "function") {
    return new Uint8Array(await value.arrayBuffer());
  }
  throw new TypeError("Unsupported R2 put value type");
}

export function createR2Shim() {
  const store = new Map();

  return {
    async put(key, value, options = {}) {
      const normKey = String(key);
      const bytes = await coerceToBytes(value);
      const sha256Node = crypto.createHash("sha256").update(bytes).digest();
      const sha256Hex = sha256Node.toString("hex");
      const sha256Buf = new Uint8Array(sha256Node).buffer;
      const etag = crypto.createHash("md5").update(bytes).digest("hex");
      const rawHttp = options?.httpMetadata || {};
      const httpMetadata = {};
      for (const field of [
        "contentType",
        "contentLanguage",
        "contentDisposition",
        "contentEncoding",
        "cacheControl",
        "cacheExpiry",
      ]) {
        if (rawHttp[field] !== undefined) {
          httpMetadata[field] = rawHttp[field];
        }
      }
      const rawCustom = options?.customMetadata || {};
      const customMetadata = {};
      for (const [k, v] of Object.entries(rawCustom)) {
        customMetadata[k] = String(v);
      }

      const entry = {
        key: normKey,
        bytes,
        version: crypto.randomUUID(),
        etag,
        sha256Hex,
        sha256Buf,
        uploaded: new Date(),
        httpMetadata,
        customMetadata,
      };
      store.set(normKey, entry);
      return buildR2Meta(entry);
    },

    async get(key, _options = {}) {
      const entry = store.get(String(key));
      if (!entry) return null;
      let used = false;
      let streamConsumed = false;
      const baseMeta = buildR2Meta(entry);
      const body = new ReadableStream(
        {
          pull(controller) {
            if (!streamConsumed) {
              streamConsumed = true;
              used = true;
              if (entry.bytes.byteLength > 0) {
                controller.enqueue(new Uint8Array(entry.bytes));
              }
            }
            controller.close();
          },
          cancel() {
            streamConsumed = true;
            used = true;
          },
        },
        { highWaterMark: 0 },
      );

      async function consumeBodyBytes() {
        if (used || body.locked) {
          throw new TypeError("R2ObjectBody has already been used or locked");
        }
        used = true;
        const reader = body.getReader();
        const chunks = [];
        let total = 0;
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value && value.byteLength > 0) {
              chunks.push(value);
              total += value.byteLength;
            }
          }
        } finally {
          reader.releaseLock();
        }
        const out = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          out.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return out;
      }

      return {
        ...baseMeta,
        body,
        get bodyUsed() {
          return used;
        },
        async arrayBuffer() {
          const out = await consumeBodyBytes();
          return out.buffer;
        },
        async bytes() {
          return consumeBodyBytes();
        },
        async text() {
          const out = await consumeBodyBytes();
          return new TextDecoder().decode(out);
        },
        async json() {
          const txt = await this.text();
          return JSON.parse(txt);
        },
        async blob() {
          const out = await consumeBodyBytes();
          return new Blob([out], {
            type: entry.httpMetadata.contentType || "application/octet-stream",
          });
        },
      };
    },

    async head(key) {
      const entry = store.get(String(key));
      return entry ? buildR2Meta(entry) : null;
    },

    async delete(keys) {
      if (typeof keys === "string") {
        store.delete(keys);
        return;
      }
      if (keys && typeof keys[Symbol.iterator] === "function") {
        for (const k of keys) {
          store.delete(String(k));
        }
      }
    },

    async list(options = {}) {
      const prefix = typeof options.prefix === "string" ? options.prefix : "";
      const delimiter = typeof options.delimiter === "string" && options.delimiter ? options.delimiter : "";
      const limit = Number.isInteger(options.limit) && options.limit > 0 ? Math.min(options.limit, 1000) : 1000;
      const startIndex = options.cursor ? Number.parseInt(Buffer.from(String(options.cursor), "base64url").toString("utf8"), 10) || 0 : 0;

      const sortedKeys = Array.from(store.keys())
        .filter((k) => k.startsWith(prefix))
        .sort();

      const objects = [];
      const delimitedSet = new Set();
      for (const k of sortedKeys) {
        if (delimiter) {
          const rest = k.slice(prefix.length);
          const delimIdx = rest.indexOf(delimiter);
          if (delimIdx !== -1) {
            delimitedSet.add(prefix + rest.slice(0, delimIdx + delimiter.length));
            continue;
          }
        }
        objects.push(buildR2Meta(store.get(k)));
      }

      const slice = objects.slice(startIndex, startIndex + limit);
      const nextOffset = startIndex + slice.length;
      const truncated = nextOffset < objects.length;
      return {
        objects: slice,
        truncated,
        cursor: truncated ? Buffer.from(String(nextOffset), "utf8").toString("base64url") : undefined,
        delimitedPrefixes: Array.from(delimitedSet).sort(),
      };
    },

    keys() {
      return Array.from(store.keys()).sort();
    },

    size() {
      return store.size;
    },

    clear() {
      store.clear();
    },

    getRaw(key) {
      const entry = store.get(String(key));
      return entry
        ? {
            key: entry.key,
            bytes: entry.bytes.slice(),
            sha256Hex: entry.sha256Hex,
            etag: entry.etag,
            httpMetadata: { ...entry.httpMetadata },
            customMetadata: { ...entry.customMetadata },
          }
        : null;
    },
  };
}

function defaultStaticAssetFetch(req, assetHits) {
  const parsed = new URL(req.url);
  assetHits.push(parsed.pathname);

  let relPath = parsed.pathname.replace(/^\/+/, "");
  if (!relPath) {
    relPath = "index.html";
  }

  let decoded;
  try {
    decoded = decodeURIComponent(relPath);
  } catch {
    return new Response("Malformed asset path", { status: 400 });
  }

  const normalized = path.posix.normalize(decoded);
  if (normalized.startsWith("..") || path.isAbsolute(normalized)) {
    return new Response("Forbidden", { status: 403 });
  }

  for (const baseDir of [BROWSER_WEB_DIR, DIST_DIR]) {
    const candidate = path.resolve(baseDir, normalized);
    if (!candidate.startsWith(baseDir + path.sep) && candidate !== baseDir) {
      continue;
    }
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      const ext = path.extname(candidate).toLowerCase();
      const contentType = MIME_BY_EXT.get(ext) || "application/octet-stream";
      const bytes = fs.readFileSync(candidate);
      return new Response(bytes, {
        status: 200,
        headers: {
          "Content-Type": contentType,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
        },
      });
    }
  }

  return new Response(`STATIC_NOT_FOUND:${parsed.pathname}`, {
    status: 404,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export function createEdgeEnv(options = {}) {
  const {
    origin = DEFAULT_EDGE_ORIGIN,
    webauthnOrigin = origin,
    webauthnRpId = new URL(origin).hostname,
    byokMasterKey = DEFAULT_BYOK_MASTER_KEY,
    db = null,
    d1Options = {},
    siteAssets = null,
    includeSiteAssets = true,
    assetsHandler = null,
    extraEnv = {},
  } = options;

  const resolvedDb = db || createD1Shim(d1Options);
  const resolvedSiteAssets = includeSiteAssets ? siteAssets || createR2Shim() : undefined;
  const assetHits = [];

  const env = {
    DB: resolvedDb,
    ASSETS: {
      async fetch(req) {
        if (typeof assetsHandler === "function") {
          assetHits.push(new URL(req.url).pathname);
          return assetsHandler(req);
        }
        return defaultStaticAssetFetch(req, assetHits);
      },
    },
    ...extraEnv,
  };

  if (includeSiteAssets) {
    env.SITE_ASSETS = resolvedSiteAssets;
  }
  if (webauthnOrigin !== null && webauthnOrigin !== undefined) {
    env.WEBAUTHN_ORIGIN = webauthnOrigin;
  }
  if (webauthnRpId !== null && webauthnRpId !== undefined) {
    env.WEBAUTHN_RP_ID = webauthnRpId;
  }
  if (byokMasterKey !== null && byokMasterKey !== undefined) {
    env.BYOK_MASTER_KEY = byokMasterKey;
  }

  const pendingWaitUntils = [];
  const ctx = {
    waitUntil(promise) {
      pendingWaitUntils.push(Promise.resolve(promise));
    },
    passThroughOnException() {},
  };

  async function flushWaitUntil() {
    while (pendingWaitUntils.length > 0) {
      const batch = pendingWaitUntils.splice(0, pendingWaitUntils.length);
      await Promise.allSettled(batch);
    }
  }

  return {
    env,
    ctx,
    db: resolvedDb,
    siteAssets: resolvedSiteAssets || null,
    assetHits,
    origin,
    rpId: webauthnRpId || new URL(origin).hostname,
    flushWaitUntil,
  };
}

function serializeMockResponse(resOrSpec) {
  if (resOrSpec instanceof Response) {
    return resOrSpec;
  }
  if (!resOrSpec || typeof resOrSpec !== "object") {
    throw new Error("Mock fetch handler must return a Response or { status, headers, json, body }");
  }
  const status = Number.isInteger(resOrSpec.status) ? resOrSpec.status : 200;
  const headers = new Headers(resOrSpec.headers || {});
  if (resOrSpec.json !== undefined) {
    if (!headers.has("content-type")) {
      headers.set("content-type", "application/json; charset=utf-8");
    }
    return new Response(JSON.stringify(resOrSpec.json), { status, headers });
  }
  return new Response(resOrSpec.body ?? "", { status, headers });
}

export function createMockFetchController(optionsOrHandler = {}) {
  const opts =
    typeof optionsOrHandler === "function"
      ? { handler: optionsOrHandler }
      : optionsOrHandler || {};
  const {
    handler = null,
    routes = null,
    allowDisallowed = false,
    allowlist = ALLOWED_UPSTREAM_HOSTS,
  } = opts;

  const allowlistSet = new Set(Array.from(allowlist, (h) => String(h).toLowerCase()));
  const originalFetch = globalThis.fetch;
  const calls = [];
  const disallowedCalls = [];
  let restored = false;

  globalThis.fetch = async (input, init) => {
    const req =
      input instanceof Request
        ? init
          ? new Request(input, init)
          : input
        : new Request(String(input), init);

    const parsedUrl = new URL(req.url);
    const hostname = parsedUrl.hostname.toLowerCase();
    const buf = req.body ? await req.clone().arrayBuffer() : new ArrayBuffer(0);
    const bodyBytes = new Uint8Array(buf);
    const bodyText = new TextDecoder().decode(bodyBytes);
    let bodyJson = null;
    const trimmed = bodyText.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        bodyJson = JSON.parse(trimmed);
      } catch {
        bodyJson = null;
      }
    }
    const headers = Object.fromEntries(req.headers.entries());
    const record = {
      url: req.url,
      origin: parsedUrl.origin,
      hostname,
      pathname: parsedUrl.pathname,
      search: parsedUrl.search,
      method: req.method.toUpperCase(),
      headers,
      bodyBytes,
      bodyText,
      bodyJson,
      timestamp: Date.now(),
    };

    if (!allowlistSet.has(hostname)) {
      disallowedCalls.push(record);
      if (!allowDisallowed) {
        throw new Error(`Blocked non-allowlisted outbound fetch to '${hostname}' (${req.url})`);
      }
    }

    calls.push(record);

    if (typeof handler === "function") {
      const out = await handler(record);
      if (out !== undefined) {
        return serializeMockResponse(out);
      }
    }

    if (routes && typeof routes === "object") {
      const exactKey = `${record.method} ${record.origin}${record.pathname}`;
      const pathKey = `${record.origin}${record.pathname}`;
      const routeMatch =
        routes[exactKey] ??
        routes[pathKey] ??
        routes[record.url] ??
        routes[hostname];
      if (routeMatch !== undefined) {
        const resolved = typeof routeMatch === "function" ? await routeMatch(record) : routeMatch;
        return serializeMockResponse(resolved);
      }
    }

    throw new Error(`Unmocked allowlisted upstream fetch: ${record.method} ${record.url}`);
  };

  function restore() {
    if (!restored) {
      restored = true;
      globalThis.fetch = originalFetch;
    }
  }

  return {
    calls,
    disallowedCalls,
    getCallsForHost(host) {
      const needle = String(host).toLowerCase();
      return calls.filter((c) => c.hostname === needle);
    },
    assertNoSecretsLeaked(secrets = []) {
      for (const secret of secrets) {
        if (!secret) continue;
        for (const c of calls) {
          assert.ok(
            !c.url.includes(secret),
            `Secret leaked in outbound URL to ${c.hostname}`,
          );
        }
      }
    },
    restore,
  };
}

export async function withMockedFetch(optionsOrHandler, fn) {
  const controller = createMockFetchController(optionsOrHandler);
  try {
    return await fn(controller);
  } finally {
    controller.restore();
  }
}

export const withMockFetch = withMockedFetch;

function concatBytes(...chunks) {
  const total = chunks.reduce((sum, item) => sum + item.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function uint32BE(value) {
  const buf = new Uint8Array(4);
  new DataView(buf.buffer).setUint32(0, value, false);
  return buf;
}

function uint16BE(value) {
  const buf = new Uint8Array(2);
  new DataView(buf.buffer).setUint16(0, value, false);
  return buf;
}

function sha256Bytes(input) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  return new Uint8Array(crypto.createHash("sha256").update(bytes).digest());
}

export function createVirtualAuthenticator({
  initialCounter = 0,
  prfMasterSeed = null,
  prfOutputB64 = null,
} = {}) {
  const { isoBase64URL, isoCBOR } = getWebAuthnHelpers();
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const jwk = publicKey.export({ format: "jwk" });
  const xBytes = isoBase64URL.toBuffer(jwk.x);
  const yBytes = isoBase64URL.toBuffer(jwk.y);
  const cosePublicKey = isoCBOR.encode(
    new Map([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, xBytes],
      [-3, yBytes],
    ]),
  );

  const credentialIdBytes = crypto.randomBytes(32);
  const credentialId = isoBase64URL.fromBuffer(credentialIdBytes);
  const aaguid = new Uint8Array(16);
  const prfSeed = prfMasterSeed
    ? typeof prfMasterSeed === "string"
      ? Buffer.from(prfMasterSeed, "utf8")
      : Buffer.from(prfMasterSeed)
    : crypto.randomBytes(32);

  let counter = initialCounter;
  let storedUserHandle = null;

  function evalPrf(saltInput) {
    if (prfOutputB64 && !saltInput) {
      return prfOutputB64;
    }
    const saltBytes =
      typeof saltInput === "string"
        ? isoBase64URL.toBuffer(saltInput)
        : saltInput instanceof Uint8Array
          ? saltInput
          : Buffer.from("lsl-default-prf-salt", "utf8");
    const out = crypto.createHmac("sha256", prfSeed).update(saltBytes).digest();
    return isoBase64URL.fromBuffer(new Uint8Array(out));
  }

  return {
    credentialId,
    get counter() {
      return counter;
    },
    evalPrf,
    createRegistrationResponse(
      options,
      {
        origin = DEFAULT_EDGE_ORIGIN,
        rpId,
        uv = true,
        up = true,
        prf = false,
        challengeOverride = null,
        clientDataTypeOverride = "webauthn.create",
      } = {},
    ) {
      storedUserHandle = options?.user?.id || storedUserHandle;
      const effectiveRpId = rpId || options?.rp?.id || DEFAULT_EDGE_RP_ID;
      const rpIdHash = sha256Bytes(effectiveRpId);
      const flags = (up ? 0x01 : 0x00) | (uv ? 0x04 : 0x00) | 0x08 | 0x10 | 0x40;
      const authData = concatBytes(
        rpIdHash,
        new Uint8Array([flags]),
        uint32BE(counter),
        aaguid,
        uint16BE(credentialIdBytes.length),
        credentialIdBytes,
        cosePublicKey,
      );
      const attestationObject = isoCBOR.encode(
        new Map([
          ["fmt", "none"],
          ["attStmt", new Map()],
          ["authData", authData],
        ]),
      );
      const clientDataBytes = new TextEncoder().encode(
        JSON.stringify({
          type: clientDataTypeOverride,
          challenge: challengeOverride ?? options.challenge,
          origin,
          crossOrigin: false,
        }),
      );
      return {
        id: credentialId,
        rawId: credentialId,
        type: "public-key",
        authenticatorAttachment: "platform",
        response: {
          clientDataJSON: isoBase64URL.fromBuffer(clientDataBytes),
          attestationObject: isoBase64URL.fromBuffer(attestationObject),
          transports: ["internal", "hybrid"],
        },
        clientExtensionResults: {
          credProps: { rk: true },
          ...(prf ? { prf: { enabled: true } } : {}),
        },
      };
    },

    createAuthenticationResponse(
      options,
      {
        origin = DEFAULT_EDGE_ORIGIN,
        rpId,
        uv = true,
        up = true,
        nextCounter,
        tamperSignature = false,
        overrideCredentialId = null,
        prf = undefined,
        challengeOverride = null,
        clientDataTypeOverride = "webauthn.get",
      } = {},
    ) {
      if (typeof nextCounter === "number") {
        counter = nextCounter;
      } else {
        counter += 1;
      }
      const effectiveRpId = rpId || options?.rpId || DEFAULT_EDGE_RP_ID;
      const rpIdHash = sha256Bytes(effectiveRpId);
      const flags = (up ? 0x01 : 0x00) | (uv ? 0x04 : 0x00) | 0x08 | 0x10;
      const authData = concatBytes(rpIdHash, new Uint8Array([flags]), uint32BE(counter));
      const clientDataBytes = new TextEncoder().encode(
        JSON.stringify({
          type: clientDataTypeOverride,
          challenge: challengeOverride ?? options.challenge,
          origin,
          crossOrigin: false,
        }),
      );
      const sigBase = concatBytes(authData, sha256Bytes(clientDataBytes));
      const signature = new Uint8Array(crypto.sign("sha256", sigBase, privateKey));
      if (tamperSignature) {
        signature[signature.length - 1] ^= 0xff;
      }
      const usedId = overrideCredentialId || credentialId;

      const clientExtensionResults = {};
      const hasPrfInput = Boolean(options?.extensions?.prf?.eval?.first);
      if (prf !== false && (prf === true || hasPrfInput || prfOutputB64)) {
        const firstSalt = options?.extensions?.prf?.eval?.first;
        const secondSalt = options?.extensions?.prf?.eval?.second;
        const results = {
          first: prfOutputB64 || evalPrf(firstSalt),
        };
        if (secondSalt) {
          results.second = evalPrf(secondSalt);
        }
        clientExtensionResults.prf = {
          enabled: true,
          results,
        };
      }

      return {
        id: usedId,
        rawId: usedId,
        type: "public-key",
        authenticatorAttachment: "platform",
        response: {
          clientDataJSON: isoBase64URL.fromBuffer(clientDataBytes),
          authenticatorData: isoBase64URL.fromBuffer(authData),
          signature: isoBase64URL.fromBuffer(signature),
          userHandle: storedUserHandle || undefined,
        },
        clientExtensionResults,
      };
    },
  };
}

export function mergeCookies(...cookieStrings) {
  const jar = new Map();
  for (const raw of cookieStrings) {
    if (!raw || typeof raw !== "string") continue;
    for (const part of raw.split(";")) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const name = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim();
      if (/^(path|domain|expires|max-age|samesite|secure|httponly)$/i.test(name)) {
        continue;
      }
      jar.set(name, val);
    }
  }
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

function extractSetCookies(headers) {
  if (typeof headers.getSetCookie === "function") {
    return headers.getSetCookie();
  }
  const single = headers.get("set-cookie");
  return single ? [single] : [];
}

function cookiePairFromSetCookie(setCookieHeader) {
  if (!setCookieHeader) return "";
  return setCookieHeader.split(";")[0].trim();
}

function sha256HexSync(text) {
  return crypto.createHash("sha256").update(String(text), "utf8").digest("hex");
}

function readCookieValue(cookieHeader, name) {
  if (!cookieHeader || typeof cookieHeader !== "string") return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    if (part.slice(0, idx).trim() === name) {
      return part.slice(idx + 1).trim();
    }
  }
  return null;
}

export async function getSessionRowByCookie(db, cookieHeader) {
  const token = readCookieValue(cookieHeader, "lsl_session");
  if (!token) return null;
  const tokenHash = sha256HexSync(token);
  return db
    .prepare("SELECT id, user_id, token_hash, expires_at, created_at FROM sessions WHERE token_hash = ?")
    .bind(tokenHash)
    .first();
}

export async function expireStepUpGrants(db, { userId = null, scope = null } = {}) {
  if (!db.hasTable("step_up_grants")) {
    return { ok: false, reason: "step_up_grants table missing" };
  }
  const clauses = [];
  const params = [1];
  if (userId) {
    clauses.push("user_id = ?");
    params.push(userId);
  }
  if (scope) {
    clauses.push("scope = ?");
    params.push(scope);
  }
  const where = clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "";
  await db
    .prepare(`UPDATE step_up_grants SET expires_at = ?${where}`)
    .bind(...params)
    .run();
  return { ok: true };
}

export async function seedStepUpGrant(
  db,
  {
    id = crypto.randomUUID(),
    userId,
    sessionId,
    credentialId,
    scope = "vault_write",
    token = `lsl-seeded-grant-${crypto.randomUUID()}`,
    expiresAt = Date.now() + 120_000,
    consumedAt = null,
  },
) {
  if (!db.hasTable("step_up_grants")) {
    throw new assert.AssertionError({
      message: "Expected D1 table step_up_grants to exist before seeding grant",
    });
  }
  const grantHash = sha256HexSync(token);
  await db
    .prepare(
      "INSERT INTO step_up_grants (id, user_id, session_id, credential_id, scope, grant_hash, expires_at, consumed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id, userId, sessionId, credentialId, scope, grantHash, expiresAt, consumedAt)
    .run();
  return { id, token, grantHash, scope, expiresAt };
}

export function createEdgeHarness(options = {}) {
  harnessClientCounter += 1;
  const defaultClientIp = `harness-${harnessClientCounter}`;
  const edgeEnv = createEdgeEnv(options);
  const { env, ctx, db, siteAssets, assetHits, origin, rpId, flushWaitUntil } = edgeEnv;

  async function workerFetch(pathnameOrUrl, init = {}) {
    const worker = await loadEdgeWorker();
    const targetUrl = /^https?:\/\//i.test(String(pathnameOrUrl))
      ? String(pathnameOrUrl)
      : new URL(String(pathnameOrUrl), origin).href;
    const req = new Request(targetUrl, init);
    if (!req.headers.has("cf-connecting-ip")) {
      req.headers.set("cf-connecting-ip", defaultClientIp);
    }
    const response = await worker.fetch(req, env, ctx);
    await flushWaitUntil();
    return response;
  }

  async function requestRaw(pathnameOrUrl, { method = "GET", body, cookie, headers = {}, reqOrigin } = {}) {
    const reqHeaders = new Headers(headers);
    if (!reqHeaders.has("cf-connecting-ip")) {
      reqHeaders.set("cf-connecting-ip", defaultClientIp);
    }
    if (cookie) {
      reqHeaders.set("cookie", cookie);
    }
    if (reqOrigin) {
      reqHeaders.set("origin", reqOrigin);
    }
    let payload = body;
    if (
      body !== undefined &&
      body !== null &&
      typeof body === "object" &&
      !(body instanceof Uint8Array) &&
      !(body instanceof ArrayBuffer) &&
      !(body instanceof FormData)
    ) {
      if (!reqHeaders.has("content-type")) {
        reqHeaders.set("content-type", "application/json");
      }
      payload = JSON.stringify(body);
    }
    const response = await workerFetch(pathnameOrUrl, {
      method,
      headers: reqHeaders,
      body: payload,
    });
    const bytes = new Uint8Array(await response.arrayBuffer());
    const text = new TextDecoder().decode(bytes);
    const setCookies = extractSetCookies(response.headers);
    const cookieHeader = mergeCookies(...setCookies.map(cookiePairFromSetCookie));
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return {
      response,
      status: response.status,
      headers: response.headers,
      bytes,
      text,
      json,
      setCookies,
      cookieHeader,
    };
  }

  async function requestJson(pathnameOrUrl, opts = {}) {
    return requestRaw(pathnameOrUrl, opts);
  }

  async function requestText(pathnameOrUrl, opts = {}) {
    return requestRaw(pathnameOrUrl, opts);
  }

  async function registerPasskeyUser({
    handle,
    displayName,
    email = "",
    emailVerificationToken = "",
    uv = true,
    prf = false,
    authenticator = createVirtualAuthenticator(),
    reqOrigin = origin,
  } = {}) {
    let resolvedEmailToken =
      typeof emailVerificationToken === "string" ? emailVerificationToken.trim() : "";
    const trimmedEmail = typeof email === "string" ? email.trim() : "";
    if (trimmedEmail && !resolvedEmailToken) {
      const emStart = await requestJson("/api/auth/email/register/start", {
        method: "POST",
        body: { handle, email: trimmedEmail },
        reqOrigin,
      });
      assert.equal(
        emStart.status,
        200,
        `email/register/start failed (${emStart.status}): ${emStart.text}`,
      );
      assert.ok(
        emStart.json?.devCode,
        `email/register/start missing devCode: ${emStart.text}`,
      );
      const emVer = await requestJson("/api/auth/email/register/verify", {
        method: "POST",
        body: { handle, email: trimmedEmail, code: emStart.json.devCode },
        reqOrigin,
      });
      assert.equal(
        emVer.status,
        200,
        `email/register/verify failed (${emVer.status}): ${emVer.text}`,
      );
      resolvedEmailToken =
        typeof emVer.json?.emailVerificationToken === "string"
          ? emVer.json.emailVerificationToken.trim()
          : "";
      assert.ok(
        resolvedEmailToken,
        `email/register/verify missing emailVerificationToken: ${emVer.text}`,
      );
    }
    const optBody = { handle, displayName: displayName || handle };
    if (resolvedEmailToken) {
      optBody.emailVerificationToken = resolvedEmailToken;
    }
    const optRes = await requestJson("/api/auth/register/options", {
      method: "POST",
      body: optBody,
      reqOrigin,
    });
    assert.equal(
      optRes.status,
      200,
      `register/options failed (${optRes.status}): ${optRes.text}`,
    );
    assert.ok(optRes.json?.options, "register/options missing options");

    const regResponse = authenticator.createRegistrationResponse(optRes.json.options, {
      origin: reqOrigin,
      rpId,
      uv,
      prf,
    });
    const verifyRes = await requestJson("/api/auth/register/verify", {
      method: "POST",
      body: {
        challengeId: optRes.json.challengeId,
        response: regResponse,
      },
      reqOrigin,
    });
    assert.equal(
      verifyRes.status,
      200,
      `register/verify failed (${verifyRes.status}): ${verifyRes.text}`,
    );
    const cookie = verifyRes.cookieHeader;
    assert.ok(cookie.includes("lsl_session="), "Expected lsl_session cookie on register/verify");
    return {
      user: verifyRes.json.user,
      credentialId: verifyRes.json.credentialId || authenticator.credentialId,
      cookie,
      setCookies: verifyRes.setCookies,
      authenticator,
      response: verifyRes.response,
      json: verifyRes.json,
    };
  }

  async function loginPasskeyUser({
    authenticator,
    uv = true,
    prf = false,
    nextCounter,
    reqOrigin = origin,
  } = {}) {
    const optRes = await requestJson("/api/auth/login/options", {
      method: "POST",
      body: {},
      reqOrigin,
    });
    assert.equal(optRes.status, 200, `login/options failed (${optRes.status}): ${optRes.text}`);
    const assertion = authenticator.createAuthenticationResponse(optRes.json.options, {
      origin: reqOrigin,
      rpId,
      uv,
      prf,
      nextCounter,
    });
    const verifyRes = await requestJson("/api/auth/login/verify", {
      method: "POST",
      body: {
        challengeId: optRes.json.challengeId,
        response: assertion,
      },
      reqOrigin,
    });
    return {
      status: verifyRes.status,
      ok: verifyRes.status === 200,
      user: verifyRes.json?.user || null,
      credentialId: verifyRes.json?.credentialId || authenticator.credentialId,
      cookie: verifyRes.cookieHeader,
      setCookies: verifyRes.setCookies,
      response: verifyRes.response,
      json: verifyRes.json,
    };
  }

  async function performStepUp({
    cookie,
    authenticator,
    scope = "vault_write",
    uv = true,
    prf = undefined,
    nextCounter,
    reqOrigin = origin,
    overrideRpId = rpId,
    challengeOverride = null,
    tamperSignature = false,
    overrideCredentialId = null,
  } = {}) {
    const optionsRes = await requestJson("/api/auth/step-up/options", {
      method: "POST",
      cookie,
      body: { scope },
      reqOrigin,
    });
    if (optionsRes.status !== 200 || !optionsRes.json?.options) {
      return {
        ok: false,
        status: optionsRes.status,
        optionsRes,
        verifyRes: null,
        json: optionsRes.json,
        grantToken: null,
        grantCookie: "",
        combinedCookie: cookie || "",
        grantHeaders: {},
        prfResults: null,
      };
    }

    const assertion = authenticator.createAuthenticationResponse(optionsRes.json.options, {
      origin: reqOrigin,
      rpId: overrideRpId,
      uv,
      prf,
      nextCounter,
      challengeOverride,
      tamperSignature,
      overrideCredentialId,
    });
    const verifyRes = await requestJson("/api/auth/step-up/verify", {
      method: "POST",
      cookie,
      body: {
        challengeId: optionsRes.json.challengeId,
        scope,
        response: assertion,
      },
      reqOrigin,
    });

    const grantToken =
      verifyRes.json?.grantToken ||
      verifyRes.headers.get("x-lsl-stepup") ||
      null;
    const grantCookie = verifyRes.cookieHeader || "";
    const combinedCookie = mergeCookies(cookie, grantCookie);
    const grantHeaders = grantToken ? { "X-LSL-StepUp": grantToken } : {};

    return {
      ok: verifyRes.status === 200,
      status: verifyRes.status,
      optionsRes,
      verifyRes,
      json: verifyRes.json,
      grantToken,
      grantCookie,
      combinedCookie,
      grantHeaders,
      prfResults: assertion.clientExtensionResults?.prf?.results || null,
    };
  }

  async function createPublishedSite({
    cookie,
    slug,
    title,
    worldTemplate = "blog-wiki",
    lslSource,
    published = true,
    state,
  } = {}) {
    const body = {
      slug,
      world_template: worldTemplate,
      published,
    };
    if (title !== undefined) body.title = title;
    if (lslSource !== undefined) body.lsl_source = lslSource;
    if (state !== undefined) body.state = state;

    const res = await requestJson("/api/sites", {
      method: "POST",
      cookie,
      body,
    });
    assert.ok(
      res.status === 200 || res.status === 201,
      `Expected POST /api/sites to succeed, got ${res.status}: ${res.text}`,
    );
    assert.ok(res.json?.site, "Expected site object in POST /api/sites response");
    return res.json.site;
  }

  return {
    env,
    ctx,
    db,
    siteAssets,
    assetHits,
    origin,
    rpId,
    defaultClientIp,
    flushWaitUntil,
    fetch: workerFetch,
    requestRaw,
    requestJson,
    requestText,
    callJson: requestJson,
    callRaw: requestRaw,
    registerPasskeyUser,
    loginPasskeyUser,
    registerUser: registerPasskeyUser,
    loginUser: loginPasskeyUser,
    performStepUp,
    mintStepUp: performStepUp,
    createPublishedSite,
    mergeCookies,
    getSessionRowByCookie: (cookie) => getSessionRowByCookie(db, cookie),
    expireStepUpGrants: (filter) => expireStepUpGrants(db, filter),
    seedStepUpGrant: (spec) => seedStepUpGrant(db, spec),
    close: () => db.close(),
  };
}

export const createEdgeContext = createEdgeHarness;

function isExecutableFile(filePath) {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return false;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function listPlaywrightBrowserCandidates() {
  const candidates = [];
  const pwRoots = [];
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) {
    pwRoots.push(process.env.PLAYWRIGHT_BROWSERS_PATH);
  }
  const homeDir = os.homedir();
  pwRoots.push(path.join(homeDir, "Library", "Caches", "ms-playwright"));
  pwRoots.push(path.join(homeDir, ".cache", "ms-playwright"));

  for (const root of pwRoots) {
    if (!fs.existsSync(root)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory());
    } catch {
      continue;
    }
    const headlessDirs = entries
      .map((d) => d.name)
      .filter((n) => n.startsWith("chromium_headless_shell-"))
      .sort()
      .reverse();
    for (const dirName of headlessDirs) {
      const sub = path.join(root, dirName);
      candidates.push(
        path.join(sub, "chrome-headless-shell-mac-arm64", "chrome-headless-shell"),
        path.join(sub, "chrome-headless-shell-mac-x64", "chrome-headless-shell"),
        path.join(sub, "chrome-headless-shell-linux", "chrome-headless-shell"),
        path.join(sub, "chrome-headless-shell-linux64", "chrome-headless-shell"),
        path.join(sub, "chrome-linux", "headless_shell"),
      );
    }

    const chromiumDirs = entries
      .map((d) => d.name)
      .filter((n) => n.startsWith("chromium-"))
      .sort()
      .reverse();
    for (const dirName of chromiumDirs) {
      const sub = path.join(root, dirName);
      candidates.push(
        path.join(sub, "chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
        path.join(sub, "chrome-mac-x64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
        path.join(sub, "chrome-linux", "chrome"),
        path.join(sub, "chrome-linux64", "chrome"),
      );
    }
  }
  return candidates;
}

export function findChromeExecutable() {
  const candidates = [];
  if (process.env.CHROME_PATH) {
    candidates.push(process.env.CHROME_PATH);
  }
  candidates.push(...listPlaywrightBrowserCandidates());

  const pathDirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const bin of ["chrome-headless-shell", "google-chrome", "chromium", "chromium-browser", "chrome"]) {
    for (const dir of pathDirs) {
      candidates.push(path.join(dir, bin));
    }
  }

  candidates.push(
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  );

  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

export async function withSsrBrowserServer(harnessOrEnv, fn) {
  const worker = await loadEdgeWorker();
  const env = harnessOrEnv?.env || harnessOrEnv;
  const flush = typeof harnessOrEnv?.flushWaitUntil === "function" ? harnessOrEnv.flushWaitUntil : async () => {};
  const ctx = harnessOrEnv?.ctx || {
    waitUntil() {},
    passThroughOnException() {},
  };

  const server = http.createServer(async (req, res) => {
    try {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 80;
      const baseOrigin = `http://127.0.0.1:${port}`;
      const fullUrl = new URL(req.url || "/", baseOrigin).href;
      const method = (req.method || "GET").toUpperCase();

      const chunks = [];
      if (method !== "GET" && method !== "HEAD") {
        for await (const chunk of req) {
          chunks.push(chunk);
        }
      }
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (v === undefined) continue;
        if (Array.isArray(v)) {
          for (const item of v) headers.append(k, item);
        } else {
          headers.set(k, v);
        }
      }
      if (harnessOrEnv?.defaultClientIp && !headers.has("cf-connecting-ip")) {
        headers.set("cf-connecting-ip", harnessOrEnv.defaultClientIp);
      }

      const webReq = new Request(fullUrl, {
        method,
        headers,
        body: chunks.length > 0 ? Buffer.concat(chunks) : undefined,
      });
      const webRes = await worker.fetch(webReq, env, ctx);
      await flush();

      const outHeaders = {};
      const setCookies = extractSetCookies(webRes.headers);
      webRes.headers.forEach((value, key) => {
        if (key.toLowerCase() === "set-cookie") return;
        outHeaders[key] = value;
      });
      if (setCookies.length > 0) {
        outHeaders["set-cookie"] = setCookies;
      }

      const bodyBuf = Buffer.from(await webRes.arrayBuffer());
      res.writeHead(webRes.status, outHeaders);
      res.end(bodyBuf);
    } catch (err) {
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      res.end(String(err?.stack || err?.message || err));
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    return await fn({ baseUrl, port: addr.port, server });
  } finally {
    await new Promise((resolve) => server.close(() => resolve()));
  }
}

class CdpSession {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.eventListeners = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve(), { once: true });
      this.ws.addEventListener("error", (ev) => reject(new Error(`CDP WebSocket error: ${ev?.message || "failed"}`)), {
        once: true,
      });
    });

    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(typeof ev.data === "string" ? ev.data : new TextDecoder().decode(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) {
          entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message || JSON.stringify(msg.error)}`));
        } else {
          entry.resolve(msg.result);
        }
        return;
      }
      if (msg.method) {
        const listeners = this.eventListeners.get(msg.method) || [];
        for (const fn of listeners) {
          fn(msg.params, msg.sessionId);
        }
      }
    });
  }

  on(method, fn) {
    if (!this.eventListeners.has(method)) {
      this.eventListeners.set(method, []);
    }
    this.eventListeners.get(method).push(fn);
  }

  off(method, fn) {
    const listeners = this.eventListeners.get(method);
    if (!listeners) return;
    const next = listeners.filter((item) => item !== fn);
    if (next.length === 0) {
      this.eventListeners.delete(method);
    } else {
      this.eventListeners.set(method, next);
    }
  }

  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId++;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { method, resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }

  close() {
    for (const entry of this.pending.values()) {
      entry.reject(new Error("CDP connection closed"));
    }
    this.pending.clear();
    this.eventListeners.clear();
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      try {
        this.ws.close();
      } catch {
        // ignore WebSocket close failures during teardown
      }
    }
  }
}

async function waitForDevToolsWsUrl(chromeProc, userDataDir, timeoutMs = 10_000) {
  const portFile = path.join(userDataDir, "DevToolsActivePort");
  let stderrBuf = "";
  let spawnErr = null;
  const onStderr = (chunk) => {
    stderrBuf += chunk.toString("utf8");
  };
  const onError = (err) => {
    spawnErr = err;
  };
  chromeProc.stderr?.on("data", onStderr);
  chromeProc.once("error", onError);

  try {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (spawnErr) {
        throw new Error(`Failed to launch Chrome: ${spawnErr.message}`);
      }
      if (chromeProc.exitCode !== null || chromeProc.signalCode !== null) {
        throw new Error(
          `Chrome exited prematurely (code=${chromeProc.exitCode}, signal=${chromeProc.signalCode}): ${stderrBuf}`,
        );
      }
      const match = stderrBuf.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[^\s]+)/);
      if (match) {
        return match[1];
      }
      if (fs.existsSync(portFile)) {
        const lines = fs.readFileSync(portFile, "utf8").split(/\r?\n/).filter(Boolean);
        if (lines.length >= 2) {
          return `ws://127.0.0.1:${lines[0].trim()}${lines[1].trim()}`;
        }
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    throw new Error(`Timed out waiting for Chrome DevTools WS URL. stderr: ${stderrBuf}`);
  } finally {
    chromeProc.stderr?.off("data", onStderr);
    chromeProc.off("error", onError);
  }
}

export async function withSsrBrowserPage(harnessOrEnv, options, fn) {
  const opts = typeof options === "function" ? {} : options || {};
  const callback = typeof options === "function" ? options : fn;
  const width = opts.width ?? 1280;
  const height = opts.height ?? 800;

  const chromeBin = findChromeExecutable();
  assert.ok(chromeBin, "Headless Chrome executable not found (set CHROME_PATH or install Google Chrome)");

  return withSsrBrowserServer(harnessOrEnv, async ({ baseUrl }) => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lsl-e2e-chrome-"));
    const chromeArgs = [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      `--window-size=${width},${height}`,
      "about:blank",
    ];
    if (process.platform === "linux" || process.env.CI) {
      chromeArgs.push("--no-sandbox");
    }

    let chromeProc = null;
    let cdp = null;

    try {
      chromeProc = spawn(chromeBin, chromeArgs, {
        stdio: ["ignore", "pipe", "pipe"],
      });
      const wsUrl = await waitForDevToolsWsUrl(chromeProc, userDataDir);
      cdp = new CdpSession(wsUrl);
      await cdp.connect();

      const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });

      const consoleErrors = [];
      const pageErrors = [];
      const failedRequests = [];
      const responseHeadersByUrl = new Map();

      cdp.on("Runtime.exceptionThrown", (params, sid) => {
        if (sid !== sessionId) return;
        const details = params?.exceptionDetails;
        pageErrors.push(details?.exception?.description || details?.text || "Runtime exception");
      });
      cdp.on("Runtime.consoleAPICalled", (params, sid) => {
        if (sid !== sessionId) return;
        if (params?.type === "error") {
          const text = (params.args || []).map((a) => a.value ?? a.description ?? "").join(" ");
          consoleErrors.push(text);
        }
      });
      cdp.on("Log.entryAdded", (params, sid) => {
        if (sid !== sessionId) return;
        const entry = params?.entry;
        if (entry?.level === "error") {
          consoleErrors.push(`[${entry.source}] ${entry.text}`);
        }
      });
      cdp.on("Network.responseReceived", (params, sid) => {
        if (sid !== sessionId) return;
        if (params?.response?.url) {
          responseHeadersByUrl.set(params.response.url, {
            status: params.response.status,
            headers: params.response.headers || {},
          });
        }
      });
      cdp.on("Network.loadingFailed", (params, sid) => {
        if (sid !== sessionId) return;
        failedRequests.push(params?.errorText || "Network loading failed");
      });

      await cdp.send("Page.enable", {}, sessionId);
      await cdp.send("Runtime.enable", {}, sessionId);
      await cdp.send("Log.enable", {}, sessionId);
      await cdp.send("Network.enable", {}, sessionId);
      await cdp.send(
        "Emulation.setDeviceMetricsOverride",
        {
          width,
          height,
          deviceScaleFactor: 1,
          mobile: width <= 600,
        },
        sessionId,
      );

      async function evaluate(expressionOrFn, ...args) {
        const expr =
          typeof expressionOrFn === "function"
            ? `(${expressionOrFn.toString()})(...${JSON.stringify(args)})`
            : String(expressionOrFn);
        const res = await cdp.send(
          "Runtime.evaluate",
          {
            expression: expr,
            awaitPromise: true,
            returnByValue: true,
          },
          sessionId,
        );
        if (res.exceptionDetails) {
          const msg =
            res.exceptionDetails.exception?.description ||
            res.exceptionDetails.text ||
            "Evaluate failed";
          throw new Error(msg);
        }
        return res.result?.value;
      }

      async function waitFor(predicateFn, opts = {}) {
        const timeoutMs = opts.timeoutMs ?? 8000;
        const intervalMs = opts.intervalMs ?? 40;
        const label = opts.label || "condition";
        const args = Array.isArray(opts.args) ? opts.args : [];
        const deadline = Date.now() + timeoutMs;
        let lastError = null;
        while (Date.now() <= deadline) {
          try {
            const val = await evaluate(predicateFn, ...args);
            if (val) return val;
          } catch (err) {
            lastError = err;
          }
          await new Promise((r) => setTimeout(r, intervalMs));
        }
        throw new assert.AssertionError({
          message: `Timed out waiting for ${label} after ${timeoutMs}ms${lastError ? ` (last error: ${lastError.message})` : ""}`,
        });
      }

      async function goto(pathnameOrUrl, opts = {}) {
        const target = /^https?:\/\//i.test(pathnameOrUrl)
          ? pathnameOrUrl
          : new URL(pathnameOrUrl, baseUrl).href;
        const timeoutMs = opts.timeoutMs ?? 12000;
        const waitForApp = opts.waitForApp ?? true;
        let handler;
        let timer;
        const loadPromise = new Promise((resolve) => {
          handler = (_params, sid) => {
            if (sid === sessionId) {
              resolve();
            }
          };
          cdp.on("Page.loadEventFired", handler);
          timer = setTimeout(resolve, 4000);
        });
        try {
          await cdp.send("Page.navigate", { url: target }, sessionId);
          await loadPromise;
        } finally {
          clearTimeout(timer);
          if (handler) {
            cdp.off("Page.loadEventFired", handler);
          }
        }
        await waitFor(
          () => typeof document !== "undefined" && document.readyState === "complete",
          { timeoutMs, label: `document.readyState === complete (${pathnameOrUrl})` },
        );
        const isSpa =
          waitForApp &&
          (await evaluate(() => Boolean(window.lslApp || document.querySelector("#mode-pager"))));
        if (isSpa) {
          await waitFor(
            () => {
              const app = window.lslApp;
              if (!app?.getScene?.()?.room?.id) return false;
              if (typeof app.isBootReady === "function" && !app.isBootReady()) return false;
              const mode = app.getMode?.();
              if (mode !== "browse" && mode !== "adventure" && mode !== "wizard") return false;
              const paneSel =
                mode === "browse"
                  ? "#browse-view"
                  : mode === "wizard"
                    ? "#wizard-view"
                    : "#adventure-view";
              const pane = document.querySelector(paneSel);
              if (pane && (pane.inert || pane.hasAttribute("inert"))) return false;
              const pager = document.querySelector("#mode-pager");
              if (pager && pager.clientWidth > 0 && pager.scrollWidth > pager.clientWidth + 4) {
                const idx = ["browse", "adventure", "wizard"].indexOf(mode);
                if (idx >= 0 && Math.abs(pager.scrollLeft - idx * pager.clientWidth) > 2) {
                  return false;
                }
              }
              return true;
            },
            { timeoutMs, label: `lslApp boot (${pathnameOrUrl})` },
          );
          await evaluate(
            () =>
              new Promise((resolve) => {
                if (typeof requestAnimationFrame === "function") {
                  requestAnimationFrame(() => requestAnimationFrame(resolve));
                } else {
                  resolve();
                }
              }),
          );
        } else {
          await new Promise((r) => setTimeout(r, 80));
        }
        return evaluate(() => window.location.href);
      }

      const page = {
        baseUrl,
        goto,
        waitFor,
        evaluate,
        consoleErrors,
        pageErrors,
        failedRequests,
        responseHeadersByUrl,
        async setViewport(nextW, nextH) {
          await cdp.send(
            "Emulation.setDeviceMetricsOverride",
            {
              width: nextW,
              height: nextH,
              deviceScaleFactor: 1,
              mobile: nextW <= 600,
            },
            sessionId,
          );
        },
      };

      return await callback(page);
    } finally {
      if (cdp) {
        cdp.close();
      }
      if (chromeProc) {
        chromeProc.stdout?.destroy();
        chromeProc.stderr?.destroy();
        if (chromeProc.exitCode === null && chromeProc.signalCode === null) {
          try {
            chromeProc.kill("SIGTERM");
          } catch {
            // ignore kill error if process already exited
          }
          await new Promise((resolve) => {
            if (chromeProc.exitCode !== null || chromeProc.signalCode !== null) {
              resolve();
              return;
            }
            const t = setTimeout(() => {
              if (chromeProc.exitCode === null && chromeProc.signalCode === null) {
                try {
                  chromeProc.kill("SIGKILL");
                } catch {
                  // ignore kill error
                }
              }
              setTimeout(resolve, 100);
            }, 1500);
            chromeProc.once("exit", () => {
              clearTimeout(t);
              resolve();
            });
          });
        }
      }
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      } catch {
        // ignore temp dir cleanup failure
      }
    }
  });
}

export async function dryRunSmoke() {
  const schemaFound = fs.existsSync(EDGE_SCHEMA_PATH);
  const workerFound = fs.existsSync(EDGE_WORKER_PATH);
  const pkgFound = fs.existsSync(EDGE_PKG_PATH);
  if (!schemaFound || !workerFound || !pkgFound) {
    throw new Error("Missing Cloudflare Edge Worker files under adapters/edge/cloudflare/");
  }

  const db = createD1Shim();
  let sqliteD1Ok = false;
  try {
    sqliteD1Ok = db.hasTable("users") && db.hasTable("sites");
  } finally {
    db.close();
  }
  if (!sqliteD1Ok) {
    throw new Error("D1 shim schema smoke check failed");
  }

  const r2 = createR2Shim();
  await r2.put("smoke/test.txt", "hello-r2", {
    httpMetadata: { contentType: "text/plain" },
  });
  const got = await r2.get("smoke/test.txt");
  const head = await r2.head("smoke/test.txt");
  const listed = await r2.list({ prefix: "smoke/" });
  await r2.delete("smoke/test.txt");
  const r2ShimOk =
    Boolean(got) &&
    (await got.text()) === "hello-r2" &&
    head?.size === 8 &&
    listed.objects.length === 1 &&
    r2.size() === 0;
  if (!r2ShimOk) {
    throw new Error("R2 shim smoke check failed");
  }

  const helpers = getWebAuthnHelpers();
  const webauthnHelpersOk =
    typeof helpers?.isoBase64URL?.fromBuffer === "function" &&
    typeof helpers?.isoCBOR?.encode === "function";
  if (!webauthnHelpersOk) {
    throw new Error("@simplewebauthn/server/helpers smoke check failed");
  }

  const beforeFetch = globalThis.fetch;
  let caught = false;
  try {
    await withMockedFetch(async () => ({ status: 200, json: { ok: true } }), async () => {
      throw new Error("intentional-restore-probe");
    });
  } catch (err) {
    caught = err?.message === "intentional-restore-probe";
  }
  const fetchRestoreOk = caught && globalThis.fetch === beforeFetch;
  if (!fetchRestoreOk) {
    throw new Error("withMockedFetch did not restore globalThis.fetch after throw");
  }

  return {
    schemaFound,
    workerFound,
    sqliteD1Ok,
    r2ShimOk,
    webauthnHelpersOk,
    fetchRestoreOk,
  };
}
