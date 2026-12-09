/**
 * Edge SSR HTML Renderer for /u/:handle/:slug and /u/:handle/:slug/p/:record-slug.
 * Defaults to interactive Browse/Wiki Reader view with one-click Adventure/Reader links,
 * clean prose excerpts, live search/room filters, 65ch article measure, TOC, backlinks,
 * revisions summary, and strict CSP (external /pub-audio.js + /pub-wiki.js).
 */

import { markdownExcerpt, markdownToc } from "../../../../../dist/js-entry.js";
import { computeBacklinks, normalizeLookupKey, renderMarkdown } from "../../../../browser/web/modes/markdown.js";
import { isSafeHttpUrl, isSafeMailto } from "../../../../browser/web/modes/helpers.js";
import { escapeHtml, safeDecodeURIComponent } from "./security.js";
import { collectCommentsForRecord, isCommentRecord } from "./render-feed.js";
import { renderStandardWebHomeHtml, renderStandardWebPageHtml } from "./render-standard-web.js";
import {
  isWikiOrVintageDesign,
  renderWikiDesignHomeHtml,
  renderWikiDesignPageHtml,
  resolveDesignKey,
} from "./render-wiki-design.js";
import { renderSiteWithTalMetal } from "../../../../browser/web/templates/builtins.js";

function resolveEffectiveSiteDesign(explicitDesign, worldTemplate, state, blueprint) {
  const raw =
    explicitDesign ||
    state?.design ||
    (isWikiOrVintageDesign(state?.themePreset) ? state?.themePreset : "") ||
    (worldTemplate === "custom" ? blueprint?.design : "") ||
    "";
  return resolveDesignKey(raw);
}

function isStandardWebPresentation(worldTemplate, state) {
  const explicit = typeof state?.sitePresentation === "string" ? state.sitePresentation.trim().toLowerCase() : "";
  if (explicit === "standard-web") return true;
  if (explicit === "editorial-wiki" || explicit === "hybrid-app") return false;
  return worldTemplate === "client-homepage";
}

function partitionStandardWebRecords(allThings) {
  const list = (Array.isArray(allThings) ? allThings : []).filter(
    (t) => t && t.properties?.published !== false && t.props?.published !== false,
  );
  const pages = [];
  const services = [];
  for (const item of list) {
    const kind = String(item.kind || "").trim().toLowerCase();
    const isContent = item.isContent === true || kind === "page" || kind === "article" || kind === "post" || kind === "doc";
    if (isContent || (item.properties?.body && kind !== "service")) {
      pages.push(item);
    } else if (
      kind === "service" ||
      kind === "feature" ||
      item.properties?.["price-note"] ||
      item.properties?.priceNote ||
      item.properties?.summary
    ) {
      services.push(item);
    }
  }
  return { pages, services };
}

