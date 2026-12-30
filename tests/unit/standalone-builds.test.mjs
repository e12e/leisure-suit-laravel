import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createModesController } from "../../adapters/browser/web/modes.js";
import {
  loadPublishedSiteAction,
  publishSiteAction,
  renderWizardPublishSlotView,
} from "../../adapters/browser/web/auth/publish.js";
import { renderPublicArticleHtml, renderPublicSiteHtml } from "../../adapters/edge/cloudflare/src/edge/render.js";
import { parseStatePayload } from "../../adapters/edge/cloudflare/src/edge/sites.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const BUILD_APP_RKT = path.join(REPO_ROOT, "scripts", "build-app.rkt");
const RUN_RACKET_JS = path.join(REPO_ROOT, "scripts", "run-racket.mjs");
const SKIP_RACKET =
  process.env.LSL_CI_NODE_ONLY === "1"
    ? "Racket unavailable under LSL_CI_NODE_ONLY=1"
    : false;

function runBuildApp(args) {
  return spawnSync("node", [RUN_RACKET_JS, "racket", BUILD_APP_RKT, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
}

function listFilesRecursive(dir, root = dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(full, root));
    } else if (entry.isFile()) {
      out.push(path.relative(root, full).replace(/\\/g, "/"));
    }
  }
  return out.sort();
}

function makeFakeDom() {
  class El {
    constructor(tag, doc) {
      this.tagName = tag.toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.attributes = new Map();
      this.listeners = new Map();
      this.style = {};
      this.dataset = {};
      this.hidden = false;
      this.inert = false;
      this.className = "";
      this._text = "";
      this.value = "";
      this.selected = false;
      this.classList = {
        add: (...cls) => {
          const s = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const c of cls) s.add(c);
          this.className = Array.from(s).join(" ");
        },
        remove: (...cls) => {
          const s = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const c of cls) s.delete(c);
          this.className = Array.from(s).join(" ");
        },
        contains: (c) => this.className.split(/\s+/).includes(c),
      };
    }
    set id(v) {
      this.attributes.set("id", String(v));
    }
    get id() {
      return this.attributes.get("id") || "";
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
    }
    getAttribute(k) {
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }
    removeAttribute(k) {
      this.attributes.delete(k);
    }
    append(...nodes) {
      for (const n of nodes) {
        if (n && typeof n === "object") {
          n.parentElement = this;
          this.children.push(n);
        }
      }
    }
    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    async dispatch(type, ev = {}) {
      for (const fn of this.listeners.get(type) || []) {
        await fn({ type, target: this, preventDefault() {}, ...ev });
      }
    }
    set textContent(v) {
      this._text = String(v ?? "");
    }
    get textContent() {
      return this._text + this.children.map((c) => c.textContent).join("");
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children || []) {
          if (sel.startsWith("#") && c.id === sel.slice(1)) out.push(c);
          else if (!sel.startsWith("#") && c.tagName === sel.toUpperCase()) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
  }
  const doc = {
    documentElement: new El("html", null),
    body: new El("body", null),
    createElement: (tag) => new El(tag, doc),
    getElementById(id) {
      const find = (node) => {
        for (const c of node.children || []) {
          if (c.id === id) return c;
          const nested = find(c);
          if (nested) return nested;
        }
        return null;
      };
      return find(doc.body);
    },
    querySelector: () => null,
  };
  return doc;
}

const tempDirs = [];
function makeOutDir(label) {
  const td = fs.mkdtempSync(path.join(os.tmpdir(), `lsl-${label}-`));
  tempDirs.push(td);
  return td;
}

