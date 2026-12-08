/**
 * White-Label Standard Website Renderer for client-homepage sites.
 * Renders clean marketing/studio HTML pages with zero game/LSL/MCP chrome.
 */

import { escapeHtml } from "./security.js";
import { renderMarkdown } from "../../../../browser/web/modes/markdown.js";
import { isSafeHttpUrl, isSafeMailto } from "../../../../browser/web/modes/helpers.js";

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const VALID_PRESETS = new Set(["clean-business", "editorial", "minimal-studio"]);

function normalizeHexColor(raw, fallback = "#1456b8") {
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

function isLightHexColor(hex) {
  const norm = normalizeHexColor(hex, "#1456b8");
  const r = parseInt(norm.slice(1, 3), 16);
  const g = parseInt(norm.slice(3, 5), 16);
  const b = parseInt(norm.slice(5, 7), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.62;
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

export function resolveStandardWebCss(preset = "clean-business", brandAccent = "") {
  const normalizedPreset = VALID_PRESETS.has(String(preset || "").trim())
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
    a:focus-visible, button:focus-visible {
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
    .services-section {
      margin-bottom: 2.5rem;
    }
    .services-section h2 {
      margin: 0 0 1rem;
      font-size: 1.45rem;
    }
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
    .prose {
      max-inline-size: 65ch;
      background: var(--paper);
      border: 1px solid var(--border);
      border-radius: 0.75rem;
      padding: clamp(1.25rem, 3.5vw, 2.25rem);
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

function renderFooterHtml({ title, copyrightName, contactEmail, updatedAt }) {
  const ownerName = String(copyrightName || title || "").trim();
  const yearMatch = String(updatedAt || "").match(/\b(20\d{2})\b/);
  const year = yearMatch ? yearMatch[1] : String(new Date().getUTCFullYear());
  const cleanEmail = isSafeMailto(contactEmail) ? String(contactEmail).trim() : "";

  return `<footer class="site-footer">
    <div class="container footer-inner">
      <p>&copy; ${escapeHtml(year)} ${escapeHtml(ownerName)}</p>
      ${cleanEmail ? `<p><a href="${escapeHtml(`mailto:${cleanEmail}`)}">${escapeHtml(cleanEmail)}</a></p>` : ""}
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
  heroImageUrl = "",
  ctaLabel = "",
  ctaUrl = "",
  contactEmail = "",
  themePreset = "clean-business",
  brandAccent = "",
  copyrightName = "",
  updatedAt = "",
  rootRelativeLinks = false,
} = {}) {
  const siteTitle = String(title || "Website").trim() || "Website";
  const cleanSubtitle = String(subtitle || "").trim();
  const cleanIntro = String(intro || "").trim();
  const publicPages = sortPublicPages(pages);
  const publicServices = (Array.isArray(services) ? services : []).filter(isPublishedItem);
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
    contactEmail,
    updatedAt,
  });

  return renderDocumentShell({
    docTitle: cleanSubtitle ? `${siteTitle} — ${cleanSubtitle}` : siteTitle,
    metaDescription,
    ogTitle: siteTitle,
    css,
    faviconHref,
    headerHtml,
    mainHtml: `${heroHtml}\n    ${servicesHtml}\n    ${homeProseHtml}`,
    footerHtml,
    manifestHref: rootRelativeLinks ? "./manifest.webmanifest" : "",
  });
}

export function renderStandardWebPageHtml({
  title,
  baseSitePath = "",
  pages = [],
  page,
  contactEmail = "",
  themePreset = "clean-business",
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
    contactEmail,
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
  });
}
