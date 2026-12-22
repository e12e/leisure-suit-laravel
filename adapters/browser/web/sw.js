/**
 * Leisure Suit Laravel Service Worker (v5 PWA Offline Cache + Background Sync).
 * Uses strictly relative asset paths resolved against self.location so both
 * root Edge origins and GitHub Pages subpath origins cache identically.
 */

const SHELL_CACHE = "lsl-shell-v27";
const PAGES_CACHE = "lsl-pages-v27";
const VALID_CACHES = new Set([SHELL_CACHE, PAGES_CACHE]);

const PRECACHE_MANIFEST_PATH = "./sw-precache-manifest.json";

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
  "./styles/web-archetypes.css",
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
  "./auth/vault.js",
  "./auth/mcp-tokens.js",
  "./modes.js",
  "./modes/markdown.js",
  "./modes/helpers.js",
  "./modes/browse.js",
  "./modes/wizard.js",
  "./modes/lsl-editor.js",
  "./verbs.js",
  "./compose-modal.js",
  "./search-modal.js",
  "./reader-modal.js",
  "./static-bundle.js",
  "./computer-ui.js",
  "./chat-companion.js",
  "./ai-intent.js",
  "./ai-worker.js",
  "./admin-observability.js",
  "./map.js",
  "./visuals.js",
  "./stage.js",
  "./stage/assets.js",
  "./stage/sprite.js",
  "./stage/particles.js",
  "./stage/renderer.js",
  "./speech.js",
  "./tts-engine.js",
  "./media-capture.js",
  "./audio-quick.js",
  "./rss-client.js",
  "./tracker.js",
  "./mod-parser.js",
  "./mod-browser.js",
  "./pub-audio.js",
  "./pub-wiki.js",
  "./vote-board.js",
  "./assets/manifest.json",
  "./assets/tts/paradee.mjs",
  "./assets/tts/paradee-worker.mjs",
  "./assets/tts/player.mjs",
  "./assets/tts/player-worklet.js",
  "./assets/tts/engine/pdn.mjs",
  "./assets/tts/engine/pdn.wasm",
  "./assets/tts/engine/pdn_r.wasm",
  "./assets/tts/frontend/espeak_chain.mjs",
  "./assets/tts/frontend/misaki.js",
  "./assets/tts/frontend/misaki_lite.mjs",
  "./assets/tts/frontend/plx2.mjs",
  "./assets/tts/frontend/plx2_nn.wasm",
  "./assets/tts/frontend/tokenizer.mjs",
  "./assets/tts/frontend/tokenizer.json",
  "./assets/tts/frontend/us.plx2",
  "./assets/tts/weights/v3.pdn",
  "./assets/leftys-theme.mod",
  "./assets/pwa-icon.svg",
  "./assets/pwa-icon-192.png",
  "./assets/pwa-icon-512.png",
  "./assets/memo-sprite.svg",
  "./assets/larry-sheet.png",
  "./assets/larry-noir-sheet.png",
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
  "./assets/posters/flopperus-sign-noir.webp",
  "./assets/alley-plate.webp",
  "./assets/alley-noir-plate.webp",
  "./assets/alley.svg",
  "./assets/bar-plate.webp",
  "./assets/bar-noir-plate.webp",
  "./assets/bar-fg.png",
  "./assets/bar.svg",
  "./assets/vip-plate.webp",
  "./assets/vip-noir-plate.webp",
  "./assets/vip-fg.png",
  "./assets/vip.svg",
  "./assets/flopperus-plate.webp",
  "./assets/flopperus-noir-plate.webp",
  "./assets/flopperus.svg",
  "./assets/blog-plate.webp",
  "./assets/blog-noir-plate.webp",
  "./assets/linkedin-plate.webp",
  "./assets/linkedin-noir-plate.webp",
  "./assets/nsfw/tool-storage.svg",
  "./assets/nsfw/hand-tools.svg",
  "./assets/nsfw/test-measurement.svg",
  "./assets/nsfw/ppe-safety.svg",
  "./assets/nsfw/fasteners-hardware.svg",
  "./assets/nsfw/power-distribution.svg",
  "./assets/nsfw/material-handling.svg",
  "./assets/nsfw/server-racks.svg",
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
