import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { withBrowserPage } from "../lib/browser-harness.mjs";
import * as edge from "../lib/edge-harness.mjs";

const EXAMPLE_WORLDS = [
  { id: "leftys-bar", file: "examples/leftys-crud-bar.lsl", mapId: "bar-map", defaultMode: "adventure" },
  { id: "blog-wiki", file: "examples/blog-wiki.lsl", mapId: "table-of-contents", defaultMode: "browse" },
  { id: "tiny-linkedin", file: "examples/tiny-linkedin.lsl", mapId: "yellow-pages", defaultMode: "browse" },
  { id: "oregon-trail", file: "examples/oregon-trail.lsl", mapId: "trail-map", defaultMode: "adventure" },
  { id: "where-is-larry", file: "examples/where-in-the-world-is-larry.lsl", mapId: "world-atlas", defaultMode: "adventure" },
  { id: "rss-reader", file: "examples/rss-reader.lsl", mapId: "feed-index", defaultMode: "browse" },
];

const INCLUDE_WIKI_WORLD_LSL = `#lang lsl

Title is "Starlight Wire".
Subtitle is "Portable hypertext wire and café ledger".
Intro is "Welcome to Starlight Wire.".
Default mode is "browse".
Default scope is "all".
Theme is "editorial".
Map title is "Wire Floorplan".
Soundtrack is "pina-colada-cove".
Status shows WikiPage.

Include "wiki".

Newsroom is a room at "/newsroom".
The description of Newsroom is "Bustling desk with green lamps.".
The backdrop of Newsroom is "asset:newsroom-plate-01".
The soundtrack of Newsroom is "concorde-first-class".
The visual prompt of Newsroom is "16:9 noir newsroom with rain on tall windows".
The exit north of Newsroom is at 42, 18 size 16 by 28.

Darkroom is a room at "/darkroom".
Darkroom is north of Newsroom.
The description of Darkroom is "Amber safelights over silver prints.".
The backdrop of Darkroom is "darkroom.svg".
The soundtrack of Darkroom is "mach2-midnight".
The visual prompt of Darkroom is "16:9 red amber darkroom with film strips".
The exit south of Darkroom is at 45, 80 size 14 by 16.

City Map is a map in Newsroom.
The description of City Map is "Transit chart linking newsroom and darkroom.".
The hotspot of City Map is at 12, 48 size 14 by 14.
The visual prompt of City Map is "Folded ink city transit map on oak desk".

Brass Compass is a thing in Newsroom.
The description of Brass Compass is "An engraved editorial clearance compass.".
The hotspot of Brass Compass is at 74, 70 size 12 by 12.

Lead Story is a WikiPage in Newsroom with title "Portable Gazette" and slug "portable-gazette" and body "# Gazette\\n\\nReporting from **Newsroom** with [[darkroom-notes|Darkroom Notes]]." and published true.
The description of Lead Story is "Front-page dispatch.".
The hotspot of Lead Story is at 24, 34 size 16 by 16.

Darkroom Notes is a WikiPage in Darkroom with title "Darkroom Notes" and slug "darkroom-notes" and body "## Safelight\\n\\nDeveloping plates in [[portable-gazette|Portable Gazette]]." and published true.
The description of Darkroom Notes is "Notes on print development.".
The hotspot of Darkroom Notes is at 30, 40 size 16 by 16.

The player starts in Newsroom.
The player starts not authenticated.

Before creating a WikiPage when the player is not authenticated: refuse 401 with "Brass Compass clearance required.".
Before updating a WikiPage when the player is not authenticated: refuse 401 with "Brass Compass clearance required.".
Check entering Darkroom when the player is not authenticated: refuse 401 with "Darkroom requires Brass Compass clearance.".
Instead of using Brass Compass: set authenticated to true and say "Compass clearance verified.".
`;

const ORDER_PRESENTATION_LSL = `#lang lsl

Title is "Midnight Diner".
Subtitle is "24-Hour Counter Service".
Intro is "Order coffee and pie at the counter.".
Default mode is "adventure".
Default scope is "room".
Theme is "noir".
Map title is "Diner Floorplan".
Soundtrack is "mach2-midnight".
Status shows Dish and Patron.

A Dish is a kind of thing.
A Dish has a text called name and a number called price.

A Patron is a kind of person.
A Patron has a text called name.

Counter is a room at "/counter".
The description of Counter is "Chrome stools along a neon counter.".
The backdrop of Counter is "counter.svg".
The soundtrack of Counter is "concorde-first-class".

Coffee is a Dish in Counter with name "Black Coffee" and price 3.
The description of Coffee is "Hot mug of diner roast.".
The hotspot of Coffee is at 50, 50 size 10 by 12.

Sam is a Patron in Counter with name "Sam".
The description of Sam is "Night-shift regular.".
The hotspot of Sam is at 25, 35 size 14 by 28.

Copper Key is a thing in Counter.
The description of Copper Key is "Counter register key.".
The hotspot of Copper Key is at 75, 70 size 10 by 10.

The player starts in Counter.
The player starts not authenticated.

Before ordering a Dish when the player is not authenticated: refuse 401 with "Unlock the counter register first.".
Instead of using Copper Key: set authenticated to true and say "Counter register unlocked.".
Carry out ordering a Dish: create a Dish and say "Served fresh dish.".
Carry out deleting a Dish: delete target and say "Cleared dish.".
`;

const MAP_SUBKIND_COLLISION_LSL = `#lang lsl

Title is "Cartography Lab".
Subtitle is "Nested map kinds and non-colliding exit hotspots".
Map title is "Cartography Index".
Theme is "parchment".

A Guidebook is a kind of map.
An Atlas is a kind of Guidebook.

Foyer is a room at "/foyer".
The description of Foyer is "Drafting hall with brass dividers.".
The backdrop of Foyer is "asset:foyer-plate-01".
The soundtrack of Foyer is "foyer-theme".
The visual prompt of Foyer is "16:9 cartography drafting hall".
The exit north of Foyer is at 42, 16 size 16 by 24.

Vault Room is a room at "/vault".
Vault Room is north of Foyer.
The description of Vault Room is "Map archive room.".
The backdrop of Vault Room is "vault.svg".
The soundtrack of Vault Room is "vault-theme".
The visual prompt of Vault Room is "16:9 stone map vault".
The exit south of Vault Room is at 44, 80 size 14 by 16.

North is a thing in Foyer.
The description of North is "A brass compass rose mounted on the desk.".
The hotspot of North is at 18, 60 size 12 by 12.

Field Atlas is an Atlas in Foyer.
The description of Field Atlas is "Bound multi-room cartographic atlas.".
The hotspot of Field Atlas is at 68, 50 size 16 by 16.
The visual prompt of Field Atlas is "Leather-bound atlas with gold leaf".

The player starts in Foyer.
The player starts authenticated.
`;

const MINI_WIKI_LSL = `#lang lsl

Title is "Gazette Wiki".
Subtitle is "Portable test wiki".
Intro is "Welcome to Gazette Wiki.".
Default mode is "browse".
Default scope is "all".
Theme is "editorial".
Map title is "Gazette Map".

A WikiPage is a kind of content.
A WikiPage has a text called title and a unique slug called slug and a markdown called body and a boolean called published.

Editorial Desk is a room at "/site".
The description of Editorial Desk is "Main editorial desk.".
The backdrop of Editorial Desk is "site.svg".
The visual prompt of Editorial Desk is "Warm editorial desk with inkwell and proofs".
The exit east of Editorial Desk is at 87, 34 size 11 by 40.

Wiki Archive is a room at "/wiki".
Wiki Archive is east of Editorial Desk.
The description of Wiki Archive is "Evergreen archive shelf.".
The backdrop of Wiki Archive is "wiki.svg".
The exit west of Wiki Archive is at 3, 34 size 11 by 40.

Alpha Page is a WikiPage in Editorial Desk with title "Page Alpha" and slug "page-alpha" and body "## Alpha Heading\\n\\n**Bold** prose with [[page-beta|Page Beta]] and [[missing-topic|Missing Topic]].\\n\\n### Subalpha\\n\\nDetails." and published true.
The description of Alpha Page is "First test page.".
The hotspot of Alpha Page is at 20, 35 size 16 by 16.

Beta Page is a WikiPage in Wiki Archive with title "Page Beta" and slug "page-beta" and body "## Beta Heading\\n\\nReference target from [[page-alpha|Page Alpha]]." and published true.
The description of Beta Page is "Second test page.".
The hotspot of Beta Page is at 45, 40 size 16 by 16.

Rulebook Page is a WikiPage in Wiki Archive with title "Rulebook Lifecycle Reference" and slug "rulebook-lifecycle" and body "## Five-Phase Pipeline\\n\\nSee [[page-alpha|Page Alpha]] and [[page-beta|Page Beta]]." and published true.
The description of Rulebook Page is "Rulebook reference page.".
The hotspot of Rulebook Page is at 65, 40 size 16 by 16.

City Map is a map in Editorial Desk.
The description of City Map is "Gazette route index.".
The hotspot of City Map is at 12, 52 size 14 by 14.
The visual prompt of City Map is "Ink-drawn editorial floorplan".

The player starts in Editorial Desk.
The player starts authenticated.
`;

const VALID_PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

const VALID_WEBP_BYTES = Uint8Array.from([
  0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
  0x0e, 0x00, 0x00, 0x00, 0x30, 0x01, 0x00, 0x9d,
  0x01, 0x2a, 0x01, 0x00, 0x01, 0x00, 0x00, 0x34,
  0x25, 0xa4,
]);

const TEST_KEY_GEMINI = "lsl-test-gemini-secret-0000000000009x2a";
const TEST_KEY_OPENROUTER = "lsl-test-openrouter-secret-000000008888";
const TEST_KEY_GH_PAGES = "lsl-test-github-pages-secret-000000007777";
const TEST_KEY_CF_PAGES = "lsl-test-cloudflare-pages-secret-00006666";
const TEST_KEY_NEOCITIES = "lsl-test-neocities-secret-00000000005555";

