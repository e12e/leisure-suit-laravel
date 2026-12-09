/**
 * Modern & Vintage Wiki Design Renderer + Generic Anonymous Write Detector.
 * Renders white-label HTML for:
 *   - wikipedia
 *   - dokuwiki
 *   - c2wiki
 *   - vintage-web-1996
 *   - vintage-crt (green-phosphor Thinking Machines brochure Page 10 split-pane retrieval UI)
 *
 * Pure JS with zero Node dependencies and zero hardcoded worldIds (ADR 0017).
 */

import { escapeHtml } from "./security.js";
import { collectCommentsForRecord, isCommentRecord } from "./render-feed.js";
import {
  computeBacklinks,
  fallbackMarkdownExcerpt,
  fallbackMarkdownToc,
  normalizeLookupKey,
  renderMarkdown,
} from "../../../../browser/web/modes/markdown.js";
import { isSafeHttpUrl, isSafeMailto } from "../../../../browser/web/modes/helpers.js";

const DESIGN_ALIASES = new Map([
  ["wikipedia", "wikipedia"],
  ["dokuwiki", "dokuwiki"],
  ["c2wiki", "c2wiki"],
  ["vintage-web-1996", "vintage-web-1996"],
  ["vintage-crt", "vintage-crt"],
  ["corporate-wiki", "corporate-wiki"],
  ["docs-handbook", "docs-handbook"],
  ["swiss-business", "swiss-business"],
  ["corporate-swiss", "swiss-business"],
  ["clean-business", "swiss-business"],
  ["classic-editorial", "classic-editorial"],
  ["corporate-editorial", "classic-editorial"],
  ["editorial", "classic-editorial"],
  ["warm-craft", "warm-craft"],
  ["minimal-studio", "minimal-studio"],
]);

const WIKI_OR_VINTAGE_KEYS = new Set([
  "wikipedia",
  "dokuwiki",
  "c2wiki",
  "vintage-web-1996",
  "vintage-crt",
]);

const SECRET_PROP_RE =
  /(?:user_secrets|api[_-]?key|secret|token|password|passphrase|credential|private[_-]?key)/i;

export function resolveDesignKey(raw) {
  const norm = String(raw || "").trim().toLowerCase();
  if (!norm) return "";
  return DESIGN_ALIASES.get(norm) || "";
}

export function isWikiOrVintageDesign(designName) {
  const canon = resolveDesignKey(designName);
  return WIKI_OR_VINTAGE_KEYS.has(canon);
}

// ---------------------------------------------------------------------------
// Generic Anonymous Write Policy Detection (ADR 0017 Compliant)
// ---------------------------------------------------------------------------

function conditionChecksUnauthenticated(cond) {
  if (!cond) return false;
  if (Array.isArray(cond)) {
    const head = String(cond[0] || "").toLowerCase();
    if (head === "flag-not" && String(cond[1] || "").toLowerCase() === "authenticated") {
      return true;
    }
    if (
      head === "flag-is" &&
      String(cond[1] || "").toLowerCase() === "authenticated" &&
      cond[2] === false
    ) {
      return true;
    }
    if (head === "not") {
      const inner = cond[1];
      if (
        Array.isArray(inner) &&
        String(inner[0] || "").toLowerCase() === "flag-is" &&
        String(inner[1] || "").toLowerCase() === "authenticated" &&
        inner[2] === true
      ) {
        return true;
      }
      if (
        Array.isArray(inner) &&
        String(inner[0] || "").toLowerCase() === "flag-true" &&
        String(inner[1] || "").toLowerCase() === "authenticated"
      ) {
        return true;
      }
    }
    return cond.slice(1).some((sub) => conditionChecksUnauthenticated(sub));
  }
  if (typeof cond === "object") {
    return Object.values(cond).some((v) => conditionChecksUnauthenticated(v));
  }
  return false;
}

function effectRefusesAuth(effect) {
  if (!effect) return false;
  if (Array.isArray(effect)) {
    const head = String(effect[0] || "").toLowerCase();
    if (head === "refuse") {
      const code = Number(effect[1]);
      return code === 401 || code === 403 || !Number.isFinite(code);
    }
    return effect.slice(1).some((sub) => effectRefusesAuth(sub));
  }
  return false;
}

function extractRuleTargetKind(targetSpec) {
  if (!targetSpec || targetSpec === "any" || targetSpec === "*") return "*";
  if (Array.isArray(targetSpec)) {
    const head = String(targetSpec[0] || "").toLowerCase();
    if (head === "kind") return String(targetSpec[1] || "").trim().toLowerCase();
    if (head === "id") return `id:${String(targetSpec[1] || "").trim().toLowerCase()}`;
  }
  if (typeof targetSpec === "string") {
    return targetSpec.trim().toLowerCase();
  }
  return "*";
}

function isRuleTargetMatch(ruleTarget, candidateKind) {
  const rt = extractRuleTargetKind(ruleTarget);
  const ck = String(candidateKind || "*").trim().toLowerCase();
  if (rt === "*" || rt === "any" || ck === "*") return true;
  return rt === ck;
}

export function worldAllowsAnonymousWrite(spec) {
  if (!spec || typeof spec !== "object") return false;
  if (spec.allowAnonymousWrite === true) return true;
  if (spec.allowAnonymousWrite === false) return false;

  const bp = spec.blueprint && typeof spec.blueprint === "object" ? spec.blueprint : spec;
  const rules = Array.isArray(bp.rules) ? bp.rules : Array.isArray(spec.rules) ? spec.rules : [];
  const allowPolicies = Array.isArray(bp.allowPolicies)
    ? bp.allowPolicies
    : Array.isArray(spec.allowPolicies)
      ? spec.allowPolicies
      : [];
  const createKinds = Array.isArray(bp.createKinds)
    ? bp.createKinds
    : Array.isArray(spec.createKinds)
      ? spec.createKinds
      : [];
  const models = Array.isArray(bp.models)
    ? bp.models
    : Array.isArray(spec.models)
      ? spec.models
      : [];
  const lslSource = String(bp.lslSource || spec.lslSource || "");

  const contentKinds = new Set();
  for (const ck of createKinds) {
    if (ck && ck.isContent && ck.kind) {
      contentKinds.add(String(ck.kind).trim().toLowerCase());
    }
  }
  for (const m of models) {
    if (m && (m.name === "content" || m.parent === "content")) {
      contentKinds.add(String(m.name).trim().toLowerCase());
    }
  }

  const blockingRules = rules.filter((r) => {
    if (!r || typeof r !== "object") return false;
    const phase = String(r.phase || "").toLowerCase();
    if (phase !== "before" && phase !== "check") return false;
    const verb = String(r.verb || "any").toLowerCase();
    if (verb !== "create" && verb !== "update" && verb !== "any") return false;
    if (!effectRefusesAuth(r.effect)) return false;
    return !r.condition || conditionChecksUnauthenticated(r.condition);
  });

  // Explicit allowPolicies metadata
  if (allowPolicies.length > 0) {
    for (const pol of allowPolicies) {
      if (!pol || typeof pol !== "object") continue;
      const roles = Array.isArray(pol.roles)
        ? pol.roles.map((r) => String(r).trim().toLowerCase())
        : [];
      const verbs = Array.isArray(pol.verbs)
        ? pol.verbs.map((v) => String(v).trim().toLowerCase())
        : [];
      const allowsWrite = verbs.includes("create") || verbs.includes("update");
      if (roles.includes("anyone") && allowsWrite) {
        const target = extractRuleTargetKind(pol.target || pol.targetSpec || "*");
        const isBlocked = blockingRules.some(
          (br) =>
            (br.verb === "any" || verbs.includes(String(br.verb || "").toLowerCase())) &&
            isRuleTargetMatch(br.targetSpec, target),
        );
        if (!isBlocked) return true;
      }
    }
  }

  // Rule-driven detection: any carry-out/instead create or update on content without a matching 401/403 before/check guard
  const writeRules = rules.filter((r) => {
    if (!r || typeof r !== "object") return false;
    const phase = String(r.phase || "").toLowerCase();
    if (phase !== "carry-out" && phase !== "instead") return false;
    const verb = String(r.verb || "").toLowerCase();
    return verb === "create" || verb === "update";
  });

  if (writeRules.length > 0) {
    const writablePairs = new Map();
    for (const wr of writeRules) {
      const target = extractRuleTargetKind(wr.targetSpec);
      const verb = String(wr.verb || "").toLowerCase();
      if (
        contentKinds.size > 0 &&
        target !== "*" &&
        !target.startsWith("id:") &&
        !contentKinds.has(target)
      ) {
        continue;
      }
      if (!writablePairs.has(target)) writablePairs.set(target, new Set());
      writablePairs.get(target).add(verb);
    }

    for (const [target, verbs] of writablePairs.entries()) {
      const unblockedCreate =
        verbs.has("create") &&
        !blockingRules.some(
          (br) =>
            (String(br.verb || "any").toLowerCase() === "create" ||
              String(br.verb || "any").toLowerCase() === "any") &&
            isRuleTargetMatch(br.targetSpec, target),
        );
      const unblockedUpdate =
        verbs.has("update") &&
        !blockingRules.some(
          (br) =>
            (String(br.verb || "any").toLowerCase() === "update" ||
              String(br.verb || "any").toLowerCase() === "any") &&
            isRuleTargetMatch(br.targetSpec, target),
        );
      if (unblockedCreate || unblockedUpdate) {
        return true;
      }
    }
    return false;
  }

  // Fallback: raw #lang lsl source inspection when rules array is absent
  if (lslSource) {
    const hasAllowAnyone =
      /^\s*Allow\s+(?:[A-Za-z,\s]+\s+)?anyone\b[^\n.]*\bto\b[^\n.]*\b(?:create|update)\b/im.test(
        lslSource,
      );
    const hasRefuse401 =
      /^\s*(?:Before|Check)\s+(?:creating|updating)\b[^\n:]*when\s+the\s+player\s+is\s+not\s+authenticated[^\n:]*:\s*refuse\b/im.test(
        lslSource,
      );
    if (hasAllowAnyone && !hasRefuse401) return true;
  }

  return false;
}

