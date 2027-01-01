/**
 * Edge RSS 2.0, Atom 1.0, JSON Feed & OPML 2.0 Fetch, Sanitization, and Sync Handlers.
 *
 * Security invariants:
 * - Public HTTPS URLs only (ports empty or 443, no embedded credentials)
 * - Blocks localhost, .local, .internal, .localhost, private/loopback/CGNAT/multicast IPv4, and IPv6 literals
 * - Uses fetch(..., { redirect: "manual" }) for Cloudflare workerd compatibility and re-validates every 3xx hop
 * - Rejects XML DOCTYPE / ENTITY declarations and bounds response reads to 512 KiB
 */

import { assertSameOrigin, getSessionUser } from "./auth.js";
import {
  checkEdgeRateLimit,
  jsonResponse,
  readBoundedText,
  readJsonBody,
} from "./security.js";
import {
  MAX_STATE_JSON_BYTES,
  applyStructuredAction,
  buildPureScene,
  ensureNormalizedSchema,
  findOwnedSiteOrError,
  formatSiteRow,
  getSiteSpecSource,
  hydrateSiteState,
  stripTransientSessionFlags,
  syncNormalizedTables,
} from "./sites.js";

export const DEFAULT_MAX_FEED_BYTES = 512 * 1024;
export const DEFAULT_FETCH_TIMEOUT_MS = 5000;
export const DEFAULT_MAX_REDIRECT_HOPS = 3;
export const MAX_ITEMS_PER_FEED = 25;
export const MAX_SYNC_FEEDS_PER_RUN = 10;
export const MAX_SYNC_ITEMS_PER_FEED = 15;
export const MAX_CRON_SITES_PER_TICK = 5;

const FEED_ACCEPT_HEADER =
  "application/rss+xml, application/atom+xml, application/feed+json, application/xml, text/xml, text/html;q=0.8";
const FEED_USER_AGENT = "LSL-Wire-Reader/1.0";
const FEED_CACHE_TTL_SECONDS = 300;
const BASE_ABSTRACT_KINDS = new Set(["thing", "person", "scenery", "content", "map"]);

const NAMED_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "-",
  mdash: "--",
  lsquo: "'",
  rsquo: "'",
  ldquo: '"',
  rdquo: '"',
  hellip: "...",
};

function isBlockedIpv4Tuple(octets) {
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8 (unspecified)
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a >= 224 && a <= 239) return true; // 224.0.0.0/4 (multicast)
  if (a >= 240) return true; // 240.0.0.0/4 (reserved / broadcast)
  return false;
}

/**
 * Validate that a candidate feed URL is a safe public HTTPS endpoint.
 * @param {string} rawUrl
 * @returns {boolean}
 */
export function isSafePublicFeedUrl(rawUrl) {
  if (typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return false;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port !== "" && parsed.port !== "443") return false;

  const rawHost = parsed.hostname.toLowerCase();
  if (!rawHost) return false;
  if (rawHost.startsWith("[") || rawHost.endsWith("]") || rawHost.includes(":")) {
    return false;
  }

  const host = rawHost.replace(/\.+$/, "");
  if (!host) return false;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return false;
  }

  if (/^(?:\d+|0x[0-9a-f]+)$/i.test(host)) {
    return false;
  }

  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const octets = [
      Number(ipv4Match[1]),
      Number(ipv4Match[2]),
      Number(ipv4Match[3]),
      Number(ipv4Match[4]),
    ];
    if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return false;
    }
    if (isBlockedIpv4Tuple(octets)) {
      return false;
    }
  }

  return true;
}

/**
 * Validate an article/site link as safe HTTP(S) without embedded credentials.
 * @param {string} rawUrl
 * @returns {boolean}
 */
export function isSafeHttpUrl(rawUrl) {
  if (typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    if (parsed.username || parsed.password) return false;
    return Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Fetch a feed URL safely using redirect: "manual" and strict SSRF re-validation per hop.
 * @param {string} rawUrl
 * @param {object} [options]
 * @returns {Promise<{url: string, contentType: string, text: string, status: number}>}
 */
export async function safeFetchFeedUrl(
  rawUrl,
  {
    fetchImpl = fetch,
    maxHops = DEFAULT_MAX_REDIRECT_HOPS,
    timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
    maxBytes = DEFAULT_MAX_FEED_BYTES,
  } = {},
) {
  if (!isSafePublicFeedUrl(rawUrl)) {
    throw new Error("Unsafe or invalid feed URL. Public HTTPS URL required.");
  }

  let currentUrl = new URL(String(rawUrl).trim()).toString();
  const hopLimit = Math.max(0, Number.isFinite(Number(maxHops)) ? Math.floor(Number(maxHops)) : 3);

  for (let hop = 0; hop <= hopLimit; hop += 1) {
    if (!isSafePublicFeedUrl(currentUrl)) {
      throw new Error("Redirect target blocked by SSRF policy.");
    }

    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer =
      controller && timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;

    let resp;
    try {
      resp = await fetchImpl(currentUrl, {
        redirect: "manual",
        headers: {
          Accept: FEED_ACCEPT_HEADER,
          "User-Agent": FEED_USER_AGENT,
        },
        ...(controller ? { signal: controller.signal } : {}),
      });
    } finally {
      if (timer !== null) clearTimeout(timer);
    }

    if (resp && resp.status >= 300 && resp.status < 400) {
      const location = resp.headers?.get?.("location");
      try {
        await resp.body?.cancel?.();
      } catch {
        // Ignore stream cancel errors on redirect responses
      }
      if (!location || !String(location).trim()) {
        throw new Error(`Feed redirect (${resp.status}) missing Location header.`);
      }
      if (hop >= hopLimit) {
        throw new Error(`Too many redirects (exceeded ${hopLimit} hops).`);
      }
      let nextUrl;
      try {
        nextUrl = new URL(String(location).trim(), currentUrl).toString();
      } catch {
        throw new Error("Invalid redirect Location URL.");
      }
      if (!isSafePublicFeedUrl(nextUrl)) {
        throw new Error("Redirect target blocked by SSRF policy.");
      }
      currentUrl = nextUrl;
      continue;
    }

    if (!resp || !resp.ok) {
      const status = resp?.status ?? 0;
      throw new Error(`Feed fetch failed with HTTP ${status}.`);
    }

    const text = await readBoundedText(resp, maxBytes);
    if (text === null) {
      throw new Error(`Feed response exceeds ${maxBytes} byte limit.`);
    }

    return {
      url: currentUrl,
      contentType: String(resp.headers?.get?.("content-type") || ""),
      text,
      status: resp.status,
    };
  }

  throw new Error(`Too many redirects (exceeded ${hopLimit} hops).`);
}

function decodeEntities(raw) {
  return String(raw ?? "").replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (match, ent) => {
    const lower = ent.toLowerCase();
    if (Object.hasOwn(NAMED_ENTITIES, lower)) {
      return NAMED_ENTITIES[lower];
    }
    if (lower.startsWith("#x")) {
      const cp = Number.parseInt(lower.slice(2), 16);
      if (Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)) {
        return String.fromCodePoint(cp);
      }
      return "";
    }
    if (lower.startsWith("#")) {
      const cp = Number.parseInt(lower.slice(1), 10);
      if (Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)) {
        return String.fromCodePoint(cp);
      }
      return "";
    }
    return match;
  });
}

