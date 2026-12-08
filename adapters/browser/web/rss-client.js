/**
 * Browser-side RSS/Atom/JSON Feed & OPML Client Helpers.
 *
 * Strictly world-agnostic (ADR 0017): detects feed/article schemas by inspecting
 * kind property definitions rather than hardcoding world or room identifiers.
 */

import {
  BASE_ABSTRACT_KINDS,
  defaultTargetRoomForKind,
  slugifyText,
} from "./modes/helpers.js";

const NAMED_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function isBlockedIpv4Tuple(octets) {
  const [a, b] = octets;
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224 && a <= 239) return true;
  if (a >= 240) return true;
  return false;
}

function isSafePublicHttpsUrl(rawUrl) {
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
  if (!rawHost || rawHost.startsWith("[") || rawHost.endsWith("]") || rawHost.includes(":")) {
    return false;
  }
  const host = rawHost.replace(/\.+$/, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return false;
  }
  if (/^(?:\d+|0x[0-9a-f]+)$/i.test(host)) return false;

  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const octets = [
      Number(ipv4Match[1]),
      Number(ipv4Match[2]),
      Number(ipv4Match[3]),
      Number(ipv4Match[4]),
    ];
    if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
    if (isBlockedIpv4Tuple(octets)) return false;
  }
  return true;
}

function isSafeHttpLink(rawUrl) {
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

function collectModelDefs(scene, blueprint = null) {
  const byName = new Map();
  const sources = [
    ...(Array.isArray(blueprint?.models) ? blueprint.models : []),
    ...Object.values(scene?.kinds || {}),
  ];
  for (const m of sources) {
    if (!m || typeof m !== "object") continue;
    const kindName = String(m.kind || m.name || "").trim();
    if (!kindName) continue;
    const props = Array.isArray(m.properties) ? m.properties : [];
    const prev = byName.get(kindName);
    if (!prev || props.length > prev.properties.length) {
      byName.set(kindName, { kind: kindName, name: String(m.name || kindName), properties: props });
    }
  }
  return Array.from(byName.values());
}

/**
 * Dynamically resolve the feed subscription kind and article content kind from scene/blueprint.
 * @param {object} scene
 * @param {object|null} [blueprint]
 * @returns {{feedKind: string|null, articleKind: string|null, hasReadProp: boolean, hasStarredProp: boolean}}
 */
export function resolveFeedSchemaKinds(scene, blueprint = null) {
  const models = collectModelDefs(scene, blueprint);
  const propSet = (m) =>
    new Set((m.properties || []).map((p) => String(p?.name || "").toLowerCase()));

  const feedDef =
    models.find((m) => !BASE_ABSTRACT_KINDS.has(m.kind) && propSet(m).has("feed-url")) ||
    models.find((m) => propSet(m).has("feed-url")) ||
    null;

  const articleDef =
    models.find((m) => {
      if (BASE_ABSTRACT_KINDS.has(m.kind)) return false;
      if (feedDef && m.kind === feedDef.kind) return false;
      const props = propSet(m);
      return props.has("link") && props.has("body");
    }) ||
    models.find((m) => {
      if (feedDef && m.kind === feedDef.kind) return false;
      const props = propSet(m);
      return props.has("link") && props.has("body");
    }) ||
    null;

  const articleProps = articleDef ? propSet(articleDef) : new Set();
  return {
    feedKind: feedDef?.kind || null,
    articleKind: articleDef?.kind || null,
    hasReadProp: articleProps.has("read"),
    hasStarredProp: articleProps.has("starred"),
  };
}

/**
 * Return true when the active world defines both a syndication feed kind and an article kind.
 * @param {object} scene
 * @param {object|null} [blueprint]
 * @returns {boolean}
 */
export function isFeedWorld(scene, blueprint = null) {
  const schema = resolveFeedSchemaKinds(scene, blueprint);
  return Boolean(schema.feedKind && schema.articleKind);
}

/**
 * Fetch and normalize a remote public HTTPS feed via the authenticated Edge proxy.
 * @param {string} rawUrl
 * @param {Function} [fetchImpl]
 * @returns {Promise<{ok: boolean, feedTitle: string, feedUrl: string, siteUrl: string, items: Array<object>}>}
 */
export async function fetchFeedViaEdge(rawUrl, fetchImpl = fetch) {
  const url = String(rawUrl ?? "").trim();
  if (!url) {
    throw new Error("Feed URL is required.");
  }
  const resp = await fetchImpl("./api/rss/fetch", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ url }),
  });

  let data = null;
  try {
    data = await resp.json();
  } catch {
    data = null;
  }

  if (!resp.ok || !data?.ok) {
    const errMsg =
      (typeof data?.error === "string" && data.error.trim()) ||
      `Feed fetch failed (${resp.status}).`;
    throw new Error(errMsg);
  }

  return data;
}