// ---------------------------------------------------------------------------
// Shared Record & Link Helpers
// ---------------------------------------------------------------------------

function sanitizeUntrustedMarkup(text) {
  return String(text ?? "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<\/?[a-z][^>\n]*>/gi, (tag) =>
      tag
        .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
        .replace(/javascript\s*:/gi, ""),
    );
}

function getProp(item, key, camelKey = "") {
  const props = item?.properties || item?.props || {};
  if (props[key] !== undefined && props[key] !== null) return props[key];
  if (camelKey && props[camelKey] !== undefined && props[camelKey] !== null) return props[camelKey];
  if (item?.[key] !== undefined && item?.[key] !== null) return item[key];
  if (camelKey && item?.[camelKey] !== undefined && item?.[camelKey] !== null) return item[camelKey];
  return undefined;
}

function isPublishedRecord(item) {
  if (!item || typeof item !== "object") return false;
  const pubVal = item.properties?.published ?? item.props?.published;
  return pubVal !== false;
}

function recordSlugFor(item, idx = 0) {
  const raw = String(getProp(item, "slug") || item?.id || `page-${idx + 1}`).trim().toLowerCase();
  const clean = raw.replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  return clean || `page-${idx + 1}`;
}

function recordTitleFor(item) {
  return String(getProp(item, "title") || item?.name || item?.id || "Untitled").trim() || "Untitled";
}

function recordBodyFor(item) {
  return sanitizeUntrustedMarkup(
    String(
      getProp(item, "body") ||
        getProp(item, "summary") ||
        item?.description ||
        "",
    ),
  );
}

function humanizePropLabel(rawKey) {
  return String(rawKey || "")
    .replace(/[-_]+/g, " ")
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

function normalizeWikiPages(rawPages) {
  const visible = (Array.isArray(rawPages) ? rawPages : []).filter(
    (item) => isPublishedRecord(item) && !isCommentRecord(item),
  );
  const seenSlugs = new Set();
  const entries = [];
  const slugByKey = new Map();

  for (let i = 0; i < visible.length; i += 1) {
    const rec = visible[i];
    const baseSlug = recordSlugFor(rec, i);
    let slug = baseSlug;
    let suffix = 2;
    while (seenSlugs.has(slug)) {
      slug = `${baseSlug}-${suffix}`;
      suffix += 1;
    }
    seenSlugs.add(slug);

    const title = sanitizeUntrustedMarkup(recordTitleFor(rec));
    const body = recordBodyFor(rec);
    const summary = sanitizeUntrustedMarkup(
      String(getProp(rec, "summary") || rec?.description || "").trim(),
    );
    const roomId = String(rec?.roomId || "general").trim() || "general";
    const safeRec = {
      id: String(rec?.id || slug),
      slug,
      name: title,
      kind: String(rec?.kind || "page"),
      roomId,
      description: summary,
      properties: {
        ...(rec?.properties && typeof rec.properties === "object" ? rec.properties : {}),
        title,
        slug,
        body,
      },
    };
    entries.push({ rec: safeRec, slug, title, body, summary, roomId });

    for (const cand of [rec?.id, getProp(rec, "slug"), slug, title, rec?.name]) {
      const k = normalizeLookupKey(cand);
      if (k && !slugByKey.has(k)) slugByKey.set(k, slug);
    }
  }
  for (const e of entries) {
    slugByKey.set(e.slug, e.slug);
    const k = normalizeLookupKey(e.slug);
    if (k) slugByKey.set(k, e.slug);
  }
  return { entries, slugByKey, safeRecords: entries.map((e) => e.rec) };
}

function buildHomeHref({ baseSitePath, rootRelativeLinks, isSubpage = false }) {
  if (rootRelativeLinks) return isSubpage ? "../index.html" : "./index.html";
  const cleanBase = String(baseSitePath || "").replace(/\/+$/, "");
  return cleanBase || "/";
}

function buildPageHref(slug, { baseSitePath, rootRelativeLinks, isSubpage = false }) {
  const cleanSlug = encodeURIComponent(String(slug || "page"));
  if (rootRelativeLinks) {
    return isSubpage ? `./${cleanSlug}.html` : `./p/${cleanSlug}.html`;
  }
  const cleanBase = String(baseSitePath || "").replace(/\/+$/, "");
  return `${cleanBase}/p/${cleanSlug}`;
}

function rewriteWikiLinks(html, slugByKey, ctx) {
  return String(html || "")
    .replace(/href="#wiki\/([^"]+)"/gi, (_m, rawTarget) => {
      const key = normalizeLookupKey(rawTarget);
      const targetSlug = slugByKey.get(key) || key || "home";
      return `href="${escapeHtml(buildPageHref(targetSlug, ctx))}"`;
    })
    .replace(/href="#create\/([^"]*)"/gi, (_m, rawTarget) => {
      const key = normalizeLookupKey(rawTarget) || "new-page";
      if (ctx.canAnonymousWrite) {
        const homeHref = buildHomeHref(ctx);
        return `href="${escapeHtml(`${homeHref}?create=${encodeURIComponent(key)}#compose`)}"`;
      }
      return `href="${escapeHtml(`#missing-${key}`)}"`;
    });
}