function parseTagAttributes(attrSource) {
  const attrs = {};
  const attrRe = /([a-zA-Z_:][\w:.-]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = attrRe.exec(attrSource)) !== null) {
    const key = match[1].toLowerCase();
    const rawVal = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[key] = decodeEntities(rawVal);
  }
  return attrs;
}

/**
 * Discover a public HTTPS RSS, Atom, or JSON Feed URL from HTML <link rel="alternate"> tags.
 * @param {string} html
 * @param {string} baseUrl
 * @returns {string|null}
 */
export function discoverFeedUrlFromHtml(html, baseUrl) {
  if (typeof html !== "string" || !html.trim()) return null;
  const allowedTypes = new Set([
    "application/rss+xml",
    "application/atom+xml",
    "application/feed+json",
  ]);

  const linkRe = /<link\b([^>]*)>/gi;
  let match;
  while ((match = linkRe.exec(html)) !== null) {
    const attrs = parseTagAttributes(match[1] || "");
    const relTokens = String(attrs.rel || "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (!relTokens.includes("alternate")) continue;

    const mime = String(attrs.type || "")
      .toLowerCase()
      .split(";")[0]
      .trim();
    if (!allowedTypes.has(mime)) continue;

    const href = String(attrs.href || "").trim();
    if (!href) continue;

    try {
      const resolved = new URL(href, baseUrl).toString();
      if (isSafePublicFeedUrl(resolved)) {
        return resolved;
      }
    } catch {
      // Skip malformed href
    }
  }

  return null;
}

function rejectUnsafeXmlDeclarations(xmlText) {
  if (/<!(?:ENTITY|DOCTYPE)\b/i.test(xmlText)) {
    throw new Error("Feed XML contains forbidden DOCTYPE or ENTITY declaration.");
  }
}

function parseXmlDocument(xmlText) {
  const src = String(xmlText ?? "").replace(/^\uFEFF/, "");
  const root = { tagName: "#root", localName: "#root", attrs: {}, children: [], textParts: [] };
  const stack = [root];
  let cursor = 0;
  let nodeCount = 0;
  const maxNodes = 25_000;

  while (cursor < src.length && nodeCount < maxNodes) {
    const lt = src.indexOf("<", cursor);
    if (lt === -1) {
      const tail = src.slice(cursor);
      if (tail) stack[stack.length - 1].textParts.push(decodeEntities(tail));
      break;
    }

    if (lt > cursor) {
      stack[stack.length - 1].textParts.push(decodeEntities(src.slice(cursor, lt)));
    }

    if (src.startsWith("<![CDATA[", lt)) {
      const endCdata = src.indexOf("]]>", lt + 9);
      if (endCdata === -1) {
        stack[stack.length - 1].textParts.push(src.slice(lt + 9));
        break;
      }
      stack[stack.length - 1].textParts.push(src.slice(lt + 9, endCdata));
      cursor = endCdata + 3;
      continue;
    }

    if (src.startsWith("<!--", lt)) {
      const endComment = src.indexOf("-->", lt + 4);
      cursor = endComment === -1 ? src.length : endComment + 3;
      continue;
    }

    if (src.startsWith("<?", lt)) {
      const endPi = src.indexOf("?>", lt + 2);
      cursor = endPi === -1 ? src.length : endPi + 2;
      continue;
    }

    if (src.startsWith("</", lt)) {
      const gt = src.indexOf(">", lt + 2);
      if (gt === -1) break;
      const closeName = src.slice(lt + 2, gt).trim().toLowerCase();
      for (let idx = stack.length - 1; idx >= 1; idx -= 1) {
        if (stack[idx].tagName === closeName || stack[idx].localName === closeName.split(":").pop()) {
          stack.length = idx;
          break;
        }
      }
      cursor = gt + 1;
      continue;
    }

    // Opening tag: scan until '>' respecting quoted attribute values
    let pos = lt + 1;
    let quote = null;
    while (pos < src.length) {
      const ch = src[pos];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      pos += 1;
    }
    if (pos >= src.length) break;

    const rawTagInner = src.slice(lt + 1, pos).trim();
    cursor = pos + 1;
    if (!rawTagInner) continue;

    const selfClosing = rawTagInner.endsWith("/");
    const cleanInner = selfClosing ? rawTagInner.slice(0, -1).trim() : rawTagInner;
    const spaceIdx = cleanInner.search(/\s/);
    const rawName = (spaceIdx === -1 ? cleanInner : cleanInner.slice(0, spaceIdx)).toLowerCase();
    if (!rawName || !/^[a-z_:][\w:.-]*$/i.test(rawName)) continue;

    const attrSrc = spaceIdx === -1 ? "" : cleanInner.slice(spaceIdx + 1);
    const localName = rawName.includes(":") ? rawName.split(":").pop() : rawName;
    const node = {
      tagName: rawName,
      localName,
      attrs: attrSrc ? parseTagAttributes(attrSrc) : {},
      children: [],
      textParts: [],
    };
    nodeCount += 1;
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
  }

  return root;
}

function getNodeText(node) {
  if (!node) return "";
  const parts = [...node.textParts];
  for (const child of node.children) {
    parts.push(getNodeText(child));
  }
  return parts.join("");
}

function findDirectChild(parent, tagOrLocal) {
  if (!parent?.children) return null;
  const target = tagOrLocal.toLowerCase();
  return (
    parent.children.find((c) => c.tagName === target) ||
    parent.children.find((c) => c.localName === target) ||
    null
  );
}

function findDirectChildren(parent, tagOrLocal) {
  if (!parent?.children) return [];
  const target = tagOrLocal.toLowerCase();
  return parent.children.filter((c) => c.tagName === target || c.localName === target);
}

function stripDangerousHtmlToProse(rawHtml) {
  let out = String(rawHtml ?? "");
  if (!out) return "";

  const stripBlock = (text) =>
    text
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
      .replace(/<script\b[\s\S]*$/gi, " ")
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
      .replace(/<style\b[\s\S]*$/gi, " ")
      .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, " ")
      .replace(/<iframe\b[^>]*\/?>/gi, " ")
      .replace(/<object\b[^>]*>[\s\S]*?<\/object>/gi, " ")
      .replace(/<embed\b[^>]*\/?>/gi, " ")
      .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, " ");

  out = stripBlock(out);

  // Convert safe links to markdown [text](url); drop unsafe href schemes
  out = out.replace(
    /<a\b([^>]*)>([\s\S]*?)<\/a>/gi,
    (_m, attrStr, inner) => {
      const attrs = parseTagAttributes(attrStr || "");
      const label = stripDangerousHtmlToProse(inner).trim();
      const href = String(attrs.href || "").trim();
      if (href && isSafeHttpUrl(href)) {
        return label ? `[${label}](${href})` : href;
      }
      return label;
    },
  );

  out = out
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<(?:br|hr)\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|h[1-6]|blockquote|tr|li|ul|ol|section|article)>/gi, "\n")
    .replace(/<[^>]+>/g, " ");

  out = decodeEntities(out);
  // Second safety pass in case feed content double-encoded dangerous tags
  out = stripBlock(out)
    .replace(/<\/?[a-zA-Z!][^>]*>/g, " ")
    .replace(/\bon[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, " ");

  return out
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function normalizePublishedOn(rawDate) {
  const s = String(rawDate ?? "").trim();
  if (!s) return "";
  const isoMatch = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) {
    const parsedIso = Date.parse(isoMatch[1]);
    if (Number.isFinite(parsedIso)) {
      return isoMatch[1];
    }
  }
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms).toISOString().slice(0, 10);
}