function sha256Hex(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function resolveStaticBundleCompiler(mod) {
  return (
    mod.compileStaticBundle ||
    mod.buildStaticBundle ||
    mod.createStaticBundle ||
    mod.generateStaticBundle ||
    (typeof mod.default === "function" ? mod.default : null)
  );
}

function normalizeStaticBundleFiles(rawOut) {
  const map = new Map();
  if (rawOut instanceof Map) {
    for (const [k, v] of rawOut.entries()) {
      map.set(String(k), v);
    }
    return map;
  }
  if (Array.isArray(rawOut)) {
    for (const entry of rawOut) {
      if (entry && typeof entry.path === "string") {
        map.set(entry.path, entry.content !== undefined ? entry.content : entry.bytes);
      }
    }
    return map;
  }
  if (rawOut && typeof rawOut === "object") {
    const filesObj = rawOut.files && typeof rawOut.files === "object" ? rawOut.files : rawOut;
    if (filesObj instanceof Map || Array.isArray(filesObj)) {
      return normalizeStaticBundleFiles(filesObj);
    }
    for (const [k, v] of Object.entries(filesObj)) {
      if (typeof k === "string" && (typeof v === "string" || v instanceof Uint8Array || ArrayBuffer.isView(v))) {
        map.set(k, v);
      }
    }
  }
  return map;
}

function asUtf8Text(content) {
  if (typeof content === "string") return content;
  if (content instanceof Uint8Array || ArrayBuffer.isView(content)) {
    return new TextDecoder().decode(content);
  }
  return String(content ?? "");
}

function assertStaticBundleExists(cli) {
  assert.equal(
    cli.repoFileExists("adapters/browser/web/static-bundle.js"),
    true,
    "Track C3 static-bundle.js is required at adapters/browser/web/static-bundle.js",
  );
}

function assertVaultModuleExists(cli) {
  assert.equal(
    cli.repoFileExists("adapters/browser/web/auth/vault.js"),
    true,
    "Track C3 auth/vault.js is required at adapters/browser/web/auth/vault.js",
  );
}

async function buildBundleInputFromLsl(cli, lslSource, worldId = "custom", extra = {}) {
  const st = await cli.initCustomWorldJs(lslSource, worldId);
  const scene = await cli.getSceneJs(st);
  const bp = await cli.getBlueprintJs(st);
  const snapshot = await cli.exportStateJs(st);
  return {
    worldId,
    title: scene.title,
    siteTitle: scene.title,
    subtitle: scene.subtitle || "",
    intro: scene.intro || "",
    slug: worldId,
    lslSource,
    blueprint: bp,
    scene,
    snapshot,
    includeWorkflows: false,
    includeCloudflareWorkflow: false,
    ...extra,
  };
}

async function renderTalSiteFiles({
  cli,
  lslSource,
  worldTemplate = "custom",
  things: explicitThings = null,
  title: explicitTitle = "",
  subtitle: explicitSubtitle = "",
  intro: explicitIntro = "",
  routes: explicitRoutes = null,
  baseSitePath = ".",
  staticMode = false,
  interactive = false,
  showAudio = false,
  siteParam = "",
  csp = "none",
}) {
  const { buildTalMetalContext, renderSiteWithTalMetal } = await cli.loadRepoModule("dist/js-entry.js");
  let title = explicitTitle;
  let subtitle = explicitSubtitle;
  let intro = explicitIntro;
  let allThings = explicitThings;
  let routes = explicitRoutes;
  if (!allThings) {
    const st = await cli.initCustomWorldJs(lslSource, worldTemplate);
    const scene = await cli.getSceneJs(st);
    const bp = await cli.getBlueprintJs(st);
    const sitemap = await cli.getSitemapJs(st);
    title = title || scene.title || bp.title || worldTemplate;
    subtitle = subtitle || scene.subtitle || bp.subtitle || "";
    intro = intro || scene.intro || bp.intro || "";
    allThings = scene.allThings || [];
    routes = routes || sitemap?.rooms || bp?.routes || [];
  }
  const pubThings = (allThings || []).filter((t) => t?.properties?.published !== false);
  const homeData = buildTalMetalContext({
    title: title || "Site",
    subtitle,
    intro,
    baseSitePath,
    staticMode,
    interactive,
    showAudio,
    siteParam,
    things: pubThings,
    allThings: pubThings,
    routes: routes || [],
    isHome: true,
  });
  let indexHtml = renderSiteWithTalMetal({
    designKey: "corporate-wiki",
    templateName: "wiki-handbook",
    layoutName: homeData.layoutName,
    context: homeData.context,
  });
  if (interactive) {
    const extraScripts = showAudio
      ? '<script src="/pub-wiki.js" defer></script>\n<script src="/pub-audio.js" defer></script>'
      : '<script src="/pub-wiki.js" defer></script>';
    indexHtml = indexHtml.replace("</body>", `${extraScripts}\n</body>`);
  }
  const files = {
    "index.html": { content: indexHtml, contentType: "text/html", csp },
  };
  for (const rec of pubThings) {
    const recSlug = rec?.properties?.slug || rec?.slug || rec?.id;
    if (!recSlug || rec.isMap || rec.kind === "thing") continue;
    const pageData = buildTalMetalContext({
      title: title || "Site",
      subtitle,
      intro,
      baseSitePath,
      staticMode,
      interactive,
      showAudio,
      siteParam,
      things: pubThings,
      allThings: pubThings,
      routes: routes || [],
      record: rec,
      isHome: false,
    });
    let pageHtml = renderSiteWithTalMetal({
      designKey: "corporate-wiki",
      templateName: "wiki-handbook",
      layoutName: pageData.layoutName,
      context: pageData.context,
    });
    if (interactive) {
      const extraScripts = showAudio
        ? '<script src="/pub-wiki.js" defer></script>\n<script src="/pub-audio.js" defer></script>'
        : '<script src="/pub-wiki.js" defer></script>';
      pageHtml = pageHtml.replace("</body>", `${extraScripts}\n</body>`);
    }
    files[`p/${recSlug}.html`] = { content: pageHtml, contentType: "text/html", csp };
  }
  return files;
}

function makeGithubMockHandler(capturedFiles) {
  return async (req) => {
    if (req.hostname !== "api.github.com") return undefined;
    if (req.pathname.includes("/contents/") && req.method === "PUT") {
      const relPath = decodeURIComponent(req.pathname.split("/contents/")[1] || "");
      const rawB64 = req.bodyJson?.content || "";
      const text = rawB64 ? Buffer.from(rawB64, "base64").toString("utf8") : "";
      capturedFiles.push({ path: relPath, text, bytes: rawB64 ? Buffer.from(rawB64, "base64") : Buffer.alloc(0) });
      return {
        status: 200,
        json: {
          content: { path: relPath, sha: "blobsha1234567890" },
          commit: { sha: "commitsha1234567890" },
        },
      };
    }
    if (req.pathname.endsWith("/git/blobs") && req.method === "POST") {
      const buf = req.bodyJson?.encoding === "base64"
        ? Buffer.from(req.bodyJson.content || "", "base64")
        : Buffer.from(String(req.bodyJson?.content || ""), "utf8");
      const sha = `blob_${capturedFiles.length + 1}`;
      capturedFiles.push({ path: null, sha, text: buf.toString("utf8"), bytes: buf });
      return { status: 201, json: { sha } };
    }
    if (req.pathname.endsWith("/git/trees") && req.method === "POST") {
      const entries = Array.isArray(req.bodyJson?.tree) ? req.bodyJson.tree : [];
      for (const entry of entries) {
        if (!entry?.path) continue;
        const match = capturedFiles.find((f) => f.sha && f.sha === entry.sha);
        if (match) {
          match.path = entry.path;
        } else {
          const text = String(entry.content || "");
          capturedFiles.push({ path: entry.path, text, bytes: Buffer.from(text, "utf8") });
        }
      }
      return { status: 201, json: { sha: "treesha1234567890" } };
    }
    if (req.pathname.endsWith("/git/commits") && req.method === "POST") {
      return { status: 201, json: { sha: "commitsha1234567890" } };
    }
    if (req.pathname.includes("/git/refs/") && req.method === "PATCH") {
      return { status: 200, json: { ref: "refs/heads/main", object: { sha: "commitsha1234567890" } } };
    }
    if (req.pathname.includes("/git/ref/") && req.method === "GET") {
      return { status: 200, json: { ref: "refs/heads/main", object: { sha: "headsha0000" } } };
    }
    if (req.pathname.endsWith("/pages")) {
      return { status: 201, json: { html_url: "https://ada.github.io/gazette/" } };
    }
    if (/^\/repos\/[^/]+\/[^/]+$/.test(req.pathname) && req.method === "GET") {
      return { status: 200, json: { default_branch: "main", html_url: "https://github.com/ada/gazette" } };
    }
    return { status: 200, json: { ok: true, sha: "genericsha123" } };
  };
}

async function vaultKey(h, user, provider, apiKey, metadata) {
  const stepUp = await h.performStepUp({
    cookie: user.cookie,
    authenticator: user.authenticator,
    scope: "vault_write",
  });
  assert.equal(stepUp.status, 200, `Expected vault_write step-up 200, got ${stepUp.status}`);
  const putRes = await h.requestJson(`/api/vault/keys/${provider}`, {
    method: "PUT",
    cookie: stepUp.combinedCookie,
    headers: stepUp.grantHeaders,
    body: { apiKey, ...(metadata ? { metadata } : {}) },
  });
  assert.ok(putRes.status === 200 || putRes.status === 201, `Expected PUT vault ${provider} 200/201, got ${putRes.status}`);
  return { stepUp, putRes };
}

async function ensureModeActive(page, targetMode) {
  const current = await page.eval(() => window.lslApp?.getMode?.());
  if (current !== targetMode) {
    const tabClicked = await page.eval((mode) => {
      const tab = document.querySelector(`[role='tab'][data-mode='${mode}'], button[data-mode='${mode}']`);
      if (!tab || tab.inert || tab.closest("[inert]")) return false;
      tab.click();
      return true;
    }, targetMode);
    if (!tabClicked) {
      await page.eval((mode) => window.lslApp?.setMode?.(mode), targetMode);
    }
  }
  await page.waitFor(
    (mode) => {
      if (window.lslApp?.getMode?.() !== mode) return false;
      const pager = document.querySelector(".mode-pager");
      if (!pager || pager.clientWidth <= 0 || pager.scrollWidth <= pager.clientWidth + 4) return true;
      const idx = ["browse", "adventure", "wizard"].indexOf(mode);
      if (idx < 0) return true;
      return Math.abs(pager.scrollLeft - idx * pager.clientWidth) <= 4;
    },
    { args: [targetMode], timeoutMs: 2500, label: `mode=${targetMode}` },
  );
}

export function registerTests(suite) {
  // =========================================================================
  // Group 1 & Pure-LSL Core Pairs (T3-PW-01 .. T3-PW-14)
  // =========================================================================

  suite.test({
    id: "T3-PW-01",
    features: [1, 4],
    tier: 3,
    title: "World presentation IR fields combine cleanly with Include \"wiki\". across JS and Racket",
    tags: ["pairwise", "ir", "include"],
    fn: async ({ assert: a, cli }) => {
      const comp = await cli.compileLslJs(INCLUDE_WIKI_WORLD_LSL);
      a.assertCompileOk(comp, "T3-PW-01 JS");
      const st = await cli.initCustomWorldJs(INCLUDE_WIKI_WORLD_LSL, "starlight-wire");
      const sc = await cli.getSceneJs(st);
      const bp = await cli.getBlueprintJs(st);

      assert.equal(sc.subtitle, "Portable hypertext wire and café ledger");
      assert.equal(sc.defaultMode, "browse");
      assert.equal(sc.defaultScope, "all");
      assert.equal(sc.mapTheme?.title, "Wire Floorplan");
      assert.equal(sc.mapTheme?.theme, "editorial");
      assert.equal(sc.soundtrack, "pina-colada-cove");
      assert.ok(bp.createKinds.some((k) => k.kind === "wikipage"), "Expected included wikipage kind");
      a.assertLedgerSummary(sc.ledgerSummary, [{ kind: "wikipage", count: 2 }]);

      const rkt = await cli.evalLslRacket(INCLUDE_WIKI_WORLD_LSL);
      assert.equal(rkt.compileOk, true, `Racket compile failed: ${JSON.stringify(rkt.errors)}`);
      assert.equal(rkt.reader?.ok, true, "Expected #lang lsl reader parity");
      assert.equal(rkt.scene.defaultMode, sc.defaultMode);
      assert.equal(rkt.scene.defaultScope, sc.defaultScope);
      assert.equal(rkt.scene.subtitle, sc.subtitle);
    },
  });

  suite.test({
    id: "T3-PW-02",
    features: [1, 8],
    tier: 3,
    title: "Presentation IR (Theme, Map title, Status shows) drives mapTheme, createKinds, and dynamic ledgerSummary",
    tags: ["pairwise", "ir", "ledger"],
    fn: async ({ assert: a, cli }) => {
      const st = await cli.initCustomWorldJs(ORDER_PRESENTATION_LSL, "midnight-diner");
      let sc = await cli.getSceneJs(st);
      const bp = await cli.getBlueprintJs(st);
      assert.equal(sc.mapTheme?.title, "Diner Floorplan");
      assert.equal(sc.mapTheme?.theme, "noir");
      assert.equal(sc.subtitle, "24-Hour Counter Service");
      const dishKind = bp.createKinds.find((k) => k.kind === "dish");
      assert.ok(dishKind, "Expected Dish in createKinds");
      assert.equal(dishKind.primaryVerb, "order");
      a.assertLedgerSummary(sc.ledgerSummary, [
        { kind: "dish", count: 1 },
        { kind: "patron", count: 1 },
      ]);

      const unlockRes = await cli.runActionJs(st, "use", "copper-key");
      a.assertEnvelope(unlockRes, { ok: true, status: 200 });
      const orderRes = await cli.runActionJs(unlockRes.state, "order", "dish", null, { name: "Cherry Pie", price: 5 });
      a.assertEnvelope(orderRes, { ok: true, status: 201 });
      a.assertLedgerSummary(orderRes.scene.ledgerSummary, [
        { kind: "dish", count: 2 },
        { kind: "patron", count: 1 },
      ]);

      const delRes = await cli.runActionJs(orderRes.state, "delete", "coffee");
      a.assertEnvelope(delRes, { ok: true, status: 200 });
      a.assertLedgerSummary(delRes.scene.ledgerSummary, [
        { kind: "dish", count: 1 },
        { kind: "patron", count: 1 },
      ]);
    },
  });

  suite.test({
    id: "T3-PW-03",
    features: [2, 3],
    tier: 3,
    title: "Room visual-prompt/asset:<id>/exitHotspots combine cleanly with Thing visual-prompt and map subkinds",
    tags: ["pairwise", "ir", "map", "hotspots"],
    fn: async ({ assert: a, cli }) => {
      const st = await cli.initCustomWorldJs(MAP_SUBKIND_COLLISION_LSL, "cartography-lab");
      const sc = await cli.getSceneJs(st);
      assert.equal(sc.room.backdrop, "asset:foyer-plate-01");
      assert.equal(sc.room.soundtrack, "foyer-theme");
      assert.equal(sc.room.visualPrompt, "16:9 cartography drafting hall");
      a.assertHotspotRect(sc.room.exitHotspots?.north, "foyer north exit");

      const atlas = sc.allThings.find((t) => t.id === "field-atlas");
      assert.ok(atlas, "Expected field-atlas thing");
      assert.equal(atlas.isMap, true);
      assert.equal(atlas.visualPrompt, "Leather-bound atlas with gold leaf");

      const northItem = sc.things.find((t) => t.id === "north");
      assert.ok(northItem, "Thing named North must remain distinct from exit north hotspot");

      const moveRes = await cli.runCommandJs(st, "go north");
      a.assertEnvelope(moveRes, { ok: true, status: 200 });
      assert.equal(moveRes.scene.room.id, "vault-room");
      assert.equal(moveRes.scene.room.soundtrack, "vault-theme");
      a.assertHotspotRect(moveRes.scene.room.exitHotspots?.south, "vault south exit");

      const rkt = await cli.evalLslRacket(MAP_SUBKIND_COLLISION_LSL, {
        kindChecks: [{ kind: "atlas", ancestor: "map" }],
      });
      assert.equal(rkt.compileOk, true);
      assert.equal(rkt.kindChecks?.[0]?.isA, true);
    },
  });

  suite.test({
    id: "T3-PW-04",
    features: [2, 22],
    tier: 3,
    title: "Room visual-prompt drives Gemini v1beta/interactions image gen -> R2 SITE_ASSETS -> asset:<id> LSL backdrop",
    tags: ["pairwise", "ai", "r2", "assets"],
    fn: async ({ assert: a, cli }) => {
      const h = edge.createEdgeHarness();
      try {
        assert.equal(h.db.hasTable("site_assets"), true, "Track C2 table site_assets missing from schema");
        const reg = await h.registerPasskeyUser({ handle: "ada_press", displayName: "Ada" });
        await h.createPublishedSite({
          cookie: reg.cookie,
          slug: "starlight-press",
          worldTemplate: "custom",
          lslSource: INCLUDE_WIKI_WORLD_LSL,
          published: true,
        });
        await vaultKey(h, reg, "gemini", TEST_KEY_GEMINI);

        const aiStepUp = await h.performStepUp({
          cookie: reg.cookie,
          authenticator: reg.authenticator,
          scope: "ai_generate",
        });
        assert.equal(aiStepUp.status, 200, `Expected ai_generate step-up 200, got ${aiStepUp.status}`);

        const compBefore = await cli.compileLslJs(INCLUDE_WIKI_WORLD_LSL);
        a.assertCompileOk(compBefore, "T3-PW-04 before");
        const roomPrompt = compBefore.blueprint.routes.find((r) => r.id === "newsroom")?.visualPrompt;
        assert.ok(roomPrompt, "Expected newsroom visualPrompt in blueprint");

        await edge.withMockedFetch(
          async (req) => {
            if (req.hostname === "generativelanguage.googleapis.com") {
              assert.ok(req.pathname.includes("/v1beta/interactions"), `Expected v1beta/interactions, got ${req.pathname}`);
              assert.equal(req.headers["x-goog-api-key"], TEST_KEY_GEMINI);
              const b64 = Buffer.from(VALID_PNG_BYTES).toString("base64");
              return {
                status: 200,
                json: {
                  id: "inter-1",
                  status: "completed",
                  outputs: [{ type: "image", mime_type: "image/png", mimeType: "image/png", data: b64 }],
                },
              };
            }
            return { status: 404, json: { error: "unexpected host" } };
          },
          async () => {
            const genRes = await h.requestJson("/api/ai/generate-image", {
              method: "POST",
              cookie: aiStepUp.combinedCookie,
              headers: aiStepUp.grantHeaders,
              body: {
                siteSlug: "starlight-press",
                roomId: "newsroom",
                model: "gemini-3.1-flash-image",
                prompt: roomPrompt,
              },
            });
            assert.equal(genRes.status, 200, `Expected 200 from generate-image, got ${genRes.status}: ${genRes.text}`);
            assert.ok(genRes.json?.asset?.id, "Expected asset.id in generate-image response");
            assert.equal(genRes.json.asset.mimeType, "image/png");
            assert.equal(genRes.json.asset.sha256, sha256Hex(VALID_PNG_BYTES));
            assert.equal(h.siteAssets.size(), 1);

            const assetId = genRes.json.asset.id;
            const assetGet = await h.requestRaw(`/u/ada_press/starlight-press/assets/${assetId}`);
            assert.equal(assetGet.status, 200, `Expected 200 serving R2 asset, got ${assetGet.status}`);
            assert.equal(assetGet.headers.get("content-type"), "image/png");
            assert.equal(assetGet.headers.get("x-content-type-options"), "nosniff");
            assert.equal(Buffer.compare(Buffer.from(assetGet.bytes), Buffer.from(VALID_PNG_BYTES)), 0);

            const updatedLsl = INCLUDE_WIKI_WORLD_LSL.replace("asset:newsroom-plate-01", `asset:${assetId}`);
            const stAfter = await cli.initCustomWorldJs(updatedLsl, "starlight-press");
            const scAfter = await cli.getSceneJs(stAfter);
            assert.equal(scAfter.room.backdrop, `asset:${assetId}`);
          },
        );
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "T3-PW-05",
    features: [3, 10],
    tier: 3,
    title: "Built-in map subkind works with map.js and verbs.js on arbitrary custom worldId without special-cases",
    tags: ["pairwise", "map", "generic"],
    fn: async ({ cli }) => {
      const { getMapThemeForWorld } = await cli.loadRepoModule("adapters/browser/web/map.js");
      const { computeWorldVerbs } = await cli.loadRepoModule("adapters/browser/web/verbs.js");
      const st = await cli.initCustomWorldJs(MAP_SUBKIND_COLLISION_LSL, "cartography-lab-77");
      const sc = await cli.getSceneJs(st);
      const bp = await cli.getBlueprintJs(st);

      assert.equal(sc.allThings.some((t) => t.id === "field-atlas" && t.isMap === true), true);
      const theme = getMapThemeForWorld("cartography-lab-77", sc);
      assert.equal(theme.title, "Cartography Index");
      assert.equal(theme.theme, "parchment");
      const verbs = computeWorldVerbs(sc, { ...bp, worldId: "cartography-lab-77" });
      assert.equal(verbs.some((v) => v.id === "search"), true);
    },
  });

  suite.test({
    id: "T3-PW-06",
    features: [4, 6],
    tier: 3,
    title: "Include \"wiki\". stdlib world supports universal search verb and structured results across JS and Racket",
    tags: ["pairwise", "include", "search"],
    fn: async ({ assert: a, cli }) => {
      const st = await cli.initCustomWorldJs(INCLUDE_WIKI_WORLD_LSL, "wiki-search-check");
      const unlocked = await cli.runActionJs(st, "use", "brass-compass");
      a.assertEnvelope(unlocked, { ok: true, status: 200 });

      const created = await cli.runActionJs(unlocked.state, "create", "wikipage", null, {
        title: "Halftone Notes",
        slug: "halftone-notes",
        body: "## Halftone\n\nScreen angles for **newsprint**.",
        published: true,
      });
      a.assertEnvelope(created, { ok: true });
      assert.ok([200, 201].includes(created.status), `Expected 200/201, got ${created.status}`);

      const resJs = await cli.runActionJs(created.state, "search", "Halftone");
      a.assertEnvelope(resJs, { ok: true, status: 200 });
      assert.ok(Array.isArray(resJs.results) && resJs.results.length >= 1, "Expected structured search results");
      for (const hit of resJs.results) {
        a.assertSearchResultShape(hit);
      }
      assert.ok(resJs.results.some((r) => r.slug === "halftone-notes" && r.isContent === true));

      const cmdJs = await cli.runCommandJs(created.state, "search Safelight");
      a.assertEnvelope(cmdJs, { ok: true, status: 200 });
      assert.ok(cmdJs.results.some((r) => r.id === "darkroom-notes"));

      const rkt = await cli.evalLslRacket(INCLUDE_WIKI_WORLD_LSL, {
        actions: [
          { verb: "use", direct: "brass-compass" },
          { verb: "search", direct: "Darkroom" },
        ],
      });
      assert.equal(rkt.compileOk, true);
      assert.ok(rkt.actions[1].results.some((r) => r.id === "darkroom-notes"));
    },
  });

  suite.test({
    id: "T3-PW-07",
    features: [5, 6],
    tier: 3,
    title: "Portable markdown->excerpt/toc and universal search snippets strip raw Markdown sigils identically",
    tags: ["pairwise", "markdown", "search"],
    fn: async ({ assert: a, cli }) => {
      const sampleMd = "# Dispatch Headline\n\n**Bold** wire with [[darkroom-notes|Darkroom Notes]].\n\n## Section Two\n\n```js\nconst code = 1;\n```";
      const excerptJs = await cli.markdownExcerptJs(sampleMd, 160);
      const tocJs = await cli.markdownTocJs(sampleMd);
      assert.equal(excerptJs.includes("#"), false);
      assert.equal(excerptJs.includes("**"), false);
      assert.equal(excerptJs.includes("[["), false);
      assert.ok(excerptJs.includes("Darkroom Notes"));
      a.assertTocEntries(tocJs);

      const st = await cli.initCustomWorldJs(INCLUDE_WIKI_WORLD_LSL, "md-search");
      const searchRes = await cli.runActionJs(st, "search", "Portable Gazette");
      a.assertEnvelope(searchRes, { ok: true, status: 200 });
      const hit = searchRes.results.find((r) => r.slug === "portable-gazette");
      assert.ok(hit, "Expected portable-gazette search hit");
      assert.equal(hit.snippet.includes("##"), false);
      assert.equal(hit.snippet.includes("[["), false);
      assert.equal(hit.snippet.includes("**"), false);

      const rkt = await cli.evalLslRacket(INCLUDE_WIKI_WORLD_LSL, {
        markdown: { text: sampleMd, maxLen: 160 },
      });
      assert.equal(rkt.compileOk, true);
      assert.equal(rkt.markdown.excerpt, excerptJs);
      a.assertTocEntries(rkt.markdown.toc, a.assertTocEntries(tocJs));
    },
  });

  suite.test({
    id: "T3-PW-08",
    features: [5, 23],
    tier: 3,
    title: "Portable Markdown/TOC integrates with static-bundle.js relative subpages and XSS escaping",
    tags: ["pairwise", "markdown", "static-bundle"],
    fn: async ({ cli }) => {
      assertStaticBundleExists(cli);
      const mod = await cli.loadRepoModule("adapters/browser/web/static-bundle.js");
      const compiler = resolveStaticBundleCompiler(mod);
      assert.equal(typeof compiler, "function", "static-bundle.js must export compiler");

      const input = await buildBundleInputFromLsl(cli, MINI_WIKI_LSL, "gazette-xss");
      const alphaScene = input.scene.allThings.find((t) => t.properties?.slug === "page-alpha");
      assert.ok(alphaScene, "Expected page-alpha in scene.allThings");
      alphaScene.properties.title = '<script>alert("xss")</script> Gazette';
      alphaScene.properties.body =
        "## Safe Heading\n\nRead [[page-beta|Page Beta]] [bad](javascript:alert(1)) <img src=x onerror=alert(1)>.";
      const matchSnap = input.snapshot.things.find((t) => t.properties?.slug === "page-alpha");
      assert.ok(matchSnap, "Expected page-alpha in snapshot.things");
      matchSnap.properties = { ...alphaScene.properties };

      const bundleFiles = normalizeStaticBundleFiles(await compiler(input));
      assert.ok(bundleFiles.has("manifest.json") && bundleFiles.has("snapshot.json") && bundleFiles.has(".nojekyll"));

      const talFiles = await renderTalSiteFiles({
        cli,
        title: input.title,
        subtitle: input.subtitle,
        intro: input.intro,
        things: input.scene.allThings,
        routes: input.blueprint.routes,
        baseSitePath: ".",
        staticMode: true,
        interactive: false,
      });
      const indexHtml = talFiles["index.html"].content;
      const subpageHtml = talFiles["p/page-alpha.html"].content;
      assert.ok(indexHtml.length > 0 && subpageHtml.length > 0, "Expected index.html and p/page-alpha.html");
      assert.equal(indexHtml.includes("## Safe Heading"), false, "index.html must use clean markdownExcerpt");
      assert.equal(indexHtml.includes("[[page-beta"), false, "index.html must strip wikilink sigils");
      assert.equal(subpageHtml.includes("<script>alert"), false, "Subpage must escape <script>");
      assert.equal(/href=["']javascript:/i.test(subpageHtml), false, "Subpage must block javascript: URLs");
      assert.equal(/<img\b/i.test(subpageHtml), false, "Subpage must escape raw <img> tags");
      assert.ok(
        subpageHtml.includes("page-beta.html"),
        "Subpage must rewrite [[page-beta|Page Beta]] to relative page-beta.html link",
      );
      assert.equal(subpageHtml.includes("/u/"), false, "Static output must not contain /u/ paths");
    },
  });

  suite.test({
    id: "T3-PW-09",
    features: [6, 7],
    tier: 3,
    title: "Universal search locates unlock item and its room while 401 unlockHint guides unauthenticated recovery",
    tags: ["pairwise", "search", "unlock"],
    fn: async ({ assert: a, cli }) => {
      const st = await cli.initCustomWorldJs(INCLUDE_WIKI_WORLD_LSL, "search-unlock");
      const denied = await cli.runActionJs(st, "create", "wikipage", null, {
        title: "Blocked Draft",
        slug: "blocked-draft",
        body: "Needs clearance.",
        published: true,
      });
      a.assertUnlockHint(denied, { thingId: "brass-compass", name: "Brass Compass", verb: "use" });

      const searchItem = await cli.runActionJs(st, "search", "Compass");
      a.assertEnvelope(searchItem, { ok: true, status: 200 });
      const compassHit = searchItem.results.find((r) => r.id === denied.unlockHint.thingId);
      assert.ok(compassHit, "Universal search must locate the unlockHint target item");
      assert.equal(compassHit.roomId, "newsroom");

      const unlockRes = await cli.runActionJs(st, denied.unlockHint.verb, denied.unlockHint.thingId);
      a.assertEnvelope(unlockRes, { ok: true, status: 200 });
      const created = await cli.runActionJs(unlockRes.state, "create", "wikipage", null, {
        title: "Cleared Draft",
        slug: "cleared-draft",
        body: "Now unlocked.",
        published: true,
      });
      a.assertEnvelope(created, { ok: true });
      assert.ok([200, 201].includes(created.status), `Expected 200/201, got ${created.status}`);
      const found = await cli.runActionJs(created.state, "search", "Cleared Draft");
      assert.ok(found.results.some((r) => r.slug === "cleared-draft"));
    },
  });

  suite.test({
    id: "T3-PW-10",
    features: [7, 10],
    tier: 3,
    title: "Automatic 401 unlockHint and modes/helpers.js derive unlock thing and verb generically for custom worlds",
    tags: ["pairwise", "unlock", "generic"],
    fn: async ({ assert: a, cli }) => {
      const { findAuthUnlockThing, resolveCreateVerbForKind } = await cli.loadRepoModule(
        "adapters/browser/web/modes/helpers.js",
      );
      const st = await cli.initCustomWorldJs(INCLUDE_WIKI_WORLD_LSL, "custom-vault-9");
      const sc = await cli.getSceneJs(st);
      const bp = await cli.getBlueprintJs(st);
      const denied = await cli.runActionJs(st, "create", "wikipage", null, {
        title: "X",
        slug: "x",
        body: "Y",
        published: true,
      });
      a.assertUnlockHint(denied, { thingId: "brass-compass", name: "Brass Compass", verb: "use" });

      const unlockThing = findAuthUnlockThing(sc, bp, denied.unlockHint);
      assert.equal(unlockThing?.id, "brass-compass");
      assert.equal(unlockThing?.unlockVerb, "use");
      assert.equal(resolveCreateVerbForKind("custom-vault-9", "wikipage", bp), "create");

      const orderSt = await cli.initCustomWorldJs(ORDER_PRESENTATION_LSL, "custom-diner-9");
      const orderBp = await cli.getBlueprintJs(orderSt);
      assert.equal(resolveCreateVerbForKind("custom-diner-9", "dish", orderBp), "order");
    },
  });

  suite.test({
    id: "T3-PW-11",
    features: [8, 9],
    tier: 3,
    title: "All 5 migrated examples/*.lsl emit IR ledgerSummary, createKinds, mapTheme, and isMap parity across JS and Racket",
    tags: ["pairwise", "examples", "ir"],
    fn: async ({ assert: a, cli }) => {
      for (const ex of EXAMPLE_WORLDS) {
        const src = cli.readRepoFile(ex.file);
        const st = await cli.initWorldJs(ex.id);
        const sc = await cli.getSceneJs(st);
        const bp = await cli.getBlueprintJs(st);
        assert.ok(sc.subtitle && sc.subtitle.length > 0, `${ex.id} missing subtitle`);
        assert.ok(sc.soundtrack && sc.soundtrack.length > 0, `${ex.id} missing soundtrack`);
        assert.ok(sc.mapTheme?.title, `${ex.id} missing mapTheme.title`);
        assert.equal(sc.defaultMode, ex.defaultMode, `${ex.id} defaultMode mismatch`);
        a.assertLedgerSummary(sc.ledgerSummary);
        assert.ok(Array.isArray(bp.createKinds) && bp.createKinds.length >= 1, `${ex.id} missing createKinds`);
        assert.equal(
          sc.allThings.some((t) => t.isMap === true && t.id === ex.mapId),
          true,
          `${ex.id} expected map thing '${ex.mapId}' with isMap === true`,
        );

        const rkt = await cli.evalLslRacket(src);
        assert.equal(rkt.compileOk, true, `${ex.file} Racket compile failed`);
        assert.equal(rkt.scene.title, sc.title);
        assert.equal(rkt.scene.defaultMode, sc.defaultMode);
      }
    },
  });

  suite.test({
    id: "T3-PW-12",
    features: [9, 25],
    tier: 3,
    title: "All 5 examples/*.lsl pass artisan route:list alongside release hygiene, assets, snippets, and ADR Acceptance",
    tags: ["pairwise", "examples", "release"],
    fn: async ({ cli }) => {
      for (const ex of EXAMPLE_WORLDS) {
        const src = cli.readRepoFile(ex.file);
        const art = await cli.runArtisanOnSource(src, ["route:list"]);
        assert.equal(art.status, 0, `${ex.file} artisan route:list failed:\n${art.stderr}`);
      }
      const assetsRes = await cli.runRepoScript("scripts/check-assets.rkt");
      assert.equal(assetsRes.status, 0, `check-assets.rkt failed:\n${assetsRes.stdout}\n${assetsRes.stderr}`);
      const snipRes = await cli.runRepoScript("scripts/check-tutorial-snippets.rkt");
      assert.equal(snipRes.status, 0, `check-tutorial-snippets.rkt failed:\n${snipRes.stdout}\n${snipRes.stderr}`);
      const hygRes = await cli.runRepoScript("scripts/check-hygiene.rkt");
      assert.equal(hygRes.status, 0, `check-hygiene.rkt failed:\n${hygRes.stdout}\n${hygRes.stderr}`);

      assert.equal(cli.repoFileExists("PLAN.html"), false, "Dangling PLAN.html must be removed");
      const adr16 = cli.readRepoFile("docs/adr/0016-passkey-bound-byok-ai-and-permanent-deployment.md");
      const adr17 = cli.readRepoFile("docs/adr/0017-lsl-as-the-true-framework-zero-js-world-special-cases.md");
      assert.match(adr16, /^-\s+\*\*Status:\*\*\s+Accepted\b/m, "ADR 0016 must be Accepted");
      assert.match(adr17, /^-\s+\*\*Status:\*\*\s+Accepted\b/m, "ADR 0017 must be Accepted");
    },
  });

  suite.test({
    id: "T3-PW-13",
    features: [23, 24, 25],
    tier: 3,
    title: "static-bundle.js workflows, permanent deployers, and repo .github/workflows/*.yml share SHA-pinned permissions",
    tags: ["pairwise", "workflows", "security", "release"],
    fn: async ({ cli }) => {
      const wfDir = path.join(cli.REPO_ROOT, ".github", "workflows");
      const repoWfs = fs.readdirSync(wfDir).filter((f) => /\.ya?ml$/i.test(f));
      assert.ok(repoWfs.length >= 1, "Expected >= 1 repo workflow");
      for (const wf of repoWfs) {
        const txt = fs.readFileSync(path.join(wfDir, wf), "utf8");
        assert.match(txt, /^permissions:/m, `Repo workflow ${wf} missing permissions:`);
        const uses = [...txt.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
        for (const u of uses) {
          if (u.startsWith("./")) continue;
          assert.match(u, /@[0-9a-f]{40}$/, `Repo workflow ${wf} uses unpinned action ${u}`);
        }
      }

      assertStaticBundleExists(cli);
      const mod = await cli.loadRepoModule("adapters/browser/web/static-bundle.js");
      const compiler = resolveStaticBundleCompiler(mod);
      assert.equal(typeof compiler, "function");
      const input = await buildBundleInputFromLsl(cli, MINI_WIKI_LSL, "wf-audit", {
        includeWorkflows: true,
        includeCloudflareWorkflow: true,
        cloudflareProjectName: "wf-audit-site",
      });
      const files = normalizeStaticBundleFiles(await compiler(input));
      for (const wfPath of [".github/workflows/pages.yml", ".github/workflows/deploy-cloudflare.yml"]) {
        assert.ok(files.has(wfPath), `Expected emitted ${wfPath}`);
        const txt = asUtf8Text(files.get(wfPath));
        assert.match(txt, /^\s*permissions:/m, `Emitted ${wfPath} missing permissions:`);
        assert.equal(/\bpermissions:\s*(?:write-all|read-all)\b/i.test(txt), false);
        const uses = [...txt.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
        assert.ok(uses.length >= 1, `Emitted ${wfPath} must declare pinned actions`);
        for (const u of uses) {
          assert.match(u, /@(?:[0-9a-f]{40}|[0-9a-f]{64})$/, `Emitted ${wfPath} action not SHA pinned: ${u}`);
        }
        assert.equal(cli.HOST_PATH_RE.test(txt), false);
      }
    },
  });

  suite.test({
    id: "T3-PW-14",
    features: [10, 23],
    tier: 3,
    title: "Non-showcase custom world exports via static-bundle.js with zero showcase worldId branches or /u/ leaks",
    tags: ["pairwise", "generic", "static-bundle"],
    fn: async ({ cli }) => {
      assertStaticBundleExists(cli);
      const mod = await cli.loadRepoModule("adapters/browser/web/static-bundle.js");
      const compiler = resolveStaticBundleCompiler(mod);
      assert.equal(typeof compiler, "function");

      const input = await buildBundleInputFromLsl(cli, INCLUDE_WIKI_WORLD_LSL, "starlight-wire-custom", {
        generatedAssets: [{ id: "newsroom-plate-01", mimeType: "image/png", bytes: VALID_PNG_BYTES }],
      });
      const files = normalizeStaticBundleFiles(await compiler(input));
      for (const req of ["manifest.json", ".nojekyll", "snapshot.json", "world.lsl"]) {
        assert.ok(files.has(req), `Missing ${req} in custom source-pack bundle`);
      }
      const assetKey = [...files.keys()].find((k) => k.startsWith("assets/") && k.includes("newsroom-plate-01"));
      assert.ok(assetKey, "Expected generated asset under assets/");
      const talFiles = await renderTalSiteFiles({
        cli,
        lslSource: INCLUDE_WIKI_WORLD_LSL,
        worldTemplate: "starlight-wire-custom",
        baseSitePath: ".",
        staticMode: true,
      });
      assert.ok(talFiles["p/portable-gazette.html"], "Missing TAL rendered p/portable-gazette.html");
      const indexHtml = talFiles["index.html"].content;
      assert.ok(indexHtml.includes("Starlight Wire"), "Custom title must drive exported bundle");
      assert.equal(indexHtml.includes("/u/"), false, "Static output must not leak /u/ routes");
    },
  });

  // =========================================================================
  // Group 1 & Group 2: Browser Mobile/Wiki UX & SSR Pairs (T3-PW-15 .. T3-PW-28)
  // =========================================================================

  suite.test({
    id: "T3-PW-15",
    features: [1, 8, 11, 16],
    tier: 3,
    title: "IR defaultMode, defaultScope, and createKinds drive initial mobile bottom tab and Browse filter pills",
    tags: ["pairwise", "mobile-ux", "ir"],
    fn: async () => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki" }, async (page) => {
        const initMode = await page.eval(() => window.lslApp?.getMode?.());
        assert.equal(initMode, "browse", "blog-wiki IR defaultMode is 'browse'");
        const browseInfo = await page.eval(() => {
          const browse = document.querySelector("#browse-view");
          const adv = document.querySelector("#adventure-view");
          const cards = document.querySelectorAll("#browse-content .record-card").length;
          const wikiTab = document.querySelector("[role='tab'][data-mode='browse'], button[data-mode='browse']");
          const pills = Array.from(document.querySelectorAll("#browse-content button")).filter((b) => {
            if (b.closest(".record-card") || b.inert || b.closest("[inert]")) return false;
            const txt = (b.textContent || "").trim();
            return (
              b.hasAttribute("aria-pressed") ||
              /^(all|current\s+route)\b/i.test(txt) ||
              /editorial\s+desk|wiki\s+archive/i.test(txt)
            );
          }).length;
          return {
            browseInert: Boolean(browse?.inert || browse?.hasAttribute("inert")),
            advInert: Boolean(adv?.inert || adv?.hasAttribute("inert")),
            cards,
            wikiSelected: wikiTab?.getAttribute("aria-selected"),
            pills,
          };
        });
        assert.equal(browseInfo.browseInert, false);
        assert.equal(browseInfo.advInert, true, "Adventure view must be inert when blog-wiki starts in Wiki");
        assert.equal(browseInfo.wikiSelected, "true", "Track B UI missing: Wiki bottom tab aria-selected='true'");
        assert.ok(browseInfo.cards >= 2, `Expected defaultScope 'all' dispatch cards >= 2, got ${browseInfo.cards}`);
        assert.ok(browseInfo.pills >= 1, "Track B UI missing: category/kind filter pills in Browse");
        page.assertClean("T3-PW-15 blog-wiki");
      });

      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar" }, async (page) => {
        const mode = await page.eval(() => window.lslApp?.getMode?.());
        assert.equal(mode, "adventure", "leftys-bar IR defaultMode is 'adventure'");
        const advInert = await page.isInert("#adventure-view", "#adventure-view");
        assert.equal(advInert, false);
        page.assertClean("T3-PW-15 leftys-bar");
      });
    },
  });

  suite.test({
    id: "T3-PW-16",
    features: [2, 17],
    tier: 3,
    title: "Room exitHotspots and soundtrack IR render readable mobile exit labels and contextual action sheets",
    tags: ["pairwise", "mobile-ux", "hotspots"],
    fn: async () => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=adventure" }, async (page) => {
        const standaloneLsl = MAP_SUBKIND_COLLISION_LSL.replace('"asset:foyer-plate-01"', '"site.svg"');
        const res = await page.eval(async (lsl) => window.lslApp.loadCustomWorld(lsl, "exit-check"), standaloneLsl);
        assert.equal(res?.ok, true, "loadCustomWorld failed");
        await ensureModeActive(page, "adventure");

        await page.waitFor(
          () => document.querySelectorAll("#hotspot-layer .exit-hotspot, #hotspot-layer .hotspot-btn").length >= 2,
          { timeoutMs: 2500, label: "stage hotspots" },
        );
        const stageInfo = await page.eval(() => {
          const sc = window.lslApp.getScene();
          const exitTag = document.querySelector("#hotspot-layer .exit-hotspot .hotspot-tag");
          const itemTag = document.querySelector("#hotspot-layer .hotspot-btn:not(.exit-hotspot) .hotspot-tag");
          const exitStyle = exitTag ? getComputedStyle(exitTag) : null;
          const itemStyle = itemTag ? getComputedStyle(itemTag) : null;
          return {
            soundtrack: sc?.room?.soundtrack,
            hasNorthExit: Boolean(sc?.room?.exitHotspots?.north),
            exitDisplay: exitStyle?.display || null,
            itemDisplay: itemStyle?.display || null,
          };
        });
        assert.equal(stageInfo.soundtrack, "foyer-theme");
        assert.equal(stageInfo.hasNorthExit, true);
        assert.ok(stageInfo.exitDisplay && stageInfo.exitDisplay !== "none", "Track B UI missing: readable mobile exit hotspot label");
        assert.ok(stageInfo.itemDisplay && stageInfo.itemDisplay !== "none", "Track B UI missing: readable mobile item hotspot label");

        await page.tap("#hotspot-layer .hotspot-btn:not(.exit-hotspot)", { label: "mobile stage hotspot" });
        await page.waitFor(
          () => Boolean(document.querySelector("dialog[open]")),
          { timeoutMs: 2500, label: "Track B UI missing: mobile contextual hotspot action sheet" },
        );
        page.assertClean("T3-PW-16");
      });
    },
  });

  suite.test({
    id: "T3-PW-17",
    features: [3, 15, 17],
    tier: 3,
    title: "kind of map (isMap) integrates with compact <=52px header overflow Site Map trigger and stage label",
    tags: ["pairwise", "mobile-ux", "map"],
    fn: async () => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=adventure" }, async (page) => {
        const standaloneLsl = MAP_SUBKIND_COLLISION_LSL.replace('"asset:foyer-plate-01"', '"site.svg"');
        const res = await page.eval(async (lsl) => window.lslApp.loadCustomWorld(lsl, "map-ui-pair"), standaloneLsl);
        assert.equal(res?.ok, true);
        await ensureModeActive(page, "adventure");

        const headerRect = await page.getRect("header", "top header");
        assert.ok(headerRect.height <= 52, `Track B UI missing: header height ${headerRect.height}px > 52px`);
        assert.equal(await page.exists("#world-picker-note"), false, "Track B UI missing: #world-picker-note must be removed");

        const mapTagVisible = await page.eval(() => {
          const tags = Array.from(document.querySelectorAll("#hotspot-layer .hotspot-tag"));
          return tags.some((el) => /atlas/i.test(el.textContent || "") && getComputedStyle(el).display !== "none");
        });
        assert.equal(mapTagVisible, true, "Track B UI missing: readable mobile hotspot label for Field Atlas map");

        await page.clickByMatch("header button", /\u22ef|\u2026|\.\.\.|more|overflow|menu|options/i, {
          touch: true,
          label: "Track B UI missing: header overflow trigger",
        });
        await page.waitFor(
          () => {
            const btn = document.querySelector("#open-map-btn");
            if (!btn || btn.closest("[hidden],[inert]") || !btn.closest("dialog[open]")) return false;
            const r = btn.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          },
          { timeoutMs: 2500, label: "Track B UI missing: #open-map-btn inside overflow sheet" },
        );
        await page.tap("#open-map-btn", { label: "Site Map trigger" });
        await page.waitFor(() => Boolean(document.querySelector("#map-dialog[open]")), { timeoutMs: 2500, label: "#map-dialog" });
        const mapTitle = await page.text("#map-dialog-title");
        assert.equal(mapTitle.trim(), "Cartography Index");
        page.assertClean("T3-PW-17");
      });
    },
  });

  suite.test({
    id: "T3-PW-18",
    features: [4, 12, 13],
    tier: 3,
    title: "Include \"wiki\". world drives zero-ejection + New <Kind> in Browse and SEARCH/CREATE sheets in Adventure",
    tags: ["pairwise", "include", "wiki", "adventure"],
    fn: async () => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        const standaloneLsl = INCLUDE_WIKI_WORLD_LSL.replace('"asset:newsroom-plate-01"', '"site.svg"');
        const res = await page.eval(async (lsl) => window.lslApp.loadCustomWorld(lsl, "include-ui"), standaloneLsl);
        assert.equal(res?.ok, true);
        await ensureModeActive(page, "browse");

        await page.clickByMatch("#browse-content button", /^\+\s*new\b|\+\s*create\b/i, {
          touch: true,
          label: "Track B UI missing: + New WikiPage button in Browse",
        });
        await page.waitFor(
          () => Boolean(document.querySelector("dialog[open] textarea, #browse-content form textarea")),
          { timeoutMs: 2500, label: "Track B UI missing: zero-ejection Browse compose sheet" },
        );
        assert.equal(await page.eval(() => window.lslApp.getMode()), "browse", "Must not eject to Wizard");
        await page.pressKey("Escape");
        await page.waitFor(() => !document.querySelector("dialog[open]"), { timeoutMs: 2500, label: "compose dialog closed" });

        await ensureModeActive(page, "adventure");
        const classicClosed = await page.eval(() => {
          const d = document.querySelector("#classic-controls-drawer");
          return Boolean(d && !d.open);
        });
        if (classicClosed) {
          await page.tap("#classic-controls-drawer > summary", { label: "Expand classic controls drawer" });
          await page.waitFor(
            () => Boolean(document.querySelector("#classic-controls-drawer")?.open),
            { timeoutMs: 2500, label: "classic controls drawer open" },
          );
        }
        const drawerClosed = await page.eval(() => {
          const d = document.querySelector("#mobile-verb-drawer");
          return Boolean(d && !d.open);
        });
        if (drawerClosed) {
          await page.tap("#mobile-verb-drawer > summary", { label: "Expand mobile SCUMM Verbs drawer" });
          await page.waitFor(
            () => Boolean(document.querySelector("#mobile-verb-drawer")?.open),
            { timeoutMs: 2500, label: "mobile verb drawer open" },
          );
        }
        await page.tap("#verb-grid button[data-verb='search']", { label: "Adventure SEARCH verb" });
        await page.waitFor(
          () => Boolean(document.querySelector("dialog[open] input[type='search'], dialog[open] input[name='q']")),
          { timeoutMs: 2500, label: "Track B UI missing: Adventure SEARCH Card Catalog modal" },
        );
        await page.pressKey("Escape");
        await page.waitFor(() => !document.querySelector("dialog[open]"), { timeoutMs: 2500, label: "search dialog closed" });

        await page.tap("#verb-grid button[data-verb='create']", { label: "Adventure CREATE verb" });
        await page.waitFor(
          () => Boolean(document.querySelector("dialog[open] textarea")),
          { timeoutMs: 2500, label: "Track B UI missing: Adventure CREATE compose sheet" },
        );
        assert.equal(await page.eval(() => window.lslApp.getMode()), "adventure", "Adventure CREATE must stay in Adventure");
        page.assertClean("T3-PW-18");
      });
    },
  });

  suite.test({
    id: "T3-PW-19",
    features: [5, 11, 14],
    tier: 3,
    title: "Portable markdownExcerpt and markdownToc drive clean Browse excerpts and collapsible On This Page TOC",
    tags: ["pairwise", "markdown", "browse", "reader"],
    fn: async () => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        const res = await page.eval(async (lsl) => window.lslApp.loadCustomWorld(lsl, "md-ui-pair"), MINI_WIKI_LSL);
        assert.equal(res?.ok, true);
        await ensureModeActive(page, "browse");

        const cards = await page.eval(() =>
          Array.from(document.querySelectorAll("#browse-content .record-card")).map((c) => ({
            title: (c.querySelector(".record-card-title")?.textContent || "").trim(),
            body: (c.querySelector(".record-body")?.textContent || "").trim(),
            full: (c.textContent || "").trim(),
          })),
        );
        assert.ok(cards.length >= 2);
        for (const c of cards) {
          assert.equal(c.body.includes("##") || c.body.includes("[[") || c.body.includes("**"), false, `Raw Markdown in card: ${c.body}`);
          assert.equal(/Inspect in Adventure|Edit in Wizard|\bid:\s/i.test(c.full), false, `DB chrome leaked in card: ${c.full}`);
        }

        const opened = await page.eval(() => {
          const card = Array.from(document.querySelectorAll("#browse-content .record-card")).find((c) =>
            c.textContent?.includes("Page Alpha"),
          );
          const btn = card?.querySelector("button[data-read-thing-id], button, a");
          if (!btn) return false;
          btn.click();
          return true;
        });
        assert.ok(opened, "Track B UI missing: Read button for Page Alpha");
        await page.waitFor(
          () => Boolean(document.querySelector("#browse-article-reader")),
          { timeoutMs: 2500, label: "Track B UI missing: #browse-article-reader" },
        );
        const tocOk = await page.eval(() => {
          const reader = document.querySelector("#browse-article-reader");
          const tocContainer = document.querySelector(".wiki-toc-rail, #browse-article-reader .article-toc") || reader;
          const hasHeadingToc = /on this page/i.test(tocContainer?.textContent || "") || /on this page/i.test(reader?.textContent || "");
          const anchors = Array.from(tocContainer?.querySelectorAll("a[href^='#']") || []).map((a) =>
            (a.getAttribute("href") || "").slice(1),
          );
          return hasHeadingToc && anchors.some((id) => Boolean(reader?.querySelector(`h2[id='${id}'], h3[id='${id}']`)));
        });
        assert.equal(tocOk, true, "Track B UI missing: On This Page TOC linking to heading IDs");
        page.assertClean("T3-PW-19");
      });
    },
  });

  suite.test({
    id: "T3-PW-20",
    features: [6, 7, 13],
    tier: 3,
    title: "Adventure SEARCH catalog opens reader modal and 401 unlockHint offers 1-tap recovery preserving draft edits",
    tags: ["pairwise", "adventure", "search", "unlock"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=adventure" }, async (page) => {
        const standaloneLsl = INCLUDE_WIKI_WORLD_LSL.replace('"asset:newsroom-plate-01"', '"site.svg"');
        const res = await page.eval(async (lsl) => window.lslApp.loadCustomWorld(lsl, "adv-401-pair"), standaloneLsl);
        assert.equal(res?.ok, true);
        await ensureModeActive(page, "adventure");
        const classicClosed = await page.eval(() => {
          const d = document.querySelector("#classic-controls-drawer");
          return Boolean(d && !d.open);
        });
        if (classicClosed) {
          await page.click("#classic-controls-drawer > summary", { label: "Expand classic controls drawer" });
          await page.waitFor(
            () => Boolean(document.querySelector("#classic-controls-drawer")?.open),
            { timeoutMs: 2500, label: "classic controls drawer open" },
          );
        }

        await page.click("#verb-grid button[data-verb='search']", { label: "Adventure SEARCH verb" });
        await page.waitFor(
          () => Boolean(document.querySelector("dialog[open] input[type='search'], dialog[open] input[name='q']")),
          { timeoutMs: 2500, label: "Track B UI missing: SEARCH Card Catalog modal" },
        );
        await page.fill("dialog[open] input[type='search'], dialog[open] input[name='q']", "Portable Gazette");
        await page.waitFor(
          () => /Portable Gazette/i.test(document.querySelector("dialog[open]")?.textContent || ""),
          { timeoutMs: 2500, label: "SEARCH results for Portable Gazette" },
        );
        await page.clickByMatch("dialog[open] button", /open|read/i, { label: "Open hit from SEARCH catalog" });
        await page.waitFor(
          () => Boolean(document.querySelector("#reader-dialog[open]")),
          { timeoutMs: 2500, label: "#reader-dialog open" },
        );

        const edited = await page.eval(() => {
          const dlg = document.querySelector("#reader-dialog[open]");
          const editBtn = Array.from(dlg?.querySelectorAll("button") || []).find((b) => /edit/i.test(b.textContent || ""));
          if (editBtn) editBtn.click();
          const titleInput = dlg?.querySelector("input[name='title'], input[id*='title']");
          if (!titleInput) return false;
          titleInput.value = "Edited Under 401";
          titleInput.dispatchEvent(new Event("input", { bubbles: true }));
          const saveBtn = Array.from(dlg.querySelectorAll("button")).find((b) => /save/i.test(b.textContent || ""));
          if (!saveBtn) return false;
          saveBtn.click();
          return true;
        });
        assert.ok(edited, "Track B UI missing: inline edit form inside #reader-dialog");

        await page.waitFor(
          () => Boolean(Array.from(document.querySelectorAll("#reader-dialog button")).find((b) => /brass compass|unlock/i.test(b.textContent || ""))),
          { timeoutMs: 2500, label: "Track B UI missing: 1-tap Brass Compass unlock button on 401" },
        );
        const preserved = await page.eval(() =>
          document.querySelector("#reader-dialog input[name='title'], #reader-dialog input[id*='title']")?.value,
        );
        assert.equal(preserved, "Edited Under 401");
        await page.clickByMatch("#reader-dialog button", /brass compass|unlock/i, { label: "1-tap Brass Compass unlock" });
        await page.waitFor(
          () => Boolean(window.lslApp.getScene()?.flags?.authenticated),
          { timeoutMs: 2500, label: "authenticated flag after 1-tap unlock" },
        );
        page.assertClean("T3-PW-20");
      });
    },
  });

  suite.test({
    id: "T3-PW-21",
    features: [6, 7, 9, 19],
    tier: 3,
    title: "blog-wiki.lsl Ada editorial quest loop interacts cleanly with universal search and 401 unlockHint",
    tags: ["pairwise", "blog-wiki", "ada-quest"],
    fn: async ({ assert: a, cli }) => {
      const st = await cli.initWorldJs("blog-wiki");
      const adaPre = await cli.runActionJs(st, "talk", "ada");
      a.assertEnvelope(adaPre, { ok: true, status: 200 });
      assert.match(adaPre.messages.join(" "), /Author Badge/i);

      const denied = await cli.runActionJs(st, "create", "wikipage", null, {
        title: "Missing Redlink Target",
        slug: "missing-redlink-target",
        body: "Resolved editorial link.",
        published: true,
      });
      a.assertUnlockHint(denied, { thingId: "author-badge", name: "Author Badge", verb: "use" });

      const unlock = await cli.runActionJs(st, denied.unlockHint.verb, denied.unlockHint.thingId);
      a.assertEnvelope(unlock, { ok: true, status: 200 });
      const adaMid = await cli.runActionJs(unlock.state, "talk", "ada");
      a.assertEnvelope(adaMid, { ok: true, status: 200 });
      assert.match(
        adaMid.messages.join(" "),
        /draft|redlink/i,
        "Track B P2 Ada loop missing: post-unlock Ada dialogue must guide toward drafts/redlink",
      );

      const created = await cli.runActionJs(adaMid.state, "create", "wikipage", null, {
        title: "Resolved Target",
        slug: "resolved-target",
        body: "Quest target.",
        published: true,
      });
      a.assertEnvelope(created, { ok: true, status: 201 });
      const srch = await cli.runActionJs(created.state, "search", "Resolved Target");
      assert.ok(srch.results.some((r) => r.slug === "resolved-target"));
    },
  });

  suite.test({
    id: "T3-PW-22",
    features: [11, 14, 15],
    tier: 3,
    title: "Browse category filter pills, compact <=52px header, and Wiki reader pushState/popstate cooperate",
    tags: ["pairwise", "browse", "reader", "mobile-ux"],
    fn: async () => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        const headerRect = await page.getRect("header", "header");
        assert.ok(headerRect.height <= 52, `Track B UI missing: header height ${headerRect.height} > 52px`);
        assert.equal(await page.exists("#world-picker-note"), false, "Track B UI missing: #world-picker-note still present");

        const pillClicked = await page.eval(() => {
          const btns = Array.from(
            document.querySelectorAll("#browse-content button, #browse-sitemap-sidebar button"),
          ).filter((b) => !b.closest(".record-card") && !b.inert && !b.closest("[inert]"));
          const wikiPill = btns.find((b) => /reference wiki|wiki archive/i.test(b.textContent || "") || b.dataset?.kind === "wikipage");
          if (!wikiPill) return false;
          wikiPill.click();
          return true;
        });
        assert.ok(pillClicked, "Track B UI missing: Wiki Archive / WikiPage category filter pill");

        const opened = await page.eval(() => {
          const card = Array.from(document.querySelectorAll("#browse-content .record-card")).find((c) =>
            c.textContent?.includes("Rulebook Lifecycle Reference"),
          );
          const btn = card?.querySelector("button[data-read-thing-id], button, a");
          if (!btn) return false;
          btn.click();
          return true;
        });
        assert.ok(opened, "Track B UI missing: Read trigger on filtered card");
        await page.waitFor(
          () => Boolean(document.querySelector("#browse-article-reader")),
          { timeoutMs: 2500, label: "Track B UI missing: #browse-article-reader" },
        );
        const measureOk = await page.eval(() => {
          const reader = document.querySelector("#browse-article-reader");
          const w = reader?.getBoundingClientRect().width || 999;
          return w <= 390 && /Backlinks/i.test(reader?.textContent || "");
        });
        assert.equal(measureOk, true, "Track B UI missing: reader measure / Backlinks");
        await page.goBack();
        await page.waitFor(
          () => !document.querySelector("#browse-article-reader") || document.querySelectorAll("#browse-content .record-card").length >= 2,
          { timeoutMs: 2500, label: "popstate restore Browse directory" },
        );
        page.assertClean("T3-PW-22");
      });
    },
  });

  suite.test({
    id: "T3-PW-23",
    features: [12, 14, 19],
    tier: 3,
    title: "Zero-ejection inline [[redlink]] creation updates Wiki reader Backlinks inside blog-wiki.lsl Ada loop",
    tags: ["pairwise", "redlink", "backlinks", "ada-quest"],
    fn: async () => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        const res = await page.eval(async () => {
          await window.lslApp.runAction("use", "author-badge");
          return window.lslApp.runAction("create", "post", null, {
            title: "Redlink Source Dispatch",
            slug: "redlink-source",
            body: "Pending link to [[ada-glossary-target|Ada Glossary Target]].",
            published: true,
          });
        });
        assert.equal(res?.ok, true);
        await page.waitFor(
          () => document.body.textContent.includes("Redlink Source Dispatch"),
          { timeoutMs: 2500, label: "Redlink Source Dispatch card" },
        );
        const opened = await page.eval(() => {
          const card = Array.from(document.querySelectorAll("#browse-content .record-card")).find((c) =>
            c.textContent?.includes("Redlink Source Dispatch"),
          );
          const btn = card?.querySelector("button[data-read-thing-id], button, a");
          if (!btn) return false;
          btn.click();
          return true;
        });
        assert.ok(opened, "Track B UI missing: Read button for Redlink Source Dispatch");
        await page.waitFor(
          () => Boolean(document.querySelector("#browse-article-reader a.wikilink-missing")),
          { timeoutMs: 2500, label: "Track B UI missing: a.wikilink-missing in #browse-article-reader" },
        );
        await page.click("#browse-article-reader a.wikilink-missing", { label: "inline redlink" });
        await page.waitFor(
          () => Boolean(document.querySelector("dialog[open] textarea, #browse-content form textarea")),
          { timeoutMs: 2500, label: "Track B UI missing: inline redlink composer" },
        );
        assert.equal(await page.eval(() => window.lslApp.getMode()), "browse");
        page.assertClean("T3-PW-23");
      });
    },
  });

  suite.test({
    id: "T3-PW-24",
    features: [15, 16, 17],
    tier: 3,
    title: "Compact <=52px header, 56px bottom tab bar, scroll-snap inert isolation, and mobile stage hotspots cooperate",
    tags: ["pairwise", "mobile-ux", "scroll-snap"],
    fn: async () => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar" }, async (page) => {
        const headerRect = await page.getRect("header", "header");
        assert.ok(headerRect.height <= 52, `Track B UI missing: header height ${headerRect.height}px > 52px`);

        const tabBar = await page.eval(() => {
          const nav = document.querySelector("[role='tablist'], nav.bottom-tabs, nav.mobile-tab-bar, .bottom-tab-bar");
          if (!nav) return null;
          const r = nav.getBoundingClientRect();
          const tabs = Array.from(nav.querySelectorAll("[role='tab'], button")).map((t) => t.dataset?.mode || "");
          return { height: r.height, tabs };
        });
        assert.ok(tabBar && tabBar.height <= 56 && tabBar.tabs.length >= 3, "Track B UI missing: 56px bottom tab bar");

        const pagerSel = await page.eval(() => {
          const cands = ["#mode-pager", ".mode-pager", ".modes-pager", ".mode-track", "#main-content"];
          for (const sel of cands) {
            const el = document.querySelector(sel);
            if (el && getComputedStyle(el).scrollSnapType !== "none") return sel;
          }
          return null;
        });
        assert.ok(pagerSel, "Track B UI missing: CSS scroll-snap mode pager");

        assert.equal(await page.isInert("#browse-view", "#browse-view"), true, "Off-screen #browse-view must be inert");
        await page.swipeTrack(pagerSel, 0, { touch: true, settleMs: 600 });
        await page.waitFor(
          () => window.lslApp.getMode() === "browse",
          { timeoutMs: 2500, label: "swipe to Wiki mode" },
        );
        assert.equal(await page.isInert("#adventure-view", "#adventure-view"), true, "Off-screen #adventure-view must be inert");

        await page.tap("[role='tab'][data-mode='adventure'], button[data-mode='adventure']", { label: "Adventure bottom tab" });
        await page.waitFor(
          () => window.lslApp.getMode() === "adventure",
          { timeoutMs: 2500, label: "switch back to Adventure" },
        );
        const tagVisible = await page.eval(() =>
          Array.from(document.querySelectorAll("#hotspot-layer .hotspot-tag")).some(
            (el) => getComputedStyle(el).display !== "none" && el.getBoundingClientRect().width > 0,
          ),
        );
        assert.equal(tagVisible, true, "Track B UI missing: readable mobile stage hotspot tags");
        page.assertClean("T3-PW-24");
      });
    },
  });

  suite.test({
    id: "T3-PW-25",
    features: [11, 14, 18],
    tier: 3,
    title: "Browse clean excerpts, category pills, and article backlinks match published SSR /u/:handle/:slug and /p/:slug",
    tags: ["pairwise", "ssr", "browse", "reader"],
    fn: async ({ cli }) => {
      const h = edge.createEdgeHarness();
      try {
        const reg = await h.registerPasskeyUser({ handle: "ada_ssr", displayName: "Ada" });
        const blogLsl = cli.readRepoFile("examples/blog-wiki.lsl");
        await h.createPublishedSite({
          cookie: reg.cookie,
          slug: "ada-gazette",
          worldTemplate: "blog-wiki",
          lslSource: blogLsl,
          published: true,
        });
        const staticFiles = await renderTalSiteFiles({
          cli,
          lslSource: blogLsl,
          worldTemplate: "blog-wiki",
          baseSitePath: "/u/ada_ssr/ada-gazette",
          staticMode: false,
          interactive: true,
          siteParam: "@ada_ssr/ada-gazette",
          csp: "self",
        });
        const upRes = await h.requestJson("/api/sites/ada-gazette/static", {
          method: "PUT",
          cookie: reg.cookie,
          body: { files: staticFiles },
        });
        assert.equal(upRes.status, 200);

        await edge.withSsrBrowserPage(h, { width: 390, height: 844 }, async (ssrPage) => {
          await ssrPage.goto("/u/ada_ssr/ada-gazette");
          const ssrState = await ssrPage.evaluate(() => {
            const cards = Array.from(document.querySelectorAll("#pub-cards article.card, main article.card"));
            const hasSearch = Boolean(document.querySelector("input[type='search'], #pub-search-input, input[placeholder*='filter' i], input[placeholder*='search' i]"));
            const tabs = document.querySelectorAll(".handbook-sidebar section, .handbook-sidebar a, [data-filter], [role='tab']").length;
            const rawLeaks = cards.some((c) => /##|\[\[|Slug:|published:/i.test(c.textContent || ""));
            return { cardCount: cards.length, hasSearch, tabs, rawLeaks };
          });
          assert.ok(ssrState.cardCount >= 2);
          assert.equal(ssrState.hasSearch, true, "Static handbook missing instant search input");
          assert.ok(ssrState.tabs >= 2, "Static handbook missing sidebar section links");
          assert.equal(ssrState.rawLeaks, false, "Static cards must render clean prose without raw sigils/chrome");

          await ssrPage.goto("/u/ada_ssr/ada-gazette/p/rulebook-lifecycle");
          const articleCheck = await ssrPage.evaluate(() => {
            const main = document.querySelector("article, main");
            const width = main?.getBoundingClientRect().width || 999;
            return {
              backlinkCount: document.querySelectorAll(".backlinks-list a").length,
              hasHomeLink: Boolean(document.querySelector("a[href='/u/ada_ssr/ada-gazette']")),
              widthOk: width <= 390,
            };
          });
          assert.ok(articleCheck.backlinkCount >= 1, "Expected >= 1 incoming link in .backlinks-list");
          assert.equal(articleCheck.hasHomeLink, true);
          assert.equal(articleCheck.widthOk, true);
          assert.deepEqual(ssrPage.pageErrors, []);
        });
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "T3-PW-26",
    features: [12, 14, 18],
    tier: 3,
    title: "Resolved redlink page saved via Edge API appears on SSR index and /p/:slug Backlinks immediately",
    tags: ["pairwise", "ssr", "redlink", "backlinks"],
    fn: async ({ cli }) => {
      const h = edge.createEdgeHarness();
      try {
        const reg = await h.registerPasskeyUser({ handle: "ada_redlink", displayName: "Ada" });
        await h.createPublishedSite({
          cookie: reg.cookie,
          slug: "redlink-wiki",
          worldTemplate: "custom",
          lslSource: MINI_WIKI_LSL,
          published: true,
        });

        const createRes = await h.requestJson("/api/sites/redlink-wiki/action", {
          method: "PUT",
          cookie: reg.cookie,
          body: {
            verb: "create",
            direct: "wikipage",
            payload: {
              title: "Missing Topic",
              slug: "missing-topic",
              body: "## Resolved\n\nLinked from [[page-alpha|Page Alpha]].",
              published: true,
            },
          },
        });
        assert.ok(createRes.status === 200 || createRes.status === 201, `Expected 200/201 creating page, got ${createRes.status}`);

        const siteJson = await h.requestJson("/api/sites/redlink-wiki", { cookie: reg.cookie });
        assert.equal(siteJson.status, 200);
        const stState = siteJson.json?.site?.state || {};
        const d1Things = Array.isArray(stState.things) ? stState.things : Object.values(stState.things || {});
        const staticFiles = await renderTalSiteFiles({
          cli,
          title: "Gazette Wiki",
          subtitle: "Portable test wiki",
          intro: "Welcome to Gazette Wiki.",
          things: d1Things,
          routes: stState.rooms || [],
          baseSitePath: "/u/ada_redlink/redlink-wiki",
          staticMode: false,
          interactive: true,
          siteParam: "@ada_redlink/redlink-wiki",
          csp: "self",
        });
        const upRes = await h.requestJson("/api/sites/redlink-wiki/static", {
          method: "PUT",
          cookie: reg.cookie,
          body: { files: staticFiles },
        });
        assert.equal(upRes.status, 200);

        const indexHtml = await h.requestText("/u/ada_redlink/redlink-wiki", { headers: { accept: "text/html" } });
        assert.equal(indexHtml.status, 200);
        assert.ok(indexHtml.text.includes("Missing Topic"), "New published page must appear on static index");
        assert.equal(indexHtml.text.includes("## Resolved"), false, "Clean excerpt must strip ##");
        const gridStart = indexHtml.text.indexOf('id="pub-cards"');
        assert.ok(gridStart !== -1, "Expected #pub-cards in static HTML");
        const gridEnd = indexHtml.text.indexOf("</section>", gridStart);
        const gridSlice = indexHtml.text.slice(gridStart, gridEnd === -1 ? undefined : gridEnd);
        assert.equal(
          /<h2\b[^>]*>\s*Resolved\s*<\/h2>/i.test(gridSlice),
          false,
          "Index cards must render clean excerpts instead of full <h2> markdown body",
        );
        assert.equal(
          gridSlice.includes("<strong>slug:</strong>"),
          false,
          "Index cards must strip raw <strong>slug:</strong> metadata",
        );
        assert.equal(
          gridSlice.includes("<strong>published:</strong>"),
          false,
          "Index cards must strip raw <strong>published:</strong> metadata",
        );
        assert.match(
          gridSlice,
          /Resolved\s+Linked from Page Alpha/i,
          "Index card must render clean plain-text excerpt",
        );

        const targetHtml = await h.requestText("/u/ada_redlink/redlink-wiki/p/missing-topic", {
          headers: { accept: "text/html" },
        });
        assert.equal(targetHtml.status, 200);
        assert.match(targetHtml.text, /Incoming Links/i);
        assert.ok(targetHtml.text.includes("/u/ada_redlink/redlink-wiki/p/page-alpha"));
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "T3-PW-27",
    features: [13, 15, 16, 17, 18],
    tier: 3,
    title: "Published SSR header omits dev clutter and deep-links cleanly into <=52px/56px mobile shell",
    tags: ["pairwise", "ssr", "mobile-ux", "deep-link"],
    fn: async ({ cli }) => {
      const h = edge.createEdgeHarness();
      try {
        const reg = await h.registerPasskeyUser({ handle: "ada_link", displayName: "Ada" });
        const barLsl = cli.readRepoFile("examples/leftys-crud-bar.lsl");
        await h.createPublishedSite({
          cookie: reg.cookie,
          slug: "link-bar",
          worldTemplate: "leftys-bar",
          lslSource: barLsl,
          published: true,
        });
        const staticFiles = await renderTalSiteFiles({
          cli,
          lslSource: barLsl,
          worldTemplate: "leftys-bar",
          baseSitePath: "/u/ada_link/link-bar",
          staticMode: false,
          interactive: true,
          siteParam: "@ada_link/link-bar",
          csp: "self",
        });
        const upRes = await h.requestJson("/api/sites/link-bar/static", {
          method: "PUT",
          cookie: reg.cookie,
          body: { files: staticFiles },
        });
        assert.equal(upRes.status, 200);

        await edge.withSsrBrowserPage(h, { width: 390, height: 844 }, async (page) => {
          await page.goto("/u/ada_link/link-bar");
          const ssrCheck = await page.evaluate(() => {
            const headerTxt = document.querySelector("header")?.textContent || "";
            const hasDevClutter = /View JSON Snapshot|MCP Endpoint/i.test(headerTxt);
            const wizardLink = document.querySelector("a[href*='mode=wizard']")?.getAttribute("href") || "";
            return { hasDevClutter, wizardLink };
          });
          assert.equal(ssrCheck.hasDevClutter, false, "Static header must omit dev links");
          assert.ok(ssrCheck.wizardLink.includes("mode=wizard"), "Expected Studio wizard deep-link on published page");

          await page.goto("/?site=%40ada_link%2Flink-bar&mode=adventure");
          await page.waitFor(
            () =>
              Boolean(window.lslApp?.isBootReady?.()) &&
              window.lslApp?.getMode?.() === "adventure" &&
              document.querySelectorAll("#hotspot-layer .hotspot-tag").length > 0,
            { timeoutMs: 10000, label: "adventure deep-link boot & hotspots" },
          );
          const mobileCheck = await page.evaluate(() => {
            const hdr = document.querySelector("header")?.getBoundingClientRect();
            const tabBar = document.querySelector("[role='tablist'], nav.bottom-tabs, nav.mobile-tab-bar, .bottom-tab-bar")?.getBoundingClientRect();
            const overflow = document.documentElement.scrollWidth > window.innerWidth;
            const hotspotVisible = Array.from(document.querySelectorAll("#hotspot-layer .hotspot-tag")).some(
              (el) => getComputedStyle(el).display !== "none",
            );
            return {
              hdrH: hdr?.height || 999,
              tabH: tabBar?.height || 999,
              hasTabBar: Boolean(tabBar),
              overflow,
              hotspotVisible,
            };
          });
          assert.ok(mobileCheck.hdrH <= 52, `Track B UI missing: mobile header ${mobileCheck.hdrH}px > 52px`);
          assert.ok(mobileCheck.hasTabBar && mobileCheck.tabH <= 56, "Track B UI missing: 56px bottom tab bar");
          assert.equal(mobileCheck.overflow, false, "No horizontal overflow");
          assert.equal(mobileCheck.hotspotVisible, true, "Track B UI missing: readable mobile hotspots");
          assert.deepEqual(page.pageErrors, []);
        });
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "T3-PW-28",
    features: [14, 18, 19],
    tier: 3,
    title: "Completing blog-wiki.lsl Ada editorial loop persists cleanly to static /u/:handle/:slug and /p/:slug backlinks",
    tags: ["pairwise", "static", "ada-quest", "backlinks"],
    fn: async ({ cli }) => {
      const blogLsl = cli.readRepoFile("examples/blog-wiki.lsl");
      let st = await cli.initCustomWorldJs(blogLsl, "blog-wiki");
      const badgeJs = await cli.runActionJs(st, "use", "author-badge");
      assert.equal(badgeJs.ok, true);
      st = badgeJs.state;

      const adaMidJs = await cli.runActionJs(st, "talk", "ada");
      assert.equal(adaMidJs.ok, true);
      st = adaMidJs.state;
      assert.match(
        (adaMidJs.messages || []).join(" "),
        /draft|redlink/i,
        "Ada dialogue after author-badge unlock must reference draft/redlink",
      );

      const createTargetJs = await cli.runActionJs(st, "create", "wikipage", null, {
        title: "Quest Glossary",
        slug: "quest-glossary",
        body: "Linked from [[wasm-bundle-roadmap|WASM Bundle Roadmap]].",
        published: true,
      });
      assert.equal(createTargetJs.ok, true);
      st = createTargetJs.state;

      const resolveRedlinkJs = await cli.runActionJs(st, "create", "wikipage", null, {
        title: "WASM Target Notes",
        slug: "wasm-target-notes",
        body: "Target architecture notes resolving the pending redlink.",
        published: true,
      });
      assert.equal(resolveRedlinkJs.ok, true);
      st = resolveRedlinkJs.state;

      const publishDraftJs = await cli.runActionJs(st, "update", "wasm-roadmap-draft", null, { published: true });
      assert.equal(publishDraftJs.ok, true);
      st = publishDraftJs.state;

      const adaDoneJs = await cli.runActionJs(st, "talk", "ada");
      assert.equal(adaDoneJs.ok, true);
      assert.match(
        (adaDoneJs.messages || []).join(" "),
        /nods in approval|published live/i,
        "Expected final Ada dialogue confirming redlink resolved and WASM Bundle Roadmap published",
      );

      const h = edge.createEdgeHarness();
      try {
        const reg = await h.registerPasskeyUser({ handle: "ada_quest", displayName: "Ada" });
        await h.createPublishedSite({
          cookie: reg.cookie,
          slug: "ada-quest-wiki",
          worldTemplate: "blog-wiki",
          lslSource: blogLsl,
          published: true,
        });

        const createTarget = await h.requestJson("/api/sites/ada-quest-wiki/action", {
          method: "PUT",
          cookie: reg.cookie,
          body: {
            verb: "create",
            direct: "wikipage",
            payload: {
              title: "Quest Glossary",
              slug: "quest-glossary",
              body: "Linked from [[wasm-bundle-roadmap|WASM Bundle Roadmap]].",
              published: true,
            },
          },
        });
        assert.ok(createTarget.status === 200 || createTarget.status === 201);

        const resolveRedlink = await h.requestJson("/api/sites/ada-quest-wiki/action", {
          method: "PUT",
          cookie: reg.cookie,
          body: {
            verb: "create",
            direct: "wikipage",
            payload: {
              title: "WASM Target Notes",
              slug: "wasm-target-notes",
              body: "Target architecture notes resolving the pending redlink.",
              published: true,
            },
          },
        });
        assert.ok(resolveRedlink.status === 200 || resolveRedlink.status === 201);

        const publishDraft = await h.requestJson("/api/sites/ada-quest-wiki/action", {
          method: "PUT",
          cookie: reg.cookie,
          body: {
            verb: "update",
            direct: "wasm-roadmap-draft",
            payload: { published: true },
          },
        });
        assert.equal(publishDraft.status, 200);

        const siteJson = await h.requestJson("/api/sites/ada-quest-wiki", { cookie: reg.cookie });
        assert.equal(siteJson.status, 200);
        const stState = siteJson.json?.site?.state || {};
        const d1Things = Array.isArray(stState.things) ? stState.things : Object.values(stState.things || {});
        const staticFiles = await renderTalSiteFiles({
          cli,
          title: "Blog & Wiki",
          things: d1Things,
          routes: stState.rooms || [],
          baseSitePath: "/u/ada_quest/ada-quest-wiki",
          staticMode: false,
          interactive: true,
          siteParam: "@ada_quest/ada-quest-wiki",
          csp: "self",
        });
        const upRes = await h.requestJson("/api/sites/ada-quest-wiki/static", {
          method: "PUT",
          cookie: reg.cookie,
          body: { files: staticFiles },
        });
        assert.equal(upRes.status, 200);

        const indexHtml = await h.requestText("/u/ada_quest/ada-quest-wiki", { headers: { accept: "text/html" } });
        assert.equal(indexHtml.status, 200);
        assert.ok(indexHtml.text.includes("Quest Glossary"));
        assert.ok(indexHtml.text.includes("WASM Bundle Roadmap"));

        const roadmapHtml = await h.requestText("/u/ada_quest/ada-quest-wiki/p/wasm-bundle-roadmap", {
          headers: { accept: "text/html" },
        });
        assert.equal(roadmapHtml.status, 200);
        assert.match(roadmapHtml.text, /Incoming Links/i, "Expected Incoming Links on /p/wasm-bundle-roadmap");
        assert.match(
          roadmapHtml.text,
          /<a[^>]+href="\/u\/ada_quest\/ada-quest-wiki\/p\/quest-glossary"[^>]*>Quest Glossary<\/a>/,
          "Expected backlink anchor to Quest Glossary on /p/wasm-bundle-roadmap",
        );

        const targetHtml = await h.requestText("/u/ada_quest/ada-quest-wiki/p/quest-glossary", {
          headers: { accept: "text/html" },
        });
        assert.equal(targetHtml.status, 200);
        assert.ok(targetHtml.text.includes("Quest Glossary"));
      } finally {
        h.close();
      }
    },
  });

  // =========================================================================
  // Group 3, 4, 5: Track C Step-up, Vault, AI, R2, Static Bundle & Deployers (T3-PW-29 .. T3-PW-33)
  // =========================================================================

  suite.test({
    id: "T3-PW-29",
    features: [3, 21, 22],
    tier: 3,
    title: "Thing visual-prompt and map kind (isMap) preserve across BYOK AI image/draft proxy without state mutation",
    tags: ["pairwise", "map", "vault", "ai"],
    fn: async ({ cli }) => {
      const st = await cli.initCustomWorldJs(MAP_SUBKIND_COLLISION_LSL, "map-ai-check");
      const sc = await cli.getSceneJs(st);
      const atlasPrompt = sc.allThings.find((t) => t.id === "field-atlas")?.visualPrompt;
      assert.ok(atlasPrompt, "Expected Field Atlas visualPrompt in IR");

      const h = edge.createEdgeHarness();
      try {
        assert.equal(h.db.hasTable("user_secrets"), true, "Track C1 table user_secrets missing");
        const reg = await h.registerPasskeyUser({ handle: "ada_map_ai", displayName: "Ada" });
        await h.createPublishedSite({
          cookie: reg.cookie,
          slug: "map-ai-site",
          worldTemplate: "custom",
          lslSource: MAP_SUBKIND_COLLISION_LSL,
          published: true,
        });
        await vaultKey(h, reg, "gemini", TEST_KEY_GEMINI);
        await vaultKey(h, reg, "openrouter", TEST_KEY_OPENROUTER);
        const aiStepUp = await h.performStepUp({
          cookie: reg.cookie,
          authenticator: reg.authenticator,
          scope: "ai_generate",
        });
        assert.equal(aiStepUp.status, 200, `Expected ai_generate step-up 200, got ${aiStepUp.status}`);

        const siteBefore = await h.requestJson("/api/sites/map-ai-site", { cookie: reg.cookie });
        assert.equal(siteBefore.status, 200);

        await edge.withMockedFetch(
          async (req) => {
            if (req.hostname === "generativelanguage.googleapis.com") {
              return {
                status: 200,
                json: {
                  id: "inter-webp",
                  status: "completed",
                  outputs: [{ type: "image", mime_type: "image/webp", data: Buffer.from(VALID_WEBP_BYTES).toString("base64") }],
                },
              };
            }
            if (req.hostname === "openrouter.ai") {
              return {
                status: 200,
                json: {
                  id: "cmpl-1",
                  model: "anthropic/claude-3.5-sonnet",
                  choices: [{ index: 0, message: { role: "assistant", content: "## Atlas Draft\n\nSurveyed routes." } }],
                },
              };
            }
            return { status: 404, json: { error: "unexpected" } };
          },
          async () => {
            const imgRes = await h.requestJson("/api/ai/generate-image", {
              method: "POST",
              cookie: aiStepUp.combinedCookie,
              headers: aiStepUp.grantHeaders,
              body: { siteSlug: "map-ai-site", assetKind: "sprite", model: "gemini-3.1-flash-image", prompt: atlasPrompt },
            });
            assert.equal(imgRes.status, 200, `Expected 200 generate-image, got ${imgRes.status}`);
            assert.equal(imgRes.json?.asset?.mimeType, "image/webp");

            const draftRes = await h.requestJson("/api/ai/generate-draft", {
              method: "POST",
              cookie: aiStepUp.combinedCookie,
              headers: aiStepUp.grantHeaders,
              body: { provider: "openrouter", model: "anthropic/claude-3.5-sonnet", prompt: "Draft atlas entry" },
            });
            assert.equal(draftRes.status, 200, `Expected 200 generate-draft, got ${draftRes.status}`);
            assert.ok(draftRes.json?.content?.includes("Atlas Draft"));
          },
        );

        const siteAfter = await h.requestJson("/api/sites/map-ai-site", { cookie: reg.cookie });
        assert.equal(siteAfter.json?.site?.version, siteBefore.json?.site?.version, "AI proxy must never mutate site state");
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "T3-PW-30",
    features: [2, 18, 20, 22],
    tier: 3,
    title: "Step-up AI R2 asset:<id> serves cleanly with nosniff and integrates into SSR /u/:handle/:slug rendering",
    tags: ["pairwise", "step-up", "r2", "ssr"],
    fn: async ({ cli }) => {
      const h = edge.createEdgeHarness();
      try {
        assert.equal(h.db.hasTable("step_up_grants"), true, "Track C1 table step_up_grants missing");
        const reg = await h.registerPasskeyUser({ handle: "ada_r2_ssr", displayName: "Ada" });
        await h.createPublishedSite({
          cookie: reg.cookie,
          slug: "r2-ssr-site",
          worldTemplate: "custom",
          lslSource: MINI_WIKI_LSL,
          published: true,
        });
        const staticFiles = await renderTalSiteFiles({
          cli,
          lslSource: MINI_WIKI_LSL,
          baseSitePath: "/u/ada_r2_ssr/r2-ssr-site",
          staticMode: false,
          interactive: true,
          csp: "self",
        });
        const upRes = await h.requestJson("/api/sites/r2-ssr-site/static", {
          method: "PUT",
          cookie: reg.cookie,
          body: { files: staticFiles },
        });
        assert.equal(upRes.status, 200);
        await vaultKey(h, reg, "gemini", TEST_KEY_GEMINI);

        const stepUp = await h.performStepUp({
          cookie: reg.cookie,
          authenticator: reg.authenticator,
          scope: "ai_generate",
        });
        assert.equal(stepUp.status, 200, `Expected ai_generate step-up 200, got ${stepUp.status}`);

        await edge.withMockedFetch(
          async () => ({
            status: 200,
            json: {
              id: "inter-png",
              status: "completed",
              outputs: [{ type: "image", mime_type: "image/png", data: Buffer.from(VALID_PNG_BYTES).toString("base64") }],
            },
          }),
          async () => {
            const gen = await h.requestJson("/api/ai/generate-image", {
              method: "POST",
              cookie: stepUp.combinedCookie,
              headers: stepUp.grantHeaders,
              body: {
                siteSlug: "r2-ssr-site",
                roomId: "editorial-desk",
                model: "gemini-3.1-flash-image",
                prompt: "Warm editorial desk",
              },
            });
            assert.equal(gen.status, 200, `Expected 200 generate-image, got ${gen.status}`);
            const assetId = gen.json?.asset?.id;
            assert.ok(assetId);
            const assetRes = await h.requestRaw(`/u/ada_r2_ssr/r2-ssr-site/assets/${assetId}`);
            assert.equal(assetRes.status, 200);
            assert.equal(assetRes.headers.get("x-content-type-options"), "nosniff");
          },
        );

        const ssrRes = await h.requestText("/u/ada_r2_ssr/r2-ssr-site", { headers: { accept: "text/html" } });
        assert.equal(ssrRes.status, 200);
        assert.equal(ssrRes.headers.get("x-content-type-options"), "nosniff");
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "T3-PW-31",
    features: [20, 21, 22, 24],
    tier: 3,
    title: "Step-up scope separation (vault_write vs deploy) gates BYOK vault, AI proxy, and all 3 permanent deployers",
    tags: ["pairwise", "step-up", "vault", "deploy"],
    fn: async ({ cli }) => {
      const h = edge.createEdgeHarness();
      try {
        assert.equal(h.db.hasTable("step_up_grants"), true, "Track C1 table step_up_grants missing");
        const reg = await h.registerPasskeyUser({ handle: "ada_deploy", displayName: "Ada" });
        await h.createPublishedSite({
          cookie: reg.cookie,
          slug: "perm-site",
          worldTemplate: "custom",
          lslSource: MINI_WIKI_LSL,
          published: true,
        });
        const staticFiles = await renderTalSiteFiles({
          cli,
          lslSource: MINI_WIKI_LSL,
          baseSitePath: ".",
          staticMode: true,
        });
        const upRes = await h.requestJson("/api/sites/perm-site/static", {
          method: "PUT",
          cookie: reg.cookie,
          body: { files: staticFiles },
        });
        assert.equal(upRes.status, 200);

        const badUv = await h.performStepUp({
          cookie: reg.cookie,
          authenticator: reg.authenticator,
          scope: "vault_write",
          uv: false,
        });
        assert.equal(badUv.ok, false, "Step-up with uv: false must fail");

        const { stepUp: vaultGrant } = await vaultKey(h, reg, "gemini", TEST_KEY_GEMINI);
        await vaultKey(h, reg, "github_pages", TEST_KEY_GH_PAGES, { owner: "ada", repo: "gazette", branch: "gh-pages" });
        await vaultKey(h, reg, "cloudflare_pages", TEST_KEY_CF_PAGES, { accountId: "acct_123", projectName: "gazette" });
        await vaultKey(h, reg, "neocities", TEST_KEY_NEOCITIES, { sitename: "adagazette" });

        const listKeys = await h.requestJson("/api/vault/keys", { cookie: reg.cookie });
        assert.equal(listKeys.status, 200);
        assert.equal(listKeys.text.includes(TEST_KEY_GEMINI), false);

        const wrongScopeDeploy = await h.requestJson("/api/sites/perm-site/deploy/cloudflare-pages", {
          method: "POST",
          cookie: vaultGrant.combinedCookie,
          headers: vaultGrant.grantHeaders,
          body: { accountId: "acct_123", projectName: "gazette" },
        });
        assert.equal(wrongScopeDeploy.status, 403, "vault_write grant must not authorize deploy");

        const deployGrant = await h.performStepUp({
          cookie: reg.cookie,
          authenticator: reg.authenticator,
          scope: "deploy",
        });
        assert.equal(deployGrant.status, 200, `Expected deploy step-up 200, got ${deployGrant.status}`);

        await edge.withMockedFetch(
          async (req) => {
            if (req.hostname === "api.cloudflare.com") {
              return { status: 200, json: { success: true, result: { id: "cf-dep-1", url: "https://gazette.pages.dev" } } };
            }
            if (req.hostname === "neocities.org") {
              return { status: 200, json: { result: "success", message: "uploaded" } };
            }
            return { status: 404, json: { error: "unexpected" } };
          },
          async (ctrl) => {
            const ghRes = await h.requestJson("/api/sites/perm-site/deploy/github-pages", {
              method: "POST",
              cookie: deployGrant.combinedCookie,
              headers: deployGrant.grantHeaders,
              body: { owner: "ada", repo: "gazette", branch: "gh-pages" },
            });
            assert.equal(ghRes.status, 400, `Removed GitHub Pages proxy must return 400, got ${ghRes.status}`);
            assert.equal(ghRes.json?.code, "GITHUB_PAGES_PROXY_REMOVED");

            const cfRes = await h.requestJson("/api/sites/perm-site/deploy/cloudflare-pages", {
              method: "POST",
              cookie: deployGrant.combinedCookie,
              headers: deployGrant.grantHeaders,
              body: { accountId: "acct_123", projectName: "gazette" },
            });
            assert.ok(cfRes.status === 200 || cfRes.status === 201, `CF Pages deploy failed: ${cfRes.status}`);

            const neoRes = await h.requestJson("/api/sites/perm-site/deploy/neocities", {
              method: "POST",
              cookie: deployGrant.combinedCookie,
              headers: deployGrant.grantHeaders,
              body: { sitename: "adagazette" },
            });
            assert.ok(neoRes.status === 200 || neoRes.status === 201, `Neocities deploy failed: ${neoRes.status}`);

            ctrl.assertNoSecretsLeaked([TEST_KEY_GH_PAGES, TEST_KEY_CF_PAGES, TEST_KEY_NEOCITIES]);
            const listDeps = await h.requestJson("/api/sites/perm-site/deployments", { cookie: reg.cookie });
            assert.equal(listDeps.status, 200);
            assert.ok((listDeps.json?.deployments || []).length >= 2);
          },
        );
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "T3-PW-32",
    features: [5, 21, 23, 24],
    tier: 3,
    title: "Browser #vault-dialog and auth/vault.js support zero-key static-bundle.js export with markdownExcerpt while gating permanent deploy",
    tags: ["pairwise", "vault-ui", "static-bundle", "markdown"],
    fn: async ({ cli }) => {
      assertStaticBundleExists(cli);
      assertVaultModuleExists(cli);
      const html = cli.readRepoFile("adapters/browser/web/index.html");
      assert.ok(html.includes('id="vault-dialog"'), "Expected #vault-dialog in index.html");
      const vaultSrc = cli.readRepoFile("adapters/browser/web/auth/vault.js");
      assert.equal(/localStorage\.setItem|sessionStorage\.setItem|document\.cookie\s*=/.test(vaultSrc), false, "vault.js must never persist secrets in browser storage");

      const mod = await cli.loadRepoModule("adapters/browser/web/static-bundle.js");
      const compiler = resolveStaticBundleCompiler(mod);
      assert.equal(typeof compiler, "function");
      const input = await buildBundleInputFromLsl(cli, MINI_WIKI_LSL, "zero-key-ui");
      const files = normalizeStaticBundleFiles(await compiler(input));
      assert.ok(files.has("manifest.json") && files.has(".nojekyll") && files.has("snapshot.json") && files.has("world.lsl"));
      const talFiles = await renderTalSiteFiles({
        cli,
        lslSource: MINI_WIKI_LSL,
        baseSitePath: ".",
        staticMode: true,
      });
      const indexHtml = talFiles["index.html"].content;
      assert.equal(indexHtml.includes("## Alpha Heading"), false);
      assert.equal(indexHtml.includes("[[page-beta"), false);
    },
  });

  suite.test({
    id: "T3-PW-33",
    features: [9, 10, 11, 16, 18, 23],
    tier: 3,
    title: "All 5 migrated examples/*.lsl + custom world share mobile tab bar/Browse pills, SSR, and static-bundle.js with zero worldId branches",
    tags: ["pairwise", "examples", "generic", "mobile-ux", "ssr", "static-bundle"],
    fn: async ({ cli }) => {
      assertStaticBundleExists(cli);
      const bundleMod = await cli.loadRepoModule("adapters/browser/web/static-bundle.js");
      const compiler = resolveStaticBundleCompiler(bundleMod);
      assert.equal(typeof compiler, "function");

      const h = edge.createEdgeHarness();
      try {
        const reg = await h.registerPasskeyUser({ handle: "ada_parity", displayName: "Ada" });
        for (const ex of EXAMPLE_WORLDS) {
          const src = cli.readRepoFile(ex.file);
          const input = await buildBundleInputFromLsl(cli, src, ex.id);
          const files = normalizeStaticBundleFiles(await compiler(input));
          assert.ok(files.has("manifest.json") && files.has("snapshot.json") && files.has("world.lsl"), `${ex.id} source-pack bundle incomplete`);
          const manifest = JSON.parse(asUtf8Text(files.get("manifest.json")));
          assert.equal(manifest.start_url, "./");

          await h.createPublishedSite({
            cookie: reg.cookie,
            slug: `pub-${ex.id}`,
            worldTemplate: ex.id,
            lslSource: src,
            published: true,
          });
          const staticFiles = await renderTalSiteFiles({
            cli,
            lslSource: src,
            worldTemplate: ex.id,
            baseSitePath: `/u/ada_parity/pub-${ex.id}`,
            staticMode: false,
            interactive: true,
            csp: "self",
          });
          const upRes = await h.requestJson(`/api/sites/pub-${ex.id}/static`, {
            method: "PUT",
            cookie: reg.cookie,
            body: { files: staticFiles },
          });
          assert.equal(upRes.status, 200);
          const ssrRes = await h.requestText(`/u/ada_parity/pub-${ex.id}`, { headers: { accept: "text/html" } });
          assert.equal(ssrRes.status, 200);
          assert.match(ssrRes.text, /<input[^>]+(type="search"|id="pub-search[^"]*")/i, `${ex.id} static page missing instant search`);
        }
      } finally {
        h.close();
      }

      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki" }, async (page) => {
        const tabCount = await page.eval(
          () => document.querySelectorAll("[role='tablist'] [role='tab'], .bottom-tab-bar button").length,
        );
        assert.ok(tabCount >= 3, "Track B UI missing: 3-tab mobile bottom bar");
        const customRes = await page.eval(async (lsl) => window.lslApp.loadCustomWorld(lsl, "custom-parity-99"), MINI_WIKI_LSL);
        assert.equal(customRes?.ok, true);
        await ensureModeActive(page, "browse");
        const pills = await page.eval(() =>
          Array.from(document.querySelectorAll("#browse-content button")).filter((b) => {
            if (b.closest(".record-card") || b.inert || b.closest("[inert]")) return false;
            const txt = (b.textContent || "").trim();
            return (
              b.hasAttribute("aria-pressed") ||
              /^(all|current\s+route)\b/i.test(txt) ||
              /editorial\s+desk|wiki\s+archive/i.test(txt)
            );
          }).length,
        );
        assert.ok(pills >= 1, "Track B UI missing: Browse category pills on custom world");
        page.assertClean("T3-PW-33");
      });
    },
  });
}