function renderInfoboxTable(entry, roomName) {
  const props = entry?.rec?.properties || {};
  const rows = [];
  if (entry?.rec?.kind) {
    rows.push(["Kind", entry.rec.kind]);
  }
  if (roomName) {
    rows.push(["Section", roomName]);
  }
  for (const [k, v] of Object.entries(props)) {
    const lk = String(k || "").toLowerCase();
    if (["title", "slug", "body", "published", "summary"].includes(lk)) continue;
    if (SECRET_PROP_RE.test(lk)) continue;
    if (v === null || v === undefined || v === "") continue;
    if (typeof v === "object") continue;
    rows.push([humanizePropLabel(k), String(v)]);
  }
  if (rows.length === 0) return "";
  return `<table class="wp-infobox" aria-label="Article summary">
    <caption>${escapeHtml(entry.title)}</caption>
    <tbody>
      ${rows
        .map(
          ([label, val]) =>
            `<tr><th scope="row">${escapeHtml(label)}</th><td>${escapeHtml(val)}</td></tr>`,
        )
        .join("\n      ")}
    </tbody>
  </table>`;
}

function buildRoomMap(rooms) {
  const map = new Map();
  for (const r of Array.isArray(rooms) ? rooms : []) {
    if (!r || !r.id) continue;
    map.set(String(r.id).trim().toLowerCase(), {
      id: String(r.id).trim(),
      name: String(r.name || r.id).trim(),
      route: String(r.route || "").trim(),
      locked: r.locked === true,
    });
  }
  return map;
}

function groupEntriesByRoom(entries, roomMap) {
  const groups = new Map();
  for (const e of entries) {
    const rk = String(e.roomId || "general").trim().toLowerCase();
    const meta = roomMap.get(rk);
    const label = meta ? meta.name : humanizePropLabel(e.roomId || "general");
    if (!groups.has(rk)) groups.set(rk, { key: rk, label, route: meta?.route || "", items: [] });
    groups.get(rk).items.push(e);
  }
  return Array.from(groups.values());
}

function renderTocList(tocItems) {
  if (!Array.isArray(tocItems) || tocItems.length === 0) return "";
  return `<ul class="wiki-toc-list">
    ${tocItems
      .map((item) => {
        const lvl = Array.isArray(item) ? item[0] : item.level;
        const txt = Array.isArray(item) ? item[1] : item.text;
        const anchor = Array.isArray(item) ? item[2] : item.anchor;
        return `<li class="toc-l${Number(lvl) || 2}"><a href="#${escapeHtml(anchor)}">${escapeHtml(txt)}</a></li>`;
      })
      .join("\n    ")}
  </ul>`;
}

function renderBacklinksList(inbound, entryById, slugByKey, ctx) {
  if (!Array.isArray(inbound) || inbound.length === 0) {
    return `<p class="wiki-muted">No incoming links yet.</p>`;
  }
  return `<ul class="wiki-backlinks-list">
    ${inbound
      .map((b) => {
        const src = entryById.get(b.id);
        const slug =
          src?.slug ||
          slugByKey.get(normalizeLookupKey(b.slug || b.id)) ||
          normalizeLookupKey(b.slug || b.id);
        const label = src?.title || b.title || b.name || slug;
        return `<li><a href="${escapeHtml(buildPageHref(slug, ctx))}">${escapeHtml(label)}</a></li>`;
      })
      .join("\n    ")}
  </ul>`;
}

// ---------------------------------------------------------------------------
// Design-Specific CSS Generators
// ---------------------------------------------------------------------------

function cssWikipedia() {
  return `
    :root {
      color-scheme: light dark;
      --bg: #f8f9fa;
      --paper: #ffffff;
      --surface: #eaecf0;
      --ink: #202122;
      --muted: #54595d;
      --border: #a2a9b1;
      --border-soft: #eaecf0;
      --link: #3366cc;
      --redlink: #ba0000;
      --font-sans: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      --font-serif: "Linux Libertine", Georgia, "Times New Roman", serif;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #111214;
        --paper: #18191c;
        --surface: #202226;
        --ink: #eaecf0;
        --muted: #a2a9b1;
        --border: #3a3f47;
        --border-soft: #2a2d33;
        --link: #7cb3ff;
        --redlink: #f87171;
      }
    }
    *, *::before, *::after { box-sizing: border-box; }
    body { margin: 0; font-family: var(--font-sans); background: var(--bg); color: var(--ink); line-height: 1.6; }
    .skip-link { position: absolute; left: -9999px; }
    .skip-link:focus { position: static; display: inline-block; margin: 0.5rem 1rem; padding: 0.45rem 0.85rem; background: var(--link); color: #fff; font-weight: 700; }
    .wp-header { background: var(--paper); border-bottom: 1px solid var(--border-soft); padding: 0.75rem 1.25rem; }
    .wp-header-inner { max-width: 82rem; margin: 0 auto; display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 0.5rem 1rem; }
    .wp-brand { font-family: var(--font-serif); font-size: 1.35rem; font-weight: 700; color: var(--ink); text-decoration: none; }
    .wp-subtitle { color: var(--muted); font-size: 0.9rem; margin: 0; }
    .wp-shell { max-width: 82rem; margin: 0 auto; padding: 1rem 1.25rem 2.5rem; display: grid; grid-template-columns: 14.5rem minmax(0, 1fr) 15rem; gap: 1.25rem; align-items: start; }
    .wp-sidebar, .wp-toc { background: var(--paper); border: 1px solid var(--border-soft); padding: 0.85rem; border-radius: 3px; font-size: 0.9rem; }
    .wp-toc { position: sticky; top: 1rem; }
    .wp-sidebar-drawer summary { cursor: pointer; font-weight: 700; min-height: 44px; display: flex; align-items: center; }
    .wp-sidebar h3, .wp-toc h2 { font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); margin: 0.75rem 0 0.35rem; border-bottom: 1px solid var(--border-soft); padding-bottom: 0.2rem; }
    .wp-sidebar ul, .wiki-toc-list { list-style: none; padding: 0; margin: 0; display: grid; gap: 0.2rem; }
    .wp-sidebar a, .wiki-toc-list a, .wp-main a { color: var(--link); text-decoration: none; }
    .wp-sidebar a:hover, .wiki-toc-list a:hover, .wp-main a:hover { text-decoration: underline; }
    .wp-sidebar a[aria-current="page"] { font-weight: 700; color: var(--ink); }
    .wp-main { background: var(--paper); border: 1px solid var(--border-soft); padding: 1.25rem 1.65rem; min-width: 0; }
    .wp-tabs { display: flex; flex-wrap: wrap; gap: 0.25rem; border-bottom: 1px solid var(--border); margin-bottom: 1rem; }
    .wp-tab { display: inline-flex; align-items: center; min-height: 44px; padding: 0.35rem 0.85rem; border: 1px solid transparent; border-bottom: none; text-decoration: none; color: var(--link); font-size: 0.92rem; }
    .wp-tab[aria-current="page"] { background: var(--paper); color: var(--ink); font-weight: 700; border-color: var(--border); border-radius: 3px 3px 0 0; margin-bottom: -1px; border-bottom: 1px solid var(--paper); }
    .wp-main h1 { font-family: var(--font-serif); font-size: clamp(1.6rem, 3vw, 2.05rem); font-weight: 400; border-bottom: 1px solid var(--border); padding-bottom: 0.25rem; margin: 0 0 0.85rem; }
    .wp-main h2, .wp-main h3 { font-family: var(--font-serif); font-weight: 400; border-bottom: 1px solid var(--border-soft); padding-bottom: 0.2rem; margin-top: 1.4rem; }
    .wp-infobox { float: right; margin: 0 0 1rem 1.25rem; width: min(100%, 19rem); border-collapse: collapse; background: var(--bg); border: 1px solid var(--border); font-size: 0.86rem; }
    .wp-infobox caption { background: var(--surface); font-weight: 700; padding: 0.45rem 0.65rem; border: 1px solid var(--border); border-bottom: none; }
    .wp-infobox th, .wp-infobox td { padding: 0.38rem 0.6rem; border-top: 1px solid var(--border-soft); text-align: left; vertical-align: top; }
    .wp-infobox th { width: 38%; color: var(--muted); }
    .wp-prose { max-inline-size: 68ch; }
    .wp-prose pre { background: var(--bg); border: 1px solid var(--border-soft); padding: 0.75rem; overflow-x: auto; }
    .wp-prose blockquote { border-left: 3px solid var(--border); margin: 0.8rem 0; padding-left: 0.85rem; color: var(--muted); }
    .wikilink-missing { color: var(--redlink) !important; text-decoration: underline dashed var(--redlink) !important; }
    .wp-cards { display: grid; gap: 0.85rem; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); margin-top: 1rem; }
    .wp-card { border: 1px solid var(--border-soft); background: var(--bg); padding: 0.85rem 1rem; border-radius: 3px; }
    .wp-card h3 { margin: 0 0 0.3rem; border: none; font-size: 1.05rem; font-family: var(--font-sans); font-weight: 700; }
    .wp-section-box { clear: both; margin-top: 1.5rem; padding-top: 0.9rem; border-top: 1px solid var(--border-soft); }
    .wp-footer { max-width: 82rem; margin: 0 auto; padding: 0 1.25rem 2rem; color: var(--muted); font-size: 0.85rem; }
    .wiki-muted { color: var(--muted); }
    .toc-l3 { padding-left: 0.9rem; }
    @media (max-width: 960px) {
      .wp-shell { grid-template-columns: 1fr; }
      .wp-toc { position: static; order: -1; }
      .wp-infobox { float: none; margin: 0 0 1rem; width: 100%; }
    }
  `.trim();
}

