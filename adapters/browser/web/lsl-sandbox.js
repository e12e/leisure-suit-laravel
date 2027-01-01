/**
 * Generic Interactive #lang lsl Sandbox Widget.
 * Powers any content record carrying `starter-lsl` (and optional `solution-lsl`,
 * `check-kind`, `hint`) inside a normal LSL world with live Web, Game, and zero-JS
 * HTML Snapshot previews. Zero hardcoded lesson data; DOM nodes built via createElement/textContent.
 */

import { createLslCodeEditor } from "./modes/lsl-editor.js";
import {
  escapeHtml,
  extractWikilinks,
  normalizeLookupKey,
  renderMarkdown,
  renderMarkdownDom,
} from "./modes/markdown.js";
import { findAuthUnlockThing } from "./modes/helpers.js";
import { fallbackTokenizeLsl } from "./transport.js";

export const SANDBOX_STORAGE_KEY = "lsl_tutorial_progress_v1";

function getDefaultStorage() {
  try {
    if (typeof globalThis.window?.localStorage !== "undefined") {
      return globalThis.window.localStorage;
    }
    if (typeof globalThis.localStorage !== "undefined") {
      return globalThis.localStorage;
    }
  } catch {
    // Ignore storage SecurityError in restricted contexts.
  }
  return null;
}

