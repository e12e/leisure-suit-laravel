/**
 * Edge SSR HTML Renderer for /u/:handle/:slug and /u/:handle/:slug/p/:record-slug.
 * Defaults to interactive Browse/Wiki Reader view with one-click Adventure/Reader links,
 * safe Markdown, wikilinks, backlinks, revisions summary, and strict CSP (external /pub-audio.js).
 */

import { computeBacklinks, renderMarkdown } from "../../../../browser/web/modes/markdown.js";
import { escapeHtml } from "./security.js";

const BASE_CSS = `
  :root { color-scheme: dark; font-family: system-ui, -apple-system, sans-serif; }
  *, *::before, *::after { box-sizing: border-box; }
  body {
    margin: 0;
    padding: max(1rem, env(safe-area-inset-top, 0px)) max(1rem, env(safe-area-inset-right, 0px)) max(3rem, env(safe-area-inset-bottom, 0px)) max(1rem, env(safe-area-inset-left, 0px));
    background: #121018;
    color: #f2ece4;
    line-height: 1.55;
    overflow-wrap: break-word;
  }
  main, header, footer { max-width: 56rem; margin: 0 auto; }
  header { border-bottom: 1px solid #3c3148; padding-bottom: 1rem; margin-bottom: 1.5rem; }
  footer { border-top: 1px solid #3c3148; margin-top: 2rem; padding-top: 1rem; color: #cbbba8; font-size: 0.88rem; }
  h1, h2, h3 { text-wrap: balance; }
  p, li { text-wrap: pretty; }
  .meta { color: #cbbba8; font-size: 0.92rem; }
  .actions, .audio-bar { display: flex; gap: 0.55rem; flex-wrap: wrap; align-items: center; margin-top: 0.75rem; }
  .actions a { display: inline-flex; align-items: center; min-height: 44px; min-width: 44px; padding: 0.35rem 0.65rem; border: 1px solid #594b69; border-radius: 0.35rem; background: #1c1824; text-decoration: none; font-weight: 600; }
  .audio-bar { background: #1a1622; border: 1px solid #3c3148; border-radius: 0.45rem; padding: 0.55rem 0.75rem; margin-bottom: 1rem; }
  .audio-bar button, .audio-bar select { background: #262033; color: #f2ece4; border: 1px solid #594b69; border-radius: 0.35rem; padding: 0.45rem 0.7rem; font: inherit; min-height: 44px; min-width: 44px; cursor: pointer; max-width: 100%; }
  .audio-bar button:focus-visible, .audio-bar select:focus-visible, a:focus-visible { outline: 2px solid #f6b24d; outline-offset: 2px; }
  a { color: #f6b24d; overflow-wrap: anywhere; }
  .grid { display: grid; gap: 1rem; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); }
  .card { background: #1c1824; border: 1px solid #3c3148; border-radius: 0.5rem; padding: 1rem; min-width: 0; }
  .prose pre { background: #191522; padding: 0.75rem; border-radius: 0.35rem; overflow-x: auto; max-width: 100%; }
  .prose blockquote { border-left: 3px solid #f6b24d; margin: 0.6rem 0; padding-left: 0.85rem; color: #cbbba8; }
  code { background: #262033; padding: 0.1rem 0.35rem; border-radius: 0.25rem; overflow-wrap: anywhere; }
  .wikilink-missing { color: #f87171; text-decoration-style: dashed; }
  .skip-link { position: absolute; left: -9999px; }
  .skip-link:focus { position: static; display: inline-block; margin-bottom: 0.75rem; background: #f6b24d; color: #121018; padding: 0.35rem 0.7rem; border-radius: 0.3rem; font-weight: 700; }
  @media (pointer: coarse) { .audio-bar select { font-size: 1rem; } }
  @media (max-width: 600px) { .actions a { flex: 1 1 auto; justify-content: center; } .kbd-hint { display: none; } }
`;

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
    <button type="button" id="pub-voice-btn" accesskey="v">Voice <span class="kbd-hint">(Alt+V)</span></button>
    <button type="button" id="pub-install-btn" hidden>Install Site App</button>
    <span id="pub-audio-status" class="meta" role="status" aria-live="polite">Audio ready</span>
  </div>`;
}

function rewriteWikiHrefs(html, baseSitePath) {
  return html.replace(/href="#wiki\/([^"]+)"/g, (_m, slug) => `href="${baseSitePath}/p/${slug}"`);
}

function recordSlugFor(item) {
  return String(item?.properties?.slug || item?.id || "record");
}

function recordTitleFor(item) {
  return String(item?.properties?.title || item?.properties?.role || item?.name || item?.id || "Record");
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
}) {
  const things = Array.isArray(state?.things) ? state.things : [];
  const log = Array.isArray(state?.log) ? state.log : [];
  const rooms = Array.isArray(sitemap?.rooms) ? sitemap.rooms : [];
  const encHandle = encodeURIComponent(handle);
  const encSlug = encodeURIComponent(slug);
  const siteParam = `@${handle}/${slug}`;
  const baseSitePath = `/u/${encHandle}/${encSlug}`;
  const rootPrefix = hasTrailingSlash ? "../../../" : "../../";
  const templateSandboxHref = `${rootPrefix}?world=${encodeURIComponent(worldTemplate)}#world=${encodeURIComponent(worldTemplate)}`;
  const playAdventureHref = `/?site=${encodeURIComponent(siteParam)}&mode=adventure`;
  const openReaderHref = `/?site=${encodeURIComponent(siteParam)}&mode=browse`;
  const jsonHref = `?format=json`;
  const mcpHref = `${baseSitePath}/mcp`;

  const introText = blueprint?.intro ? `<p class="meta">${escapeHtml(blueprint.intro)}</p>` : "";
  const roomsHtml = rooms.length
    ? `<section aria-labelledby="site-rooms-heading"><h2 id="site-rooms-heading">Routes &amp; Rooms (${rooms.length})</h2><ul>${rooms
        .map(
          (rm) =>
            `<li><code>${escapeHtml(rm.route || "/")}</code> — <strong>${escapeHtml(
              rm.name || rm.id,
            )}</strong>${rm.description ? `: ${escapeHtml(rm.description)}` : ""}</li>`,
        )
        .join("")}</ul></section>`
    : "";

  const cardsHtml = things.length
    ? things
        .map((item) => {
          const recSlug = recordSlugFor(item);
          const articleHref = `${baseSitePath}/p/${encodeURIComponent(recSlug)}`;
          const rawBody = String(item?.properties?.body || item?.properties?.summary || "");
          const renderedMd = rawBody
            ? `<div class="prose">${rewriteWikiHrefs(renderMarkdown(rawBody, things), baseSitePath)}</div>`
            : "";
          const props =
            item?.properties && typeof item.properties === "object"
              ? Object.entries(item.properties)
                  .filter(([k]) => k !== "body" && k !== "summary")
                  .map(
                    ([k, v]) =>
                      `<li><strong>${escapeHtml(k)}:</strong> ${escapeHtml(
                        typeof v === "object" ? JSON.stringify(v) : v,
                      )}</li>`,
                  )
                  .join("")
              : "";
          return `<article class="card">
  <h3><a href="${escapeHtml(articleHref)}">${escapeHtml(recordTitleFor(item))}</a></h3>
  <p class="meta">Kind: <code>${escapeHtml(item?.kind || "thing")}</code> | Room: <code>${escapeHtml(
            item?.roomId || "inventory",
          )}</code></p>
  ${item?.description ? `<p>${escapeHtml(item.description)}</p>` : ""}
  ${renderedMd}
  ${props ? `<ul>${props}</ul>` : ""}
</article>`;
        })
        .join("\n")
    : `<p class="empty">No records published in this site yet.</p>`;

  const logHtml = log.length
    ? `<section aria-labelledby="site-log-heading"><h2 id="site-log-heading">Activity Log</h2><ul>${log
        .slice(-10)
        .map((entry) => `<li>${escapeHtml(entry)}</li>`)
        .join("")}</ul></section>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="#0b0c15" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <title>${escapeHtml(title)} — @${escapeHtml(handle)}</title>
  <link rel="manifest" href="${escapeHtml(`${baseSitePath}/manifest.webmanifest`)}" />
  <link rel="icon" href="/assets/pwa-icon.svg" type="image/svg+xml" />
  <link rel="apple-touch-icon" href="/assets/pwa-icon-192.png" />
  <link rel="mcp" href="${escapeHtml(mcpHref)}" />
  <style>${BASE_CSS}</style>
</head>
<body>
  <a href="#site-main" class="skip-link">Skip to main content</a>
  ${renderAudioBar()}
  <header>
    <p class="meta">@${escapeHtml(handle)} (${escapeHtml(displayName)}) &middot; ${escapeHtml(baseSitePath)}</p>
    <h1>${escapeHtml(title)}</h1>
    ${introText}
    <p class="meta">Template: <code>${escapeHtml(worldTemplate)}</code> &middot; Current Room: <code>${escapeHtml(
      state?.currentRoom || "",
    )}</code> &middot; Updated: ${escapeHtml(updatedAt)}</p>
    <nav class="actions" aria-label="Site actions and machine endpoints">
      <a href="${escapeHtml(openReaderHref)}">Open Interactive Reader App</a>
      <a href="${escapeHtml(playAdventureHref)}">Play in Adventure</a>
      <a href="${escapeHtml(templateSandboxHref)}">Open World in Adventure Sandbox</a>
      <a href="${escapeHtml(jsonHref)}">View JSON Snapshot</a>
      <a href="${escapeHtml(mcpHref)}">MCP Endpoint</a>
    </nav>
  </header>
  <main id="site-main" tabindex="-1">
    ${roomsHtml}
    <section aria-labelledby="site-records-heading">
      <h2 id="site-records-heading">Published Records (${things.length})</h2>
      <div class="grid" id="pub-records-grid">
        ${cardsHtml}
      </div>
    </section>
    ${logHtml}
  </main>
  <footer>
    <p>Published via Leisure Suit Laravel Edge &middot; MCP JSON-RPC 2.0: <code>${escapeHtml(mcpHref)}</code></p>
  </footer>
  <script src="/pub-audio.js" defer></script>
</body>
</html>`;
}

