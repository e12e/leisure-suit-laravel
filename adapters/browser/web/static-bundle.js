/**
 * Pure Browser / Cloudflare Worker Shared Static Site Bundle Compiler.
 * Emits strictly relative (./...) HTML, PWA manifest, Service Worker, sanitized snapshot,
 * LSL source, generated binary assets, optional SHA-pinned GitHub Actions workflows,
 * and synchronous stored ZIP bytes for zero-key offline archive export.
 */

import { isSafeHttpUrl, isSafeMailto } from "./modes/helpers.js";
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

const DATA_IMAGE_URI_RE = /^data:(image\/(?:png|webp|jpeg));base64,([A-Za-z0-9+/=]+)$/i;

function decodeBase64ToBytes(b64) {
  if (typeof globalThis.Buffer === "function") {
    return new Uint8Array(globalThis.Buffer.from(b64, "base64"));
  }
  const bin = globalThis.atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function fnv1a32Hex(bytes) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function extractDataImageToBundleAsset(rawDataUrl, files, mediaCache = null) {
  const m = String(rawDataUrl || "").trim().match(DATA_IMAGE_URI_RE);
  if (!m) return "";
  const mimeType = m[1].toLowerCase();
  const b64 = m[2];
  if (mediaCache && mediaCache.has(rawDataUrl)) {
    return mediaCache.get(rawDataUrl);
  }
  let bytes;
  try {
    bytes = decodeBase64ToBytes(b64);
  } catch {
    return "";
  }
  if (!bytes || bytes.byteLength === 0) return "";
  const ext = mimeType === "image/png" ? "png" : mimeType === "image/jpeg" ? "jpg" : "webp";
  const digestHex = fnv1a32Hex(bytes);
  let relPath = `assets/media/${digestHex}.${ext}`;
  let suffix = 2;
  while (Object.hasOwn(files, relPath)) {
    const existing = files[relPath];
    if (
      existing instanceof Uint8Array &&
      existing.byteLength === bytes.byteLength &&
      existing[0] === bytes[0]
    ) {
      break;
    }
    relPath = `assets/media/${digestHex}-${suffix}.${ext}`;
    suffix += 1;
  }
  files[relPath] = bytes;
  if (mediaCache) mediaCache.set(rawDataUrl, relPath);
  return relPath;
}

const STANDARD_HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const STANDARD_PRESET_ALIASES = new Map([
  ["swiss-business", "swiss-business"],
  ["clean-business", "swiss-business"],
  ["classic-editorial", "classic-editorial"],
  ["editorial", "classic-editorial"],
  ["warm-craft", "warm-craft"],
  ["minimal-studio", "minimal-studio"],
]);
const WIKI_DESIGN_PRESETS = new Set([
  "wikipedia",
  "dokuwiki",
  "c2wiki",
  "vintage-web-1996",
  "vintage-crt",
]);
const CUSTOM_DOMAIN_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

function resolveStaticWikiDesign(raw) {
  const norm = String(raw || "").trim().toLowerCase();
  return WIKI_DESIGN_PRESETS.has(norm) ? norm : "";
}

function normalizeStaticSurface(raw) {
  const norm = String(raw || "").trim().toLowerCase();
  if (!norm) return "";
  if (norm === "web" || norm === "web-only" || norm === "web only") return "web";
  if (norm === "game" || norm === "game-only" || norm === "game only") return "game";
  if (norm === "hybrid" || norm === "studio") return "hybrid";
  return "";
}

function buildStaticTalContext({
  title,
  subtitle = "",
  intro = "",
  pageEntries = [],
  blueprint = null,
  targetEntry = null,
  bodyHtml = "",
  tocItems = [],
  backlinksList = [],
  revisions = [],
  siteVersion = 1,
  safeSponsorUrl = "",
  knownSecrets = [],
  isHome = false,
}) {
  const homeHref = isHome ? "./index.html" : "../index.html";
  const pageHref = (slug) =>
    isHome ? `./p/${encodeURIComponent(slug)}.html` : `./${encodeURIComponent(slug)}.html`;
  const routes = Array.isArray(blueprint?.routes) ? blueprint.routes : [];
  const routeMap = new Map(
    routes
      .filter((r) => r && r.id)
      .map((r) => [String(r.id).trim().toLowerCase(), { name: r.name || r.id, route: r.route || "", layout: r.layout || "" }]),
  );

  const buckets = new Map();
  for (const r of routes) {
    if (!r || !r.id || r.locked === true) continue;
    const key = String(r.id).trim().toLowerCase();
    buckets.set(key, { key, label: String(r.name || r.id), route: String(r.route || ""), items: [] });
  }
  for (const entry of pageEntries) {
    const rk = String(entry?.rec?.roomId || "general").trim().toLowerCase();
    if (!buckets.has(rk)) {
      buckets.set(rk, {
        key: rk,
        label: routeMap.get(rk)?.name || rk,
        route: routeMap.get(rk)?.route || "",
        items: [],
      });
    }
    buckets.get(rk).items.push({
      id: entry.safeId,
      slug: entry.slug,
      title: entry.title,
      href: pageHref(entry.slug),
      ariaCurrent: !isHome && targetEntry?.slug === entry.slug ? "page" : null,
    });
  }
  const sections = Array.from(buckets.values()).filter((g) => g.items.length > 0);
  const primary = [
    { label: "Home", href: homeHref, ariaCurrent: isHome ? "page" : null },
    ...sections.slice(0, 6).map((g) => ({
      label: g.label,
      href: g.items[0]?.href || homeHref,
      ariaCurrent:
        !isHome && targetEntry && String(targetEntry.rec?.roomId || "").trim().toLowerCase() === g.key
          ? "page"
          : null,
    })),
  ];

  const targetRoomKey = targetEntry ? String(targetEntry.rec?.roomId || "").trim().toLowerCase() : "";
  const sectionMeta = targetRoomKey ? routeMap.get(targetRoomKey) : null;
  const sectionName = targetEntry ? sectionMeta?.name || targetEntry.rec?.roomId || "" : "";
  const toc = (Array.isArray(tocItems) ? tocItems : []).map((item) => ({
    level: Number(Array.isArray(item) ? item[0] : item.level) || 2,
    text: String(Array.isArray(item) ? item[1] : item.text || ""),
    anchor: String(Array.isArray(item) ? item[2] : item.anchor || ""),
  }));
  const backlinks = (Array.isArray(backlinksList) ? backlinksList : []).map((b) => ({
    title: String(b.title || b.name || b.slug || "Page"),
    href: pageHref(b.slug || b.id),
  }));
  const cards = pageEntries.map((entry) => ({
    title: entry.title,
    titleLower: entry.title.toLowerCase(),
    roomId: String(entry.rec?.roomId || "").trim().toLowerCase(),
    href: pageHref(entry.slug),
    excerpt: scrubHostAndSecrets(fallbackMarkdownExcerpt(entry.body, 150), knownSecrets),
  }));
  const revList = Array.isArray(revisions) ? revisions : [];
  const formattedRevisions = revList
    .slice(-12)
    .map((rev, idx) => ({
      versionLabel: `v${String(rev?.version ?? idx + 1)}`,
      summary: scrubHostAndSecrets(String(rev?.summary || rev?.reason || "Updated revision"), knownSecrets),
      timestamp: rev?.timestamp ? String(rev.timestamp) : "",
    }))
    .reverse();
  const currentRevNum = revList.length > 0
    ? Number(revList[revList.length - 1]?.version ?? revList.length)
    : Math.max(1, Number(siteVersion || 1));

  return {
    layoutName: sectionMeta?.layout || (isHome ? "landing" : "sidebar-toc"),
    context: {
      site: {
        title,
        subtitle,
        footerNote: "Static offline edition",
        homeHref,
      },
      nav: { primary, sections },
      page: {
        docTitle: isHome ? title : `${targetEntry.title} — ${title}`,
        title: isHome ? title : targetEntry.title,
        sectionName,
        bodyHtml: bodyHtml || `<p>${escapeHtml(intro || "")}</p>`,
        versionLabel: `v${currentRevNum}`,
        updatedLabel: "",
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
        signIn: "",
        edit: "",
        sponsor: safeSponsorUrl,
        sponsorLabel: safeSponsorUrl ? "Support This Project" : "",
      },
    },
  };
}

function resolveStaticStandardPreset(raw) {
  const norm = String(raw || "").trim().toLowerCase();
  return STANDARD_PRESET_ALIASES.get(norm) || "swiss-business";
}

function validateCustomDomain(raw) {
  const clean = String(raw || "").trim().toLowerCase();
  if (!clean || clean.length > 253) return "";
  if (clean.includes("..") || clean.includes("/") || clean.includes(":")) return "";
  return CUSTOM_DOMAIN_RE.test(clean) ? clean : "";
}

function normalizeStandardHex(raw, fallback = "#1456b8") {
  const clean = String(raw || "").trim();
  if (!STANDARD_HEX_COLOR_RE.test(clean)) return fallback;
  if (clean.length === 4) {
    return (
      "#" +
      clean[1] +
      clean[1] +
      clean[2] +
      clean[2] +
      clean[3] +
      clean[3]
    ).toLowerCase();
  }
  return clean.toLowerCase();
}

function isStandardLightHex(hex) {
  const norm = normalizeStandardHex(hex, "#1456b8");
  const r = parseInt(norm.slice(1, 3), 16);
  const g = parseInt(norm.slice(3, 5), 16);
  const b = parseInt(norm.slice(5, 7), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.62;
}

function buildStandardMonogramSvg(title, accentColor = "#1456b8") {
  const safeAccent = normalizeStandardHex(accentColor, "#1456b8");
  const textColor = isStandardLightHex(safeAccent) ? "#111827" : "#ffffff";
  const words = String(title || "")
    .trim()
    .match(/[A-Za-z0-9]+/g);
  const initials =
    !words || words.length === 0
      ? "W"
      : words.length >= 2
        ? `${words[0][0]}${words[1][0]}`.toUpperCase()
        : words[0].slice(0, 2).toUpperCase();
  const label = String(title || "Website").trim() || "Website";

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="${escapeHtml(label)}">
  <rect width="64" height="64" rx="14" fill="${safeAccent}"/>
  <rect x="4" y="4" width="56" height="56" rx="10" fill="none" stroke="${textColor}" stroke-opacity="0.22" stroke-width="2"/>
  <text x="32" y="40" text-anchor="middle" font-family="system-ui, -apple-system, Segoe UI, sans-serif" font-weight="700" font-size="24" letter-spacing="1" fill="${textColor}">${escapeHtml(initials)}</text>
</svg>
`;
}

function buildStandardWebCss(preset = "swiss-business", brandAccent = "") {
  const normalizedPreset = resolveStaticStandardPreset(preset);

  const presetDefaults = {
    "swiss-business": {
      bg: "#f8fafc",
      paper: "#ffffff",
      surface: "#f1f5f9",
      ink: "#0f172a",
      muted: "#475569",
      border: "#cbd5e1",
      accent: "#1d4ed8",
      link: "#1d4ed8",
      darkBg: "#111214",
      darkPaper: "#18191c",
      darkSurface: "#202226",
      darkInk: "#f3f4f6",
      darkMuted: "#b6bcc8",
      darkBorder: "#343840",
      darkAccent: "#60a5fa",
      darkLink: "#93c5fd",
      headingFont: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
      bodyFont: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    },
    "classic-editorial": {
      bg: "#f8f7f3",
      paper: "#ffffff",
      surface: "#f1efe9",
      ink: "#1b1e23",
      muted: "#525866",
      border: "#d8d4c8",
      accent: "#0f766e",
      link: "#0f766e",
      darkBg: "#111214",
      darkPaper: "#18191c",
      darkSurface: "#202226",
      darkInk: "#f3f4f6",
      darkMuted: "#b6bcc8",
      darkBorder: "#343840",
      darkAccent: "#34d399",
      darkLink: "#5eead4",
      headingFont: 'Georgia, "Iowan Old Style", "Palatino Linotype", serif',
      bodyFont: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    },
    "warm-craft": {
      bg: "#faf6f0",
      paper: "#ffffff",
      surface: "#f4ede2",
      ink: "#271d14",
      muted: "#635141",
      border: "#ded1bf",
      accent: "#9a3412",
      link: "#9a3412",
      darkBg: "#151210",
      darkPaper: "#1d1815",
      darkSurface: "#27211d",
      darkInk: "#f5efe6",
      darkMuted: "#c7b9a7",
      darkBorder: "#42372d",
      darkAccent: "#fb923c",
      darkLink: "#fdba74",
      headingFont: 'Georgia, "Iowan Old Style", "Palatino Linotype", serif',
      bodyFont: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    },
    "minimal-studio": {
      bg: "#fafafa",
      paper: "#ffffff",
      surface: "#f3f4f6",
      ink: "#18181b",
      muted: "#52525b",
      border: "#e4e4e7",
      accent: "#18181b",
      link: "#18181b",
      darkBg: "#111214",
      darkPaper: "#18191c",
      darkSurface: "#202226",
      darkInk: "#fafafa",
      darkMuted: "#a1a1aa",
      darkBorder: "#343840",
      darkAccent: "#fafafa",
      darkLink: "#e4e4e7",
      headingFont: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
      bodyFont: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    },
  };

  const p = presetDefaults[normalizedPreset];
  const hasBrandAccent = STANDARD_HEX_COLOR_RE.test(String(brandAccent || "").trim());
  const lightAccent = hasBrandAccent ? normalizeStandardHex(brandAccent, p.accent) : p.accent;
  const accentInk = isStandardLightHex(lightAccent) ? "#111827" : "#ffffff";
  const darkAccent = p.darkAccent;
  const darkAccentInk = isStandardLightHex(darkAccent) ? "#0f172a" : "#ffffff";

  return `
    :root {
      color-scheme: light dark;
      --bg: ${p.bg};
      --paper: ${p.paper};
      --surface: ${p.surface};
      --ink: ${p.ink};
      --muted: ${p.muted};
      --border: ${p.border};
      --accent: ${lightAccent};
      --accent-ink: ${accentInk};
      --link: ${hasBrandAccent && !isStandardLightHex(lightAccent) ? lightAccent : p.link};
      --font-heading: ${p.headingFont};
      --font-body: ${p.bodyFont};
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: ${p.darkBg};
        --paper: ${p.darkPaper};
        --surface: ${p.darkSurface};
        --ink: ${p.darkInk};
        --muted: ${p.darkMuted};
        --border: ${p.darkBorder};
        --accent: ${darkAccent};
        --accent-ink: ${darkAccentInk};
        --link: ${p.darkLink};
      }
    }
    *, *::before, *::after { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: var(--font-body);
      background: var(--bg);
      color: var(--ink);
      line-height: 1.65;
      overflow-wrap: break-word;
    }
    .container {
      max-width: 64rem;
      margin: 0 auto;
      padding-inline: 1rem;
    }
    .skip-link { position: absolute; left: -9999px; }
    .skip-link:focus {
      position: static;
      display: inline-block;
      margin: 0.75rem 1rem;
      padding: 0.5rem 0.9rem;
      background: var(--accent);
      color: var(--accent-ink);
      border-radius: 0.35rem;
      font-weight: 700;
      text-decoration: none;
    }
    .site-header {
      background: var(--paper);
      border-bottom: 1px solid var(--border);
      padding-block: 0.85rem;
    }
    .header-inner {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem 1.5rem;
    }
    .brand {
      display: inline-flex;
      align-items: center;
      gap: 0.65rem;
      color: var(--ink);
      text-decoration: none;
      font-family: var(--font-heading);
      font-weight: 700;
      font-size: 1.1rem;
      min-height: 44px;
    }
    .brand-mark { display: inline-flex; width: 2rem; height: 2rem; flex: none; }
    .brand-mark svg { width: 100%; height: 100%; display: block; }
    .site-nav { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem 0.5rem; }
    .site-nav a {
      display: inline-flex;
      align-items: center;
      min-height: 44px;
      padding: 0.35rem 0.75rem;
      border-radius: 0.35rem;
      color: var(--ink);
      text-decoration: none;
      font-weight: 500;
      font-size: 0.96rem;
    }
    .site-nav a:hover { background: var(--surface); color: var(--link); }
    .site-nav a[aria-current="page"] { color: var(--link); font-weight: 700; background: var(--surface); }
    main { padding-block: 2rem 3rem; }
    h1, h2, h3 { font-family: var(--font-heading); color: var(--ink); line-height: 1.22; text-wrap: balance; }
    p, li { text-wrap: pretty; }
    a { color: var(--link); }
    a:focus-visible, button:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; }
    .hero {
      background: var(--paper);
      border: 1px solid var(--border);
      border-radius: 0.75rem;
      padding: clamp(1.5rem, 4vw, 2.75rem);
      margin-bottom: 2.25rem;
    }
    .hero-has-media {
      display: grid;
      gap: 1.5rem;
      grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr);
      align-items: center;
    }
    .hero h1 { margin: 0 0 0.5rem; font-size: clamp(1.85rem, 4.5vw, 2.75rem); }
    .hero-subtitle { margin: 0 0 0.75rem; font-size: 1.1rem; font-weight: 600; color: var(--muted); }
    .hero-intro { margin: 0 0 1.25rem; max-inline-size: 58ch; font-size: 1.05rem; color: var(--ink); }
    .cta-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 44px;
      padding: 0.65rem 1.25rem;
      border-radius: 0.45rem;
      background: var(--accent);
      color: var(--accent-ink);
      text-decoration: none;
      font-weight: 700;
      font-size: 0.98rem;
    }
    .cta-btn:hover { opacity: 0.92; }
    .hero-media img {
      display: block;
      width: 100%;
      height: auto;
      border-radius: 0.5rem;
      border: 1px solid var(--border);
    }
    .services-section, .proof-section, .faq-section, .contact-band { margin-bottom: 2.5rem; }
    .services-section h2, .proof-section h2, .faq-section h2, .contact-band h2 { margin: 0 0 1rem; font-size: 1.45rem; }
    .services-grid, .proof-grid {
      display: grid;
      gap: 1rem;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
    }
    .service-card, .proof-card {
      background: var(--paper);
      border: 1px solid var(--border);
      border-radius: 0.6rem;
      padding: 1.25rem;
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
    }
    .service-card { border-top: 3px solid var(--accent); }
    .service-card h3 { margin: 0; font-size: 1.15rem; }
    .service-price { margin: 0; font-weight: 700; font-size: 0.92rem; color: var(--link); }
    .service-summary { margin: 0; color: var(--muted); font-size: 0.96rem; }
    .service-action { margin: auto 0 0; padding-top: 0.4rem; }
    .service-link { display: inline-flex; align-items: center; min-height: 44px; font-weight: 600; text-decoration: none; }
    .service-link:hover { text-decoration: underline; }
    .proof-quote { margin: 0; font-style: italic; color: var(--ink); }
    .proof-author { margin: auto 0 0; font-size: 0.9rem; font-weight: 600; color: var(--muted); }
    .faq-list { display: grid; gap: 0.65rem; }
    .faq-item { background: var(--paper); border: 1px solid var(--border); border-radius: 0.5rem; padding: 0.65rem 1rem; }
    .faq-item summary { cursor: pointer; font-weight: 700; min-height: 44px; display: flex; align-items: center; }
    .faq-answer { margin: 0.45rem 0 0.25rem; color: var(--muted); max-inline-size: 65ch; }
    .contact-band {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 0.75rem;
      padding: 1.5rem;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 1rem 1.5rem;
    }
    .contact-band p { margin: 0.25rem 0 0; color: var(--muted); }
    .prose {
      max-inline-size: 65ch;
      background: var(--paper);
      border: 1px solid var(--border);
      border-radius: 0.75rem;
      padding: clamp(1.25rem, 3.5vw, 2.25rem);
    }
    .prose h1 { margin: 0 0 0.65rem; font-size: clamp(1.65rem, 4vw, 2.25rem); }
    .page-summary {
      margin: 0 0 1.25rem;
      font-size: 1.08rem;
      color: var(--muted);
      border-bottom: 1px solid var(--border);
      padding-bottom: 1rem;
    }
    .prose h2, .prose h3 { margin-top: 1.5rem; margin-bottom: 0.5rem; }
    .prose pre {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 0.4rem;
      padding: 0.85rem;
      overflow-x: auto;
    }
    .prose blockquote {
      margin: 1rem 0;
      padding: 0.5rem 1rem;
      border-left: 3px solid var(--accent);
      background: var(--surface);
      color: var(--muted);
    }
    .prose code {
      background: var(--surface);
      padding: 0.1rem 0.35rem;
      border-radius: 0.25rem;
      font-size: 0.92em;
    }
    .site-footer {
      border-top: 1px solid var(--border);
      padding-block: 1.75rem 2.5rem;
      color: var(--muted);
      font-size: 0.92rem;
    }
    .footer-grid {
      display: grid;
      gap: 1.25rem 2rem;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
    }
    .footer-col h3 { margin: 0 0 0.45rem; font-size: 0.88rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--ink); }
    .footer-links { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.2rem; }
    .footer-links a { display: inline-flex; align-items: center; min-height: 36px; text-decoration: none; }
    .footer-links a:hover { text-decoration: underline; }
    .footer-col p { margin: 0.25rem 0; }
    @media (max-width: 640px) {
      .hero-has-media { grid-template-columns: 1fr; }
      .header-inner { gap: 0.5rem; }
    }
  `.trim();
}

function isSafeStandardRelativeOrHttpUrl(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return false;
  if (isSafeHttpUrl(trimmed)) return true;
  if (trimmed.startsWith("#")) return true;
  if (trimmed.startsWith("./") && !trimmed.includes("..")) return true;
  if (trimmed.toLowerCase().startsWith("mailto:") && isSafeMailto(trimmed.slice(7))) return true;
  return false;
}

function rewriteStandardStaticWikiLinks(html, slugByTargetKey) {
  return String(html || "")
    .replace(/href="#wiki\/([^"]+)"/gi, (_m, rawTarget) => {
      const key = normalizeLookupKey(rawTarget);
      const resolvedSlug = slugByTargetKey.get(key) || key || "home";
      const targetHref = resolvedSlug === "home" ? "./index.html" : `./${resolvedSlug}.html`;
      return `href="${escapeHtml(targetHref)}"`;
    })
    .replace(/<a\b[^>]*href="#create\/[^"]*"[^>]*>([\s\S]*?)<\/a>/gi, (_m, label) => {
      return `<span>${label}</span>`;
    })
    .replace(/<a\b[^>]*href="lsl:\/\/[^"]*"[^>]*>([\s\S]*?)<\/a>/gi, (_m, label) => {
      return `<span>${label}</span>`;
    });
}

function isAuthOrUtilityProp(item) {
  const kind = String(item?.kind || "").toLowerCase();
  if (kind === "map" || kind === "person") return true;
  if (kind === "service") return false;
  const props = item?.properties || item?.props || {};
  const hasOfferFields = Boolean(props.summary || props["price-note"] || props.priceNote);
  if (!hasOfferFields) return true;
  const idLower = String(item?.id || "").toLowerCase();
  const nameLower = String(item?.name || props.title || "").toLowerCase();
  return /\b(?:site-pass|pass|badge|keycard|lighter-fluid)\b/.test(`${idLower} ${nameLower}`);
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
  return `name: Deploy Static LSL Site to Cloudflare