test.after(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("build-app validates CLI flags and LSL compile errors non-zero", { skip: SKIP_RACKET }, () => {
  const outBadTarget = makeOutDir("bad-target");
  const badTarget = runBuildApp([
    "--world",
    "examples/client-homepage.lsl",
    "--target",
    "desktop",
    "--out",
    outBadTarget,
  ]);
  assert.notEqual(badTarget.status, 0);
  assert.match(badTarget.stderr, /Invalid --target/);

  const missingWorld = runBuildApp([
    "--world",
    "examples/does-not-exist-world.lsl",
    "--target",
    "web",
    "--out",
    outBadTarget,
  ]);
  assert.notEqual(missingWorld.status, 0);
  assert.match(missingWorld.stderr, /not found/i);

  const badLslDir = makeOutDir("bad-lsl");
  const badLslPath = path.join(badLslDir, "broken.lsl");
  fs.writeFileSync(badLslPath, "#lang lsl\nThis is completely broken syntax\n", "utf8");
  const badCompile = runBuildApp(["--world", badLslPath, "--target", "web", "--out", makeOutDir("bad-out")]);
  assert.notEqual(badCompile.status, 0);
  assert.ok(badCompile.stderr.trim().length > 0);
});

test("build-app --target web emits 0-JS static Swiss Business site with relative links and --interactive adds pub-search.js", { skip: SKIP_RACKET }, () => {
  const outWeb = makeOutDir("client-web");
  const res = runBuildApp([
    "--world",
    "examples/client-homepage.lsl",
    "--target",
    "web",
    "--base-url",
    "https://northwind.example",
    "--out",
    outWeb,
  ]);
  assert.equal(res.status, 0, res.stderr || res.stdout);

  const files = listFilesRecursive(outWeb);
  assert.ok(files.includes("index.html"));
  assert.ok(files.includes("p/home.html"));
  assert.ok(files.includes("p/website-design.html"));
  assert.ok(files.includes("sitemap.xml"));
  assert.ok(files.includes("feed.xml"));
  assert.ok(files.includes("robots.txt"));
  assert.ok(files.includes("assets/favicon.svg"));
  assert.equal(
    files.some((f) => f.endsWith(".js") || f.endsWith(".mjs")),
    false,
    `Expected zero JS files in default --target web build, found: ${files.filter((f) => f.endsWith(".js"))}`,
  );

  for (const rel of files.filter((f) => f.endsWith(".html"))) {
    const html = fs.readFileSync(path.join(outWeb, rel), "utf8");
    assert.doesNotMatch(html, /<script\b/i, `${rel} must contain zero <script> tags`);
    assert.doesNotMatch(html, /mode-adventure-btn|mode-wizard-btn|world-select|adventure-view|wizard-view|quick-worlds-bar/);
    assert.doesNotMatch(html, /<details[^>]*class="footer-audio-disclosure"|id="pub-(?:read|stop|describe)-btn"|id="pub-search-input"/);
    assert.doesNotMatch(html, /Leisure Suit Laravel/i);
    assert.doesNotMatch(html, /(?:src|href)\s*=\s*["']\/(?!\/)/i, `${rel} must use relative links`);
  }

  // Also verify wiki-handbook template omits audio disclosure and pub-search-input when built non-interactively
  const outWikiWeb = makeOutDir("corpwiki-web");
  const resWikiWeb = runBuildApp([
    "--world",
    "examples/corporate-wiki.lsl",
    "--target",
    "web",
    "--out",
    outWikiWeb,
  ]);
  assert.equal(resWikiWeb.status, 0, resWikiWeb.stderr || resWikiWeb.stdout);
  const wikiIndex = fs.readFileSync(path.join(outWikiWeb, "index.html"), "utf8");
  assert.doesNotMatch(
    wikiIndex,
    /<script\b|<details[^>]*class="footer-audio-disclosure"|id="pub-(?:read|stop|describe)-btn"|id="pub-search-input"/i,
  );

  const outWikiInt = makeOutDir("corpwiki-web-interactive");
  const resWikiInt = runBuildApp([
    "--world",
    "examples/corporate-wiki.lsl",
    "--target",
    "web",
    "--interactive",
    "--out",
    outWikiInt,
  ]);
  assert.equal(resWikiInt.status, 0, resWikiInt.stderr || resWikiInt.stdout);
  const wikiIntIndex = fs.readFileSync(path.join(outWikiInt, "index.html"), "utf8");
  assert.match(wikiIntIndex, /id="pub-search-input"/);
  assert.doesNotMatch(wikiIntIndex, /<details[^>]*class="footer-audio-disclosure"/);

  const indexHtml = fs.readFileSync(path.join(outWeb, "index.html"), "utf8");
  assert.match(indexHtml, /Northwind Studio/);
  assert.match(indexHtml, /href="\.\/assets\/favicon\.svg"/);
  assert.match(indexHtml, /href="\.\/p\/home\.html"/);

  const subHtml = fs.readFileSync(path.join(outWeb, "p/website-design.html"), "utf8");
  assert.match(subHtml, /href="\.\.\/assets\/favicon\.svg"/);
  assert.match(subHtml, /href="\.\.\/index\.html"/);

  const sitemapXml = fs.readFileSync(path.join(outWeb, "sitemap.xml"), "utf8");
  assert.match(sitemapXml, /https:\/\/northwind\.example\/index\.html/);
  assert.match(sitemapXml, /https:\/\/northwind\.example\/p\/website-design\.html/);

  const outInteractive = makeOutDir("client-web-interactive");
  const resInt = runBuildApp([
    "--world",
    "examples/client-homepage.lsl",
    "--target",
    "web",
    "--interactive",
    "--out",
    outInteractive,
  ]);
  assert.equal(resInt.status, 0, resInt.stderr || resInt.stdout);
  assert.ok(fs.existsSync(path.join(outInteractive, "pub-search.js")));
  const intIndex = fs.readFileSync(path.join(outInteractive, "index.html"), "utf8");
  const intSub = fs.readFileSync(path.join(outInteractive, "p/home.html"), "utf8");
  assert.match(intIndex, /<script src="\.\/pub-search\.js" defer><\/script>/);
  assert.match(intSub, /<script src="\.\.\/pub-search\.js" defer><\/script>/);
});

test("build-app --target game emits isolated single-world Oregon Trail bundle, scoped assets, and supports --no-tts", { skip: SKIP_RACKET }, async () => {
  const outGame = makeOutDir("oregon-game");
  const resDefault = runBuildApp([
    "--world",
    "examples/oregon-trail.lsl",
    "--target",
    "game",
    "--out",
    outGame,
  ]);
  assert.equal(resDefault.status, 0, resDefault.stderr || resDefault.stdout);

  const filesDefault = listFilesRecursive(outGame);
  assert.ok(filesDefault.includes("index.html"));
  assert.ok(filesDefault.includes("js-entry.js"));
  assert.ok(filesDefault.includes("manifest.webmanifest"));
  assert.ok(filesDefault.includes("sw.js"));
  assert.ok(filesDefault.includes("sw-precache-manifest.json"));
  assert.ok(filesDefault.includes("NOTICE"));
  assert.ok(filesDefault.includes("THIRD_PARTY_NOTICES.md"));
  assert.ok(filesDefault.includes("assets/favicon.svg"));
  assert.ok(filesDefault.includes("assets/music/mach2-midnight.mod"));
  assert.ok(filesDefault.includes("assets/tts/weights/v3.pdn"));
  assert.equal(filesDefault.includes("assets/music/concorde-first-class.mod"), false);
  assert.equal(filesDefault.includes("assets/music/pina-colada-cove.mod"), false);

  for (const omitted of [
    "modes/wizard.js",
    "modes/lsl-editor.js",
    "auth/publish.js",
    "static-bundle.js",
    "admin-observability.js",
    "vote-board.js",
    "chat-companion.js",
    "ai-intent.js",
    "ai-worker.js",
    "computer-ui.js",
  ]) {
    assert.equal(fs.existsSync(path.join(outGame, omitted)), false, `${omitted} must be omitted`);
  }

  // Verify zero other worlds in compiled RacketScript bundle and single-world boot
  const entryMod = await import(`${pathToFileURL(path.join(outGame, "js-entry.js")).href}?t=${Date.now()}`);
  const worlds = entryMod.listWorlds();
  assert.equal(worlds.length, 1);
  assert.equal(worlds[0].id, "oregon-trail");
  assert.equal(worlds[0].title, "The Oregon Trail (1848)");
  const state = entryMod.initWorld();
  const bootedScene = entryMod.getScene(state);
  assert.equal(bootedScene.title, "The Oregon Trail (1848)");

  const manifest = JSON.parse(fs.readFileSync(path.join(outGame, "assets/manifest.json"), "utf8"));
  assert.equal(manifest.rooms["leftys-bar"], undefined);
  assert.equal(manifest.rooms["corpwiki-home"], undefined);

  const indexHtml = fs.readFileSync(path.join(outGame, "index.html"), "utf8");
  assert.match(indexHtml, /data-surface="game"/);
  assert.match(indexHtml, /<title>The Oregon Trail \(1848\)<\/title>/);
  assert.doesNotMatch(indexHtml, /id="browse-view"|id="wizard-view"|class="mode-switcher"|id="world-select"|id="quick-worlds-bar"|id="stage-open-browse-btn"|id="open-computer-btn"|id="open-companion-btn"/);
  const configMatch = indexHtml.match(/<script type="application\/json" id="lsl-standalone-config">([\s\S]*?)<\/script>/);
  assert.ok(configMatch, "Expected embedded #lsl-standalone-config JSON");
  const config = JSON.parse(configMatch[1]);
  assert.deepEqual(config, {
    surface: "game",
    worldId: "oregon-trail",
    title: "The Oregon Trail (1848)",
    ttsEnabled: true,
  });

  // Verify --no-tts omits assets/tts/ cleanly
  const outNoTts = makeOutDir("oregon-game-no-tts");
  const resNoTts = runBuildApp([
    "--world",
    "examples/oregon-trail.lsl",
    "--target",
    "game",
    "--no-tts",
    "--out",
    outNoTts,
  ]);
  assert.equal(resNoTts.status, 0, resNoTts.stderr || resNoTts.stdout);
  assert.equal(fs.existsSync(path.join(outNoTts, "assets/tts")), false);
  const noTtsHtml = fs.readFileSync(path.join(outNoTts, "index.html"), "utf8");
  const noTtsCfg = JSON.parse(
    noTtsHtml.match(/<script type="application\/json" id="lsl-standalone-config">([\s\S]*?)<\/script>/)[1],
  );
  assert.equal(noTtsCfg.ttsEnabled, false);

  // Verify standalone runtime imports load cleanly in Node and lock surface=game via #lsl-standalone-config
  await import(pathToFileURL(path.join(outNoTts, "auth/vault.js")).href);
  const modesMod = await import(`${pathToFileURL(path.join(outNoTts, "modes.js")).href}?standalone=1`);
  const modesSrc = fs.readFileSync(path.join(outNoTts, "modes.js"), "utf8");
  const appSrc = fs.readFileSync(path.join(outNoTts, "app.js"), "utf8");
  assert.doesNotMatch(modesSrc, /from "\.\/modes\/wizard\.js"/);
  assert.doesNotMatch(modesSrc, /from "\.\/modes\/browse\.js"/);
  assert.doesNotMatch(appSrc, /from "\.\/auth\.js"/);
  assert.doesNotMatch(appSrc, /from "\.\/sync\.js"/);
  assert.match(appSrc, /lockedStandaloneSurface === "game"\s*\?\s*noopModalController/s);
  assert.match(appSrc, /readStandaloneConfig\(\)\?\.surface === "game"/);

  const doc = makeFakeDom();
  const cfgEl = doc.createElement("script");
  cfgEl.id = "lsl-standalone-config";
  cfgEl.textContent = JSON.stringify(noTtsCfg);
  const advView = doc.createElement("div");
  advView.id = "adventure-view";
  doc.body.append(cfgEl, advView);
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const ctrl = modesMod.createModesController({ adventureView: advView });
    assert.equal(ctrl.getSurface(), "game");
    assert.equal(ctrl.getMode(), "adventure");
    assert.equal(doc.documentElement.dataset.surface, "game");
    assert.equal(await ctrl.setMode("wizard", { silent: true }), "adventure");
  } finally {
    globalThis.document = prevDoc;
  }
});

test("Standalone modes.js and app.js enforce #lsl-standalone-config surface locks without static studio imports", async () => {
  const modesSrc = fs.readFileSync(path.join(REPO_ROOT, "adapters/browser/web/modes.js"), "utf8");
  const appSrc = fs.readFileSync(path.join(REPO_ROOT, "adapters/browser/web/app.js"), "utf8");
  assert.doesNotMatch(modesSrc, /from "\.\/modes\/wizard\.js"/);
  assert.doesNotMatch(modesSrc, /from "\.\/modes\/browse\.js"/);
  assert.doesNotMatch(appSrc, /from "\.\/auth\.js"/);
  assert.doesNotMatch(appSrc, /from "\.\/sync\.js"/);
  assert.match(appSrc, /lockedStandaloneSurface === "game"\s*\?\s*noopModalController/s);
  assert.match(appSrc, /readStandaloneConfig\(\)\?\.surface === "game"/);

  const doc = makeFakeDom();
  const cfgEl = doc.createElement("script");
  cfgEl.id = "lsl-standalone-config";
  cfgEl.textContent = JSON.stringify({ surface: "game", worldId: "oregon-trail", ttsEnabled: false });
  const advView = doc.createElement("div");
  advView.id = "adventure-view";
  doc.body.append(cfgEl, advView);
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const ctrl = createModesController({ adventureView: advView });
    assert.equal(ctrl.getSurface(), "game");
    assert.equal(ctrl.getMode(), "adventure");
    assert.equal(doc.documentElement.dataset.surface, "game");
    assert.equal(await ctrl.setMode("wizard", { silent: true }), "adventure");
  } finally {
    globalThis.document = prevDoc;
  }
});

test("Studio Target surface selector persists deploySurface and Edge render honors web, game, and hybrid surfaces", async () => {
  const doc = makeFakeDom();
  const slot = doc.createElement("div");
  doc.body.append(slot);
  const publishState = {
    slug: "northwind-site",
    slugDirty: true,
    published: true,
    deploySurface: "hybrid",
    sitePresentation: "",
    design: "swiss-business",
    themePreset: "swiss-business",
    sites: [],
    deployments: [],
  };

  let fetchedBodies = [];
  renderWizardPublishSlotView({
    currentWizardSlot: slot,
    doc,
    edgeAvailable: true,
    authenticated: true,
    user: { handle: "e12e" },
    publishState,
    app: {
      getWorldId: () => "client-homepage",
      getScene: () => ({ title: "Northwind Studio", design: "swiss-business", room: { id: "home" } }),
      getBlueprint: () => ({ title: "Northwind Studio", design: "swiss-business" }),
      getTransport: () => ({ mode: "local", exportState: async () => ({ currentRoom: "home", worldId: "client-homepage" }) }),
    },
    renderWizardPublishSlot: () => {},
    renderMcpTokenSlot: () => {},
    renderAuthSlot: () => {},
    syncWorldContext: () => ({ changed: false }),
    openDialog: () => {},
    renderAll: () => {},
    publishCurrentSite: async () => {},
    loadPublishedSite: async () => {},
  });

  const surfaceSelect = doc.getElementById("wizard-deploy-surface");
  assert.ok(surfaceSelect, "Expected #wizard-deploy-surface selector in publish UI");
  const optionVals = surfaceSelect.querySelectorAll("option").map((o) => [o.value, o.textContent]);
  assert.deepEqual(optionVals, [
    ["web", "Web App"],
    ["game", "Standalone Game"],
    ["hybrid", "Full Studio"],
  ]);
  surfaceSelect.value = "game";
  await surfaceSelect.dispatch("change");
  assert.equal(publishState.deploySurface, "game");

  await publishSiteAction({
    publishState,
    app: {
      getWorldId: () => "client-homepage",
      getScene: () => ({ title: "Northwind Studio", design: "swiss-business", room: { id: "home" } }),
      getBlueprint: () => ({ title: "Northwind Studio", design: "swiss-business" }),
      getTransport: () => ({ mode: "local", exportState: async () => ({ currentRoom: "home", worldId: "client-homepage" }) }),
      announce: () => {},
    },
    fetchImpl: async (_url, init) => {
      fetchedBodies.push(typeof init.body === "string" ? JSON.parse(init.body) : init.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({ site: { slug: "northwind-site", version: 2, published: true, state: { currentRoom: "home", deploySurface: "game" } } }),
      };
    },
    fetchSameOriginJson: async (url, opts) => {
      const res = await opts.fetchImpl(url, opts);
      return { ok: res.ok, status: res.status, json: await res.json() };
    },
    renderWizardPublishSlot: () => {},
    renderAll: () => {},
    getSessionState: () => ({ edgeAvailable: true, authenticated: true, user: { handle: "e12e" } }),
  });
  assert.equal(fetchedBodies[0].state_json.deploySurface, "game");

  const loadRes = await loadPublishedSiteAction(
    {
      publishState,
      app: { importPublishedState: async () => ({ ok: true }) },
      fetchImpl: async () => ({}),
      fetchSameOriginJson: async () => ({
        ok: true,
        status: 200,
        json: {
          site: {
            slug: "northwind-site",
            version: 2,
            published: true,
            state: { currentRoom: "home", deploySurface: "web" },
          },
        },
      }),
      renderWizardPublishSlot: () => {},
      renderAll: () => {},
      getLoadGeneration: () => 1,
      nextLoadGeneration: () => 1,
      getSessionState: () => ({
        edgeAvailable: true,
        authenticated: true,
        sessionGeneration: 1,
        user: { id: "u1", handle: "e12e" },
      }),
    },
    "northwind-site",
  );
  assert.equal(loadRes.ok, true);
  assert.equal(publishState.deploySurface, "web");

  // Verify sites.js preserves deploySurface through parseStatePayload/meta
  const parsed = parseStatePayload({ currentRoom: "home", deploySurface: "game" }, "custom");
  assert.equal(parsed.currentRoom, "home");
  assert.equal(parsed.deploySurface, "game");

  // Verify Edge render.js honors deploySurface on client-homepage and custom worlds
  const baseArgs = {
    handle: "e12e",
    displayName: "e12e",
    slug: "northwind",
    title: "Northwind Studio",
    worldTemplate: "client-homepage",
    blueprint: { title: "Northwind Studio", intro: "Fast sites", design: "swiss-business" },
    state: {
      currentRoom: "home",
      deploySurface: "game",
      things: [
        {
          id: "home-page",
          kind: "Page",
          name: "Home Page",
          roomId: "home",
          properties: { slug: "home", title: "Northwind Studio", body: "# Welcome", published: true },
        },
      ],
    },
    updatedAt: "2026-12-30",
  };
  const gameHtml = renderPublicSiteHtml(baseArgs);
  assert.match(gameHtml, /data-surface="game"/);
  assert.match(gameHtml, /Launch Game/);

  const webHtml = renderPublicSiteHtml({
    ...baseArgs,
    state: { ...baseArgs.state, deploySurface: "web" },
  });
  assert.match(webHtml, /Northwind Studio/);
  assert.doesNotMatch(webHtml, /Play in Game/);

  const hybridHtml = renderPublicSiteHtml({
    ...baseArgs,
    worldTemplate: "custom",
    blueprint: { title: "Lefty Studio", intro: "Hybrid app" },
    state: { ...baseArgs.state, deploySurface: "hybrid" },
  });
  assert.match(hybridHtml, /Play in Game/);
  assert.match(hybridHtml, /Open Interactive Reader App/);

  const gameArticleHtml = renderPublicArticleHtml({
    ...baseArgs,
    record: baseArgs.state.things[0],
    allThings: baseArgs.state.things,
  });
  assert.match(gameArticleHtml, /data-surface="game"/);
});
