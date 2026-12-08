/**
 * Leisure Suit Laravel Service Worker (v5 PWA Offline Cache + Background Sync).
 * Uses strictly relative asset paths resolved against self.location so both
 * root Edge origins and GitHub Pages subpath origins cache identically.
 */

const SHELL_CACHE = "lsl-shell-v15";
const PAGES_CACHE = "lsl-pages-v15";
const VALID_CACHES = new Set([SHELL_CACHE, PAGES_CACHE]);

const PRECACHE_REL_PATHS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./style.css",
  "./styles/tokens.css",
  "./styles/stage.css",
  "./styles/modes.css",
  "./styles/audio-tracker.css",
  "./styles/computer.css",
  "./app.js",
  "./theme-init.js",
  "./js-entry.js",
  "./storage.js",
  "./transport.js",
  "./sync.js",
  "./pwa.js",
  "./auth.js",
  "./auth/webauthn.js",
  "./auth/publish.js",
  "./auth/mcp-tokens.js",
  "./modes.js",
  "./modes/markdown.js",
  "./modes/helpers.js",
  "./modes/browse.js",
  "./modes/wizard.js",
  "./verbs.js",
  "./reader-modal.js",
  "./computer-ui.js",
  "./chat-companion.js",
  "./admin-observability.js",
  "./map.js",
  "./visuals.js",
  "./stage.js",
  "./stage/assets.js",
  "./stage/sprite.js",
  "./stage/particles.js",
  "./stage/renderer.js",
  "./speech.js",
  "./media-capture.js",
  "./audio-quick.js",
  "./rss-client.js",
  "./voice.js",
  "./earcons.js",
  "./tracker.js",
  "./mod-parser.js",
  "./mod-browser.js",
  "./pub-audio.js",
  "./assets/manifest.json",
  "./assets/voice/voice-manifest.json",
  "./assets/leftys-theme.mod",
  "./assets/pwa-icon.svg",
  "./assets/pwa-icon-192.png",
  "./assets/pwa-icon-512.png",
  "./assets/memo-sprite.svg",
  "./assets/starters/studio-desk.webp",
  "./assets/starters/editorial-table.webp",
  "./assets/starters/craft-workshop.webp",
  "./assets/starters/minimal-office.webp",
  "./assets/posters/thinking-machines-1.webp",
  "./assets/posters/thinking-machines-2.webp",
  "./assets/posters/thinking-machines-3.webp",
  "./assets/posters/lotus-notes-ad.webp",
  "./assets/posters/powerbuilder-sign.webp",
  "./assets/posters/powerbuilder-sign-back.webp",
  "./assets/posters/os2-warp-ad.webp",
  "./assets/posters/os2-neon-billboard.webp",
  "./assets/posters/flopperus-sign.webp",
  "./assets/flopperus-plate.webp",
  "./assets/flopperus-noir-plate.webp",
  "./assets/flopperus.svg",
];

function resolveRelativeUrl(relPath) {
  return new URL(relPath, self.location.href).href;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(async (cache) => {
      await Promise.allSettled(
        PRECACHE_REL_PATHS.map(async (rel) => {
          const abs = resolveRelativeUrl(rel);
          try {
            const resp = await fetch(abs, { cache: "no-cache" });
            if (resp && resp.ok) {
              await cache.put(abs, resp);
            }
          } catch {
            // Skip unavailable optional runtime assets during offline install
          }
        }),
      );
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

async function handleNetworkFirst(request, fallbackRelativePath = "./index.html") {
  const cache = await caches.open(PAGES_CACHE);
  try {
    const resp = await fetch(request);
    if (resp && resp.ok && resp.type === "basic") {
      await cache.put(request, resp.clone());
    }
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
      if (resp && resp.ok && resp.type === "basic") {
        await cache.put(request, resp.clone());
      }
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
