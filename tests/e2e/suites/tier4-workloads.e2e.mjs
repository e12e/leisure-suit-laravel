import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import * as browser from "../lib/browser-harness.mjs";
import * as edge from "../lib/edge-harness.mjs";

const EXAMPLE_WORLDS = [
  { id: "leftys-bar", file: "examples/leftys-crud-bar.lsl", mapId: "bar-map", defaultMode: "adventure" },
  { id: "blog-wiki", file: "examples/blog-wiki.lsl", mapId: "table-of-contents", defaultMode: "browse" },
  { id: "tiny-linkedin", file: "examples/tiny-linkedin.lsl", mapId: "yellow-pages", defaultMode: "browse" },
  { id: "oregon-trail", file: "examples/oregon-trail.lsl", mapId: "trail-map", defaultMode: "adventure" },
  { id: "where-is-larry", file: "examples/where-in-the-world-is-larry.lsl", mapId: "world-atlas", defaultMode: "adventure" },
  { id: "rss-reader", file: "examples/rss-reader.lsl", mapId: "feed-index", defaultMode: "browse" },
];

const OBSERVATORY_WORLD_LSL = `#lang lsl

Title is "Midnight Observatory".
Subtitle is "Astronomical Plates & Field Notes".
Intro is "Welcome to the Midnight Observatory.".
Default mode is "browse".
Default scope is "all".
Theme is "noir".
Map title is "Observatory Chart".
Soundtrack is "pina-colada-cove".
Status shows WikiPage and Instrument.

Include "wiki".

An Instrument is a kind of thing.
An Instrument has a text called calibration.

Observatory Deck is a room at "/deck".
The description of Observatory Deck is "Open-air brass terrace under clear skies.".
The backdrop of Observatory Deck is "asset:sky-plate-01".
The soundtrack of Observatory Deck is "concorde-first-class".
The visual prompt of Observatory Deck is "16:9 noir rooftop observatory deck under starlight".
The exit north of Observatory Deck is at 42, 16 size 16 by 24.

Telescope Dome is a room at "/dome".
Telescope Dome is north of Observatory Deck.
The description of Telescope Dome is "Rotating copper dome housing the refractor.".
The backdrop of Telescope Dome is "dome.svg".
The soundtrack of Telescope Dome is "mach2-midnight".
The visual prompt of Telescope Dome is "16:9 copper telescope dome interior".
The exit south of Telescope Dome is at 44, 80 size 14 by 16.

A StarAtlas is a kind of map.
Observatory Atlas is a StarAtlas in Observatory Deck.
The description of Observatory Atlas is "Annotated star atlas linking deck and dome.".
The hotspot of Observatory Atlas is at 14, 52 size 14 by 14.
The visual prompt of Observatory Atlas is "Brass-bound celestial atlas".

Brass Keycard is a thing in Observatory Deck.
The description of Brass Keycard is "An engraved copper-and-brass access card.".
The hotspot of Brass Keycard is at 74, 70 size 12 by 12.

Transit Lens is an Instrument in Observatory Deck with calibration "f/8 apochromatic".
The description of Transit Lens is "Precision equatorial lens.".
The hotspot of Transit Lens is at 56, 56 size 12 by 12.

Opening Log is a WikiPage in Observatory Deck with title "Observatory Opening Log" and slug "observatory-index" and body "## First Light\\n\\nCalibrating **Transit Lens** before opening [[dome-notes|Dome Notes]]." and published true.
The description of Opening Log is "Primary deck log.".
The hotspot of Opening Log is at 24, 34 size 16 by 16.

The player starts in Observatory Deck.
The player starts not authenticated.

Before creating a WikiPage when the player is not authenticated: refuse 401 with "Brass Keycard clearance required.".
Check entering Telescope Dome when the player is not authenticated: refuse 401 with "Telescope Dome requires Brass Keycard.".
Instead of using Brass Keycard: set authenticated to true and say "Brass Keycard accepted.".
`;

const NOIR_PRESS_LSL = `#lang lsl

Title is "Noir Press".
Subtitle is "Late-Edition Darkroom Dispatch".
Intro is "Welcome to Noir Press.".
Default mode is "browse".
Default scope is "all".
Theme is "noir".
Map title is "Press Floorplan".

A WikiPage is a kind of content.
A WikiPage has a text called title and a unique slug called slug and a markdown called body and a boolean called published.

Newsroom is a room at "/newsroom".
The description of Newsroom is "Rain-streaked windows beside a linotype terminal.".
The backdrop of Newsroom is "newsroom.svg".
The visual prompt of Newsroom is "16:9 noir newsroom with rain".

Lead Dispatch is a WikiPage in Newsroom with title "Rainy Edition" and slug "rainy-edition" and body "## Lead\\n\\nSee [[page-alpha|Page Alpha]]." and published true.
The description of Lead Dispatch is "Lead dispatch.".
The hotspot of Lead Dispatch is at 24, 34 size 16 by 16.

The player starts in Newsroom.
The player starts authenticated.
`;

const MINI_WIKI_LSL = `#lang lsl

Title is "Gazette Wiki".
Subtitle is "Portable test wiki".
Intro is "Welcome to Gazette Wiki.".
Default mode is "browse".
Default scope is "all".
Theme is "editorial".
Map title is "Gazette Floorplan".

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

Alpha Page is a WikiPage in Editorial Desk with title "Page Alpha" and slug "page-alpha" and body "## Alpha Heading\\n\\nRead [[page-beta|Page Beta]] for details." and published true.
The description of Alpha Page is "First test page.".
The hotspot of Alpha Page is at 20, 35 size 16 by 16.

Beta Page is a WikiPage in Wiki Archive with title "Page Beta" and slug "page-beta" and body "## Beta Heading\\n\\nReference target from [[page-alpha|Page Alpha]]." and published true.
The description of Beta Page is "Second test page.".
The hotspot of Beta Page is at 45, 40 size 16 by 16.

City Map is a map in Editorial Desk.
The description of City Map is "Gazette route map.".
The hotspot of City Map is at 12, 52 size 14 by 14.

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

function makeGithubMockHandler(capturedFiles) {
  return async (req) => {
    if (req.hostname !== "api.github.com") return undefined;
    if (req.pathname.includes("/contents/") && req.method === "PUT") {
      const relPath = decodeURIComponent(req.pathname.split("/contents/")[1] || "");
      const rawB64 = req.bodyJson?.content || "";
      const text = rawB64 ? Buffer.from(rawB64, "base64").toString("utf8") : "";
      capturedFiles.push({ path: relPath, text });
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
      capturedFiles.push({ path: null, sha, text: buf.toString("utf8") });
      return { status: 201, json: { sha } };
    }
    if (req.pathname.endsWith("/git/trees") && req.method === "POST") {
      const entries = Array.isArray(req.bodyJson?.tree) ? req.bodyJson.tree : [];
      for (const entry of entries) {
        if (!entry?.path) continue;
        const match = capturedFiles.find((f) => f.sha && f.sha === entry.sha);
        if (match) match.path = entry.path;
        else capturedFiles.push({ path: entry.path, text: String(entry.content || "") });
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

async function openBrowseArticle(page, titleText) {
  const clicked = await page.eval((needle) => {
    const cards = Array.from(document.querySelectorAll("#browse-content .record-card"));
    for (const card of cards) {
      const titleEl = card.querySelector(".record-card-title");
      if (!titleEl || !titleEl.textContent?.includes(needle)) continue;
      const btn =
        card.querySelector("button[data-read-thing-id]") ||
        Array.from(card.querySelectorAll("button")).find((b) => /read/i.test(b.textContent || "")) ||
        card.querySelector("a");
      if (!btn) continue;
      btn.click();
      return true;
    }
    return false;
  }, titleText);
  assert.ok(clicked, `Track B UI missing: Read trigger for '${titleText}' in #browse-content`);
  await page.waitFor(
    (needle) => {
      const reader = document.querySelector("#browse-article-reader");
      const h = reader?.querySelector("#article-reader-title, h2, h3");
      return Boolean(reader && h && h.textContent?.includes(needle));
    },
    { args: [titleText], timeoutMs: 2500, label: `article reader '${titleText}'` },
  );
}

async function fillAndSubmitBrowseComposer(page, { title, slug, body, published }) {
  const res = await page.eval(
    (vals) => {
      const scopes = [
        ...Array.from(document.querySelectorAll("dialog[open]")),
        document.querySelector("#browse-content"),
      ].filter(Boolean);
      let form = null;
      for (const s of scopes) {
        const cand = Array.from(s.querySelectorAll("form")).find((f) =>
          f.querySelector("textarea[name='body'], textarea[id*='body']"),
        );
        if (cand) {
          form = cand;
          break;
        }
      }
      if (!form) return { ok: false, reason: "compose form not found" };
      const setInput = (el, v) => {
        if (!el || v === undefined) return;
        if (el.type === "checkbox") el.checked = Boolean(v);
        else el.value = String(v);
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      };
      const titleEl = form.querySelector("input[name='title'], input[id*='title']");
      const slugEl = form.querySelector("input[name='slug'], input[id*='slug']");
      const bodyEl = form.querySelector("textarea[name='body'], textarea[id*='body']");
      const pubEl = form.querySelector("input[name='published'], input[id*='published']");
      setInput(titleEl, vals.title);
      if (vals.slug !== undefined) setInput(slugEl, vals.slug);
      setInput(bodyEl, vals.body);
      if (vals.published !== undefined) setInput(pubEl, vals.published);
      const submitBtn = form.querySelector("button[type='submit'], button.primary-btn");
      if (!submitBtn) return { ok: false, reason: "submit button not found" };
      submitBtn.click();
      return { ok: true, titleVal: titleEl?.value || "", bodyVal: bodyEl?.value || "" };
    },
    { title, slug, body, published },
  );
  assert.ok(res?.ok, `Track B UI missing: Browse compose form (${res?.reason || "unknown"})`);
  return res;
}