function cssDokuwiki() {
  return `
    :root {
      color-scheme: light dark;
      --bg: #fbfaf9;
      --paper: #ffffff;
      --surface: #f3f2ef;
      --ink: #222222;
      --muted: #595959;
      --border: #d6d4cf;
      --link: #2b73b7;
      --redlink: #c92a2a;
      --font-sans: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #111214;
        --paper: #18191c;
        --surface: #202226;
        --ink: #f3f4f6;
        --muted: #b6bcc8;
        --border: #343840;
        --link: #60a5fa;
        --redlink: #f87171;
      }
    }
    *, *::before, *::after { box-sizing: border-box; }
    body { margin: 0; font-family: var(--font-sans); background: var(--bg); color: var(--ink); line-height: 1.62; }
    .skip-link { position: absolute; left: -9999px; }
    .skip-link:focus { position: static; display: inline-block; margin: 0.5rem 1rem; padding: 0.45rem 0.85rem; background: var(--link); color: #fff; font-weight: 700; }
    .dw-header { background: var(--paper); border-bottom: 2px solid var(--border); padding: 0.85rem 1.25rem; }
    .dw-header-inner { max-width: 78rem; margin: 0 auto; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem 1rem; }
    .dw-brand { font-size: 1.25rem; font-weight: 700; color: var(--ink); text-decoration: none; }
    .dw-breadcrumbs { max-width: 78rem; margin: 0 auto; padding: 0.55rem 1.25rem; font-size: 0.86rem; color: var(--muted); border-bottom: 1px solid var(--border); background: var(--surface); }
    .dw-breadcrumbs a { color: var(--link); text-decoration: none; }
    .dw-shell { max-width: 78rem; margin: 0 auto; padding: 1.15rem 1.25rem 2.5rem; display: grid; grid-template-columns: 15rem minmax(0, 1fr) 14rem; gap: 1.25rem; align-items: start; }
    .dw-sidebar, .dw-toc { background: var(--paper); border: 1px solid var(--border); padding: 0.85rem; font-size: 0.9rem; }
    .dw-sidebar h2, .dw-toc h2 { font-size: 0.84rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); margin: 0 0 0.5rem; border-bottom: 1px solid var(--border); padding-bottom: 0.25rem; }
    .dw-ns-group { margin-bottom: 0.85rem; }
    .dw-ns-title { font-weight: 700; font-size: 0.85rem; color: var(--ink); margin: 0 0 0.25rem; }
    .dw-sidebar ul, .wiki-toc-list { list-style: none; padding: 0; margin: 0; display: grid; gap: 0.2rem; }
    .dw-sidebar li { padding-left: 0.65rem; border-left: 2px solid var(--border); }
    .dw-sidebar a, .wiki-toc-list a, .dw-main a { color: var(--link); }
    .dw-sidebar a[aria-current="page"] { font-weight: 700; color: var(--ink); }
    .dw-main { background: var(--paper); border: 1px solid var(--border); padding: 1.35rem 1.65rem; min-width: 0; }
    .dw-main h1, .dw-main h2, .dw-main h3 { border-bottom: 1px solid var(--border); padding-bottom: 0.25rem; margin-top: 1.25rem; }
    .dw-main h1 { margin-top: 0; font-size: 1.65rem; }
    .dw-prose { max-inline-size: 68ch; }
    .dw-prose pre { background: var(--surface); border: 1px solid var(--border); padding: 0.75rem; overflow-x: auto; }
    .dw-revisions { margin-top: 1.25rem; border: 1px solid var(--border); background: var(--surface); padding: 0.6rem 0.85rem; }
    .dw-revisions summary { cursor: pointer; font-weight: 700; min-height: 44px; display: flex; align-items: center; }
    .dw-diff-list { list-style: none; padding: 0; margin: 0.5rem 0 0; display: grid; gap: 0.35rem; font-size: 0.88rem; }
    .wikilink-missing { color: var(--redlink) !important; text-decoration: underline dashed var(--redlink) !important; }
    .dw-footer { max-width: 78rem; margin: 0 auto; padding: 0 1.25rem 2rem; color: var(--muted); font-size: 0.85rem; }
    .wiki-muted { color: var(--muted); }
    .toc-l3 { padding-left: 0.85rem; }
    @media (max-width: 960px) {
      .dw-shell { grid-template-columns: 1fr; }
      .dw-toc { order: -1; }
    }
  `.trim();
}