function normalizeFeedItem({ guid, title, link, publishedOn, summary }) {
  const cleanTitle = stripDangerousHtmlToProse(title) || "(Untitled)";
  const cleanLink = isSafeHttpUrl(link) ? String(link).trim() : "";
  const cleanSummary = stripDangerousHtmlToProse(summary);
  const cleanGuid = String(guid || cleanLink || cleanTitle).trim();
  return {
    guid: cleanGuid,
    title: cleanTitle,
    link: cleanLink,
    publishedOn: normalizePublishedOn(publishedOn),
    summary: cleanSummary,
  };
}

function pickAtomLink(node) {
  const links = findDirectChildren(node, "link");
  for (const linkNode of links) {
    const rel = String(linkNode.attrs?.rel || "alternate").toLowerCase().trim();
    const href = String(linkNode.attrs?.href || "").trim();
    if ((rel === "alternate" || rel === "") && isSafeHttpUrl(href)) {
      return href;
    }
  }
  for (const linkNode of links) {
    const rel = String(linkNode.attrs?.rel || "").toLowerCase().trim();
    const href = String(linkNode.attrs?.href || "").trim();
    if (rel !== "self" && rel !== "enclosure" && isSafeHttpUrl(href)) {
      return href;
    }
  }
  return "";
}

