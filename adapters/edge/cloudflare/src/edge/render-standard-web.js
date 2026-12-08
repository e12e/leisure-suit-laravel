/**
 * White-Label Standard Website Renderer for client-homepage sites.
 * Renders clean marketing/studio HTML pages with zero game/LSL/MCP chrome.
 * Supports 4 anti-slop business presets (swiss-business, classic-editorial, warm-craft, minimal-studio)
 * plus legacy aliases (clean-business, editorial), generic LSL-driven Proof/FAQ/Contact/Footer sections,
 * WCAG AA brand contrast checking, readiness evaluation, and zero-script srcdoc preview generation.
 */

import { escapeHtml } from "./security.js";
import { renderMarkdown } from "../../../../browser/web/modes/markdown.js";
import { isSafeHttpUrl, isSafeMailto } from "../../../../browser/web/modes/helpers.js";

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

const PRESET_ALIASES = new Map([
  ["swiss-business", "swiss-business"],
  ["clean-business", "swiss-business"],
  ["classic-editorial", "classic-editorial"],
  ["editorial", "classic-editorial"],
  ["warm-craft", "warm-craft"],
  ["minimal-studio", "minimal-studio"],
]);

const PRESET_DEFAULTS = {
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

export function resolveStandardWebPreset(raw = "swiss-business") {
  const norm = String(raw || "").trim().toLowerCase();
  return PRESET_ALIASES.get(norm) || "swiss-business";
}

function normalizeHexColor(raw, fallback = "#1d4ed8") {
  const clean = String(raw || "").trim();
  if (!HEX_COLOR_RE.test(clean)) return fallback;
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

function linearizeChannel(byteVal) {
  const s = byteVal / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex) {
  const norm = normalizeHexColor(hex, "#1d4ed8");
  const r = linearizeChannel(parseInt(norm.slice(1, 3), 16));
  const g = linearizeChannel(parseInt(norm.slice(3, 5), 16));
  const b = linearizeChannel(parseInt(norm.slice(5, 7), 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function isLightHexColor(hex) {
  const norm = normalizeHexColor(hex, "#1d4ed8");
  const r = parseInt(norm.slice(1, 3), 16);
  const g = parseInt(norm.slice(3, 5), 16);
  const b = parseInt(norm.slice(5, 7), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.62;
}

export function checkBrandContrast(hex, bgHex = "#ffffff") {
  const fgRaw = String(hex || "").trim();
  const bgNorm = HEX_COLOR_RE.test(String(bgHex || "").trim())
    ? normalizeHexColor(bgHex, "#ffffff")
    : "#ffffff";
  if (!HEX_COLOR_RE.test(fgRaw)) {
    return {
      valid: false,
      ratio: 0,
      aaNormal: false,
      aaLarge: false,
      aaaNormal: false,
      foreground: "",
      background: bgNorm,
      warning: "Enter a valid 3- or 6-digit hex color (for example #1d4ed8).",
    };
  }
  const fgNorm = normalizeHexColor(fgRaw, "#1d4ed8");
  const l1 = relativeLuminance(fgNorm);
  const l2 = relativeLuminance(bgNorm);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  const ratio = Math.round(((lighter + 0.05) / (darker + 0.05)) * 100) / 100;
  const aaNormal = ratio >= 4.5;
  const aaLarge = ratio >= 3.0;
  const aaaNormal = ratio >= 7.0;
  return {
    valid: true,
    ratio,
    aaNormal,
    aaLarge,
    aaaNormal,
    foreground: fgNorm,
    background: bgNorm,
    warning: aaNormal
      ? ""
      : `Contrast ratio ${ratio}:1 against ${bgNorm} is below WCAG AA 4.5:1 for normal text.`,
  };
}

function extractInitials(title) {
  const words = String(title || "")
    .trim()
    .match(/[A-Za-z0-9]+/g);
  if (!words || words.length === 0) return "W";
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  return words[0].slice(0, 2).toUpperCase();
}

export function generateClientMonogramSvg(title, accentColor = "#1456b8") {
  const safeAccent = normalizeHexColor(accentColor, "#1456b8");
  const textColor = isLightHexColor(safeAccent) ? "#111827" : "#ffffff";
  const initials = extractInitials(title);
  const label = String(title || "Website").trim() || "Website";

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="${escapeHtml(label)}">
  <rect width="64" height="64" rx="14" fill="${safeAccent}"/>
  <rect x="4" y="4" width="56" height="56" rx="10" fill="none" stroke="${textColor}" stroke-opacity="0.22" stroke-width="2"/>
  <text x="32" y="40" text-anchor="middle" font-family="system-ui, -apple-system, Segoe UI, sans-serif" font-weight="700" font-size="24" letter-spacing="1" fill="${textColor}">${escapeHtml(initials)}</text>
</svg>
`;
}

export function resolveStandardWebCss(preset = "swiss-business", brandAccent = "") {
  const normalizedPreset = resolveStandardWebPreset(preset);
  const p = PRESET_DEFAULTS[normalizedPreset];
  const hasBrandAccent = HEX_COLOR_RE.test(String(brandAccent || "").trim());
  const lightAccent = hasBrandAccent ? normalizeHexColor(brandAccent, p.accent) : p.accent;
  const accentInk = isLightHexColor(lightAccent) ? "#111827" : "#ffffff";
  const darkAccent = p.darkAccent;
  const darkAccentInk = isLightHexColor(darkAccent) ? "#0f172a" : "#ffffff";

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
      --link: ${hasBrandAccent && !isLightHexColor(lightAccent) ? lightAccent : p.link};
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
      padding-inline: max(1rem, env(safe-area-inset-left, 0px)) max(1rem, env(safe-area-inset-right, 0px));
    }
    .skip-link {
      position: absolute;
      left: -9999px;
    }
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
    .brand-mark {
      display: inline-flex;
      width: 2rem;
      height: 2rem;
      flex: none;
    }
    .brand-mark svg {
      width: 100%;
      height: 100%;
      display: block;
    }
    .site-nav {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.25rem 0.5rem;
    }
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
    .site-nav a:hover {
      background: var(--surface);
      color: var(--link);
    }
    .site-nav a[aria-current="page"] {
      color: var(--link);
      font-weight: 700;
      background: var(--surface);
    }
    main {
      padding-block: 2rem 3rem;
    }
    h1, h2, h3 {
      font-family: var(--font-heading);
      color: var(--ink);
      line-height: 1.22;
      text-wrap: balance;
    }
    p, li { text-wrap: pretty; }
    a { color: var(--link); }
    a:focus-visible, button:focus-visible, summary:focus-visible {
      outline: 2px solid var(--link);
      outline-offset: 2px;
    }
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
    .hero h1 {
      margin: 0 0 0.5rem;
      font-size: clamp(1.85rem, 4.5vw, 2.75rem);
    }
    .hero-subtitle {
      margin: 0 0 0.75rem;
      font-size: 1.1rem;
      font-weight: 600;
      color: var(--muted);
    }
    .hero-intro {
      margin: 0 0 1.25rem;
      max-inline-size: 58ch;
      font-size: 1.05rem;
      color: var(--ink);
    }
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
    .services-section, .proof-section, .faq-section, .contact-band {
      margin-bottom: 2.5rem;
    }
    .services-section h2, .proof-section h2, .faq-section h2, .contact-band h2 {
      margin: 0 0 1rem;
      font-size: 1.45rem;
    }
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
    .service-card {
      border-top: 3px solid var(--accent);
    }
    .service-card h3 {
      margin: 0;
      font-size: 1.15rem;
    }
    .service-price {
      margin: 0;
      font-weight: 700;
      font-size: 0.92rem;
      color: var(--link);
    }
    .service-summary {
      margin: 0;
      color: var(--muted);
      font-size: 0.96rem;
    }
    .service-action {
      margin: auto 0 0;
      padding-top: 0.4rem;
    }
    .service-link {
      display: inline-flex;
      align-items: center;
      min-height: 44px;
      font-weight: 600;
      text-decoration: none;
    }
    .service-link:hover { text-decoration: underline; }
    .proof-quote {
      margin: 0;
      font-style: italic;
      color: var(--ink);
    }
    .proof-author {
      margin: auto 0 0;
      font-size: 0.9rem;
      font-weight: 600;
      color: var(--muted);
    }
    .faq-list {
      display: grid;
      gap: 0.65rem;
    }
    .faq-item {
      background: var(--paper);
      border: 1px solid var(--border);
      border-radius: 0.5rem;
      padding: 0.65rem 1rem;
    }
    .faq-item summary {
      cursor: pointer;
      font-weight: 700;
      min-height: 44px;
      display: flex;
      align-items: center;
    }
    .faq-answer {
      margin: 0.45rem 0 0.25rem;
      color: var(--muted);
      max-inline-size: 65ch;
    }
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
      margin-bottom: 2rem;
    }
    .prose h1 {
      margin: 0 0 0.65rem;
      font-size: clamp(1.65rem, 4vw, 2.25rem);
    }
    .page-summary {
      margin: 0 0 1.25rem;
      font-size: 1.08rem;
      color: var(--muted);
      border-bottom: 1px solid var(--border);
      padding-bottom: 1rem;
    }
    .prose h2, .prose h3 {
      margin-top: 1.5rem;
      margin-bottom: 0.5rem;
    }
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
    .footer-col h3 {
      margin: 0 0 0.45rem;
      font-size: 0.88rem;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--ink);
    }
    .footer-links {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 0.2rem;
    }
    .footer-links a {
      display: inline-flex;
      align-items: center;
      min-height: 36px;
      text-decoration: none;
    }
    .footer-links a:hover { text-decoration: underline; }
    .footer-col p { margin: 0.25rem 0; }
    @media (max-width: 640px) {
      .hero-has-media { grid-template-columns: 1fr; }
      .header-inner { gap: 0.5rem; }
    }
  `.trim();
}

function isSafeLinkOrRelative(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return false;
  if (isSafeHttpUrl(trimmed)) return true;
  if (trimmed.startsWith("#")) return true;
  if (trimmed.startsWith("./") && !trimmed.includes("..")) return true;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  if (trimmed.toLowerCase().startsWith("mailto:") && isSafeMailto(trimmed.slice(7))) return true;
  return false;
}

function isSafeHeroImageUrl(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return false;
  if (isSafeHttpUrl(trimmed)) return true;
  if (trimmed.startsWith("./") && !trimmed.includes("..")) return true;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  if (/^data:image\/(?:png|webp|jpeg|svg\+xml);/i.test(trimmed)) return true;
  return false;
}

function isPublishedItem(item) {
  if (!item || typeof item !== "object") return false;
  const pubVal = item.properties?.published ?? item.props?.published;
  return pubVal !== false;
}

function getProp(item, key, camelKey = "") {
  const props = item?.properties || item?.props || {};
  if (props[key] !== undefined && props[key] !== null) return props[key];
  if (camelKey && props[camelKey] !== undefined && props[camelKey] !== null) return props[camelKey];
  if (item?.[key] !== undefined && item?.[key] !== null) return item[key];
  if (camelKey && item?.[camelKey] !== undefined && item?.[camelKey] !== null) return item[camelKey];
  return undefined;
}

function pageSlugFor(page, idx = 0) {
  const raw = String(getProp(page, "slug") || page?.id || `page-${idx + 1}`).trim().toLowerCase();
  const safe = raw.replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  return safe || `page-${idx + 1}`;
}

function pageTitleFor(page) {
  return String(getProp(page, "title") || page?.name || page?.id || "Page").trim();
}

function pageNavLabelFor(page) {
  return String(getProp(page, "nav-label", "navLabel") || pageTitleFor(page)).trim();
}

function pageNavOrderFor(page, idx = 0) {
  const raw = Number(getProp(page, "nav-order", "navOrder"));
  return Number.isFinite(raw) ? raw : 1000 + idx;
}

function sortPublicPages(pages) {
  const visible = (Array.isArray(pages) ? pages : []).filter(isPublishedItem);
  return visible
    .map((page, idx) => ({ page, idx, order: pageNavOrderFor(page, idx), title: pageTitleFor(page) }))
    .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title) || a.idx - b.idx)
    .map((entry) => entry.page);
}

function buildPageHref({ slug, baseSitePath, rootRelativeLinks }) {
  const cleanBase = String(baseSitePath || "").replace(/\/+$/, "");
  const cleanSlug = String(slug || "").trim().toLowerCase();
  if (cleanSlug === "home") {
    return rootRelativeLinks ? "./index.html" : cleanBase || "./";
  }
  const encoded = encodeURIComponent(cleanSlug || "page");
  return rootRelativeLinks ? `./${encoded}.html` : `${cleanBase}/p/${encoded}`;
}

function rewriteStandardMarkdownHtml(html, pages, { baseSitePath, rootRelativeLinks }) {
  const slugByKey = new Map();
  for (let i = 0; i < pages.length; i += 1) {
    const p = pages[i];
    const s = pageSlugFor(p, i);
    for (const candidate of [s, p?.id, pageTitleFor(p), p?.name]) {
      const key = String(candidate || "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
      if (key && !slugByKey.has(key)) slugByKey.set(key, s);
    }
  }
  return String(html || "")
    .replace(/href="#wiki\/([^"]+)"/gi, (_m, rawSlug) => {
      const normalized = String(rawSlug || "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
      const targetSlug = slugByKey.get(normalized) || normalized || "home";
      const href = buildPageHref({ slug: targetSlug, baseSitePath, rootRelativeLinks });
      return `href="${escapeHtml(href)}"`;
    })
    .replace(/<a\b[^>]*href="#create\/[^"]*"[^>]*>([\s\S]*?)<\/a>/gi, (_m, label) => {
      return `<span>${label}</span>`;
    })
    .replace(/<a\b[^>]*href="lsl:\/\/[^"]*"[^>]*>([\s\S]*?)<\/a>/gi, (_m, label) => {
      return `<span>${label}</span>`;
    });
}