function cssC2Wiki() {
  return `
    :root {
      color-scheme: light dark;
      --bg: #fafaf7;
      --paper: #ffffff;
      --surface: #f3f2ec;
      --ink: #1f1f1f;
      --muted: #555555;
      --border: #cccccc;
      --link: #003399;
      --redlink: #b91c1c;
      --font-serif: Georgia, "Iowan Old Style", "Palatino Linotype", serif;
      --font-sans: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #111214;
        --paper: #18191c;
        --surface: #202226;
        --ink: #f3f4f6;
        --muted: #b6bcc8;
        --border: #343840;
        --link: #93c5fd;
        --redlink: #f87171;
      }
    }
    *, *::before, *::after { box-sizing: border-box; }
    body { margin: 0; font-family: var(--font-sans); background: var(--bg); color: var(--ink); line-height: 1.65; }
    .skip-link { position: absolute; left: -9999px; }
    .skip-link:focus { position: static; display: inline-block; margin: 0.5rem 1rem; padding: 0.45rem 0.85rem; background: var(--link); color: #fff; font-weight: 700; }
    .c2-wrap { max-width: 50rem; margin: 1.5rem auto; background: var(--paper); border: 1px solid var(--border); padding: 1.5rem 2rem; }
    .c2-title { font-family: var(--font-serif); font-size: 1.9rem; margin: 0 0 0.25rem; }
    .c2-title a { color: var(--ink); text-decoration: none; border-bottom: 1px dotted var(--muted); }
    .c2-title a:hover { color: var(--link); }
    .c2-subtitle { color: var(--muted); margin: 0 0 0.75rem; font-size: 0.94rem; }
    .c2-wrap hr { border: none; border-top: 1px solid var(--border); margin: 1.15rem 0; }
    .c2-prose { max-inline-size: 64ch; }
    .c2-prose pre { background: var(--surface); border: 1px solid var(--border); padding: 0.75rem; overflow-x: auto; }
    .c2-wrap a { color: var(--link); }
    .wikilink-missing { color: var(--redlink) !important; text-decoration: underline dashed var(--redlink) !important; }
    .c2-footer-links { display: flex; flex-wrap: wrap; gap: 0.65rem 1.25rem; font-size: 0.92rem; }
    .c2-footer-links a { min-height: 44px; display: inline-flex; align-items: center; }
    .wiki-muted { color: var(--muted); }
  `.trim();
}

function cssVintageWeb1996() {
  return `
    :root { color-scheme: light; }
    *, *::before, *::after { box-sizing: border-box; }
    body { margin: 0; background: #c0c0c0; color: #000000; font-family: "Times New Roman", Georgia, serif; line-height: 1.5; padding: 0.75rem; }
    .skip-link { position: absolute; left: -9999px; }
    .skip-link:focus { position: static; display: inline-block; margin-bottom: 0.5rem; padding: 0.35rem 0.7rem; background: #000080; color: #ffffff; font-family: sans-serif; }
    .v96-browser { max-width: 64rem; margin: 0 auto; background: #c0c0c0; border-top: 2px solid #ffffff; border-left: 2px solid #ffffff; border-right: 2px solid #404040; border-bottom: 2px solid #404040; padding: 0.45rem; }
    .v96-titlebar { background: #000080; color: #ffffff; font-family: system-ui, sans-serif; font-weight: 700; font-size: 0.85rem; padding: 0.3rem 0.55rem; margin-bottom: 0.35rem; }
    .v96-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 0.35rem; margin-bottom: 0.4rem; font-family: system-ui, sans-serif; font-size: 0.82rem; }
    .v96-btn { display: inline-flex; align-items: center; min-height: 36px; padding: 0.25rem 0.6rem; background: #c0c0c0; color: #000000; text-decoration: none; border-top: 2px solid #ffffff; border-left: 2px solid #ffffff; border-right: 2px solid #808080; border-bottom: 2px solid #808080; font-weight: 700; }
    .v96-location { flex: 1 1 16rem; background: #ffffff; border: 2px inset #808080; padding: 0.28rem 0.5rem; font-family: "Courier New", Courier, monospace; font-size: 0.82rem; color: #000000; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .v96-viewport { background: #ffffff; border: 2px inset #808080; padding: 0.85rem; }
    .v96-layout-table { width: 100%; border-collapse: collapse; }
    .v96-nav-cell { width: 14rem; vertical-align: top; background: #f5f5dc; border: 1px solid #808080; padding: 0.65rem; }
    .v96-main-cell { vertical-align: top; padding: 0.5rem 0.9rem; }
    .v96-viewport a { color: #0000ee; text-decoration: underline; }
    .v96-viewport a:visited { color: #551a8b; }
    .v96-viewport .wikilink-missing { color: #cc0000 !important; }
    .v96-viewport h1 { margin-top: 0; font-size: 1.65rem; }
    .v96-viewport pre { background: #eeeeee; border: 1px solid #808080; padding: 0.6rem; overflow-x: auto; font-family: "Courier New", Courier, monospace; }
    .v96-viewport hr { border: 1px inset #808080; }
    .wiki-muted { color: #404040; }
    @media (max-width: 720px) {
      .v96-layout-table, .v96-layout-table tbody, .v96-layout-table tr, .v96-nav-cell, .v96-main-cell { display: block; width: 100%; }
      .v96-nav-cell { margin-bottom: 0.75rem; }
    }
  `.trim();
}

function cssVintageCrt() {
  return `
    :root { color-scheme: dark; }
    *, *::before, *::after { box-sizing: border-box; }
    body { margin: 0; background: #030a04; color: #33ff66; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; line-height: 1.55; padding: 0.75rem; }
    .skip-link { position: absolute; left: -9999px; }
    .skip-link:focus { position: static; display: inline-block; margin-bottom: 0.5rem; padding: 0.35rem 0.7rem; background: #33ff66; color: #051107; font-weight: 700; }
    .crt-screen { max-width: 76rem; margin: 0 auto; background: #051107; border: 2px solid #1b9e3e; box-shadow: inset 0 0 24px rgba(51, 255, 102, 0.08); }
    .crt-topbar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 0.5rem; padding: 0.55rem 0.85rem; border-bottom: 1px solid #1b9e3e; background: #07180a; font-size: 0.86rem; text-transform: uppercase; letter-spacing: 0.05em; }
    .crt-cmd-bar { display: flex; flex-wrap: wrap; gap: 0.4rem; padding: 0.5rem 0.85rem; border-bottom: 1px solid #1b9e3e; background: #061509; }
    .crt-cmd-btn { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; min-width: 44px; padding: 0.25rem 0.75rem; border: 1px solid #33ff66; background: #051107; color: #33ff66; text-decoration: none; font-weight: 700; font-size: 0.82rem; text-transform: uppercase; }
    .crt-cmd-btn:hover, .crt-cmd-btn:focus-visible { background: #33ff66; color: #051107; outline: none; }
    .crt-split { display: grid; grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr); min-height: 70vh; }
    .crt-doc-pane { padding: 1rem 1.2rem; border-right: 1px solid #1b9e3e; min-width: 0; }
    .crt-index-pane { padding: 1rem; background: #040d06; min-width: 0; }
    .crt-pane-label { font-size: 0.78rem; color: #1b9e3e; text-transform: uppercase; letter-spacing: 0.06em; border-bottom: 1px solid #1b9e3e; padding-bottom: 0.25rem; margin: 0 0 0.75rem; }
    .crt-doc-pane h1, .crt-doc-pane h2, .crt-doc-pane h3 { color: #99ffb3; margin: 1rem 0 0.4rem; }
    .crt-doc-pane h1 { margin-top: 0; font-size: 1.35rem; }
    .crt-doc-pane a, .crt-index-pane a { color: #99ffb3; }
    .crt-doc-pane pre { background: #030a04; border: 1px solid #1b9e3e; padding: 0.65rem; overflow-x: auto; }
    .crt-index-list { list-style: none; padding: 0; margin: 0; display: grid; gap: 0.25rem; }
    .crt-index-list a { display: flex; justify-content: space-between; gap: 0.5rem; padding: 0.45rem 0.55rem; min-height: 44px; align-items: center; text-decoration: none; border: 1px solid transparent; }
    .crt-index-list a:hover { border-color: #1b9e3e; }
    .crt-index-list a[aria-current="page"] { background: #33ff66; color: #051107; font-weight: 700; }
    .wikilink-missing { color: #ffcc66 !important; text-decoration: underline dashed #ffcc66 !important; }
    .crt-footer { padding: 0.55rem 0.85rem; border-top: 1px solid #1b9e3e; color: #1b9e3e; font-size: 0.8rem; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.5rem; }
    .wiki-muted { color: #1b9e3e; }
    @media (max-width: 820px) {
      .crt-split { grid-template-columns: 1fr; }
      .crt-doc-pane { border-right: none; border-bottom: 1px solid #1b9e3e; }
    }
  `.trim();
}

