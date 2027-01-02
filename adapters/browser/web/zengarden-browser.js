/**
 * Online CSS Zen Garden Theme Browser UI module (ADR 0035).
 * Stores metadata and public reference URLs only — no third-party stylesheets
 * are bundled. All DOM nodes are constructed via createElement / textContent /
 * replaceChildren / setAttribute.
 */

export const ZENGARDEN_SITE_URL = "https://www.csszengarden.com/";

export const ZENGARDEN_LICENSE_FILTERS = Object.freeze([
  Object.freeze({ id: "all", label: "All" }),
  Object.freeze({ id: "apache-2.0", label: "Apache-2.0" }),
  Object.freeze({ id: "cc-by-nc-sa", label: "CC BY-NC-SA" }),
]);

export const ZENGARDEN_CATALOG = Object.freeze([
  Object.freeze({
    id: "paper-ink",
    design: "Paper & Ink",
    author: "Leisure Suit Laravel",
    sourceUrl: "https://www.csszengarden.com/",
    cssUrl: "./assets/zengarden/examples/paper-ink.css",
    license: "Apache-2.0",
    bundled: true,
    description:
      "Local Apache-2.0 example stylesheet for the semantic CSS Zen Garden skeleton using paper and ink tones.",
  }),
  Object.freeze({
    id: "terminal-amber",
    design: "Terminal Amber",
    author: "Leisure Suit Laravel",
    sourceUrl: "https://www.csszengarden.com/",
    cssUrl: "./assets/zengarden/examples/terminal-amber.css",
    license: "Apache-2.0",
    bundled: true,
    description:
      "Local Apache-2.0 example stylesheet for the semantic CSS Zen Garden skeleton using warm monospace contrast.",
  }),
  Object.freeze({
    id: "221",
    design: "Mid Century Modern",
    author: "Andrew Lohman",
    sourceUrl: "https://www.csszengarden.com/221/",
    cssUrl: "https://www.csszengarden.com/221/221.css",
    license: "CC BY-NC-SA",
    bundled: false,
    description:
      "Geometric mid-century layout with muted earth tones, orange accents, and fluid responsive columns.",
  }),
  Object.freeze({
    id: "220",
    design: "Garments",
    author: "Dan Mall",
    sourceUrl: "https://www.csszengarden.com/220/",
    cssUrl: "https://www.csszengarden.com/220/220.css",
    license: "CC BY-NC-SA",
    bundled: false,
    description:
      "Editorial fashion-inspired composition pairing large display typography with layered column framing.",
  }),
  Object.freeze({
    id: "219",
    design: "Steel",
    author: "Steffen Knoeller",
    sourceUrl: "https://www.csszengarden.com/219/",
    cssUrl: "https://www.csszengarden.com/219/219.css",
    license: "CC BY-NC-SA",
    bundled: false,
    description:
      "Industrial metallic grid with high-contrast rules, structural borders, and stark typographic scale.",
  }),
  Object.freeze({
    id: "218",
    design: "Apothecary",
    author: "Trent Walton",
    sourceUrl: "https://www.csszengarden.com/218/",
    cssUrl: "https://www.csszengarden.com/218/218.css",
    license: "CC BY-NC-SA",
    bundled: false,
    description:
      "Vintage apothecary label styling built around classical serif hierarchy and framed paper bands.",
  }),
  Object.freeze({
    id: "217",
    design: "Screen Filler",
    author: "Elliot Jay Stocks",
    sourceUrl: "https://www.csszengarden.com/217/",
    cssUrl: "https://www.csszengarden.com/217/217.css",
    license: "CC BY-NC-SA",
    bundled: false,
    description:
      "Full-bleed asymmetrical editorial blocks with bold poster typography and contrasting surfaces.",
  }),
  Object.freeze({
    id: "216",
    design: "Fountain Kiss",
    author: "Jeremy Carlson",
    sourceUrl: "https://www.csszengarden.com/216/",
    cssUrl: "https://www.csszengarden.com/216/216.css",
    license: "CC BY-NC-SA",
    bundled: false,
    description:
      "Soft botanical composition with centered reading measure and understated decorative accents.",
  }),
  Object.freeze({
    id: "215",
    design: "A Robot Named Jimmy",
    author: "meltmedia",
    sourceUrl: "https://www.csszengarden.com/215/",
    cssUrl: "https://www.csszengarden.com/215/215.css",
    license: "CC BY-NC-SA",
    bundled: false,
    description:
      "Illustrated sci-fi narrative theme demonstrating positioned scene layers over standard Zen markup.",
  }),
  Object.freeze({
    id: "214",
    design: "Verde Moderna",
    author: "Dave Shea",
    sourceUrl: "https://www.csszengarden.com/214/",
    cssUrl: "https://www.csszengarden.com/214/214.css",
    license: "CC BY-NC-SA",
    bundled: false,
    description:
      "Canonical modern CSS Zen Garden showcase featuring deep teal bands and crisp open typography.",
  }),
  Object.freeze({
    id: "213",
    design: "Under the Sea!",
    author: "Eric Stoltz",
    sourceUrl: "https://www.csszengarden.com/213/",
    cssUrl: "https://www.csszengarden.com/213/213.css",
    license: "CC BY-NC-SA",
    bundled: false,
    description:
      "Oceanic illustrated theme with layered marine color stops and playful typographic styling.",
  }),
  Object.freeze({
    id: "212",
    design: "Make 'em Proud",
    author: "Michael McAghon and Scotty Reifsnyder",
    sourceUrl: "https://www.csszengarden.com/212/",
    cssUrl: "https://www.csszengarden.com/212/212.css",
    license: "CC BY-NC-SA",
    bundled: false,
    description:
      "High-energy geometric design combining diagonal color rhythm with strong vertical reading flow.",
  }),
]);

