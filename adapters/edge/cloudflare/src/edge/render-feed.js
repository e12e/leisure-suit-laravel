/**
 * Portable RSS 2.0 feed generator and comment-thread matching helpers for
 * Cloudflare Edge SSR, static export bundles, and self-hosted sites.
 */

function normalizeLookup(val) {
  return String(val || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function escapeXml(raw) {
  return String(raw ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function isCommentRecord(item) {
  if (!item || typeof item !== "object") return false;
  const kind = String(item.kind || "").trim().toLowerCase();
  if (kind === "comment" || kind === "reply") return true;
  const props = item.properties || item.props || {};
  const hasTarget = Boolean(
    props["target-slug"] || props.targetSlug || props["post-slug"] || props.postSlug,
  );
  return hasTarget && kind !== "post" && kind !== "article" && kind !== "wikipage" && kind !== "page";
}

export function collectCommentsForRecord(allThings, record) {
  if (!Array.isArray(allThings) || !record) return [];
  const targets = new Set(
    [
      record.properties?.slug,
      record.props?.slug,
      record.slug,
      record.id,
      record.properties?.title,
      record.name,
    ]
      .map(normalizeLookup)
      .filter(Boolean),
  );
  if (targets.size === 0) return [];
  return allThings.filter((item) => {
    if (!item || !isCommentRecord(item)) return false;
    const pub = item.properties?.published ?? item.props?.published;
    if (pub === false) return false;
    const props = item.properties || item.props || {};
    const targetRef = normalizeLookup(
      props["target-slug"] ||
        props.targetSlug ||
        props["post-slug"] ||
        props.postSlug ||
        props["parent-slug"] ||
        props.parentSlug ||
        "",
    );
    return Boolean(targetRef && targets.has(targetRef));
  });
}

function toRfc2822Date(rawDate, fallback = new Date()) {
  if (typeof rawDate === "string" && rawDate.trim()) {
    const parsed = Date.parse(rawDate.trim());
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toUTCString();
    }
  }
  return fallback.toUTCString();
}

function plainTextExcerpt(item) {
  const props = item?.properties || item?.props || {};
  const body = String(props.body || props.summary || props.message || item?.description || "");
  if (!body) return "";
  return body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[#>*_`~]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 280);
}

export function renderSiteRssXml({
  title = "Published LSL Site",
  subtitle = "",
  intro = "",
  siteUrl = "",
  feedUrl = "",
  updatedAt = "",
  items = [],
} = {}) {
  const safeSiteUrl = String(siteUrl || "").trim() || "https://example.org/";
  const safeFeedUrl = String(feedUrl || "").trim() || `${safeSiteUrl.replace(/\/+$/, "")}/feed.xml`;
  const buildDate = toRfc2822Date(updatedAt, new Date(Date.UTC(2026, 0, 1, 0, 0, 0)));
  const channelDesc = String(subtitle || intro || `${title} feed`).trim();

  const publicContent = (Array.isArray(items) ? items : []).filter((item) => {
    if (!item || typeof item !== "object" || isCommentRecord(item)) return false;
    const props = item.properties || item.props || {};
    if (props.published === false) return false;
    return Boolean(
      item.isContent === true ||
        typeof props.body === "string" ||
        typeof props.summary === "string" ||
        typeof props.message === "string",
    );
  });

  const itemXml = publicContent
    .slice(0, 50)
    .map((item) => {
      const props = item.properties || item.props || {};
      const itemTitle = String(props.title || item.name || item.id || "Untitled").trim();
      const rawSlug = String(props.slug || item.slug || item.id || "entry")
        .trim()
        .replace(/^\/+/, "");
      const link = String(
        props.link && /^https?:\/\//i.test(String(props.link))
          ? props.link
          : `${safeSiteUrl.replace(/\/+$/, "")}/p/${encodeURIComponent(rawSlug)}`,
      );
      const pubDate = toRfc2822Date(
        props["published-on"] || props.publishedOn || props["posted-on"] || updatedAt,
        new Date(Date.UTC(2026, 0, 1, 0, 0, 0)),
      );
      const summary = plainTextExcerpt(item) || String(item.description || itemTitle);
      return `    <item>
      <title>${escapeXml(itemTitle)}</title>
      <link>${escapeXml(link)}</link>
      <guid isPermaLink="true">${escapeXml(link)}</guid>
      <pubDate>${escapeXml(pubDate)}</pubDate>
      <description>${escapeXml(summary)}</description>
    </item>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(title)}</title>
    <link>${escapeXml(safeSiteUrl)}</link>
    <description>${escapeXml(channelDesc)}</description>
    <atom:link href="${escapeXml(safeFeedUrl)}" rel="self" type="application/rss+xml" />
    <lastBuildDate>${escapeXml(buildDate)}</lastBuildDate>
${itemXml}
  </channel>
</rss>
`;
}