function decodeXmlEntities(raw) {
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

function escapeXmlAttr(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function parseAttributes(attrSrc) {
  const attrs = {};
  const re = /([a-zA-Z_:][\w:.-]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = re.exec(attrSrc)) !== null) {
    const key = match[1].toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[key] = decodeXmlEntities(val);
  }
  return attrs;
}

/**
 * Browser-safe pure-JS OPML 2.0 parser filtering to safe public HTTPS feed URLs.
 * @param {string} xmlText
 * @returns {Array<{title: string, feedUrl: string, htmlUrl: string, category: string}>}
 */
export function parseOpmlXml(xmlText) {
  if (typeof xmlText !== "string" || !xmlText.trim()) {
    throw new Error("OPML XML is empty.");
  }
  if (/<!(?:ENTITY|DOCTYPE)\b/i.test(xmlText)) {
    throw new Error("OPML XML contains forbidden DOCTYPE or ENTITY declaration.");
  }

  const src = xmlText.replace(/^\uFEFF/, "");
  const out = [];
  const seen = new Set();
  const categoryStack = [];
  let cursor = 0;

  while (cursor < src.length) {
    const lt = src.indexOf("<", cursor);
    if (lt === -1) break;
    if (src.startsWith("<!--", lt)) {
      const end = src.indexOf("-->", lt + 4);
      cursor = end === -1 ? src.length : end + 3;
      continue;
    }
    if (src.startsWith("<?", lt)) {
      const end = src.indexOf("?>", lt + 2);
      cursor = end === -1 ? src.length : end + 2;
      continue;
    }
    if (src.startsWith("</", lt)) {
      const gt = src.indexOf(">", lt + 2);
      if (gt === -1) break;
      const closeTag = src.slice(lt + 2, gt).trim().toLowerCase();
      if (closeTag === "outline" && categoryStack.length > 0) {
        categoryStack.pop();
      }
      cursor = gt + 1;
      continue;
    }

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

    const inner = src.slice(lt + 1, pos).trim();
    cursor = pos + 1;
    const selfClosing = inner.endsWith("/");
    const cleanInner = selfClosing ? inner.slice(0, -1).trim() : inner;
    const spaceIdx = cleanInner.search(/\s/);
    const tagName = (spaceIdx === -1 ? cleanInner : cleanInner.slice(0, spaceIdx)).toLowerCase();

    if (tagName === "outline") {
      const attrs = spaceIdx === -1 ? {} : parseAttributes(cleanInner.slice(spaceIdx + 1));
      const rawXmlUrl = String(attrs.xmlurl || "").trim();
      const rawHtmlUrl = String(attrs.htmlurl || "").trim();
      const label = String(attrs.title || attrs.text || "").trim();
      const parentCategory = categoryStack[categoryStack.length - 1] || "";
      const category = String(attrs.category || parentCategory || "").trim();

      if (rawXmlUrl && isSafePublicHttpsUrl(rawXmlUrl)) {
        const normalized = new URL(rawXmlUrl).toString();
        if (!seen.has(normalized)) {
          seen.add(normalized);
          out.push({
            title: label || new URL(normalized).hostname,
            feedUrl: normalized,
            htmlUrl: isSafeHttpLink(rawHtmlUrl) ? rawHtmlUrl : "",
            category,
          });
        }
      }
      if (!selfClosing) {
        categoryStack.push(rawXmlUrl ? category : label || parentCategory);
      }
    }
  }

  return out;
}

/**
 * Browser-safe pure-JS OPML 2.0 XML serializer.
 * @param {Array<object>} feeds
 * @param {string} [title]
 * @returns {string}
 */
export function buildOpmlXml(feeds, title = "LSL Subscriptions") {
  const list = Array.isArray(feeds) ? feeds : [];
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    "  <head>",
    `    <title>${escapeXmlAttr(title || "LSL Subscriptions")}</title>`,
    "  </head>",
    "  <body>",
  ];

  for (const feed of list) {
    const rawUrl = String(
      feed?.feedUrl || feed?.["feed-url"] || feed?.properties?.["feed-url"] || "",
    ).trim();
    if (!isSafePublicHttpsUrl(rawUrl)) continue;
    const label = String(
      feed?.title || feed?.name || feed?.properties?.title || new URL(rawUrl).hostname,
    ).trim();
    const category = String(feed?.category || feed?.properties?.category || "").trim();
    const htmlUrl = String(feed?.htmlUrl || feed?.siteUrl || "").trim();
    const attrs = [
      'type="rss"',
      `text="${escapeXmlAttr(label)}"`,
      `title="${escapeXmlAttr(label)}"`,
      `xmlUrl="${escapeXmlAttr(rawUrl)}"`,
    ];
    if (isSafeHttpLink(htmlUrl)) {
      attrs.push(`htmlUrl="${escapeXmlAttr(htmlUrl)}"`);
    }
    if (category) {
      attrs.push(`category="${escapeXmlAttr(category)}"`);
    }
    lines.push(`    <outline ${attrs.join(" ")} />`);
  }

  lines.push("  </body>", "</opml>");
  return lines.join("\n");
}

