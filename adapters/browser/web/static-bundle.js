/**
 * Pure Browser / Cloudflare Worker Shared Static Site Bundle Compiler.
 * Emits strictly relative (./...) HTML, PWA manifest, Service Worker, sanitized snapshot,
 * LSL source, generated binary assets, optional SHA-pinned GitHub Actions workflows,
 * and synchronous stored ZIP bytes for zero-key offline archive export.
 */

import { isSafeHttpUrl } from "./modes/helpers.js";
import {
  computeBacklinks,
  escapeHtml,
  fallbackMarkdownExcerpt,
  fallbackMarkdownToc,
  normalizeLookupKey,
  renderMarkdown,
} from "./modes/markdown.js";

const DEFAULT_PWA_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="Static LSL Site">
  <rect width="512" height="512" rx="88" fill="#0b0c15"/>
  <rect x="28" y="28" width="456" height="456" rx="68" fill="#151828" stroke="#ffbe55" stroke-width="18"/>
  <rect x="68" y="88" width="376" height="232" rx="22" fill="#0e101c" stroke="#7dd3fc" stroke-width="12"/>
  <text x="256" y="232" text-anchor="middle" font-family="ui-monospace, Menlo, Consolas, monospace" font-weight="700" font-size="112" fill="#ffbe55">LSL</text>
  <rect x="116" y="360" width="280" height="56" rx="16" fill="#ffbe55"/>
  <text x="256" y="399" text-anchor="middle" font-family="ui-monospace, Menlo, Consolas, monospace" font-weight="700" font-size="34" fill="#1b1206">STATIC</text>
