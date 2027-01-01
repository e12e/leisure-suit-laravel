/**
 * Leisure Suit Laravel Service Worker (v5 PWA Offline Cache + Background Sync).
 * Uses strictly relative asset paths resolved against self.location so both
 * root Edge origins and GitHub Pages subpath origins cache identically.
 */

const SHELL_CACHE = "lsl-shell-v35";
const PAGES_CACHE = "lsl-pages-v35";
const VALID_CACHES = new Set([SHELL_CACHE, PAGES_CACHE]);

const PRECACHE_MANIFEST_PATH = "./sw-precache-manifest.json";

const PRECACHE_REL_PATHS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./app.js",
  "./js-entry.js",
  "./theme-init.js",
  "./assets/music/concorde-first-class.mod",
  "./assets/music/pina-colada-cove.mod",
  "./assets/music/mach2-midnight.mod",
];

function resolveRelativeUrl(relPath) {
  return new URL(relPath, self.location.href).href;
}

async function collectPrecacheRelPaths() {
  const merged = new Set(PRECACHE_REL_PATHS);
  try {
    const manifestResp = await fetch(resolveRelativeUrl(PRECACHE_MANIFEST_PATH), { cache: "no-cache" });
    if (manifestResp && manifestResp.status === 200) {
      const data = await manifestResp.json();
      if (Array.isArray(data?.files)) {
        for (const rel of data.files) {
          if (typeof rel === "string" && rel.startsWith("./") && !rel.includes("..")) {
            merged.add(rel);
          }
        }
      }
    }
  } catch {
    // Manifest missing or offline; fall back to static list.
  }
  return Array.from(merged);
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(async (cache) => {
      const relPaths = await collectPrecacheRelPaths();
      const batchSize = 8;
      for (let i = 0; i < relPaths.length; i += batchSize) {
        const batch = relPaths.slice(i, i + batchSize);
        await Promise.allSettled(
          batch.map(async (rel) => {
            const abs = resolveRelativeUrl(rel);
            try {
              const resp = await fetch(abs, { cache: "no-cache" });
              if (resp && resp.status === 200 && resp.type === "basic") {
                await cache.put(abs, resp);
              }
            } catch {
              // Skip unavailable optional runtime assets during offline install
            }
          }),
        );
      }
    }).then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.map((key) => (VALID_CACHES.has(key) ? Promise.resolve() : caches.delete(key))),
      ),
    ).then(() => self.clients.claim()),
  );
});

async function safeCachePut(cache, request, resp) {
  if (!resp || resp.status !== 200 || resp.type !== "basic") {
    return;
  }
  try {
    await cache.put(request, resp.clone());
  } catch {
    // Ignore CacheStorage quota or opaque response errors
  }
}

async function handleNetworkFirst(request, fallbackRelativePath = "./index.html") {
  const cache = await caches.open(PAGES_CACHE);
  try {
    const resp = await fetch(request);
    await safeCachePut(cache, request, resp);
    return resp;
  } catch {
    const cached = (await cache.match(request)) || (await caches.match(request));
    if (cached) {
      return cached;
    }
    if (fallbackRelativePath) {
      const shell = await caches.match(resolveRelativeUrl(fallbackRelativePath));
      if (shell) {
        return shell;
      }
    }
    return Response.error();
  }
}

async function handleStaleWhileRevalidate(request) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(request);
  const fetchPromise = fetch(request)
    .then(async (resp) => {
      await safeCachePut(cache, request, resp);
      return resp;
    })
    .catch(() => null);

  if (cached) {
    return cached;
  }
  const networkResp = await fetchPromise;
  return networkResp || Response.error();
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (!request || request.method !== "GET") {
    return;
  }
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }
  // Never cache credentials, auth challenges, session status, or bearer MCP endpoints
  if (url.pathname.includes("/api/auth/") || url.pathname.includes("/api/mcp/")) {
    return;
  }
  if (url.pathname.includes("/api/sites/public/")) {
    event.respondWith(handleNetworkFirst(request, ""));
    return;
  }
  if (url.pathname.includes("/api/")) {
    return;
  }
  // Cache heavy optional TTS weights/WASM, posters, and catalog thumbnails lazily on first fetch.
  if (/(?:^|\/)assets\/(?:tts|posters|nsfw\/img)\//.test(url.pathname)) {
    event.respondWith(handleStaleWhileRevalidate(request));
    return;
  }
  const lastSegment = url.pathname.split("/").pop() || "";
  const isCodeOrManifest =
    lastSegment.endsWith(".js") ||
    lastSegment.endsWith(".mjs") ||
    lastSegment.endsWith(".css") ||
    lastSegment.endsWith(".json");
  if (
    request.mode === "navigate" ||
    url.pathname.includes("/u/") ||
    isCodeOrManifest
  ) {
    const isIndexFallback = request.mode === "navigate" && !url.pathname.includes("/u/");
    event.respondWith(handleNetworkFirst(request, isIndexFallback ? "./index.html" : ""));
    return;
  }
  event.respondWith(handleStaleWhileRevalidate(request));
});

self.addEventListener("sync", (event) => {
  if (event.tag !== "lsl-sync-outbox") {
    return;
  }
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        client.postMessage({ type: "lsl:sync-now" });
      }
    }),
  );
});