function wrapWikiDoc({ docTitle, css, bodyHtml, manifestHref = "", faviconHref = "", feedHref = "" }) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(docTitle)}</title>
  ${faviconHref ? `<link rel="icon" href="${escapeHtml(faviconHref)}" type="image/svg+xml" />` : ""}
  ${manifestHref ? `<link rel="manifest" href="${escapeHtml(manifestHref)}" />` : ""}
  ${feedHref ? `<link rel="alternate" type="application/rss+xml" title="${escapeHtml(docTitle)} RSS Feed" href="${escapeHtml(feedHref)}" />` : ""}
  <style>${css}</style>
</head>
<body>
  ${bodyHtml}
</body>
</html>
`;
}

// ---------------------------------------------------------------------------
// Per-Design Page & Home Assemblers
// ---------------------------------------------------------------------------

function renderSharedWikiView({
  design,
  title,
  subtitle = "",
  intro = "",
  baseSitePath = "",
  pages = [],
  rooms = [],
  page = null,
  revisions = [],
  spec = null,
  allowAnonymousWrite,
  activeTab = "read",
  updatedAt = "",
  rootRelativeLinks = false,
  deploySurface = "hybrid",
  isHome = false,
}) {
  const canonDesign = resolveDesignKey(design) || "wikipedia";
  const siteTitle = String(title || "Wiki").trim() || "Wiki";
  const cleanSubtitle = String(subtitle || "").trim();
  const cleanIntro = String(intro || "").trim();
  const canAnonymousWrite =
    typeof allowAnonymousWrite === "boolean"
      ? allowAnonymousWrite
      : worldAllowsAnonymousWrite(spec);

  const { entries, slugByKey, safeRecords } = normalizeWikiPages(pages);
  const entryById = new Map(entries.map((e) => [e.rec.id, e]));
  const roomMap = buildRoomMap(rooms);
  const roomGroups = groupEntriesByRoom(entries, roomMap);
  const backlinksMap = computeBacklinks(safeRecords);

  const ctx = {
    baseSitePath,
    rootRelativeLinks,
    isSubpage: !isHome && rootRelativeLinks,
    canAnonymousWrite,
  };

  const homeHref = buildHomeHref(ctx);
  const targetEntry = isHome
    ? entries[0] || null
    : entries.find((e) => e.rec.id === page?.id || e.slug === recordSlugFor(page || {})) ||
      entries[0] ||
      null;

  const pageTitle = isHome ? siteTitle : targetEntry?.title || recordTitleFor(page || {}) || siteTitle;
  const rawBody = isHome
    ? entries.find((e) => e.slug === "home" || e.slug === "welcome")?.body || cleanIntro || ""
    : targetEntry?.body || recordBodyFor(page || {}) || "";

  const renderedBody = rawBody
    ? rewriteWikiLinks(renderMarkdown(rawBody, safeRecords), slugByKey, ctx)
    : `<p class="wiki-muted">${escapeHtml(cleanIntro || "No article body yet.")}</p>`;

  const tocItems = fallbackMarkdownToc(rawBody);
  const tocHtml = renderTocList(tocItems);
  const inbound = targetEntry ? backlinksMap.get(targetEntry.rec.id) || [] : [];
  const backlinksHtml = renderBacklinksList(inbound, entryById, slugByKey, ctx);
  const targetRoomName = targetEntry
    ? roomMap.get(targetEntry.roomId.toLowerCase())?.name || humanizePropLabel(targetEntry.roomId)
    : "";

  const revList = Array.isArray(revisions) ? revisions : [];
  const comments = !isHome && targetEntry ? collectCommentsForRecord(pages, targetEntry.rec) : [];
  const commentsSectionHtml = !isHome
    ? `<section id="article-comments" class="comments-section" aria-label="Comments">
      <h2>Comments (${comments.length})</h2>
      ${
        comments.length
          ? `<ul>${comments
              .map((c) => {
                const author = String(c.properties?.author || c.props?.author || "Reader").trim();
                const text = String(c.properties?.body || c.props?.body || c.description || "").trim();
                return `<li><strong>${escapeHtml(author)}</strong>: ${escapeHtml(text)}</li>`;
              })
              .join("")}</ul>`
          : `<p class="wiki-muted">No comments yet.</p>`
      }
    </section>`
    : "";
  const faviconHref = rootRelativeLinks ? (isHome ? "./assets/pwa-icon.svg" : "../assets/pwa-icon.svg") : "";
  const manifestHref = rootRelativeLinks
    ? isHome
      ? "./manifest.webmanifest"
      : "../manifest.webmanifest"
    : "";
  const feedHref = rootRelativeLinks
    ? isHome
      ? "./feed.xml"
      : "../feed.xml"
    : baseSitePath
      ? `${baseSitePath}/feed.xml`
      : "";

  if (canonDesign === "wikipedia") {
    const sidebarHtml = `<aside class="wp-sidebar" aria-label="Wiki index">
      <details class="wp-sidebar-drawer" open>
        <summary>Index</summary>
        <p><a href="${escapeHtml(homeHref)}"${isHome ? ' aria-current="page"' : ""}>Main Page</a></p>
        ${roomGroups
          .map(
            (g) => `<h3>${escapeHtml(g.label)}</h3>
        <ul>
          ${g.items
            .map((item) => {
              const isCur = !isHome && targetEntry?.slug === item.slug;
              return `<li><a href="${escapeHtml(buildPageHref(item.slug, ctx))}"${isCur ? ' aria-current="page"' : ""}>${escapeHtml(item.title)}</a></li>`;
            })
            .join("\n          ")}
        </ul>`,
          )
          .join("\n        ")}
      </details>
    </aside>`;

    const editHref = canAnonymousWrite
      ? `${isHome ? homeHref : buildPageHref(targetEntry?.slug || "home", ctx)}?edit=1#edit`
      : "#history";
    const tabsHtml = `<nav class="wp-tabs" aria-label="Page actions">
      <a class="wp-tab" href="${escapeHtml(isHome ? homeHref : buildPageHref(targetEntry?.slug || "home", ctx))}"${activeTab === "read" ? ' aria-current="page"' : ""}>Read</a>
      ${canAnonymousWrite ? `<a class="wp-tab" href="${escapeHtml(editHref)}"${activeTab === "edit" ? ' aria-current="page"' : ""}>Edit</a>` : ""}
      <a class="wp-tab" href="#history"${activeTab === "history" ? ' aria-current="page"' : ""}>History (${revList.length})</a>
    </nav>`;

    const tocAsideHtml = tocHtml
      ? `<aside class="wp-toc" aria-label="Table of contents"><h2>Contents</h2>${tocHtml}</aside>`
      : `<aside class="wp-toc" aria-label="Navigation summary"><h2>Overview</h2><p class="wiki-muted">${entries.length} articles across ${roomGroups.length || 1} section(s).</p></aside>`;

    const infoboxHtml = isHome || !targetEntry ? "" : renderInfoboxTable(targetEntry, targetRoomName);
    const cardsHtml = isHome
      ? `<section class="wp-section-box" aria-labelledby="wp-articles-heading">
          <h2 id="wp-articles-heading">Articles (${entries.length})</h2>
          <div class="wp-cards">
            ${entries
              .map(
                (item) => `<article class="wp-card">
              <h3><a href="${escapeHtml(buildPageHref(item.slug, ctx))}">${escapeHtml(item.title)}</a></h3>
              <p class="wiki-muted">${escapeHtml(fallbackMarkdownExcerpt(item.body, 140))}</p>
            </article>`,
              )
              .join("\n            ")}
          </div>
        </section>`
      : "";

    const historyHtml = `<section id="history" class="wp-section-box" aria-labelledby="wp-history-heading">
      <h2 id="wp-history-heading">Revision History (${revList.length})</h2>
      ${
        revList.length
          ? `<ul>${revList
              .slice(-10)
              .map(
                (r, idx) =>
                  `<li>Revision ${escapeHtml(String(r?.version ?? idx + 1))}${r?.timestamp ? ` &middot; ${escapeHtml(String(r.timestamp))}` : ""}</li>`,
              )
              .join("")}</ul>`
          : `<p class="wiki-muted">Initial published revision.</p>`
      }
      <h3>Backlinks (${inbound.length})</h3>
      ${backlinksHtml}
    </section>`;

    const bodyHtml = `<a class="skip-link" href="#main-content">Skip to main content</a>
    <header class="wp-header">
      <div class="wp-header-inner">
        <a class="wp-brand" href="${escapeHtml(homeHref)}">${escapeHtml(siteTitle)}</a>
        ${cleanSubtitle ? `<p class="wp-subtitle">${escapeHtml(cleanSubtitle)}</p>` : ""}
      </div>
    </header>
    <div class="wp-shell">
      ${sidebarHtml}
      <main id="main-content" class="wp-main" tabindex="-1">
        ${tabsHtml}
        <h1>${escapeHtml(pageTitle)}</h1>
        ${infoboxHtml}
        <div class="wp-prose">${renderedBody}</div>
        ${cardsHtml}
        ${commentsSectionHtml}
        ${historyHtml}
      </main>
      ${tocAsideHtml}
    </div>
    <footer class="wp-footer">
      <p>${escapeHtml(siteTitle)}${updatedAt ? ` &middot; Updated ${escapeHtml(updatedAt)}` : ""}${canAnonymousWrite ? " &middot; Open wiki editing enabled" : ""}${feedHref ? ` &middot; <a href="${escapeHtml(feedHref)}">RSS Feed</a>` : ""}</p>
    </footer>`;

    return wrapWikiDoc({
      docTitle: isHome ? siteTitle : `${pageTitle} — ${siteTitle}`,
      css: cssWikipedia(),
      bodyHtml,
      manifestHref,
      faviconHref,
      feedHref,
    });
  }

  if (canonDesign === "dokuwiki") {
    const breadcrumbsHtml = `<nav class="dw-breadcrumbs" aria-label="Breadcrumb">
      Trace: <a href="${escapeHtml(homeHref)}">${escapeHtml(siteTitle)}</a>${
        !isHome && targetRoomName ? ` &rsaquo; <span>${escapeHtml(targetRoomName)}</span>` : ""
      }${!isHome ? ` &rsaquo; <span aria-current="page">${escapeHtml(pageTitle)}</span>` : ""}
    </nav>`;

    const sidebarHtml = `<aside class="dw-sidebar" aria-label="Namespace index">
      <h2>Namespaces</h2>
      ${roomGroups
        .map(
          (g) => `<div class="dw-ns-group">
        <p class="dw-ns-title">${escapeHtml(g.route || `/${g.key}`)} (${escapeHtml(g.label)})</p>
        <ul>
          ${g.items
            .map((item) => {
              const isCur = !isHome && targetEntry?.slug === item.slug;
              return `<li><a href="${escapeHtml(buildPageHref(item.slug, ctx))}"${isCur ? ' aria-current="page"' : ""}>${escapeHtml(item.title)}</a></li>`;
            })
            .join("\n          ")}
        </ul>
      </div>`,
        )
        .join("\n      ")}
    </aside>`;

    const tocAsideHtml = `<aside class="dw-toc" aria-label="Table of contents">
      <h2>Table of Contents</h2>
      ${tocHtml || `<p class="wiki-muted">No section headings.</p>`}
    </aside>`;

    const revisionsHtml = `<details class="dw-revisions" id="revisions">
      <summary>Old revisions &amp; Diffs (${revList.length})</summary>
      ${
        revList.length
          ? `<ul class="dw-diff-list">${revList
              .slice(-10)
              .map((r, idx) => {
                const ver = String(r?.version ?? idx + 1);
                return `<li><span>Rev ${escapeHtml(ver)}${r?.timestamp ? ` &middot; ${escapeHtml(String(r.timestamp))}` : ""}</span> <a href="?do=diff&amp;rev=${escapeHtml(ver)}#revisions">Diff</a></li>`;
              })
              .join("")}</ul>`
          : `<p class="wiki-muted">Current revision only. <a href="?do=diff&amp;rev=1#revisions">View baseline diff</a></p>`
      }
    </details>`;

    const bodyHtml = `<a class="skip-link" href="#main-content">Skip to main content</a>
    <header class="dw-header">
      <div class="dw-header-inner">
        <a class="dw-brand" href="${escapeHtml(homeHref)}">${escapeHtml(siteTitle)}</a>
        ${canAnonymousWrite ? `<a href="${escapeHtml(`${isHome ? homeHref : buildPageHref(targetEntry?.slug || "home", ctx)}?do=edit#edit`)}">Edit this page</a>` : ""}
      </div>
    </header>
    ${breadcrumbsHtml}
    <div class="dw-shell">
      ${sidebarHtml}
      <main id="main-content" class="dw-main" tabindex="-1">
        <h1>${escapeHtml(pageTitle)}</h1>
        <div class="dw-prose">${renderedBody}</div>
        ${commentsSectionHtml}
        ${revisionsHtml}
        <section aria-label="Backlinks">
          <h2>Backlinks (${inbound.length})</h2>
          ${backlinksHtml}
        </section>
      </main>
      ${tocAsideHtml}
    </div>
    <footer class="dw-footer">
      <p>${escapeHtml(siteTitle)}${cleanSubtitle ? ` — ${escapeHtml(cleanSubtitle)}` : ""}${feedHref ? ` &middot; <a href="${escapeHtml(feedHref)}">RSS Feed</a>` : ""}</p>
    </footer>`;

    return wrapWikiDoc({
      docTitle: isHome ? siteTitle : `${pageTitle} — ${siteTitle}`,
      css: cssDokuwiki(),
      bodyHtml,
      manifestHref,
      faviconHref,
      feedHref,
    });
  }

  if (canonDesign === "c2wiki") {
    const pagesListHtml = entries.length
      ? `<ul>${entries
          .map(
            (item) =>
              `<li><a href="${escapeHtml(buildPageHref(item.slug, ctx))}">${escapeHtml(item.title)}</a>${item.summary ? ` — <span class="wiki-muted">${escapeHtml(item.summary)}</span>` : ""}</li>`,
          )
          .join("\n")}</ul>`
      : `<p class="wiki-muted">No pages yet.</p>`;

    const editLinkHtml = canAnonymousWrite
      ? `<a href="${escapeHtml(`${isHome ? homeHref : buildPageHref(targetEntry?.slug || "home", ctx)}?edit=1#edit`)}">EditText</a>`
      : `<a href="${escapeHtml(homeHref)}">FrontPage</a>`;

    const bodyHtml = `<a class="skip-link" href="#main-content">Skip to main content</a>
    <main id="main-content" class="c2-wrap" tabindex="-1">
      <header>
        <h1 class="c2-title"><a href="#backlinks" title="Search backlinks for ${escapeHtml(pageTitle)}">${escapeHtml(pageTitle)}</a></h1>
        ${cleanSubtitle && isHome ? `<p class="c2-subtitle">${escapeHtml(cleanSubtitle)}</p>` : ""}
      </header>
      <hr />
      <article class="c2-prose">
        ${renderedBody}
      </article>
      ${commentsSectionHtml}
      ${isHome ? `<hr /><section id="recent-changes"><h2>RecentChanges</h2>${pagesListHtml}</section>` : ""}
      <hr />
      <section id="backlinks" aria-label="Backlinks">
        <h2>Backlinks</h2>
        ${backlinksHtml}
      </section>
      <hr />
      <footer class="c2-footer-links">
        ${editLinkHtml}
        <a href="${escapeHtml(homeHref)}#recent-changes">RecentChanges</a>
        <a href="${escapeHtml(homeHref)}">FindPage</a>
        ${feedHref ? `<a href="${escapeHtml(feedHref)}">RSS Feed</a>` : ""}
      </footer>
    </main>`;

    return wrapWikiDoc({
      docTitle: isHome ? siteTitle : `${pageTitle} — ${siteTitle}`,
      css: cssC2Wiki(),
      bodyHtml,
      manifestHref,
      faviconHref,
      feedHref,
    });
  }

  if (canonDesign === "vintage-web-1996") {
    const locationUrl = isHome
      ? `http://www.example.org/${encodeURIComponent(siteTitle.toLowerCase().replace(/[^a-z0-9]+/g, "-"))}/`
      : `http://www.example.org/pages/${encodeURIComponent(targetEntry?.slug || "page")}.html`;
    const navLinks = entries
      .map((item) => {
        const isCur = !isHome && targetEntry?.slug === item.slug;
        return `<li><a href="${escapeHtml(buildPageHref(item.slug, ctx))}">${isCur ? `<strong>${escapeHtml(item.title)}</strong>` : escapeHtml(item.title)}</a></li>`;
      })
      .join("\n              ");

    const bodyHtml = `<a class="skip-link" href="#main-content">Skip to main content</a>
    <div class="v96-browser">
      <div class="v96-titlebar">${escapeHtml(siteTitle)} - Netscape</div>
      <div class="v96-toolbar" role="navigation" aria-label="Browser navigation">
        <a class="v96-btn" href="${escapeHtml(homeHref)}">Back</a>
        <a class="v96-btn" href="${escapeHtml(homeHref)}">Home</a>
        <a class="v96-btn" href="${escapeHtml(isHome ? homeHref : buildPageHref(targetEntry?.slug || "home", ctx))}">Reload</a>
        <span class="v96-location" aria-label="Location">Location: ${escapeHtml(locationUrl)}</span>
      </div>
      <div class="v96-viewport">
        <table class="v96-layout-table" border="0">
          <tbody>
            <tr>
              <td class="v96-nav-cell">
                <strong>Directory</strong>
                <ul>
                  <li><a href="${escapeHtml(homeHref)}">Home</a></li>
                  ${navLinks}
                </ul>
              </td>
              <td id="main-content" class="v96-main-cell" tabindex="-1">
                <h1>${escapeHtml(pageTitle)}</h1>
                ${cleanSubtitle && isHome ? `<p><em>${escapeHtml(cleanSubtitle)}</em></p>` : ""}
                <hr />
                ${renderedBody}
                ${commentsSectionHtml}
                <hr />
                <p><strong>Backlinks:</strong></p>
                ${backlinksHtml}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>`;

    return wrapWikiDoc({
      docTitle: isHome ? siteTitle : `${pageTitle} — ${siteTitle}`,
      css: cssVintageWeb1996(),
      bodyHtml,
      manifestHref,
      faviconHref,
      feedHref,
    });
  }

  // vintage-crt (Thinking Machines Connection Machine brochure Page 10 retrieval layout)
  const docIndexItems = entries
    .map((item, idx) => {
      const num = String(idx + 1).padStart(2, "0");
      const isCur = targetEntry?.slug === item.slug;
      const href = buildPageHref(item.slug, ctx);
      return `<li><a href="${escapeHtml(href)}"${isCur ? ' aria-current="page"' : ""}><span>${escapeHtml(num)} ${escapeHtml(item.title)}</span><span>${escapeHtml(item.roomId)}</span></a></li>`;
    })
    .join("\n        ");

  const curIdx = targetEntry ? entries.findIndex((e) => e.slug === targetEntry.slug) : 0;
  const prevEntry = curIdx > 0 ? entries[curIdx - 1] : null;
  const nextEntry = curIdx >= 0 && curIdx + 1 < entries.length ? entries[curIdx + 1] : null;
  const prevHref = prevEntry ? buildPageHref(prevEntry.slug, ctx) : "#doc-top";
  const nextHref = nextEntry ? buildPageHref(nextEntry.slug, ctx) : "#doc-end";

  const bodyHtml = `<a class="skip-link" href="#main-content">Skip to active document</a>
  <div class="crt-screen">
    <header class="crt-topbar">
      <span>DOCUMENT RETRIEVAL SYSTEM // ${escapeHtml(siteTitle)}</span>
      <span>DOCS: ${entries.length}${canAnonymousWrite ? " // WRITE: OPEN" : ""}</span>
    </header>
    <nav class="crt-cmd-bar" aria-label="Document retrieval commands">
      <a class="crt-cmd-btn" href="#doc-top">Top</a>
      <a class="crt-cmd-btn" href="${escapeHtml(nextHref)}">+Page</a>
      <a class="crt-cmd-btn" href="${escapeHtml(prevHref)}">-Page</a>
      <a class="crt-cmd-btn" href="#doc-half">+Half</a>
      <a class="crt-cmd-btn" href="#doc-top">-Half</a>
      <a class="crt-cmd-btn" href="#whole-document-list">Search</a>
    </nav>
    <div class="crt-split">
      <main id="main-content" class="crt-doc-pane" tabindex="-1">
        <p id="doc-top" class="crt-pane-label">Active Document</p>
        <h1>${escapeHtml(pageTitle)}</h1>
        ${cleanSubtitle && isHome ? `<p class="wiki-muted">${escapeHtml(cleanSubtitle)}</p>` : ""}
        <div id="doc-half">${renderedBody}</div>
        ${commentsSectionHtml}
        <div id="doc-end">
          <p class="crt-pane-label">Cross-References (${inbound.length})</p>
          ${backlinksHtml}
        </div>
      </main>
      <aside id="whole-document-list" class="crt-index-pane" aria-label="Whole-document list">
        <p class="crt-pane-label">Whole-Document List (${entries.length})</p>
        <ul class="crt-index-list">
          ${docIndexItems || '<li class="wiki-muted">No indexed documents.</li>'}
        </ul>
      </aside>
    </div>
    <footer class="crt-footer">
      <span>${escapeHtml(siteTitle)}</span>
      <span><a href="${escapeHtml(homeHref)}">HOME</a>${canAnonymousWrite ? ` &middot; <a href="${escapeHtml(homeHref)}?edit=1#edit">EDIT</a>` : ""}${feedHref ? ` &middot; <a href="${escapeHtml(feedHref)}">RSS</a>` : ""}</span>
    </footer>
  </div>`;

  return wrapWikiDoc({
    docTitle: isHome ? siteTitle : `${pageTitle} — ${siteTitle}`,
    css: cssVintageCrt(),
    bodyHtml,
    manifestHref,
    faviconHref,
    feedHref,
  });
}

export function renderWikiDesignHomeHtml(opts = {}) {
  return renderSharedWikiView({ ...opts, isHome: true });
}

export function renderWikiDesignPageHtml(opts = {}) {
  return renderSharedWikiView({ ...opts, isHome: false });
}