function parseJsonFeed(rawText, feedUrl) {
  let data;
  try {
    data = JSON.parse(rawText);
  } catch {
    throw new Error("Invalid JSON Feed document.");
  }
  if (!data || typeof data !== "object" || typeof data.version !== "string") {
    throw new Error("JSON document is missing JSON Feed version.");
  }
  if (!data.version.startsWith("https://jsonfeed.org/")) {
    throw new Error("Unsupported JSON Feed version.");
  }
  const fallbackHost = (() => {
    try {
      return new URL(feedUrl).hostname;
    } catch {
      return "Feed";
    }
  })();

  const feedTitle = stripDangerousHtmlToProse(data.title || "") || fallbackHost;
  const siteUrl = isSafeHttpUrl(data.home_page_url) ? data.home_page_url.trim() : "";
  const rawItems = Array.isArray(data.items) ? data.items.slice(0, MAX_ITEMS_PER_FEED) : [];

  const items = rawItems.map((item) =>
    normalizeFeedItem({
      guid: item?.id || item?.url || item?.external_url || "",
      title: item?.title || "",
      link: item?.url || item?.external_url || "",
      publishedOn: item?.date_published || item?.date_modified || "",
      summary: item?.content_text || item?.summary || item?.content_html || "",
    }),
  );

  return { feedTitle, feedUrl, siteUrl, items };
}

function parseAtomFeed(feedNode, feedUrl) {
  const feedTitle =
    stripDangerousHtmlToProse(getNodeText(findDirectChild(feedNode, "title"))) ||
    (() => {
      try {
        return new URL(feedUrl).hostname;
      } catch {
        return "Feed";
      }
    })();
  const siteUrl = pickAtomLink(feedNode);
  const entries = findDirectChildren(feedNode, "entry").slice(0, MAX_ITEMS_PER_FEED);

  const items = entries.map((entry) => {
    const idText = getNodeText(findDirectChild(entry, "id")).trim();
    const titleText = getNodeText(findDirectChild(entry, "title"));
    const linkHref = pickAtomLink(entry);
    const pubText =
      getNodeText(findDirectChild(entry, "published")).trim() ||
      getNodeText(findDirectChild(entry, "updated")).trim();
    const contentNode = findDirectChild(entry, "content") || findDirectChild(entry, "summary");
    const summaryText = getNodeText(contentNode);

    return normalizeFeedItem({
      guid: idText || linkHref || titleText,
      title: titleText,
      link: linkHref,
      publishedOn: pubText,
      summary: summaryText,
    });
  });

  return { feedTitle, feedUrl, siteUrl, items };
}

function parseRssFeed(rootDoc, rssOrChannelNode, feedUrl) {
  const channelNode =
    rssOrChannelNode.localName === "channel"
      ? rssOrChannelNode
      : findDirectChild(rssOrChannelNode, "channel") || rssOrChannelNode;

  const feedTitle =
    stripDangerousHtmlToProse(getNodeText(findDirectChild(channelNode, "title"))) ||
    (() => {
      try {
        return new URL(feedUrl).hostname;
      } catch {
        return "Feed";
      }
    })();

  const rawSiteLink = getNodeText(
    channelNode.children.find((c) => c.tagName === "link") || findDirectChild(channelNode, "link"),
  ).trim();
  const siteUrl = isSafeHttpUrl(rawSiteLink) ? rawSiteLink : "";

  let rawItems = findDirectChildren(channelNode, "item");
  if (rawItems.length === 0 && rssOrChannelNode !== channelNode) {
    rawItems = findDirectChildren(rssOrChannelNode, "item");
  }
  if (rawItems.length === 0) {
    rawItems = findDirectChildren(rootDoc, "item");
  }

  const items = rawItems.slice(0, MAX_ITEMS_PER_FEED).map((item) => {
    const guidText = getNodeText(findDirectChild(item, "guid")).trim();
    const titleText = getNodeText(findDirectChild(item, "title"));
    const linkNode = item.children.find((c) => c.tagName === "link") || findDirectChild(item, "link");
    let linkHref = getNodeText(linkNode).trim();
    if (!isSafeHttpUrl(linkHref) && linkNode?.attrs?.href && isSafeHttpUrl(linkNode.attrs.href)) {
      linkHref = linkNode.attrs.href.trim();
    }
    if (!isSafeHttpUrl(linkHref) && isSafeHttpUrl(guidText)) {
      linkHref = guidText;
    }

    const pubText =
      getNodeText(findDirectChild(item, "pubdate")).trim() ||
      getNodeText(findDirectChild(item, "dc:date")).trim() ||
      getNodeText(findDirectChild(item, "published")).trim() ||
      getNodeText(findDirectChild(item, "updated")).trim();

    const bodyNode =
      findDirectChild(item, "content:encoded") ||
      findDirectChild(item, "description") ||
      findDirectChild(item, "summary") ||
      findDirectChild(item, "content");

    return normalizeFeedItem({
      guid: guidText || linkHref || titleText,
      title: titleText,
      link: linkHref,
      publishedOn: pubText,
      summary: getNodeText(bodyNode),
    });
  });

  return { feedTitle, feedUrl, siteUrl, items };
}

/**
 * Parse RSS 2.0, Atom 1.0, or JSON Feed into normalized sanitized items (max 25).
 * @param {string} rawText
 * @param {string} feedUrl
 * @param {string} [contentType]
 * @returns {{feedTitle: string, feedUrl: string, siteUrl: string, items: Array<object>}}
 */
export function parseFeedDocument(rawText, feedUrl, contentType = "") {
  if (typeof rawText !== "string" || !rawText.trim()) {
    throw new Error("Feed response body is empty.");
  }
  const trimmed = rawText.replace(/^\uFEFF/, "").trim();
  const ct = String(contentType || "").toLowerCase();

  if (ct.includes("json") || trimmed.startsWith("{")) {
    return parseJsonFeed(trimmed, feedUrl);
  }

  rejectUnsafeXmlDeclarations(trimmed);
  const doc = parseXmlDocument(trimmed);
  const rootEl = doc.children[0];
  if (!rootEl) {
    throw new Error("Unsupported or malformed feed document.");
  }

  if (rootEl.localName === "feed") {
    return parseAtomFeed(rootEl, feedUrl);
  }
  if (rootEl.localName === "rss" || rootEl.localName === "channel" || rootEl.localName === "rdf") {
    return parseRssFeed(doc, rootEl, feedUrl);
  }

  throw new Error(`Unsupported feed root element '<${rootEl.tagName}>'.`);
}