on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read

jobs:
  deploy-cloudflare:
    runs-on: ubuntu-latest
    env:
      CF_SEND_TELEMETRY: "false"
    steps:
      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803
      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020
        with:
          node-version: '24'
      - name: Deploy to Cloudflare via cf CLI
        env:
          CLOUDFLARE_API_TOKEN: \${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: \${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
        run: npx --yes cf@1 deploy . --message "Deploy ${safeName}"
`;
}

function compileStandardWebStaticBundle(opts, {
  knownSecrets,
  scene,
  blueprint,
  rawSnapshot,
  title,
  subtitle,
  intro,
}) {
  const files = {};
  const brandAccent = String(opts.brandAccent || "").trim();
  const themePreset = String(opts.themePreset || "clean-business").trim();
  const monogramSvg = buildStandardMonogramSvg(title, brandAccent || "#1456b8");
  files["assets/favicon.svg"] = monogramSvg;
  files["assets/pwa-icon.svg"] = monogramSvg;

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
    if (!assetPathById.has(rawId)) assetPathById.set(rawId, relPath);
    if (!assetPathBySafeId.has(safeId)) assetPathBySafeId.set(safeId, relPath);
  }

  const sitemap = opts.sitemap && typeof opts.sitemap === "object" ? opts.sitemap : null;
  const lockedRoomIds = new Set(
    (Array.isArray(sitemap?.rooms) ? sitemap.rooms : [])
      .filter((r) => r?.locked === true && r?.id)
      .map((r) => String(r.id)),
  );
  const isStandardPublicItem = (item) => {
    if (!item || typeof item !== "object") return false;
    const pubVal = item.properties?.published ?? item.props?.published;
    if (pubVal === false) return false;
    if (pubVal === true) return true;
    if (item.roomId && lockedRoomIds.has(String(item.roomId))) return false;
    return true;
  };

  const rawRecords = Array.isArray(scene.allThings)
    ? scene.allThings
    : Array.isArray(rawSnapshot.things)
      ? rawSnapshot.things
      : Array.isArray(scene.things)
        ? scene.things
        : [];

  const publicRecords = rawRecords.filter(isStandardPublicItem);
  const rawContentRecords = publicRecords.filter((item) => {
    const kind = String(item.kind || "").toLowerCase();
    return (
      item.isContent === true ||
      kind === "page" ||
      (typeof item.properties?.body === "string" && item.properties.body.length > 0)
    );
  });

  const sortedContentRecords = rawContentRecords
    .map((item, idx) => {
      const orderRaw = Number(item.properties?.["nav-order"] ?? item.properties?.navOrder);
      const order = Number.isFinite(orderRaw) ? orderRaw : 1000 + idx;
      const itemTitle = String(item.properties?.title || item.name || item.id || "");
      return { item, idx, order, itemTitle };
    })
    .sort((a, b) => a.order - b.order || a.itemTitle.localeCompare(b.itemTitle) || a.idx - b.idx)
    .map((x) => x.item);

  const seenSlugs = new Set();
  const usedSafeIds = new Set();
  const pageEntries = [];
  const safePageRecords = [];
  const slugByTargetKey = new Map();

  const cleanSlugCandidate = (val) => {
    if (val === undefined || val === null) return "";
    const raw = String(val);
    if (!raw.trim()) return "";
    const scrubbed = scrubHostAndSecrets(raw, knownSecrets);
    if (scrubbed !== raw) return "";
    return normalizeLookupKey(scrubbed);
  };

  for (let i = 0; i < sortedContentRecords.length; i += 1) {
    const rec = sortedContentRecords[i];
    const rawRecId = String(rec.id || "");
    const scrubbedRecId = scrubHostAndSecrets(rawRecId, knownSecrets);
    const idHasSecret = rawRecId && scrubbedRecId !== rawRecId;

    const baseSlug =
      cleanSlugCandidate(rec.properties?.slug) ||
      cleanSlugCandidate(rec.slug) ||
      cleanSlugCandidate(rec.properties?.title) ||
      cleanSlugCandidate(rec.name) ||
      (idHasSecret ? "" : cleanSlugCandidate(rawRecId)) ||
      `page-${i + 1}`;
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
    const recNavLabel = sanitizeUntrustedMarkup(
      scrubHostAndSecrets(
        String(rec.properties?.["nav-label"] || rec.properties?.navLabel || recTitle),
        knownSecrets,
      ),
    );
    const recSummary = sanitizeUntrustedMarkup(
      scrubHostAndSecrets(String(rec.properties?.summary || rec.description || ""), knownSecrets),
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

    const safeRec = {
      id: safeId,
      slug,
      name: recTitle,
      kind: rec.kind ? scrubHostAndSecrets(String(rec.kind), knownSecrets) : "",
      description: recSummary,
      properties: {
        title: recTitle,
        slug,
        body: recBody,
      },
    };
    const entry = {
      rec,
      safeId,
      slug,
      title: recTitle,
      navLabel: recNavLabel,
      summary: recSummary,
      body: recBody,
    };
    pageEntries.push(entry);
    safePageRecords.push(safeRec);

    for (const candidate of [
      idHasSecret ? "" : rawRecId,
      cleanSlugCandidate(rec.slug) ? String(rec.slug) : "",
      slug,
      recTitle,
      rec.name,
    ]) {
      const k = normalizeLookupKey(candidate);
      if (k && !slugByTargetKey.has(k)) slugByTargetKey.set(k, slug);
    }
  }

  for (const entry of pageEntries) {
    const slugKey = normalizeLookupKey(entry.slug);
    if (slugKey) slugByTargetKey.set(slugKey, entry.slug);
    slugByTargetKey.set(entry.slug, entry.slug);
  }

  const contentIdSet = new Set(sortedContentRecords);
  const proofRecords = [];
  const faqRecords = [];
  const serviceRecords = [];
  for (const item of publicRecords) {
    if (contentIdSet.has(item)) continue;
    const k = String(item.kind || "").toLowerCase();
    const props = item.properties || item.props || {};
    if (k === "proof" || k === "testimonial" || k === "review" || props.quote) {
      if (props.quote || props.summary || item.description) proofRecords.push(item);
      continue;
    }
    if (k === "faq" || k === "question" || props.question) {
      if (props.question && (props.answer || props.summary || item.description)) faqRecords.push(item);
      continue;
    }
    if (!isAuthOrUtilityProp(item)) {
      serviceRecords.push(item);
    }
  }

  const css = buildStandardWebCss(themePreset, brandAccent);
  const copyrightName = scrubHostAndSecrets(
    String(opts.copyrightName || title).trim() || title,
    knownSecrets,
  );
  const rawContactEmail = scrubHostAndSecrets(String(opts.contactEmail || "").trim(), knownSecrets);
  const safeContactEmail = isSafeMailto(rawContactEmail) ? rawContactEmail : "";
  const updatedAt = scrubHostAndSecrets(String(opts.updatedAt || "").trim(), knownSecrets);
  const yearMatch = updatedAt.match(/\b(20\d{2})\b/);
  const copyrightYear = yearMatch ? yearMatch[1] : String(new Date().getUTCFullYear());

  const ctaLabel = sanitizeUntrustedMarkup(
    scrubHostAndSecrets(String(opts.ctaLabel || "").trim(), knownSecrets),
  );
  const rawCtaUrl = scrubHostAndSecrets(String(opts.ctaUrl || "").trim(), knownSecrets);
  const safeCtaUrl = ctaLabel && isSafeStandardRelativeOrHttpUrl(rawCtaUrl) ? rawCtaUrl : "";

  let resolvedHeroImg = "";
  const dataMediaCache = new Map();
  const rawHeroUrl = scrubHostAndSecrets(String(opts.heroImageUrl || "").trim(), knownSecrets);
  if (rawHeroUrl.startsWith("asset:")) {
    const rawAssetId = rawHeroUrl.slice("asset:".length);
    const assetRel =
      assetPathById.get(rawAssetId) || assetPathBySafeId.get(sanitizeAssetSegment(rawAssetId));
    if (assetRel) resolvedHeroImg = `./${assetRel}`;
  } else if (DATA_IMAGE_URI_RE.test(rawHeroUrl)) {
    const mediaRel = extractDataImageToBundleAsset(rawHeroUrl, files, dataMediaCache);
    if (mediaRel) resolvedHeroImg = `./${mediaRel}`;
  } else if (isSafeHttpUrl(rawHeroUrl) || (rawHeroUrl.startsWith("./") && !rawHeroUrl.includes(".."))) {
    resolvedHeroImg = rawHeroUrl;
  }

  const renderNavHtml = (currentSlug) => {
    const links = pageEntries
      .map((entry) => {
        const href = entry.slug === "home" ? "./index.html" : `./${encodeURIComponent(entry.slug)}.html`;
        const isCurrent = entry.slug === currentSlug;
        return `<a href="${escapeHtml(href)}"${isCurrent ? ' aria-current="page"' : ""}>${escapeHtml(entry.navLabel)}</a>`;
      })
      .join("\n        ");
    return `<header class="site-header">
    <div class="container header-inner">
      <a class="brand" href="./index.html">
        <span class="brand-mark" aria-hidden="true">${monogramSvg}</span>
        <span>${escapeHtml(title)}</span>
      </a>
      <nav class="site-nav" aria-label="Primary navigation">
        ${links}
      </nav>
    </div>
  </header>`;
  };

  let resolvedHours = scrubHostAndSecrets(String(opts.hours || "").trim(), knownSecrets);
  let resolvedLocation = scrubHostAndSecrets(String(opts.location || "").trim(), knownSecrets);
  let resolvedContactEmail = safeContactEmail;
  for (const rec of publicRecords) {
    const props = rec.properties || rec.props || {};
    if (!resolvedHours && (props.hours || props.officeHours)) {
      resolvedHours = scrubHostAndSecrets(String(props.hours || props.officeHours).trim(), knownSecrets);
    }
    if (!resolvedLocation && (props.location || props.address)) {
      resolvedLocation = scrubHostAndSecrets(String(props.location || props.address).trim(), knownSecrets);
    }
    if (!resolvedContactEmail && props.email) {
      const candidate = scrubHostAndSecrets(String(props.email).trim(), knownSecrets);
      if (isSafeMailto(candidate)) resolvedContactEmail = candidate;
    }
  }

  const footerNavLinksHtml = pageEntries
    .map((entry) => {
      const href = entry.slug === "home" ? "./index.html" : `./${encodeURIComponent(entry.slug)}.html`;
      return `<li><a href="${escapeHtml(href)}">${escapeHtml(entry.navLabel)}</a></li>`;
    })
    .join("\n        ");

  const footerHtml = `<footer class="site-footer">
    <div class="container footer-grid">
      <div class="footer-col">
        <h3>${escapeHtml(copyrightName)}</h3>
        <p>&copy; ${escapeHtml(copyrightYear)} ${escapeHtml(copyrightName)}</p>
        ${resolvedLocation ? `<p>${escapeHtml(resolvedLocation)}</p>` : ""}
      </div>
      ${
        footerNavLinksHtml
          ? `<div class="footer-col">
        <h3>Pages</h3>
        <ul class="footer-links">
          ${footerNavLinksHtml}
        </ul>
      </div>`
          : ""
      }
      ${
        resolvedContactEmail || resolvedHours
          ? `<div class="footer-col">
        <h3>Contact &amp; Hours</h3>
        ${resolvedContactEmail ? `<p><a href="${escapeHtml(`mailto:${resolvedContactEmail}`)}">${escapeHtml(resolvedContactEmail)}</a></p>` : ""}
        ${resolvedHours ? `<p>${escapeHtml(resolvedHours)}</p>` : ""}
      </div>`
          : ""
      }
    </div>
  </footer>`;

  const wrapHtml = ({ docTitle, metaDescription, ogTitle, currentSlug, mainHtml }) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(docTitle)}</title>
  <meta name="description" content="${escapeHtml(metaDescription)}" />
  <meta property="og:title" content="${escapeHtml(ogTitle)}" />
  <meta property="og:description" content="${escapeHtml(metaDescription)}" />
  <meta property="og:type" content="website" />
  <link rel="icon" href="./assets/favicon.svg" type="image/svg+xml" />
  <link rel="manifest" href="./manifest.webmanifest" />
  <link rel="alternate" type="application/rss+xml" title="${escapeHtml(docTitle)} RSS Feed" href="./feed.xml" />
  <style>${css}</style>
</head>
<body>
  <a href="#main-content" class="skip-link">Skip to main content</a>
  ${renderNavHtml(currentSlug)}
  <main id="main-content" class="container" tabindex="-1">
    ${mainHtml}
  </main>
  ${footerHtml}
</body>
</html>
`;

  // Emit non-home subpages at root level ./<slug>.html
  for (const entry of pageEntries) {
    if (entry.slug === "home") continue;
    const renderedBody = entry.body
      ? rewriteStandardStaticWikiLinks(renderMarkdown(entry.body, safePageRecords), slugByTargetKey)
      : "";
    const pageMain = `<article class="prose">
      <h1>${escapeHtml(entry.title)}</h1>
      ${entry.summary ? `<p class="page-summary">${escapeHtml(entry.summary)}</p>` : ""}
      ${renderedBody || "<p>Page content coming soon.</p>"}
    </article>`;
    files[`${entry.slug}.html`] = wrapHtml({
      docTitle: `${entry.title} — ${title}`,
      metaDescription: entry.summary || `${entry.title} — ${title}`,
      ogTitle: `${entry.title} — ${title}`,
      currentSlug: entry.slug,
      mainHtml: pageMain,
    });
  }

  // Emit index.html
  const heroHtml = `<section class="hero${resolvedHeroImg ? " hero-has-media" : ""}">
    <div class="hero-copy">
      <h1>${escapeHtml(title)}</h1>
      ${subtitle ? `<p class="hero-subtitle">${escapeHtml(subtitle)}</p>` : ""}
      ${intro ? `<p class="hero-intro">${escapeHtml(intro)}</p>` : ""}
      ${safeCtaUrl ? `<p><a class="cta-btn" href="${escapeHtml(safeCtaUrl)}">${escapeHtml(ctaLabel)}</a></p>` : ""}
    </div>
    ${resolvedHeroImg ? `<div class="hero-media"><img src="${escapeHtml(resolvedHeroImg)}" alt="${escapeHtml(title)}" /></div>` : ""}
  </section>`;

  const servicesHtml = serviceRecords.length
    ? `<section class="services-section" aria-labelledby="services-heading">
      <h2 id="services-heading">Services</h2>
      <div class="services-grid">
        ${serviceRecords
          .map((svc) => {
            const props = svc?.properties || svc?.props || {};
            const svcTitle = sanitizeUntrustedMarkup(
              scrubHostAndSecrets(String(props.title || svc.name || "Service"), knownSecrets),
            );
            const svcSummary = sanitizeUntrustedMarkup(
              scrubHostAndSecrets(String(props.summary || svc.description || ""), knownSecrets),
            );
            const priceNote = sanitizeUntrustedMarkup(
              scrubHostAndSecrets(String(props["price-note"] || props.priceNote || ""), knownSecrets),
            );
            const rawLink = scrubHostAndSecrets(
              String(props.link || props.url || "").trim(),
              knownSecrets,
            );
            const safeLink = isSafeHttpUrl(rawLink) ? rawLink : "";
            return `<article class="service-card">
          <h3>${escapeHtml(svcTitle)}</h3>
          ${priceNote ? `<p class="service-price">${escapeHtml(priceNote)}</p>` : ""}
          ${svcSummary ? `<p class="service-summary">${escapeHtml(svcSummary)}</p>` : ""}
          ${safeLink ? `<p class="service-action"><a class="service-link" href="${escapeHtml(safeLink)}" target="_blank" rel="noopener noreferrer">Learn more</a></p>` : ""}
        </article>`;
          })
          .join("\n        ")}
      </div>
    </section>`
    : "";

  const homeEntry = pageEntries.find((entry) => entry.slug === "home") || null;
  const homeBodyHtml =
    homeEntry && homeEntry.body
      ? rewriteStandardStaticWikiLinks(
          renderMarkdown(homeEntry.body, safePageRecords),
          slugByTargetKey,
        )
      : "";
  const homeProseHtml = homeBodyHtml
    ? `<section class="prose" aria-label="Overview">${homeBodyHtml}</section>`
    : "";

  const proofHtml = proofRecords.length
    ? `<section class="proof-section" aria-labelledby="proof-heading">
      <h2 id="proof-heading">Client Feedback</h2>
      <div class="proof-grid">
        ${proofRecords
          .map((item) => {
            const props = item?.properties || item?.props || {};
            const quote = sanitizeUntrustedMarkup(
              scrubHostAndSecrets(String(props.quote || props.summary || item.description || ""), knownSecrets),
            );
            const author = sanitizeUntrustedMarkup(
              scrubHostAndSecrets(String(props.author || props.client || props.title || item.name || ""), knownSecrets),
            );
            const role = sanitizeUntrustedMarkup(scrubHostAndSecrets(String(props.role || ""), knownSecrets));
            const byline = [author, role].filter(Boolean).join(", ");
            return `<article class="proof-card">
          <blockquote class="proof-quote">&ldquo;${escapeHtml(quote)}&rdquo;</blockquote>
          ${byline ? `<p class="proof-author">${escapeHtml(byline)}</p>` : ""}
        </article>`;
          })
          .join("\n        ")}
      </div>
    </section>`
    : "";

  const faqHtml = faqRecords.length
    ? `<section class="faq-section" aria-labelledby="faq-heading">
      <h2 id="faq-heading">Frequently Asked Questions</h2>
      <div class="faq-list">
        ${faqRecords
          .map((item) => {
            const props = item?.properties || item?.props || {};
            const q = sanitizeUntrustedMarkup(
              scrubHostAndSecrets(String(props.question || props.title || item.name || ""), knownSecrets),
            );
            const a = sanitizeUntrustedMarkup(
              scrubHostAndSecrets(String(props.answer || props.summary || item.description || ""), knownSecrets),
            );
            return `<details class="faq-item">
          <summary>${escapeHtml(q)}</summary>
          <p class="faq-answer">${escapeHtml(a)}</p>
        </details>`;
          })
          .join("\n        ")}
      </div>
    </section>`
    : "";

  const contactBandHtml =
    resolvedContactEmail || resolvedHours || resolvedLocation
      ? `<section class="contact-band" aria-labelledby="contact-band-heading">
      <div>
        <h2 id="contact-band-heading">Get in Touch</h2>
        ${resolvedHours ? `<p>Hours: ${escapeHtml(resolvedHours)}</p>` : ""}
        ${resolvedLocation ? `<p>Location: ${escapeHtml(resolvedLocation)}</p>` : ""}
      </div>
      ${
        resolvedContactEmail
          ? `<a class="cta-btn" href="${escapeHtml(`mailto:${resolvedContactEmail}`)}">${escapeHtml(resolvedContactEmail)}</a>`
          : ""
      }
    </section>`
      : "";

  files["index.html"] = wrapHtml({
    docTitle: subtitle ? `${title} — ${subtitle}` : title,
    metaDescription: intro || subtitle || title,
    ogTitle: title,
    currentSlug: "home",
    mainHtml: `${heroHtml}\n    ${servicesHtml}\n    ${homeProseHtml}\n    ${proofHtml}\n    ${faqHtml}\n    ${contactBandHtml}`,
  });

  // Emit clean manifest.webmanifest
  const manifestObj = {
    id: "./",
    name: title,
    short_name: title.slice(0, 12) || "Site",
    description: subtitle || intro || title,
    start_url: "./",
    scope: "./",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: normalizeStandardHex(brandAccent, "#1456b8"),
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

  // 5b. Emit RSS 2.0 feed.xml for feed readers (such as LSL Wire Reader)
  const rssItemsXml = pageEntries
    .slice(0, 50)
    .map((entry) => {
      const linkRel = `./${entry.slug}.html`;
      const descText = entry.summary || entry.title;
      return `    <item>
      <title>${escapeHtml(entry.title)}</title>
      <link>${escapeHtml(linkRel)}</link>
      <guid isPermaLink="false">${escapeHtml(entry.slug)}</guid>
      <description>${escapeHtml(descText)}</description>
    </item>`;
    })
    .join("\n");
  files["feed.xml"] = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>${escapeHtml(title)}</title>
    <link>./index.html</link>
    <description>${escapeHtml(subtitle || intro || title)}</description>
${rssItemsXml}
  </channel>
</rss>
`;

  // Emit robots.txt, sitemap.xml, and optional CNAME
  const validCustomDomain = validateCustomDomain(opts.customDomain);
  if (validCustomDomain) {
    files["CNAME"] = `${validCustomDomain}\n`;
  }
  const siteBase = validCustomDomain ? `https://${validCustomDomain}` : ".";
  const sitemapBasePrefix = validCustomDomain ? `https://${validCustomDomain}` : ".";
  const sitemapLocs = [
    `${sitemapBasePrefix}/`,
    ...pageEntries
      .filter((entry) => entry.slug !== "home")
      .map((entry) => `${sitemapBasePrefix}/${encodeURIComponent(entry.slug)}.html`),
  ];

  files["robots.txt"] = `User-agent: *\nAllow: /\nSitemap: ${siteBase}/sitemap.xml\n`;
  files["sitemap.xml"] = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${sitemapLocs
    .map((loc) => `  <url><loc>${escapeHtml(loc)}</loc></url>`)
    .join("\n")}\n</urlset>\n`;

  // Optional source files only if explicitly requested
  if (opts.includeSourceFiles === true) {
    const rawThings = Array.isArray(rawSnapshot.things) ? rawSnapshot.things : [];
    const filteredThings = rawThings.filter(isStandardPublicItem);
    const visibleIds = new Set(filteredThings.map((t) => String(t.id || "")));
    const cleanRevs = {};
    if (rawSnapshot.revisions && typeof rawSnapshot.revisions === "object") {
      for (const [k, v] of Object.entries(rawSnapshot.revisions)) {
        if (visibleIds.has(k)) cleanRevs[k] = v;
      }
    }
    const snapshotForOutput = {
      ...rawSnapshot,
      things: filteredThings,
      ...(Array.isArray(rawSnapshot.allThings)
        ? { allThings: rawSnapshot.allThings.filter(isStandardPublicItem) }
        : {}),
      ...(Array.isArray(rawSnapshot.inventory)
        ? { inventory: rawSnapshot.inventory.filter(isStandardPublicItem) }
        : {}),
      revisions: cleanRevs,
      log: [],
    };
    files["snapshot.json"] = `${JSON.stringify(sanitizeSnapshotValue(snapshotForOutput, knownSecrets), null, 2)}\n`;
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

  // Offline sw.js
  const precacheRelPaths = ["./", ...Object.keys(files).map((k) => `./${k}`)];
  files["sw.js"] = `const CACHE_NAME = "site-static-v1";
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

function buildWikiDesignStaticCss(designKey) {
  if (designKey === "wikipedia") {
    return `
      :root { color-scheme: light dark; --bg: #f8f9fa; --paper: #ffffff; --surface: #eaecf0; --ink: #202122; --muted: #54595d; --border: #a2a9b1; --border-soft: #eaecf0; --link: #3366cc; --redlink: #ba0000; }
      @media (prefers-color-scheme: dark) { :root { --bg: #111214; --paper: #18191c; --surface: #202226; --ink: #eaecf0; --muted: #a2a9b1; --border: #3a3f47; --border-soft: #2a2d33; --link: #7cb3ff; --redlink: #f87171; } }
      *, *::before, *::after { box-sizing: border-box; }
      body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--ink); line-height: 1.6; }
      .wp-header { background: var(--paper); border-bottom: 1px solid var(--border-soft); padding: 0.75rem 1.25rem; }
      .wp-header-inner { max-width: 82rem; margin: 0 auto; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.5rem 1rem; }
      .wp-brand { font-family: Georgia, serif; font-size: 1.35rem; font-weight: 700; color: var(--ink); text-decoration: none; }
      .wp-shell { max-width: 82rem; margin: 0 auto; padding: 1rem 1.25rem 2.5rem; display: grid; grid-template-columns: 14.5rem minmax(0, 1fr) 15rem; gap: 1.25rem; align-items: start; }
      .wp-sidebar, .wp-toc { background: var(--paper); border: 1px solid var(--border-soft); padding: 0.85rem; font-size: 0.9rem; }
      .wp-toc { position: sticky; top: 1rem; }
      .wp-sidebar ul, .wiki-toc-list { list-style: none; padding: 0; margin: 0; display: grid; gap: 0.25rem; }
      .wp-sidebar a, .wiki-toc-list a, .wp-main a { color: var(--link); }
      .wp-main { background: var(--paper); border: 1px solid var(--border-soft); padding: 1.25rem 1.65rem; min-width: 0; }
      .wp-tabs { display: flex; gap: 0.25rem; border-bottom: 1px solid var(--border); margin-bottom: 1rem; }
      .wp-tab { padding: 0.45rem 0.85rem; text-decoration: none; color: var(--link); }
      .wp-tab[aria-current="page"] { font-weight: 700; color: var(--ink); border: 1px solid var(--border); border-bottom: 1px solid var(--paper); margin-bottom: -1px; }
      .wp-infobox { float: right; margin: 0 0 1rem 1.25rem; width: min(100%, 18rem); border-collapse: collapse; background: var(--bg); border: 1px solid var(--border); font-size: 0.86rem; }
      .wp-infobox th, .wp-infobox td { padding: 0.35rem 0.55rem; border-top: 1px solid var(--border-soft); text-align: left; }
      .wikilink-missing { color: var(--redlink); text-decoration: underline dashed var(--redlink); }
      .wp-cards { display: grid; gap: 0.85rem; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); }
      .wp-card { border: 1px solid var(--border-soft); background: var(--bg); padding: 0.85rem 1rem; }
      @media (max-width: 960px) { .wp-shell { grid-template-columns: 1fr; } .wp-toc { position: static; order: -1; } .wp-infobox { float: none; margin: 0 0 1rem; width: 100%; } }
    `.trim();
  }
  if (designKey === "dokuwiki") {
    return `
      :root { color-scheme: light dark; --bg: #fbfaf9; --paper: #ffffff; --surface: #f3f2ef; --ink: #222222; --muted: #595959; --border: #d6d4cf; --link: #2b73b7; --redlink: #c92a2a; }
      @media (prefers-color-scheme: dark) { :root { --bg: #111214; --paper: #18191c; --surface: #202226; --ink: #f3f4f6; --muted: #b6bcc8; --border: #343840; --link: #60a5fa; --redlink: #f87171; } }
      *, *::before, *::after { box-sizing: border-box; }
      body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--ink); line-height: 1.62; }
      .dw-header { background: var(--paper); border-bottom: 2px solid var(--border); padding: 0.85rem 1.25rem; }
      .dw-breadcrumbs { padding: 0.5rem 1.25rem; font-size: 0.86rem; background: var(--surface); border-bottom: 1px solid var(--border); color: var(--muted); }
      .dw-shell { max-width: 78rem; margin: 0 auto; padding: 1.15rem 1.25rem 2.5rem; display: grid; grid-template-columns: 15rem minmax(0, 1fr) 14rem; gap: 1.25rem; align-items: start; }
      .dw-sidebar, .dw-toc { background: var(--paper); border: 1px solid var(--border); padding: 0.85rem; font-size: 0.9rem; }
      .dw-sidebar ul, .wiki-toc-list { list-style: none; padding: 0; margin: 0; display: grid; gap: 0.2rem; }
      .dw-sidebar li { padding-left: 0.65rem; border-left: 2px solid var(--border); }
      .dw-main { background: var(--paper); border: 1px solid var(--border); padding: 1.35rem 1.65rem; min-width: 0; }
      .dw-main h1, .dw-main h2, .dw-main h3 { border-bottom: 1px solid var(--border); padding-bottom: 0.25rem; }
      a { color: var(--link); }
      .wikilink-missing { color: var(--redlink); text-decoration: underline dashed var(--redlink); }
      @media (max-width: 960px) { .dw-shell { grid-template-columns: 1fr; } .dw-toc { order: -1; } }
    `.trim();
  }
  if (designKey === "c2wiki") {
    return `
      :root { color-scheme: light dark; --bg: #fafaf7; --paper: #ffffff; --surface: #f3f2ec; --ink: #1f1f1f; --muted: #555555; --border: #cccccc; --link: #003399; --redlink: #b91c1c; }
      @media (prefers-color-scheme: dark) { :root { --bg: #111214; --paper: #18191c; --surface: #202226; --ink: #f3f4f6; --muted: #b6bcc8; --border: #343840; --link: #93c5fd; --redlink: #f87171; } }
      *, *::before, *::after { box-sizing: border-box; }
      body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--ink); line-height: 1.65; }
      .c2-wrap { max-width: 50rem; margin: 1.5rem auto; background: var(--paper); border: 1px solid var(--border); padding: 1.5rem 2rem; }
      .c2-wrap hr { border: none; border-top: 1px solid var(--border); margin: 1.15rem 0; }
      .c2-title { font-family: Georgia, serif; margin: 0 0 0.25rem; }
      .c2-title a { color: var(--ink); text-decoration: none; border-bottom: 1px dotted var(--muted); }
      .c2-footer-links { display: flex; flex-wrap: wrap; gap: 0.75rem 1.25rem; font-size: 0.92rem; }
      a { color: var(--link); }
      .wikilink-missing { color: var(--redlink); text-decoration: underline dashed var(--redlink); }
    `.trim();
  }
  if (designKey === "vintage-web-1996") {
    return `
      :root { color-scheme: light; }
      *, *::before, *::after { box-sizing: border-box; }
      body { margin: 0; background: #c0c0c0; color: #000000; font-family: "Times New Roman", Georgia, serif; padding: 0.75rem; }
      .v96-browser { max-width: 64rem; margin: 0 auto; background: #c0c0c0; border: 2px outset #ffffff; padding: 0.45rem; }
      .v96-titlebar { background: #000080; color: #ffffff; font-family: system-ui, sans-serif; font-weight: 700; font-size: 0.85rem; padding: 0.3rem 0.55rem; margin-bottom: 0.35rem; }
      .v96-toolbar { display: flex; flex-wrap: wrap; gap: 0.35rem; margin-bottom: 0.4rem; font-family: system-ui, sans-serif; font-size: 0.82rem; }
      .v96-btn { padding: 0.25rem 0.6rem; background: #c0c0c0; color: #000000; text-decoration: none; border: 2px outset #ffffff; font-weight: 700; }
      .v96-location { flex: 1 1 16rem; background: #ffffff; border: 2px inset #808080; padding: 0.25rem 0.5rem; font-family: "Courier New", monospace; }
      .v96-viewport { background: #ffffff; border: 2px inset #808080; padding: 0.85rem; }
      .v96-layout-table { width: 100%; border-collapse: collapse; }
      .v96-nav-cell { width: 14rem; vertical-align: top; background: #f5f5dc; border: 1px solid #808080; padding: 0.65rem; }
      .v96-main-cell { vertical-align: top; padding: 0.5rem 0.9rem; }
      .v96-viewport a { color: #0000ee; text-decoration: underline; }
      .v96-viewport a:visited { color: #551a8b; }
      .wikilink-missing { color: #cc0000; }
      @media (max-width: 720px) { .v96-layout-table, .v96-layout-table tbody, .v96-layout-table tr, .v96-nav-cell, .v96-main-cell { display: block; width: 100%; } }
    `.trim();
  }
  return `
    :root { color-scheme: dark; }
    *, *::before, *::after { box-sizing: border-box; }
    body { margin: 0; background: #030a04; color: #33ff66; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; line-height: 1.55; padding: 0.75rem; }
    .crt-screen { max-width: 76rem; margin: 0 auto; background: #051107; border: 2px solid #1b9e3e; }
    .crt-topbar, .crt-cmd-bar { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.5rem; padding: 0.55rem 0.85rem; border-bottom: 1px solid #1b9e3e; background: #07180a; }
    .crt-cmd-btn { padding: 0.35rem 0.75rem; border: 1px solid #33ff66; background: #051107; color: #33ff66; text-decoration: none; font-weight: 700; text-transform: uppercase; }
    .crt-split { display: grid; grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr); min-height: 68vh; }
    .crt-doc-pane { padding: 1rem 1.2rem; border-right: 1px solid #1b9e3e; min-width: 0; }
    .crt-index-pane { padding: 1rem; background: #040d06; min-width: 0; }
    .crt-index-list { list-style: none; padding: 0; margin: 0; display: grid; gap: 0.25rem; }
    .crt-index-list a { display: flex; justify-content: space-between; padding: 0.4rem 0.55rem; color: #99ffb3; text-decoration: none; }
    .crt-index-list a[aria-current="page"] { background: #33ff66; color: #051107; font-weight: 700; }
    a { color: #99ffb3; }
    .wikilink-missing { color: #ffcc66; text-decoration: underline dashed #ffcc66; }
    @media (max-width: 820px) { .crt-split { grid-template-columns: 1fr; } .crt-doc-pane { border-right: none; border-bottom: 1px solid #1b9e3e; } }
  `.trim();
}

function renderWikiDesignStaticHtml({
  designKey,
  title,
  subtitle,
  intro,
  pageEntries,
  targetEntry,
  bodyHtml,
  tocItems,
  backlinksHtml,
  isHome,
}) {
  const css = buildWikiDesignStaticCss(designKey);
  const homeHref = isHome ? "./index.html" : "../index.html";
  const pageHref = (slug) =>
    isHome ? `./p/${encodeURIComponent(slug)}.html` : `./${encodeURIComponent(slug)}.html`;
  const manifestHref = isHome ? "./manifest.webmanifest" : "../manifest.webmanifest";
  const iconHref = isHome ? "./assets/pwa-icon.svg" : "../assets/pwa-icon.svg";
  const docTitle = isHome ? title : `${targetEntry.title} — ${title}`;
  const pageTitle = isHome ? title : targetEntry.title;
  const tocHtml =
    Array.isArray(tocItems) && tocItems.length > 0
      ? `<ul class="wiki-toc-list">${tocItems
          .map((item) => {
            const lvl = Array.isArray(item) ? item[0] : item.level;
            const txt = Array.isArray(item) ? item[1] : item.text;
            const anchor = Array.isArray(item) ? item[2] : item.anchor;
            return `<li class="toc-l${Number(lvl) || 2}"><a href="#${escapeHtml(anchor)}">${escapeHtml(txt)}</a></li>`;
          })
          .join("")}</ul>`
      : "";
  const indexLinks = pageEntries
    .map((e) => {
      const isCur = !isHome && targetEntry?.slug === e.slug;
      return `<li><a href="${escapeHtml(pageHref(e.slug))}"${isCur ? ' aria-current="page"' : ""}>${escapeHtml(e.title)}</a></li>`;
    })
    .join("");

  let inner = "";
  if (designKey === "wikipedia") {
    const infobox =
      !isHome && targetEntry
        ? `<table class="wp-infobox"><tbody><tr><th>Kind</th><td>${escapeHtml(targetEntry.rec.kind || "article")}</td></tr><tr><th>Section</th><td>${escapeHtml(targetEntry.rec.roomId || "main")}</td></tr></tbody></table>`
        : "";
    const cards = isHome
      ? `<div class="wp-cards">${pageEntries
          .map(
            (e) =>
              `<article class="wp-card"><h3><a href="${escapeHtml(pageHref(e.slug))}">${escapeHtml(e.title)}</a></h3></article>`,
          )
          .join("")}</div>`
      : "";
    inner = `<header class="wp-header"><div class="wp-header-inner"><a class="wp-brand" href="${escapeHtml(homeHref)}">${escapeHtml(title)}</a>${subtitle ? `<span>${escapeHtml(subtitle)}</span>` : ""}</div></header>
    <div class="wp-shell">
      <aside class="wp-sidebar" aria-label="Index"><p><a href="${escapeHtml(homeHref)}"${isHome ? ' aria-current="page"' : ""}>Main Page</a></p><ul>${indexLinks}</ul></aside>
      <main class="wp-main">
        <nav class="wp-tabs"><a class="wp-tab" href="${escapeHtml(isHome ? homeHref : pageHref(targetEntry.slug))}" aria-current="page">Read</a><a class="wp-tab" href="#history">History</a></nav>
        <h1>${escapeHtml(pageTitle)}</h1>
        ${infobox}
        ${bodyHtml || `<p>${escapeHtml(intro || "")}</p>`}
        ${cards}
        <section id="history">${backlinksHtml}</section>
      </main>
      <aside class="wp-toc" aria-label="Contents"><h2>Contents</h2>${tocHtml || "<p>Overview</p>"}</aside>
    </div>`;
  } else if (designKey === "dokuwiki") {
    inner = `<header class="dw-header"><a href="${escapeHtml(homeHref)}"><strong>${escapeHtml(title)}</strong></a></header>
    <nav class="dw-breadcrumbs" aria-label="Breadcrumb">Trace: <a href="${escapeHtml(homeHref)}">${escapeHtml(title)}</a>${!isHome ? ` &rsaquo; <span>${escapeHtml(pageTitle)}</span>` : ""}</nav>
    <div class="dw-shell">
      <aside class="dw-sidebar" aria-label="Namespaces"><h2>Namespaces</h2><ul>${indexLinks}</ul></aside>
      <main class="dw-main"><h1>${escapeHtml(pageTitle)}</h1>${bodyHtml || `<p>${escapeHtml(intro || "")}</p>`}${backlinksHtml}</main>
      <aside class="dw-toc" aria-label="Table of Contents"><h2>Table of Contents</h2>${tocHtml || "<p>Overview</p>"}</aside>
    </div>`;
  } else if (designKey === "c2wiki") {
    inner = `<main class="c2-wrap">
      <h1 class="c2-title"><a href="#backlinks">${escapeHtml(pageTitle)}</a></h1>
      <hr />
      <article>${bodyHtml || `<p>${escapeHtml(intro || "")}</p>`}</article>
      ${isHome ? `<hr /><section id="recent-changes"><h2>RecentChanges</h2><ul>${indexLinks}</ul></section>` : ""}
      <hr />
      <section id="backlinks">${backlinksHtml || "<h2>Backlinks</h2><p>None.</p>"}</section>
      <hr />
      <footer class="c2-footer-links"><a href="${escapeHtml(homeHref)}#recent-changes">RecentChanges</a><a href="${escapeHtml(homeHref)}">FindPage</a></footer>
    </main>`;
  } else if (designKey === "vintage-web-1996") {
    inner = `<div class="v96-browser">
      <div class="v96-titlebar">${escapeHtml(title)} - Netscape</div>
      <div class="v96-toolbar"><a class="v96-btn" href="${escapeHtml(homeHref)}">Back</a><a class="v96-btn" href="${escapeHtml(homeHref)}">Home</a><span class="v96-location">Location: http://www.example.org/${isHome ? "" : `${escapeHtml(targetEntry.slug)}.html`}</span></div>
      <div class="v96-viewport">
        <table class="v96-layout-table"><tbody><tr>
          <td class="v96-nav-cell"><strong>Directory</strong><ul><li><a href="${escapeHtml(homeHref)}">Home</a></li>${indexLinks}</ul></td>
          <td class="v96-main-cell"><h1>${escapeHtml(pageTitle)}</h1><hr />${bodyHtml || `<p>${escapeHtml(intro || "")}</p>`}<hr />${backlinksHtml}</td>
        </tr></tbody></table>
      </div>
    </div>`;
  } else {
    const crtIndex = pageEntries
      .map((e, i) => {
        const cur = !isHome && targetEntry?.slug === e.slug;
        return `<li><a href="${escapeHtml(pageHref(e.slug))}"${cur ? ' aria-current="page"' : ""}><span>${String(i + 1).padStart(2, "0")} ${escapeHtml(e.title)}</span></a></li>`;
      })
      .join("");
    inner = `<div class="crt-screen">
      <header class="crt-topbar"><span>DOCUMENT RETRIEVAL SYSTEM // ${escapeHtml(title)}</span><span>DOCS: ${pageEntries.length}</span></header>
      <nav class="crt-cmd-bar"><a class="crt-cmd-btn" href="#doc-top">Top</a><a class="crt-cmd-btn" href="${escapeHtml(homeHref)}">+Page</a><a class="crt-cmd-btn" href="${escapeHtml(homeHref)}">-Page</a><a class="crt-cmd-btn" href="#doc-top">+Half</a><a class="crt-cmd-btn" href="#doc-top">-Half</a><a class="crt-cmd-btn" href="#whole-document-list">Search</a></nav>
      <div class="crt-split">
        <main id="doc-top" class="crt-doc-pane"><h1>${escapeHtml(pageTitle)}</h1>${bodyHtml || `<p>${escapeHtml(intro || "")}</p>`}${backlinksHtml}</main>
        <aside id="whole-document-list" class="crt-index-pane"><p>Whole-Document List (${pageEntries.length})</p><ul class="crt-index-list">${crtIndex}</ul></aside>
      </div>
    </div>`;
  }

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(docTitle)}</title>
  <link rel="manifest" href="${escapeHtml(manifestHref)}" />
  <link rel="alternate" type="application/rss+xml" title="${escapeHtml(docTitle)} RSS Feed" href="${escapeHtml(isHome ? "./feed.xml" : "../feed.xml")}" />
  <link rel="icon" href="${escapeHtml(iconHref)}" type="image/svg+xml" />
  <style>${css}</style>
</head>
<body>
  ${inner}
</body>
</html>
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

  const rawDesign = String(
    opts.design || opts.themePreset || scene.design || blueprint.design || rawSnapshot.design || "",
  )
    .trim()
    .toLowerCase();
  const wikiDesignKey = resolveStaticWikiDesign(rawDesign);
  const deploySurface = normalizeStaticSurface(
    opts.deploySurface ||
      scene.deploySurface ||
      blueprint.deploySurface ||
      rawSnapshot.deploySurface ||
      (opts.sitePresentation === "standard-web" ||
      rawDesign === "corporate-wiki" ||
      rawDesign === "docs-handbook"
        ? "web"
        : "hybrid"),
  );
  const templateName = String(
    opts.template || scene.template || blueprint.template || rawSnapshot.template || "",
  ).trim();
  const customTemplateHtml = String(
    opts.customTemplateHtml || rawSnapshot.customTemplateHtml || rawSnapshot.templates?.page || "",
  ).trim();
  const talRenderFn =
    typeof opts.renderSiteWithTalMetal === "function"
      ? opts.renderSiteWithTalMetal
      : typeof globalThis.__lslTalMetalRenderer === "function"
        ? globalThis.__lslTalMetalRenderer
        : null;
  const talContextFn =
    typeof opts.buildTalMetalContext === "function"
      ? opts.buildTalMetalContext
      : typeof globalThis.__lslTalMetalContextBuilder === "function"
        ? globalThis.__lslTalMetalContextBuilder
        : null;
  const isStandardWeb = opts.sitePresentation === "standard-web";
  const wantsTalMetal =
    !isStandardWeb &&
    (Boolean(customTemplateHtml) ||
      Boolean(templateName) ||
      rawDesign === "corporate-wiki" ||
      rawDesign === "docs-handbook" ||
      (deploySurface === "web" && !wikiDesignKey));
  const useTalMetal = Boolean(wantsTalMetal && talRenderFn);
  const effectiveStaticWikiDesign =
    wikiDesignKey || (wantsTalMetal && !talRenderFn ? "dokuwiki" : "");
  const defaultTitle = isStandardWeb ? "Website" : effectiveStaticWikiDesign || useTalMetal ? "Wiki" : "LSL Static Site";

  const title = scrubHostAndSecrets(
    String(opts.title || opts.siteTitle || scene.title || blueprint.title || rawSnapshot.title || defaultTitle),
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

  if (isStandardWeb) {
    return compileStandardWebStaticBundle(opts, {
      knownSecrets,
      scene,
      blueprint,
      rawSnapshot,
      title,
      subtitle,
      intro,
    });
  }

  const rawSponsorCandidate = scrubHostAndSecrets(
    String(opts.sponsorUrl || rawSnapshot.sponsorUrl || "").trim().slice(0, 512),
    knownSecrets,
  );
  const safeSponsorUrl = isSafeHttpUrl(rawSponsorCandidate) ? rawSponsorCandidate : "";
  const staticFooterHtml = safeSponsorUrl
    ? `\n    <footer class="static-footer"><a href="${escapeHtml(safeSponsorUrl)}" target="_blank" rel="noopener noreferrer">Support This Project</a></footer>`
    : "";

  const files = {};

  // 1. Emit PWA icon + generated R2 assets (clean white-label monogram when wikiDesignKey is active)
  files["assets/pwa-icon.svg"] = wikiDesignKey
    ? buildStandardMonogramSvg(title, String(opts.brandAccent || "#1d4ed8"))
    : DEFAULT_PWA_ICON_SVG;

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

  const isStaticCommentRecord = (item) => {
    const kind = String(item?.kind || "").trim().toLowerCase();
    if (kind === "comment" || kind === "reply") return true;
    const p = item?.properties || item?.props || {};
    return Boolean((p["target-slug"] || p.targetSlug || p["post-slug"] || p.postSlug) && kind !== "post" && kind !== "article" && kind !== "wikipage" && kind !== "page");
  };

  const contentRecords = rawRecords.filter(
    (item) =>
      isPublicBundleItem(item) &&
      !isStaticCommentRecord(item) &&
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
    for (const mediaKey of ["photo", "avatar", "image"]) {
      const rawVal = safeProps[mediaKey];
      if (typeof rawVal === "string" && DATA_IMAGE_URI_RE.test(rawVal)) {
        const mediaRel = extractDataImageToBundleAsset(rawVal, files);
        if (mediaRel) safeProps[mediaKey] = `./${mediaRel}`;
      }
    }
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
    const matchedSafeRec = safeRecords.find((r) => r.id === entry.safeId);
    const entryPhotoRel = [
      matchedSafeRec?.properties?.photo,
      matchedSafeRec?.properties?.avatar,
      matchedSafeRec?.properties?.image,
    ].find(
      (u) =>
        typeof u === "string" &&
        (isSafeHttpUrl(u) || (u.startsWith("./") && !u.includes(".."))),
    );
    const entryPhotoSrc = entryPhotoRel
      ? entryPhotoRel.startsWith("./assets/")
        ? `.${entryPhotoRel}`
        : entryPhotoRel
      : "";
    const entryPhotoHtml = entryPhotoSrc
      ? `<p><img class="room-plate" src="${escapeHtml(entryPhotoSrc)}" alt="${escapeHtml(entry.title)}" style="max-inline-size:12rem;border-radius:8px"></p>`
      : "";

    const recRevisions = Array.isArray(rawSnapshot?.revisions?.[entry.safeId])
      ? rawSnapshot.revisions[entry.safeId]
      : Array.isArray(rawSnapshot?.revisions?.[entry.rec.id])
        ? rawSnapshot.revisions[entry.rec.id]
        : [];
    const talPageData = useTalMetal
      ? talContextFn
        ? talContextFn({
            title,
            subtitle,
            intro,
            things: pageEntries.map((pe) => ({
              id: pe.safeId,
              slug: pe.slug,
              name: pe.title,
              roomId: pe.rec?.roomId || "general",
              kind: pe.rec?.kind || "WikiPage",
              properties: {
                ...(pe.rec?.properties || {}),
                slug: pe.slug,
                title: pe.title,
                body: pe.body,
              },
            })),
            allThings: safeRecords,
            routes: Array.isArray(blueprint?.routes) ? blueprint.routes : [],
            record: matchedSafeRec || entry.rec,
            revisions: recRevisions,
            siteVersion: Number(rawSnapshot?.version ?? opts.siteVersion ?? 1),
            sponsorUrl: safeSponsorUrl,
            staticMode: true,
            isHome: false,
          })
        : buildStaticTalContext({
            title,
            subtitle,
            intro,
            pageEntries,
            blueprint,
            targetEntry: entry,
            bodyHtml: `${entryPhotoHtml}${bodyHtml || `<p>${escapeHtml(fallbackDesc)}</p>`}`,
            tocItems,
            backlinksList: blList.map((b) => {
              const srcEntry = entryById.get(b.id);
              const targetSlug =
                srcEntry?.slug ||
                slugByTargetKey.get(normalizeLookupKey(b.slug || b.id)) ||
                normalizeLookupKey(b.slug || b.id);
              return {
                id: b.id,
                slug: targetSlug,
                title: srcEntry ? srcEntry.title : b.title || b.name || targetSlug,
              };
            }),
            revisions: recRevisions,
            siteVersion: Number(rawSnapshot?.version ?? opts.siteVersion ?? 1),
            safeSponsorUrl,
            knownSecrets,
            isHome: false,
          })
      : null;

    const pageHtml = useTalMetal
      ? talRenderFn({
          templateName,
          customTemplateHtml,
          designKey: rawDesign,
          layoutName: talPageData?.layoutName || "sidebar-toc",
          context: talPageData?.context || {},
        })
      : effectiveStaticWikiDesign
        ? renderWikiDesignStaticHtml({
          designKey: effectiveStaticWikiDesign,
          title,
          subtitle,
          intro,
          pageEntries,
          targetEntry: entry,
          bodyHtml: `${entryPhotoHtml}${bodyHtml || `<p>${escapeHtml(fallbackDesc)}</p>`}`,
          tocItems,
          backlinksHtml,
          isHome: false,
        })
      : `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(entry.title)} — ${escapeHtml(title)}</title>
  <link rel="manifest" href="../manifest.webmanifest">
  <link rel="alternate" type="application/rss+xml" title="${escapeHtml(title)} RSS Feed" href="../feed.xml">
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
    ${entryPhotoHtml}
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

  const homeEntry =
    pageEntries.find((e) => e.slug === "home" || e.slug === "welcome") || pageEntries[0] || null;
  const homeBodyHtml =
    (effectiveStaticWikiDesign || useTalMetal) && homeEntry
      ? renderMarkdown(homeEntry.body, safeRecords).replace(
          /href="#wiki\/([^"]+)"/gi,
          (_m, rawTarget) => {
            const key = normalizeLookupKey(rawTarget);
            const resolvedSlug = slugByTargetKey.get(key) || key || "index";
            return `href="./p/${escapeHtml(resolvedSlug)}.html"`;
          },
        )
      : "";

  const talHomeData = useTalMetal
    ? talContextFn
      ? talContextFn({
          title,
          subtitle,
          intro,
          things: pageEntries.map((pe) => ({
            id: pe.safeId,
            slug: pe.slug,
            name: pe.title,
            roomId: pe.rec?.roomId || "general",
            kind: pe.rec?.kind || "WikiPage",
            properties: {
              ...(pe.rec?.properties || {}),
              slug: pe.slug,
              title: pe.title,
              body: pe.body,
            },
          })),
          allThings: safeRecords,
          routes: Array.isArray(blueprint?.routes) ? blueprint.routes : [],
          revisions: [],
          siteVersion: Number(rawSnapshot?.version ?? opts.siteVersion ?? 1),
          sponsorUrl: safeSponsorUrl,
          staticMode: true,
          isHome: true,
        })
      : buildStaticTalContext({
          title,
          subtitle,
          intro,
          pageEntries,
          blueprint,
          targetEntry: homeEntry,
          bodyHtml: homeBodyHtml || (intro ? `<p>${escapeHtml(intro)}</p>` : ""),
          tocItems: homeEntry ? tocFn(homeEntry.body) : [],
          backlinksList: [],
          revisions: [],
          siteVersion: Number(rawSnapshot?.version ?? opts.siteVersion ?? 1),
          safeSponsorUrl,
          knownSecrets,
          isHome: true,
        })
    : null;

  const indexHtml = useTalMetal
    ? talRenderFn({
        templateName,
        customTemplateHtml,
        designKey: rawDesign,
        layoutName: talHomeData?.layoutName || "landing",
        context: talHomeData?.context || {},
      })
    : effectiveStaticWikiDesign
      ? renderWikiDesignStaticHtml({
        designKey: effectiveStaticWikiDesign,
        title,
        subtitle,
        intro,
        pageEntries,
        targetEntry: homeEntry,
        bodyHtml: homeBodyHtml || (intro ? `<p>${escapeHtml(intro)}</p>` : ""),
        tocItems: homeEntry ? tocFn(homeEntry.body) : [],
        backlinksHtml: "",
        isHome: true,
      })
    : `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
  <link rel="manifest" href="./manifest.webmanifest">
  <link rel="alternate" type="application/rss+xml" title="${escapeHtml(title)} RSS Feed" href="./feed.xml">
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
    short_name: title.slice(0, 12) || (wikiDesignKey ? "Wiki" : "LSL"),
    description: subtitle || intro || (wikiDesignKey ? title : "Portable #lang lsl static archive."),
    start_url: "./",
    scope: "./",
    display: "standalone",
    background_color: wikiDesignKey === "vintage-crt" ? "#051107" : "#111214",
    theme_color: wikiDesignKey === "vintage-crt" ? "#051107" : "#111214",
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

  // 5b. Emit RSS 2.0 feed.xml for feed readers (such as LSL Wire Reader)
  const rssItemsXml = pageEntries
    .slice(0, 50)
    .map((entry) => {
      const linkRel = `./p/${entry.slug}.html`;
      const descText = entry.excerpt || entry.summary || entry.title;
      return `    <item>
      <title>${escapeHtml(entry.title)}</title>
      <link>${escapeHtml(linkRel)}</link>
      <guid isPermaLink="false">${escapeHtml(entry.slug)}</guid>
      <description>${escapeHtml(descText)}</description>
    </item>`;
    })
    .join("\n");
  files["feed.xml"] = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>${escapeHtml(title)}</title>
    <link>./index.html</link>
    <description>${escapeHtml(subtitle || intro || title)}</description>
${rssItemsXml}
  </channel>
</rss>
`;

  // 6. Emit sanitized snapshot.json and optional world.lsl
  const omitSourceForWhiteLabel = Boolean(wikiDesignKey && opts.whiteLabel === true && opts.includeSourceFiles !== true);
  if (!omitSourceForWhiteLabel) {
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
