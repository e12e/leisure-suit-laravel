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

function isSafeHref(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/") || trimmed.startsWith("#")) return true;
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

export function normalizeLookupKey(text) {
  return String(text || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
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

const INLINE_PATTERN =
  /(`[^`\n]+`|\[\[[^\[\]]+?\]\]|\[[^\]]+\]\([^)\s]+\)|\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g;

function tokenizeInline(rawText, lookup) {
  const text = String(rawText || "");
  const tokens = [];
  let cursor = 0;
  INLINE_PATTERN.lastIndex = 0;
  let match;

  while ((match = INLINE_PATTERN.exec(text)) !== null) {
    if (match.index > cursor) {
      tokens.push({ kind: "text", text: text.slice(cursor, match.index) });
    }
    const raw = match[0];
    if (raw.startsWith("`")) {
      tokens.push({ kind: "code", text: raw.slice(1, -1) });
    } else if (raw.startsWith("[[")) {
      const inner = raw.slice(2, -2).trim();
      const barIdx = inner.indexOf("|");
      const target = barIdx >= 0 ? inner.slice(0, barIdx).trim() : inner;
      const label =
        barIdx >= 0 ? inner.slice(barIdx + 1).trim() || target : target;
      const resolved = lookup.get(normalizeLookupKey(target));
      tokens.push({
        kind: "wikilink",
        target,
        label,
        resolved: resolved || null,
      });
    } else if (raw.startsWith("[")) {
      const sepIdx = raw.indexOf("](");
      const label = raw.slice(1, sepIdx);
      const url = raw.slice(sepIdx + 2, -1);
      if (isSafeHref(url)) {
        tokens.push({ kind: "link", label, url: url.trim() });
      } else {
        tokens.push({ kind: "text", text: label });
      }
    } else if (raw.startsWith("**")) {
      tokens.push({ kind: "bold", text: raw.slice(2, -2) });
    } else if (raw.startsWith("*")) {
      tokens.push({ kind: "italic", text: raw.slice(1, -1) });
    }
    cursor = match.index + raw.length;
  }

  if (cursor < text.length) {
    tokens.push({ kind: "text", text: text.slice(cursor) });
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

    const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      flushPara();
      flushList();
      flushQuote();
      blocks.push({
        kind: "heading",
        level: headingMatch[1].length,
        inlines: tokenizeInline(headingMatch[2], lookup),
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
      return `<strong>${escapeHtml(tok.text)}</strong>`;
    case "italic":
      return `<em>${escapeHtml(tok.text)}</em>`;
    case "link": {
      const isExt = /^https?:/i.test(tok.url);
      const rel = isExt ? ` target="_blank" rel="noopener noreferrer"` : "";
      return `<a href="${escapeHtml(tok.url)}"${rel}>${escapeHtml(tok.label)}</a>`;
    }
    case "wikilink": {
      if (tok.resolved) {
        const slug = escapeHtml(tok.resolved.properties?.slug || tok.resolved.id);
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
  return blocks
    .map((block) => {
      switch (block.kind) {
        case "heading":
          return `<h${block.level}>${block.inlines.map(serializeInline).join("")}</h${block.level}>`;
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
    } else if (tok.kind === "code" || tok.kind === "bold" || tok.kind === "italic") {
      const tag = tok.kind === "code" ? "code" : tok.kind === "bold" ? "strong" : "em";
      const el = doc.createElement(tag);
      el.textContent = tok.text;
      parent.append(el);
    } else if (tok.kind === "link") {
      const a = doc.createElement("a");
      a.href = tok.url;
      if (/^https?:/i.test(tok.url)) {
        a.target = "_blank";
        a.rel = "noopener noreferrer";
      }
      a.textContent = tok.label;
      parent.append(a);
    } else if (tok.kind === "wikilink") {
      const a = doc.createElement("a");
      if (tok.resolved) {
        const slug = tok.resolved.properties?.slug || tok.resolved.id;
        a.href = `#wiki/${slug}`;
        a.className = "wikilink";
        a.dataset.wikilink = tok.resolved.id;
        a.textContent = tok.label;
        a.addEventListener("click", (ev) => {
          ev.preventDefault();
          handlers?.onWikilink?.(tok.resolved, tok);
        });
      } else {
        a.href = `#create/${normalizeLookupKey(tok.target)}`;
        a.className = "wikilink wikilink-missing";
        a.dataset.wikilinkMissing = tok.target;
        a.textContent = tok.label;
        a.addEventListener("click", (ev) => {
          ev.preventDefault();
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
  for (const block of blocks) {
    if (block.kind === "heading") {
      const h = doc.createElement(`h${block.level}`);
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
