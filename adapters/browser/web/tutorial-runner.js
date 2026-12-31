/**
 * Interactive 6-Lesson #lang lsl Tutorial Runner (Track C4).
 * Compiles and executes live #lang lsl specs client-side via dist/js-entry.js
 * with zero backend required and localStorage progress persistence.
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

export const TUTORIAL_STORAGE_KEY = "lsl_tutorial_progress_v1";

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

export function loadTutorialProgress(storage = getDefaultStorage()) {
  const fallback = {
    completed: [],
    drafts: {},
    activeLessonId: LESSONS[0]?.id || "rooms-are-routes",
  };
  if (!storage || typeof storage.getItem !== "function") {
    return fallback;
  }
  try {
    const raw = storage.getItem(TUTORIAL_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return fallback;
    const validIds = new Set(LESSONS.map((l) => l.id));
    const completed = Array.isArray(parsed.completed)
      ? Array.from(new Set(parsed.completed.filter((id) => validIds.has(id))))
      : [];
    const drafts = {};
    if (parsed.drafts && typeof parsed.drafts === "object" && !Array.isArray(parsed.drafts)) {
      for (const [k, v] of Object.entries(parsed.drafts)) {
        if (validIds.has(k) && typeof v === "string") {
          drafts[k] = v;
        }
      }
    }
    const activeLessonId = validIds.has(parsed.activeLessonId)
      ? parsed.activeLessonId
      : fallback.activeLessonId;
    return { completed, drafts, activeLessonId };
  } catch {
    return fallback;
  }
}

export function saveTutorialProgress(progress, storage = getDefaultStorage()) {
  if (!storage || typeof storage.setItem !== "function") {
    return false;
  }
  try {
    const validIds = new Set(LESSONS.map((l) => l.id));
    const normalized = {
      completed: Array.isArray(progress?.completed)
        ? Array.from(new Set(progress.completed.filter((id) => validIds.has(id))))
        : [],
      drafts:
        progress?.drafts && typeof progress.drafts === "object" && !Array.isArray(progress.drafts)
          ? Object.fromEntries(
              Object.entries(progress.drafts).filter(
                ([k, v]) => validIds.has(k) && typeof v === "string",
              ),
            )
          : {},
      activeLessonId: validIds.has(progress?.activeLessonId)
        ? progress.activeLessonId
        : LESSONS[0]?.id || "rooms-are-routes",
    };
    storage.setItem(TUTORIAL_STORAGE_KEY, JSON.stringify(normalized));
    return true;
  } catch {
    return false;
  }
}

export function resetTutorialProgress(storage = getDefaultStorage()) {
  const initial = {
    completed: [],
    drafts: {},
    activeLessonId: LESSONS[0]?.id || "rooms-are-routes",
  };
  if (storage && typeof storage.removeItem === "function") {
    try {
      storage.removeItem(TUTORIAL_STORAGE_KEY);
    } catch {
      // Ignore storage errors.
    }
  }
  return initial;
}

async function resolveDefaultRuntimeApi() {
  try {
    return await import("./js-entry.js");
  } catch {
    return await import("../../dist/js-entry.js");
  }
}

function resolveCheckArgs(runtimeApi, sourceOverride) {
  const source =
    typeof sourceOverride === "string"
      ? sourceOverride
      : typeof runtimeApi?.source === "string"
        ? runtimeApi.source
        : "";
  return { api: runtimeApi || {}, source };
}

function compileLessonWorld(api, source) {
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
    state = api.initCustomWorld(source, "tutorial-sandbox");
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

export const LESSONS = [
  {
    id: "rooms-are-routes",
    number: 1,
    title: "Rooms Are Routes",
    summary: "Declare two rooms with URL routes and connect them with a cardinal exit.",
    instructions:
      "In #lang lsl, every room compiles to a URL route. Add a second room named `Docs` at route `\"/docs\"` positioned `east of Home`, then click Compile & Check to test navigating east from `/home` to `/docs`.",
    hint:
      "Add:\nDocs is a room at \"/docs\".\nDocs is east of Home.\nThe description of Docs is \"Documentation route east of Home.\".",
    starterSource: `#lang lsl

Title is "Route Explorer".
Subtitle is "Lesson 1: Rooms Are Routes".
Default mode is "browse".

Home is a room at "/home".
The description of Home is "Starting route at /home.".

The player starts in Home.
`,
    solutionSource: `#lang lsl

Title is "Route Explorer".
Subtitle is "Lesson 1: Rooms Are Routes".
Default mode is "browse".

Home is a room at "/home".
The description of Home is "Starting route at /home.".

Docs is a room at "/docs".
Docs is east of Home.
The description of Docs is "Documentation route east of Home.".

The player starts in Home.
`,
    check(runtimeApi, sourceOverride = null) {
      const { api, source } = resolveCheckArgs(runtimeApi, sourceOverride);
      const base = compileLessonWorld(api, source);
      if (!base.ok) return base;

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
    },
  },
  {
    id: "add-model-and-page",
    number: 2,
    title: "Add a Model & Page",
    summary: "Define a typed content kind (`Note` or `Post`) and seed an instance.",
    instructions:
      "Declare a content model `Note` (or `Post`) with `title`, `slug`, and `body` properties (`A Note is a kind of content.`), then add an instance inside `Home` so it renders in the Web preview.",
    hint:
      "Declare:\nA Note is a kind of content.\nA Note has a text called title and a unique slug called slug and a markdown called body and a boolean called published.\nFirst Note is a Note in Home with title \"Field Notes\" and slug \"field-notes\" and body \"## Hello\" and published true.",
    starterSource: `#lang lsl

Title is "Notebook App".
Default mode is "browse".
Default scope is "all".

Home is a room at "/home".
The description of Home is "Main notebook page.".

The player starts in Home.
`,
    solutionSource: `#lang lsl

Title is "Notebook App".
Default mode is "browse".
Default scope is "all".

A Note is a kind of content.
A Note has a text called title and a unique slug called slug and a markdown called body and a boolean called published.

Home is a room at "/home".
The description of Home is "Main notebook page.".

First Note is a Note in Home with title "Field Notes" and slug "field-notes" and body "## First Entry\\n\\nTyped content models render automatically in Web mode." and published true.
The description of First Note is "Introductory field note.".

The player starts in Home.
`,
    check(runtimeApi, sourceOverride = null) {
      const { api, source } = resolveCheckArgs(runtimeApi, sourceOverride);
      const base = compileLessonWorld(api, source);
      if (!base.ok) return base;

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
          message:
            "Declare `A Note is a kind of content.` (or `Post`) with `title`, `slug`, and `body` properties.",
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
    },
  },
  {
    id: "auth-guard-401",
    number: 3,
    title: "Add a 401 Auth Guard",
    summary: "Block unauthenticated writes with HTTP 401 until the badge unlocks access.",
    instructions:
      "Add a `Before` or `Allow` rulebook guard so creating a `Note` while unauthenticated returns HTTP `401`, and succeeds after using `Access Badge`.",
    hint:
      "Add:\nBefore creating a Note when the player is not authenticated: refuse 401 with \"Access Badge required.\".",
    starterSource: `#lang lsl

Title is "Guarded Notes".
Default mode is "browse".
Default scope is "all".

A Note is a kind of content.
A Note has a text called title and a unique slug called slug and a markdown called body and a boolean called published.

Desk is a room at "/desk".
The description of Desk is "Editorial desk with an Access Badge.".

Access Badge is a thing in Desk.
The description of Access Badge is "A laminated operator badge.".

The player starts in Desk.
The player starts not authenticated.

Instead of using Access Badge: set authenticated to true and say "Access unlocked.".
Carry out creating a Note: create a Note and say "Note saved.".
`,
    solutionSource: `#lang lsl

Title is "Guarded Notes".
Default mode is "browse".
Default scope is "all".

A Note is a kind of content.
A Note has a text called title and a unique slug called slug and a markdown called body and a boolean called published.

Desk is a room at "/desk".
The description of Desk is "Editorial desk with an Access Badge.".

Access Badge is a thing in Desk.
The description of Access Badge is "A laminated operator badge.".

The player starts in Desk.
The player starts not authenticated.

Before creating a Note when the player is not authenticated: refuse 401 with "Access Badge required.".
Instead of using Access Badge: set authenticated to true and say "Access unlocked.".
Carry out creating a Note: create a Note and say "Note saved.".
`,
    check(runtimeApi, sourceOverride = null) {
      const { api, source } = resolveCheckArgs(runtimeApi, sourceOverride);
      const base = compileLessonWorld(api, source);
      if (!base.ok) return base;

      if (typeof api.runAction !== "function") {
        return { ...base, ok: false, message: "Runtime API missing runAction." };
      }

      const createKinds = Array.isArray(base.blueprint?.createKinds)
        ? base.blueprint.createKinds
        : Array.isArray(base.scene?.createKinds)
          ? base.scene.createKinds
          : [];
      const targetKind =
        createKinds.find((k) => k?.kind && k.kind !== "map")?.kind || "note";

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

      const allowedRes = api.runAction(
        unlockRes.state,
        "create",
        targetKind,
        null,
        guestPayload,
      );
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
    },
  },
  {
    id: "tables-and-wikilinks",
    number: 4,
    title: "Markdown Tables & [[Wikilinks]]",
    summary: "Render GFM pipe tables and resolved [[wikilinks]] inside content bodies.",
    instructions:
      "Update `Index Doc`'s `body` to include both a GFM pipe table (`| Col | Col |` + `|---|---|`) and a `[[routing-guide|Routing Guide]]` wikilink that resolves to `Guide Doc`.",
    hint:
      "Use \\n inside the quoted body string:\n\"## Welcome\\n\\n| Feature | Syntax |\\n|---|---|\\n| Table | Pipe rows |\\n| Link | [[routing-guide|Routing Guide]] |\"",
    starterSource: `#lang lsl

Title is "Knowledge Base".
Default mode is "browse".
Default scope is "all".
Design is "dokuwiki".

A Doc is a kind of content.
A Doc has a text called title and a unique slug called slug and a markdown called body and a boolean called published.

Library is a room at "/library".
The description of Library is "Markdown reference library.".

Index Doc is a Doc in Library with title "Index" and slug "index" and body "## Welcome\\n\\nPlain text without a table or wikilink yet." and published true.
The description of Index Doc is "Landing page.".

Guide Doc is a Doc in Library with title "Routing Guide" and slug "routing-guide" and body "## Routing Guide\\n\\nRooms map cleanly to URL routes." and published true.
The description of Guide Doc is "Target page for wikilink resolution.".

The player starts in Library.
`,
    solutionSource: `#lang lsl

Title is "Knowledge Base".
Default mode is "browse".
Default scope is "all".
Design is "dokuwiki".

A Doc is a kind of content.
A Doc has a text called title and a unique slug called slug and a markdown called body and a boolean called published.

Library is a room at "/library".
The description of Library is "Markdown reference library.".

Index Doc is a Doc in Library with title "Index" and slug "index" and body "## Welcome\\n\\n| Feature | Syntax |\\n|---|---|\\n| Table | Pipe rows |\\n| Link | [[routing-guide|Routing Guide]] |\\n\\nSee [[routing-guide|Routing Guide]] for details." and published true.
The description of Index Doc is "Landing page.".

Guide Doc is a Doc in Library with title "Routing Guide" and slug "routing-guide" and body "## Routing Guide\\n\\nRooms map cleanly to URL routes." and published true.
The description of Guide Doc is "Target page for wikilink resolution.".

The player starts in Library.
`,
    check(runtimeApi, sourceOverride = null) {
      const { api, source } = resolveCheckArgs(runtimeApi, sourceOverride);
      const base = compileLessonWorld(api, source);
      if (!base.ok) return base;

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
    },
  },
  {
    id: "designs-and-lenses",
    number: 5,
    title: "Switch Designs & Lenses",
    summary: "Switch `Design is \"corporate-wiki\"` or `\"catalog-store\"` and inspect Web vs. Game lenses.",
    instructions:
      "Change `Design is \"dokuwiki\".` to `Design is \"corporate-wiki\".` or `Design is \"catalog-store\".`, then toggle between Web Preview and Game Preview on the right to inspect both lenses of the same compiled spec.",
    hint:
      "Replace `Design is \"dokuwiki\".` with `Design is \"catalog-store\".` or `Design is \"corporate-wiki\".`.",
    starterSource: `#lang lsl

Title is "Dual-Lens Studio".
Default mode is "browse".
Default scope is "all".
Design is "dokuwiki".

A CatalogItem is a kind of content.
A CatalogItem has a text called title and a unique slug called slug and a text called price and a markdown called body and a boolean called published.

Showroom is a room at "/showroom".
The description of Showroom is "A single spec viewed through both Web and Game lenses.".

Starter Item is a CatalogItem in Showroom with title "Field Kit" and slug "field-kit" and price "$42.00" and body "## Field Kit\\n\\nInspect this item in Web preview or Game lens." and published true.
The description of Starter Item is "A compact field kit on the showroom table.".

The player starts in Showroom.
`,
    solutionSource: `#lang lsl

Title is "Dual-Lens Studio".
Default mode is "browse".
Default scope is "all".
Design is "catalog-store".

A CatalogItem is a kind of content.
A CatalogItem has a text called title and a unique slug called slug and a text called price and a markdown called body and a boolean called published.

Showroom is a room at "/showroom".
The description of Showroom is "A single spec viewed through both Web and Game lenses.".

Starter Item is a CatalogItem in Showroom with title "Field Kit" and slug "field-kit" and price "$42.00" and body "## Field Kit\\n\\nInspect this item in Web preview or Game lens." and published true.
The description of Starter Item is "A compact field kit on the showroom table.".

The player starts in Showroom.
`,
    check(runtimeApi, sourceOverride = null) {
      const { api, source } = resolveCheckArgs(runtimeApi, sourceOverride);
      const base = compileLessonWorld(api, source);
      if (!base.ok) return base;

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
    },
  },
  {
    id: "splash-and-export",
    number: 6,
    title: "Splash Screen & Export",
    summary: "Declare `Splash is \"...\" showing once.` and emit a zero-JS standalone HTML snapshot.",
    instructions:
      "Add `Splash is \"welcome\" showing once.` to attach an introductory splash screen pointing at `Welcome Page`, then compile and preview the generated zero-JS standalone HTML snapshot.",
    hint:
      "Add `Splash is \"welcome\" showing once.` right after `Design is \"corporate-wiki\".`.",
    starterSource: `#lang lsl

Title is "Launch Portal".
Subtitle is "Zero-JS Static Export & Splash".
Default mode is "browse".
Default scope is "all".
Design is "corporate-wiki".

A Page is a kind of content.
A Page has a text called title and a unique slug called slug and a markdown called body and a boolean called published.

Lobby is a room at "/".
The description of Lobby is "Landing route ready for standalone HTML export.".

Welcome Page is a Page in Lobby with title "Welcome" and slug "welcome" and body "## Launch Portal\\n\\nThis site exports as a zero-JS standalone HTML snapshot." and published true.
The description of Welcome Page is "Opening splash target page.".

The player starts in Lobby.
`,
    solutionSource: `#lang lsl

Title is "Launch Portal".
Subtitle is "Zero-JS Static Export & Splash".
Default mode is "browse".
Default scope is "all".
Design is "corporate-wiki".
Splash is "welcome" showing once.

A Page is a kind of content.
A Page has a text called title and a unique slug called slug and a markdown called body and a boolean called published.

Lobby is a room at "/".
The description of Lobby is "Landing route ready for standalone HTML export.".

Welcome Page is a Page in Lobby with title "Welcome" and slug "welcome" and body "## Launch Portal\\n\\nThis site exports as a zero-JS standalone HTML snapshot." and published true.
The description of Welcome Page is "Opening splash target page.".

The player starts in Lobby.
`,
    check(runtimeApi, sourceOverride = null) {
      const { api, source } = resolveCheckArgs(runtimeApi, sourceOverride);
      const base = compileLessonWorld(api, source);
      if (!base.ok) return base;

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
        message: `Splash \`${splash.target}\` (${splash.mode}) compiled and zero-JS HTML snapshot ready.`,
      };
    },
  },
];

export function createTutorialRunner(options = {}) {
  const storage = options.storage !== undefined ? options.storage : getDefaultStorage();
  let runtimeApi = options.runtimeApi || null;
  const loadEntry =
    typeof options.loadEntry === "function" ? options.loadEntry : resolveDefaultRuntimeApi;
  const onChange = typeof options.onChange === "function" ? options.onChange : null;

  let progress = loadTutorialProgress(storage);
  let activeLens = options.initialLens === "game" ? "game" : "web";
  let showExport = false;
  let lastRunResult = null;
  let interactiveState = null;

  async function ensureRuntimeApi() {
    if (!runtimeApi) {
      runtimeApi = await loadEntry();
    }
    return runtimeApi;
  }

  function notify() {
    if (onChange) {
      onChange(getSnapshot());
    }
  }

  function getActiveLesson() {
    return LESSONS.find((l) => l.id === progress.activeLessonId) || LESSONS[0];
  }

  function getDraft(lessonId = getActiveLesson().id) {
    const lesson = LESSONS.find((l) => l.id === lessonId) || LESSONS[0];
    if (typeof progress.drafts[lesson.id] === "string") {
      return progress.drafts[lesson.id];
    }
    return lesson.starterSource;
  }

  function setDraft(lessonId, source) {
    const lesson = LESSONS.find((l) => l.id === lessonId);
    if (!lesson) return;
    progress = {
      ...progress,
      drafts: {
        ...progress.drafts,
        [lesson.id]: String(source ?? ""),
      },
    };
    saveTutorialProgress(progress, storage);
  }

  function selectLesson(lessonId) {
    const lesson = LESSONS.find((l) => l.id === lessonId);
    if (!lesson) return getActiveLesson();
    progress = {
      ...progress,
      activeLessonId: lesson.id,
    };
    lastRunResult = null;
    interactiveState = null;
    showExport = false;
    saveTutorialProgress(progress, storage);
    notify();
    return lesson;
  }

  function resetLesson(lessonId = getActiveLesson().id) {
    const lesson = LESSONS.find((l) => l.id === lessonId) || LESSONS[0];
    const nextDrafts = { ...progress.drafts };
    delete nextDrafts[lesson.id];
    progress = {
      ...progress,
      drafts: nextDrafts,
    };
    lastRunResult = null;
    interactiveState = null;
    saveTutorialProgress(progress, storage);
    notify();
    return lesson.starterSource;
  }

  function applySolution(lessonId = getActiveLesson().id) {
    const lesson = LESSONS.find((l) => l.id === lessonId) || LESSONS[0];
    setDraft(lesson.id, lesson.solutionSource);
    notify();
    return lesson.solutionSource;
  }

  function setLens(lens) {
    activeLens = lens === "game" ? "game" : "web";
    notify();
    return activeLens;
  }

  function setShowExport(flag) {
    showExport = Boolean(flag);
    notify();
    return showExport;
  }

  async function compilePreview(lessonId = getActiveLesson().id, sourceOverride = null) {
    const api = await ensureRuntimeApi();
    const lesson = LESSONS.find((l) => l.id === lessonId) || LESSONS[0];
    const source = typeof sourceOverride === "string" ? sourceOverride : getDraft(lesson.id);
    const compiled = compileLessonWorld(api, source);
    if (compiled.ok) {
      interactiveState = compiled.state;
      lastRunResult = {
        ...compiled,
        checked: false,
        message: "Compiled preview cleanly. Click Compile & Check to verify lesson goals.",
        htmlSnapshot: buildStandaloneHtmlSnapshot({
          blueprint: compiled.blueprint,
          scene: compiled.scene,
          markdownToHtml: api.markdownToHtml,
        }),
      };
    } else {
      interactiveState = null;
      lastRunResult = {
        ...compiled,
        checked: false,
      };
    }
    notify();
    return lastRunResult;
  }

  async function compileAndCheck(lessonId = getActiveLesson().id, sourceOverride = null) {
    const api = await ensureRuntimeApi();
    const lesson = LESSONS.find((l) => l.id === lessonId) || LESSONS[0];
    const source = typeof sourceOverride === "string" ? sourceOverride : getDraft(lesson.id);
    if (typeof sourceOverride === "string") {
      setDraft(lesson.id, sourceOverride);
    }
    const result = lesson.check(api, source);
    if (result?.state) {
      interactiveState = result.state;
    } else {
      const preview = compileLessonWorld(api, source);
      if (preview.ok) {
        interactiveState = preview.state;
      }
    }
    if (result?.ok && !progress.completed.includes(lesson.id)) {
      progress = {
        ...progress,
        completed: [...progress.completed, lesson.id],
      };
      saveTutorialProgress(progress, storage);
    }
    const bp = result?.blueprint || lastRunResult?.blueprint || null;
    const sc = result?.scene || lastRunResult?.scene || null;
    const htmlSnapshot =
      result?.htmlSnapshot ||
      (bp && sc
        ? buildStandaloneHtmlSnapshot({
            blueprint: bp,
            scene: sc,
            markdownToHtml: api.markdownToHtml,
          })
        : "");
    lastRunResult = {
      ...result,
      checked: true,
      htmlSnapshot,
    };
    notify();
    return lastRunResult;
  }

  async function runPreviewCommand(commandText) {
    const api = await ensureRuntimeApi();
    if (!interactiveState) {
      await compilePreview();
    }
    if (!interactiveState || typeof api.runCommand !== "function") {
      return { ok: false, status: 400, messages: ["Compile a valid world first."] };
    }
    const res = api.runCommand(interactiveState, commandText);
    if (res?.state) {
      interactiveState = res.state;
      if (lastRunResult) {
        lastRunResult = {
          ...lastRunResult,
          state: res.state,
          scene: res.scene || lastRunResult.scene,
          lastActionMessages: res.messages || [],
          lastActionStatus: res.status ?? 200,
          lastActionOk: Boolean(res.ok),
        };
      }
    }
    notify();
    return res;
  }

  async function runPreviewAction(verb, direct = null, indirect = null, payload = {}) {
    const api = await ensureRuntimeApi();
    if (!interactiveState) {
      await compilePreview();
    }
    if (!interactiveState || typeof api.runAction !== "function") {
      return { ok: false, status: 400, messages: ["Compile a valid world first."] };
    }
    const res = api.runAction(interactiveState, verb, direct, indirect, payload);
    if (res?.state) {
      interactiveState = res.state;
      if (lastRunResult) {
        lastRunResult = {
          ...lastRunResult,
          state: res.state,
          scene: res.scene || lastRunResult.scene,
          lastActionMessages: res.messages || [],
          lastActionStatus: res.status ?? 200,
          lastActionOk: Boolean(res.ok),
        };
      }
    }
    notify();
    return res;
  }

  function getSnapshot() {
    const activeLesson = getActiveLesson();
    return {
      lessons: LESSONS,
      activeLesson,
      progress,
      draft: getDraft(activeLesson.id),
      activeLens,
      showExport,
      lastRunResult,
      interactiveState,
    };
  }

  return {
    getLessons: () => LESSONS,
    getProgress: () => progress,
    getActiveLesson,
    getDraft,
    setDraft,
    selectLesson,
    resetLesson,
    applySolution,
    getLens: () => activeLens,
    setLens,
    getShowExport: () => showExport,
    setShowExport,
    getRuntimeApi: () => runtimeApi,
    compilePreview,
    compileAndCheck,
    runPreviewCommand,
    runPreviewAction,
    getSnapshot,
    resetAll: () => {
      progress = resetTutorialProgress(storage);
      lastRunResult = null;
      interactiveState = null;
      notify();
      return progress;
    },
  };
}

function renderWebPreviewPane(doc, snapshot, runner, onAction) {
  const wrap = doc.createElement("div");
  wrap.className = "tutorial-web-preview";
  const res = snapshot.lastRunResult;
  const scene = res?.scene || null;
  const blueprint = res?.blueprint || null;

  if (!scene || !blueprint) {
    const empty = doc.createElement("p");
    empty.className = "tutorial-preview-empty";
    empty.textContent = res?.ok === false
      ? `Compilation error: ${res.message}`
      : "Click Compile & Check to render the live Web preview.";
    wrap.append(empty);
    return wrap;
  }

  const siteHeader = doc.createElement("div");
  siteHeader.className = "tutorial-preview-site-header";
  const titleEl = doc.createElement("h3");
  titleEl.textContent = blueprint.title || scene.title || "Untitled Site";
  siteHeader.append(titleEl);
  if (blueprint.subtitle || scene.subtitle) {
    const subEl = doc.createElement("p");
    subEl.className = "tutorial-preview-subtitle";
    subEl.textContent = blueprint.subtitle || scene.subtitle;
    siteHeader.append(subEl);
  }
  const metaRow = doc.createElement("div");
  metaRow.className = "tutorial-preview-meta";
  const designPill = doc.createElement("span");
  designPill.className = "tutorial-pill";
  designPill.textContent = `design: ${blueprint.design || scene.design || "default"}`;
  const routePill = doc.createElement("span");
  routePill.className = "tutorial-pill";
  routePill.textContent = `route: ${scene.room?.route || "/"}`;
  const authPill = doc.createElement("span");
  authPill.className = "tutorial-pill";
  authPill.textContent = scene.flags?.authenticated ? "auth: unlocked" : "auth: guest";
  metaRow.append(designPill, routePill, authPill);
  siteHeader.append(metaRow);

  const routes = Array.isArray(blueprint.routes) ? blueprint.routes : [];
  if (routes.length > 0) {
    const nav = doc.createElement("nav");
    nav.className = "tutorial-preview-routes";
    nav.setAttribute("aria-label", "Compiled routes");
    for (const r of routes) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "action-btn tutorial-route-btn";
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
    splashBox.className = "tutorial-preview-splash";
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
    controls.className = "tutorial-preview-actions";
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
            body: `Created from interactive tutorial preview.`,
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
      ? "tutorial-action-status is-ok"
      : "tutorial-action-status is-err";
    actionBanner.textContent = `HTTP ${res.lastActionStatus ?? 200}: ${res.lastActionMessages.join(" ")}`;
    wrap.append(actionBanner);
  }

  const contentItems = allThings.filter(
    (t) => t && (t.isContent || Boolean(t.properties?.body)),
  );
  if (contentItems.length === 0) {
    const roomDesc = doc.createElement("p");
    roomDesc.className = "tutorial-preview-room-desc";
    roomDesc.textContent = scene.room?.description || "Room compiled with zero content records.";
    wrap.append(roomDesc);
  } else {
    const list = doc.createElement("div");
    list.className = "tutorial-preview-cards";
    for (const item of contentItems) {
      const card = doc.createElement("article");
      card.className = "tutorial-preview-card";
      const h4 = doc.createElement("h4");
      h4.textContent = item.properties?.title || item.name || item.id;
      card.append(h4);
      if (item.properties?.price) {
        const priceEl = doc.createElement("span");
        priceEl.className = "tutorial-pill";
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
  wrap.className = "tutorial-game-preview";
  const res = snapshot.lastRunResult;
  const scene = res?.scene || null;

  if (!scene?.room) {
    const empty = doc.createElement("p");
    empty.className = "tutorial-preview-empty";
    empty.textContent = "Click Compile & Check to enter the compiled Game room.";
    wrap.append(empty);
    return wrap;
  }

  const roomHead = doc.createElement("div");
  roomHead.className = "tutorial-game-room-header";
  const roomTitle = doc.createElement("h3");
  roomTitle.textContent = scene.room.name || scene.room.id;
  const routePill = doc.createElement("span");
  routePill.className = "tutorial-pill";
  routePill.textContent = scene.room.route || "/";
  roomHead.append(roomTitle, routePill);
  wrap.append(roomHead);

  const desc = doc.createElement("p");
  desc.className = "tutorial-preview-room-desc";
  desc.textContent = scene.room.description || "";
  wrap.append(desc);

  const exits = scene.exits && typeof scene.exits === "object" ? Object.entries(scene.exits) : [];
  if (exits.length > 0) {
    const exitRow = doc.createElement("div");
    exitRow.className = "tutorial-preview-actions";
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
    thingsRow.className = "tutorial-preview-actions";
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
      ? "tutorial-action-status is-ok"
      : "tutorial-action-status is-err";
    msgBox.textContent = `HTTP ${res.lastActionStatus ?? 200}: ${res.lastActionMessages.join(" ")}`;
    wrap.append(msgBox);
  }

  return wrap;
}

export function renderTutorialSplitPane(containerEl, options = {}) {
  if (!containerEl) {
    throw new Error("renderTutorialSplitPane requires a container element.");
  }
  const doc = options.doc || containerEl.ownerDocument || document;
  const runner = options.runner || createTutorialRunner(options);
  const onClose = typeof options.onClose === "function" ? options.onClose : null;
  const onOpenHandbook = typeof options.onOpenHandbook === "function" ? options.onOpenHandbook : null;

  let editorHandle = null;
  let hintOpen = false;

  const root = doc.createElement("section");
  root.className = "tutorial-split-root";
  root.setAttribute("aria-label", "Interactive #lang lsl Tutorial");

  function draw() {
    const snapshot = runner.getSnapshot();
    const { activeLesson, progress, draft, activeLens, showExport, lastRunResult } = snapshot;
    const isCompleted = progress.completed.includes(activeLesson.id);
    const activeIndex = LESSONS.findIndex((l) => l.id === activeLesson.id);
    const nextLesson = activeIndex >= 0 && activeIndex + 1 < LESSONS.length
      ? LESSONS[activeIndex + 1]
      : null;

    const topBar = doc.createElement("header");
    topBar.className = "tutorial-header";

    const titleGroup = doc.createElement("div");
    titleGroup.className = "tutorial-header-title";
    const h2 = doc.createElement("h2");
    h2.id = "tutorial-runner-title";
    h2.textContent = "Interactive #lang lsl Tutorial";
    const progressPill = doc.createElement("span");
    progressPill.className = "tutorial-pill tutorial-progress-pill";
    progressPill.textContent = `${progress.completed.length} / ${LESSONS.length} complete`;
    titleGroup.append(h2, progressPill);

    const headerActions = doc.createElement("div");
    headerActions.className = "tutorial-header-actions";
    if (onOpenHandbook) {
      const hbBtn = doc.createElement("button");
      hbBtn.type = "button";
      hbBtn.className = "action-btn";
      hbBtn.textContent = "12-Chapter Handbook";
      hbBtn.addEventListener("click", onOpenHandbook);
      headerActions.append(hbBtn);
    }
    if (onClose) {
      const closeBtn = doc.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "action-btn";
      closeBtn.textContent = "Back to Site";
      closeBtn.addEventListener("click", onClose);
      headerActions.append(closeBtn);
    }
    topBar.append(titleGroup, headerActions);

    const tabStrip = doc.createElement("nav");
    tabStrip.className = "tutorial-lesson-tabs";
    tabStrip.setAttribute("aria-label", "Tutorial lessons");
    for (const lesson of LESSONS) {
      const done = progress.completed.includes(lesson.id);
      const tabBtn = doc.createElement("button");
      tabBtn.type = "button";
      tabBtn.className = done ? "action-btn tutorial-lesson-tab is-done" : "action-btn tutorial-lesson-tab";
      tabBtn.dataset.lessonId = lesson.id;
      tabBtn.setAttribute("aria-current", String(lesson.id === activeLesson.id));
      tabBtn.textContent = `${done ? "✓ " : ""}${lesson.number}. ${lesson.title}`;
      tabBtn.addEventListener("click", () => {
        hintOpen = false;
        runner.selectLesson(lesson.id);
        draw();
        void runner.compilePreview(lesson.id).then(draw);
      });
      tabStrip.append(tabBtn);
    }

    const splitGrid = doc.createElement("div");
    splitGrid.className = "tutorial-split-grid";

    // Left pane: instructions + editor + controls
    const leftPane = doc.createElement("div");
    leftPane.className = "panel tutorial-left-pane";

    const lessonHead = doc.createElement("div");
    lessonHead.className = "tutorial-lesson-head";
    const lessonH3 = doc.createElement("h3");
    lessonH3.textContent = `Lesson ${activeLesson.number}: ${activeLesson.title}`;
    const doneBadge = doc.createElement("span");
    doneBadge.className = isCompleted ? "status-badge is-done" : "status-badge";
    doneBadge.textContent = isCompleted ? "Completed" : "In Progress";
    lessonHead.append(lessonH3, doneBadge);

    const instructionsP = doc.createElement("p");
    instructionsP.className = "tutorial-instructions";
    instructionsP.textContent = activeLesson.instructions;

    const currentTokFn =
      typeof runner.getRuntimeApi?.()?.tokenizeLsl === "function"
        ? runner.getRuntimeApi().tokenizeLsl
        : typeof options.runtimeApi?.tokenizeLsl === "function"
          ? options.runtimeApi.tokenizeLsl
          : fallbackTokenizeLsl;

    if (!editorHandle) {
      editorHandle = createLslCodeEditor({
        doc,
        id: "tutorial-lsl-editor",
        initialValue: draft,
        tokenize: currentTokFn,
        errors: lastRunResult?.errors || [],
        onInput: (val) => {
          runner.setDraft(runner.getActiveLesson().id, val);
        },
        onCompile: () => {
          void runner.compileAndCheck().then(draw);
        },
      });
    } else {
      editorHandle.update({
        value: draft,
        tokenize: currentTokFn,
        errors: lastRunResult?.errors || [],
        onInput: (val) => {
          runner.setDraft(runner.getActiveLesson().id, val);
        },
        onCompile: () => {
          void runner.compileAndCheck().then(draw);
        },
      });
    }

    const actionRow = doc.createElement("div");
    actionRow.className = "tutorial-action-row";

    const checkBtn = doc.createElement("button");
    checkBtn.type = "button";
    checkBtn.id = "tutorial-compile-check-btn";
    checkBtn.className = "action-btn primary-btn";
    checkBtn.textContent = "Compile & Check";
    checkBtn.addEventListener("click", () => {
      void runner.compileAndCheck(activeLesson.id, editorHandle.getValue()).then(draw);
    });

    const hintBtn = doc.createElement("button");
    hintBtn.type = "button";
    hintBtn.id = "tutorial-hint-btn";
    hintBtn.className = "action-btn";
    hintBtn.setAttribute("aria-expanded", String(hintOpen));
    hintBtn.textContent = "Hint";
    hintBtn.addEventListener("click", () => {
      hintOpen = !hintOpen;
      draw();
    });

    const solutionBtn = doc.createElement("button");
    solutionBtn.type = "button";
    solutionBtn.id = "tutorial-solution-btn";
    solutionBtn.className = "action-btn";
    solutionBtn.textContent = "Show Solution";
    solutionBtn.addEventListener("click", () => {
      const sol = runner.applySolution(activeLesson.id);
      editorHandle.setValue(sol);
      void runner.compilePreview(activeLesson.id, sol).then(draw);
    });

    const resetBtn = doc.createElement("button");
    resetBtn.type = "button";
    resetBtn.id = "tutorial-reset-btn";
    resetBtn.className = "action-btn";
    resetBtn.textContent = "Reset";
    resetBtn.addEventListener("click", () => {
      hintOpen = false;
      const starter = runner.resetLesson(activeLesson.id);
      editorHandle.setValue(starter);
      void runner.compilePreview(activeLesson.id, starter).then(draw);
    });

    actionRow.append(checkBtn, hintBtn, solutionBtn, resetBtn);

    if (nextLesson) {
      const nextBtn = doc.createElement("button");
      nextBtn.type = "button";
      nextBtn.id = "tutorial-next-btn";
      nextBtn.className = isCompleted ? "action-btn primary-btn" : "action-btn";
      nextBtn.textContent = `Next: ${nextLesson.title}`;
      nextBtn.addEventListener("click", () => {
        hintOpen = false;
        runner.selectLesson(nextLesson.id);
        draw();
        void runner.compilePreview(nextLesson.id).then(draw);
      });
      actionRow.append(nextBtn);
    }

    leftPane.append(lessonHead, instructionsP);

    if (hintOpen) {
      const hintBox = doc.createElement("pre");
      hintBox.className = "tutorial-hint-box";
      hintBox.textContent = activeLesson.hint;
      leftPane.append(hintBox);
    }

    leftPane.append(editorHandle.el, actionRow);

    const statusBanner = doc.createElement("div");
    statusBanner.className = lastRunResult
      ? lastRunResult.ok && lastRunResult.checked
        ? "tutorial-status-banner is-pass"
        : lastRunResult.ok === false
          ? "tutorial-status-banner is-fail"
          : "tutorial-status-banner"
      : "tutorial-status-banner";
    statusBanner.setAttribute("role", "status");
    statusBanner.textContent = lastRunResult?.message || "Edit the #lang lsl source and click Compile & Check.";
    leftPane.append(statusBanner);

    // Right pane: live preview + lens switcher + HTML export
    const rightPane = doc.createElement("div");
    rightPane.className = "panel tutorial-right-pane";

    const previewToolbar = doc.createElement("div");
    previewToolbar.className = "tutorial-preview-toolbar";

    const lensGroup = doc.createElement("div");
    lensGroup.className = "tutorial-lens-group";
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
      exportBox.className = "tutorial-export-box";
      const htmlText =
        lastRunResult?.htmlSnapshot ||
        buildStandaloneHtmlSnapshot({
          blueprint: lastRunResult?.blueprint,
          scene: lastRunResult?.scene,
        });
      const exportHeader = doc.createElement("div");
      exportHeader.className = "tutorial-export-header";
      const exportInfo = doc.createElement("p");
      exportInfo.className = "tutorial-instructions";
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
        a.download = `${activeLesson.id}-snapshot.html`;
        a.click?.();
        setTimeout(() => URL.revokeObjectURL?.(url), 1000);
      });
      exportHeader.append(exportInfo, downloadBtn);
      const pre = doc.createElement("pre");
      pre.className = "tutorial-export-code";
      pre.textContent = htmlText;
      exportBox.append(exportHeader, pre);
      rightPane.append(exportBox);
    } else if (activeLens === "game") {
      rightPane.append(renderGamePreviewPane(doc, snapshot, runner, draw));
    } else {
      rightPane.append(renderWebPreviewPane(doc, snapshot, runner, draw));
    }

    splitGrid.append(leftPane, rightPane);
    root.replaceChildren(topBar, tabStrip, splitGrid);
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