</svg>
`;

const SECRET_KEY_RE =
  /(?:user_secrets|api[_-]?key|secret|token|password|passphrase|credential|private[_-]?key|githubToken|cloudflareToken|neocitiesKey|BYOK_MASTER_KEY)/i;

const TRANSIENT_SESSION_FLAG_KEYS = new Set([
  "session-user-id",
  "session-handle",
  "session-role",
  "session-auth-enforced",
]);

const SECRET_SCRUB_PATTERNS = [
  [new RegExp("\\bBearer\\s+[A-Za-z0-9._\\-+/=]{8,}", "gi"), "Bearer [REDACTED]"],
  [new RegExp("\\bBasic\\s+[A-Za-z0-9._\\-+/=]{8,}", "gi"), "Basic [REDACTED]"],
  [new RegExp("x-goog-api-key\\s*[:=]\\s*[^\\s,;\"']+", "gi"), "x-goog-api-key=[REDACTED]"],
  [
    /(?:ghp_[A-Za-z0-9_]{12,}|gho_[A-Za-z0-9_]{12,}|ghu_[A-Za-z0-9_]{12,}|ghs_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|AIza[0-9A-Za-z_-]{16,}|sk-(?:proj-)?[A-Za-z0-9_-]{16,}|BYOK_MASTER_KEY)/g,
    "[REDACTED]",
  ],
];

const HOST_PATH_REGEX = new RegExp("(?:^|[\\s\"'=:(])(?:/Users|/home)/[^\\s\"'<>)]+", "g");

function sanitizeUntrustedMarkup(text) {
  return String(text ?? "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<\/?[a-z][^>\n]*>/gi, (tag) =>
      tag
        .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
        .replace(/javascript\s*:/gi, ""),
    );
}

function scrubHostAndSecrets(text, knownSecrets = []) {
  let out = String(text ?? "");
  for (const s of knownSecrets) {
    if (typeof s === "string" && s.trim().length >= 6) {
      const trimmed = s.trim();
      out = out.split(trimmed).join("[REDACTED]");
      try {
        const encoded = encodeURIComponent(trimmed);
        if (encoded && encoded !== trimmed) {
          out = out.split(encoded).join("[REDACTED]");
        }
      } catch {
        // Ignore encoding edge cases
      }
    }
  }
  for (const [re, replacement] of SECRET_SCRUB_PATTERNS) {
    out = out.replace(re, replacement);
  }
  out = out.replace(HOST_PATH_REGEX, (m) => {
    const lead = m.startsWith("/") ? "" : m[0];
    return `${lead}[HOST_PATH]`;
  });
  return out;
}

function sanitizeSnapshotValue(val, knownSecrets = [], depth = 0, parentKey = "") {
  if (depth > 24 || val === null || val === undefined) return val;
  if (typeof val === "string") return scrubHostAndSecrets(val, knownSecrets);
  if (typeof val === "number" || typeof val === "boolean") return val;
  if (Array.isArray(val)) {
    return val.map((item) => sanitizeSnapshotValue(item, knownSecrets, depth + 1, parentKey));
  }
  if (typeof val === "object") {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
      if (SECRET_KEY_RE.test(k)) continue;
      if (parentKey === "flags" && TRANSIENT_SESSION_FLAG_KEYS.has(k)) continue;
      out[k] = sanitizeSnapshotValue(v, knownSecrets, depth + 1, k);
    }
    return out;
  }
  return null;
}

function collectKnownSecrets(options) {
  const secrets = [];
  if (!options || typeof options !== "object") return secrets;
  for (const [k, v] of Object.entries(options)) {
    if (SECRET_KEY_RE.test(k) && typeof v === "string" && v.trim().length >= 6) {
      secrets.push(v.trim());
    }
  }
  return secrets;
}

function extensionForMime(mimeType) {
  const m = String(mimeType || "").toLowerCase();
  if (m === "image/png") return "png";
  if (m === "image/webp") return "webp";
  if (m === "image/jpeg" || m === "image/jpg") return "jpg";
  if (m === "image/svg+xml") return "svg";
  return "bin";
}

function sanitizeAssetSegment(rawId, fallback = "asset") {
  const clean = String(rawId || "")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, "-")
    .replace(/^\.+|\.+$/g, "")
    .replace(/^-+|-+$/g, "");
  return clean || fallback;
}

function sanitizeCfProjectName(raw) {
  const clean = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return clean || "lsl-site";
}

function toUint8Array(raw) {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  return new TextEncoder().encode(String(raw ?? ""));
}

function baseCssText() {
  return `
    :root {
      color-scheme: light dark;
      --bg: #f8f7f3;
      --surface: #ffffff;
      --inset: #f1efe9;
      --border: #d8d4c8;
      --text: #1b1e23;
      --muted: #525866;
      --accent: #0f766e;
      --link: #1456b8;
      --redlink: #b91c1c;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0d111a;
        --surface: #151b28;
        --inset: #090c14;
        --border: #2a3449;
        --text: #eef2ff;
        --muted: #9aa7c2;
        --accent: #ffbe55;
        --link: #7dd3fc;
        --redlink: #fca5a5;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.65;
    }
    .wrap {
      max-inline-size: 72ch;
      margin: 0 auto;
      padding: 1.25rem 1rem 3rem;
    }
    header {
      border-bottom: 2px solid var(--border);
      padding-bottom: 0.9rem;
      margin-bottom: 1.25rem;
    }
    h1, h2, h3 {
      font-family: Georgia, "Iowan Old Style", "Palatino Linotype", serif;
      color: var(--text);
      line-height: 1.25;
    }
    a { color: var(--link); }
    .subtitle { color: var(--muted); margin-top: 0.25rem; }
    .card-grid { display: grid; gap: 0.9rem; }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-inline-start: 3px solid var(--link);
      border-radius: 6px;
      padding: 0.9rem 1rem;
    }
    .card h2 { margin: 0 0 0.35rem; font-size: 1.15rem; }
    .card p { margin: 0.25rem 0 0; color: var(--muted); }
    .prose { max-inline-size: 68ch; }
    .prose pre {
      background: var(--inset);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 0.75rem;
      overflow-x: auto;
    }
    .prose blockquote {
      border-left: 3px solid var(--accent);
      margin: 0.75rem 0;
      padding-left: 0.9rem;
      color: var(--muted);
    }
    .toc, .backlinks {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 0.85rem 1rem;
      margin: 1rem 0;
    }
    .nav-back {
      display: inline-flex;
      align-items: center;
      min-block-size: 44px;
      margin-bottom: 0.5rem;
    }
    .room-plate {
      display: block;
      max-inline-size: 100%;
      border-radius: 6px;
      border: 1px solid var(--border);
      margin: 0.75rem 0;
    }
    .wikilink-missing { color: var(--redlink); text-decoration: underline dashed var(--redlink); }
    .static-footer {
      margin-top: 2rem;
      padding-top: 0.85rem;
      border-top: 1px solid var(--border);
      color: var(--muted);
      font-size: 0.9rem;
    }
  `.trim();
}

function rewriteWikiAnchorsForSubpage(html, slugByTargetKey) {
  let out = String(html || "").replace(
    /href="#wiki\/([^"]+)"/gi,
    (_m, rawTarget) => {
      const key = normalizeLookupKey(rawTarget);
      const resolvedSlug = slugByTargetKey.get(key) || key || "index";
      return `href="./${escapeHtml(resolvedSlug)}.html"`;
    },
  );
  out = out.replace(/href="#create\/([^"]*)"/gi, (_m, targetKey) => {
    const clean = normalizeLookupKey(targetKey);
    return `href="../index.html#missing-${escapeHtml(clean || "page")}"`;
  });
  return out;
}

function buildGithubPagesWorkflowYaml() {
  return `name: Deploy Static LSL Site