export function renderPublicArticleHtml({
  handle,
  displayName,
  slug,
  title,
  record,
  allThings,
  revisions = [],
  updatedAt,
}) {
  const encHandle = encodeURIComponent(handle);
  const encSlug = encodeURIComponent(slug);
  const siteParam = `@${handle}/${slug}`;
  const baseSitePath = `/u/${encHandle}/${encSlug}`;
  const backlinksMap = computeBacklinks(allThings);
  const inbound = backlinksMap.get(record.id) || [];
  const rawBody = String(record?.properties?.body || record?.properties?.summary || record?.description || "");
  const renderedMd = rewriteWikiHrefs(renderMarkdown(rawBody, allThings), baseSitePath);
  const recTitle = recordTitleFor(record);

  const backlinksHtml = inbound.length
    ? `<ul>${inbound
        .map(
          (ref) =>
            `<li><a href="${escapeHtml(`${baseSitePath}/p/${encodeURIComponent(ref.slug || ref.id)}`)}">${escapeHtml(
              ref.title || ref.name,
            )}</a></li>`,
        )
        .join("")}</ul>`
    : `<p class="meta">No backlinks yet.</p>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="#0b0c15" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <title>${escapeHtml(recTitle)} — ${escapeHtml(title)}</title>
  <link rel="manifest" href="${escapeHtml(`${baseSitePath}/manifest.webmanifest`)}" />
  <link rel="icon" href="/assets/pwa-icon.svg" type="image/svg+xml" />
  <link rel="apple-touch-icon" href="/assets/pwa-icon-192.png" />
  <link rel="mcp" href="${escapeHtml(`${baseSitePath}/mcp`)}" />
  <style>${BASE_CSS}</style>
</head>
<body>
  <a href="#site-main" class="skip-link">Skip to main content</a>
  ${renderAudioBar()}
  <header>
    <p class="meta"><a href="${escapeHtml(baseSitePath)}">&larr; ${escapeHtml(title)}</a> &middot; @${escapeHtml(handle)} (${escapeHtml(displayName)})</p>
    <h1>${escapeHtml(recTitle)}</h1>
    <p class="meta">Kind: <code>${escapeHtml(record.kind)}</code> &middot; Slug: <code>${escapeHtml(
      recordSlugFor(record),
    )}</code> &middot; Revisions: ${revisions.length} &middot; Updated: ${escapeHtml(updatedAt)}</p>
    <nav class="actions" aria-label="Article actions">
      <a href="${escapeHtml(`/?site=${encodeURIComponent(siteParam)}&mode=browse`)}">Open in Reader App</a>
      <a href="${escapeHtml(`/?site=${encodeURIComponent(siteParam)}&mode=adventure`)}">Play in Adventure</a>
    </nav>
  </header>
  <main id="site-main" tabindex="-1">
    <article class="card prose">
      ${renderedMd || `<p>${escapeHtml(record.description || "Empty page.")}</p>`}
    </article>
    <section aria-labelledby="article-backlinks-heading">
      <h2 id="article-backlinks-heading">Backlinks (${inbound.length})</h2>
      ${backlinksHtml}
    </section>
  </main>
  <footer>
    <p>Leisure Suit Laravel Edge &middot; Article: <code>${escapeHtml(record.id)}</code></p>
  </footer>
  <script src="/pub-audio.js" defer></script>
</body>
</html>`;
}
