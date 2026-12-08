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
      if (tok.kind === "wikilink") return tok.label || "";
      if (tok.kind === "link") return tok.children ? tokensRawPlainText(tok.children) : (tok.label || "");
      if (tok.kind === "image") return tok.alt || "";
      if (tok.children) return tokensRawPlainText(tok.children);
      return tok.text || "";
    })
    .join("");
}

const EMPTY_LOOKUP = new Map();

function stripInlineMarkdownPlain(text) {
  return tokensRawPlainText(tokenizeInline(String(text || ""), EMPTY_LOOKUP));
}

export function fallbackMarkdownExcerpt(md, maxLen = 160) {
  if (typeof md !== "string") return "";
  const limit = Number.isFinite(maxLen) && maxLen > 0 ? Math.floor(maxLen) : 160;
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  let inCode = false;
  const parts = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      inCode = !inCode;
      continue;
    }
    if (inCode || !trimmed) continue;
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
  const slice = joined.slice(0, Math.max(0, limit - 3));
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace > Math.floor(limit / 2) ? lastSpace : slice.length;
  return `${slice.slice(0, cut).trim()}...`;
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
    if (!item || !item.id) continue;
    const candidates = [
      item.id,
      item.slug,
      item.properties?.slug,
      item.title,
      item.properties?.title,
      item.name,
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

function tokenizeInline(rawText, lookup, depth = 0) {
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
            const barIdx = inner.indexOf("|");
            const target = barIdx >= 0 ? inner.slice(0, barIdx).trim() : inner;
            const label = barIdx >= 0 ? inner.slice(barIdx + 1).trim() || target : target;
            if (target) {
              const resolved = lookup.get(normalizeLookupKey(target)) || null;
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

function parseMarkdownBlocks(mdText, lookup) {
  const src = String(mdText ?? "").replace(/\r\n/g, "\n");
  if (!src.trim()) return [];

  const lines = src.split("\n");
  const blocks = [];
  let para = [];
  let listItems = [];
  let quoteLines = [];
  let inCode = false;
  let codeLang = "";
  let codeLines = [];

  const flushPara = () => {
    if (para.length === 0) return;
    blocks.push({ kind: "paragraph", inlines: tokenizeInline(para.join(" "), lookup) });
    para = [];
  };

  const flushList = () => {
    if (listItems.length === 0) return;
    blocks.push({
      kind: "list",
      items: listItems.map((item) => tokenizeInline(item, lookup)),
    });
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

  for (const line of lines) {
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

    const listMatch = line.match(/^\s*[-*]\s+(.+)$/);
    if (listMatch) {
      flushPara();
      flushQuote();
      listItems.push(listMatch[1]);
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

function serializeInline(tok) {
  switch (tok.kind) {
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
    } else if (block.kind === "list") {
      const ul = doc.createElement("ul");
      for (const itemInlines of block.items) {
        const li = doc.createElement("li");
        appendInlineNodes(doc, li, itemInlines, handlers);
        ul.append(li);
      }
      container.append(ul);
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