on:
  push:
    branches: [main, gh-pages]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: pages
  cancel-in-progress: false

jobs:
  deploy:
    environment:
      name: github-pages
      url: \${{ steps.deployment.outputs.page_url }}
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803
      - uses: actions/configure-pages@983d7736d9b0ae728b81ab479565c72886d7745b
      - uses: actions/upload-pages-artifact@56afc609e74202658d3ffba0e8f6dda462b719fa
        with:
          path: .
      - id: deployment
        uses: actions/deploy-pages@d6db90164ac5ed86f2b6aed7e0febac5b3c0c03e
`;
}

function buildCloudflareWorkflowYaml(projectName) {
  const safeName = sanitizeCfProjectName(projectName);
  return `name: Deploy Static LSL Site to Cloudflare Pages

on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read

jobs:
  deploy-cloudflare:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803
      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020
        with:
          node-version: '24'
      - name: Deploy to Cloudflare Pages
        env:
          CLOUDFLARE_API_TOKEN: \${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: \${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
        run: npx --yes wrangler@4 pages deploy . --project-name=${safeName}
`;
}

export function compileStaticBundle(options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const knownSecrets = collectKnownSecrets(opts);
  const excerptFn =
    typeof opts.markdownExcerpt === "function" ? opts.markdownExcerpt : fallbackMarkdownExcerpt;
  const tocFn = typeof opts.markdownToc === "function" ? opts.markdownToc : fallbackMarkdownToc;

  const scene = opts.scene && typeof opts.scene === "object" ? opts.scene : {};
  const blueprint = opts.blueprint && typeof opts.blueprint === "object" ? opts.blueprint : {};
  const rawSnapshot =
    opts.snapshot && typeof opts.snapshot === "object"
      ? opts.snapshot
      : opts.state && typeof opts.state === "object"
        ? opts.state
        : {};

  const title = scrubHostAndSecrets(
    String(opts.title || opts.siteTitle || scene.title || blueprint.title || rawSnapshot.title || "LSL Static Site"),
    knownSecrets,
  );
  const subtitle = scrubHostAndSecrets(
    String(opts.subtitle || scene.subtitle || blueprint.subtitle || ""),
    knownSecrets,
  );
  const intro = scrubHostAndSecrets(
    String(opts.intro || scene.intro || blueprint.intro || ""),
    knownSecrets,
  );

  const rawSponsorCandidate = scrubHostAndSecrets(
    String(opts.sponsorUrl || rawSnapshot.sponsorUrl || "").trim().slice(0, 512),
    knownSecrets,
  );
  const safeSponsorUrl = isSafeHttpUrl(rawSponsorCandidate) ? rawSponsorCandidate : "";
  const staticFooterHtml = safeSponsorUrl
    ? `\n    <footer class="static-footer"><a href="${escapeHtml(safeSponsorUrl)}" target="_blank" rel="noopener noreferrer">Support This Project</a></footer>`
    : "";

  const files = {};

  // 1. Emit PWA icon + generated R2 assets
  files["assets/pwa-icon.svg"] = DEFAULT_PWA_ICON_SVG;

  const assetPathById = new Map();
  const assetPathBySafeId = new Map();
  const generatedAssets = Array.isArray(opts.generatedAssets) ? opts.generatedAssets : [];
  for (const asset of generatedAssets) {
    if (!asset || typeof asset !== "object") continue;
    const rawId = String(asset.id || "").trim();
    if (!rawId) continue;
    const safeId = sanitizeAssetSegment(rawId);
    const ext = extensionForMime(asset.mimeType);
    const prefix = safeId.startsWith("generated-") ? "" : "generated-";
    const baseRelPath = `assets/${prefix}${safeId}.${ext}`;
    let relPath = baseRelPath;
    let assetSuffix = 2;
    while (Object.hasOwn(files, relPath)) {
      relPath = `assets/${prefix}${safeId}-${assetSuffix}.${ext}`;
      assetSuffix += 1;
    }
    files[relPath] = toUint8Array(asset.bytes || new Uint8Array(0));
    if (!assetPathById.has(rawId)) {
      assetPathById.set(rawId, relPath);
    }
    if (!assetPathBySafeId.has(safeId)) {
      assetPathBySafeId.set(safeId, relPath);
    }
  }

  const publicOnly = Boolean(opts.publicOnly);
  const sitemap = opts.sitemap && typeof opts.sitemap === "object" ? opts.sitemap : null;
  const lockedRoomIds = new Set(
    (Array.isArray(sitemap?.rooms) ? sitemap.rooms : [])
      .filter((r) => r?.locked === true && r?.id)
      .map((r) => String(r.id)),
  );
  const isPublicBundleItem = (item) => {
    if (!item || typeof item !== "object") return false;
    if (!publicOnly) return true;
    const pubVal = item.properties?.published ?? item.props?.published;
    if (pubVal === false) return false;
    if (pubVal === true) return true;
    if (item.roomId && lockedRoomIds.has(String(item.roomId))) return false;
    return true;
  };

  // 2. Collect content records and assign unique slugs
  const rawRecords = Array.isArray(scene.allThings)
    ? scene.allThings
    : Array.isArray(rawSnapshot.things)
      ? rawSnapshot.things
      : Array.isArray(scene.things)
        ? scene.things
        : [];

  const contentRecords = rawRecords.filter(
    (item) =>
      isPublicBundleItem(item) &&
      (item.isContent === true ||
        (typeof item.properties?.body === "string" && item.properties.body.length > 0) ||
        (typeof item.properties?.summary === "string" && item.properties.summary.length > 0)),
  );

  const seenSlugs = new Set();
  const usedSafeIds = new Set();
  const pageEntries = [];
  const safeRecords = [];
  const entryById = new Map();
  const slugByTargetKey = new Map();

  const cleanSlugCandidate = (val) => {
    if (val === undefined || val === null) return "";
    const raw = String(val);
    if (!raw.trim()) return "";
    const scrubbed = scrubHostAndSecrets(raw, knownSecrets);
    if (scrubbed !== raw) return "";
    return normalizeLookupKey(scrubbed);
  };

  for (let recIdx = 0; recIdx < contentRecords.length; recIdx += 1) {
    const rec = contentRecords[recIdx];
    const rawRecId = String(rec.id || "");
    const scrubbedRecId = scrubHostAndSecrets(rawRecId, knownSecrets);
    const idHasSecret = rawRecId && scrubbedRecId !== rawRecId;

    const baseSlug =
      cleanSlugCandidate(rec.properties?.slug) ||
      cleanSlugCandidate(rec.slug) ||
      cleanSlugCandidate(rec.properties?.title) ||
      cleanSlugCandidate(rec.name) ||
      (idHasSecret ? "" : cleanSlugCandidate(rawRecId)) ||
      `page-${recIdx + 1}`;
    let slug = baseSlug;
    let suffix = 2;
    while (seenSlugs.has(slug)) {
      slug = `${baseSlug}-${suffix}`;
      suffix += 1;
    }
    seenSlugs.add(slug);

    const recTitle = sanitizeUntrustedMarkup(
      scrubHostAndSecrets(
        String(rec.properties?.title || rec.name || (idHasSecret ? slug : rawRecId) || slug),
        knownSecrets,
      ),
    );
    const recBody = sanitizeUntrustedMarkup(
      scrubHostAndSecrets(
        String(rec.properties?.body || rec.properties?.summary || rec.description || ""),
        knownSecrets,
      ),
    );

    let safeId = !idHasSecret && rawRecId ? rawRecId : slug;
    let safeIdSuffix = 2;
    while (usedSafeIds.has(safeId)) {
      safeId = `${slug}-${safeIdSuffix}`;
      safeIdSuffix += 1;
    }
    usedSafeIds.add(safeId);

    const safeProps =
      rec.properties && typeof rec.properties === "object"
        ? sanitizeSnapshotValue(rec.properties, knownSecrets)
        : {};
    const safeSlugProp = slug;
    const safeRec = {
      id: safeId,
      slug: safeSlugProp,
      name: recTitle,
      kind: rec.kind ? scrubHostAndSecrets(String(rec.kind), knownSecrets) : "",
      description: scrubHostAndSecrets(String(rec.description || ""), knownSecrets),
      properties: {
        ...safeProps,
        title: recTitle,
        slug: safeSlugProp,
        body: recBody,
      },
    };

    const entry = { rec, safeId, slug, title: recTitle, body: recBody };
    pageEntries.push(entry);
    safeRecords.push(safeRec);
    entryById.set(safeId, entry);

    for (const candidate of [
      idHasSecret ? "" : rawRecId,
      cleanSlugCandidate(rec.slug) ? String(rec.slug) : "",
      safeRec.properties.slug,
      safeRec.properties.title,
      safeRec.name,
      slug,
    ]) {
      const k = normalizeLookupKey(candidate);
      if (k && !slugByTargetKey.has(k)) {
        slugByTargetKey.set(k, slug);
      }
    }
  }

  for (const entry of pageEntries) {
    const slugKey = normalizeLookupKey(entry.slug);
    if (slugKey) {
      slugByTargetKey.set(slugKey, entry.slug);
    }
    slugByTargetKey.set(entry.slug, entry.slug);
  }

  const backlinksMap = computeBacklinks(safeRecords);
  const css = baseCssText();

  // 3. Emit p/<slug>.html pages
  for (const entry of pageEntries) {
    const rawHtml = renderMarkdown(entry.body, safeRecords);
    const bodyHtml = rewriteWikiAnchorsForSubpage(rawHtml, slugByTargetKey);
    const tocItems = tocFn(entry.body);
    const tocHtml =
      Array.isArray(tocItems) && tocItems.length > 0
        ? `<nav class="toc" aria-label="On This Page"><h2>On This Page</h2><ul>${tocItems
            .map((item) => {
              const lvl = Array.isArray(item) ? item[0] : item.level;
              const txt = Array.isArray(item) ? item[1] : item.text;
              const anchor = Array.isArray(item) ? item[2] : item.anchor;
              return `<li class="toc-l${Number(lvl) || 2}"><a href="#${escapeHtml(anchor)}">${escapeHtml(txt)}</a></li>`;
            })
            .join("")}</ul></nav>`
        : "";

    const blList = backlinksMap.get(entry.safeId) || [];
    const backlinksHtml =
      blList.length > 0
        ? `<section class="backlinks" aria-label="Backlinks"><h2>Backlinks (${blList.length})</h2><ul>${blList
            .map((b) => {
              const srcEntry = entryById.get(b.id);
              const targetSlug =
                srcEntry?.slug ||
                slugByTargetKey.get(normalizeLookupKey(b.slug || b.id)) ||
                normalizeLookupKey(b.slug || b.id);
              const displayTitle = srcEntry
                ? srcEntry.title
                : sanitizeUntrustedMarkup(
                    scrubHostAndSecrets(String(b.title || b.name || ""), knownSecrets),
                  );
              return `<li><a href="./${escapeHtml(targetSlug)}.html">${escapeHtml(displayTitle)}</a></li>`;
            })
            .join("")}</ul></section>`
        : "";

    const scrubbedKind = entry.rec.kind
      ? scrubHostAndSecrets(String(entry.rec.kind), knownSecrets)
      : "";
    const fallbackDesc = scrubHostAndSecrets(String(entry.rec.description || ""), knownSecrets);

    const pageHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(entry.title)} — ${escapeHtml(title)}</title>
  <link rel="manifest" href="../manifest.webmanifest">
  <link rel="icon" href="../assets/pwa-icon.svg" type="image/svg+xml">
  <style>${css}</style>
</head>
<body>
  <div class="wrap">
    <a class="nav-back" href="../index.html">&larr; Back to ${escapeHtml(title)}</a>
    <header>
      <h1>${escapeHtml(entry.title)}</h1>
      ${scrubbedKind ? `<p class="subtitle">${escapeHtml(scrubbedKind)}</p>` : ""}
    </header>
    ${tocHtml}
    <article class="prose">${bodyHtml || `<p>${escapeHtml(fallbackDesc)}</p>`}</article>
    ${backlinksHtml}${staticFooterHtml}
  </div>
</body>
</html>
`;
    files[`p/${entry.slug}.html`] = pageHtml;
  }

  // 4. Emit index.html
  const roomBackdrop = typeof scene.room?.backdrop === "string" ? scene.room.backdrop.trim() : "";
  let backdropImgHtml = "";
  if (roomBackdrop.startsWith("asset:")) {
    const rawId = roomBackdrop.slice("asset:".length);
    const assetRel = assetPathById.get(rawId) || assetPathBySafeId.get(sanitizeAssetSegment(rawId));
    if (assetRel) {
      const roomAlt = scrubHostAndSecrets(String(scene.room?.name || title), knownSecrets);
      backdropImgHtml = `<img class="room-plate" src="./${escapeHtml(assetRel)}" alt="${escapeHtml(roomAlt)}">`;
    }
  }

  const cardsHtml =
    pageEntries.length > 0
      ? pageEntries
          .map((entry) => {
            const excerpt = scrubHostAndSecrets(excerptFn(entry.body, 160), knownSecrets);
            return `<article class="card">
        <h2><a href="./p/${escapeHtml(entry.slug)}.html">${escapeHtml(entry.title)}</a></h2>
        ${excerpt ? `<p>${escapeHtml(excerpt)}</p>` : ""}
      </article>`;
          })
          .join("\n")
      : `<p class="subtitle">No content pages in this world yet.</p>`;

  const indexHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
  <link rel="manifest" href="./manifest.webmanifest">
  <link rel="icon" href="./assets/pwa-icon.svg" type="image/svg+xml">
  <style>${css}</style>
</head>
<body>
  <div class="wrap">
    <header>
      <h1>${escapeHtml(title)}</h1>
      ${subtitle ? `<p class="subtitle">${escapeHtml(subtitle)}</p>` : ""}
      ${intro ? `<p>${escapeHtml(intro)}</p>` : ""}
    </header>
    ${backdropImgHtml}
    <main class="card-grid">
      ${cardsHtml}
    </main>${staticFooterHtml}
  </div>
</body>
</html>
`;
  files["index.html"] = indexHtml;

  // 5. Emit manifest.webmanifest
  const manifestObj = {
    id: "./",
    name: title,
    short_name: title.slice(0, 12) || "LSL",
    description: subtitle || intro || "Portable #lang lsl static archive.",
    start_url: "./",
    scope: "./",
    display: "standalone",
    background_color: "#0d111a",
    theme_color: "#0d111a",
    icons: [
      {
        src: "./assets/pwa-icon.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any",
      },
    ],
  };
  files["manifest.webmanifest"] = `${JSON.stringify(manifestObj, null, 2)}\n`;

  // 6. Emit sanitized snapshot.json and optional world.lsl
  let snapshotForOutput = rawSnapshot;
  if (publicOnly && rawSnapshot && typeof rawSnapshot === "object") {
    const rawThings = Array.isArray(rawSnapshot.things) ? rawSnapshot.things : [];
    const filteredThings = rawThings.filter(isPublicBundleItem);
    const visibleIds = new Set(filteredThings.map((t) => String(t.id || "")));
    const cleanRevs = {};
    if (rawSnapshot.revisions && typeof rawSnapshot.revisions === "object") {
      for (const [k, v] of Object.entries(rawSnapshot.revisions)) {
        if (visibleIds.has(k)) cleanRevs[k] = v;
      }
    }
    snapshotForOutput = {
      ...rawSnapshot,
      things: filteredThings,
      ...(Array.isArray(rawSnapshot.allThings)
        ? { allThings: rawSnapshot.allThings.filter(isPublicBundleItem) }
        : {}),
      ...(Array.isArray(rawSnapshot.inventory)
        ? { inventory: rawSnapshot.inventory.filter(isPublicBundleItem) }
        : {}),
      revisions: cleanRevs,
      log: [],
    };
  }
  const sanitizedSnapshot = sanitizeSnapshotValue(snapshotForOutput, knownSecrets);
  files["snapshot.json"] = `${JSON.stringify(sanitizedSnapshot, null, 2)}\n`;

  if (!publicOnly || opts.includeLslSource === true) {
    const rawLsl =
      typeof opts.lslSource === "string" && opts.lslSource
        ? opts.lslSource
        : typeof blueprint.lslSource === "string" && blueprint.lslSource
          ? blueprint.lslSource
          : typeof rawSnapshot.lslSource === "string" && rawSnapshot.lslSource
            ? rawSnapshot.lslSource
            : `Title is "${title.replace(/"/g, "'")}".\n`;
    files["world.lsl"] = scrubHostAndSecrets(rawLsl, knownSecrets);
  }

  // 7. Emit relative-path offline sw.js
  const precacheRelPaths = ["./", ...Object.keys(files).map((k) => `./${k}`)];
  files["sw.js"] = `const CACHE_NAME = "lsl-static-v1";
const PRECACHE_URLS = ${JSON.stringify(precacheRelPaths, null, 2)};

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS)),
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  event.respondWith(
    caches.match(event.request).then((hit) => hit || fetch(event.request)),
  );
});
`;

  // 8. Optional SHA-pinned GitHub Actions workflows
  if (opts.includeWorkflows === true) {
    files[".github/workflows/pages.yml"] = buildGithubPagesWorkflowYaml();
  }
  if (opts.includeCloudflareWorkflow === true) {
    files[".github/workflows/deploy-cloudflare.yml"] = buildCloudflareWorkflowYaml(
      opts.cloudflareProjectName || opts.slug || opts.worldId || title,
    );
  }

  return { files, manifest: manifestObj };
}