export function loadSandboxProgress(storage = getDefaultStorage()) {
  const fallback = {
    completed: [],
    drafts: {},
    activeLessonId: "",
  };
  if (!storage || typeof storage.getItem !== "function") {
    return fallback;
  }
  try {
    const raw = storage.getItem(SANDBOX_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return fallback;
    const completed = Array.isArray(parsed.completed)
      ? Array.from(new Set(parsed.completed.filter((id) => typeof id === "string" && id.trim())))
      : [];
    const drafts = {};
    if (parsed.drafts && typeof parsed.drafts === "object" && !Array.isArray(parsed.drafts)) {
      for (const [k, v] of Object.entries(parsed.drafts)) {
        if (typeof k === "string" && k.trim() && typeof v === "string") {
          drafts[k] = v;
        }
      }
    }
    const activeLessonId =
      typeof parsed.activeLessonId === "string" ? parsed.activeLessonId : "";
    return { completed, drafts, activeLessonId };
  } catch {
    return fallback;
  }
}

export function saveSandboxProgress(progress, storage = getDefaultStorage()) {
  if (!storage || typeof storage.setItem !== "function") {
    return false;
  }
  try {
    const normalized = {
      completed: Array.isArray(progress?.completed)
        ? Array.from(new Set(progress.completed.filter((id) => typeof id === "string" && id.trim())))
        : [],
      drafts:
        progress?.drafts && typeof progress.drafts === "object" && !Array.isArray(progress.drafts)
          ? Object.fromEntries(
              Object.entries(progress.drafts).filter(
                ([k, v]) => typeof k === "string" && k.trim() && typeof v === "string",
              ),
            )
          : {},
      activeLessonId:
        typeof progress?.activeLessonId === "string" ? progress.activeLessonId : "",
    };
    storage.setItem(SANDBOX_STORAGE_KEY, JSON.stringify(normalized));
    return true;
  } catch {
    return false;
  }
}

export function resetSandboxProgress(storage = getDefaultStorage()) {
  const initial = {
    completed: [],
    drafts: {},
    activeLessonId: "",
  };
  if (storage && typeof storage.removeItem === "function") {
    try {
      storage.removeItem(SANDBOX_STORAGE_KEY);
    } catch {
      // Ignore storage errors.
    }
  }
  return initial;
}

export function extractLessonSpecFromThing(thing) {
  if (!thing || typeof thing !== "object") return null;
  const props =
    thing.properties && typeof thing.properties === "object" ? thing.properties : {};
  const starterSource = String(props["starter-lsl"] || "").trim();
  if (!starterSource) return null;
  const slug = String(props.slug || thing.id || "sandbox").trim();
  const title = String(props.title || thing.name || slug).trim();
  const summary = String(props.summary || thing.description || "").trim();
  const hint = String(props.hint || "").trim();
  const checkKind = String(props["check-kind"] || "compile").trim().toLowerCase() || "compile";
  const solutionSource = String(props["solution-lsl"] || "").trim();
  const order = Number.isFinite(Number(props["lesson-order"])) ? Number(props["lesson-order"]) : null;
  return {
    id: slug,
    slug,
    title,
    summary,
    hint,
    checkKind,
    starterSource: `${starterSource}\n`,
    solutionSource: solutionSource ? `${solutionSource}\n` : "",
    order,
  };
}

async function resolveDefaultRuntimeApi() {
  try {
    return await import("./js-entry.js");
  } catch {
    return await import("../../dist/js-entry.js");
  }
}

function compileSandboxWorld(api, source) {
  if (!api || typeof api.compileLsl !== "function" || typeof api.initCustomWorld !== "function") {
    return {
      ok: false,
      message: "Compiler runtime API (compileLsl / initCustomWorld) is unavailable.",
      errors: [],
    };
  }
  if (!source || !source.trim()) {
    return {
      ok: false,
      message: "Enter #lang lsl source code before compiling.",
      errors: [{ line: 1, column: 1, message: "Empty source." }],
    };
  }
  const compiled = api.compileLsl(source);
  if (!compiled?.ok) {
    const firstErr = compiled?.errors?.[0];
    const msg = firstErr
      ? `Line ${firstErr.line}:${firstErr.column} — ${firstErr.message}`
      : "Compilation failed.";
    return {
      ok: false,
      message: msg,
      errors: Array.isArray(compiled?.errors) ? compiled.errors : [],
      compiled,
    };
  }
  let state;
  try {
    state = api.initCustomWorld(source, "lsl-sandbox");
  } catch (err) {
    return {
      ok: false,
      message: err?.message || "Failed to initialize compiled world state.",
      errors: [],
      compiled,
    };
  }
  const scene = typeof api.getScene === "function" ? api.getScene(state) : null;
  const blueprint =
    typeof api.getBlueprint === "function"
      ? api.getBlueprint(state)
      : compiled.blueprint || null;
  const sitemap = typeof api.getSitemap === "function" ? api.getSitemap(state) : null;
  return {
    ok: true,
    compiled,
    state,
    scene,
    blueprint,
    sitemap,
    errors: [],
  };
}

function renderBodyHtmlWithApi(api, body, allThings) {
  if (typeof api?.markdownToHtml === "function") {
    return api.markdownToHtml(body, allThings || []);
  }
  return renderMarkdown(body, allThings || []);
}

export function buildStandaloneHtmlSnapshot({
  blueprint = null,
  scene = null,
  markdownToHtml = null,
} = {}) {
  const title = String(blueprint?.title || scene?.title || "LSL Standalone Site");
  const subtitle = String(blueprint?.subtitle || scene?.subtitle || "");
  const intro = String(blueprint?.intro || scene?.intro || "");
  const design = String(blueprint?.design || scene?.design || "");
  const splash = blueprint?.splash || scene?.splash || null;
  const routes = Array.isArray(blueprint?.routes)
    ? blueprint.routes
    : scene?.room
      ? [scene.room]
      : [];
  const allThings = Array.isArray(scene?.allThings) ? scene.allThings : [];
  const contentRecords = allThings.filter(
    (t) =>
      t &&
      t.properties?.published !== false &&
      (t.isContent || Boolean(t.properties?.body)),
  );

  const renderMd = (md) =>
    typeof markdownToHtml === "function"
      ? markdownToHtml(md, allThings)
      : renderMarkdown(md, allThings);

  const navHtml = routes
    .map(
      (r) =>
        `<a class="nav-pill" href="#route-${escapeHtml(r.id || normalizeLookupKey(r.route || "home"))}">${escapeHtml(r.name || r.route || "/")} (${escapeHtml(r.route || "/")})</a>`,
    )
    .join(" ");

  let splashHtml = "";
  if (splash && typeof splash === "object" && splash.target) {
    const splashTargetKey = normalizeLookupKey(splash.target);
    const matchedThing = allThings.find(
      (t) =>
        normalizeLookupKey(t?.properties?.slug) === splashTargetKey ||
        normalizeLookupKey(t?.id) === splashTargetKey ||
        normalizeLookupKey(t?.name) === splashTargetKey,
    );
    const matchedRoute = routes.find(
      (r) => String(r?.route || "").trim().toLowerCase() === String(splash.target).trim().toLowerCase(),
    );
    const splashBody = matchedThing
      ? renderMd(matchedThing.properties?.body || matchedThing.description || "")
      : matchedRoute
        ? `<p>${escapeHtml(matchedRoute.description || matchedRoute.name || "")}</p>`
        : `<p>${escapeHtml(intro)}</p>`;
    const splashHeading = matchedThing
      ? matchedThing.properties?.title || matchedThing.name || splash.target
      : matchedRoute
        ? matchedRoute.name || splash.target
        : splash.target;
    splashHtml = `<aside class="splash-banner" role="region" aria-label="Splash screen preview">
      <div class="splash-meta">Splash: <code>${escapeHtml(splash.target)}</code> · mode <code>${escapeHtml(splash.mode || "once")}</code></div>
      <h2>${escapeHtml(splashHeading)}</h2>
      <div class="prose">${splashBody}</div>
    </aside>`;
  }

  const routesHtml = routes
    .map((r) => {
      const anchor = `route-${escapeHtml(r.id || normalizeLookupKey(r.route || "home"))}`;
      const roomItems = contentRecords.filter((t) => t.roomId === r.id);
      const articlesHtml = roomItems
        .map((item) => {
          const itemTitle = item.properties?.title || item.name || item.id;
          const itemBody = item.properties?.body || item.description || "";
          return `<article class="card">
            <h3>${escapeHtml(itemTitle)}</h3>
            <div class="prose">${renderMd(itemBody)}</div>
          </article>`;
        })
        .join("\n");
      return `<section id="${anchor}" class="route-section">
        <h2>${escapeHtml(r.name || r.id)} <span class="route-tag">${escapeHtml(r.route || "/")}</span></h2>
        ${r.description ? `<p class="muted">${escapeHtml(r.description)}</p>` : ""}
        ${articlesHtml}
      </section>`;
    })
    .join("\n");

  const orphanRecords = contentRecords.filter(
    (t) => !routes.some((r) => r.id === t.roomId),
  );
  const orphanHtml = orphanRecords
    .map((item) => {
      const itemTitle = item.properties?.title || item.name || item.id;
      const itemBody = item.properties?.body || item.description || "";
      return `<article class="card">
        <h3>${escapeHtml(itemTitle)}</h3>
        <div class="prose">${renderMd(itemBody)}</div>
      </article>`;
    })
    .join("\n");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="light dark">
  <title>${escapeHtml(title)}</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: light-dark(#fafafa, #111214);
      --panel: light-dark(#ffffff, #18191c);
      --border: light-dark(#d4d7dd, #343840);
      --text: light-dark(#111317, #f3f4f6);
      --muted: light-dark(#4b5260, #b6bcc8);
      --accent: light-dark(#1d4ed8, #60a5fa);
    }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); line-height: 1.55; }
    .wrap { max-width: 74ch; margin: 0 auto; padding: 1.5rem 1rem 3rem; }
    header { border-bottom: 1px solid var(--border); padding-bottom: 1rem; margin-bottom: 1.25rem; }
    .muted { color: var(--muted); }
    .nav-bar { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.75rem; }
    .nav-pill, .route-tag { display: inline-block; padding: 0.2rem 0.55rem; border: 1px solid var(--border); border-radius: 999px; font-size: 0.85rem; text-decoration: none; color: var(--accent); }
    .splash-banner, .card { background: var(--panel); border: 1px solid var(--border); border-radius: 6px; padding: 1rem; margin: 1rem 0; }
    .splash-banner { border-left: 4px solid var(--accent); }
    .splash-meta { font-size: 0.82rem; color: var(--muted); margin-bottom: 0.35rem; }
    table { width: 100%; border-collapse: collapse; margin: 0.75rem 0; }
    th, td { border: 1px solid var(--border); padding: 0.45rem 0.6rem; text-align: left; }
    a { color: var(--accent); }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <h1>${escapeHtml(title)}</h1>
      ${subtitle ? `<p class="muted">${escapeHtml(subtitle)}</p>` : ""}
      ${intro ? `<p>${escapeHtml(intro)}</p>` : ""}
      ${design ? `<p class="muted">Design: <code>${escapeHtml(design)}</code> · Zero-JS Snapshot</p>` : `<p class="muted">Zero-JS Snapshot</p>`}
      ${navHtml ? `<nav class="nav-bar" aria-label="Routes">${navHtml}</nav>` : ""}
    </header>
    ${splashHtml}
    <main>
      ${routesHtml}
      ${orphanHtml}
    </main>
  </div>
</body>
</html>
`;
}

export function runSandboxCheck(checkKind, api, source) {
  const base = compileSandboxWorld(api, source);
  if (!base.ok) return base;

  const kind = String(checkKind || "compile").trim().toLowerCase();

  if (kind === "routes-and-command") {
    const routes = Array.isArray(base.blueprint?.routes)
      ? base.blueprint.routes
      : Array.isArray(base.sitemap?.rooms)
        ? base.sitemap.rooms
        : [];
    const hasHome = routes.some((r) => r.route === "/home");
    const hasDocs = routes.some((r) => r.route === "/docs");
    if (!hasHome || !hasDocs) {
      return {
        ...base,
        ok: false,
        message: "Expected both `/home` and `/docs` routes in the compiled blueprint.",
      };
    }
    let navRes = null;
    if (typeof api.runCommand === "function") {
      navRes = api.runCommand(base.state, "go east");
    } else if (typeof api.runAction === "function") {
      navRes = api.runAction(base.state, "go", "east", null, {});
    }
    if (!navRes?.ok || navRes?.scene?.room?.route !== "/docs") {
      return {
        ...base,
        ok: false,
        message:
          navRes?.messages?.[0] ||
          "Could not navigate east from `/home` to `/docs`. Declare `Docs is east of Home.`.",
      };
    }
    return {
      ...base,
      ok: true,
      message: "Compiled `/home` and `/docs` and navigated east to `/docs`.",
    };
  }

  if (kind === "content-model-and-page") {
    const models = Array.isArray(base.blueprint?.models) ? base.blueprint.models : [];
    const contentModel = models.find((m) => {
      const name = String(m?.name || "").toLowerCase();
      if (name !== "note" && name !== "post") return false;
      const propNames = new Set((m.properties || []).map((p) => String(p?.name || "").toLowerCase()));
      return propNames.has("title") && propNames.has("slug") && propNames.has("body");
    });
    if (!contentModel) {
      return {
        ...base,
        ok: false,
        message: "Declare `A Note is a kind of content.` (or `Post`) with `title`, `slug`, and `body` properties.",
      };
    }
    const allThings = Array.isArray(base.scene?.allThings) ? base.scene.allThings : [];
    const instance = allThings.find((t) => {
      const k = String(t?.kind || "").toLowerCase();
      return (
        k === contentModel.name.toLowerCase() &&
        t.isContent === true &&
        String(t.properties?.title || "").trim() &&
        String(t.properties?.slug || "").trim() &&
        String(t.properties?.body || "").trim()
      );
    });
    if (!instance) {
      return {
        ...base,
        ok: false,
        message: `Seed at least one ${contentModel.name} instance with non-empty title, slug, and body.`,
      };
    }
    const rendered = renderBodyHtmlWithApi(api, instance.properties.body, allThings);
    if (!rendered || !rendered.trim()) {
      return {
        ...base,
        ok: false,
        message: "Expected the seeded content body to render non-empty HTML in Web preview.",
      };
    }
    return {
      ...base,
      ok: true,
      message: `Model \`${contentModel.name}\` and page "${instance.properties.title}" compiled and rendered.`,
    };
  }

  if (kind === "auth-guard-401") {
    if (typeof api.runAction !== "function") {
      return { ...base, ok: false, message: "Runtime API missing runAction." };
    }
    const createKinds = Array.isArray(base.blueprint?.createKinds)
      ? base.blueprint.createKinds
      : Array.isArray(base.scene?.createKinds)
        ? base.scene.createKinds
        : [];
    const targetKind = createKinds.find((k) => k?.kind && k.kind !== "map")?.kind || "note";
    const guestPayload = {
      title: "Guard Verification",
      slug: "guard-verification",
      body: "Checking 401 rulebook guard.",
      published: true,
    };
    const deniedRes = api.runAction(base.state, "create", targetKind, null, guestPayload);
    if (deniedRes?.ok || deniedRes?.status !== 401) {
      return {
        ...base,
        ok: false,
        message: `Expected unauthenticated create ${targetKind} to return HTTP 401 (got ${deniedRes?.status ?? "ok"}).`,
      };
    }
    const unlockThing = findAuthUnlockThing(base.scene, base.blueprint);
    if (!unlockThing) {
      return {
        ...base,
        ok: false,
        message: "Expected an unlock badge/keycard thing with an authenticated rule.",
      };
    }
    const unlockVerb = unlockThing.unlockVerb || "use";
    const unlockRes = api.runAction(base.state, unlockVerb, unlockThing.id, null, {});
    if (!unlockRes?.ok || !unlockRes?.scene?.flags?.authenticated) {
      return {
        ...base,
        ok: false,
        message: `Unlocking ${unlockThing.name || unlockThing.id} did not set authenticated to true.`,
      };
    }
    const allowedRes = api.runAction(unlockRes.state, "create", targetKind, null, guestPayload);
    if (!allowedRes?.ok || (allowedRes.status !== 200 && allowedRes.status !== 201)) {
      return {
        ...base,
        ok: false,
        message: `Expected authenticated create ${targetKind} to succeed (got ${allowedRes?.status ?? "error"}).`,
      };
    }
    return {
      ...base,
      ok: true,
      message: `Verified HTTP 401 when unauthenticated and HTTP ${allowedRes.status} after unlocking ${unlockThing.name || unlockThing.id}.`,
    };
  }

  if (kind === "markdown-table-and-wikilink") {
    const allThings = Array.isArray(base.scene?.allThings) ? base.scene.allThings : [];
    const contentRecords = allThings.filter((t) => t?.isContent || Boolean(t?.properties?.body));
    let foundTable = false;
    let foundResolvedWikilink = false;
    for (const rec of contentRecords) {
      const body = String(rec?.properties?.body || "");
      if (!body.trim()) continue;
      const html = renderBodyHtmlWithApi(api, body, allThings);
      if (/<table\b[^>]*>[\s\S]*<\/table>/i.test(html)) {
        foundTable = true;
      }
      const links = extractWikilinks(body);
      if (
        links.length > 0 &&
        /<a\b[^>]*href=["']#wiki\/[^"']+["'](?![^>]*wikilink-missing)/i.test(html)
      ) {
        foundResolvedWikilink = true;
      }
    }
    if (!foundTable) {
      return {
        ...base,
        ok: false,
        message: "No rendered GFM `<table>` found. Add a Markdown pipe table with a `|---|---|` separator row.",
      };
    }
    if (!foundResolvedWikilink) {
      return {
        ...base,
        ok: false,
        message: "No resolved `[[wikilink]]` found. Link to an existing slug or title such as `[[routing-guide|Routing Guide]]`.",
      };
    }
    return {
      ...base,
      ok: true,
      message: "Verified rendered GFM `<table>` HTML and resolved `[[wikilink]]`.",
    };
  }

  if (kind === "design-and-lenses") {
    const design = String(base.blueprint?.design || base.scene?.design || "").trim().toLowerCase();
    if (design !== "corporate-wiki" && design !== "catalog-store") {
      return {
        ...base,
        ok: false,
        message: `Switch \`Design\` to "corporate-wiki" or "catalog-store" (currently "${design || "unset"}").`,
      };
    }
    let gameLookOk = Boolean(base.scene?.room?.id);
    if (typeof api.runCommand === "function") {
      const lookRes = api.runCommand(base.state, "look");
      gameLookOk = Boolean(lookRes?.ok && lookRes?.scene?.room?.id);
    }
    if (!gameLookOk) {
      return {
        ...base,
        ok: false,
        message: "Game lens check failed: expected active room response to `look`.",
      };
    }
    const webContentOk = Array.isArray(base.scene?.allThings) && base.scene.allThings.some((t) => t?.isContent);
    if (!webContentOk) {
      return {
        ...base,
        ok: false,
        message: "Web lens check failed: expected at least one content record.",
      };
    }
    return {
      ...base,
      ok: true,
      message: `Compiled design \`${design}\` with both Web and Game lenses verified.`,
    };
  }

  if (kind === "splash-and-export") {
    const splash = base.blueprint?.splash || base.scene?.splash || null;
    if (
      !splash ||
      typeof splash !== "object" ||
      !String(splash.target || "").trim() ||
      !["once", "always", "guest"].includes(String(splash.mode || "").toLowerCase())
    ) {
      return {
        ...base,
        ok: false,
        message: "Declare `Splash is \"welcome\" showing once.` (or `always` / `guest`) in the world spec.",
      };
    }
    const htmlSnapshot = buildStandaloneHtmlSnapshot({
      blueprint: base.blueprint,
      scene: base.scene,
      markdownToHtml: api.markdownToHtml,
    });
    if (
      !htmlSnapshot.startsWith("<!DOCTYPE html>") ||
      /<script\b/i.test(htmlSnapshot) ||
      !htmlSnapshot.includes(escapeHtml(splash.target))
    ) {
      return {
        ...base,
        ok: false,
        message: "Standalone HTML snapshot did not produce valid zero-JS HTML with splash metadata.",
      };
    }
    return {
      ...base,
      ok: true,
      htmlSnapshot,
      message: `Verified splash (${splash.mode}) and zero-JS HTML snapshot (${htmlSnapshot.length} chars).`,
    };
  }

  return {
    ...base,
    ok: true,
    message: "Compiled #lang lsl sandbox cleanly.",
  };
}

export function createSandboxRunner(lessonSpec, options = {}) {
  const spec = {
    id: String(lessonSpec?.id || lessonSpec?.slug || "sandbox"),
    title: String(lessonSpec?.title || "LSL Sandbox"),
    summary: String(lessonSpec?.summary || ""),
    hint: String(lessonSpec?.hint || ""),
    checkKind: String(lessonSpec?.checkKind || "compile"),
    starterSource: String(lessonSpec?.starterSource || ""),
    solutionSource: String(lessonSpec?.solutionSource || ""),
  };
  const storage = options.storage !== undefined ? options.storage : getDefaultStorage();
  const resolveApi =
    typeof options.runtimeApiLoader === "function"
      ? options.runtimeApiLoader
      : options.runtimeApi
        ? async () => options.runtimeApi
        : resolveDefaultRuntimeApi;
  const onComplete = typeof options.onComplete === "function" ? options.onComplete : null;

  let progress = loadSandboxProgress(storage);
  let activeLens = "web";
  let showExport = false;
  let lastRunResult = null;
  let cachedApi = options.runtimeApi || null;

  async function ensureApi() {
    if (!cachedApi) {
      cachedApi = await resolveApi();
    }
    return cachedApi;
  }

  function getSource() {
    return typeof progress.drafts[spec.id] === "string"
      ? progress.drafts[spec.id]
      : spec.starterSource;
  }

  function setDraft(source) {
    progress = {
      ...progress,
      activeLessonId: spec.id,
      drafts: { ...progress.drafts, [spec.id]: String(source ?? "") },
    };
    saveSandboxProgress(progress, storage);
  }

  function isCompleted() {
    return progress.completed.includes(spec.id);
  }

  function applySolution() {
    const src = spec.solutionSource || spec.starterSource;
    setDraft(src);
    return src;
  }

  function reset() {
    const nextDrafts = { ...progress.drafts };
    delete nextDrafts[spec.id];
    progress = { ...progress, drafts: nextDrafts };
    saveSandboxProgress(progress, storage);
    return spec.starterSource;
  }

  function getSnapshot() {
    return {
      spec,
      progress,
      activeLens,
      showExport,
      completed: isCompleted(),
      source: getSource(),
      lastRunResult,
    };
  }

  function setLens(lens) {
    activeLens = lens === "game" ? "game" : "web";
  }

  function setShowExport(val) {
    showExport = Boolean(val);
  }

  async function compilePreview(sourceOverride = null) {
    const api = await ensureApi();
    const source = typeof sourceOverride === "string" ? sourceOverride : getSource();
    if (typeof sourceOverride === "string") setDraft(sourceOverride);
    const res = compileSandboxWorld(api, source);
    if (!res.ok) {
      lastRunResult = { ...res, checked: false, htmlSnapshot: "" };
      return lastRunResult;
    }
    const htmlSnapshot = buildStandaloneHtmlSnapshot({
      blueprint: res.blueprint,
      scene: res.scene,
      markdownToHtml: api.markdownToHtml,
    });
    lastRunResult = {
      ...res,
      checked: false,
      message: "Compiled preview cleanly. Click Compile & Check to verify.",
      htmlSnapshot,
    };
    return lastRunResult;
  }

  async function compileAndCheck(sourceOverride = null) {
    const api = await ensureApi();
    const source = typeof sourceOverride === "string" ? sourceOverride : getSource();
    if (typeof sourceOverride === "string") setDraft(sourceOverride);
    const res = runSandboxCheck(spec.checkKind, api, source);
    const htmlSnapshot =
      res.htmlSnapshot ||
      (res.scene || res.blueprint
        ? buildStandaloneHtmlSnapshot({
            blueprint: res.blueprint,
            scene: res.scene,
            markdownToHtml: api.markdownToHtml,
          })
        : "");
    lastRunResult = { ...res, checked: true, htmlSnapshot };
    if (res.ok && !progress.completed.includes(spec.id)) {
      progress = {
        ...progress,
        completed: [...progress.completed, spec.id],
      };
      saveSandboxProgress(progress, storage);
      onComplete?.(spec.id);
    }
    return lastRunResult;
  }

  async function runPreviewAction(verb, direct, indirect = null, payload = {}) {
    const api = await ensureApi();
    if (!lastRunResult?.state || typeof api.runAction !== "function") {
      return lastRunResult;
    }
    const actRes = api.runAction(lastRunResult.state, verb, direct, indirect, payload);
    const nextState = actRes?.state || lastRunResult.state;
    const nextScene = actRes?.scene || (typeof api.getScene === "function" ? api.getScene(nextState) : lastRunResult.scene);
    lastRunResult = {
      ...lastRunResult,
      state: nextState,
      scene: nextScene,
      lastActionOk: Boolean(actRes?.ok),
      lastActionStatus: actRes?.status ?? (actRes?.ok ? 200 : 400),
      lastActionMessages: Array.isArray(actRes?.messages) ? actRes.messages : [],
      htmlSnapshot: buildStandaloneHtmlSnapshot({
        blueprint: lastRunResult.blueprint,
        scene: nextScene,
        markdownToHtml: api.markdownToHtml,
      }),
    };
    return lastRunResult;
  }

  async function runPreviewCommand(commandText) {
    const api = await ensureApi();
    if (!lastRunResult?.state || typeof api.runCommand !== "function") {
      return lastRunResult;
    }
    const cmdRes = api.runCommand(lastRunResult.state, commandText);
    const nextState = cmdRes?.state || lastRunResult.state;
    const nextScene = cmdRes?.scene || (typeof api.getScene === "function" ? api.getScene(nextState) : lastRunResult.scene);
    lastRunResult = {
      ...lastRunResult,
      state: nextState,
      scene: nextScene,
      lastActionOk: Boolean(cmdRes?.ok),
      lastActionStatus: cmdRes?.status ?? (cmdRes?.ok ? 200 : 400),
      lastActionMessages: Array.isArray(cmdRes?.messages) ? cmdRes.messages : [],
      htmlSnapshot: buildStandaloneHtmlSnapshot({
        blueprint: lastRunResult.blueprint,
        scene: nextScene,
        markdownToHtml: api.markdownToHtml,
      }),
    };
    return lastRunResult;
  }

  return {
    getSnapshot,
    getSource,
    setDraft,
    isCompleted,
    applySolution,
    reset,
    setLens,
    setShowExport,
    compilePreview,
    compileAndCheck,
    runPreviewAction,
    runPreviewCommand,
  };
}

function renderWebPreviewPane(doc, snapshot, runner, onAction) {
  const wrap = doc.createElement("div");
  wrap.className = "sandbox-web-preview";
  const res = snapshot.lastRunResult;
  const scene = res?.scene || null;
  const blueprint = res?.blueprint || null;

  if (!scene || !blueprint) {
    const empty = doc.createElement("p");
    empty.className = "sandbox-preview-empty";
    empty.textContent =
      res?.ok === false
        ? `Compilation error: ${res.message}`
        : "Click Compile & Check to render the live Web preview.";
    wrap.append(empty);
    return wrap;
  }

  const siteHeader = doc.createElement("div");
  siteHeader.className = "sandbox-preview-site-header";
  const titleEl = doc.createElement("h3");
  titleEl.textContent = blueprint.title || scene.title || "Untitled Site";
  siteHeader.append(titleEl);
  if (blueprint.subtitle || scene.subtitle) {
    const subEl = doc.createElement("p");
    subEl.className = "sandbox-preview-subtitle";
    subEl.textContent = blueprint.subtitle || scene.subtitle;
    siteHeader.append(subEl);
  }
  const metaRow = doc.createElement("div");
  metaRow.className = "sandbox-preview-meta";
  const designPill = doc.createElement("span");
  designPill.className = "sandbox-pill";
  designPill.textContent = `design: ${blueprint.design || scene.design || "default"}`;
  const routePill = doc.createElement("span");
  routePill.className = "sandbox-pill";
  routePill.textContent = `route: ${scene.room?.route || "/"}`;
  const authPill = doc.createElement("span");
  authPill.className = "sandbox-pill";
  authPill.textContent = scene.flags?.authenticated ? "auth: unlocked" : "auth: guest";
  metaRow.append(designPill, routePill, authPill);
  siteHeader.append(metaRow);

  const routes = Array.isArray(blueprint.routes) ? blueprint.routes : [];
  if (routes.length > 0) {
    const nav = doc.createElement("nav");
    nav.className = "sandbox-preview-routes";
    nav.setAttribute("aria-label", "Compiled routes");
    for (const r of routes) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "action-btn sandbox-route-btn";
      btn.setAttribute("aria-current", String(r.id === scene.room?.id));
      btn.textContent = `${r.name || r.id} (${r.route || "/"})`;
      btn.addEventListener("click", () => {
        void runner.runPreviewAction("travel", r.id, null, {}).then(onAction);
      });
      nav.append(btn);
    }
    siteHeader.append(nav);
  }
  wrap.append(siteHeader);

  const splash = blueprint.splash || scene.splash || null;
  if (splash && splash.target) {
    const splashBox = doc.createElement("div");
    splashBox.className = "sandbox-preview-splash";
    const splashLabel = doc.createElement("strong");
    splashLabel.textContent = `Splash (${splash.mode || "once"}): ${splash.target}`;
    splashBox.append(splashLabel);
    wrap.append(splashBox);
  }

  const allThings = Array.isArray(scene.allThings) ? scene.allThings : [];
  const unlockItem = findAuthUnlockThing(scene, blueprint);
  const createKinds = Array.isArray(blueprint.createKinds)
    ? blueprint.createKinds.filter((k) => k?.kind && k.kind !== "map")
    : [];

  if (unlockItem || createKinds.length > 0) {
    const controls = doc.createElement("div");
    controls.className = "sandbox-preview-actions";
    if (unlockItem && !scene.flags?.authenticated) {
      const unlockBtn = doc.createElement("button");
      unlockBtn.type = "button";
      unlockBtn.className = "action-btn";
      unlockBtn.textContent = `Use ${unlockItem.name || unlockItem.id}`;
      unlockBtn.addEventListener("click", () => {
        void runner
          .runPreviewAction(unlockItem.unlockVerb || "use", unlockItem.id, null, {})
          .then(onAction);
      });
      controls.append(unlockBtn);
    }
    for (const ck of createKinds) {
      const createBtn = doc.createElement("button");
      createBtn.type = "button";
      createBtn.className = "action-btn";
      createBtn.textContent = `+ Create ${ck.label || ck.kind}`;
      createBtn.addEventListener("click", () => {
        const stamp = Date.now().toString(36);
        void runner
          .runPreviewAction(ck.primaryVerb || "create", ck.kind, null, {
            title: `Sample ${ck.label || ck.kind}`,
            slug: `sample-${ck.kind}-${stamp}`,
            body: "Created from interactive sandbox preview.",
            published: true,
          })
          .then(onAction);
      });
      controls.append(createBtn);
    }
    wrap.append(controls);
  }

  if (Array.isArray(res.lastActionMessages) && res.lastActionMessages.length > 0) {
    const actionBanner = doc.createElement("p");
    actionBanner.className = res.lastActionOk
      ? "sandbox-action-status is-ok"
      : "sandbox-action-status is-err";
    actionBanner.textContent = `HTTP ${res.lastActionStatus ?? 200}: ${res.lastActionMessages.join(" ")}`;
    wrap.append(actionBanner);
  }

  const contentItems = allThings.filter(
    (t) => t && (t.isContent || Boolean(t.properties?.body)),
  );
  if (contentItems.length === 0) {
    const roomDesc = doc.createElement("p");
    roomDesc.className = "sandbox-preview-room-desc";
    roomDesc.textContent = scene.room?.description || "Room compiled with zero content records.";
    wrap.append(roomDesc);
  } else {
    const list = doc.createElement("div");
    list.className = "sandbox-preview-cards";
    for (const item of contentItems) {
      const card = doc.createElement("article");
      card.className = "sandbox-preview-card";
      const h4 = doc.createElement("h4");
      h4.textContent = item.properties?.title || item.name || item.id;
      card.append(h4);
      if (item.properties?.price) {
        const priceEl = doc.createElement("span");
        priceEl.className = "sandbox-pill";
        priceEl.textContent = String(item.properties.price);
        card.append(priceEl);
      }
      const bodyText = String(item.properties?.body || item.description || "");
      if (bodyText) {
        card.append(renderMarkdownDom(doc, bodyText, allThings));
      }
      list.append(card);
    }
    wrap.append(list);
  }
  return wrap;
}

function renderGamePreviewPane(doc, snapshot, runner, onAction) {
  const wrap = doc.createElement("div");
  wrap.className = "sandbox-game-preview";
  const res = snapshot.lastRunResult;
  const scene = res?.scene || null;

  if (!scene?.room) {
    const empty = doc.createElement("p");
    empty.className = "sandbox-preview-empty";
    empty.textContent = "Click Compile & Check to enter the compiled Game room.";
    wrap.append(empty);
    return wrap;
  }

  const roomHead = doc.createElement("div");
  roomHead.className = "sandbox-game-room-header";
  const roomTitle = doc.createElement("h3");
  roomTitle.textContent = scene.room.name || scene.room.id;
  const routePill = doc.createElement("span");
  routePill.className = "sandbox-pill";
  routePill.textContent = scene.room.route || "/";
  roomHead.append(roomTitle, routePill);
  wrap.append(roomHead);

  const desc = doc.createElement("p");
  desc.className = "sandbox-preview-room-desc";
  desc.textContent = scene.room.description || "";
  wrap.append(desc);

  const exits = scene.exits && typeof scene.exits === "object" ? Object.entries(scene.exits) : [];
  if (exits.length > 0) {
    const exitRow = doc.createElement("div");
    exitRow.className = "sandbox-preview-actions";
    for (const [dir, targetRoom] of exits) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "action-btn";
      btn.textContent = `Go ${dir} (${targetRoom})`;
      btn.addEventListener("click", () => {
        void runner.runPreviewCommand(`go ${dir}`).then(onAction);
      });
      exitRow.append(btn);
    }
    wrap.append(exitRow);
  }

  const roomThings = Array.isArray(scene.things) ? scene.things : [];
  if (roomThings.length > 0) {
    const thingsHeading = doc.createElement("h4");
    thingsHeading.textContent = "Things in Room";
    wrap.append(thingsHeading);
    const thingsRow = doc.createElement("div");
    thingsRow.className = "sandbox-preview-actions";
    for (const th of roomThings) {
      const examBtn = doc.createElement("button");
      examBtn.type = "button";
      examBtn.className = "action-btn";
      examBtn.textContent = `Examine ${th.name || th.id}`;
      examBtn.addEventListener("click", () => {
        void runner.runPreviewAction("examine", th.id, null, {}).then(onAction);
      });
      thingsRow.append(examBtn);

      const useBtn = doc.createElement("button");
      useBtn.type = "button";
      useBtn.className = "action-btn";
      useBtn.textContent = `Use ${th.name || th.id}`;
      useBtn.addEventListener("click", () => {
        void runner.runPreviewAction("use", th.id, null, {}).then(onAction);
      });
      thingsRow.append(useBtn);
    }
    wrap.append(thingsRow);
  }

  if (Array.isArray(res.lastActionMessages) && res.lastActionMessages.length > 0) {
    const msgBox = doc.createElement("div");
    msgBox.className = res.lastActionOk
      ? "sandbox-action-status is-ok"
      : "sandbox-action-status is-err";
    msgBox.textContent = `HTTP ${res.lastActionStatus ?? 200}: ${res.lastActionMessages.join(" ")}`;
    wrap.append(msgBox);
  }

  return wrap;
}