function extractStructuredSections({ pages, services, proofs, faqs, hours, location, contactEmail }) {
  const allItems = [...(Array.isArray(pages) ? pages : []), ...(Array.isArray(services) ? services : [])];

  const collectedProofs = Array.isArray(proofs) ? proofs.filter(isPublishedItem) : [];
  if (collectedProofs.length === 0) {
    for (const item of allItems) {
      if (!isPublishedItem(item)) continue;
      const kind = String(item?.kind || "").toLowerCase();
      if (kind === "proof" || kind === "testimonial" || kind === "review" || getProp(item, "quote")) {
        const quote = String(getProp(item, "quote") || getProp(item, "summary") || item?.description || "").trim();
        if (quote) {
          collectedProofs.push({
            quote,
            author: String(getProp(item, "author") || getProp(item, "client") || getProp(item, "title") || item?.name || "").trim(),
            role: String(getProp(item, "role") || getProp(item, "company") || "").trim(),
          });
        }
      }
    }
  }

  const collectedFaqs = Array.isArray(faqs) ? faqs.filter(isPublishedItem) : [];
  if (collectedFaqs.length === 0) {
    for (const item of allItems) {
      if (!isPublishedItem(item)) continue;
      const kind = String(item?.kind || "").toLowerCase();
      if (kind === "faq" || kind === "question" || getProp(item, "question")) {
        const q = String(getProp(item, "question") || getProp(item, "title") || item?.name || "").trim();
        const a = String(getProp(item, "answer") || getProp(item, "summary") || item?.description || "").trim();
        if (q && a) {
          collectedFaqs.push({ question: q, answer: a });
        }
      }
    }
  }

  let resolvedHours = String(hours || "").trim();
  let resolvedLocation = String(location || "").trim();
  let resolvedEmail = String(contactEmail || "").trim();
  for (const item of allItems) {
    if (!isPublishedItem(item)) continue;
    if (!resolvedHours) resolvedHours = String(getProp(item, "hours", "officeHours") || "").trim();
    if (!resolvedLocation) resolvedLocation = String(getProp(item, "location") || getProp(item, "address") || "").trim();
    if (!resolvedEmail) resolvedEmail = String(getProp(item, "email") || "").trim();
  }

  return {
    proofs: collectedProofs,
    faqs: collectedFaqs,
    hours: resolvedHours,
    location: resolvedLocation,
    contactEmail: resolvedEmail,
  };
}