export const buildStaticBundle = compileStaticBundle;
export const createStaticBundle = compileStaticBundle;
export default compileStaticBundle;

// ---------------------------------------------------------------------------
// Synchronous Stored ZIP (PKZIP) Archive Writer for Zero-Key Browser Export
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function createStoredZipBytes(filesObj) {
  const encoder = new TextEncoder();
  const entries =
    filesObj instanceof Map ? Array.from(filesObj.entries()) : Object.entries(filesObj || {});

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const [rawName, rawContent] of entries) {
    const cleanName = String(rawName || "").replace(/^\/+/, "");
    if (!cleanName || cleanName.includes("..")) continue;
    const nameBytes = encoder.encode(cleanName);
    const dataBytes = toUint8Array(rawContent);
    const sum = crc32(dataBytes);
    const size = dataBytes.byteLength;

    const localHeader = new Uint8Array(30 + nameBytes.byteLength);
    const ldv = new DataView(localHeader.buffer);
    ldv.setUint32(0, 0x04034b50, true);
    ldv.setUint16(4, 20, true);
    ldv.setUint16(6, 0x0800, true); // UTF-8 flag
    ldv.setUint16(8, 0, true); // store (no compression)
    ldv.setUint16(10, 0, true);
    ldv.setUint16(12, 0x5421, true);
    ldv.setUint32(14, sum, true);
    ldv.setUint32(18, size, true);
    ldv.setUint32(22, size, true);
    ldv.setUint16(26, nameBytes.byteLength, true);
    ldv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, dataBytes);

    const centralHeader = new Uint8Array(46 + nameBytes.byteLength);
    const cdv = new DataView(centralHeader.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(8, 0x0800, true);
    cdv.setUint16(10, 0, true);
    cdv.setUint16(12, 0, true);
    cdv.setUint16(14, 0x5421, true);
    cdv.setUint32(16, sum, true);
    cdv.setUint32(20, size, true);
    cdv.setUint32(24, size, true);
    cdv.setUint16(28, nameBytes.byteLength, true);
    cdv.setUint16(30, 0, true);
    cdv.setUint16(32, 0, true);
    cdv.setUint16(34, 0, true);
    cdv.setUint16(36, 0, true);
    cdv.setUint32(38, 0, true);
    cdv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.byteLength + dataBytes.byteLength;
  }

  const centralSize = centralParts.reduce((acc, part) => acc + part.byteLength, 0);
  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(4, 0, true);
  edv.setUint16(6, 0, true);
  edv.setUint16(8, centralParts.length, true);
  edv.setUint16(10, centralParts.length, true);
  edv.setUint32(12, centralSize, true);
  edv.setUint32(16, offset, true);
  edv.setUint16(20, 0, true);

  const totalLen = offset + centralSize + eocd.byteLength;
  const out = new Uint8Array(totalLen);
  let cursor = 0;
  for (const part of localParts) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }
  for (const part of centralParts) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }
  out.set(eocd, cursor);
  return out;
}