function shortHash(input) {
  let hash = 2166136261;
  const s = String(input || "");
  for (let i = 0; i < s.length; i += 1) {
    hash ^= s.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36).slice(0, 6);
}

async function travelToRoomIfNeeded(app, targetRoomId) {
  const currentRoomId = app.getScene?.()?.room?.id || null;
  if (!targetRoomId || targetRoomId === currentRoomId) {
    return null;
  }
  if (typeof app.travelTo === "function") {
    const res = await app.travelTo(targetRoomId);
    return res?.ok ? currentRoomId : null;
  }
  if (typeof app.runAction === "function") {
    const res = await app.runAction("travel", targetRoomId, null, {}, `TRAVEL ${targetRoomId}`);
    return res?.ok ? currentRoomId : null;
  }
  return null;
}

/**
 * Fetch a feed (unless feedData is supplied), ensure its Feed record exists,
 * and ingest non-duplicate Articles via app.runAction("create", ...).
 * @param {object} app
 * @param {string} feedUrl
 * @param {object} [opts]
 * @returns {Promise<{ok: boolean, feedCreated: boolean, feedUrl: string, feedTitle: string, articlesAdded: number, skippedDuplicates: number, errors: Array<string>}>}
 */
export async function syncFeedIntoApp(app, feedUrl, opts = {}) {
  if (!app || typeof app.runAction !== "function" || typeof app.getScene !== "function") {
    throw new Error("Valid app controller with getScene and runAction is required.");
  }

  const scene = app.getScene() || {};
  const blueprint = app.getBlueprint?.() || null;
  const sitemap = app.getSitemap?.() || null;
  const schema = resolveFeedSchemaKinds(scene, blueprint);
  if (!schema.feedKind || !schema.articleKind) {
    throw new Error("Active world does not define feed and article schemas.");
  }

  const feedData =
    opts.feedData ||
    (await fetchFeedViaEdge(feedUrl, opts.fetchImpl || fetch));
  const canonicalFeedUrl = String(feedData.feedUrl || feedUrl || "").trim();
  const feedTitle = String(feedData.feedTitle || canonicalFeedUrl).trim();
  const initialThings = Array.isArray(scene.allThings) ? scene.allThings : [];

  const existingFeed = initialThings.find((t) => {
    if (!t || t.kind !== schema.feedKind) return false;
    const u = String(t.properties?.["feed-url"] || "").trim().toLowerCase();
    return u === canonicalFeedUrl.toLowerCase() || u === String(feedUrl || "").trim().toLowerCase();
  });

  let feedCreated = false;
  let restoreRoomId = null;

  if (!existingFeed && !opts.skipFeedCreate) {
    const feedRoomId = defaultTargetRoomForKind(schema.feedKind, scene, blueprint, sitemap);
    restoreRoomId = await travelToRoomIfNeeded(app, feedRoomId);
    const feedRes = await app.runAction("create", schema.feedKind, null, {
      name: feedTitle,
      title: feedTitle,
      "feed-url": canonicalFeedUrl,
      category: String(opts.category || "syndicated"),
      subscribed: opts.subscribed !== false,
      description: feedData.siteUrl
        ? `Syndicated feed from ${feedData.siteUrl}`
        : `Syndicated feed (${canonicalFeedUrl})`,
    });
    if (!feedRes?.ok) {
      if (restoreRoomId) await travelToRoomIfNeeded(app, restoreRoomId);
      throw new Error(feedRes?.messages?.[0] || `Failed to create ${schema.feedKind}.`);
    }
    feedCreated = true;
  }

  const latestScene = app.getScene() || scene;
  const allThings = Array.isArray(latestScene.allThings) ? latestScene.allThings : initialThings;
  const existingLinks = new Set();
  const existingSlugs = new Set();
  for (const t of allThings) {
    if (!t || t.kind !== schema.articleKind) continue;
    const l = String(t.properties?.link || "").trim().toLowerCase();
    const s = String(t.properties?.slug || "").trim().toLowerCase();
    if (l) existingLinks.add(l);
    if (s) existingSlugs.add(s);
  }

  const articleRoomId = defaultTargetRoomForKind(schema.articleKind, latestScene, blueprint, sitemap);
  const articleRestoreRoom = await travelToRoomIfNeeded(app, articleRoomId);
  if (!restoreRoomId && articleRestoreRoom) {
    restoreRoomId = articleRestoreRoom;
  }

  const maxItems = Number.isFinite(Number(opts.maxItems)) ? Math.max(0, Number(opts.maxItems)) : 25;
  const items = Array.isArray(feedData.items) ? feedData.items.slice(0, maxItems) : [];
  const today = new Date().toISOString().slice(0, 10);

  let articlesAdded = 0;
  let skippedDuplicates = 0;
  const errors = [];

  for (const item of items) {
    const title = String(item?.title || "").trim() || "(Untitled)";
    const link = String(item?.link || "").trim();
    const normLink = link.toLowerCase();
    const baseSlug =
      slugifyText(item?.slug || title) ||
      slugifyText(item?.guid || "") ||
      `item-${shortHash(item?.guid || link || title)}`;

    if ((normLink && existingLinks.has(normLink)) || existingSlugs.has(baseSlug)) {
      skippedDuplicates += 1;
      continue;
    }

    let slug = baseSlug;
    let counter = 2;
    while (existingSlugs.has(slug)) {
      slug = `${baseSlug}-${counter}`;
      counter += 1;
    }

    const summary = String(item?.summary || "").trim();
    const body = summary || (link ? `Source: ${link}` : title);
    const payload = {
      name: title,
      title,
      slug,
      link,
      body,
      "published-on": String(item?.publishedOn || today),
      description: body.slice(0, 140),
    };
    if (schema.hasReadProp) payload.read = false;
    if (schema.hasStarredProp) payload.starred = false;

    const artRes = await app.runAction("create", schema.articleKind, null, payload);
    if (artRes?.ok) {
      if (normLink) existingLinks.add(normLink);
      existingSlugs.add(slug);
      articlesAdded += 1;
    } else {
      errors.push(artRes?.messages?.[0] || `Failed to create ${schema.articleKind} '${title}'.`);
    }
  }

  if (restoreRoomId) {
    await travelToRoomIfNeeded(app, restoreRoomId);
  }

  return {
    ok: true,
    feedCreated,
    feedUrl: canonicalFeedUrl,
    feedTitle,
    articlesAdded,
    skippedDuplicates,
    errors,
  };
}