function renderHeaderHtml({ title, pages, currentSlug, baseSitePath, rootRelativeLinks, monogramSvg }) {
  const homeHref = buildPageHref({ slug: "home", baseSitePath, rootRelativeLinks });
  const navLinks = pages
    .map((p, idx) => {
      const slug = pageSlugFor(p, idx);
      const href = buildPageHref({ slug, baseSitePath, rootRelativeLinks });
      const label = pageNavLabelFor(p);
      const isCurrent = slug === currentSlug;
      return `<a href="${escapeHtml(href)}"${isCurrent ? ' aria-current="page"' : ""}>${escapeHtml(label)}</a>`;
    })
    .join("\n        ");

  return `<header class="site-header">
    <div class="container header-inner">
      <a class="brand" href="${escapeHtml(homeHref)}">
        <span class="brand-mark" aria-hidden="true">${monogramSvg}</span>
        <span>${escapeHtml(title)}</span>
      </a>
      <nav class="site-nav" aria-label="Primary navigation">
        ${navLinks}
      </nav>
    </div>
  </header>`;
}

function renderFooterHtml({
  title,
  copyrightName,
  contactEmail,
  hours = "",
  location = "",
  pages = [],
  baseSitePath = "",
  rootRelativeLinks = false,
  updatedAt = "",
}) {
  const ownerName = String(copyrightName || title || "").trim();
  const yearMatch = String(updatedAt || "").match(/\b(20\d{2})\b/);
  const year = yearMatch ? yearMatch[1] : String(new Date().getUTCFullYear());
  const cleanEmail = isSafeMailto(contactEmail) ? String(contactEmail).trim() : "";
  const cleanHours = String(hours || "").trim();
  const cleanLocation = String(location || "").trim();

  const navItemsHtml = pages
    .map((p, idx) => {
      const slug = pageSlugFor(p, idx);
      const href = buildPageHref({ slug, baseSitePath, rootRelativeLinks });
      return `<li><a href="${escapeHtml(href)}">${escapeHtml(pageNavLabelFor(p))}</a></li>`;
    })
    .join("\n        ");

  return `<footer class="site-footer">
    <div class="container footer-grid">
      <div class="footer-col">
        <h3>${escapeHtml(ownerName)}</h3>
        <p>&copy; ${escapeHtml(year)} ${escapeHtml(ownerName)}</p>
        ${cleanLocation ? `<p>${escapeHtml(cleanLocation)}</p>` : ""}
      </div>
      ${
        navItemsHtml
          ? `<div class="footer-col">
        <h3>Pages</h3>
        <ul class="footer-links">
          ${navItemsHtml}
        </ul>
      </div>`
          : ""
      }
      ${
        cleanEmail || cleanHours
          ? `<div class="footer-col">
        <h3>Contact &amp; Hours</h3>
        ${cleanEmail ? `<p><a href="${escapeHtml(`mailto:${cleanEmail}`)}">${escapeHtml(cleanEmail)}</a></p>` : ""}
        ${cleanHours ? `<p>${escapeHtml(cleanHours)}</p>` : ""}
      </div>`
          : ""
      }
    </div>
  </footer>`;
}