const BASE_CSS = `
  :root {
    color-scheme: light dark;
    font-family: system-ui, -apple-system, sans-serif;
    --bg: #f8f7f3;
    --paper: #ffffff;
    --surface: #f1efe9;
    --ink: #1b1e23;
    --muted: #525866;
    --border: #d8d4c8;
    --accent: #0f766e;
    --link: #1456b8;
    --redlink: #b91c1c;
    --warn: #b45309;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #12141a;
      --paper: #191c24;
      --surface: #222633;
      --ink: #f1f5f9;
      --muted: #a8b3c7;
      --border: #333b4d;
      --accent: #5eead4;
      --link: #7dd3fc;
      --redlink: #f87171;
      --warn: #fbbf24;
    }
  }
  *, *::before, *::after { box-sizing: border-box; }
  [hidden] { display: none !important; }
  body {
    margin: 0;
    padding: max(0.75rem, env(safe-area-inset-top, 0px)) max(1rem, env(safe-area-inset-right, 0px)) max(2.5rem, env(safe-area-inset-bottom, 0px)) max(1rem, env(safe-area-inset-left, 0px));
    background: var(--bg);
    color: var(--ink);
    line-height: 1.65;
    overflow-wrap: break-word;
  }
  main, header, footer { max-width: 58rem; margin: 0 auto; }
  header { border-bottom: 2px solid var(--border); padding-bottom: 0.75rem; margin-bottom: 1rem; }
  footer { border-top: 1px solid var(--border); margin-top: 2rem; padding-top: 1rem; color: var(--muted); font-size: 0.88rem; }
  h1, h2, h3 {
    font-family: Georgia, "Iowan Old Style", "Palatino Linotype", serif;
    text-wrap: balance;
    color: var(--ink);
  }
  header h1 { margin: 0.1rem 0 0.25rem; font-size: clamp(1.35rem, 4.5vw, 1.85rem); line-height: 1.2; }
  p, li { text-wrap: pretty; }
  .meta { color: var(--muted); font-size: 0.9rem; margin: 0.2rem 0; }
  .header-intro { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .actions, .audio-bar { display: flex; gap: 0.5rem; flex-wrap: wrap; align-items: center; margin-top: 0.55rem; }
  .actions a { display: inline-flex; align-items: center; min-height: 44px; min-width: 44px; padding: 0.35rem 0.7rem; border: 1px solid var(--border); border-radius: 0.35rem; background: var(--paper); color: var(--link); text-decoration: none; font-weight: 600; font-size: 0.9rem; }
  .pub-controls { margin-bottom: 1rem; }
  #pub-search-input { width: 100%; min-height: 44px; padding: 0.5rem 0.75rem; background: var(--paper); color: var(--ink); border: 1px solid var(--border); border-radius: 0.4rem; font: inherit; font-size: 1rem; }
  .pub-tabs { display: flex; gap: 0.45rem; overflow-x: auto; scroll-padding-inline: 0.5rem; padding-block: 0.25rem; margin-top: 0.55rem; scrollbar-width: thin; }
  .pub-tab { position: relative; flex: none; min-height: 44px; min-width: 44px; padding: 0.4rem 0.75rem; background: var(--paper); color: var(--ink); border: 1px solid var(--border); border-radius: 0.4rem; font: inherit; font-size: 0.9rem; cursor: pointer; display: inline-flex; align-items: center; gap: 0.35rem; white-space: nowrap; }
  .pub-tab[aria-pressed="true"] { color: var(--link); border-color: var(--link); font-weight: 700; }
  .pub-tab[aria-pressed="true"]::after { content: ""; position: absolute; inset: auto 0.4rem 0; border-block-end: 3px solid var(--link); }
  .pub-pill { display: inline-block; padding: 0.05rem 0.45rem; border-radius: 999px; border: 1px solid var(--border); background: var(--surface); font-size: 0.78rem; color: var(--ink); }
  .pub-pill-draft { border-color: var(--warn); color: var(--warn); }
  .pub-drawer { background: var(--paper); border: 1px solid var(--border); border-radius: 0.45rem; padding: 0.4rem 0.75rem; margin-bottom: 0.85rem; }
  .pub-drawer > summary { cursor: pointer; min-height: 44px; display: flex; align-items: center; font-weight: 600; color: var(--ink); list-style-position: inside; }
  .audio-bar { background: var(--surface); border: 1px solid var(--border); border-radius: 0.45rem; padding: 0.55rem 0.75rem; margin-bottom: 0.5rem; }
  .audio-bar button, .audio-bar select { background: var(--paper); color: var(--ink); border: 1px solid var(--border); border-radius: 0.35rem; padding: 0.45rem 0.7rem; font: inherit; min-height: 44px; min-width: 44px; cursor: pointer; max-width: 100%; }
  .audio-bar button:focus-visible, .audio-bar select:focus-visible, .pub-tab:focus-visible, #pub-search-input:focus-visible, .pub-drawer > summary:focus-visible, a:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; }
  a { color: var(--link); overflow-wrap: anywhere; }
  .grid { display: grid; gap: 0.85rem; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); }
  .card { background: var(--paper); border: 1px solid var(--border); border-inline-start: 3px solid var(--link); border-radius: 0.5rem; padding: 0.9rem 1rem; min-width: 0; }
  .card h3 { margin: 0 0 0.25rem; font-size: 1.05rem; }
  .card .excerpt { margin: 0.4rem 0 0; color: var(--muted); font-size: 0.94rem; }
  .article-prose, .prose { max-inline-size: 65ch; }
  .prose h2, .prose h3 { border-bottom: 1px solid var(--border); padding-bottom: 0.2rem; }
  .prose pre { background: var(--surface); border: 1px solid var(--border); padding: 0.75rem; border-radius: 0.35rem; overflow-x: auto; max-width: 100%; overscroll-behavior-x: contain; }
  .prose blockquote { border-left: 3px solid var(--accent); background: var(--surface); margin: 0.6rem 0; padding: 0.4rem 0.85rem; color: var(--muted); }
  .toc-list { margin: 0.35rem 0 0.5rem; padding-inline-start: 1.25rem; }
  .toc-level-2 { margin-inline-start: 0.75rem; }
  .toc-level-3 { margin-inline-start: 1.5rem; }
  code { background: var(--surface); padding: 0.1rem 0.35rem; border-radius: 0.25rem; overflow-wrap: anywhere; }
  .wikilink-missing { color: var(--redlink); text-decoration: underline dashed var(--redlink); }
  .skip-link { position: absolute; left: -9999px; }
  .skip-link:focus { position: static; display: inline-block; margin-bottom: 0.75rem; background: var(--link); color: #ffffff; padding: 0.35rem 0.7rem; border-radius: 0.3rem; font-weight: 700; }
  .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
  @media (pointer: coarse) { .audio-bar select { font-size: 1rem; } }
  @media (max-width: 600px) { .actions a { flex: 1 1 0; justify-content: center; text-align: center; font-size: 0.84rem; padding: 0.3rem 0.45rem; } .kbd-hint { display: none; } }
`;

export function resolveDefaultSiteMode(blueprint, state = null) {
  if (blueprint?.defaultMode === "browse") {
    return "browse";
  }
  if (
    Array.isArray(blueprint?.createKinds) &&
    blueprint.createKinds.some((k) => Boolean(k?.isContent))
  ) {
    return "browse";
  }
  if (
    !blueprint &&
    Array.isArray(state?.things) &&
    state.things.some((t) => Boolean(t?.isContent || t?.properties?.body))
  ) {
    return "browse";
  }
  return "adventure";
}

function renderAudioBar() {
  return `<div class="audio-bar" role="region" aria-label="Accessible audio and voice navigation">
    <button type="button" id="pub-read-btn" accesskey="r">Read Aloud <span class="kbd-hint">(Alt+R)</span></button>
    <button type="button" id="pub-stop-btn">Stop</button>
    <button type="button" id="pub-describe-btn" accesskey="d">Summary <span class="kbd-hint">(Alt+D)</span></button>
    <label for="pub-rate-select">Rate</label>
    <select id="pub-rate-select" aria-label="Speech speed">
      <option value="0.85">0.85x</option>
      <option value="1" selected>1.0x</option>
      <option value="1.25">1.25x</option>
      <option value="1.5">1.5x</option>
    </select>
    <label for="pub-voice-select">Voice</label>
    <select id="pub-voice-select" aria-label="Speech voice">
      <option value="">Auto (Best Voice)</option>
    </select>
    <button type="button" id="pub-voice-btn" accesskey="v">Voice <span class="kbd-hint">(Alt+V)</span></button>
    <button type="button" id="pub-install-btn" hidden>Install Site App</button>
    <span id="pub-audio-status" class="meta" role="status" aria-live="polite">Audio ready</span>
  </div>`;
}

function renderFooterDrawers({ devDrawerHtml = "", footerNoteHtml = "" } = {}) {
  return `<footer>
    <details class="pub-drawer pub-audio-drawer">
      <summary>Audio &amp; Voice Controls</summary>
      ${renderAudioBar()}
    </details>
    ${devDrawerHtml}
    ${footerNoteHtml}
  </footer>`;
}