export function registerTests(suite) {
  // =========================================================================
  // SCENARIO 1
  // =========================================================================
  suite.test({
    id: "T4-SC-01",
    features: [1, 2, 3, 4, 6, 7, 8, 10],
    tier: 4,
    title: "Authoring & playing a custom non-showcase #lang lsl world with Include, map, exit hotspots & 401 unlock",
    tags: ["workload", "lsl", "racket", "js-ir"],
    fn: async ({ assert: a, cli }) => {
      const comp = await cli.compileLslJs(OBSERVATORY_WORLD_LSL);
      a.assertCompileOk(comp, "T4-SC-01 JS");

      const rkt = await cli.evalLslRacket(OBSERVATORY_WORLD_LSL, {
        useLangReader: true,
        kindChecks: [{ kind: "staratlas", ancestor: "map" }],
        markdown: {
          text: "## First Light\n\nCalibrating **Transit Lens** before opening [[dome-notes|Dome Notes]].",
          maxLen: 160,
        },
      });
      assert.equal(rkt.compileOk, true, `Racket compile failed: ${JSON.stringify(rkt.errors)}`);
      assert.equal(rkt.reader?.ok, true, "Expected #lang lsl reader to succeed");
      assert.equal(rkt.kindChecks?.[0]?.isA, true, "StarAtlas must inherit from built-in map");

      const racks = await cli.compileLslRacketScript(OBSERVATORY_WORLD_LSL);
      assert.equal(racks.ok, true, `RacketScript compile failed:\n${racks.stderr}`);

      const art = await cli.runArtisanOnSource(OBSERVATORY_WORLD_LSL, ["route:list"]);
      assert.equal(art.status, 0, `artisan route:list failed:\n${art.stderr}`);
      assert.ok(art.stdout.includes("/deck") && art.stdout.includes("/dome"));

      const st = await cli.initCustomWorldJs(OBSERVATORY_WORLD_LSL, "midnight-observatory");
      const sc = await cli.getSceneJs(st);
      const bp = await cli.getBlueprintJs(st);
      assert.equal(sc.defaultMode, "browse");
      assert.equal(sc.defaultScope, "all");
      assert.equal(sc.mapTheme?.title, "Observatory Chart");
      assert.equal(sc.mapTheme?.theme, "noir");
      assert.equal(sc.room.backdrop, "asset:sky-plate-01");
      assert.equal(sc.room.soundtrack, "concorde-first-class");
      a.assertHotspotRect(sc.room.exitHotspots?.north, "observatory deck north exit");
      assert.equal(sc.allThings.some((t) => t.id === "observatory-atlas" && t.isMap === true), true);
      assert.ok(bp.createKinds.some((k) => k.kind === "wikipage"));
      a.assertLedgerSummary(sc.ledgerSummary, [
        { kind: "wikipage", count: 1 },
        { kind: "instrument", count: 1 },
      ]);

      const blockedCreate = await cli.runActionJs(st, "create", "wikipage", null, {
        title: "Dome Notes",
        slug: "dome-notes",
        body: "## Dome\n\nSee [[observatory-index|Opening Log]].",
        published: true,
      });
      a.assertUnlockHint(blockedCreate, { thingId: "brass-keycard", name: "Brass Keycard", verb: "use" });
      const blockedMove = await cli.runCommandJs(st, "go north");
      a.assertUnlockHint(blockedMove, { thingId: "brass-keycard", name: "Brass Keycard", verb: "use" });

      const searchKey = await cli.runActionJs(st, "search", "Keycard");
      a.assertEnvelope(searchKey, { ok: true, status: 200 });
      assert.ok(searchKey.results.some((r) => r.id === "brass-keycard" && r.roomId === "observatory-deck"));

      const unlocked = await cli.runActionJs(
        st,
        blockedCreate.unlockHint.verb,
        blockedCreate.unlockHint.thingId,
      );
      a.assertEnvelope(unlocked, { ok: true, status: 200 });
      assert.equal(unlocked.scene.flags?.authenticated, true);

      const enteredDome = await cli.runCommandJs(unlocked.state, "go north");
      a.assertEnvelope(enteredDome, { ok: true, status: 200 });
      assert.equal(enteredDome.scene.room.id, "telescope-dome");
      assert.equal(enteredDome.scene.room.soundtrack, "mach2-midnight");
      a.assertHotspotRect(enteredDome.scene.room.exitHotspots?.south, "dome south exit");

      const created = await cli.runActionJs(enteredDome.state, "create", "wikipage", null, {
        title: "Dome Notes",
        slug: "dome-notes",
        body: "## Dome\n\nSee [[observatory-index|Observatory Opening Log]].",
        published: true,
      });
      a.assertEnvelope(created, { ok: true });
      assert.ok([200, 201].includes(created.status), `Expected 200/201, got ${created.status}`);
      a.assertLedgerSummary(created.scene.ledgerSummary, [
        { kind: "wikipage", count: 2 },
        { kind: "instrument", count: 1 },
      ]);
      const foundPage = await cli.runActionJs(created.state, "search", "Dome Notes");
      assert.ok(foundPage.results.some((r) => r.slug === "dome-notes" && r.isContent === true));

      const excerptJs = await cli.markdownExcerptJs(
        "## First Light\n\nCalibrating **Transit Lens** before opening [[dome-notes|Dome Notes]].",
        160,
      );
      assert.equal(excerptJs, rkt.markdown.excerpt);

      const { computeWorldVerbs } = await cli.loadRepoModule("adapters/browser/web/verbs.js");
      const { getMapThemeForWorld } = await cli.loadRepoModule("adapters/browser/web/map.js");
      const { findAuthUnlockThing } = await cli.loadRepoModule("adapters/browser/web/modes/helpers.js");
      assert.equal(computeWorldVerbs(sc, { ...bp, worldId: "midnight-observatory" }).some((v) => v.id === "search"), true);
      assert.equal(getMapThemeForWorld("midnight-observatory", sc).title, "Observatory Chart");
      assert.equal(findAuthUnlockThing(sc, bp, blockedCreate.unlockHint)?.id, "brass-keycard");
    },
  });

  // =========================================================================
  // SCENARIO 2
  // =========================================================================
  suite.test({
    id: "T4-SC-02",
    features: [5, 11, 12, 14, 15, 16],
    tier: 4,
    title: "Mobile (390x844) Wiki reading, category filtering, history.pushState drill-down & inline redlink creation",
    tags: ["workload", "mobile-ux", "wiki"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        const hdr = await page.getRect("header", "mobile header");
        assert.ok(hdr.height <= 52, `Track B UI missing: header ${hdr.height}px > 52px`);
        assert.equal(await page.exists("#world-picker-note"), false, "Track B UI missing: #world-picker-note must be removed");
        const overflow = await page.eval(() => document.documentElement.scrollWidth > window.innerWidth);
        assert.equal(overflow, false, "Mobile viewport overflow");

        const nav = await page.eval(() => {
          const bar = document.querySelector("[role='tablist'], nav.bottom-tabs, nav.mobile-tab-bar, .bottom-tab-bar");
          const wikiTab = bar?.querySelector("[data-mode='browse']");
          return {
            found: Boolean(bar),
            height: bar?.getBoundingClientRect().height || 999,
            wikiSelected: wikiTab?.getAttribute("aria-selected"),
          };
        });
        assert.ok(nav.found && nav.height <= 56, "Track B UI missing: <=56px bottom tab bar");
        assert.equal(nav.wikiSelected, "true", "Track B UI missing: Wiki tab aria-selected='true'");
        assert.equal(await page.isInert("#browse-view", "#browse-view"), false);
        assert.equal(await page.isInert("#adventure-view", "#adventure-view"), true);
        assert.equal(await page.isInert("#wizard-view", "#wizard-view"), true);

        const cards = await page.eval(() =>
          Array.from(document.querySelectorAll("#browse-content .record-card, #browse-content .blog-lead-card")).map((c) => ({
            title: (c.querySelector(".record-card-title, .blog-lead-title")?.textContent || "").trim(),
            body: (c.querySelector(".record-body, .blog-lead-excerpt")?.textContent || "").trim(),
            full: (c.textContent || "").trim(),
          })),
        );
        assert.ok(cards.length >= 2);
        for (const c of cards) {
          assert.equal(/##|\[\[|\*\*/.test(c.body), false, `Raw Markdown leaked in card: ${c.body}`);
          assert.equal(/\bid:|Slug:|Inspect in Adventure|Edit in Wizard/i.test(c.full), false, `DB chrome leaked in card: ${c.full}`);
        }

        const filtered = await page.eval(() => {
          const btns = Array.from(
            document.querySelectorAll("#browse-content button, #browse-sitemap-sidebar button"),
          ).filter((b) => !b.closest(".record-card, .blog-lead-card") && !b.inert && !b.closest("[inert]"));
          const wikiPill = btns.find((b) => /wiki archive/i.test(b.textContent || "") || b.dataset?.kind === "wikipage");
          if (!wikiPill) return false;
          wikiPill.click();
          return true;
        });
        assert.ok(filtered, "Track B UI missing: Wiki Archive navigation filter in Browse");
        const resetAll = await page.eval(() => {
          const allBtn = Array.from(
            document.querySelectorAll("#browse-content button, #browse-sitemap-sidebar button"),
          ).find(
            (b) =>
              !b.closest(".record-card, .blog-lead-card") &&
              !b.inert &&
              !b.closest("[inert]") &&
              /^(all|dispatches|all dispatches)\b/i.test((b.textContent || "").trim()),
          );
          if (!allBtn) return false;
          allBtn.click();
          return true;
        });
        assert.ok(resetAll, "Track B UI missing: All/Dispatches filter reset in Browse");

        await openBrowseArticle(page, "Hello Racket World");
        const readerInfo = await page.eval(() => ({
          mode: window.lslApp.getMode(),
          title: document.title,
          hasToc: /on this page/i.test(document.querySelector("#browse-article-reader")?.textContent || ""),
        }));
        assert.equal(readerInfo.mode, "browse");
        assert.ok(readerInfo.title.includes("Hello Racket World"));
        assert.equal(readerInfo.hasToc, true, "Track B UI missing: On This Page TOC");

        await page.click("#browse-article-reader a[href*='rulebook-lifecycle']", { label: "wikilink to Rulebook Lifecycle" });
        await page.waitFor(
          () => /Rulebook Lifecycle Reference/i.test(document.querySelector("#browse-article-reader")?.textContent || ""),
          { timeoutMs: 2500, label: "Rulebook Lifecycle reader" },
        );
        const backlinksOk = await page.eval(() =>
          /Backlinks\s*\(\s*[2-9]/i.test(document.querySelector("#browse-article-reader")?.textContent || ""),
        );
        assert.equal(backlinksOk, true);

        await page.goBack();
        await page.waitFor(
          () => /Hello Racket World/i.test(document.querySelector("#browse-article-reader")?.textContent || ""),
          { timeoutMs: 2500, label: "popstate back to Hello Racket World" },
        );
        await page.goBack();
        await page.waitFor(
          () => document.querySelectorAll("#browse-content .record-card, #browse-content .blog-lead-card").length >= 2,
          { timeoutMs: 2500, label: "popstate back to Browse directory" },
        );

        await page.clickByMatch("#browse-content button", /^\+\s*new\b|\+\s*create\b/i, {
          touch: true,
          label: "Track B UI missing: + New <Kind> button",
        });
        await page.waitFor(
          () => Boolean(document.querySelector("dialog[open] textarea, #browse-content form textarea")),
          { timeoutMs: 2500, label: "Track B UI missing: zero-ejection compose sheet" },
        );
        await fillAndSubmitBrowseComposer(page, {
          title: "Mobile Redlink Draft",
          body: "Links to [[new-mobile-topic|New Mobile Topic]].",
          published: true,
        });
        const composeBtnSel =
          "dialog[open] button, .browse-compose button, #browse-compose button, [data-compose-sheet] button, #browse-content form button";
        await page.waitFor(
          (sel) =>
            Boolean(
              Array.from(document.querySelectorAll(sel)).find(
                (b) => !b.closest(".browse-header") && /author badge|unlock/i.test(b.textContent || ""),
              ),
            ),
          { args: [composeBtnSel], timeoutMs: 2500, label: "Track B UI missing: inline 401 Author Badge unlock button" },
        );
        await page.clickByMatch(composeBtnSel, /author badge|unlock/i, { label: "1-tap Author Badge unlock" });
        await page.waitFor(
          () =>
            Boolean(window.lslApp.getScene()?.flags?.authenticated) &&
            !document.querySelector("#compose-unlock-btn"),
          { timeoutMs: 2500, label: "authenticated after unlock" },
        );
        const formStillOpen = await page.eval(() => {
          const scopes = [
            ...Array.from(document.querySelectorAll("dialog[open], .browse-compose, #browse-compose, [data-compose-sheet]")),
            document.querySelector("#browse-content"),
          ].filter(Boolean);
          return scopes.some((s) =>
            Array.from(s.querySelectorAll("form")).some((f) =>
              Boolean(f.querySelector("textarea[name='body'], textarea[id*='body']")),
            ),
          );
        });
        if (formStillOpen) {
          await fillAndSubmitBrowseComposer(page, {
            title: "Mobile Redlink Draft",
            body: "Links to [[new-mobile-topic|New Mobile Topic]].",
            published: true,
          });
        }
        await page.waitFor(
          () =>
            !document.querySelector("#compose-dialog[open]") &&
            (document.querySelector("#browse-content")?.textContent || "").includes("Mobile Redlink Draft"),
          { timeoutMs: 2500, label: "Mobile Redlink Draft created" },
        );
        await openBrowseArticle(page, "Mobile Redlink Draft");
        await page.click("#browse-article-reader a.wikilink-missing", { label: "New Mobile Topic redlink" });
        await page.waitFor(
          () => Boolean(document.querySelector("dialog[open] textarea, #browse-content form textarea")),
          { timeoutMs: 2500, label: "redlink prefilled composer" },
        );
        await fillAndSubmitBrowseComposer(page, {
          title: "New Mobile Topic",
          body: "Created inline from redlink.",
          published: true,
        });
        await page.waitFor(
          () =>
            !document.querySelector("#compose-dialog[open]") &&
            Boolean(
              (window.lslApp.getScene()?.allThings || []).some(
                (t) => t?.properties?.title === "New Mobile Topic" || t?.name === "New Mobile Topic",
              ),
            ),
          { timeoutMs: 2500, label: "New Mobile Topic created and compose closed" },
        );
        assert.equal(await page.eval(() => window.lslApp.getMode()), "browse");
        page.assertClean("T4-SC-02");
      });
    },
  });

  // =========================================================================
  // SCENARIO 3
  // =========================================================================
  suite.test({
    id: "T4-SC-03",
    features: [6, 7, 13, 15, 16, 17],
    tier: 4,
    title: "Mobile (390x844) Adventure mode: readable hotspots, contextual sheet, SEARCH catalog & 401 1-tap unlock",
    tags: ["workload", "mobile-ux", "adventure"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=adventure" }, async (page) => {
        const hdr = await page.getRect("header", "mobile header");
        assert.ok(hdr.height <= 52, `Track B UI missing: header ${hdr.height}px > 52px`);
        const advTabSelected = await page.eval(
          () => document.querySelector("[role='tab'][data-mode='adventure'], button[data-mode='adventure']")?.getAttribute("aria-selected"),
        );
        assert.equal(advTabSelected, "true", "Track B UI missing: Adventure bottom tab active");
        assert.equal(await page.isInert("#browse-view", "#browse-view"), true);
        assert.equal(await page.isInert("#wizard-view", "#wizard-view"), true);

        const visibleTags = await page.eval(() =>
          Array.from(document.querySelectorAll("#hotspot-layer .hotspot-tag"))
            .filter((el) => getComputedStyle(el).display !== "none" && el.getBoundingClientRect().width > 0)
            .map((el) => (el.textContent || "").trim()),
        );
        assert.ok(visibleTags.length >= 3, `Track B UI missing: readable mobile hotspot labels, saw ${JSON.stringify(visibleTags)}`);

        await page.clickByMatch("#hotspot-layer .hotspot-btn", /racket dispatch/i, {
          touch: true,
          label: "Racket Dispatch hotspot",
        });
        await page.waitFor(
          () => Boolean(document.querySelector("dialog[open]")),
          { timeoutMs: 3500, label: "Track B UI missing: contextual hotspot sheet" },
        );

        await page.clickByMatch("dialog[open] button", /read|edit/i, { label: "Open reader/edit from sheet" });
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
          titleInput.value = "Mobile Edited Dispatch";
          titleInput.dispatchEvent(new Event("input", { bubbles: true }));
          const saveBtn = Array.from(dlg.querySelectorAll("button")).find((b) => /save/i.test(b.textContent || ""));
          if (!saveBtn) return false;
          saveBtn.click();
          return true;
        });
        assert.ok(edited, "Track B UI missing: inline edit in #reader-dialog");

        await page.waitFor(
          () => Boolean(Array.from(document.querySelectorAll("#reader-dialog button")).find((b) => /author badge|unlock/i.test(b.textContent || ""))),
          { timeoutMs: 2500, label: "Track B UI missing: 401 1-tap Author Badge unlock in #reader-dialog" },
        );
        const keptTitle = await page.eval(() =>
          document.querySelector("#reader-dialog input[name='title'], #reader-dialog input[id*='title']")?.value,
        );
        assert.equal(keptTitle, "Mobile Edited Dispatch");
        await page.clickByMatch("#reader-dialog button", /author badge|unlock/i, { label: "1-tap Author Badge unlock" });
        await page.waitFor(
          () => Boolean(window.lslApp.getScene()?.flags?.authenticated),
          { timeoutMs: 2500, label: "authenticated after 1-tap unlock" },
        );
        await page.pressKey("Escape");

        await page.clickByMatch("header button, #verb-grid button", /search/i, {
          touch: true,
          label: "Track B UI missing: SEARCH catalog trigger",
        });
        await page.waitFor(
          () => Boolean(document.querySelector("dialog[open] input[type='search'], dialog[open] input[name='q']")),
          { timeoutMs: 2500, label: "SEARCH Card Catalog dialog" },
        );
        await page.fill("dialog[open] input[type='search'], dialog[open] input[name='q']", "Routing");
        await page.waitFor(
          () => /Filesystem Routing Guide/i.test(document.querySelector("dialog[open]")?.textContent || ""),
          { timeoutMs: 2500, label: "Filesystem Routing Guide search result" },
        );
        await page.clickByMatch("dialog[open] button", /go|visit/i, { label: "Go to Wiki Archive from catalog" });
        await page.waitFor(
          () => window.lslApp.getScene()?.room?.id === "wiki-archive",
          { timeoutMs: 2500, label: "room === wiki-archive" },
        );
        page.assertClean("T4-SC-03");
      });
    },
  });

  // =========================================================================
  // SCENARIO 4
  // =========================================================================
  suite.test({
    id: "T4-SC-04",
    features: [9, 11, 12, 13, 14, 19],
    tier: 4,
    title: "blog-wiki.lsl Ada guided editorial quest loop from draft redlink fix to published state",
    tags: ["workload", "blog-wiki", "ada-quest"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "mobile", urlPath: "/?world=blog-wiki&mode=adventure" }, async (page) => {
        const preTalk = await page.eval(async () => window.lslApp.runAction("talk", "ada"));
        assert.match(preTalk.messages.join(" "), /Author Badge/i);

        const useBadge = await page.eval(async () => window.lslApp.runAction("use", "author-badge"));
        assert.equal(useBadge.scene?.flags?.authenticated, true);

        const midTalk = await page.eval(async () => window.lslApp.runAction("talk", "ada"));
        const midMsg = midTalk.messages.join(" ");
        assert.match(
          midMsg,
          /draft|redlink/i,
          "Track B P2 Ada loop missing: post-unlock Ada dialogue must direct player to Drafts redlink",
        );

        const goDrafts = await page.eval(async () => window.lslApp.runCommand("go north"));
        assert.equal(goDrafts.scene?.room?.id, "drafts-archive");

        await page.tap("[role='tab'][data-mode='browse'], button[data-mode='browse']", { label: "Wiki bottom tab" });
        await page.waitFor(
          () => window.lslApp.getMode() === "browse",
          { timeoutMs: 2500, label: "Wiki mode active" },
        );
        await openBrowseArticle(page, "WASM Bundle Roadmap");
        await page.waitFor(
          () => Boolean(document.querySelector("#browse-article-reader a.wikilink-missing")),
          { timeoutMs: 2500, label: "Track B P2 Ada loop missing: unresolved redlink inside Drafts Archive draft" },
        );
        const targetInfo = await page.eval(() => {
          const link = document.querySelector("#browse-article-reader a.wikilink-missing");
          return {
            label: (link?.textContent || "").trim(),
            target: link?.dataset?.wikilinkMissing || "",
            countBefore: window.lslApp.getScene()?.allThings?.length || 0,
          };
        });
        await page.click("#browse-article-reader a.wikilink-missing", { label: "resolve draft redlink" });
        await page.waitFor(
          () => Boolean(document.querySelector("dialog[open] textarea, #browse-content form textarea")),
          { timeoutMs: 2500, label: "inline redlink composer" },
        );
        await fillAndSubmitBrowseComposer(page, {
          body: "Evergreen documentation target.",
          published: true,
        });
        await page.waitFor(
          (prev) => (window.lslApp.getScene()?.allThings?.length || 0) > prev,
          { args: [targetInfo.countBefore], timeoutMs: 2500, label: "redlink target page saved" },
        );

        const currentTitle = await page.eval(
          () =>
            document.querySelector("#browse-article-reader #article-reader-title, #browse-article-reader h2, #browse-article-reader h3")
              ?.textContent || "",
        );
        if (!currentTitle.includes("WASM Bundle Roadmap")) {
          const backBtn = await page.eval(() => {
            const btn = document.querySelector("#article-back-btn");
            if (btn) {
              btn.click();
              return true;
            }
            return false;
          });
          if (backBtn) {
            await page.waitFor(
              () => document.querySelectorAll("#browse-content .record-card").length >= 1,
              { timeoutMs: 2500, label: "Browse directory cards" },
            );
          }
          await openBrowseArticle(page, "WASM Bundle Roadmap");
        }

        await page.clickByMatch("#browse-article-reader button", /edit/i, { label: "Edit draft inline" });
        await page.waitFor(
          () => Boolean(document.querySelector("#article-inline-edit-form, #browse-article-reader form")),
          { timeoutMs: 2500, label: "inline edit form for WASM Bundle Roadmap" },
        );
        const publishedSubmit = await page.eval(() => {
          const form = document.querySelector("#article-inline-edit-form, #browse-article-reader form");
          const pubEl = form?.querySelector("input[name='published'], input[id*='published']");
          if (!form || !pubEl) return false;
          pubEl.checked = true;
          pubEl.dispatchEvent(new Event("input", { bubbles: true }));
          pubEl.dispatchEvent(new Event("change", { bubbles: true }));
          const saveBtn = form.querySelector("button[type='submit'], #article-inline-save-btn");
          if (!saveBtn) return false;
          saveBtn.click();
          return true;
        });
        assert.equal(publishedSubmit, true, "Expected published checkbox and save button in #browse-article-reader");
        await page.waitFor(
          () =>
            window.lslApp
              .getScene()
              ?.allThings?.find((t) => (t.properties?.title || t.name) === "WASM Bundle Roadmap")
              ?.properties?.published === true,
          { timeoutMs: 2500, label: "WASM Bundle Roadmap published === true" },
        );

        await page.eval(() => {
          document.querySelector("#article-back-btn")?.click();
        });
        await page.waitFor(
          () => document.querySelectorAll("#browse-content .record-card").length >= 1,
          { timeoutMs: 2500, label: "Browse directory cards before checking Backlinks" },
        );
        const createdTargetTitle = await page.eval((needle) => {
          const sc = window.lslApp.getScene();
          const norm = (s) => String(s || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
          const n = norm(needle);
          const match = sc?.allThings?.find(
            (t) =>
              t.properties?.slug === n ||
              norm(t.properties?.title || t.name) === n ||
              String(t.properties?.title || t.name || "").toLowerCase().includes(String(needle || "").toLowerCase()),
          );
          return match?.properties?.title || match?.name || needle;
        }, targetInfo.label || targetInfo.target);
        await openBrowseArticle(page, createdTargetTitle);
        const backlinksOk = await page.eval(() => {
          const txt = document.querySelector("#browse-article-reader")?.textContent || "";
          return /Backlinks\s*\(\s*[1-9]/i.test(txt) && txt.includes("WASM Bundle Roadmap");
        });
        assert.equal(backlinksOk, true, "Expected Backlinks (1+) referencing WASM Bundle Roadmap on resolved redlink page");

        await page.tap("[role='tab'][data-mode='adventure'], button[data-mode='adventure']", { label: "Adventure bottom tab" });
        await page.waitFor(
          () => window.lslApp.getMode() === "adventure",
          { timeoutMs: 2500, label: "Adventure mode active" },
        );
        const doneTalk = await page.eval(async () => window.lslApp.runAction("talk", "ada"));
        assert.notEqual(doneTalk.messages.join(" "), midMsg, "Ada completion dialogue must advance after quest");

        const snap = await page.eval(async () => window.lslApp.getTransport().exportState());
        await page.eval(async (s) => window.lslApp.getTransport().importState(s), snap);
        const afterImportTalk = await page.eval(async () => window.lslApp.runAction("talk", "ada"));
        assert.equal(afterImportTalk.messages.join(" "), doneTalk.messages.join(" "));
        page.assertClean("T4-SC-04");
      });
    },
  });

  // =========================================================================
  // SCENARIO 5
  // =========================================================================
  suite.test({
    id: "T4-SC-05",
    features: [5, 11, 18],
    tier: 4,
    title: "Published R2 static /u/:handle/:slug serves strict zero-JS CSP, clean cards & /p/:slug navigation",
    tags: ["workload", "static", "wiki"],
    fn: async ({ cli }) => {
      const h = edge.createEdgeHarness();
      try {
        const reg = await h.registerPasskeyUser({ handle: "ada_lovelace", displayName: "Ada" });
        const blogLsl = cli.readRepoFile("examples/blog-wiki.lsl");
        await h.createPublishedSite({
          cookie: reg.cookie,
          slug: "ada-gazette",
          worldTemplate: "blog-wiki",
          lslSource: blogLsl,
          published: true,
        });

        const unbuiltRes = await h.requestJson("/u/ada_lovelace/ada-gazette", { headers: { accept: "text/html" } });
        assert.equal(unbuiltRes.status, 404);
        assert.equal(unbuiltRes.json?.code, "STATIC_NOT_BUILT");

        const st = await cli.initCustomWorldJs(blogLsl, "blog-wiki");
        const sceneSc05 = await cli.getSceneJs(st);
        const bpSc05 = await cli.getBlueprintJs(st);
        const bundleMod = await cli.loadRepoModule("adapters/browser/web/static-bundle.js");
        const compiler = resolveStaticBundleCompiler(bundleMod);
        const builtFiles = normalizeStaticBundleFiles(
          await compiler({
            worldId: "blog-wiki",
            title: "Ada Gazette",
            slug: "ada-gazette",
            lslSource: blogLsl,
            blueprint: bpSc05,
            scene: sceneSc05,
            snapshot: await cli.exportStateJs(st),
            publicOnly: true,
          }),
        );
        const staticPayload = await renderTalSiteFiles({
          cli,
          title: "Ada Gazette",
          subtitle: sceneSc05.subtitle || "",
          intro: sceneSc05.intro || "",
          things: sceneSc05.allThings || [],
          routes: bpSc05.routes || [],
          baseSitePath: "/u/ada_lovelace/ada-gazette",
          staticMode: false,
          interactive: false,
          csp: "none",
        });
        for (const [relPath, rawVal] of builtFiles.entries()) {
          if (relPath.startsWith(".github/") || relPath === ".nojekyll") continue;
          const ct = relPath.endsWith(".json")
            ? "application/json"
            : relPath.endsWith(".svg")
              ? "image/svg+xml"
              : relPath.endsWith(".xml")
                ? "application/xml"
                : null;
          if (!ct) continue;
          staticPayload[relPath] = { content: asUtf8Text(rawVal), contentType: ct };
        }
        const uploadRes = await h.requestJson("/api/sites/ada-gazette/static", {
          method: "PUT",
          cookie: reg.cookie,
          body: { files: staticPayload },
        });
        assert.equal(uploadRes.status, 200);

        const htmlRes = await h.requestText("/u/ada_lovelace/ada-gazette", { headers: { accept: "text/html" } });
        assert.equal(htmlRes.status, 200);
        const csp = htmlRes.headers.get("content-security-policy") || "";
        assert.ok(
          csp.includes("default-src 'self'") &&
            csp.includes("script-src 'none'"),
          `Strict zero-JS script-src 'none' CSP expected, got: ${csp}`,
        );
        assert.equal(htmlRes.headers.get("x-content-type-options"), "nosniff");
        assert.equal(htmlRes.headers.get("referrer-policy"), "no-referrer");

        await edge.withSsrBrowserPage(h, { width: 390, height: 844 }, async (page) => {
          await page.goto("/u/ada_lovelace/ada-gazette");
          const initState = await page.evaluate(() => {
            const overflow = document.documentElement.scrollWidth > window.innerWidth;
            const headerTxt = document.querySelector("header")?.textContent || "";
            const hasDevClutter = /View JSON Snapshot|MCP Endpoint/i.test(headerTxt);
            const cards = Array.from(document.querySelectorAll("#pub-cards article.card, main article.card, .card")).map((c) => c.textContent || "");
            return { overflow, hasDevClutter, cards };
          });
          assert.equal(initState.overflow, false);
          assert.equal(initState.hasDevClutter, false, "Expected clean header without dev links");
          assert.ok(initState.cards.length >= 1, "Expected static article cards");
          for (const txt of initState.cards) {
            assert.equal(/##|\[\[|Slug:|published:/i.test(txt), false, `Dirty prose card: ${txt}`);
          }

          await page.goto("/u/ada_lovelace/ada-gazette/p/rulebook-lifecycle");
          const sub = await page.evaluate(() => ({
            backlinkCount: document.querySelectorAll(".backlinks-list a").length,
            hasHome: Boolean(document.querySelector("a[href*='index.html'], a[href='/u/ada_lovelace/ada-gazette']")),
          }));
          assert.ok(sub.backlinkCount >= 1);
          assert.equal(sub.hasHome, true);
          assert.deepEqual(page.pageErrors, []);
          assert.deepEqual(page.consoleErrors, []);
        });
      } finally {
        h.close();
      }
    },
  });

  // =========================================================================
  // SCENARIO 6
  // =========================================================================
  suite.test({
    id: "T4-SC-06",
    features: [2, 20, 21, 22],
    tier: 4,
    title: "Passkey step-up (120s) -> write-only BYOK Vault -> Gemini v1beta/interactions image gen -> R2 SITE_ASSETS serve",
    tags: ["workload", "step-up", "vault", "ai", "r2"],
    fn: async ({ cli }) => {
      const h = edge.createEdgeHarness();
      try {
        assert.equal(h.db.hasTable("step_up_grants"), true, "Track C1 table step_up_grants missing");
        assert.equal(h.db.hasTable("user_secrets"), true, "Track C1 table user_secrets missing");
        assert.equal(h.db.hasTable("site_assets"), true, "Track C2 table site_assets missing");

        const reg = await h.registerPasskeyUser({ handle: "ada_lovelace", displayName: "Ada", prf: true });
        await h.createPublishedSite({
          cookie: reg.cookie,
          slug: "noir-press",
          worldTemplate: "custom",
          lslSource: NOIR_PRESS_LSL,
          published: true,
        });

        const stepUp = await h.performStepUp({
          cookie: reg.cookie,
          authenticator: reg.authenticator,
          scope: "vault_write",
          uv: true,
          prf: true,
        });
        assert.equal(stepUp.status, 200, `Expected step-up 200, got ${stepUp.status}`);
        assert.equal(stepUp.optionsRes.json.options.userVerification, "required");
        const grantRow = await h.db.prepare("SELECT * FROM step_up_grants WHERE user_id = ?").bind(reg.user.id).first();
        assert.ok(grantRow && /^[0-9a-f]{64}$/i.test(grantRow.grant_hash));

        const putRes = await h.requestJson("/api/vault/keys/gemini", {
          method: "PUT",
          cookie: stepUp.combinedCookie,
          headers: stepUp.grantHeaders,
          body: { apiKey: TEST_KEY_GEMINI },
        });
        assert.ok(putRes.status === 200 || putRes.status === 201);
        assert.equal(putRes.text.includes(TEST_KEY_GEMINI), false);

        const listRes = await h.requestJson("/api/vault/keys", { cookie: reg.cookie });
        assert.equal(listRes.status, 200);
        assert.equal(listRes.text.includes(TEST_KEY_GEMINI), false);

        const aiGrant = await h.performStepUp({
          cookie: reg.cookie,
          authenticator: reg.authenticator,
          scope: "ai_generate",
          uv: true,
        });
        assert.equal(aiGrant.status, 200);

        let generatedAssetId = null;
        await edge.withMockedFetch(
          async (req) => {
            if (req.hostname === "generativelanguage.googleapis.com") {
              assert.ok(req.pathname.includes("/v1beta/interactions"));
              assert.equal(req.headers["x-goog-api-key"], TEST_KEY_GEMINI);
              return {
                status: 200,
                json: {
                  id: "inter-noir",
                  status: "completed",
                  outputs: [{ type: "image", mime_type: "image/png", data: Buffer.from(VALID_PNG_BYTES).toString("base64") }],
                },
              };
            }
            return { status: 404, json: { error: "unexpected" } };
          },
          async () => {
            const genRes = await h.requestJson("/api/ai/generate-image", {
              method: "POST",
              cookie: aiGrant.combinedCookie,
              headers: aiGrant.grantHeaders,
              body: {
                siteSlug: "noir-press",
                roomId: "newsroom",
                model: "gemini-3.1-flash-image",
                prompt: "16:9 noir newsroom with rain",
              },
            });
            assert.equal(genRes.status, 200);
            assert.equal(genRes.json.asset.mimeType, "image/png");
            assert.equal(genRes.json.asset.sha256, sha256Hex(VALID_PNG_BYTES));
            assert.equal(h.siteAssets.size(), 1);
            generatedAssetId = genRes.json.asset.id;

            const serve = await h.requestRaw(`/u/ada_lovelace/noir-press/assets/${generatedAssetId}`);
            assert.equal(serve.status, 200);
            assert.equal(serve.headers.get("content-type"), "image/png");
            assert.equal(serve.headers.get("x-content-type-options"), "nosniff");
            assert.match(serve.headers.get("cache-control") || "", /immutable/i);
            assert.equal(Buffer.compare(Buffer.from(serve.bytes), Buffer.from(VALID_PNG_BYTES)), 0);
          },
        );

        const updatedLsl = NOIR_PRESS_LSL.replace("newsroom.svg", `asset:${generatedAssetId}`);
        const st = await cli.initCustomWorldJs(updatedLsl, "noir-press");
        const sc = await cli.getSceneJs(st);
        assert.equal(sc.room.backdrop, `asset:${generatedAssetId}`);
        assert.equal(sc.room.visualPrompt, "16:9 noir newsroom with rain");
      } finally {
        h.close();
      }
    },
  });

  // =========================================================================
  // SCENARIO 7
  // =========================================================================
  suite.test({
    id: "T4-SC-07",
    features: [20, 21, 23, 24],
    tier: 4,
    title: "Zero-key static bundle export (./... paths) & step-up permanent deployment (GitHub Pages / CF Pages / Neocities)",
    tags: ["workload", "static-bundle", "deploy"],
    fn: async ({ cli }) => {
      assertStaticBundleExists(cli);
      assertVaultModuleExists(cli);

      const bundleMod = await cli.loadRepoModule("adapters/browser/web/static-bundle.js");
      const compiler = resolveStaticBundleCompiler(bundleMod);
      assert.equal(typeof compiler, "function");

      const st = await cli.initCustomWorldJs(MINI_WIKI_LSL, "perm-wiki");
      const scene = await cli.getSceneJs(st);
      const blueprint = await cli.getBlueprintJs(st);
      const snapshot = await cli.exportStateJs(st);
      const zeroKeyFiles = normalizeStaticBundleFiles(
        await compiler({
          worldId: "perm-wiki",
          title: scene.title,
          subtitle: scene.subtitle,
          intro: scene.intro,
          slug: "perm-wiki",
          lslSource: MINI_WIKI_LSL,
          blueprint,
          scene,
          snapshot,
          includeWorkflows: false,
        }),
      );
      for (const reqPath of ["manifest.json", ".nojekyll", "snapshot.json", "world.lsl"]) {
        assert.ok(zeroKeyFiles.has(reqPath), `Missing ${reqPath}`);
      }
      assert.equal(zeroKeyFiles.has(".github/workflows/pages.yml"), false);
      const staticHtmlFiles = await renderTalSiteFiles({
        cli,
        title: scene.title,
        subtitle: scene.subtitle,
        intro: scene.intro,
        things: scene.allThings || [],
        routes: blueprint.routes || [],
        baseSitePath: ".",
        staticMode: true,
        interactive: false,
      });
      assert.ok(staticHtmlFiles["p/page-alpha.html"]);
      assert.equal(staticHtmlFiles["index.html"].content.includes("/u/"), false);

      const h = edge.createEdgeHarness();
      try {
        const reg = await h.registerPasskeyUser({ handle: "ada_perm", displayName: "Ada" });
        await h.createPublishedSite({
          cookie: reg.cookie,
          slug: "perm-site",
          worldTemplate: "custom",
          lslSource: MINI_WIKI_LSL,
          published: true,
        });
        const { stepUp: vaultGrant } = await vaultKey(h, reg, "cloudflare_pages", TEST_KEY_CF_PAGES, {
          accountId: "acct_123",
          projectName: "gazette",
        });
        await vaultKey(h, reg, "neocities", TEST_KEY_NEOCITIES, { sitename: "adagazette" });

        const staticPayloadPerm = { ...staticHtmlFiles };
        for (const [relPath, rawVal] of zeroKeyFiles.entries()) {
          if (relPath.startsWith(".github/") || relPath === ".nojekyll") continue;
          const ct = relPath.endsWith(".json")
            ? "application/json"
            : relPath.endsWith(".svg")
              ? "image/svg+xml"
              : relPath.endsWith(".xml")
                ? "application/xml"
                : null;
          if (!ct) continue;
          staticPayloadPerm[relPath] = { content: asUtf8Text(rawVal), contentType: ct };
        }
        const uploadPermRes = await h.requestJson("/api/sites/perm-site/static", {
          method: "PUT",
          cookie: reg.cookie,
          body: { files: staticPayloadPerm },
        });
        assert.equal(uploadPermRes.status, 200);

        const passiveDeny = await h.requestJson("/api/sites/perm-site/deploy/neocities", {
          method: "POST",
          cookie: reg.cookie,
          body: { sitename: "adagazette" },
        });
        assert.equal(passiveDeny.status, 403);
        const wrongGrantDeny = await h.requestJson("/api/sites/perm-site/deploy/neocities", {
          method: "POST",
          cookie: vaultGrant.combinedCookie,
          headers: vaultGrant.grantHeaders,
          body: { sitename: "adagazette" },
        });
        assert.equal(wrongGrantDeny.status, 403);

        const deployGrant = await h.performStepUp({
          cookie: reg.cookie,
          authenticator: reg.authenticator,
          scope: "deploy",
        });
        assert.equal(deployGrant.status, 200);

        await edge.withMockedFetch(
          async (req) => {
            if (req.hostname === "api.cloudflare.com") {
              return { status: 200, json: { success: true, result: { id: "cf-1", url: "https://gazette.pages.dev" } } };
            }
            if (req.hostname === "neocities.org") {
              return { status: 200, json: { result: "success", message: "uploaded" } };
            }
            return { status: 404, json: { error: "unexpected" } };
          },
          async (ctrl) => {
            const ghRemoved = await h.requestJson("/api/sites/perm-site/deploy/github-pages", {
              method: "POST",
              cookie: deployGrant.combinedCookie,
              headers: deployGrant.grantHeaders,
              body: { owner: "ada", repo: "gazette" },
            });
            assert.equal(ghRemoved.status, 400);
            const cfRes = await h.requestJson("/api/sites/perm-site/deploy/cloudflare-pages", {
              method: "POST",
              cookie: deployGrant.combinedCookie,
              headers: deployGrant.grantHeaders,
              body: { accountId: "acct_123", projectName: "gazette" },
            });
            assert.ok(cfRes.status === 200 || cfRes.status === 201);
            const neoRes = await h.requestJson("/api/sites/perm-site/deploy/neocities", {
              method: "POST",
              cookie: deployGrant.combinedCookie,
              headers: deployGrant.grantHeaders,
              body: { sitename: "adagazette" },
            });
            assert.ok(neoRes.status === 200 || neoRes.status === 201);

            ctrl.assertNoSecretsLeaked([TEST_KEY_CF_PAGES, TEST_KEY_NEOCITIES]);
            const deps = await h.requestJson("/api/sites/perm-site/deployments", { cookie: reg.cookie });
            assert.equal(deps.status, 200);
            assert.ok((deps.json?.deployments || []).length >= 2);
          },
        );
      } finally {
        h.close();
      }
    },
  });

  // =========================================================================
  // SCENARIO 8
  // =========================================================================
  suite.test({
    id: "T4-SC-08",
    features: [15, 16],
    tier: 4,
    title: "Cross-mode mobile swipe (Wiki <-> Adventure <-> Build) with inert focus isolation & prefers-reduced-motion",
    tags: ["workload", "mobile-ux", "scroll-snap", "a11y"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "mobile", reducedMotion: false, urlPath: "/?world=leftys-bar" }, async (page) => {
        const hdr = await page.getRect("header", "header");
        assert.ok(hdr.height <= 52, `Track B UI missing: header ${hdr.height}px > 52px`);

        const tabBar = await page.eval(() => {
          const nav = document.querySelector("[role='tablist'], nav.bottom-tabs, nav.mobile-tab-bar, .bottom-tab-bar");
          if (!nav) return null;
          const tabs = Array.from(nav.querySelectorAll("[role='tab'], button")).map((t) => ({
            mode: t.dataset?.mode || "",
            height: t.getBoundingClientRect().height,
          }));
          return { height: nav.getBoundingClientRect().height, tabs };
        });
        assert.ok(tabBar && tabBar.height <= 56 && tabBar.tabs.length >= 3, "Track B UI missing: 56px bottom tab bar");
        for (const tab of tabBar.tabs) {
          assert.ok(tab.height >= 44, `Tab ${tab.mode} height ${tab.height}px < 44px`);
        }

        const pagerInfo = await page.eval(() => {
          const cands = ["#mode-pager", ".mode-pager", ".modes-pager", ".mode-track", "#main-content"];
          for (const sel of cands) {
            const el = document.querySelector(sel);
            if (!el) continue;
            const st = getComputedStyle(el);
            if (st.scrollSnapType && st.scrollSnapType !== "none") {
              return { sel, scrollSnapType: st.scrollSnapType, overscrollBehaviorX: st.overscrollBehaviorX, clientWidth: el.clientWidth };
            }
          }
          return null;
        });
        assert.ok(pagerInfo, "Track B UI missing: CSS scroll-snap mode pager");
        assert.match(pagerInfo.scrollSnapType, /x\s+mandatory/i);

        assert.equal(await page.isInert("#adventure-view", "#adventure-view"), false);
        assert.equal(await page.isInert("#browse-view", "#browse-view"), true);
        assert.equal(await page.isInert("#wizard-view", "#wizard-view"), true);

        const focusEscaped = await page.eval(() => {
          const target = document.querySelector("#browse-view button, #wizard-view button");
          target?.focus?.();
          return Boolean(document.activeElement?.closest?.("#browse-view, #wizard-view"));
        });
        assert.equal(focusEscaped, false, "Focus must never enter inert off-screen panes");

        await page.swipeTrack(pagerInfo.sel, 0, { touch: true, settleMs: 600 });
        await page.waitFor(() => window.lslApp.getMode() === "browse", { timeoutMs: 2500, label: "swipe to Wiki" });
        assert.equal(await page.isInert("#adventure-view", "#adventure-view"), true);

        await page.swipeTrack(pagerInfo.sel, pagerInfo.clientWidth, { touch: true, settleMs: 600 });
        await page.waitFor(() => window.lslApp.getMode() === "adventure", { timeoutMs: 2500, label: "swipe to Adventure" });
        assert.equal(await page.isInert("#browse-view", "#browse-view"), true);

        await page.swipeTrack(pagerInfo.sel, pagerInfo.clientWidth * 2, { touch: true, settleMs: 600 });
        await page.waitFor(() => window.lslApp.getMode() === "wizard", { timeoutMs: 2500, label: "swipe to Build" });
        assert.equal(await page.isInert("#browse-view", "#browse-view"), true);
        assert.equal(await page.isInert("#adventure-view", "#adventure-view"), true);

        await page.tap("[role='tab'][data-mode='adventure'], button[data-mode='adventure']", { label: "Adventure bottom tab" });
        await page.waitFor(() => window.lslApp.getMode() === "adventure", { timeoutMs: 2500, label: "tab back to Adventure" });
        page.assertClean("T4-SC-08 normal");
      });

      await browser.withBrowserPage({ viewport: "mobile", reducedMotion: true, urlPath: "/?world=leftys-bar" }, async (page) => {
        const reducedOk = await page.eval(() => {
          const rm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          const pager = ["#mode-pager", ".mode-pager", ".modes-pager", ".mode-track", "#main-content"]
            .map((s) => document.querySelector(s))
            .find((el) => el && getComputedStyle(el).scrollSnapType !== "none");
          return { rm, scrollBehavior: pager ? getComputedStyle(pager).scrollBehavior : null };
        });
        assert.equal(reducedOk.rm, true);
        assert.equal(reducedOk.scrollBehavior, "auto", "Track B UI missing: reduced-motion scroll-behavior: auto");
        page.assertClean("T4-SC-08 reduced-motion");
      });
    },
  });

  // =========================================================================
  // SCENARIO 9
  // =========================================================================
  suite.test({
    id: "T4-SC-09",
    features: [20, 21, 22, 24],
    tier: 4,
    title: "Fail-closed security & anti-SSRF defense across BYOK Vault (503 no master key), forged SVG (422), custom AI URL (400)",
    tags: ["workload", "security", "ssrf", "fail-closed"],
    fn: async () => {
      const hNoKey = edge.createEdgeHarness({ byokMasterKey: null });
      const hSec = edge.createEdgeHarness();
      try {
        assert.equal(hSec.db.hasTable("step_up_grants"), true, "Track C1 table step_up_grants missing");
        assert.equal(hSec.db.hasTable("user_secrets"), true, "Track C1 table user_secrets missing");

        const adaNoKey = await hNoKey.registerPasskeyUser({ handle: "ada_nokey", displayName: "Ada" });
        const keysInfo = await hNoKey.requestJson("/api/vault/keys", { cookie: adaNoKey.cookie });
        assert.equal(keysInfo.status, 200);
        assert.equal(keysInfo.json?.masterConfigured, false);
        const noKeyGrant = await hNoKey.performStepUp({
          cookie: adaNoKey.cookie,
          authenticator: adaNoKey.authenticator,
          scope: "vault_write",
        });
        assert.equal(noKeyGrant.status, 200);
        const fail503 = await hNoKey.requestJson("/api/vault/keys/gemini", {
          method: "PUT",
          cookie: noKeyGrant.combinedCookie,
          headers: noKeyGrant.grantHeaders,
          body: { apiKey: TEST_KEY_GEMINI },
        });
        assert.equal(fail503.status, 503, "BYOK vault must fail closed with 503 when BYOK_MASTER_KEY is unset");

        const ada = await hSec.registerPasskeyUser({ handle: "ada_sec", displayName: "Ada" });
        const bob = await hSec.registerPasskeyUser({ handle: "bob_sec", displayName: "Bob" });
        await hSec.createPublishedSite({
          cookie: ada.cookie,
          slug: "sec-site",
          worldTemplate: "custom",
          lslSource: NOIR_PRESS_LSL,
          published: true,
        });

        const badUv = await hSec.performStepUp({
          cookie: ada.cookie,
          authenticator: ada.authenticator,
          scope: "vault_write",
          uv: false,
        });
        assert.equal(badUv.ok, false);

        const { stepUp: expiredGrant } = await vaultKey(hSec, ada, "gemini", TEST_KEY_GEMINI);
        await vaultKey(hSec, ada, "cloudflare_pages", TEST_KEY_CF_PAGES, { accountId: "acct_sec", projectName: "sec" });
        const expRes = await hSec.expireStepUpGrants({ userId: ada.user.id });
        assert.equal(expRes.ok, true);

        const expiredAttempt = await hSec.requestJson("/api/vault/keys/gemini", {
          method: "PUT",
          cookie: expiredGrant.combinedCookie,
          headers: expiredGrant.grantHeaders,
          body: { apiKey: TEST_KEY_GEMINI },
        });
        assert.equal(expiredAttempt.status, 403);

        const bobGrant = await hSec.performStepUp({
          cookie: bob.cookie,
          authenticator: bob.authenticator,
          scope: "deploy",
        });
        assert.equal(bobGrant.status, 200);
        const crossUserDeploy = await hSec.requestJson("/api/sites/sec-site/deploy/neocities", {
          method: "POST",
          cookie: bobGrant.combinedCookie,
          headers: bobGrant.grantHeaders,
          body: { sitename: "bobsec" },
        });
        assert.equal(crossUserDeploy.status, 403);

        const aiGrant = await hSec.performStepUp({
          cookie: ada.cookie,
          authenticator: ada.authenticator,
          scope: "ai_generate",
        });
        const deployGrant = await hSec.performStepUp({
          cookie: ada.cookie,
          authenticator: ada.authenticator,
          scope: "deploy",
        });

        await edge.withMockedFetch(
          async () => ({ status: 500, text: `upstream error token=${TEST_KEY_GEMINI}` }),
          async (ctrl) => {
            const ssrfImg = await hSec.requestJson("/api/ai/generate-image", {
              method: "POST",
              cookie: aiGrant.combinedCookie,
              headers: aiGrant.grantHeaders,
              body: {
                siteSlug: "sec-site",
                baseUrl: "https://169.254.169.254/latest/meta-data/",
                model: "gemini-3.1-flash-image",
                prompt: "test",
              },
            });
            assert.equal(ssrfImg.status, 400);

            const ssrfDraft = await hSec.requestJson("/api/ai/generate-draft", {
              method: "POST",
              cookie: aiGrant.combinedCookie,
              headers: aiGrant.grantHeaders,
              body: { provider: "gemini", endpoint: "https://evil.example/v1", prompt: "test" },
            });
            assert.equal(ssrfDraft.status, 400);

            const disallowedModel = await hSec.requestJson("/api/ai/generate-image", {
              method: "POST",
              cookie: aiGrant.combinedCookie,
              headers: aiGrant.grantHeaders,
              body: { siteSlug: "sec-site", model: "lyria-3.5", prompt: "test" },
            });
            assert.ok(disallowedModel.status === 400 || disallowedModel.status === 422);

            const ssrfDeploy = await hSec.requestJson("/api/sites/sec-site/deploy/cloudflare-pages", {
              method: "POST",
              cookie: deployGrant.combinedCookie,
              headers: deployGrant.grantHeaders,
              body: { baseUrl: "https://evil.example", accountId: "../evil", projectName: "p1" },
            });
            assert.equal(ssrfDeploy.status, 400);
            assert.equal(ctrl.calls.length, 0, "Anti-SSRF & allowlist rejections must occur before upstream fetch");
          },
        );

        await edge.withMockedFetch(
          async () => ({
            status: 200,
            json: {
              id: "forged-svg",
              status: "completed",
              outputs: [
                {
                  type: "image",
                  mime_type: "image/png",
                  data: Buffer.from("<svg><script>alert(1)</script></svg>").toString("base64"),
                },
              ],
            },
          }),
          async () => {
            const forged = await hSec.requestJson("/api/ai/generate-image", {
              method: "POST",
              cookie: aiGrant.combinedCookie,
              headers: aiGrant.grantHeaders,
              body: { siteSlug: "sec-site", model: "gemini-3.1-flash-image", prompt: "test" },
            });
            assert.equal(forged.status, 422);
            assert.equal(hSec.siteAssets.size(), 0);
            if (hSec.db.hasTable("site_assets")) {
              const row = await hSec.db.prepare("SELECT COUNT(*) AS n FROM site_assets").first();
              assert.equal(row?.n, 0);
            }
          },
        );
      } finally {
        hNoKey.close();
        hSec.close();
      }
    },
  });

  // =========================================================================
  // SCENARIO 10
  // =========================================================================
  suite.test({
    id: "T4-SC-10",
    features: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    tier: 4,
    title: "Multi-world parity smoke across all 5 migrated examples/*.lsl + generic JS UI without worldId branches",
    tags: ["workload", "examples", "parity", "generic"],
    fn: async ({ assert: a, cli }) => {
      const unitRes = await cli.runNodeTestFile("tests/unit/no-world-special-cases.test.mjs");
      assert.equal(unitRes.status, 0, `no-world-special-cases.test.mjs failed:\n${unitRes.stdout}\n${unitRes.stderr}`);

      const { computeWorldVerbs } = await cli.loadRepoModule("adapters/browser/web/verbs.js");
      const { getMapThemeForWorld } = await cli.loadRepoModule("adapters/browser/web/map.js");
      const { getPreferredCreateKinds } = await cli.loadRepoModule("adapters/browser/web/modes/helpers.js");

      for (const ex of EXAMPLE_WORLDS) {
        const src = cli.readRepoFile(ex.file);
        const rkt = await cli.evalLslRacket(src);
        assert.equal(rkt.compileOk, true, `${ex.file} Racket compile failed`);
        assert.equal(rkt.reader?.ok, true, `${ex.file} #lang lsl reader failed`);

        const st = await cli.initWorldJs(ex.id);
        const sc = await cli.getSceneJs(st);
        const bp = await cli.getBlueprintJs(st);
        const vocab = await cli.getVocabularyJs(st);

        assert.equal(sc.title, rkt.scene.title);
        assert.equal(sc.defaultMode, ex.defaultMode);
        assert.ok(vocab.verbs.includes("search"), `${ex.id} vocabulary missing search`);
        assert.equal(sc.allThings.some((t) => t.isMap === true && t.id === ex.mapId), true, `${ex.id} missing map ${ex.mapId}`);
        a.assertLedgerSummary(sc.ledgerSummary);

        const srch = await cli.runActionJs(st, "search", sc.room.name);
        a.assertEnvelope(srch, { ok: true, status: 200 });
        assert.ok(Array.isArray(srch.results));

        assert.equal(computeWorldVerbs(sc, bp).some((v) => v.id === "search"), true);
        assert.ok(getMapThemeForWorld(ex.id, sc).title);
        assert.ok(getPreferredCreateKinds(sc, bp).length >= 1);

        const exported = await cli.exportStateJs(st);
        const reimported = await cli.importStateJs(JSON.parse(JSON.stringify(exported)), ex.id);
        const sc2 = await cli.getSceneJs(reimported);
        assert.equal(sc2.title, sc.title);
        assert.equal(sc2.room.id, sc.room.id);
      }

      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar" }, async (page) => {
        for (const ex of EXAMPLE_WORLDS) {
          await page.eval(async (id) => window.lslApp.selectWorld(id), ex.id);
          await page.waitFor(
            (id) => window.lslApp.getWorldId() === id,
            { args: [ex.id], timeoutMs: 2500, label: `selectWorld ${ex.id}` },
          );
          const ui = await page.eval(() => ({
            title: (document.querySelector("#app-title")?.textContent || "").trim(),
            subtitle: (document.querySelector("#app-subtitle")?.textContent || "").trim(),
            ledger: (document.querySelector("#status-ledger")?.textContent || "").trim(),
          }));
          assert.ok(ui.title.length > 0 && ui.subtitle.length > 0 && ui.ledger.length > 0);
        }
        page.assertClean("T4-SC-10");
      });
    },
  });

  // =========================================================================
  // SCENARIO 11
  // =========================================================================
  suite.test({
    id: "T4-SC-11",
    features: [5, 12, 21, 22, 23],
    tier: 4,
    title: "AI draft generation (Gemini / OpenRouter) -> untrusted Compose buffer -> Wiki save -> SSR/static export",
    tags: ["workload", "ai", "wiki", "ssr", "static-bundle"],
    fn: async ({ cli }) => {
      assertStaticBundleExists(cli);
      assertVaultModuleExists(cli);

      const h = edge.createEdgeHarness();
      try {
        const reg = await h.registerPasskeyUser({ handle: "ada_draft", displayName: "Ada" });
        await h.createPublishedSite({
          cookie: reg.cookie,
          slug: "ai-pub",
          worldTemplate: "custom",
          lslSource: MINI_WIKI_LSL,
          published: true,
        });
        await vaultKey(h, reg, "gemini", TEST_KEY_GEMINI);
        await vaultKey(h, reg, "openrouter", TEST_KEY_OPENROUTER);
        const aiGrant = await h.performStepUp({
          cookie: reg.cookie,
          authenticator: reg.authenticator,
          scope: "ai_generate",
        });
        assert.equal(aiGrant.status, 200);

        const beforeRow = await h.db.prepare("SELECT state_json, version FROM sites WHERE slug = ?").bind("ai-pub").first();
        assert.ok(beforeRow, "Expected sites row for ai-pub before AI draft calls");
        const generatedMd = "## AI Draft\n\nProse linking [[page-alpha|Page Alpha]].";

        let geminiContent = "";
        await edge.withMockedFetch(
          async (req) => {
            if (req.hostname === "generativelanguage.googleapis.com") {
              return { status: 200, json: { id: "d1", status: "completed", outputs: [{ type: "text", text: generatedMd }] } };
            }
            if (req.hostname === "openrouter.ai") {
              return { status: 200, json: { id: "d2", choices: [{ index: 0, message: { role: "assistant", content: generatedMd } }] } };
            }
            return { status: 404, json: { error: "unexpected" } };
          },
          async () => {
            const gRes = await h.requestJson("/api/ai/generate-draft", {
              method: "POST",
              cookie: aiGrant.combinedCookie,
              headers: aiGrant.grantHeaders,
              body: { provider: "gemini", model: "gemini-4-hydrogen", prompt: "Draft page" },
            });
            assert.equal(gRes.status, 200);
            geminiContent = gRes.json.content;

            const oRes = await h.requestJson("/api/ai/generate-draft", {
              method: "POST",
              cookie: aiGrant.combinedCookie,
              headers: aiGrant.grantHeaders,
              body: { provider: "openrouter", model: "anthropic/claude-3.5-sonnet", prompt: "Draft page" },
            });
            assert.equal(oRes.status, 200);
            assert.equal(oRes.json.content, generatedMd);
          },
        );

        const afterRow = await h.db.prepare("SELECT state_json, version FROM sites WHERE slug = ?").bind("ai-pub").first();
        assert.ok(afterRow, "Expected sites row for ai-pub after AI draft calls");
        assert.equal(afterRow.version, beforeRow.version, "AI draft generation must not mutate site state");
        assert.equal(afterRow.state_json, beforeRow.state_json);

        const saveRes = await h.requestJson("/api/sites/ai-pub/action", {
          method: "PUT",
          cookie: reg.cookie,
          body: {
            verb: "create",
            direct: "wikipage",
            payload: { title: "AI Draft Page", slug: "ai-draft-page", body: geminiContent, published: true },
          },
        });
        assert.ok(saveRes.status === 200 || saveRes.status === 201);

        const siteJson = await h.requestJson("/api/sites/ai-pub", { cookie: reg.cookie });
        assert.equal(siteJson.status, 200);
        const stState = siteJson.json?.site?.state || {};
        const d1Things = Array.isArray(stState.things) ? stState.things : Object.values(stState.things || {});
        const talStaticCheck = await renderTalSiteFiles({
          cli,
          title: "Gazette Wiki",
          things: d1Things,
          routes: stState.rooms || [],
          baseSitePath: ".",
          staticMode: true,
        });
        assert.ok(talStaticCheck["p/ai-draft-page.html"]);
        assert.equal(talStaticCheck["p/ai-draft-page.html"].content.includes("/u/"), false);

        const aiStaticFiles = await renderTalSiteFiles({
          cli,
          title: "Gazette Wiki",
          things: d1Things,
          routes: stState.rooms || [],
          baseSitePath: "/u/ada_draft/ai-pub",
          staticMode: false,
          interactive: true,
          csp: "self",
        });
        const aiUploadRes = await h.requestJson("/api/sites/ai-pub/static", {
          method: "PUT",
          cookie: reg.cookie,
          body: { files: aiStaticFiles },
        });
        assert.equal(aiUploadRes.status, 200);

        const ssrIndex = await h.requestText("/u/ada_draft/ai-pub", { headers: { accept: "text/html" } });
        assert.equal(ssrIndex.status, 200);
        assert.ok(ssrIndex.text.includes("AI Draft Page"));
        assert.equal(ssrIndex.text.includes("## AI Draft"), false, "Expected clean excerpt");

        const ssrAlpha = await h.requestText("/u/ada_draft/ai-pub/p/page-alpha", { headers: { accept: "text/html" } });
        assert.equal(ssrAlpha.status, 200);
        assert.match(ssrAlpha.text, /Incoming Links/i);
      } finally {
        h.close();
      }
    },
  });

  // =========================================================================
  // SCENARIO 12
  // =========================================================================
  suite.test({
    id: "T4-SC-12",
    features: [25],
    tier: 4,
    title: "End-to-end release readiness: ADR 0016/0017 Accepted, PLAN.html absent, hygiene & asset/snippet gates green",
    tags: ["workload", "release", "hygiene", "adr"],
    fn: async ({ cli }) => {
      assert.equal(cli.repoFileExists("PLAN.html"), false, "Dangling PLAN.html must be removed from repo root");

      const adr16 = cli.readRepoFile("docs/adr/0016-passkey-bound-byok-ai-and-permanent-deployment.md");
      const adr17 = cli.readRepoFile("docs/adr/0017-lsl-as-the-true-framework-zero-js-world-special-cases.md");
      const adrReadme = cli.readRepoFile("docs/adr/README.md");
      assert.match(adr16, /^-\s+\*\*Status:\*\*\s+Accepted\b/m);
      assert.match(adr17, /^-\s+\*\*Status:\*\*\s+Accepted\b/m);
      assert.match(adrReadme, /\|\s*\[0016\][^\n]*\|\s*Accepted\s*\|/);
      assert.match(adrReadme, /\|\s*\[0017\][^\n]*\|\s*Accepted\s*\|/);

      const hyg = await cli.runRepoScript("scripts/check-hygiene.rkt", ["--all-history"]);
      assert.equal(hyg.status, 0, `check-hygiene.rkt --all-history failed:\n${hyg.stdout}\n${hyg.stderr}`);
      const assets = await cli.runRepoScript("scripts/check-assets.rkt");
      assert.equal(assets.status, 0, `check-assets.rkt failed:\n${assets.stdout}\n${assets.stderr}`);
      const snips = await cli.runRepoScript("scripts/check-tutorial-snippets.rkt");
      assert.equal(snips.status, 0, `check-tutorial-snippets.rkt failed:\n${snips.stdout}\n${snips.stderr}`);

      assert.equal(cli.repoFileExists("docs/provenance/TRANSCRIPT.md"), true);
      const transcript = cli.readRepoFile("docs/provenance/TRANSCRIPT.md");
      assert.ok(transcript.length > 100);
      assert.equal(cli.HOST_PATH_RE.test(transcript), false, "TRANSCRIPT.md must not leak host paths");

      const wfDir = path.join(cli.REPO_ROOT, ".github", "workflows");
      const wfs = fs.readdirSync(wfDir).filter((f) => /\.ya?ml$/i.test(f));
      assert.ok(wfs.length >= 1);
      for (const wf of wfs) {
        const txt = fs.readFileSync(path.join(wfDir, wf), "utf8");
        assert.match(txt, /^permissions:/m, `${wf} missing permissions:`);
        const uses = [...txt.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
        for (const u of uses) {
          if (u.startsWith("./")) continue;
          assert.match(u, /@[0-9a-f]{40}$/, `${wf} action not SHA-pinned: ${u}`);
        }
      }
    },
  });

  // =========================================================================
  // SCENARIO 13
  // =========================================================================
  suite.test({
    id: "T4-SC-13",
    features: [23, 24],
    tier: 4,
    title: "Offline/PWA manifest & relative-path static archive verification across generated assets & subpages",
    tags: ["workload", "static-bundle", "pwa", "subpath"],
    fn: async ({ cli }) => {
      assertStaticBundleExists(cli);
      const mod = await cli.loadRepoModule("adapters/browser/web/static-bundle.js");
      const compiler = resolveStaticBundleCompiler(mod);
      assert.equal(typeof compiler, "function");

      const st = await cli.initCustomWorldJs(MINI_WIKI_LSL, "subpath-site");
      const scene = await cli.getSceneJs(st);
      const blueprint = await cli.getBlueprintJs(st);
      const snapshot = await cli.exportStateJs(st);

      const files = normalizeStaticBundleFiles(
        await compiler({
          worldId: "subpath-site",
          title: scene.title,
          subtitle: scene.subtitle,
          intro: scene.intro,
          slug: "subpath-site",
          lslSource: MINI_WIKI_LSL,
          blueprint,
          scene,
          snapshot,
          generatedAssets: [{ id: "desk-plate-01", mimeType: "image/png", bytes: VALID_PNG_BYTES }],
        }),
      );

      for (const reqPath of ["manifest.json", ".nojekyll", "snapshot.json", "world.lsl"]) {
        assert.ok(files.has(reqPath), `Missing ${reqPath}`);
      }
      const assetKey = [...files.keys()].find((k) => k.startsWith("assets/") && k.includes("desk-plate-01"));
      assert.ok(assetKey, "Missing generated asset under assets/");

      const manifest = JSON.parse(asUtf8Text(files.get("manifest.json")));
      assert.equal(manifest.start_url, "./");
      assert.equal(manifest.scope, "./");
      for (const icon of manifest.icons || []) {
        assert.ok(icon.src.startsWith("./"), `Expected relative icon src, got ${icon.src}`);
      }

      const talHtmlFiles = await renderTalSiteFiles({
        cli,
        title: scene.title,
        subtitle: scene.subtitle,
        intro: scene.intro,
        things: scene.allThings || [],
        routes: blueprint.routes || [],
        baseSitePath: ".",
        staticMode: true,
        interactive: false,
      });
      for (const [k, v] of Object.entries(talHtmlFiles)) {
        files.set(k, v.content);
      }
      assert.ok(files.has("index.html") && files.has("p/page-alpha.html") && files.has("p/page-beta.html"));

      await cli.withTempDir("lsl-e2e-static-subpath-", async (dir) => {
        for (const [rel, raw] of files.entries()) {
          const outPath = path.join(dir, rel);
          fs.mkdirSync(path.dirname(outPath), { recursive: true });
          if (raw instanceof Uint8Array || ArrayBuffer.isView(raw)) {
            fs.writeFileSync(outPath, Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength));
          } else {
            fs.writeFileSync(outPath, String(raw), "utf8");
          }
        }

        const prefix = "/my-user/my-site";
        const server = http.createServer((req, res) => {
          const url = new URL(req.url || "/", "http://127.0.0.1");
          if (!url.pathname.startsWith(`${prefix}/`) && url.pathname !== prefix) {
            res.writeHead(404, { "Content-Type": "text/plain" });
            res.end("Root path leaked outside subpath");
            return;
          }
          let rel = url.pathname.slice(prefix.length) || "/index.html";
          if (rel === "/") rel = "/index.html";
          const target = path.resolve(dir, `.${rel}`);
          if (!target.startsWith(path.resolve(dir)) || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
            res.writeHead(404, { "Content-Type": "text/plain" });
            res.end("Not found");
            return;
          }
          const ext = path.extname(target).toLowerCase();
          const mime = browser.MIME_TYPES[ext] || "application/octet-stream";
          res.writeHead(200, { "Content-Type": mime });
          fs.createReadStream(target).pipe(res);
        });

        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const port = server.address().port;
        const baseUrl = `http://127.0.0.1:${port}`;
        const cdpBrowser = await browser.launchCdpBrowser();
        try {
          const page = await cdpBrowser.openPage({ viewport: "mobile", baseUrl });
          try {
            await page.goto(`${prefix}/index.html`, { waitForApp: false });
            const assetFetch = await page.eval(
              async (p) => {
                const r = await fetch(p);
                return r.status;
              },
              `${prefix}/${assetKey}`,
            );
            assert.equal(assetFetch, 200);
            const manifestFetch = await page.eval(async () => (await fetch("./manifest.json")).status);
            assert.equal(manifestFetch, 200);
            await page.click("a[href*='page-alpha.html']", { label: "relative subpage link" });
            await page.waitFor(
              () =>
                window.location.pathname.endsWith("/p/page-alpha.html") &&
                document.readyState === "complete" &&
                Boolean(document.querySelector("a[href*='page-beta.html']")),
              {
                timeoutMs: 2500,
                label: "navigated to subpath subpage",
              },
            );
            await page.click("a[href*='page-beta.html']", { label: "cross-page wikilink" });
            await page.waitFor(
              () =>
                window.location.pathname.endsWith("/p/page-beta.html") &&
                document.readyState === "complete" &&
                Boolean(document.querySelector(".prose")),
              {
                timeoutMs: 2500,
                label: "navigated to sibling subpath subpage",
              },
            );
            const bodyTxt = await page.eval(() => document.body.textContent || "");
            assert.equal(bodyTxt.includes("/u/"), false);
            page.assertClean("T4-SC-13");
          } finally {
            await page.close();
          }
        } finally {
          await cdpBrowser.close();
          server.closeAllConnections?.();
          await new Promise((resolve) => server.close(resolve));
        }
      });
    },
  });
}