export function renderLslSandbox(containerEl, options = {}) {
  const doc = options.doc || containerEl?.ownerDocument || globalThis.document;
  const spec = options.lessonSpec || extractLessonSpecFromThing(options.thing);
  if (!containerEl || !doc || !spec) {
    return null;
  }
  const runner =
    options.runner ||
    createSandboxRunner(spec, {
      storage: options.storage,
      runtimeApi: options.runtimeApi,
      runtimeApiLoader: options.runtimeApiLoader,
      onComplete: options.onComplete,
    });

  let hintOpen = false;
  const root = doc.createElement("section");
  root.className = "lsl-sandbox";
  root.setAttribute("aria-label", `Interactive sandbox: ${spec.title}`);

  const editorHandle = createLslCodeEditor({
    doc,
    id: "sandbox-lsl-editor",
    value: runner.getSource(),
    tokenize: options.tokenize || fallbackTokenizeLsl,
    onChange: (nextVal) => {
      runner.setDraft(nextVal);
    },
  });

  function draw() {
    const snapshot = runner.getSnapshot();
    const { activeLens, showExport, lastRunResult, completed } = snapshot;

    const header = doc.createElement("div");
    header.className = "sandbox-header";
    const titleEl = doc.createElement("h3");
    titleEl.textContent = "Interactive #lang lsl Sandbox";
    const badge = doc.createElement("span");
    badge.className = completed ? "sandbox-pill is-done" : "sandbox-pill";
    badge.textContent = completed ? "Completed" : `check: ${spec.checkKind}`;
    header.append(titleEl, badge);

    const splitGrid = doc.createElement("div");
    splitGrid.className = "sandbox-split-grid";

    const leftPane = doc.createElement("div");
    leftPane.className = "sandbox-left-pane";

    const actionRow = doc.createElement("div");
    actionRow.className = "sandbox-action-row";

    const checkBtn = doc.createElement("button");
    checkBtn.type = "button";
    checkBtn.id = "sandbox-compile-check-btn";
    checkBtn.className = "action-btn primary-btn";
    checkBtn.textContent = "Compile & Check";
    checkBtn.addEventListener("click", () => {
      void runner.compileAndCheck(editorHandle.getValue()).then(draw);
    });
    actionRow.append(checkBtn);

    if (spec.hint) {
      const hintBtn = doc.createElement("button");
      hintBtn.type = "button";
      hintBtn.id = "sandbox-hint-btn";
      hintBtn.className = "action-btn";
      hintBtn.setAttribute("aria-expanded", String(hintOpen));
      hintBtn.textContent = "Hint";
      hintBtn.addEventListener("click", () => {
        hintOpen = !hintOpen;
        draw();
      });
      actionRow.append(hintBtn);
    }

    if (spec.solutionSource) {
      const solutionBtn = doc.createElement("button");
      solutionBtn.type = "button";
      solutionBtn.id = "sandbox-solution-btn";
      solutionBtn.className = "action-btn";
      solutionBtn.textContent = "Show Solution";
      solutionBtn.addEventListener("click", () => {
        const sol = runner.applySolution();
        editorHandle.setValue(sol);
        void runner.compilePreview(sol).then(draw);
      });
      actionRow.append(solutionBtn);
    }

    const resetBtn = doc.createElement("button");
    resetBtn.type = "button";
    resetBtn.id = "sandbox-reset-btn";
    resetBtn.className = "action-btn";
    resetBtn.textContent = "Reset";
    resetBtn.addEventListener("click", () => {
      hintOpen = false;
      const starter = runner.reset();
      editorHandle.setValue(starter);
      void runner.compilePreview(starter).then(draw);
    });
    actionRow.append(resetBtn);

    if (hintOpen && spec.hint) {
      const hintBox = doc.createElement("pre");
      hintBox.className = "sandbox-hint-box";
      hintBox.textContent = spec.hint;
      leftPane.append(hintBox);
    }

    leftPane.append(editorHandle.el, actionRow);

    const statusBanner = doc.createElement("div");
    statusBanner.className = lastRunResult
      ? lastRunResult.ok && lastRunResult.checked
        ? "sandbox-status-banner is-pass"
        : lastRunResult.ok === false
          ? "sandbox-status-banner is-fail"
          : "sandbox-status-banner"
      : "sandbox-status-banner";
    statusBanner.setAttribute("role", "status");
    statusBanner.textContent =
      lastRunResult?.message || "Edit the #lang lsl source and click Compile & Check.";
    leftPane.append(statusBanner);

    const rightPane = doc.createElement("div");
    rightPane.className = "sandbox-right-pane";

    const previewToolbar = doc.createElement("div");
    previewToolbar.className = "sandbox-preview-toolbar";
    const lensGroup = doc.createElement("div");
    lensGroup.className = "sandbox-lens-group";
    lensGroup.setAttribute("role", "group");
    lensGroup.setAttribute("aria-label", "Preview lens");

    const webLensBtn = doc.createElement("button");
    webLensBtn.type = "button";
    webLensBtn.className = "action-btn";
    webLensBtn.setAttribute("aria-pressed", String(!showExport && activeLens === "web"));
    webLensBtn.textContent = "Web Preview";
    webLensBtn.addEventListener("click", () => {
      runner.setShowExport(false);
      runner.setLens("web");
      draw();
    });

    const gameLensBtn = doc.createElement("button");
    gameLensBtn.type = "button";
    gameLensBtn.className = "action-btn";
    gameLensBtn.setAttribute("aria-pressed", String(!showExport && activeLens === "game"));
    gameLensBtn.textContent = "Game Preview";
    gameLensBtn.addEventListener("click", () => {
      runner.setShowExport(false);
      runner.setLens("game");
      draw();
    });

    const exportBtn = doc.createElement("button");
    exportBtn.type = "button";
    exportBtn.className = "action-btn";
    exportBtn.setAttribute("aria-pressed", String(showExport));
    exportBtn.textContent = "HTML Snapshot";
    exportBtn.addEventListener("click", () => {
      runner.setShowExport(!showExport);
      draw();
    });

    lensGroup.append(webLensBtn, gameLensBtn, exportBtn);
    previewToolbar.append(lensGroup);
    rightPane.append(previewToolbar);

    if (showExport) {
      const exportBox = doc.createElement("div");
      exportBox.className = "sandbox-export-box";
      const htmlText =
        lastRunResult?.htmlSnapshot ||
        buildStandaloneHtmlSnapshot({
          blueprint: lastRunResult?.blueprint,
          scene: lastRunResult?.scene,
        });
      const exportHeader = doc.createElement("div");
      exportHeader.className = "sandbox-export-header";
      const exportInfo = doc.createElement("p");
      exportInfo.className = "sandbox-preview-subtitle";
      exportInfo.textContent = "Zero-JS standalone HTML snapshot (0 script tags, portable static file):";
      const downloadBtn = doc.createElement("button");
      downloadBtn.type = "button";
      downloadBtn.className = "action-btn";
      downloadBtn.textContent = "Download .html";
      downloadBtn.addEventListener("click", () => {
        if (typeof Blob !== "function" || typeof URL?.createObjectURL !== "function") return;
        const blob = new Blob([htmlText], { type: "text/html;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = doc.createElement("a");
        a.href = url;
        a.download = `${spec.id}-snapshot.html`;
        a.click?.();
        setTimeout(() => URL.revokeObjectURL?.(url), 1000);
      });
      exportHeader.append(exportInfo, downloadBtn);
      const pre = doc.createElement("pre");
      pre.className = "sandbox-export-code";
      pre.textContent = htmlText;
      exportBox.append(exportHeader, pre);
      rightPane.append(exportBox);
    } else if (activeLens === "game") {
      rightPane.append(renderGamePreviewPane(doc, snapshot, runner, draw));
    } else {
      rightPane.append(renderWebPreviewPane(doc, snapshot, runner, draw));
    }

    splitGrid.append(leftPane, rightPane);
    root.replaceChildren(header, splitGrid);
  }

  containerEl.replaceChildren(root);
  draw();
  void runner.compilePreview().then(draw);

  return {
    root,
    runner,
    redraw: draw,
  };
}
