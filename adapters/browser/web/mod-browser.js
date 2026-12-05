/**
 * Safe in-app ProTracker .MOD archive browser backed by CORS-enabled Modland
 * (`https://modland.com/pub/modules/Protracker/`) with a direct link to
 * `https://amp.dascene.net/` for manual `.mod` / `.mod.gz` drops.
 */

import { MAX_MOD_BYTES } from "./mod-parser.js";

export const MODLAND_PROTRACKER_ROOT = "https://modland.com/pub/modules/Protracker/";
export const AMP_ARCHIVE_URL = "https://amp.dascene.net/";

const PAGE_SIZE = 120;
const FETCH_TIMEOUT_MS = 12000;
const LETTERS = [
  "ALL", "0-9",
  "A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M",
  "N", "O", "P", "Q", "R", "S", "T", "U", "V", "W", "X", "Y", "Z",
];

function decodeBasicHtmlEntities(str) {
  return String(str)
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

/**
 * Validate and normalize an archive subpath under the Protracker root.
 * Rejects traversal, backslashes, scheme/protocol prefixes, and control characters.
 */
export function normalizeArchiveSubpath(subpath = "") {
  if (typeof subpath !== "string") {
    throw new Error("Invalid archive subpath.");
  }
  const trimmed = subpath.trim();
  if (!trimmed) {
    return "";
  }
  if (/[\x00-\x1f\x7f\\]/.test(trimmed) || trimmed.includes("://") || trimmed.startsWith("//") || /^[a-z]+:/i.test(trimmed)) {
    throw new Error("Unsafe archive path.");
  }
  const cleanSegments = trimmed
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .filter(Boolean);
  for (const seg of cleanSegments) {
    if (seg === "." || seg === ".." || seg.includes("\\") || seg.includes("\0")) {
      throw new Error("Unsafe path traversal segment.");
    }
  }
  return cleanSegments.join("/");
}

/**
 * Build a strictly scoped HTTPS URL inside Modland's Protracker directory.
 */
export function buildModlandUrl(subpath = "", isDir = true) {
  const clean = normalizeArchiveSubpath(subpath);
  if (!clean) {
    return MODLAND_PROTRACKER_ROOT;
  }
  const encoded = clean
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return `${MODLAND_PROTRACKER_ROOT}${encoded}${isDir ? "/" : ""}`;
}

function formatByteSize(rawText) {
  const n = Number.parseInt(String(rawText || "").trim(), 10);
  if (!Number.isFinite(n) || n <= 0) {
    return "";
  }
  if (n >= 1024) {
    return `${Math.round(n / 1024)} KB`;
  }
  return `${n} B`;
}

/**
 * Parse nginx fancyindex directory HTML purely via regex (no innerHTML / DOM execution).
 */
export function parseModlandDirectoryHtml(html, currentSubpath = "") {
  const baseSubpath = normalizeArchiveSubpath(currentSubpath);
  const dirs = [];
  const files = [];
  const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  const linkRe = /<a\s+[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/i;
  const sizeRe = /<td\s+class\s*=\s*["']size["'][^>]*>([^<]*)<\/td>/i;

  const processHref = (rawHref, sizeRaw) => {
    const href = decodeBasicHtmlEntities(rawHref).trim();
    if (
      !href ||
      href === "../" ||
      href === "./" ||
      href.startsWith("?") ||
      href.startsWith("#") ||
      href.startsWith("/") ||
      /^[a-z][a-z0-9+.-]*:/i.test(href)
    ) {
      return;
    }

    const isDir = href.endsWith("/");
    let decoded;
    try {
      decoded = decodeURIComponent(href.replace(/\/+$/, ""));
    } catch {
      return;
    }
    if (!decoded || decoded === ".." || decoded === ".") {
      return;
    }

    let fullSubpath;
    try {
      const candidate = baseSubpath ? `${baseSubpath}/${decoded}` : decoded;
      fullSubpath = normalizeArchiveSubpath(candidate);
    } catch {
      return;
    }

    if (isDir) {
      dirs.push({
        name: decoded,
        subpath: fullSubpath,
        url: buildModlandUrl(fullSubpath, true),
      });
    } else if (/\.(?:mod|mod\.gz)$/i.test(decoded)) {
      files.push({
        name: decoded,
        subpath: fullSubpath,
        sizeLabel: formatByteSize(sizeRaw),
        url: buildModlandUrl(fullSubpath, false),
      });
    }
  };

  let rowMatch;
  let matchedRows = 0;
  while ((rowMatch = rowRe.exec(String(html || ""))) !== null) {
    const rowHtml = rowMatch[1];
    const lm = linkRe.exec(rowHtml);
    if (!lm) {
      continue;
    }
    matchedRows += 1;
    const rawHref = lm[1] ?? lm[2] ?? "";
    const sm = sizeRe.exec(rowHtml);
    processHref(rawHref, sm ? sm[1] : "");
  }

  if (matchedRows === 0) {
    const globalLinkRe = /<a\s+[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>/gi;
    let m;
    while ((m = globalLinkRe.exec(String(html || ""))) !== null) {
      processHref(m[1] ?? m[2] ?? "", "");
    }
  }

  return { dirs, files };
}

function matchesLetterFilter(name, letter) {
  if (!letter || letter === "ALL") {
    return true;
  }
  const ch = String(name || "").trim().charAt(0).toUpperCase();
  if (letter === "0-9") {
    return !/[A-Z]/.test(ch);
  }
  return ch === letter;
}

/**
 * Create the ProTracker .MOD Archive Browser dialog controller.
 */
export function createModBrowserController({
  dialogEl,
  tracker,
  app = null,
  fetchImpl = typeof fetch === "function" ? fetch.bind(globalThis) : null,
  doc = typeof document !== "undefined" ? document : null,
} = {}) {
  if (!dialogEl || !doc) {
    return {
      open: async () => {},
      close: () => {},
    };
  }

  const closeBtn = dialogEl.querySelector?.("#mod-browser-close-btn") || null;
  const bodyEl = dialogEl.querySelector?.("#mod-browser-body") || dialogEl;

  const dirCache = new Map();
  let currentSubpath = "";
  let currentData = { dirs: [], files: [] };
  let searchText = "";
  let activeLetter = "ALL";
  let visibleLimit = PAGE_SIZE;
  let loading = false;
  let busySubpath = "";
  let statusText = "";
  let statusIsError = false;
  let wired = false;

  async function fetchWithTimeout(url) {
    if (typeof fetchImpl !== "function") {
      throw new Error("Fetch API is unavailable.");
    }
    const hasAbort = typeof AbortController === "function";
    const ac = hasAbort ? new AbortController() : null;
    const timer = ac
      ? setTimeout(() => {
          ac.abort();
        }, FETCH_TIMEOUT_MS)
      : null;
    try {
      return await fetchImpl(url, ac ? { signal: ac.signal } : undefined);
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
      }
    }
  }

  async function loadDirectory(subpath = "") {
    const clean = normalizeArchiveSubpath(subpath);
    currentSubpath = clean;
    visibleLimit = PAGE_SIZE;
    statusIsError = false;

    if (dirCache.has(clean)) {
      currentData = dirCache.get(clean);
      statusText = clean
        ? `${currentData.dirs.length} folders, ${currentData.files.length} .mod tracks in ${clean}.`
        : `Loaded ${currentData.dirs.length} ProTracker composer folders.`;
      render();
      return currentData;
    }

    loading = true;
    statusText = clean ? `Loading ${clean}...` : "Loading ProTracker archive index...";
    render();

    try {
      const url = buildModlandUrl(clean, true);
      const resp = await fetchWithTimeout(url);
      if (!resp || !resp.ok) {
        throw new Error(`Archive server returned HTTP ${resp?.status ?? "error"}.`);
      }
      const html = await resp.text();
      const parsed = parseModlandDirectoryHtml(html, clean);
      dirCache.set(clean, parsed);
      currentData = parsed;
      statusText = clean
        ? `${parsed.dirs.length} folders, ${parsed.files.length} .mod tracks in ${clean}.`
        : `Loaded ${parsed.dirs.length} ProTracker composer folders.`;
      statusIsError = false;
      app?.announce?.(statusText);
    } catch (err) {
      currentData = { dirs: [], files: [] };
      statusIsError = true;
      statusText = `Could not load archive listing: ${err?.message || "request failed"}.`;
    } finally {
      loading = false;
      render();
    }
    return currentData;
  }

  async function selectTrack(file) {
    if (!file || busySubpath) {
      return;
    }
    busySubpath = file.subpath;
    statusIsError = false;
    statusText = `Downloading ${file.name}...`;
    render();

    try {
      const url = buildModlandUrl(file.subpath, false);
      const resp = await fetchWithTimeout(url);
      if (!resp || !resp.ok) {
        throw new Error(`Download failed (HTTP ${resp?.status ?? "error"}).`);
      }
      const lenHeader = resp.headers?.get?.("content-length");
      if (lenHeader && Number.parseInt(lenHeader, 10) > MAX_MOD_BYTES * 2) {
        throw new Error("Remote module exceeds size limit.");
      }
      const buf = await resp.arrayBuffer();
      await tracker?.loadModArrayBuffer?.(buf, file.name, { autoplay: true });
      statusText = `Playing ${file.name}.`;
      statusIsError = false;
      app?.announce?.(`Loaded ${file.name} from ProTracker archive.`);
      dialogEl.close?.("selected");
    } catch (err) {
      statusIsError = true;
      statusText = `MOD load failed: ${err?.message || "Invalid module"}`;
    } finally {
      busySubpath = "";
      if (dialogEl.open) {
        render();
      }
    }
  }

  function renderList(container) {
    const query = searchText.trim().toLowerCase();
    const isRoot = !currentSubpath;
    const filteredDirs = currentData.dirs.filter((d) => {
      if (isRoot && !matchesLetterFilter(d.name, activeLetter)) {
        return false;
      }
      return !query || d.name.toLowerCase().includes(query);
    });
    const filteredFiles = currentData.files.filter(
      (f) => !query || f.name.toLowerCase().includes(query),
    );

    const listEl = doc.createElement("ul");
    listEl.className = "mod-browser-list";

    const combined = [
      ...filteredDirs.map((d) => ({ kind: "dir", item: d })),
      ...filteredFiles.map((f) => ({ kind: "file", item: f })),
    ];

    if (combined.length === 0 && !loading) {
      const empty = doc.createElement("li");
      empty.className = "empty-note";
      empty.textContent = "No matching folders or .mod files.";
      listEl.append(empty);
      container.append(listEl);
      return;
    }

    const slice = combined.slice(0, visibleLimit);
    for (const entry of slice) {
      const li = doc.createElement("li");
      li.className = "mod-browser-item";
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = entry.kind === "dir" ? "action-btn" : "action-btn primary-btn";

      if (entry.kind === "dir") {
        btn.dataset.dirSubpath = entry.item.subpath;
        btn.textContent = `[DIR] ${entry.item.name}`;
        btn.addEventListener("click", () => {
          searchText = "";
          return loadDirectory(entry.item.subpath);
        });
      } else {
        btn.dataset.fileSubpath = entry.item.subpath;
        btn.disabled = Boolean(busySubpath);
        const suffix = entry.item.sizeLabel ? ` (${entry.item.sizeLabel})` : "";
        btn.textContent =
          busySubpath === entry.item.subpath
            ? `Loading ${entry.item.name}...`
            : `Play ${entry.item.name}${suffix}`;
        btn.addEventListener("click", () => selectTrack(entry.item));
      }
      li.append(btn);
      listEl.append(li);
    }

    container.append(listEl);

    if (combined.length > visibleLimit) {
      const moreBtn = doc.createElement("button");
      moreBtn.type = "button";
      moreBtn.id = "mod-browser-more-btn";
      moreBtn.className = "action-btn";
      moreBtn.textContent = `Show more (${combined.length - visibleLimit} remaining)`;
      moreBtn.addEventListener("click", () => {
        visibleLimit += PAGE_SIZE;
        render();
      });
      container.append(moreBtn);
    }
  }

  function render() {
    const existingFilter = bodyEl.querySelector?.("#mod-browser-filter");
    const listWrap = bodyEl.querySelector?.("#mod-browser-list-wrap");
    const statusElExisting = bodyEl.querySelector?.("#mod-browser-status");
    const hasScopedToolbar = Boolean(
      existingFilter &&
        listWrap &&
        statusElExisting &&
        existingFilter.dataset?.subpath === currentSubpath,
    );

    if (hasScopedToolbar) {
      statusElExisting.className = statusIsError ? "dialog-error" : "hint-text";
      statusElExisting.textContent = statusText;
      listWrap.replaceChildren();
      renderList(listWrap);
      for (const btn of bodyEl.querySelectorAll?.("button") || []) {
        if (btn.dataset?.letter) {
          btn.setAttribute("aria-pressed", String(activeLetter === btn.dataset.letter));
        }
      }
      return;
    }

    const parts = [];

    const ampNote = doc.createElement("p");
    ampNote.className = "mod-browser-amp-note";
    const ampPrefix = doc.createElement("span");
    ampPrefix.textContent = "In-app browsing uses the CORS-enabled Modland ProTracker mirror. ";
    const ampLink = doc.createElement("a");
    ampLink.href = AMP_ARCHIVE_URL;
    ampLink.target = "_blank";
    ampLink.rel = "noopener noreferrer";
    ampLink.textContent = "amp.dascene.net (AMP)";
    const ampSuffix = doc.createElement("span");
    ampSuffix.textContent =
      " restricts automated cross-origin listing (HTTP 403); files downloaded there (.mod or .mod.gz) can be dropped onto the tracker bar or opened with Load .MOD.";
    ampNote.append(ampPrefix, ampLink, ampSuffix);
    parts.push(ampNote);

    const toolbar = doc.createElement("div");
    toolbar.className = "mod-browser-toolbar";

    if (currentSubpath) {
      const upBtn = doc.createElement("button");
      upBtn.type = "button";
      upBtn.id = "mod-browser-up-btn";
      upBtn.className = "action-btn";
      upBtn.textContent = "Up to Composers";
      upBtn.addEventListener("click", () => {
        const segs = currentSubpath.split("/").slice(0, -1);
        searchText = "";
        return loadDirectory(segs.join("/"));
      });
      toolbar.append(upBtn);
    }

    const filterInput = doc.createElement("input");
    filterInput.type = "search";
    filterInput.id = "mod-browser-filter";
    filterInput.dataset.subpath = currentSubpath;
    filterInput.value = searchText;
    filterInput.placeholder = currentSubpath
      ? "Filter tracks in folder..."
      : "Filter composers (e.g. 4-Mat, Jester)...";
    filterInput.setAttribute("aria-label", "Filter .MOD archive entries");
    filterInput.addEventListener("input", () => {
      searchText = filterInput.value;
      visibleLimit = PAGE_SIZE;
      render();
    });
    toolbar.append(filterInput);
    parts.push(toolbar);

    if (!currentSubpath) {
      const alphaBar = doc.createElement("div");
      alphaBar.className = "mod-browser-alpha";
      for (const letter of LETTERS) {
        const lbtn = doc.createElement("button");
        lbtn.type = "button";
        lbtn.className = "chip-btn";
        lbtn.dataset.letter = letter;
        lbtn.textContent = letter;
        lbtn.setAttribute("aria-pressed", String(activeLetter === letter));
        lbtn.addEventListener("click", () => {
          activeLetter = letter;
          visibleLimit = PAGE_SIZE;
          render();
        });
        alphaBar.append(lbtn);
      }
      parts.push(alphaBar);
    }

    const statusEl = doc.createElement("p");
    statusEl.id = "mod-browser-status";
    statusEl.className = statusIsError ? "dialog-error" : "hint-text";
    statusEl.textContent = statusText;
    parts.push(statusEl);

    const nextListWrap = doc.createElement("div");
    nextListWrap.id = "mod-browser-list-wrap";
    nextListWrap.className = "mod-browser-list-wrap";
    renderList(nextListWrap);
    parts.push(nextListWrap);

    bodyEl.replaceChildren(...parts);
  }

  function ensureWired() {
    if (wired) {
      return;
    }
    wired = true;
    closeBtn?.addEventListener("click", () => {
      dialogEl.close?.("cancel");
    });
  }

  async function open() {
    ensureWired();
    dialogEl.showModal?.();
    if (!dirCache.has(currentSubpath)) {
      await loadDirectory(currentSubpath);
    } else {
      render();
    }
  }

  function close() {
    dialogEl.close?.("close");
  }

  return {
    open,
    close,
    loadDirectory,
  };
}