function escapeXml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Parse OPML 2.0 XML into sanitized public HTTPS feed subscription objects.
 * @param {string} xmlText
 * @returns {Array<{title: string, feedUrl: string, htmlUrl: string, category: string}>}
 */
export function parseOpml(xmlText) {
  if (typeof xmlText !== "string" || !xmlText.trim()) {
    throw new Error("OPML document is empty.");
  }
  rejectUnsafeXmlDeclarations(xmlText);
  const doc = parseXmlDocument(xmlText);
  const out = [];
  const seenUrls = new Set();

  function walk(node, inheritedCategory = "") {
    if (!node?.children) return;
    for (const child of node.children) {
      if (child.localName === "outline") {
        const attrs = child.attrs || {};
        const rawXmlUrl = String(attrs.xmlurl || "").trim();
        const rawHtmlUrl = String(attrs.htmlurl || "").trim();
        const label = String(attrs.title || attrs.text || "").trim();
        const explicitCategory = String(attrs.category || "").trim();
        const category = explicitCategory || inheritedCategory;

        if (rawXmlUrl && isSafePublicFeedUrl(rawXmlUrl)) {
          const normalized = new URL(rawXmlUrl).toString();
          if (!seenUrls.has(normalized)) {
            seenUrls.add(normalized);
            out.push({
              title: label || new URL(normalized).hostname,
              feedUrl: normalized,
              htmlUrl: isSafeHttpUrl(rawHtmlUrl) ? rawHtmlUrl : "",
              category,
            });
          }
          walk(child, category);
        } else {
          walk(child, label || inheritedCategory);
        }
      } else {
        walk(child, inheritedCategory);
      }
    }
  }

  walk(doc);
  return out;
}

/**
 * Generate OPML 2.0 XML from feed objects, filtering out unsafe URLs.
 * @param {Array<object>} feeds
 * @param {string} [title]
 * @returns {string}
 */
export function generateOpml(feeds, title = "LSL Subscriptions") {
  const list = Array.isArray(feeds) ? feeds : [];
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    "  <head>",
    `    <title>${escapeXml(title || "LSL Subscriptions")}</title>`,
    "  </head>",
    "  <body>",
  ];

  for (const feed of list) {
    const rawUrl = String(
      feed?.feedUrl || feed?.["feed-url"] || feed?.properties?.["feed-url"] || "",
    ).trim();
    if (!isSafePublicFeedUrl(rawUrl)) continue;
    const label = String(
      feed?.title || feed?.name || feed?.properties?.title || new URL(rawUrl).hostname,
    ).trim();
    const category = String(feed?.category || feed?.properties?.category || "").trim();
    const htmlUrl = String(feed?.htmlUrl || feed?.siteUrl || "").trim();
    const attrs = [
      'type="rss"',
      `text="${escapeXml(label)}"`,
      `title="${escapeXml(label)}"`,
      `xmlUrl="${escapeXml(rawUrl)}"`,
    ];
    if (isSafeHttpUrl(htmlUrl)) {
      attrs.push(`htmlUrl="${escapeXml(htmlUrl)}"`);
    }
    if (category) {
      attrs.push(`category="${escapeXml(category)}"`);
    }
    lines.push(`    <outline ${attrs.join(" ")} />`);
  }

  lines.push("  </body>", "</opml>");
  return lines.join("\n");
}

function looksLikeHtmlResponse(fetched) {
  const ct = String(fetched?.contentType || "").toLowerCase();
  if (ct.includes("text/html") || ct.includes("application/xhtml+xml")) {
    return true;
  }
  const head = String(fetched?.text || "").trimStart().slice(0, 256).toLowerCase();
  return head.startsWith("<!doctype html") || head.startsWith("<html");
}

async function fetchAndParseFeed(rawUrl, fetchImpl = fetch) {
  let fetched = await safeFetchFeedUrl(rawUrl, { fetchImpl });
  if (looksLikeHtmlResponse(fetched)) {
    const discovered = discoverFeedUrlFromHtml(fetched.text, fetched.url);
    if (!discovered) {
      throw new Error("No RSS, Atom, or JSON feed link discovered in HTML page.");
    }
    fetched = await safeFetchFeedUrl(discovered, { fetchImpl });
  }
  return parseFeedDocument(fetched.text, fetched.url, fetched.contentType);
}

/**
 * Authenticated Edge proxy endpoint for fetching and normalizing a single public HTTPS feed.
 * @param {Request} request
 * @param {object} env
 * @returns {Promise<Response>}
 */
