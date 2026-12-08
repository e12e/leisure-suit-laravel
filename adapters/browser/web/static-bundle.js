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

const STANDARD_HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const STANDARD_PRESETS = new Set(["clean-business", "editorial", "minimal-studio"]);
const CUSTOM_DOMAIN_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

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

function buildStandardWebCss(preset = "clean-business", brandAccent = "") {
  const normalizedPreset = STANDARD_PRESETS.has(String(preset || "").trim())
    ? String(preset).trim()
    : "clean-business";

  const presetDefaults = {
    "clean-business": {
      bg: "#f8fafc",
      paper: "#ffffff",
      surface: "#f1f5f9",
      ink: "#0f172a",
      muted: "#475569",
      border: "#cbd5e1",
      accent: "#1456b8",
      link: "#1456b8",
      darkBg: "#0f172a",
      darkPaper: "#1e293b",
      darkSurface: "#0b1120",
      darkInk: "#f8fafc",
      darkMuted: "#cbd5e1",
      darkBorder: "#334155",
      darkAccent: "#60a5fa",
      darkLink: "#93c5fd",
      headingFont: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
      bodyFont: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    },
    editorial: {
      bg: "#f8f7f3",
      paper: "#ffffff",
      surface: "#f1efe9",
      ink: "#1b1e23",
      muted: "#525866",
      border: "#d8d4c8",
      accent: "#0f766e",
      link: "#0f766e",
      darkBg: "#12141a",
      darkPaper: "#191c24",
      darkSurface: "#222633",
      darkInk: "#f1f5f9",
      darkMuted: "#cbd5e1",
      darkBorder: "#333b4d",
      darkAccent: "#5eead4",
      darkLink: "#5eead4",
      headingFont: 'Georgia, "Iowan Old Style", "Palatino Linotype", serif',
      bodyFont: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    },
    "minimal-studio": {
      bg: "#fafaf9",
      paper: "#ffffff",
      surface: "#f5f5f4",
      ink: "#18181b",
      muted: "#52525b",
      border: "#e4e4e7",
      accent: "#18181b",
      link: "#18181b",
      darkBg: "#09090b",
      darkPaper: "#18181b",
      darkSurface: "#27272a",
      darkInk: "#fafafa",
      darkMuted: "#a1a1aa",
      darkBorder: "#3f3f46",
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
    .services-section { margin-bottom: 2.5rem; }
    .services-section h2 { margin: 0 0 1rem; font-size: 1.45rem; }
    .services-grid {
      display: grid;
      gap: 1rem;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
    }
    .service-card {
      background: var(--paper);
      border: 1px solid var(--border);
      border-top: 3px solid var(--accent);
      border-radius: 0.6rem;
      padding: 1.25rem;
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
    }
    .service-card h3 { margin: 0; font-size: 1.15rem; }
    .service-price { margin: 0; font-weight: 700; font-size: 0.92rem; color: var(--link); }
    .service-summary { margin: 0; color: var(--muted); font-size: 0.96rem; }
    .service-action { margin: auto 0 0; padding-top: 0.4rem; }
    .service-link { display: inline-flex; align-items: center; min-height: 44px; font-weight: 600; text-decoration: none; }
    .service-link:hover { text-decoration: underline; }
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
      padding-block: 1.5rem 2.5rem;
      color: var(--muted);
      font-size: 0.92rem;
    }
    .footer-inner {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem 1.25rem;
    }
    .footer-inner p { margin: 0; }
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
  const serviceRecords = publicRecords.filter(
    (item) => !contentIdSet.has(item) && !isAuthOrUtilityProp(item),
  );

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
  const rawHeroUrl = scrubHostAndSecrets(String(opts.heroImageUrl || "").trim(), knownSecrets);
  if (rawHeroUrl.startsWith("asset:")) {
    const rawAssetId = rawHeroUrl.slice("asset:".length);
    const assetRel =
      assetPathById.get(rawAssetId) || assetPathBySafeId.get(sanitizeAssetSegment(rawAssetId));
    if (assetRel) resolvedHeroImg = `./${assetRel}`;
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

  const footerHtml = `<footer class="site-footer">
    <div class="container footer-inner">
      <p>&copy; ${escapeHtml(copyrightYear)} ${escapeHtml(copyrightName)}</p>
      ${safeContactEmail ? `<p><a href="${escapeHtml(`mailto:${safeContactEmail}`)}">${escapeHtml(safeContactEmail)}</a></p>` : ""}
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

  files["index.html"] = wrapHtml({
    docTitle: subtitle ? `${title} — ${subtitle}` : title,
    metaDescription: intro || subtitle || title,
    ogTitle: title,
    currentSlug: "home",
    mainHtml: `${heroHtml}\n    ${servicesHtml}\n    ${homeProseHtml}`,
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

  const isStandardWeb = opts.sitePresentation === "standard-web";
  const defaultTitle = isStandardWeb ? "Website" : "LSL Static Site";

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