function renderDocumentShell({
  docTitle,
  metaDescription,
  ogTitle,
  css,
  faviconHref,
  headerHtml,
  mainHtml,
  footerHtml,
  manifestHref = "",
  feedHref = "",
}) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(docTitle)}</title>
  <meta name="description" content="${escapeHtml(metaDescription)}" />
  <meta property="og:title" content="${escapeHtml(ogTitle)}" />
  <meta property="og:description" content="${escapeHtml(metaDescription)}" />
  <meta property="og:type" content="website" />
  <link rel="icon" href="${escapeHtml(faviconHref)}" type="image/svg+xml" />
  ${manifestHref ? `<link rel="manifest" href="${escapeHtml(manifestHref)}" />` : ""}
  ${feedHref ? `<link rel="alternate" type="application/rss+xml" title="${escapeHtml(docTitle)} RSS Feed" href="${escapeHtml(feedHref)}" />` : ""}
  <style>${css}</style>
</head>
<body>
  <a href="#main-content" class="skip-link">Skip to main content</a>
  ${headerHtml}
  <main id="main-content" class="container" tabindex="-1">
    ${mainHtml}
  </main>
  ${footerHtml}
</body>
</html>
`;
}

export function renderStandardWebHomeHtml({
  title,
  subtitle = "",
  intro = "",
  baseSitePath = "",
  pages = [],
  services = [],
  proofs,
  faqs,
  hours = "",
  location = "",
  heroImageUrl = "",
  ctaLabel = "",
  ctaUrl = "",
  contactEmail = "",
  themePreset = "swiss-business",
  brandAccent = "",
  copyrightName = "",
  updatedAt = "",
  rootRelativeLinks = false,
} = {}) {
  const siteTitle = String(title || "Website").trim() || "Website";
  const cleanSubtitle = String(subtitle || "").trim();
  const cleanIntro = String(intro || "").trim();
  const publicPages = sortPublicPages(pages);
  const publicServices = (Array.isArray(services) ? services : []).filter((svc) => {
    if (!isPublishedItem(svc)) return false;
    const k = String(svc?.kind || "").toLowerCase();
    return k !== "proof" && k !== "testimonial" && k !== "review" && k !== "faq" && k !== "question";
  });

  const sections = extractStructuredSections({
    pages: publicPages,
    services,
    proofs,
    faqs,
    hours,
    location,
    contactEmail,
  });

  const monogramSvg = generateClientMonogramSvg(siteTitle, brandAccent || "#1456b8");
  const css = resolveStandardWebCss(themePreset, brandAccent);
  const faviconHref = rootRelativeLinks
    ? "./assets/favicon.svg"
    : `data:image/svg+xml,${encodeURIComponent(monogramSvg)}`;

  const safeCtaUrl = ctaLabel && isSafeLinkOrRelative(ctaUrl) ? String(ctaUrl).trim() : "";
  const safeHeroImg = isSafeHeroImageUrl(heroImageUrl) ? String(heroImageUrl).trim() : "";

  const heroHtml = `<section class="hero${safeHeroImg ? " hero-has-media" : ""}">
    <div class="hero-copy">
      <h1>${escapeHtml(siteTitle)}</h1>
      ${cleanSubtitle ? `<p class="hero-subtitle">${escapeHtml(cleanSubtitle)}</p>` : ""}
      ${cleanIntro ? `<p class="hero-intro">${escapeHtml(cleanIntro)}</p>` : ""}
      ${safeCtaUrl ? `<p><a class="cta-btn" href="${escapeHtml(safeCtaUrl)}">${escapeHtml(ctaLabel)}</a></p>` : ""}
    </div>
    ${safeHeroImg ? `<div class="hero-media"><img src="${escapeHtml(safeHeroImg)}" alt="${escapeHtml(siteTitle)}" /></div>` : ""}
  </section>`;

  const servicesHtml = publicServices.length
    ? `<section class="services-section" aria-labelledby="services-heading">
      <h2 id="services-heading">Services</h2>
      <div class="services-grid">
        ${publicServices
          .map((svc) => {
            const svcTitle = String(getProp(svc, "title") || svc?.name || "Service").trim();
            const summary = String(getProp(svc, "summary") || svc?.description || "").trim();
            const priceNote = String(getProp(svc, "price-note", "priceNote") || "").trim();
            const rawLink = String(getProp(svc, "link") || getProp(svc, "url") || "").trim();
            const safeLink = isSafeHttpUrl(rawLink) ? rawLink : "";
            return `<article class="service-card">
          <h3>${escapeHtml(svcTitle)}</h3>
          ${priceNote ? `<p class="service-price">${escapeHtml(priceNote)}</p>` : ""}
          ${summary ? `<p class="service-summary">${escapeHtml(summary)}</p>` : ""}
          ${safeLink ? `<p class="service-action"><a class="service-link" href="${escapeHtml(safeLink)}" target="_blank" rel="noopener noreferrer">Learn more</a></p>` : ""}
        </article>`;
          })
          .join("\n        ")}
      </div>
    </section>`
    : "";

  const proofHtml = sections.proofs.length
    ? `<section class="proof-section" aria-labelledby="proof-heading">
      <h2 id="proof-heading">Client Feedback</h2>
      <div class="proof-grid">
        ${sections.proofs
          .map((item) => {
            const quote = String(item.quote || getProp(item, "quote") || getProp(item, "summary") || "").trim();
            const author = String(item.author || getProp(item, "author") || getProp(item, "title") || item.name || "").trim();
            const role = String(item.role || getProp(item, "role") || "").trim();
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

  const faqHtml = sections.faqs.length
    ? `<section class="faq-section" aria-labelledby="faq-heading">
      <h2 id="faq-heading">Frequently Asked Questions</h2>
      <div class="faq-list">
        ${sections.faqs
          .map((item) => {
            const q = String(item.question || getProp(item, "question") || getProp(item, "title") || "").trim();
            const a = String(item.answer || getProp(item, "answer") || getProp(item, "summary") || "").trim();
            return `<details class="faq-item">
          <summary>${escapeHtml(q)}</summary>
          <p class="faq-answer">${escapeHtml(a)}</p>
        </details>`;
          })
          .join("\n        ")}
      </div>
    </section>`
    : "";

  const cleanEmail = isSafeMailto(sections.contactEmail) ? sections.contactEmail : "";
  const contactBandHtml =
    cleanEmail || sections.hours || sections.location
      ? `<section class="contact-band" aria-labelledby="contact-band-heading">
      <div>
        <h2 id="contact-band-heading">Get in Touch</h2>
        ${sections.hours ? `<p>Hours: ${escapeHtml(sections.hours)}</p>` : ""}
        ${sections.location ? `<p>Location: ${escapeHtml(sections.location)}</p>` : ""}
      </div>
      ${
        cleanEmail
          ? `<a class="cta-btn" href="${escapeHtml(`mailto:${cleanEmail}`)}">${escapeHtml(cleanEmail)}</a>`
          : ""
      }
    </section>`
      : "";

  const homePage = publicPages.find((p, idx) => pageSlugFor(p, idx) === "home") || null;
  const rawHomeBody = homePage ? String(getProp(homePage, "body") || "").trim() : "";
  const homeBodyHtml = rawHomeBody
    ? rewriteStandardMarkdownHtml(renderMarkdown(rawHomeBody, publicPages), publicPages, {
        baseSitePath,
        rootRelativeLinks,
      })
    : "";
  const homeProseHtml = homeBodyHtml
    ? `<section class="prose" aria-label="Overview">${homeBodyHtml}</section>`
    : "";

  const metaDescription = cleanIntro || cleanSubtitle || siteTitle;
  const headerHtml = renderHeaderHtml({
    title: siteTitle,
    pages: publicPages,
    currentSlug: "home",
    baseSitePath,
    rootRelativeLinks,
    monogramSvg,
  });
  const footerHtml = renderFooterHtml({
    title: siteTitle,
    copyrightName,
    contactEmail: sections.contactEmail,
    hours: sections.hours,
    location: sections.location,
    pages: publicPages,
    baseSitePath,
    rootRelativeLinks,
    updatedAt,
  });

  return renderDocumentShell({
    docTitle: cleanSubtitle ? `${siteTitle} — ${cleanSubtitle}` : siteTitle,
    metaDescription,
    ogTitle: siteTitle,
    css,
    faviconHref,
    headerHtml,
    mainHtml: `${heroHtml}\n    ${servicesHtml}\n    ${homeProseHtml}\n    ${proofHtml}\n    ${faqHtml}\n    ${contactBandHtml}`,
    footerHtml,
    manifestHref: rootRelativeLinks ? "./manifest.webmanifest" : "",
    feedHref: rootRelativeLinks ? "./feed.xml" : baseSitePath ? `${baseSitePath}/feed.xml` : "",
  });
}

export function renderStandardWebPageHtml({
  title,
  baseSitePath = "",
  pages = [],
  page,
  contactEmail = "",
  hours = "",
  location = "",
  themePreset = "swiss-business",
  brandAccent = "",
  copyrightName = "",
  updatedAt = "",
  rootRelativeLinks = false,
} = {}) {
  const siteTitle = String(title || "Website").trim() || "Website";
  const publicPages = sortPublicPages(pages);
  const targetPage = page || publicPages[0] || {};
  const currentSlug = pageSlugFor(targetPage, 0);
  const pageTitle = pageTitleFor(targetPage);
  const summary = String(getProp(targetPage, "summary") || targetPage?.description || "").trim();
  const rawBody = String(getProp(targetPage, "body") || "").trim();
  const renderedBody = rawBody
    ? rewriteStandardMarkdownHtml(renderMarkdown(rawBody, publicPages), publicPages, {
        baseSitePath,
        rootRelativeLinks,
      })
    : summary
      ? ""
      : "<p>Page content coming soon.</p>";

  const sections = extractStructuredSections({
    pages: publicPages,
    services: [],
    hours,
    location,
    contactEmail,
  });

  const monogramSvg = generateClientMonogramSvg(siteTitle, brandAccent || "#1456b8");
  const css = resolveStandardWebCss(themePreset, brandAccent);
  const faviconHref = rootRelativeLinks
    ? "./assets/favicon.svg"
    : `data:image/svg+xml,${encodeURIComponent(monogramSvg)}`;

  const metaDescription = summary || `${pageTitle} — ${siteTitle}`;
  const headerHtml = renderHeaderHtml({
    title: siteTitle,
    pages: publicPages,
    currentSlug,
    baseSitePath,
    rootRelativeLinks,
    monogramSvg,
  });
  const mainHtml = `<article class="prose">
      <h1>${escapeHtml(pageTitle)}</h1>
      ${summary ? `<p class="page-summary">${escapeHtml(summary)}</p>` : ""}
      ${renderedBody}
    </article>`;
  const footerHtml = renderFooterHtml({
    title: siteTitle,
    copyrightName,
    contactEmail: sections.contactEmail,
    hours: sections.hours,
    location: sections.location,
    pages: publicPages,
    baseSitePath,
    rootRelativeLinks,
    updatedAt,
  });

  return renderDocumentShell({
    docTitle: `${pageTitle} — ${siteTitle}`,
    metaDescription,
    ogTitle: `${pageTitle} — ${siteTitle}`,
    css,
    faviconHref,
    headerHtml,
    mainHtml,
    footerHtml,
    manifestHref: rootRelativeLinks ? "./manifest.webmanifest" : "",
    feedHref: rootRelativeLinks ? "./feed.xml" : baseSitePath ? `${baseSitePath}/feed.xml` : "",
  });
}

export function evaluateClientSiteReadiness(opts = {}) {
  const title = String(opts.title || "").trim();
  const subtitleOrIntro = String(opts.subtitle || opts.intro || "").trim();
  const publicPages = sortPublicPages(opts.pages || []);
  const publicServices = (Array.isArray(opts.services) ? opts.services : []).filter(isPublishedItem);
  const contactEmail = String(opts.contactEmail || "").trim();
  const brandAccent = String(opts.brandAccent || "").trim();
  const heroImageUrl = String(opts.heroImageUrl || "").trim();

  const checks = [];
  checks.push({
    id: "title",
    label: "Site Title",
    ok: title.length > 0,
    level: title.length > 0 ? "ok" : "error",
    message: title.length > 0 ? "Site title is set." : "Add a non-empty site title.",
  });
  checks.push({
    id: "summary",
    label: "Subtitle or Intro",
    ok: subtitleOrIntro.length > 0,
    level: subtitleOrIntro.length > 0 ? "ok" : "warn",
    message: subtitleOrIntro.length > 0 ? "Value proposition copy is present." : "Add a short subtitle or intro.",
  });
  checks.push({
    id: "pages",
    label: "Published Pages",
    ok: publicPages.length > 0,
    level: publicPages.length > 0 ? "ok" : "error",
    message: publicPages.length > 0 ? `${publicPages.length} published page(s) ready.` : "Publish at least one page.",
  });
  checks.push({
    id: "offers",
    label: "Services / Offers",
    ok: publicServices.length > 0,
    level: publicServices.length > 0 ? "ok" : "warn",
    message: publicServices.length > 0 ? `${publicServices.length} service card(s) ready.` : "No service cards configured yet.",
  });

  const emailOk = !contactEmail || isSafeMailto(contactEmail);
  checks.push({
    id: "contact",
    label: "Contact Email",
    ok: Boolean(contactEmail && emailOk),
    level: contactEmail && emailOk ? "ok" : "warn",
    message:
      contactEmail && emailOk
        ? "Valid contact email configured."
        : contactEmail
          ? "Contact email format is invalid."
          : "Add a contact email for client inquiries.",
  });

  const contrast = brandAccent ? checkBrandContrast(brandAccent, "#ffffff") : null;
  const contrastOk = !contrast || (contrast.valid && contrast.aaNormal);
  checks.push({
    id: "contrast",
    label: "Brand Accent WCAG AA",
    ok: contrastOk,
    level: contrastOk ? "ok" : "warn",
    message: contrast
      ? contrast.valid
        ? contrast.aaNormal
          ? `Accent ${contrast.foreground} passes WCAG AA (${contrast.ratio}:1).`
          : contrast.warning
        : contrast.warning
      : "Using preset WCAG-compliant accent.",
  });

  if (heroImageUrl) {
    const heroOk = isSafeHeroImageUrl(heroImageUrl);
    checks.push({
      id: "hero-media",
      label: "Hero Image URL",
      ok: heroOk,
      level: heroOk ? "ok" : "error",
      message: heroOk ? "Hero image URL is safe." : "Hero image URL must be relative (./...) or https://.",
    });
  }

  const warnings = checks.filter((c) => !c.ok).map((c) => c.message);
  const score = checks.filter((c) => c.ok).length;
  const maxScore = checks.length;
  const ready = checks.every((c) => c.level !== "error");

  return { ready, score, maxScore, checks, warnings };
}

export function buildStandardWebPreviewHtml(opts = {}) {
  const pages = sortPublicPages(opts.pages || []);
  const requestedSlug = String(opts.pageSlug || "").trim().toLowerCase();
  let html;
  if (requestedSlug && requestedSlug !== "home") {
    const targetPage =
      pages.find((p, idx) => pageSlugFor(p, idx) === requestedSlug) || pages[0] || {};
    html = renderStandardWebPageHtml({
      ...opts,
      pages,
      page: targetPage,
      rootRelativeLinks: true,
    });
  } else {
    html = renderStandardWebHomeHtml({
      ...opts,
      pages,
      rootRelativeLinks: true,
    });
  }
  // Guarantee zero scripts for <iframe sandbox="" srcdoc="...">
  return String(html).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
}