export async function handleRssFetch(request, env) {
  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;

  const rate = await checkEdgeRateLimit(env, "rss_fetch", user.id, 30, 60_000);
  if (!rate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "RSS fetch rate limit exceeded." },
      429,
      { "Retry-After": String(rate.retryAfterSeconds || 60) },
    );
  }

  const body = await readJsonBody(request);
  if (!body) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }

  const rawUrl = typeof body.url === "string" ? body.url.trim() : "";
  if (!rawUrl || !isSafePublicFeedUrl(rawUrl)) {
    return jsonResponse(
      { ok: false, status: 400, error: "Invalid or unsafe feed URL. Public HTTPS URL required." },
      400,
    );
  }

  const hasEdgeCache = typeof caches !== "undefined" && Boolean(caches?.default);
  const cacheKey = hasEdgeCache
    ? new Request(`https://rss-cache.internal/?url=${encodeURIComponent(rawUrl)}`, { method: "GET" })
    : null;
  if (hasEdgeCache) {
    const cached = await caches.default.match(cacheKey).catch(() => null);
    if (cached) {
      return cached;
    }
  }

  let parsed;
  try {
    parsed = await fetchAndParseFeed(rawUrl, env?.fetchImpl || fetch);
  } catch (err) {
    const msg = err?.message || "Failed to fetch or parse feed.";
    const status = msg.includes("SSRF") || msg.includes("Unsafe") ? 400 : 422;
    return jsonResponse({ ok: false, status, error: msg }, status);
  }

  const payload = {
    ok: true,
    feedTitle: parsed.feedTitle,
    feedUrl: parsed.feedUrl,
    siteUrl: parsed.siteUrl,
    items: parsed.items,
  };
  const response = jsonResponse(payload, 200);
  if (hasEdgeCache && cacheKey) {
    const cachedHeaders = new Headers(response.headers);
    cachedHeaders.set("Cache-Control", `public, max-age=${FEED_CACHE_TTL_SECONDS}`);
    const cacheCopy = new Response(JSON.stringify(payload), { status: 200, headers: cachedHeaders });
    await caches.default.put(cacheKey, cacheCopy).catch(() => {});
  }
  return response;
}

function collectModelDefs(scene, blueprint) {
  const byName = new Map();
  const sources = [
    ...(Array.isArray(blueprint?.models) ? blueprint.models : []),
    ...Object.values(scene?.kinds || {}),
  ];
  for (const m of sources) {
    if (!m || typeof m !== "object") continue;
    const name = String(m.kind || m.name || "").trim();
    if (!name) continue;
    const props = Array.isArray(m.properties) ? m.properties : [];
    const prev = byName.get(name);
    if (!prev || props.length > prev.properties.length) {
      byName.set(name, { kind: name, name: String(m.name || name), properties: props });
    }
  }
  return Array.from(byName.values());
}

function resolveFeedSchema(scene, blueprint) {
  const models = collectModelDefs(scene, blueprint);
  const propNamesOf = (m) =>
    new Set((m.properties || []).map((p) => String(p?.name || "").toLowerCase()));

  const feedDef =
    models.find((m) => !BASE_ABSTRACT_KINDS.has(m.kind) && propNamesOf(m).has("feed-url")) ||
    models.find((m) => propNamesOf(m).has("feed-url")) ||
    null;

  const articleDef =
    models.find((m) => {
      if (BASE_ABSTRACT_KINDS.has(m.kind)) return false;
      if (feedDef && m.kind === feedDef.kind) return false;
      const p = propNamesOf(m);
      return p.has("link") && p.has("body");
    }) || null;

  return {
    feedKind: feedDef?.kind || null,
    articleKind: articleDef?.kind || null,
    articleProps: articleDef?.properties || [],
  };
}

function slugifyTitle(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
}

function shortStableHash(input) {
  let hash = 2166136261;
  const s = String(input || "");
  for (let i = 0; i < s.length; i += 1) {
    hash ^= s.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36).slice(0, 6);
}

function buildArticleCreatePayload(item, slug, articleProps, existingIds) {
  const propNames = new Set(articleProps.map((p) => String(p?.name || "").toLowerCase()));
  const body = item.summary || (item.link ? `Source: ${item.link}` : item.title);
  const today = new Date().toISOString().slice(0, 10);

  const payload = {
    name: item.title,
    title: item.title,
    slug,
    link: item.link || "",
    body,
    description: body.slice(0, 140),
  };

  if (propNames.size === 0 || propNames.has("published-on")) {
    payload["published-on"] = item.publishedOn || today;
  }
  if (propNames.size === 0 || propNames.has("read")) {
    payload.read = false;
  }
  if (propNames.size === 0 || propNames.has("starred")) {
    payload.starred = false;
  }

  for (const pd of articleProps) {
    if (!pd?.required) continue;
    const pName = String(pd.name || "").trim();
    if (!pName || payload[pName] !== undefined) continue;
    const pType = String(pd.type || "text").toLowerCase();
    if (pType === "boolean") payload[pName] = false;
    else if (pType === "number") payload[pName] = 0;
    else if (pType === "date") payload[pName] = today;
    else payload[pName] = item.title;
  }

  if (existingIds) {
    let candidateId = slug;
    let suffix = 1;
    while (!candidateId || existingIds.has(candidateId)) {
      candidateId = `${slug || "article"}-${suffix}`;
      suffix += 1;
    }
    existingIds.add(candidateId);
  }
  return payload;
}

function pickArticleRoomId(allThings, articleKind, scene) {
  const counts = new Map();
  for (const t of allThings) {
    if (t?.kind === articleKind && t.roomId) {
      counts.set(t.roomId, (counts.get(t.roomId) || 0) + 1);
    }
  }
  let bestRoom = null;
  let bestCount = 0;
  for (const [roomId, count] of counts.entries()) {
    if (count > bestCount) {
      bestCount = count;
      bestRoom = roomId;
    }
  }
  return bestRoom || scene?.room?.id || null;
}