function renderPageShell({ pageTitle, baseSitePath, headerHtml, mainHtml, footerHtml }) {
  const mcpHref = `${baseSitePath}/mcp`;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="#0b0c15" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <title>${escapeHtml(pageTitle)}</title>
  <link rel="manifest" href="${escapeHtml(`${baseSitePath}/manifest.webmanifest`)}" />
  <link rel="alternate" type="application/rss+xml" title="${escapeHtml(pageTitle)} RSS Feed" href="${escapeHtml(`${baseSitePath}/feed.xml`)}" />
  <link rel="icon" href="/assets/pwa-icon.svg" type="image/svg+xml" />
  <link rel="apple-touch-icon" href="/assets/pwa-icon-192.png" />
  <link rel="mcp" href="${escapeHtml(mcpHref)}" />
  <style>${BASE_CSS}</style>
</head>
<body>
  <a href="#site-main" class="skip-link">Skip to main content</a>
  ${headerHtml}
  <main id="site-main" tabindex="-1">
    ${mainHtml}
  </main>
  ${footerHtml}
  <script src="/pub-audio.js" defer></script>
  <script src="/pub-wiki.js" defer></script>
</body>
</html>`;
}

function unescapeHtmlEntities(text) {
  return String(text || "")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function safeRecordPathSegment(rawSlug, fallbackId = "record") {
  const str = String(rawSlug || "").trim();
  if (
    !str ||
    str === "." ||
    str === ".." ||
    /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(str)
  ) {
    const fallback = normalizeLookupKey(fallbackId) || normalizeLookupKey(str) || "record";
    return encodeURIComponent(fallback);
  }
  return encodeURIComponent(str);
}

function rewriteWikiHrefs(html, baseSitePath, allThings = []) {
  const index = new Map();
  if (Array.isArray(allThings)) {
    for (const t of allThings) {
      if (!t) continue;
      const s = String(t.properties?.slug || "");
      const id = String(t.id || "");
      if (s && !index.has(s)) index.set(s, t);
      if (id && !index.has(id)) index.set(id, t);
    }
  }
  return html
    .replace(/href="#wiki\/([^"]+)"/g, (_m, rawAttrSlug) => {
      const unescaped = unescapeHtmlEntities(rawAttrSlug);
      const decoded = safeDecodeURIComponent(unescaped) ?? unescaped;
      const matched = index.get(decoded) || null;
      const candidate = matched ? String(matched.properties?.slug || matched.id || "") : decoded;
      const safeSeg = safeRecordPathSegment(candidate, matched?.id || decoded);
      return `href="${escapeHtml(`${baseSitePath}/p/${safeSeg}`)}"`;
    })
    .replace(/href="lsl:\/\/world\/([^"]+)"/gi, (_m, rawTarget) => {
      const unescaped = unescapeHtmlEntities(rawTarget);
      const decoded = safeDecodeURIComponent(unescaped) ?? unescaped;
      const slashIdx = decoded.indexOf("/");
      const worldPart = slashIdx >= 0 ? decoded.slice(0, slashIdx) : decoded;
      const roomPart = slashIdx >= 0 ? decoded.slice(slashIdx) : "";
      const safeWorld = encodeURIComponent(worldPart.trim());
      const roomQuery = roomPart && roomPart !== "/" ? `&room=${encodeURIComponent(roomPart)}` : "";
      return `href="${escapeHtml(`/?world=${safeWorld}${roomQuery}`)}"`;
    });
}

function recordSlugFor(item) {
  return String(item?.properties?.slug || item?.id || "record");
}

function recordTitleFor(item) {
  return String(item?.properties?.title || item?.properties?.role || item?.name || item?.id || "Record");
}

function buildFilterRooms(sitemap, blueprint, things) {
  const sourceRooms =
    Array.isArray(sitemap?.rooms) && sitemap.rooms.length > 0
      ? sitemap.rooms
      : Array.isArray(blueprint?.routes) && blueprint.routes.length > 0
        ? blueprint.routes
        : [];
  const seen = new Map();
  for (const rm of sourceRooms) {
    if (!rm || !rm.id || rm.locked === true) continue;
    const key = String(rm.id).trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.set(key, {
      key,
      name: String(rm.name || rm.id),
      route: String(rm.route || ""),
    });
  }
  for (const item of things) {
    const rawRoom = String(item?.roomId || "inventory").trim();
    const key = rawRoom.toLowerCase();
    if (key && !seen.has(key)) {
      seen.set(key, { key, name: rawRoom, route: "" });
    }
  }
  return Array.from(seen.values());
}

function renderCardSafeLinks(props) {
  if (!props || typeof props !== "object") return "";
  const links = [];
  for (const field of ["website", "url"]) {
    if (isSafeHttpUrl(props[field])) {
      const href = String(props[field]).trim();
      links.push(`<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(href)}</a>`);
    }
  }
  if (isSafeMailto(props.email)) {
    const email = String(props.email).trim();
    links.push(`<a href="${escapeHtml(`mailto:${email}`)}">${escapeHtml(email)}</a>`);
  }
  return links.length ? `<p class="meta">${links.join(" &middot; ")}</p>` : "";
}

function normalizeDeploySurface(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return "";
  if (s === "web" || s === "web-only" || s === "web only") return "web";
  if (s === "game" || s === "game-only" || s === "game only") return "game";
  if (s === "hybrid" || s === "studio") return "hybrid";
  return "";
}

function resolveDeploySurface({ deploySurface = "", state = null, blueprint = null, worldTemplate = "", effectiveDesign = "" } = {}) {
  const explicit = normalizeDeploySurface(deploySurface);
  if (explicit) return explicit;
  const fromState = normalizeDeploySurface(state?.deploySurface);
  if (fromState) return fromState;
  const fromBp = normalizeDeploySurface(blueprint?.deploySurface);
  if (fromBp) return fromBp;
  if (isStandardWebPresentation(worldTemplate, state)) return "web";
  if (effectiveDesign === "corporate-wiki" || effectiveDesign === "docs-handbook") return "web";
  return "hybrid";
}

function appendDeferredScripts(html, scriptSrcs = []) {
  const tags = scriptSrcs
    .filter(Boolean)
    .map((src) => `<script src="${escapeHtml(src)}" defer></script>`)
    .join("\n  ");
  if (!tags) return html;
  if (/<\/body>/i.test(html)) {
    return html.replace(/<\/body>/i, `  ${tags}\n</body>`);
  }
  return `${html}\n${tags}`;
}

function renderGameOnlySurfaceHtml({ handle, slug, title, intro = "", updatedAt = "" }) {
  const siteParam = `@${handle}/${slug}`;
  const gameHref = `/?site=${encodeURIComponent(siteParam)}&mode=adventure&surface=game`;
  const cleanIntro = String(intro || "").trim();
  return `<!doctype html>