let instanceCounter = 0;

function nextInstancePrefix() {
  instanceCounter += 1;
  return `zgb-${instanceCounter}`;
}

function stripCssWhitespaceAndControls(value) {
  return String(value || "")
    .replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/\\(.)/g, "$1")
    .replace(/[\u0000-\u0020\u007f]+/g, "")
    .toLowerCase();
}

function isUnsafeCssUrlTarget(rawTarget) {
  const unquoted = String(rawTarget || "")
    .trim()
    .replace(/^['"]|['"]$/g, "")
    .trim();
  const compact = stripCssWhitespaceAndControls(unquoted);
  if (!compact) return false;
  if (compact.startsWith("javascript:") || compact.startsWith("vbscript:")) {
    return true;
  }
  if (compact.startsWith("data:")) {
    return (
      compact.startsWith("data:text/html") ||
      compact.startsWith("data:application/xhtml+xml") ||
      compact.startsWith("data:text/javascript") ||
      compact.startsWith("data:application/javascript")
    );
  }
  return false;
}

function isUnsafeImportRule(ruleText) {
  const body = String(ruleText || "")
    .replace(/^@import\s+/i, "")
    .replace(/;\s*$/, "")
    .trim();
  let target = "";
  const urlMatch = body.match(/^url\(\s*([\s\S]*?)\s*\)/i);
  if (urlMatch) {
    target = urlMatch[1];
  } else {
    const quoteMatch = body.match(/^(['"])([\s\S]*?)\1/);
    if (quoteMatch) {
      target = quoteMatch[2];
    } else {
      target = body.split(/\s+/)[0] || "";
    }
  }
  const unquoted = target.trim().replace(/^['"]|['"]$/g, "").trim();
  const compact = stripCssWhitespaceAndControls(unquoted);
  if (!compact) return true;
  if (compact.startsWith("//")) return true;
  if (/^[a-z][a-z0-9+.-]*:/.test(compact)) {
    return !compact.startsWith("https://");
  }
  return false;
}

function findMatchingParen(source, openIndex) {
  let depth = 0;
  let quote = null;
  for (let i = openIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === "\\") {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function replaceFunctionCalls(css, fnNameRegex, replacer) {
  let out = "";
  let cursor = 0;
  fnNameRegex.lastIndex = 0;
  while (cursor < css.length) {
    fnNameRegex.lastIndex = cursor;
    const match = fnNameRegex.exec(css);
    if (!match) {
      out += css.slice(cursor);
      break;
    }
    const openIndex = match.index + match[0].length - 1;
    const closeIndex = findMatchingParen(css, openIndex);
    if (closeIndex === -1) {
      out += css.slice(cursor, match.index);
      const tail = css.slice(match.index);
      out += replacer(tail, tail.slice(match[0].length));
      break;
    }
    const fullCall = css.slice(match.index, closeIndex + 1);
    const innerArg = css.slice(openIndex + 1, closeIndex);
    out += css.slice(cursor, match.index);
    out += replacer(fullCall, innerArg);
    cursor = closeIndex + 1;
  }
  return out;
}

function stripUnsafeImportRules(css, onBlock) {
  let out = "";
  let cursor = 0;
  const re = /@import\b/gi;
  while (cursor < css.length) {
    re.lastIndex = cursor;
    const match = re.exec(css);
    if (!match) {
      out += css.slice(cursor);
      break;
    }
    let i = match.index + match[0].length;
    let quote = null;
    let parenDepth = 0;
    while (i < css.length) {
      const ch = css[i];
      if (quote) {
        if (ch === "\\") {
          i += 1;
        } else if (ch === quote) {
          quote = null;
        }
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === "(") {
        parenDepth += 1;
      } else if (ch === ")" && parenDepth > 0) {
        parenDepth -= 1;
      } else if (ch === ";" && parenDepth === 0) {
        i += 1;
        break;
      }
      i += 1;
    }
    const rule = css.slice(match.index, i);
    out += css.slice(cursor, match.index);
    if (isUnsafeImportRule(rule)) {
      onBlock();
    } else {
      out += rule;
    }
    cursor = i;
  }
  return out;
}

/**
 * Minimal security-only CSS sanitizer.
 * Neutralizes javascript:, data:text/html (and active script data URIs),
 * vbscript:, legacy expression(...), unsafe @import schemes, and closing style tags
 * while preserving valid selectors, grid/flex rules, custom properties, and relative url(...).
 */
export function sanitizeZenGardenCss(rawCss) {
  let css = typeof rawCss === "string" ? rawCss : String(rawCss ?? "");
  const warnings = [];
  const seenWarnings = new Set();

  const warn = (message) => {
    if (!seenWarnings.has(message)) {
      seenWarnings.add(message);
      warnings.push(message);
    }
  };

  if (css.includes("\u0000")) {
    css = css.replace(/\u0000+/g, "");
    warn("Removed null characters from stylesheet.");
  }

  if (/<\/\s*style/i.test(css)) {
    css = css.replace(/<\/\s*style[^>]*>/gi, "");
    warn("Removed unsafe closing style tag sequence from stylesheet.");
  }

  css = stripUnsafeImportRules(css, () => {
    warn("Blocked unsafe @import rule.");
  });

  css = replaceFunctionCalls(css, /\bexpression\s*\(/gi, () => {
    warn("Neutralized legacy expression() call.");
    return "none";
  });

  css = replaceFunctionCalls(css, /\burl\s*\(/gi, (fullCall, innerArg) => {
    if (isUnsafeCssUrlTarget(innerArg)) {
      const compact = stripCssWhitespaceAndControls(innerArg.replace(/^['"]|['"]$/g, ""));
      if (compact.startsWith("data:")) {
        warn("Blocked unsafe data: URL inside url().");
      } else if (compact.startsWith("javascript:")) {
        warn("Blocked unsafe javascript: URL inside url().");
      } else if (compact.startsWith("vbscript:")) {
        warn("Blocked unsafe vbscript: URL inside url().");
      } else {
        warn("Blocked unsafe URL scheme inside url().");
      }
      return "none";
    }
    return fullCall;
  });

  return { css, warnings };
}

function normalizeLicenseId(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-");
}

/**
 * Pure filter for the CSS Zen Garden metadata catalog.
 */
export function filterZenGardenCatalog(catalog = ZENGARDEN_CATALOG, query = "", licenseFilter = "all") {
  const list = Array.isArray(catalog) ? catalog : [];
  const cleanLicense = normalizeLicenseId(licenseFilter) || "all";
  const terms = String(query || "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  return list.filter((entry) => {
    if (!entry || typeof entry !== "object") return false;
    const entryLicense = normalizeLicenseId(entry.license);
    if (cleanLicense !== "all" && entryLicense !== cleanLicense) {
      return false;
    }
    if (terms.length === 0) return true;
    const haystack = [entry.id, entry.design, entry.author, entry.description, entry.license]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

function normalizeSafeExternalUrl(rawUrl, fallback = ZENGARDEN_SITE_URL) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed || /[\u0000-\u001f\u007f\\]/.test(trimmed)) return fallback;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return fallback;
}

function validateImportCssUrl(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed || /[\u0000-\u001f\u007f\\]/.test(trimmed)) {
    return { ok: false, url: "", reason: "Enter a valid HTTPS or relative .css URL." };
  }
  const compact = stripCssWhitespaceAndControls(trimmed);
  if (compact.startsWith("//")) {
    return { ok: false, url: "", reason: "Protocol-relative URLs are not allowed. Use https:// or a relative path." };
  }
  if (/^[a-z][a-z0-9+.-]*:/.test(compact)) {
    if (!compact.startsWith("https://") && !compact.startsWith("http://")) {
      return { ok: false, url: "", reason: "Only https://, http://, or relative .css URLs are allowed." };
    }
    return { ok: true, url: trimmed, reason: "" };
  }
  if (trimmed.includes("..")) {
    return { ok: false, url: "", reason: "Parent directory traversal segments are not allowed in stylesheet URLs." };
  }
  return { ok: true, url: trimmed, reason: "" };
}

/**
 * Build normalized theme attribution metadata and mandatory plain-text credit notice.
 */
export function buildThemeAttribution({ design, author, sourceUrl, license } = {}) {
  const cleanDesign = String(design || "").trim() || "Untitled Theme";
  const cleanAuthor = String(author || "").trim() || "Unknown designer";
  const cleanSourceUrl = normalizeSafeExternalUrl(sourceUrl, ZENGARDEN_SITE_URL);
  const cleanLicense = String(license || "").trim() || "CC BY-NC-SA";
  const isCcByNcSa = cleanLicense.toLowerCase().includes("cc by-nc-sa");

  const licenseClause = isCcByNcSa
    ? `License: ${cleanLicense} (non-commercial CSS license; graphics and artwork remain copyright of the respective author).`
    : `License: ${cleanLicense}.`;

  const notice = `Theme "${cleanDesign}" by ${cleanAuthor} — sourced from ${cleanSourceUrl} (csszengarden.com). ${licenseClause}`;

  return {
    design: cleanDesign,
    author: cleanAuthor,
    sourceUrl: cleanSourceUrl,
    license: cleanLicense,
    creditSite: "csszengarden.com",
    requiresGraphicsCopyrightNotice: isCcByNcSa,
    notice,
    text: notice,
  };
}

function deriveDesignNameFromFilename(filename) {
  const base = String(filename || "")
    .trim()
    .replace(/^.*[\\/]/, "")
    .replace(/\.css$/i, "")
    .replace(/[-_]+/g, " ")
    .trim();
  return base || "Imported Local Theme";
}

function deriveDesignNameFromUrl(url) {
  const clean = String(url || "").split(/[?#]/)[0];
  const segment = clean.split("/").filter(Boolean).pop() || "Imported Theme";
  return deriveDesignNameFromFilename(segment);
}

function isLikelyCorsOrNetworkError(error) {
  if (!error) return false;
  const msg = String(error.message || error);
  return (
    error.name === "TypeError" ||
    /cors|network|failed to fetch|load failed|access-control/i.test(msg)
  );
}

function formatLicenseBadgeClass(license) {
  const norm = String(license || "").trim().toLowerCase();
  if (norm === "apache-2.0") return "zengarden-badge is-apache";
  if (norm.includes("cc by-nc-sa")) return "zengarden-badge is-cc";
  return "zengarden-badge";
}

/**
 * Render the accessible CSS Zen Garden Theme Browser inside `container`.
 */
export function renderZenGardenBrowser(container, options = {}) {
  const doc = options.doc || container?.ownerDocument || globalThis.document;
  if (!container || !doc) return null;

  const catalog = Array.isArray(options.catalog) ? options.catalog : ZENGARDEN_CATALOG;
  const onApplyTheme = typeof options.onApplyTheme === "function" ? options.onApplyTheme : null;
  const onClose = typeof options.onClose === "function" ? options.onClose : null;
  const fetchImpl = typeof options.fetchImpl === "function" ? options.fetchImpl : globalThis.fetch;
  const prefix = nextInstancePrefix();

  let query = typeof options.initialQuery === "string" ? options.initialQuery : "";
  let licenseFilter = typeof options.initialLicense === "string" ? options.initialLicense : "all";
  let activeThemeId = "";

  const root = doc.createElement("section");
  root.className = "zengarden-browser";
  root.setAttribute("aria-label", "CSS Zen Garden theme browser");

  const header = doc.createElement("header");
  header.className = "zengarden-header";

  const headingGroup = doc.createElement("div");
  headingGroup.className = "zengarden-heading-group";

  const heading = doc.createElement("h3");
  heading.className = "zengarden-title";
  heading.textContent = "CSS Zen Garden Themes";

  const subtitle = doc.createElement("p");
  subtitle.className = "zengarden-subtitle";
  subtitle.textContent =
    "Browse reference metadata and import CSS on demand. Third-party themes are not bundled in this repository.";

  headingGroup.append(heading, subtitle);
  header.append(headingGroup);

  if (onClose) {
    const closeBtn = doc.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "action-btn dialog-close-btn zengarden-close-btn";
    closeBtn.setAttribute("aria-label", "Close theme browser");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", () => {
      onClose();
    });
    header.append(closeBtn);
  }

  const toolbar = doc.createElement("div");
  toolbar.className = "zengarden-toolbar";

  const searchWrap = doc.createElement("div");
  searchWrap.className = "zengarden-search-wrap";

  const searchId = `${prefix}-search`;
  const searchLabel = doc.createElement("label");
  searchLabel.className = "zengarden-label";
  searchLabel.htmlFor = searchId;
  searchLabel.setAttribute("for", searchId);
  searchLabel.textContent = "Search";

  const searchInput = doc.createElement("input");
  searchInput.type = "search";
  searchInput.id = searchId;
  searchInput.className = "zengarden-search";
  searchInput.placeholder = "Filter by title, author, or description...";
  searchInput.value = query;

  const clearBtn = doc.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "action-btn zengarden-clear-btn";
  clearBtn.textContent = "Clear";
  clearBtn.hidden = !query.trim();

  searchWrap.append(searchLabel, searchInput, clearBtn);

  const countEl = doc.createElement("span");
  countEl.className = "zengarden-count";

  toolbar.append(searchWrap, countEl);

  const filterBar = doc.createElement("div");
  filterBar.className = "zengarden-filters";
  filterBar.setAttribute("role", "group");
  filterBar.setAttribute("aria-label", "Filter themes by license");

  const importPanel = doc.createElement("div");
  importPanel.className = "zengarden-import-panel";

  const urlGroup = doc.createElement("div");
  urlGroup.className = "zengarden-import-group";

  const urlId = `${prefix}-url`;
  const urlLabel = doc.createElement("label");
  urlLabel.className = "zengarden-label";
  urlLabel.htmlFor = urlId;
  urlLabel.setAttribute("for", urlId);
  urlLabel.textContent = "Custom CSS URL";

  const urlRow = doc.createElement("div");
  urlRow.className = "zengarden-url-row";

  const urlInput = doc.createElement("input");
  urlInput.type = "url";
  urlInput.id = urlId;
  urlInput.className = "zengarden-url-input";
  urlInput.placeholder = "https://www.csszengarden.com/221/221.css";

  const urlImportBtn = doc.createElement("button");
  urlImportBtn.type = "button";
  urlImportBtn.className = "action-btn zengarden-url-import-btn";
  urlImportBtn.textContent = "Import URL";

  urlRow.append(urlInput, urlImportBtn);
  urlGroup.append(urlLabel, urlRow);

  const fileGroup = doc.createElement("div");
  fileGroup.className = "zengarden-import-group";

  const fileId = `${prefix}-file`;
  const fileLabel = doc.createElement("label");
  fileLabel.className = "zengarden-label";
  fileLabel.htmlFor = fileId;
  fileLabel.setAttribute("for", fileId);
  fileLabel.textContent = "Local .css file";

  const fileInput = doc.createElement("input");
  fileInput.type = "file";
  fileInput.id = fileId;
  fileInput.className = "zengarden-file-input";
  fileInput.accept = ".css,text/css";

  fileGroup.append(fileLabel, fileInput);

  importPanel.append(urlGroup, fileGroup);

  const statusEl = doc.createElement("div");
  statusEl.className = "zengarden-status";
  statusEl.setAttribute("role", "status");
  statusEl.setAttribute("aria-live", "polite");
  statusEl.setAttribute("aria-atomic", "true");
  statusEl.textContent =
    "Select a theme or import a stylesheet to inspect sanitization warnings and required attribution.";

  const attributionEl = doc.createElement("p");
  attributionEl.className = "zengarden-attribution";
  attributionEl.textContent =
    "Attribution reminder: external CSS Zen Garden designs are licensed CC BY-NC-SA and graphics remain copyright of their authors (csszengarden.com).";

  const grid = doc.createElement("div");
  grid.className = "zengarden-grid";

  function setStatus(message, tone = "info") {
    statusEl.className = tone === "info" ? "zengarden-status" : `zengarden-status is-${tone}`;
    statusEl.textContent = message;
  }

  function setAttributionNotice(attribution) {
    attributionEl.textContent = attribution.notice;
  }

  async function finalizeAndApply({ id, design, author, sourceUrl, license, cssUrl, rawCss }) {
    const { css, warnings } = sanitizeZenGardenCss(rawCss);
    const attribution = buildThemeAttribution({ design, author, sourceUrl, license });
    activeThemeId = id || "";
    setAttributionNotice(attribution);

    if (warnings.length > 0) {
      setStatus(
        `Applied "${attribution.design}" with ${warnings.length} sanitizer warning(s): ${warnings.join(" ")} ${attribution.notice}`,
        "warning",
      );
    } else {
      setStatus(`Applied "${attribution.design}". ${attribution.notice}`, "ok");
    }

    if (onApplyTheme) {
      await onApplyTheme({
        id: id || design.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
        design: attribution.design,
        author: attribution.author,
        sourceUrl: attribution.sourceUrl,
        license: attribution.license,
        cssUrl,
        cssText: css,
        warnings,
        attribution,
      });
    }

    renderCards();
  }

  async function importFromEntry(entry) {
    const pendingAttr = buildThemeAttribution(entry);
    setAttributionNotice(pendingAttr);

    const validated = validateImportCssUrl(entry.cssUrl);
    if (!validated.ok) {
      setStatus(validated.reason, "error");
      return false;
    }

    if (typeof fetchImpl !== "function") {
      setStatus(
        `Fetch is unavailable for ${validated.url}. Use the local .css file picker or run "lsl theme import-zengarden <path>".`,
        "error",
      );
      return false;
    }

    setStatus(`Fetching "${pendingAttr.design}" from ${validated.url}. ${pendingAttr.notice}`, "info");

    try {
      const response = await fetchImpl(validated.url);
      if (!response || !response.ok) {
        const statusCode = response ? response.status : "unknown";
        setStatus(
          `Could not fetch "${pendingAttr.design}" (HTTP ${statusCode}). Use the local .css file picker or run "lsl theme import-zengarden <path>".`,
          "error",
        );
        return false;
      }
      const rawCss = await response.text();
      await finalizeAndApply({
        id: entry.id,
        design: entry.design,
        author: entry.author,
        sourceUrl: entry.sourceUrl,
        license: entry.license,
        cssUrl: validated.url,
        rawCss,
      });
      return true;
    } catch (error) {
      if (isLikelyCorsOrNetworkError(error)) {
        setStatus(
          `Cross-origin (CORS) or network restriction blocked fetching "${pendingAttr.design}" from ${validated.url}. Download the stylesheet and use the local .css file picker or run "lsl theme import-zengarden <path>".`,
          "error",
        );
      } else {
        setStatus(
          `Failed to import "${pendingAttr.design}": ${String(error?.message || error)}. Use the local .css file picker or run "lsl theme import-zengarden <path>".`,
          "error",
        );
      }
      return false;
    }
  }

  function renderFilterChips() {
    const chips = ZENGARDEN_LICENSE_FILTERS.map((flt) => {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "action-btn zengarden-filter-chip";
      btn.dataset.license = flt.id;
      btn.setAttribute("aria-pressed", String(flt.id === licenseFilter));
      btn.textContent = flt.label;
      btn.addEventListener("click", () => {
        licenseFilter = flt.id;
        renderFilterChips();
        renderCards();
      });
      return btn;
    });
    filterBar.replaceChildren(...chips);
  }

  function renderCards() {
    const matches = filterZenGardenCatalog(catalog, query, licenseFilter);
    countEl.textContent = `Showing ${matches.length} of ${catalog.length} themes`;
    clearBtn.hidden = !query.trim();

    if (matches.length === 0) {
      const empty = doc.createElement("p");
      empty.className = "zengarden-empty";
      empty.textContent = "No themes match the current search and license filter.";
      grid.replaceChildren(empty);
      return;
    }

    const cards = matches.map((entry) => {
      const isActive = Boolean(activeThemeId) && activeThemeId === entry.id;
      const card = doc.createElement("article");
      card.className = isActive ? "zengarden-card is-active" : "zengarden-card";
      card.dataset.themeId = String(entry.id || "");
      card.dataset.license = String(entry.license || "").toLowerCase();

      const head = doc.createElement("div");
      head.className = "zengarden-card-head";

      const title = doc.createElement("h4");
      title.className = "zengarden-card-title";
      title.textContent = entry.design;

      const badgeRow = doc.createElement("div");
      badgeRow.className = "zengarden-card-badges";

      const licenseBadge = doc.createElement("span");
      licenseBadge.className = formatLicenseBadgeClass(entry.license);
      licenseBadge.textContent = entry.license;
      badgeRow.append(licenseBadge);

      if (entry.bundled) {
        const localPill = doc.createElement("span");
        localPill.className = "zengarden-badge is-local";
        localPill.textContent = "Local";
        badgeRow.append(localPill);
      }

      head.append(title, badgeRow);

      const author = doc.createElement("p");
      author.className = "zengarden-card-author";
      author.textContent = `By ${entry.author}`;

      const desc = doc.createElement("p");
      desc.className = "zengarden-card-desc";
      desc.textContent = entry.description;

      const actions = doc.createElement("div");
      actions.className = "zengarden-card-actions";

      const applyBtn = doc.createElement("button");
      applyBtn.type = "button";
      applyBtn.className = isActive
        ? "action-btn zengarden-apply-btn"
        : "action-btn primary-btn zengarden-apply-btn";
      applyBtn.textContent = isActive ? "Re-apply" : "Import & Apply";
      applyBtn.setAttribute("aria-label", `Import & Apply ${entry.design}`);
      applyBtn.addEventListener("click", () => importFromEntry(entry));

      const sourceLink = doc.createElement("a");
      sourceLink.className = "action-btn zengarden-source-link";
      sourceLink.href = normalizeSafeExternalUrl(entry.sourceUrl, ZENGARDEN_SITE_URL);
      sourceLink.target = "_blank";
      sourceLink.rel = "noopener noreferrer";
      sourceLink.textContent = "Source";
      sourceLink.setAttribute("aria-label", `Source for ${entry.design} on csszengarden.com`);

      actions.append(applyBtn, sourceLink);
      card.append(head, author, desc, actions);
      return card;
    });

    grid.replaceChildren(...cards);
  }

  searchInput.addEventListener("input", () => {
    query = searchInput.value;
    renderCards();
  });

  clearBtn.addEventListener("click", () => {
    query = "";
    searchInput.value = "";
    searchInput.focus?.();
    renderCards();
  });

  urlImportBtn.addEventListener("click", () => {
    const rawUrl = String(urlInput.value || "").trim();
    const validated = validateImportCssUrl(rawUrl);
    if (!validated.ok) {
      setStatus(validated.reason, "error");
      return Promise.resolve(false);
    }
    const inferredDesign = deriveDesignNameFromUrl(validated.url);
    return importFromEntry({
      id: `url-${inferredDesign.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      design: inferredDesign,
      author: "External CSS author",
      sourceUrl: validated.url,
      cssUrl: validated.url,
      license: "CC BY-NC-SA",
    });
  });

  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      const rawCss = await file.text();
      const designName = deriveDesignNameFromFilename(file.name);
      await finalizeAndApply({
        id: `local-${designName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
        design: designName,
        author: "Local stylesheet",
        sourceUrl: ZENGARDEN_SITE_URL,
        license: "CC BY-NC-SA",
        cssUrl: file.name,
        rawCss,
      });
    } catch (error) {
      setStatus(
        `Could not read local stylesheet "${file.name}": ${String(error?.message || error)}.`,
        "error",
      );
    }
  });

  root.append(header, toolbar, filterBar, importPanel, statusEl, attributionEl, grid);
  container.replaceChildren(root);
  renderFilterChips();
  renderCards();

  return {
    root,
    searchInput,
    urlInput,
    fileInput,
    statusEl,
    attributionEl,
    refresh: () => {
      renderFilterChips();
      renderCards();
    },
    setFilter: ({ query: nextQuery, license: nextLicense } = {}) => {
      if (typeof nextQuery === "string") {
        query = nextQuery;
        searchInput.value = nextQuery;
      }
      if (typeof nextLicense === "string") {
        licenseFilter = nextLicense;
        renderFilterChips();
      }
      renderCards();
    },
    applyEntry: (entry) => importFromEntry(entry),
  };
}