async function syncSingleSiteFeeds(env, siteRow, userContext, engineCtx) {
  const hydrateFn = engineCtx?.hydrateSiteState || hydrateSiteState;
  const exportStateFn = engineCtx?.exportState || ((s) => s);
  const stripFn = engineCtx?.stripTransientSessionFlags || stripTransientSessionFlags;
  const syncTablesFn = engineCtx?.syncNormalizedTables || syncNormalizedTables;

  const effectiveRole =
    userContext?.role === "admin" || userContext?.role === "super_admin"
      ? userContext.role
      : "owner";
  const effectiveUserCtx = userContext
    ? { id: userContext.id, handle: userContext.handle || "", role: effectiveRole }
    : { id: siteRow.owner_user_id, handle: "", role: "owner" };
  const hydrated = await hydrateFn(env, siteRow, effectiveUserCtx);

  if (!hydrated?.wrapped && !hydrated?.state) {
    return {
      ok: false,
      status: 400,
      error: "Unable to initialize site state for RSS sync.",
      feedsChecked: 0,
      articlesAdded: 0,
      errors: [],
    };
  }

  const hasEngineRunAction = Boolean(hydrated.wrapped) && typeof engineCtx?.runAction === "function";
  const runActionFn = hasEngineRunAction
    ? engineCtx.runAction
    : (stateObj, verb, direct, indirect, payload) =>
        applyStructuredAction(
          stateObj,
          { verb, direct, indirect, payload },
          effectiveUserCtx,
          hydrated.blueprint || null,
        );

  let currentWrapped = hydrated.wrapped || hydrated.state;
  const scene =
    hydrated.scene ||
    (hydrated.wrapped && typeof engineCtx?.getScene === "function"
      ? engineCtx.getScene(hydrated.wrapped)
      : buildPureScene(hydrated.state, hydrated.blueprint || null));
  const blueprint =
    hydrated.blueprint ||
    (hydrated.wrapped && typeof engineCtx?.getBlueprint === "function"
      ? engineCtx.getBlueprint(hydrated.wrapped)
      : null);
  const schema = resolveFeedSchema(scene, blueprint);
  const allThings = Array.isArray(scene?.allThings)
    ? scene.allThings
    : Array.isArray(hydrated.state?.things)
      ? hydrated.state.things
      : [];

  const feedKind = schema.feedKind;
  const articleKind = schema.articleKind;
  if (!feedKind || !articleKind) {
    return {
      ok: true,
      feedsChecked: 0,
      articlesAdded: 0,
      errors: [],
      siteRow,
    };
  }

  const subscribedFeeds = allThings
    .filter((t) => {
      if (!t || t.kind !== feedKind) return false;
      const url = String(t.properties?.["feed-url"] || "").trim();
      if (!url || !isSafePublicFeedUrl(url)) return false;
      return t.properties?.subscribed !== false;
    })
    .slice(0, MAX_SYNC_FEEDS_PER_RUN);

  if (subscribedFeeds.length === 0) {
    return {
      ok: true,
      feedsChecked: 0,
      articlesAdded: 0,
      errors: [],
      siteRow,
    };
  }

  const existingLinks = new Set();
  const existingSlugs = new Set();
  const existingIds = new Set();
  for (const t of allThings) {
    if (!t) continue;
    if (t.id) existingIds.add(String(t.id));
    if (t.kind === articleKind) {
      const linkVal = String(t.properties?.link || "").trim().toLowerCase();
      const slugVal = String(t.properties?.slug || "").trim().toLowerCase();
      if (linkVal) existingLinks.add(linkVal);
      if (slugVal) existingSlugs.add(slugVal);
    }
  }

  const initialRoomId = scene?.room?.id || null;
  const targetRoomId = pickArticleRoomId(allThings, articleKind, scene);
  let movedRoom = false;
  if (targetRoomId && initialRoomId && targetRoomId !== initialRoomId) {
    const travelRes = runActionFn(currentWrapped, "travel", targetRoomId, false, {});
    if (travelRes?.ok && travelRes.state) {
      currentWrapped = travelRes.state;
      movedRoom = true;
    }
  }

  let feedsChecked = 0;
  let articlesAdded = 0;
  const errors = [];
  const fetchImpl = env?.fetchImpl || fetch;

  for (const feedThing of subscribedFeeds) {
    const feedUrl = String(feedThing.properties["feed-url"]).trim();
    feedsChecked += 1;
    let parsed;
    try {
      parsed = await fetchAndParseFeed(feedUrl, fetchImpl);
    } catch (err) {
      errors.push({ feedUrl, error: err?.message || "Feed fetch failed." });
      continue;
    }

    const items = Array.isArray(parsed.items) ? parsed.items.slice(0, MAX_SYNC_ITEMS_PER_FEED) : [];
    for (const item of items) {
      const normLink = String(item.link || "").trim().toLowerCase();
      const baseSlug = slugifyTitle(item.title) || slugifyTitle(item.guid) || `item-${shortStableHash(item.guid || item.title)}`;
      if ((normLink && existingLinks.has(normLink)) || existingSlugs.has(baseSlug)) {
        continue;
      }

      let uniqueSlug = baseSlug;
      if (!uniqueSlug) {
        uniqueSlug = `item-${shortStableHash(item.guid || item.link || item.title)}`;
      }
      if (existingSlugs.has(uniqueSlug)) {
        uniqueSlug = `${uniqueSlug}-${shortStableHash(item.guid || item.link || item.title)}`;
      }
      let counter = 2;
      while (existingSlugs.has(uniqueSlug)) {
        uniqueSlug = `${baseSlug}-${counter}`;
        counter += 1;
      }

      const payload = buildArticleCreatePayload(item, uniqueSlug, schema.articleProps, existingIds);
      const createRes = runActionFn(currentWrapped, "create", articleKind, false, payload);
      if (createRes?.ok && createRes.state) {
        currentWrapped = createRes.state;
        if (normLink) existingLinks.add(normLink);
        existingSlugs.add(uniqueSlug);
        articlesAdded += 1;
      } else {
        errors.push({
          feedUrl,
          error: createRes?.messages?.[0] || `Failed to create ${articleKind} for '${item.title}'.`,
        });
      }
    }
  }

  if (movedRoom && initialRoomId) {
    const restoreRes = runActionFn(currentWrapped, "travel", initialRoomId, false, {});
    if (restoreRes?.ok && restoreRes.state) {
      currentWrapped = restoreRes.state;
    }
  }

  if (articlesAdded > 0) {
    const exported = hydrated.wrapped
      ? stripFn(exportStateFn(currentWrapped))
      : stripFn(currentWrapped);
    if (hydrated.state?.sponsorUrl && !exported.sponsorUrl) {
      exported.sponsorUrl = hydrated.state.sponsorUrl;
    }
    const serialized = JSON.stringify(exported);
    if (serialized.length > MAX_STATE_JSON_BYTES) {
      return {
        ok: false,
        status: 413,
        error: "Synced state_json exceeds 512 KB maximum size.",
        feedsChecked,
        articlesAdded: 0,
        errors,
      };
    }

    const currentVersion = Number(siteRow.version ?? 1);
    const nextVersion = currentVersion + 1;
    const updRes = await env.DB.prepare(
      "UPDATE sites SET state_json = ?, version = ?, updated_at = datetime('now') WHERE id = ? AND version = ?",
    )
      .bind(serialized, nextVersion, siteRow.id, currentVersion)
      .run();

    if (Number(updRes?.meta?.changes ?? 1) === 0) {
      return {
        ok: false,
        status: 409,
        error: "Version conflict while persisting RSS sync.",
        feedsChecked,
        articlesAdded: 0,
        errors,
      };
    }

    await syncTablesFn(env, siteRow.id, exported);
  }

  const latestRow = await env.DB.prepare("SELECT * FROM sites WHERE id = ?")
    .bind(siteRow.id)
    .first()
    .catch(() => siteRow);

  return {
    ok: true,
    feedsChecked,
    articlesAdded,
    errors,
    siteRow: latestRow || siteRow,
  };
}