<html lang="en" data-surface="game">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="#0b0c15" />
  <title>${escapeHtml(title)} — Interactive Game</title>
  <style>
    :root { color-scheme: dark; font-family: system-ui, -apple-system, sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0b0c15; color: #f1f5f9; padding: 1.5rem; }
    .game-card { max-width: 34rem; width: 100%; background: #141824; border: 1px solid #2c3448; border-radius: 0.75rem; padding: 1.75rem; }
    h1 { margin: 0 0 0.5rem; font-size: 1.65rem; }
    p { margin: 0 0 1rem; color: #b7c2d6; line-height: 1.6; }
    .launch-btn { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; padding: 0.55rem 1.25rem; border-radius: 0.45rem; background: #3b82f6; color: #ffffff; font-weight: 700; text-decoration: none; }
    .meta { font-size: 0.85rem; color: #8c99b0; margin-top: 1.25rem; margin-bottom: 0; }
  </style>
</head>
<body>
  <main class="game-card">
    <h1>${escapeHtml(title)}</h1>
    ${cleanIntro ? `<p>${escapeHtml(cleanIntro)}</p>` : `<p>Standalone interactive adventure deployment.</p>`}
    <a class="launch-btn" href="${escapeHtml(gameHref)}">Launch Game</a>
    <p class="meta">Surface: game${updatedAt ? ` &middot; Updated ${escapeHtml(updatedAt)}` : ""}</p>
  </main>
</body>
</html>`;
}

function buildTalMetalContext({
  handle,
  slug,
  title,
  subtitle = "",
  intro = "",
  baseSitePath,
  things = [],
  allThings = [],
  filterRooms = [],
  roomNameByKey = new Map(),
  blueprint = null,
  record = null,
  revisions = [],
  siteVersion = 1,
  updatedAt = "",
  sponsorUrl = "",
  sponsorLabel = "Sponsor Hosting",
  isHome = false,
}) {
  const homeHref = baseSitePath;
  const pageHref = (item) =>
    `${baseSitePath}/p/${safeRecordPathSegment(recordSlugFor(item), item?.id || "record")}`;
  const siteParam = `@${handle}/${slug}`;
  const routesList = Array.isArray(blueprint?.routes) ? blueprint.routes : [];
  const routeLayoutByKey = new Map(
    routesList
      .filter((r) => r && r.id)
      .map((r) => [String(r.id).trim().toLowerCase(), { layout: r.layout || "", name: r.name || r.id, route: r.route || "" }]),
  );

  const sectionBuckets = new Map();
  for (const rm of filterRooms) {
    const key = String(rm.key || "").toLowerCase();
    if (!key) continue;
    sectionBuckets.set(key, { key, label: rm.name || key, route: rm.route || "", items: [] });
  }
  for (const item of things) {
    const rk = String(item?.roomId || "general").trim().toLowerCase();
    if (!sectionBuckets.has(rk)) {
      sectionBuckets.set(rk, {
        key: rk,
        label: roomNameByKey.get(rk) || item?.roomId || "Pages",
        route: "",
        items: [],
      });
    }
    sectionBuckets.get(rk).items.push({
      id: String(item.id || ""),
      slug: recordSlugFor(item),
      title: recordTitleFor(item),
      href: pageHref(item),
      ariaCurrent: !isHome && record?.id === item.id ? "page" : null,
    });
  }
  const sections = Array.from(sectionBuckets.values()).filter((g) => g.items.length > 0);

  const primary = [
    {
      label: "Home",
      href: homeHref,
      ariaCurrent: isHome ? "page" : null,
    },
    ...sections.slice(0, 6).map((g) => ({
      label: g.label,
      href: g.items[0]?.href || homeHref,
      ariaCurrent:
        !isHome && record && String(record.roomId || "").trim().toLowerCase() === g.key ? "page" : null,
    })),
  ];

  const target = isHome ? null : record;
  const targetRoomKey = target ? String(target.roomId || "").trim().toLowerCase() : "";
  const sectionMeta = targetRoomKey ? routeLayoutByKey.get(targetRoomKey) : null;
  const sectionName = target
    ? sectionMeta?.name || roomNameByKey.get(targetRoomKey) || (target.roomId ? String(target.roomId) : "")
    : "";

  const homeLead = isHome
    ? things.find((t) => {
        const s = recordSlugFor(t).toLowerCase();
        return s === "home" || s === "overview" || s === "welcome" || s === "index";
      }) || null
    : null;
  const rawBody = target
    ? String(target?.properties?.body || target?.properties?.summary || target?.description || "")
    : homeLead
      ? String(homeLead?.properties?.body || homeLead?.properties?.summary || homeLead?.description || "")
      : String(intro || "");
  const renderedMd = rawBody
    ? rewriteWikiHrefs(renderMarkdown(rawBody, allThings), baseSitePath, allThings)
    : `<p>${escapeHtml(String(intro || "Published documentation."))}</p>`;

  const tocRaw = (markdownToc(rawBody) || []).filter(
    (entry) => entry && entry.level >= 1 && entry.level <= 3,
  );
  const toc = tocRaw.map((entry) => ({
    level: Number(entry.level) || 2,
    text: String(entry.text || ""),
    anchor: String(entry.anchor || ""),
  }));

  const backlinksMap = computeBacklinks(allThings);
  const inbound = target ? backlinksMap.get(target.id) || [] : [];
  const backlinks = inbound.map((ref) => ({
    title: String(ref.title || ref.name || ref.id || "Page"),
    href: `${baseSitePath}/p/${safeRecordPathSegment(ref.slug || ref.id, ref.id)}`,
  }));

  const cards = things.map((item) => {
    const props = item?.properties && typeof item.properties === "object" ? item.properties : {};
    const prose = String(props.body || props.summary || props.notes || item?.description || "");
    const itemTitle = recordTitleFor(item);
    return {
      title: itemTitle,
      titleLower: itemTitle.toLowerCase(),
      roomId: String(item?.roomId || "").trim().toLowerCase(),
      href: pageHref(item),
      excerpt: prose ? markdownExcerpt(prose, 150) : "",
    };
  });

  const revList = Array.isArray(revisions) ? revisions : [];
  const formattedRevisions = revList
    .slice(-12)
    .map((rev, idx) => ({
      versionLabel: `v${String(rev?.version ?? idx + 1)}`,
      summary: String(rev?.summary || rev?.reason || "Updated revision"),
      timestamp: rev?.timestamp ? String(rev.timestamp) : "",
    }))
    .reverse();

  const currentRevNum = revList.length > 0
    ? Number(revList[revList.length - 1]?.version ?? revList.length)
    : Math.max(1, Number(siteVersion || 1));

  const cleanSponsor = isSafeHttpUrl(String(sponsorUrl || "").trim()) ? String(sponsorUrl).trim() : "";

  return {
    layoutName: sectionMeta?.layout || (isHome ? "landing" : "sidebar-toc"),
    context: {
      site: {
        title: String(title || "Documentation"),
        subtitle: String(subtitle || ""),
        footerNote: updatedAt ? `Updated ${updatedAt}` : "Public documentation",
        homeHref,
      },
      nav: {
        primary,
        sections,
      },
      page: {
        docTitle: isHome ? String(title || "Documentation") : `${recordTitleFor(target)} — ${title}`,
        title: isHome ? String(title || "Documentation") : recordTitleFor(target),
        sectionName,
        bodyHtml: renderedMd,
        versionLabel: `v${currentRevNum}`,
        updatedLabel: updatedAt ? `Updated ${updatedAt}` : "",
        showSearch: isHome || sections.length > 0,
        hasCards: isHome && cards.length > 0,
        cards,
        hasBacklinks: !isHome && backlinks.length > 0,
        backlinks,
        hasToc: toc.length > 0,
        toc,
        hasRevisions: !isHome && formattedRevisions.length > 0,
        revisionCount: formattedRevisions.length,
        revisions: formattedRevisions,
      },
      xfa: {
        signIn: `/?site=${encodeURIComponent(siteParam)}&mode=wizard`,
        edit: "",
        sponsor: cleanSponsor,
        sponsorLabel: sponsorLabel || "Sponsor Hosting",
      },
    },
  };
}

export function renderPublicSiteHtml({
  handle,
  displayName,
  slug,
  title,
  worldTemplate,
  state,
  updatedAt,
  hasTrailingSlash = false,
  sitemap = null,
  blueprint = null,
  specSource = "",
  design = "",
  deploySurface = "",
  template = "",
  customTemplateHtml = "",
  siteVersion = 1,
  sponsorUrl = "",
  sponsorLabel = "Sponsor Hosting",
}) {
  const lockedRoomIds = new Set(
    (Array.isArray(sitemap?.rooms) ? sitemap.rooms : [])
      .filter((rm) => rm?.locked === true && rm?.id)
      .map((rm) => String(rm.id).trim().toLowerCase()),
  );
  const rawThings = Array.isArray(state?.things) ? state.things : [];
  const things = rawThings.filter((item) => {
    if (!item || typeof item !== "object" || isCommentRecord(item)) return false;
    const pubVal = item.properties?.published ?? item.props?.published;
    if (pubVal === false) return false;
    if (pubVal === true) return true;
    const rk = String(item.roomId || "").trim().toLowerCase();
    if (rk && lockedRoomIds.has(rk)) return false;
    return true;
  });
  // Public SSR pages omit mutation activity logs so unpublished, locked-room, or deleted draft titles never leak.
  const log = [];
  const filterRooms = buildFilterRooms(sitemap, blueprint, things);
  const roomNameByKey = new Map(filterRooms.map((rm) => [rm.key, rm.name]));
  const encHandle = encodeURIComponent(handle);
  const encSlug = encodeURIComponent(slug);
  const siteParam = `@${handle}/${slug}`;
  const baseSitePath = `/u/${encHandle}/${encSlug}`;
  if (isStandardWebPresentation(worldTemplate, state)) {
    const { pages, services } = partitionStandardWebRecords(things);
    return renderStandardWebHomeHtml({
      title,
      subtitle: state?.subtitle || blueprint?.subtitle || "",
      intro: state?.intro || blueprint?.intro || "",
      baseSitePath,
      pages,
      services,
      heroImageUrl: state?.heroImageUrl || "",
      ctaLabel: state?.ctaLabel || "",
      ctaUrl: state?.ctaUrl || "",
      contactEmail: state?.contactEmail || "",
      themePreset: state?.themePreset || state?.design || "swiss-business",
      brandAccent: state?.brandAccent || "",
      copyrightName: state?.copyrightName || title,
      updatedAt,
      rootRelativeLinks: false,
    });
  }
  const effectiveDesign = resolveEffectiveSiteDesign(design, worldTemplate, state, blueprint);
  const effectiveSurface = resolveDeploySurface({
    deploySurface,
    state,
    blueprint,
    worldTemplate,
    effectiveDesign,
  });
  const effectiveTemplate = String(
    template || state?.template || blueprint?.template || "",
  ).trim();
  const effectiveCustomTemplate = String(
    customTemplateHtml || state?.customTemplateHtml || state?.templates?.page || "",
  ).trim();
  if (effectiveSurface === "game") {
    return renderGameOnlySurfaceHtml({
      handle,
      slug,
      title,
      intro: state?.intro || blueprint?.intro || "",
      updatedAt,
    });
  }
  const useTalMetal =
    Boolean(effectiveCustomTemplate) ||
    Boolean(effectiveTemplate) ||
    effectiveDesign === "corporate-wiki" ||
    effectiveDesign === "docs-handbook" ||
    (effectiveSurface === "web" && !isWikiOrVintageDesign(effectiveDesign));
  if (useTalMetal) {
    const talData = buildTalMetalContext({
      handle,
      slug,
      title,
      subtitle: state?.subtitle || blueprint?.subtitle || "",
      intro: state?.intro || blueprint?.intro || "",
      baseSitePath,
      things,
      allThings: things,
      filterRooms,
      roomNameByKey,
      blueprint,
      siteVersion,
      updatedAt,
      sponsorUrl,
      sponsorLabel,
      isHome: true,
    });
    const renderedHtml = renderSiteWithTalMetal({
      templateName: effectiveTemplate,
      customTemplateHtml: effectiveCustomTemplate,
      designKey: effectiveDesign,
      layoutName: talData.layoutName,
      context: talData.context,
    });
    return appendDeferredScripts(renderedHtml, ["/pub-audio.js", "/pub-wiki.js"]);
  }
  if (effectiveDesign && isWikiOrVintageDesign(effectiveDesign)) {
    return renderWikiDesignHomeHtml({
      design: effectiveDesign,
      title,
      subtitle: state?.subtitle || blueprint?.subtitle || "",
      intro: state?.intro || blueprint?.intro || "",
      baseSitePath,
      pages: things,
      rooms: Array.isArray(blueprint?.routes) ? blueprint.routes : [],
      revisions: [],
      spec: {
        allowAnonymousWrite: state?.allowAnonymousWrite,
        blueprint,
        lslSource: specSource || state?.lslSource || blueprint?.lslSource || "",
      },
      allowAnonymousWrite: state?.allowAnonymousWrite === true,
      updatedAt,
      deploySurface: effectiveSurface,
      rootRelativeLinks: false,
    });
  }
  const rootPrefix = hasTrailingSlash ? "../../../" : "../../";
  const templateSandboxHref = `${rootPrefix}?world=${encodeURIComponent(worldTemplate)}#world=${encodeURIComponent(worldTemplate)}`;
  const playAdventureHref = `/?site=${encodeURIComponent(siteParam)}&mode=adventure`;
  const openReaderHref = `/?site=${encodeURIComponent(siteParam)}&mode=browse`;
  const jsonHref = `?format=json`;
  const mcpHref = `${baseSitePath}/mcp`;
  const defaultMode = resolveDefaultSiteMode(blueprint, state);

  const introText = blueprint?.intro
    ? `<p class="meta header-intro">${escapeHtml(blueprint.intro)}</p>`
    : "";
  const consumerLinksHtml =
    defaultMode === "adventure"
      ? `<a href="${escapeHtml(playAdventureHref)}">Play in Game</a>
      <a href="${escapeHtml(openReaderHref)}">Open Interactive Reader App</a>`
      : `<a href="${escapeHtml(openReaderHref)}">Open Interactive Reader App</a>
      <a href="${escapeHtml(playAdventureHref)}">Play in Game</a>`;

  const headerHtml = `<header>
    <p class="meta">@${escapeHtml(handle)} (${escapeHtml(displayName)})</p>
    <h1>${escapeHtml(title)}</h1>
    ${introText}
    <nav class="actions" aria-label="Site actions">
      ${consumerLinksHtml}
    </nav>
  </header>`;

  const tabsHtml = `<div class="pub-tabs" role="group" aria-label="Filter records by room">
      <button type="button" class="pub-tab is-active" data-filter="all" data-room="all" aria-pressed="true">All (${things.length})</button>
      ${filterRooms
        .map(
          (rm) =>
            `<button type="button" class="pub-tab" data-filter="${escapeHtml(rm.key)}" data-room="${escapeHtml(rm.key)}" aria-pressed="false">${escapeHtml(rm.name)}${
              rm.route ? ` <code class="route-badge">${escapeHtml(rm.route)}</code>` : ""
            }</button>`,
        )
        .join("")}
    </div>`;

  const cardsHtml = things.length
    ? things
        .map((item) => {
          const recSlug = recordSlugFor(item);
          const articleHref = `${baseSitePath}/p/${safeRecordPathSegment(recSlug, item?.id || "record")}`;
          const roomKey = String(item?.roomId || "inventory").trim().toLowerCase();
          const roomLabel = roomNameByKey.get(roomKey) || String(item?.roomId || "inventory");
          const kindKey = String(item?.kind || "thing").trim().toLowerCase();
          const props = item?.properties && typeof item.properties === "object" ? item.properties : {};
          const rawProse = String(
            props.body || props.summary || props.notes || item?.description || "",
          );
          const excerpt = rawProse ? markdownExcerpt(rawProse, 160) : "";
          const fullPlainProse = rawProse ? markdownExcerpt(rawProse, 2000) : "";
          const searchBlob = [
            recordTitleFor(item),
            item?.kind,
            roomLabel,
            item?.description,
            fullPlainProse,
          ]
            .filter(Boolean)
            .join(" ");
          const isDraft = props.published === false;
          const safeLinksHtml = renderCardSafeLinks(props);

          return `<article class="card" data-room="${escapeHtml(roomKey)}" data-kind="${escapeHtml(kindKey)}" data-search="${escapeHtml(searchBlob)}">
  <h3><a href="${escapeHtml(articleHref)}">${escapeHtml(recordTitleFor(item))}</a></h3>
  <p class="meta"><span class="pub-pill">${escapeHtml(item?.kind || "thing")}</span> &middot; <span>${escapeHtml(roomLabel)}</span>${
            isDraft ? ' &middot; <span class="pub-pill pub-pill-draft">Draft</span>' : ""
          }</p>
  ${excerpt ? `<p class="excerpt">${escapeHtml(excerpt)}</p>` : ""}
  ${safeLinksHtml}
</article>`;
        })
        .join("\n")
    : `<p class="empty">No records published in this site yet.</p>`;

  const logHtml = log.length
    ? `<details class="pub-drawer pub-log-drawer">
      <summary>Activity Log (${log.length})</summary>
      <ul>${log
        .slice(-10)
        .map((entry) => `<li>${escapeHtml(entry)}</li>`)
        .join("")}</ul>
    </details>`
    : "";

  const mainHtml = `<section class="pub-controls" aria-label="Search and filter records">
      <label for="pub-search-input" class="sr-only">Search records</label>
      <input type="search" id="pub-search-input" name="q" placeholder="Search records..." autocomplete="off" />
      <p id="pub-search-status" class="sr-only" role="status" aria-live="polite"></p>
      ${tabsHtml}
    </section>
    <section aria-labelledby="site-records-heading">
      <h2 id="site-records-heading">Published Records (<span id="pub-records-count">${things.length}</span>)</h2>
      <div class="grid" id="pub-records-grid">
        ${cardsHtml}
      </div>
      <p id="pub-search-empty" class="empty" hidden>No matching records.</p>
    </section>
    ${logHtml}`;

  const devDrawerHtml = `<details class="pub-drawer pub-dev-drawer">
      <summary>Developer &amp; Machine Endpoints</summary>
      <p class="meta">Template: <code>${escapeHtml(worldTemplate)}</code> &middot; Current Room: <code>${escapeHtml(
        state?.currentRoom || "",
      )}</code> &middot; Updated: ${escapeHtml(updatedAt)}</p>
      <nav class="actions" aria-label="Developer and machine endpoints">
        <a href="${escapeHtml(templateSandboxHref)}">Open World in Adventure Sandbox</a>
        <a href="${escapeHtml(`${baseSitePath}/feed.xml`)}">RSS Feed</a>
        <a href="${escapeHtml(jsonHref)}">View JSON Snapshot</a>
        <a href="${escapeHtml(mcpHref)}">MCP Endpoint</a>
      </nav>
    </details>`;

  const safeSponsor = isSafeHttpUrl(String(sponsorUrl || "").trim())
    ? ` &middot; <a href="${escapeHtml(String(sponsorUrl).trim())}" target="_blank" rel="noopener noreferrer">${escapeHtml(
        sponsorLabel || "Sponsor Hosting",
      )}</a>`
    : "";

  const footerHtml = renderFooterDrawers({
    devDrawerHtml,
    footerNoteHtml: `<p>Published via Leisure Suit Laravel Edge &middot; MCP JSON-RPC 2.0: <code>${escapeHtml(mcpHref)}</code>${safeSponsor}</p>`,
  });

  return renderPageShell({
    pageTitle: `${title} — @${handle}`,
    baseSitePath,
    headerHtml,
    mainHtml,
    footerHtml,
  });
}

export function renderPublicArticleHtml({
  handle,
  displayName,
  slug,
  title,
  worldTemplate = "",
  state = null,
  blueprint = null,
  specSource = "",
  design = "",
  deploySurface = "",
  template = "",
  customTemplateHtml = "",
  siteVersion = 1,
  record,
  allThings,
  revisions = [],
  updatedAt,
  sponsorUrl = "",
  sponsorLabel = "Sponsor Hosting",
}) {
  const encHandle = encodeURIComponent(handle);
  const encSlug = encodeURIComponent(slug);
  const siteParam = `@${handle}/${slug}`;
  const baseSitePath = `/u/${encHandle}/${encSlug}`;
  const rawAllThings = Array.isArray(allThings) ? allThings : [];
  if (isStandardWebPresentation(worldTemplate, state)) {
    const { pages } = partitionStandardWebRecords(rawAllThings);
    return renderStandardWebPageHtml({
      title,
      baseSitePath,
      pages,
      page: record,
      contactEmail: state?.contactEmail || "",
      themePreset: state?.themePreset || state?.design || "swiss-business",
      brandAccent: state?.brandAccent || "",
      copyrightName: state?.copyrightName || title,
      updatedAt,
      rootRelativeLinks: false,
    });
  }
  const effectiveDesign = resolveEffectiveSiteDesign(design, worldTemplate, state, blueprint);
  const effectiveSurface = resolveDeploySurface({
    deploySurface,
    state,
    blueprint,
    worldTemplate,
    effectiveDesign,
  });
  const effectiveTemplate = String(
    template || state?.template || blueprint?.template || "",
  ).trim();
  const effectiveCustomTemplate = String(
    customTemplateHtml || state?.customTemplateHtml || state?.templates?.page || "",
  ).trim();
  if (effectiveSurface === "game") {
    return renderGameOnlySurfaceHtml({
      handle,
      slug,
      title,
      intro: state?.intro || blueprint?.intro || "",
      updatedAt,
    });
  }
  const visibleAllThings = rawAllThings.filter(
    (t) => t && t.properties?.published !== false && t.props?.published !== false,
  );
  const useTalMetal =
    Boolean(effectiveCustomTemplate) ||
    Boolean(effectiveTemplate) ||
    effectiveDesign === "corporate-wiki" ||
    effectiveDesign === "docs-handbook" ||
    (effectiveSurface === "web" && !isWikiOrVintageDesign(effectiveDesign));
  if (useTalMetal) {
    const publishedArticles = visibleAllThings.filter((item) => !isCommentRecord(item));
    const filterRooms = buildFilterRooms(null, blueprint, publishedArticles);
    const roomNameByKey = new Map(filterRooms.map((rm) => [rm.key, rm.name]));
    const talData = buildTalMetalContext({
      handle,
      slug,
      title,
      subtitle: state?.subtitle || blueprint?.subtitle || "",
      intro: state?.intro || blueprint?.intro || "",
      baseSitePath,
      things: publishedArticles,
      allThings: visibleAllThings,
      filterRooms,
      roomNameByKey,
      blueprint,
      record,
      revisions,
      siteVersion,
      updatedAt,
      sponsorUrl,
      sponsorLabel,
      isHome: false,
    });
    const renderedHtml = renderSiteWithTalMetal({
      templateName: effectiveTemplate,
      customTemplateHtml: effectiveCustomTemplate,
      designKey: effectiveDesign,
      layoutName: talData.layoutName,
      context: talData.context,
    });
    return appendDeferredScripts(renderedHtml, ["/pub-audio.js"]);
  }
  if (effectiveDesign && isWikiOrVintageDesign(effectiveDesign)) {
    const visibleWikiThings = visibleAllThings;
    return renderWikiDesignPageHtml({
      design: effectiveDesign,
      title,
      subtitle: state?.subtitle || blueprint?.subtitle || "",
      intro: state?.intro || blueprint?.intro || "",
      baseSitePath,
      pages: visibleWikiThings,
      rooms: Array.isArray(blueprint?.routes) ? blueprint.routes : [],
      page: record,
      revisions,
      spec: {
        allowAnonymousWrite: state?.allowAnonymousWrite,
        blueprint,
        lslSource: specSource || state?.lslSource || blueprint?.lslSource || "",
      },
      allowAnonymousWrite: state?.allowAnonymousWrite === true,
      updatedAt,
      deploySurface: effectiveSurface,
      rootRelativeLinks: false,
    });
  }
  const backlinksMap = computeBacklinks(visibleAllThings);
  const inbound = backlinksMap.get(record.id) || [];
  const rawBody = String(record?.properties?.body || record?.properties?.summary || record?.description || "");
  const renderedMd = rewriteWikiHrefs(renderMarkdown(rawBody, visibleAllThings), baseSitePath, visibleAllThings);
  const recTitle = recordTitleFor(record);
  const tocEntries = (markdownToc(rawBody) || []).filter(
    (entry) => entry && entry.level >= 1 && entry.level <= 3,
  );

  const tocHtml = tocEntries.length
    ? `<details class="pub-drawer article-toc">
      <summary>On This Page (${tocEntries.length})</summary>
      <nav aria-label="On this page">
        <ul class="toc-list">
          ${tocEntries
            .map(
              (entry) =>
                `<li class="toc-level-${Number(entry.level)}"><a href="#${escapeHtml(entry.anchor)}">${escapeHtml(entry.text)}</a></li>`,
            )
            .join("")}
        </ul>
      </nav>
    </details>`
    : "";

  const backlinksHtml = inbound.length
    ? `<ul>${inbound
        .map(
          (ref) =>
            `<li><a href="${escapeHtml(`${baseSitePath}/p/${safeRecordPathSegment(ref.slug || ref.id, ref.id)}`)}">${escapeHtml(
              ref.title || ref.name,
            )}</a></li>`,
        )
        .join("")}</ul>`
    : `<p class="meta">No backlinks yet.</p>`;

  const revisionsHtml = revisions.length
    ? `<details class="pub-drawer article-revisions">
      <summary>Revision History (${revisions.length})</summary>
      <ul>${revisions
        .slice(-10)
        .map(
          (rev, idx) =>
            `<li>Revision ${escapeHtml(String(rev?.version ?? idx + 1))}${
              rev?.timestamp ? ` &middot; ${escapeHtml(String(rev.timestamp))}` : ""
            }</li>`,
        )
        .join("")}</ul>
    </details>`
    : "";

  const headerHtml = `<header>
    <p class="meta"><a href="${escapeHtml(baseSitePath)}">&larr; ${escapeHtml(title)}</a> &middot; @${escapeHtml(handle)} (${escapeHtml(displayName)})</p>
    <h1>${escapeHtml(recTitle)}</h1>
    <p class="meta">Kind: <code>${escapeHtml(record.kind)}</code> &middot; Revisions: ${revisions.length} &middot; Updated: ${escapeHtml(updatedAt)}</p>
    <nav class="actions" aria-label="Article actions">
      <a href="${escapeHtml(`/?site=${encodeURIComponent(siteParam)}&mode=browse`)}">Open in Reader App</a>
      <a href="${escapeHtml(`/?site=${encodeURIComponent(siteParam)}&mode=adventure`)}">Play in Game</a>
    </nav>
  </header>`;

  const comments = collectCommentsForRecord(visibleAllThings, record);
  const commentsHtml = `<section id="article-comments" aria-labelledby="article-comments-heading">
      <h2 id="article-comments-heading">Comments (${comments.length})</h2>
      ${
        comments.length
          ? `<ul class="comments-list">${comments
              .map((c) => {
                const author = String(c.properties?.author || c.props?.author || "Reader").trim();
                const text = String(c.properties?.body || c.props?.body || c.description || "").trim();
                return `<li><strong>${escapeHtml(author)}</strong>: ${escapeHtml(text)}</li>`;
              })
              .join("")}</ul>`
          : `<p class="meta">No comments yet.</p>`
      }
    </section>`;

  const mainHtml = `${tocHtml}
    <article class="card prose article-prose">
      ${renderedMd || `<p>${escapeHtml(record.description || "Empty page.")}</p>`}
    </article>
    ${commentsHtml}
    <section aria-labelledby="article-backlinks-heading">
      <h2 id="article-backlinks-heading">Backlinks (${inbound.length})</h2>
      ${backlinksHtml}
    </section>
    ${revisionsHtml}`;

  const safeSponsor = isSafeHttpUrl(String(sponsorUrl || "").trim())
    ? ` &middot; <a href="${escapeHtml(String(sponsorUrl).trim())}" target="_blank" rel="noopener noreferrer">${escapeHtml(
        sponsorLabel || "Sponsor Hosting",
      )}</a>`
    : "";

  const footerHtml = renderFooterDrawers({
    footerNoteHtml: `<p>Leisure Suit Laravel Edge &middot; Article: <code>${escapeHtml(record.id)}</code>${safeSponsor}</p>`,
  });

  return renderPageShell({
    pageTitle: `${recTitle} — ${title}`,
    baseSitePath,
    headerHtml,
    mainHtml,
    footerHtml,
  });
}