function isRemoteSiteTransport(app, opts) {
  if (opts.useEdgeSync === true || opts.isEdgeTransport === true) return true;
  if (opts.useEdgeSync === false) return false;
  const transport = app?.getTransport?.();
  return transport?.constructor?.name === "ServerApiTransport";
}

/**
 * Refresh all subscribed feeds in the active world, or trigger server-side site RSS sync.
 * @param {object} app
 * @param {object} [opts]
 * @returns {Promise<{feedsChecked: number, articlesAdded: number, errors: Array<object>}>}
 */
export async function refreshAllFeedsInApp(app, opts = {}) {
  const fetchImpl = opts.fetchImpl || fetch;

  if (opts.siteSlug && isRemoteSiteTransport(app, opts)) {
    const resp = await fetchImpl(
      `./api/sites/${encodeURIComponent(String(opts.siteSlug).trim().toLowerCase())}/rss/sync`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({}),
      },
    );
    let data = null;
    try {
      data = await resp.json();
    } catch {
      data = null;
    }
    if (!resp.ok || !data?.ok) {
      throw new Error(data?.error || `Site RSS sync failed (${resp.status}).`);
    }
    return {
      feedsChecked: Number(data.feedsChecked || 0),
      articlesAdded: Number(data.articlesAdded || 0),
      errors: Array.isArray(data.errors) ? data.errors : [],
    };
  }

  if (!app || typeof app.getScene !== "function") {
    throw new Error("Valid app controller with getScene is required.");
  }

  const scene = app.getScene() || {};
  const blueprint = app.getBlueprint?.() || null;
  const schema = resolveFeedSchemaKinds(scene, blueprint);
  if (!schema.feedKind || !schema.articleKind) {
    return { feedsChecked: 0, articlesAdded: 0, errors: [] };
  }

  const allThings = Array.isArray(scene.allThings) ? scene.allThings : [];
  const maxFeeds = Number.isFinite(Number(opts.maxFeeds)) ? Math.max(0, Number(opts.maxFeeds)) : 10;
  const subscribedFeeds = allThings
    .filter((t) => {
      if (!t || t.kind !== schema.feedKind) return false;
      const u = String(t.properties?.["feed-url"] || "").trim();
      return Boolean(u) && t.properties?.subscribed !== false;
    })
    .slice(0, maxFeeds);

  let feedsChecked = 0;
  let articlesAdded = 0;
  const errors = [];

  for (const feedThing of subscribedFeeds) {
    const feedUrl = String(feedThing.properties["feed-url"]).trim();
    feedsChecked += 1;
    try {
      const feedData = opts.feedDataByUrl?.[feedUrl] || undefined;
      const res = await syncFeedIntoApp(app, feedUrl, {
        ...opts,
        feedData,
        skipFeedCreate: true,
        maxItems: opts.maxItems ?? 15,
      });
      articlesAdded += res.articlesAdded;
      for (const errMsg of res.errors || []) {
        errors.push({ feedUrl, error: errMsg });
      }
    } catch (err) {
      errors.push({ feedUrl, error: err?.message || "Feed sync failed." });
    }
  }

  return { feedsChecked, articlesAdded, errors };
}