/**
 * Authenticated endpoint to sync all subscribed feeds for an owned multi-tenant site.
 * @param {Request} request
 * @param {object} env
 * @param {string} slug
 * @param {object} [engineCtx]
 * @returns {Promise<Response>}
 */
export async function handleSiteRssSync(request, env, slug, engineCtx = null) {
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;

  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }

  await ensureNormalizedSchema(env.DB);
  const lookup = await findOwnedSiteOrError(env, user, slug);
  if (lookup.errorResponse) return lookup.errorResponse;

  const rate = await checkEdgeRateLimit(env, "rss_sync", `${user.id}:${slug}`, 10, 300_000);
  if (!rate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Site RSS sync rate limit exceeded." },
      429,
      { "Retry-After": String(rate.retryAfterSeconds || 300) },
    );
  }

  const result = await syncSingleSiteFeeds(env, lookup.site, user, engineCtx);
  if (!result.ok) {
    return jsonResponse(
      {
        ok: false,
        status: result.status || 422,
        error: result.error || "RSS sync failed.",
        feedsChecked: result.feedsChecked,
        articlesAdded: result.articlesAdded,
        errors: result.errors,
      },
      result.status || 422,
    );
  }

  const formatted = formatSiteRow(result.siteRow, true);
  const specSource = await getSiteSpecSource(env, result.siteRow.id);
  if (specSource) formatted.lslSource = specSource;

  return jsonResponse({
    ok: true,
    feedsChecked: result.feedsChecked,
    articlesAdded: result.articlesAdded,
    errors: result.errors,
    site: formatted,
  });
}

/**
 * Bounded hourly cron helper syncing up to 5 published RSS-enabled sites per tick.
 * @param {object} env
 * @param {object} [engineCtx]
 * @returns {Promise<{sitesProcessed: number, feedsChecked: number, articlesAdded: number, errors: Array<object>}>}
 */
export async function syncScheduledRssSites(env, engineCtx = null) {
  if (!env?.DB) {
    return { sitesProcessed: 0, feedsChecked: 0, articlesAdded: 0, errors: [] };
  }

  await ensureNormalizedSchema(env.DB);
  const res = await env.DB.prepare(
    "SELECT * FROM sites WHERE published = 1 AND state_json LIKE '%feed-url%' ORDER BY updated_at ASC LIMIT 25",
  )
    .all()
    .catch(() => ({ results: [] }));

  const candidates = Array.isArray(res?.results) ? res.results : [];
  let sitesProcessed = 0;
  let feedsChecked = 0;
  let articlesAdded = 0;
  const errors = [];

  for (const siteRow of candidates) {
    if (sitesProcessed >= MAX_CRON_SITES_PER_TICK) break;
    try {
      const syncRes = await syncSingleSiteFeeds(
        env,
        siteRow,
        { id: siteRow.owner_user_id, handle: "", role: "owner" },
        engineCtx,
      );
      if (!syncRes.ok) {
        errors.push({ siteSlug: siteRow.slug, error: syncRes.error });
        continue;
      }
      if (syncRes.feedsChecked > 0) {
        sitesProcessed += 1;
        feedsChecked += syncRes.feedsChecked;
        articlesAdded += syncRes.articlesAdded;
        for (const err of syncRes.errors) {
          errors.push({ siteSlug: siteRow.slug, ...err });
        }
      }
    } catch (err) {
      errors.push({ siteSlug: siteRow.slug, error: err?.message || "Scheduled RSS sync failed." });
    }
  }

  return { sitesProcessed, feedsChecked, articlesAdded, errors };
}
