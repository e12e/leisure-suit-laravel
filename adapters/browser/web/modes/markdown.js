/**
 * Safe zero-dependency Markdown, [[wikilink]], and backlink engine.
 * Single AST parser backing both escaped HTML serialization (Edge SSR)
 * and direct DOM construction (zero innerHTML in browser).
 */

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function parseWorldTeleportHref(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  const match = /^lsl:\/\/world\/([a-z0-9][a-z0-9-]*)(?:(\/[^\s#?]*))?$/i.exec(trimmed);
  if (!match) return null;
  return {
    worldId: match[1].toLowerCase(),
    roomRoute: match[2] || "/",
  };
}

function isSafeHref(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return false;
  if ((trimmed.startsWith("/") && !trimmed.startsWith("//")) || trimmed.startsWith("#")) return true;
  if (parseWorldTeleportHref(trimmed)) return true;
  const low = trimmed.toLowerCase();
  if (low === "lsl://tutorial" || low.startsWith("lsl://tutorial?")) return true;
  try {
    const parsed = new URL(trimmed, "https://lsl.invalid");
    return (
      parsed.protocol === "http:" ||
      parsed.protocol === "https:" ||
      parsed.protocol === "mailto:"
    );
  } catch {
    return false;
  }
}

function isSafeImageHref(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  try {
    const parsed = new URL(trimmed, "https://lsl.invalid");
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function normalizeLookupKey(text) {
  return String(text || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function encodeWikiSlug(resolved) {
  const rawSlug = String(resolved?.properties?.slug || resolved?.id || "").trim();
  if (
    !rawSlug ||
    rawSlug === "." ||
    rawSlug === ".." ||
    /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(rawSlug)
  ) {
    const fallback = normalizeLookupKey(resolved?.id) || normalizeLookupKey(rawSlug) || "record";
    return encodeURIComponent(fallback);
  }
  return encodeURIComponent(rawSlug);
}

export function slugifyHeadingAnchor(text) {
  const slug = String(text || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "section";
}

function stripAtxTrailingHashes(raw) {
  return String(raw || "").replace(/(?:^|\s)#+\s*$/, "").trim();
}

function tokensRawPlainText(inlines) {
  return (Array.isArray(inlines) ? inlines : [])
    .map((tok) => {
      if (!tok) return "";
      if (tok.kind === "xanadu-transclude" || tok.type === "xanadu-transclude") {
        return `@${tok.handle}/${tok.siteSlug}/p/${tok.recordSlug}@v${tok.version}`;
      }
      if (tok.kind === "stage-link" || tok.type === "stage-link") {
        return tok.label || "";
      }
      if (tok.kind === "wikilink") return tok.label || "";
      if (tok.kind === "link") return tok.children ? tokensRawPlainText(tok.children) : (tok.label || "");
      if (tok.kind === "image") return tok.alt || "";
      if (tok.children) return tokensRawPlainText(tok.children);
      return tok.text || "";
    })
    .join("");
}

const XANADU_HANDLE_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;
const XANADU_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const XANADU_ROOM_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const XANADU_RECORD_RE = /^[a-z0-9][a-z0-9_-]{0,127}$/;
const XANADU_SHA256_RE = /^[0-9a-f]{64}$/;

export function parseXanaduWikilink(raw) {
  if (typeof raw !== "string") return null;
  let inner = raw.trim();
  if (inner.length >= 4 && inner.startsWith("[[") && inner.endsWith("]]")) {
    inner = inner.slice(2, -2).trim();
  }
  if (!inner || inner.includes("[") || inner.includes("]") || inner.includes("\n")) {
    return null;
  }
  if (inner.startsWith("transclude:")) {
    const specStr = inner.slice("transclude:".length).trim();
    if (!specStr || specStr.includes("|")) return null;
    const hashIdx = specStr.indexOf("#");
    const mainPart = hashIdx >= 0 ? specStr.slice(0, hashIdx) : specStr;
    const fragPart = hashIdx >= 0 ? specStr.slice(hashIdx + 1) : null;
    let sha256 = null;
    if (fragPart !== null) {
      if (!fragPart.startsWith("sha256=")) return null;
      const hex = fragPart.slice("sha256=".length);
      if (!XANADU_SHA256_RE.test(hex)) return null;
      sha256 = hex;
    }
    if (!mainPart.startsWith("@")) return null;
    const body = mainPart.slice(1);
    const atIdx = body.indexOf("@");
    if (atIdx < 0) return null;
    const pathPart = body.slice(0, atIdx);
    const verPart = body.slice(atIdx + 1);
    if (!/^v[1-9][0-9]*$/.test(verPart)) return null;
    const version = Number.parseInt(verPart.slice(1), 10);
    if (!Number.isInteger(version) || version < 1) return null;
    const parts = pathPart.split("/");
    if (parts.length !== 4 || parts[2] !== "p") return null;
    const [handle, siteSlug, _p, recordSlug] = parts;
    if (
      !XANADU_HANDLE_RE.test(handle) ||
      !XANADU_SLUG_RE.test(siteSlug) ||
      !XANADU_RECORD_RE.test(recordSlug)
    ) {
      return null;
    }
    return {
      type: "xanadu-transclude",
      kind: "xanadu-transclude",
      handle,
      siteSlug,
      recordSlug,
      version,
      sha256,
    };
  }
  if (inner.startsWith("world:")) {
    const barIdx = inner.indexOf("|");
    const targetRaw = barIdx >= 0 ? inner.slice(0, barIdx).trim() : inner;
    const rawLabel = barIdx >= 0 ? inner.slice(barIdx + 1).trim() : "";
    const pathStr = targetRaw.slice("world:".length).trim();
    if (!pathStr.startsWith("@")) return null;
    const parts = pathStr.slice(1).split("/");
    if (parts.length !== 3) return null;
    const [handle, siteSlug, roomSlug] = parts;
    if (
      !XANADU_HANDLE_RE.test(handle) ||
      !XANADU_SLUG_RE.test(siteSlug) ||
      !XANADU_ROOM_RE.test(roomSlug)
    ) {
      return null;
    }
    const fallbackLabel = `@${handle}/${siteSlug}/${roomSlug}`;
    return {
      type: "stage-link",
      kind: "stage-link",
      handle,
      siteSlug,
      roomSlug,
      label: rawLabel || fallbackLabel,
    };
  }
  return null;
}

export function extractXanaduNodes(mdText) {
  const src = String(mdText || "").replace(/```[\s\S]*?```/g, "");
  const out = [];
  const re = /\[\[([^\[\]\n]+?)\]\]/g;
  let match;
  while ((match = re.exec(src)) !== null) {
    const parsed = parseXanaduWikilink(match[1]);
    if (parsed) out.push(parsed);
  }
  return out;
}

const EMPTY_LOOKUP = new Map();

function stripInlineMarkdownPlain(text) {
  return tokensRawPlainText(tokenizeInline(String(text || ""), EMPTY_LOOKUP));
}

function findValidWikilinkClose(s, findWikiClose, openPos) {
  const close = findWikiClose(openPos + 2);
  if (close === -1) return -1;
  const inner = s.slice(openPos + 2, close);
  if (inner.includes("[") || inner.includes("]") || inner.includes("\n")) return -1;
  return close;
}

function hasUnescapedPipe(line) {
  const s = String(line || "");
  if (!s.includes("|")) return false;
  const len = s.length;
  const findWikiClose = makeCachedFinder(s, "]]");
  for (let i = 0; i < len; i += 1) {
    const ch = s[i];
    if (ch === "\\" && i + 1 < len && s[i + 1] === "|") {
      i += 1;
      continue;
    }
    if (ch === "[" && i + 1 < len && s[i + 1] === "[") {
      const close = findValidWikilinkClose(s, findWikiClose, i);
      if (close !== -1) {
        i = close + 1;
      }
      continue;
    }
    if (ch === "|") return true;
  }
  return false;
}

function parseTableRowCells(line) {
  const trimmed = String(line || "").trim();
  const len = trimmed.length;
  if (len === 0) return [];
  if (len === 1 && trimmed[0] === "|") return [""];
  const findWikiClose = makeCachedFinder(trimmed, "]]");
  let i = trimmed[0] === "|" ? 1 : 0;
  let buf = "";
  const cells = [];
  let trailingOuterPipe = false;
  while (i < len) {
    const ch = trimmed[i];
    if (ch === "\\" && i + 1 < len && trimmed[i + 1] === "|") {
      buf += "|";
      i += 2;
      continue;
    }
    if (ch === "[" && i + 1 < len && trimmed[i + 1] === "[") {
      const close = findValidWikilinkClose(trimmed, findWikiClose, i);
      if (close !== -1) {
        buf += trimmed.slice(i, close + 2);
        i = close + 2;
        continue;
      }
    }
    if (ch === "|") {
      cells.push(buf.trim());
      buf = "";
      if (i + 1 === len) {
        trailingOuterPipe = true;
        break;
      }
      i += 1;
      continue;
    }
    buf += ch;
    i += 1;
  }
  if (!trailingOuterPipe) {
    cells.push(buf.trim());
  }
  return cells;
}

function parseTableSeparatorCell(cell) {
  const s = String(cell || "").trim();
  if (!/^:?-{3,}:?$/.test(s)) return null;
  const left = s.startsWith(":");
  const right = s.endsWith(":");
  if (left && right) return "center";
  if (right) return "right";
  if (left) return "left";
  return "none";
}

function parseTableSeparatorRow(line) {
  const tline = String(line || "").trim();
  if (!tline) return null;
  const cells = parseTableRowCells(tline);
  if (cells.length === 0) return null;
  if (!tline.includes("|") && cells.length < 2) return null;
  const aligns = [];
  for (const cell of cells) {
    const align = parseTableSeparatorCell(cell);
    if (!align) return null;
    aligns.push(align);
  }
  return aligns;
}

function isHrLine(line) {
  return /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(String(line || ""));
}

function matchOrderedListText(line) {
  const m = /^\s*\d+\.\s+(.+)$/.exec(String(line || ""));
  if (!m) return null;
  const rest = m[1].trim();
  return rest ? rest : null;
}

function matchUnorderedListText(line) {
  const m = /^\s*[-*+]\s+(.+)$/.exec(String(line || ""));
  if (!m) return null;
  const rest = m[1].trim();
  return rest ? rest : null;
}

function isTableBodyRow(line) {
  const s = String(line || "");
  const trimmed = s.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("```")) return false;
  if (isHrLine(s)) return false;
  if (/^ {0,3}(#{1,6})[ \t]+(.+)$/.test(s)) return false;
  if (/^>\s?(.*)$/.test(s)) return false;
  if (matchUnorderedListText(s) !== null) return false;
  if (matchOrderedListText(s) !== null) return false;
  return hasUnescapedPipe(s);
}

function normalizeTableRow(cells, colCount) {
  const out = [];
  for (let i = 0; i < colCount; i += 1) {
    out.push(i < cells.length ? cells[i] : "");
  }
  return out;
}

function tableCellsPlainText(cells) {
  const parts = [];
  for (const cell of cells) {
    const plain = stripInlineMarkdownPlain(cell).replace(/\s+/g, " ").trim();
    if (plain) parts.push(plain);
  }
  return parts.join(" ");
}

export function fallbackMarkdownExcerpt(md, maxLen = 160) {
  if (typeof md !== "string") return "";
  const limit = Number.isFinite(maxLen) && maxLen > 0 ? Math.floor(maxLen) : 160;
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  let inCode = false;
  let inTable = false;
  const parts = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      inCode = !inCode;
      inTable = false;
      continue;
    }
    if (inCode) continue;
    if (!trimmed) {
      inTable = false;
      continue;
    }
    if (!inTable && hasUnescapedPipe(line) && i + 1 < lines.length) {
      const hdr = parseTableRowCells(line);
      const sep = parseTableSeparatorRow(lines[i + 1]);
      if (sep && hdr.length > 0 && hdr.length === sep.length) {
        inTable = true;
        i += 1;
        const plain = tableCellsPlainText(hdr);
        if (plain) parts.push(plain);
        continue;
      }
    }
    if (parseTableSeparatorRow(line)) {
      continue;
    }
    if (isHrLine(line)) {
      inTable = false;
      continue;
    }
    if (inTable && isTableBodyRow(line)) {
      const plain = tableCellsPlainText(parseTableRowCells(line));
      if (plain) parts.push(plain);
      continue;
    }
    inTable = false;
    if (trimmed.startsWith("|") && hasUnescapedPipe(line)) {
      const plain = tableCellsPlainText(parseTableRowCells(line));
      if (plain) parts.push(plain);
      continue;
    }
    const hMatch = line.match(/^ {0,3}(#{1,6})[ \t]+(.+)$/);
    const stripped = hMatch
      ? stripAtxTrailingHashes(hMatch[2])
      : line
          .replace(/^\s*>\s?/, "")
          .replace(/^\s*[-*+]\s+/, "")
          .replace(/^\s*\d+\.\s+/, "");
    const plain = stripInlineMarkdownPlain(stripped).replace(/\s+/g, " ").trim();
    if (plain) parts.push(plain);
  }
  const joined = parts.join(" ").replace(/\s+/g, " ").trim();
  if (joined.length <= limit) return joined;
  if (limit <= 3) return joined.slice(0, limit);
  const maxCut = limit - 3;
  const minCut = Math.floor(limit / 2);
  const lastSpace = joined.lastIndexOf(" ", maxCut);
  const cut = lastSpace >= minCut && lastSpace > 0 ? lastSpace : maxCut;
  return `${joined.slice(0, cut).trim()}...`;
}

export function fallbackMarkdownToc(md) {
  if (typeof md !== "string") return [];
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  let inCode = false;
  const seen = new Map();
  const out = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    const m = line.match(/^ {0,3}(#{1,6})[ \t]+(.+)$/);
    if (!m) continue;
    const cleanHeading = stripAtxTrailingHashes(m[2]);
    const text = stripInlineMarkdownPlain(cleanHeading).replace(/\s+/g, " ").trim();
    if (!text) continue;
    const base = slugifyHeadingAnchor(text);
    const cnt = (seen.get(base) || 0) + 1;
    seen.set(base, cnt);
    const anchor = cnt === 1 ? base : `${base}-${cnt}`;
    out.push({ level: m[1].length, text, anchor });
  }
  return out;
}

function inlinesPlainText(inlines) {
  return tokensRawPlainText(inlines).replace(/\s+/g, " ").trim();
}

function buildLookupMap(pageIndex) {
  const byKey = new Map();
  if (!Array.isArray(pageIndex)) return byKey;
  for (const item of pageIndex) {
    if (!item || typeof item !== "object") continue;
    const hasXanadu = Boolean(
      item.xanaduSource ||
      item["xanadu-source"] ||
      item.properties?.xanaduSource ||
      item.properties?.["xanadu-source"]
    );
    if (!item.id && !hasXanadu) continue;
    const candidates = [
      item.id,
      item.slug,
      item.properties?.slug,
      item.title,
      item.properties?.title,
      item.name,
      item.xanaduSource,
      item["xanadu-source"],
      item.properties?.xanaduSource,
      item.properties?.["xanadu-source"],
    ];
    for (const c of candidates) {
      const k = normalizeLookupKey(c);
      if (k && !byKey.has(k)) {
        byKey.set(k, item);
      }
    }
  }
  return byKey;
}

export function extractWikilinks(text) {
  const src = String(text || "");
  const out = [];
  const stripped = src.replace(/```[\s\S]*?```/g, "");
  const re = /\[\[([^\[\]]+?)\]\]/g;
  let match;
  while ((match = re.exec(stripped)) !== null) {
    const inner = match[1].trim();
    if (!inner) continue;
    const barIdx = inner.indexOf("|");
    if (barIdx >= 0) {
      const target = inner.slice(0, barIdx).trim();
      const label = inner.slice(barIdx + 1).trim() || target;
      if (target) out.push({ target, label });
    } else {
      out.push({ target: inner, label: inner });
    }
  }
  return out;
}

export function computeBacklinks(records) {
  const list = Array.isArray(records) ? records : [];
  const lookup = buildLookupMap(list);
  const backlinks = new Map();
  for (const src of list) {
    if (!src || !src.id) continue;
    const body = src.properties?.body || src.body || src.description || "";
    const links = extractWikilinks(body);
    const seenTargets = new Set();
    for (const link of links) {
      const resolved = lookup.get(normalizeLookupKey(link.target));
      if (!resolved || resolved.id === src.id || seenTargets.has(resolved.id)) {
        continue;
      }
      seenTargets.add(resolved.id);
      if (!backlinks.has(resolved.id)) {
        backlinks.set(resolved.id, []);
      }
      backlinks.get(resolved.id).push({
        id: src.id,
        name: src.name || src.id,
        title: src.properties?.title || src.name || src.id,
        slug: src.properties?.slug || src.id,
      });
    }
  }
  return backlinks;
}

function makeCachedFinder(str, needle) {
  let cachedFrom = str.length + 1;
  let cachedRes = -1;
  return (pos) => {
    if (pos >= str.length) return -1;
    if (pos >= cachedFrom && (cachedRes === -1 || pos <= cachedRes)) {
      return cachedRes;
    }
    const res = str.indexOf(needle, pos);
    cachedFrom = pos;
    cachedRes = res;
    return res;
  };
}

export function tokenizeInline(rawText, lookup = EMPTY_LOOKUP, depth = 0) {
  const lookupMap = lookup instanceof Map ? lookup : buildLookupMap(lookup);
  const text = String(rawText || "");
  if (!text) return [];
  const len = text.length;
  const findBacktick = makeCachedFinder(text, "`");
  const findWikiClose = makeCachedFinder(text, "]]");
  const findRbracket = makeCachedFinder(text, "]");
  const findRparen = makeCachedFinder(text, ")");
  const findBoldClose = makeCachedFinder(text, "**");
  const findStrikeClose = makeCachedFinder(text, "~~");
  const findStar = makeCachedFinder(text, "*");

  const tokens = [];
  let i = 0;

  while (i < len) {
    const ch = text[i];

    if (ch === "`") {
      const close = findBacktick(i + 1);
      if (close > i + 1 && !text.slice(i + 1, close).includes("\n")) {
        tokens.push({ kind: "code", text: text.slice(i + 1, close) });
        i = close + 1;
        continue;
      }
      tokens.push({ kind: "text", text: "`" });
      i += 1;
      continue;
    }

    if (ch === "[" && text[i + 1] === "[") {
      const close = findWikiClose(i + 2);
      if (close !== -1) {
        const rawInner = text.slice(i + 2, close);
        if (!rawInner.includes("[") && !rawInner.includes("]") && !rawInner.includes("\n")) {
          const inner = rawInner.trim();
          if (inner) {
            const xnode = parseXanaduWikilink(inner);
            if (xnode && xnode.type === "xanadu-transclude") {
              const baseSrc = `@${xnode.handle}/${xnode.siteSlug}/p/${xnode.recordSlug}`;
              const origin = `${baseSrc}@v${xnode.version}`;
              const resolved =
                lookupMap.get(normalizeLookupKey(origin)) ||
                lookupMap.get(normalizeLookupKey(baseSrc)) ||
                null;
              tokens.push({ ...xnode, resolved });
              i = close + 2;
              continue;
            }
            if (xnode && xnode.type === "stage-link") {
              tokens.push(xnode);
              i = close + 2;
              continue;
            }
            const barIdx = inner.indexOf("|");
            const target = barIdx >= 0 ? inner.slice(0, barIdx).trim() : inner;
            const label = barIdx >= 0 ? inner.slice(barIdx + 1).trim() || target : target;
            if (target) {
              const resolved = lookupMap.get(normalizeLookupKey(target)) || null;
              tokens.push({ kind: "wikilink", target, label, resolved });
              i = close + 2;
              continue;
            }
          }
        }
      }
      tokens.push({ kind: "text", text: "[" });
      i += 1;
      continue;
    }

    if (ch === "!" && text[i + 1] === "[") {
      const rb = findRbracket(i + 2);
      if (rb !== -1 && text[rb + 1] === "(") {
        const close = findRparen(rb + 2);
        const alt = text.slice(i + 2, rb);
        const url = close !== -1 ? text.slice(rb + 2, close) : "";
        if (close !== -1 && !alt.includes("\n") && url.length > 0 && !/[\s\n]/.test(url)) {
          if (isSafeImageHref(url)) {
            tokens.push({ kind: "image", alt, url: url.trim() });
          } else {
            tokens.push({ kind: "text", text: alt });
          }
          i = close + 1;
          continue;
        }
      }
      tokens.push({ kind: "text", text: "!" });
      i += 1;
      continue;
    }

    if (ch === "[") {
      const rb = findRbracket(i + 1);
      if (rb !== -1 && text[rb + 1] === "(") {
        const close = findRparen(rb + 2);
        const label = text.slice(i + 1, rb);
        const url = close !== -1 ? text.slice(rb + 2, close) : "";
        if (
          close !== -1 &&
          label.length > 0 &&
          !label.includes("\n") &&
          !label.includes("[") &&
          url.length > 0 &&
          !/[\s\n]/.test(url)
        ) {
          if (isSafeHref(url)) {
            const children =
              depth < 4
                ? tokenizeInline(label, lookup, depth + 1)
                : [{ kind: "text", text: label }];
            tokens.push({ kind: "link", label, children, url: url.trim() });
          } else {
            tokens.push({ kind: "text", text: label });
          }
          i = close + 1;
          continue;
        }
      }
      tokens.push({ kind: "text", text: "[" });
      i += 1;
      continue;
    }

    if (ch === "*" && text[i + 1] === "*") {
      const close = findBoldClose(i + 2);
      if (close > i + 2 && !text.slice(i + 2, close).includes("\n")) {
        const inner = text.slice(i + 2, close);
        const children =
          depth < 4
            ? tokenizeInline(inner, lookup, depth + 1)
            : [{ kind: "text", text: inner }];
        tokens.push({ kind: "bold", children });
        i = close + 2;
        continue;
      }
      tokens.push({ kind: "text", text: "*" });
      i += 1;
      continue;
    }

    if (ch === "~" && text[i + 1] === "~") {
      const close = findStrikeClose(i + 2);
      if (close > i + 2 && !text.slice(i + 2, close).includes("\n")) {
        const inner = text.slice(i + 2, close);
        const children =
          depth < 4
            ? tokenizeInline(inner, lookup, depth + 1)
            : [{ kind: "text", text: inner }];
        tokens.push({ kind: "strike", children });
        i = close + 2;
        continue;
      }
      tokens.push({ kind: "text", text: "~" });
      i += 1;
      continue;
    }

    if (ch === "*") {
      const close = findStar(i + 1);
      if (close > i + 1 && !text.slice(i + 1, close).includes("\n")) {
        const inner = text.slice(i + 1, close);
        const children =
          depth < 4
            ? tokenizeInline(inner, lookup, depth + 1)
            : [{ kind: "text", text: inner }];
        tokens.push({ kind: "italic", children });
        i = close + 1;
        continue;
      }
      tokens.push({ kind: "text", text: "*" });
      i += 1;
      continue;
    }

    let j = i + 1;
    while (j < len) {
      const c = text[j];
      if (c === "`" || c === "[" || c === "!" || c === "*" || c === "~") break;
      j += 1;
    }
    tokens.push({ kind: "text", text: text.slice(i, j) });
    i = j;
  }

  return tokens;
}

export function parseMarkdownBlocks(mdText, lookup = EMPTY_LOOKUP) {
  const lookupMap = lookup instanceof Map ? lookup : buildLookupMap(lookup);
  const src = String(mdText ?? "").replace(/\r\n?/g, "\n");
  if (!src.trim()) return [];

  const lines = src.split("\n");
  const blocks = [];
  let para = [];
  let listKind = null;
  let listItems = [];
  let quoteLines = [];
  let inCode = false;
  let codeLang = "";
  let codeLines = [];

  const flushPara = () => {
    if (para.length === 0) return;
    blocks.push({ kind: "paragraph", inlines: tokenizeInline(para.join(" "), lookupMap) });
    para = [];
  };

  const flushList = () => {
    if (listItems.length === 0) return;
    blocks.push({
      kind: listKind === "ol" ? "olist" : "list",
      items: listItems.map((item) => tokenizeInline(item, lookupMap)),
    });
    listKind = null;
    listItems = [];
  };

  const flushQuote = () => {
    if (quoteLines.length === 0) return;
    blocks.push({
      kind: "blockquote",
      lines: quoteLines.map((q) => tokenizeInline(q, lookup)),
    });
    quoteLines = [];
  };

  const flushCode = () => {
    blocks.push({
      kind: "codeblock",
      lang: codeLang.replace(/[^a-zA-Z0-9_-]/g, ""),
      code: codeLines.join("\n"),
    });
    inCode = false;
    codeLang = "";
    codeLines = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (inCode) {
      if (line.trim().startsWith("```")) {
        flushCode();
      } else {
        codeLines.push(line);
      }
      continue;
    }

    if (line.trim().startsWith("```")) {
      flushPara();
      flushList();
      flushQuote();
      inCode = true;
      codeLang = line.trim().slice(3).trim();
      codeLines = [];
      continue;
    }

    if (!line.trim()) {
      flushPara();
      flushList();
      flushQuote();
      continue;
    }

    if (hasUnescapedPipe(line) && i + 1 < lines.length) {
      const headerCells = parseTableRowCells(line);
      const aligns = parseTableSeparatorRow(lines[i + 1]);
      if (aligns && headerCells.length > 0 && aligns.length === headerCells.length) {
        flushPara();
        flushList();
        flushQuote();
        i += 1;
        const bodyRows = [];
        while (i + 1 < lines.length && isTableBodyRow(lines[i + 1])) {
          i += 1;
          bodyRows.push(normalizeTableRow(parseTableRowCells(lines[i]), headerCells.length));
        }
        blocks.push({
          kind: "table",
          alignments: aligns,
          headers: headerCells.map((c) => tokenizeInline(c, lookup)),
          rows: bodyRows.map((row) => row.map((c) => tokenizeInline(c, lookup))),
        });
        continue;
      }
    }

    if (isHrLine(line)) {
      flushPara();
      flushList();
      flushQuote();
      blocks.push({ kind: "hr" });
      continue;
    }

    const headingMatch = line.match(/^ {0,3}(#{1,6})[ \t]+(.+)$/);
    if (headingMatch) {
      flushPara();
      flushList();
      flushQuote();
      const headingText = stripAtxTrailingHashes(headingMatch[2]);
      blocks.push({
        kind: "heading",
        level: headingMatch[1].length,
        inlines: tokenizeInline(headingText, lookup),
      });
      continue;
    }

    const quoteMatch = line.match(/^>\s?(.*)$/);
    if (quoteMatch) {
      flushPara();
      flushList();
      quoteLines.push(quoteMatch[1]);
      continue;
    }

    const ulistItem = matchUnorderedListText(line);
    if (ulistItem !== null) {
      flushPara();
      flushQuote();
      if (listKind === "ol") flushList();
      listKind = "ul";
      listItems.push(ulistItem);
      continue;
    }

    const olistItem = matchOrderedListText(line);
    if (olistItem !== null) {
      flushPara();
      flushQuote();
      if (listKind === "ul") flushList();
      listKind = "ol";
      listItems.push(olistItem);
      continue;
    }

    flushList();
    flushQuote();
    para.push(line.trim());
  }

  if (inCode) flushCode();
  flushPara();
  flushList();
  flushQuote();
  return blocks;
}

function resolveXanaduTransclusionState(tok) {
  const baseSrc = `@${tok.handle}/${tok.siteSlug}/p/${tok.recordSlug}`;
  const verTag = `v${tok.version}`;
  const origin = `${baseSrc}@${verTag}`;
  const originHref = `/u/@${tok.handle}/${tok.siteSlug}/p/${tok.recordSlug}`;
  const sha = tok.sha256 || "";
  const res = tok.resolved || null;
  const resStatus = String(res?.status ?? res?.properties?.status ?? "").trim().toLowerCase();
  const resSha = String(res?.sha256 ?? res?.properties?.sha256 ?? "").trim().toLowerCase();
  const rawLatest =
    res?.latestVersion ??
    res?.["latest-version"] ??
    res?.properties?.latestVersion ??
    res?.properties?.["latest-version"];
  const latestVersion = Number.isInteger(rawLatest) ? rawLatest : null;
  const hashMismatch =
    resStatus === "hash-mismatch" || Boolean(sha && resSha && sha !== resSha);
  const unavailable =
    resStatus === "unavailable" ||
    resStatus === "quarantined" ||
    resStatus === "unpublished";
  const hasUpdate = Boolean(
    latestVersion && latestVersion > tok.version && !unavailable && !hashMismatch
  );
  let bodyText;
  if (hashMismatch) {
    bodyText = "[Transclusion blocked: SHA-256 checksum mismatch]";
  } else if (unavailable) {
    bodyText = `[Transclusion unavailable: ${baseSrc} quarantined or unpublished]`;
  } else if (res) {
    const rawBody = String(res.properties?.body ?? res.body ?? res.description ?? "");
    bodyText = rawBody || `[Transclusion: ${origin}]`;
  } else {
    bodyText = `[Transclusion: ${origin}]`;
  }
  let figClass = "xanadu-transclusion";
  if (hashMismatch) figClass = "xanadu-transclusion xanadu-tombstone xanadu-hash-mismatch";
  else if (unavailable) figClass = "xanadu-transclusion xanadu-tombstone";
  return {
    baseSrc,
    verTag,
    origin,
    originHref,
    sha,
    latestVersion,
    hasUpdate,
    bodyText,
    figClass,
  };
}

function serializeInline(tok) {
  switch (tok.kind || tok.type) {
    case "xanadu-transclude": {
      const st = resolveXanaduTransclusionState(tok);
      const updateBtn = st.hasUpdate
        ? ` <button type="button" class="xanadu-update-btn" data-xanadu-update="v${st.latestVersion}">Update to v${st.latestVersion}</button>`
        : "";
      return `<figure class="${st.figClass}" data-xanadu-source="${escapeHtml(st.baseSrc)}" data-xanadu-version="${escapeHtml(st.verTag)}" data-xanadu-sha256="${escapeHtml(st.sha)}"><figcaption class="xanadu-attribution"><a class="xanadu-origin-badge" href="${escapeHtml(st.originHref)}" data-xanadu-origin="${escapeHtml(st.origin)}">${escapeHtml(st.origin)}</a>${updateBtn}</figcaption><div class="xanadu-transclusion-body">${escapeHtml(st.bodyText)}</div></figure>`;
    }
    case "stage-link":
      return `<button type="button" class="stage-portal-link" data-stage-handle="${escapeHtml(tok.handle)}" data-stage-slug="${escapeHtml(tok.siteSlug)}" data-stage-room="${escapeHtml(tok.roomSlug)}">${escapeHtml(tok.label)}</button>`;
    case "code":
      return `<code>${escapeHtml(tok.text)}</code>`;
    case "bold":
      return `<strong>${(tok.children || []).map(serializeInline).join("")}</strong>`;
    case "italic":
      return `<em>${(tok.children || []).map(serializeInline).join("")}</em>`;
    case "strike":
      return `<del>${(tok.children || []).map(serializeInline).join("")}</del>`;
    case "image":
      return `<img src="${escapeHtml(tok.url)}" alt="${escapeHtml(tok.alt)}">`;
    case "link": {
      const isExt = /^https?:/i.test(tok.url);
      const rel = isExt ? ` target="_blank" rel="noopener noreferrer"` : "";
      const innerHtml = tok.children ? tok.children.map(serializeInline).join("") : escapeHtml(tok.label);
      return `<a href="${escapeHtml(tok.url)}"${rel}>${innerHtml}</a>`;
    }
    case "wikilink": {
      if (tok.resolved) {
        const slug = escapeHtml(encodeWikiSlug(tok.resolved));
        return `<a href="#wiki/${slug}" class="wikilink" data-wikilink="${escapeHtml(tok.resolved.id)}">${escapeHtml(tok.label)}</a>`;
      }
      return `<a href="#create/${escapeHtml(normalizeLookupKey(tok.target))}" class="wikilink wikilink-missing" data-wikilink-missing="${escapeHtml(tok.target)}">${escapeHtml(tok.label)}</a>`;
    }
    default:
      return escapeHtml(tok.text);
  }
}

function tableAlignAttr(align) {
  if (align === "left" || align === "center" || align === "right") {
    return ` style="text-align:${align}"`;
  }
  return "";
}

function applyDomCellAlign(el, align) {
  if (align === "left" || align === "center" || align === "right") {
    if (!el.style) el.style = {};
    el.style.textAlign = align;
  }
}

export function renderMarkdown(mdText, pageIndex = []) {
  const lookup = buildLookupMap(pageIndex);
  const blocks = parseMarkdownBlocks(mdText, lookup);
  const seenAnchors = new Map();
  return blocks
    .map((block) => {
      switch (block.kind) {
        case "heading": {
          const base = slugifyHeadingAnchor(inlinesPlainText(block.inlines));
          const cnt = (seenAnchors.get(base) || 0) + 1;
          seenAnchors.set(base, cnt);
          const anchor = cnt === 1 ? base : `${base}-${cnt}`;
          return `<h${block.level} id="${escapeHtml(anchor)}">${block.inlines.map(serializeInline).join("")}</h${block.level}>`;
        }
        case "paragraph":
          return `<p>${block.inlines.map(serializeInline).join("")}</p>`;
        case "list":
          return `<ul>${block.items.map((it) => `<li>${it.map(serializeInline).join("")}</li>`).join("")}</ul>`;
        case "olist":
          return `<ol>${block.items.map((it) => `<li>${it.map(serializeInline).join("")}</li>`).join("")}</ol>`;
        case "hr":
          return `<hr class="md-hr">`;
        case "table": {
          const thead = `<thead><tr>${block.headers.map((cell, idx) => `<th${tableAlignAttr(block.alignments[idx])}>${cell.map(serializeInline).join("")}</th>`).join("")}</tr></thead>`;
          const tbodyRows = block.rows
            .map((row) => `<tr>${row.map((cell, idx) => `<td${tableAlignAttr(block.alignments[idx])}>${cell.map(serializeInline).join("")}</td>`).join("")}</tr>`)
            .join("");
          return `<div class="md-table-wrap"><table class="md-table">${thead}<tbody>${tbodyRows}</tbody></table></div>`;
        }
        case "blockquote":
          return `<blockquote><p>${block.lines.map((l) => l.map(serializeInline).join("")).join("<br>")}</p></blockquote>`;
        case "codeblock": {
          const langAttr = block.lang ? ` class="language-${escapeHtml(block.lang)}"` : "";
          return `<pre><code${langAttr}>${escapeHtml(block.code)}</code></pre>`;
        }
        default:
          return "";
      }
    })
    .join("\n");
}

function appendInlineNodes(doc, parent, inlines, handlers) {
  for (const tok of inlines) {
    if (tok.kind === "text") {
      if (typeof doc.createTextNode === "function") {
        parent.append(doc.createTextNode(tok.text));
      } else {
        const span = doc.createElement("span");
        span.textContent = tok.text;
        parent.append(span);
      }
    } else if (tok.kind === "code") {
      const el = doc.createElement("code");
      el.textContent = tok.text;
      parent.append(el);
    } else if (tok.kind === "bold" || tok.kind === "italic" || tok.kind === "strike") {
      const tag = tok.kind === "bold" ? "strong" : tok.kind === "italic" ? "em" : "del";
      const el = doc.createElement(tag);
      appendInlineNodes(doc, el, tok.children || [], handlers);
      parent.append(el);
    } else if (tok.kind === "image") {
      const img = doc.createElement("img");
      img.src = tok.url;
      img.alt = tok.alt;
      parent.append(img);
    } else if (tok.kind === "link") {
      const a = doc.createElement("a");
      a.href = tok.url;
      const teleportTarget = parseWorldTeleportHref(tok.url);
      if (teleportTarget) {
        a.className = "world-teleport-link";
        a.dataset.worldId = teleportTarget.worldId;
        a.dataset.roomRoute = teleportTarget.roomRoute;
        a.addEventListener("click", (ev) => {
          if (ev?.metaKey || ev?.ctrlKey || ev?.shiftKey || (typeof ev?.button === "number" && ev.button !== 0)) {
            return;
          }
          ev?.preventDefault?.();
          handlers?.onWorldTeleport?.(teleportTarget.worldId, teleportTarget.roomRoute, tok);
        });
      } else if (/^https?:/i.test(tok.url)) {
        a.target = "_blank";
        a.rel = "noopener noreferrer";
      }
      if (tok.children) {
        appendInlineNodes(doc, a, tok.children, handlers);
      } else {
        a.textContent = tok.label;
      }
      parent.append(a);
    } else if ((tok.kind || tok.type) === "xanadu-transclude") {
      const st = resolveXanaduTransclusionState(tok);
      const figure = doc.createElement("figure");
      figure.className = st.figClass;
      figure.dataset.xanaduSource = st.baseSrc;
      figure.dataset.xanaduVersion = st.verTag;
      figure.dataset.xanaduSha256 = st.sha;

      const figcaption = doc.createElement("figcaption");
      figcaption.className = "xanadu-attribution";

      const badge = doc.createElement("a");
      badge.className = "xanadu-origin-badge";
      badge.href = st.originHref;
      badge.dataset.xanaduOrigin = st.origin;
      badge.textContent = st.origin;
      badge.addEventListener("click", (ev) => {
        if (ev?.metaKey || ev?.ctrlKey || ev?.shiftKey || (typeof ev?.button === "number" && ev.button !== 0)) {
          return;
        }
        if (typeof handlers?.onXanaduOrigin === "function") {
          ev?.preventDefault?.();
          handlers.onXanaduOrigin(tok, st);
        }
      });
      figcaption.append(badge);

      if (st.hasUpdate) {
        const nextVerTag = `v${st.latestVersion}`;
        const updBtn = doc.createElement("button");
        updBtn.type = "button";
        updBtn.className = "xanadu-update-btn";
        updBtn.dataset.xanaduUpdate = nextVerTag;
        updBtn.textContent = `Update to ${nextVerTag}`;
        updBtn.addEventListener("click", (ev) => {
          ev?.preventDefault?.();
          handlers?.onXanaduUpdate?.(tok, st.latestVersion, st);
        });
        figcaption.append(updBtn);
      }

      const bodyDiv = doc.createElement("div");
      bodyDiv.className = "xanadu-transclusion-body";
      bodyDiv.textContent = st.bodyText;

      figure.append(figcaption);
      figure.append(bodyDiv);
      parent.append(figure);
    } else if ((tok.kind || tok.type) === "stage-link") {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "stage-portal-link";
      btn.dataset.stageHandle = tok.handle;
      btn.dataset.stageSlug = tok.siteSlug;
      btn.dataset.stageRoom = tok.roomSlug;
      btn.textContent = tok.label;
      btn.addEventListener("click", (ev) => {
        ev?.preventDefault?.();
        handlers?.onStageLink?.(tok);
      });
      parent.append(btn);
    } else if (tok.kind === "wikilink") {
      const a = doc.createElement("a");
      if (tok.resolved) {
        const slug = encodeWikiSlug(tok.resolved);
        a.href =
          typeof handlers?.buildWikiHref === "function"
            ? handlers.buildWikiHref(tok.resolved, tok)
            : `#wiki/${slug}`;
        a.className = "wikilink";
        a.dataset.wikilink = tok.resolved.id;
        a.textContent = tok.label;
        a.addEventListener("click", (ev) => {
          if (ev?.metaKey || ev?.ctrlKey || ev?.shiftKey || (typeof ev?.button === "number" && ev.button !== 0)) {
            return;
          }
          ev?.preventDefault?.();
          handlers?.onWikilink?.(tok.resolved, tok);
        });
      } else {
        a.href = `#create/${normalizeLookupKey(tok.target)}`;
        a.className = "wikilink wikilink-missing";
        a.dataset.wikilinkMissing = tok.target;
        a.textContent = tok.label;
        a.addEventListener("click", (ev) => {
          if (ev?.metaKey || ev?.ctrlKey || ev?.shiftKey || (typeof ev?.button === "number" && ev.button !== 0)) {
            return;
          }
          ev?.preventDefault?.();
          handlers?.onMissingWikilink?.(tok.target, tok);
        });
      }
      parent.append(a);
    }
  }
}

export function renderMarkdownDom(doc, mdText, pageIndex = [], handlers = {}) {
  const container = doc.createElement("div");
  container.className = "markdown-prose";
  const lookup = buildLookupMap(pageIndex);
  const blocks = parseMarkdownBlocks(mdText, lookup);
  const seenAnchors = new Map();
  for (const block of blocks) {
    if (block.kind === "heading") {
      const h = doc.createElement(`h${block.level}`);
      const base = slugifyHeadingAnchor(inlinesPlainText(block.inlines));
      const cnt = (seenAnchors.get(base) || 0) + 1;
      seenAnchors.set(base, cnt);
      const anchor = cnt === 1 ? base : `${base}-${cnt}`;
      h.id = anchor;
      h.tabIndex = -1;
      appendInlineNodes(doc, h, block.inlines, handlers);
      container.append(h);
    } else if (block.kind === "paragraph") {
      const p = doc.createElement("p");
      appendInlineNodes(doc, p, block.inlines, handlers);
      container.append(p);
    } else if (block.kind === "list" || block.kind === "olist") {
      const listEl = doc.createElement(block.kind === "olist" ? "ol" : "ul");
      for (const itemInlines of block.items) {
        const li = doc.createElement("li");
        appendInlineNodes(doc, li, itemInlines, handlers);
        listEl.append(li);
      }
      container.append(listEl);
    } else if (block.kind === "hr") {
      const hr = doc.createElement("hr");
      hr.className = "md-hr";
      container.append(hr);
    } else if (block.kind === "table") {
      const wrap = doc.createElement("div");
      wrap.className = "md-table-wrap";
      const table = doc.createElement("table");
      table.className = "md-table";
      const thead = doc.createElement("thead");
      const headTr = doc.createElement("tr");
      block.headers.forEach((cellInlines, idx) => {
        const th = doc.createElement("th");
        applyDomCellAlign(th, block.alignments[idx]);
        appendInlineNodes(doc, th, cellInlines, handlers);
        headTr.append(th);
      });
      thead.append(headTr);
      table.append(thead);
      const tbody = doc.createElement("tbody");
      for (const row of block.rows) {
        const tr = doc.createElement("tr");
        row.forEach((cellInlines, idx) => {
          const td = doc.createElement("td");
          applyDomCellAlign(td, block.alignments[idx]);
          appendInlineNodes(doc, td, cellInlines, handlers);
          tr.append(td);
        });
        tbody.append(tr);
      }
      table.append(tbody);
      wrap.append(table);
      container.append(wrap);
    } else if (block.kind === "blockquote") {
      const bq = doc.createElement("blockquote");
      for (const lineInlines of block.lines) {
        const p = doc.createElement("p");
        appendInlineNodes(doc, p, lineInlines, handlers);
        bq.append(p);
      }
      container.append(bq);
    } else if (block.kind === "codeblock") {
      const pre = doc.createElement("pre");
      const code = doc.createElement("code");
      if (block.lang) code.className = `language-${block.lang}`;
      code.textContent = block.code;
      pre.append(code);
      container.append(pre);
    }
  }
  return container;
}
