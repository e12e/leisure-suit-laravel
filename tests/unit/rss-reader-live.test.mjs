import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import {
  initCustomWorld,
  getScene,
  getBlueprint,
  getSitemap,
  runAction,
  exportState,
  setSessionContext,
} from "../../dist/js-entry.js";
import { sha256Hex } from "../../adapters/edge/cloudflare/src/edge/auth.js";
import { SITE_ENGINE_HELPERS } from "../../adapters/edge/cloudflare/src/edge/sites.js";
import {
  isSafePublicFeedUrl,
  safeFetchFeedUrl,
  discoverFeedUrlFromHtml,
  parseFeedDocument,
  parseOpml,
  generateOpml,
  handleRssFetch,
  handleSiteRssSync,
  syncScheduledRssSites,
} from "../../adapters/edge/cloudflare/src/edge/rss.js";
import {
  isFeedWorld,
  resolveFeedSchemaKinds,
  fetchFeedViaEdge,
  parseOpmlXml,
  buildOpmlXml,
  syncFeedIntoApp,
  refreshAllFeedsInApp,
} from "../../adapters/browser/web/rss-client.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const SCHEMA_SQL = fs.readFileSync(
  path.join(REPO_ROOT, "adapters/edge/cloudflare/schema.sql"),
  "utf8",
);
const RSS_WORLD_LSL = fs.readFileSync(
  path.join(REPO_ROOT, "examples/rss-reader.lsl"),
  "utf8",
);

const TEST_ORIGIN = "https://lsl.updraft.work";

function createSimpleD1(initialSql = SCHEMA_SQL) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  if (initialSql) sqlite.exec(initialSql);
  function makeBound(sql, params = []) {
    const stmt = sqlite.prepare(sql);
    return {
      _sql: sql,
      _params: params,
      bind(...args) {
        return makeBound(sql, args);
      },
      async first() {
        const row = stmt.get(...params);
        return row === undefined ? null : { ...row };
      },
      async all() {
        return { results: stmt.all(...params).map((r) => ({ ...r })), success: true };
      },
      async run() {
        const info = stmt.run(...params);
        return { success: true, meta: { changes: Number(info.changes ?? 0) } };
      },
    };
  }
  return {
    _sqlite: sqlite,
    prepare(sql) {
      return makeBound(sql, []);
    },
    async batch(stmts) {
      sqlite.exec("BEGIN IMMEDIATE;");
      try {
        const out = [];
        for (const b of stmts) {
          const stmt = sqlite.prepare(b._sql);
          if (stmt.columns().length > 0) {
            out.push({ results: stmt.all(...b._params).map((r) => ({ ...r })), success: true });
          } else {
            const info = stmt.run(...b._params);
            out.push({ results: [], success: true, meta: { changes: Number(info.changes ?? 0) } });
          }
        }
        sqlite.exec("COMMIT;");
        return out;
      } catch (err) {
        sqlite.exec("ROLLBACK;");
        throw err;
      }
    },
  };
}

async function seedUserAndSession(db, { userId = "u-1", handle = "reader_one", token = "sess-tok-1" } = {}) {
  db._sqlite
    .prepare("INSERT INTO users (id, handle, display_name, passkey_user_id) VALUES (?, ?, ?, ?)")
    .run(userId, handle, handle, `puid-${userId}`);
  const tokenHash = await sha256Hex(token);
  db._sqlite
    .prepare("INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)")
    .run(`sess-${userId}-${Math.random()}`, userId, tokenHash, Date.now() + 600_000);
  return token;
}

const ENGINE_CTX = {
  getScene,
  getBlueprint,
  runAction,
  exportState,
  setSessionContext,
  ...SITE_ENGINE_HELPERS,
};

test("isSafePublicFeedUrl enforces HTTPS and blocks SSRF targets", () => {
  assert.equal(isSafePublicFeedUrl("https://blog.racket-lang.org/feeds/all.atom.xml"), true);
  assert.equal(isSafePublicFeedUrl("https://example.org:443/rss.xml"), true);
  assert.equal(isSafePublicFeedUrl("https://172.32.0.1/rss.xml"), true);
  assert.equal(isSafePublicFeedUrl("https://100.128.0.1/rss.xml"), true);

  const blocked = [
    "",
    "not-a-url",
    "http://example.org/rss.xml",
    "ftp://example.org/rss.xml",
    "javascript:alert(1)",
    "https://user:pass@example.org/rss.xml",
    "https://user@example.org/rss.xml",
    "https://example.org:8443/rss.xml",
    "https://example.org:80/rss.xml",
    "https://localhost/rss.xml",
    "https://localhost./rss.xml",
    "https://api.localhost/rss.xml",
    "https://printer.local/rss.xml",
    "https://metadata.google.internal/computeMetadata/v1/",
    "https://0.0.0.0/rss.xml",
    "https://10.0.0.1/rss.xml",
    "https://100.64.0.1/rss.xml",
    "https://100.127.255.254/rss.xml",
    "https://127.0.0.1/rss.xml",
    "https://169.254.169.254/latest/meta-data/",
    "https://172.16.0.1/rss.xml",
    "https://172.31.255.255/rss.xml",
    "https://192.168.1.10/rss.xml",
    "https://224.0.0.1/rss.xml",
    "https://240.0.0.1/rss.xml",
    "https://255.255.255.255/rss.xml",
    "https://0x7f000001/rss.xml",
    "https://2130706433/rss.xml",
    "https://[::1]/rss.xml",
    "https://[fc00::1]/rss.xml",
    "https://[fd12:3456::1]/rss.xml",
    "https://[fe80::1]/rss.xml",
    "https://[::ffff:127.0.0.1]/rss.xml",
    "https://[2606:4700:4700::1111]/rss.xml",
  ];
  for (const url of blocked) {
    assert.equal(isSafePublicFeedUrl(url), false, `Expected blocked: ${url}`);
  }
});

test("safeFetchFeedUrl uses redirect: manual, enforces redirect hops, SSRF checks, and 512 KiB size limit", async () => {
  const seenCalls = [];
  const fetchRedirects = async (url, init) => {
    seenCalls.push({ url, init });
    if (url === "https://example.org/start") {
      return new Response(null, { status: 302, headers: { location: "/hop1" } });
    }
    if (url === "https://example.org/hop1") {
      return new Response(null, { status: 301, headers: { location: "https://feeds.example.org/final.xml" } });
    }
    return new Response("<rss><channel><title>Ok</title></channel></rss>", {
      status: 200,
      headers: { "content-type": "application/rss+xml" },
    });
  };

  const res = await safeFetchFeedUrl("https://example.org/start", { fetchImpl: fetchRedirects });
  assert.equal(res.url, "https://feeds.example.org/final.xml");
  assert.equal(res.status, 200);
  assert.equal(seenCalls.length, 3);
  for (const call of seenCalls) {
    assert.equal(call.init.redirect, "manual");
    assert.equal(call.init.headers["User-Agent"], "LSL-Wire-Reader/1.0");
    assert.ok(call.init.signal);
  }

  // Redirect to private SSRF target must fail
  await assert.rejects(
    () =>
      safeFetchFeedUrl("https://example.org/evil-redir", {
        fetchImpl: async () =>
          new Response(null, { status: 302, headers: { location: "https://169.254.169.254/latest" } }),
      }),
    /SSRF/,
  );

  // Exceeding maxHops must fail
  await assert.rejects(
    () =>
      safeFetchFeedUrl("https://example.org/loop", {
        maxHops: 2,
        fetchImpl: async () =>
          new Response(null, { status: 302, headers: { location: "https://example.org/next" } }),
      }),
    /Too many redirects/,
  );

  // Exceeding maxBytes (512 KiB) must fail
  const oversized = "x".repeat(512 * 1024 + 10);
  await assert.rejects(
    () =>
      safeFetchFeedUrl("https://example.org/huge.xml", {
        fetchImpl: async () =>
          new Response(oversized, { status: 200, headers: { "content-type": "application/xml" } }),
      }),
    /exceeds/,
  );
});

test("discoverFeedUrlFromHtml resolves safe alternate links and ignores unsafe ones", () => {
  const html = `
    <html>
      <head>
        <link rel="stylesheet" href="/style.css">
        <link rel="alternate" type="application/rss+xml" href="http://insecure.example.org/rss.xml">
        <link rel="alternate" type="application/rss+xml" href="https://127.0.0.1/rss.xml">
        <link rel="alternate" type="application/atom+xml; charset=utf-8" href="/feeds/main.atom">
      </head>
    </html>
  `;
  assert.equal(
    discoverFeedUrlFromHtml(html, "https://journal.example.org/posts/1"),
    "https://journal.example.org/feeds/main.atom",
  );

  const jsonFeedHtml = `<link rel="alternate" type="application/feed+json" href="https://json.example.org/feed.json">`;
  assert.equal(
    discoverFeedUrlFromHtml(jsonFeedHtml, "https://json.example.org/"),
    "https://json.example.org/feed.json",
  );
});

test("parseFeedDocument handles RSS 2.0, Atom 1.0, JSON Feed, sanitization, entity decoding, 25-item cap, and ENTITY rejection", () => {
  // Reject DOCTYPE / ENTITY
  assert.throws(
    () =>
      parseFeedDocument(
        `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe "boom">]><rss><channel><title>&xxe;</title></channel></rss>`,
        "https://example.org/rss",
      ),
    /DOCTYPE|ENTITY/,
  );

  // RSS 2.0 with 30 items, CDATA, entity-escaped <script>, event handlers, and javascript: link
  const rssItems = Array.from({ length: 30 }, (_, idx) => {
    const n = idx + 1;
    const link = n === 2 ? "javascript:alert(1)" : `https://example.org/post-${n}`;
    return `
      <item>
        <guid>guid-${n}</guid>
        <title>Post #${n} &amp; &#39;Notes&#39;</title>
        <link>${link}</link>
        <pubDate>Thu, 15 Jan 2026 12:00:00 GMT</pubDate>
        <description><![CDATA[<p>Summary ${n} &quot;quoted&quot;</p><script>evil(${n})</script><iframe src="https://bad.example"></iframe><img src="x" onerror="steal()">]]> &lt;script&gt;escapedEvil()&lt;/script&gt;</description>
      </item>
    `;
  }).join("\n");

  const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0">
      <channel>
        <title>Wire &amp; Dispatch</title>
        <link>https://example.org/</link>
        ${rssItems}
      </channel>
    </rss>`;

  const rssParsed = parseFeedDocument(rssXml, "https://example.org/rss.xml", "application/rss+xml");
  assert.equal(rssParsed.feedTitle, "Wire & Dispatch");
  assert.equal(rssParsed.siteUrl, "https://example.org/");
  assert.equal(rssParsed.items.length, 25);
  assert.equal(rssParsed.items[0].title, "Post #1 & 'Notes'");
  assert.equal(rssParsed.items[0].publishedOn, "2026-01-15");
  assert.equal(rssParsed.items[0].link, "https://example.org/post-1");
  assert.ok(rssParsed.items[0].summary.includes('Summary 1 "quoted"'));
  assert.equal(rssParsed.items[0].summary.includes("<script"), false);
  assert.equal(rssParsed.items[0].summary.includes("<iframe"), false);
  assert.equal(rssParsed.items[0].summary.includes("onerror="), false);
  assert.equal(rssParsed.items[0].summary.includes("evil("), false);
  assert.equal(rssParsed.items[1].link, ""); // javascript: link stripped

  // Atom 1.0
  const atomXml = `<?xml version="1.0" encoding="utf-8"?>
    <feed xmlns="http://www.w3.org/2005/Atom">
      <title>Atom Wire</title>
      <link rel="self" href="https://atom.example.org/feed.xml"/>
      <link rel="alternate" href="https://atom.example.org/"/>
      <entry>
        <id>urn:uuid:1234</id>
        <title>Atom Entry &amp; Update</title>
        <link rel="alternate" href="https://atom.example.org/entries/1"/>
        <published>2026-02-03T10:30:00Z</published>
        <content type="html">&lt;p&gt;Hello &lt;b&gt;Atom&lt;/b&gt;&lt;/p&gt;&lt;style&gt;body{display:none}&lt;/style&gt;</content>
      </entry>
    </feed>`;

  const atomParsed = parseFeedDocument(atomXml, "https://atom.example.org/feed.xml");
  assert.equal(atomParsed.feedTitle, "Atom Wire");
  assert.equal(atomParsed.siteUrl, "https://atom.example.org/");
  assert.equal(atomParsed.items.length, 1);
  assert.equal(atomParsed.items[0].guid, "urn:uuid:1234");
  assert.equal(atomParsed.items[0].title, "Atom Entry & Update");
  assert.equal(atomParsed.items[0].link, "https://atom.example.org/entries/1");
  assert.equal(atomParsed.items[0].publishedOn, "2026-02-03");
  assert.equal(atomParsed.items[0].summary, "Hello Atom");

  // JSON Feed 1.1
  const jsonFeed = JSON.stringify({
    version: "https://jsonfeed.org/version/1.1",
    title: "JSON Wire",
    home_page_url: "https://json.example.org/",
    items: [
      {
        id: "jf-1",
        title: "JSON Dispatch",
        url: "https://json.example.org/post-1",
        date_published: "2026-03-11T08:00:00Z",
        content_html: "<p>Pure JSON feed content.</p><script>bad()</script>",
      },
    ],
  });
  const jsonParsed = parseFeedDocument(jsonFeed, "https://json.example.org/feed.json", "application/feed+json");
  assert.equal(jsonParsed.feedTitle, "JSON Wire");
  assert.equal(jsonParsed.siteUrl, "https://json.example.org/");
  assert.equal(jsonParsed.items.length, 1);
  assert.equal(jsonParsed.items[0].title, "JSON Dispatch");
  assert.equal(jsonParsed.items[0].publishedOn, "2026-03-11");
  assert.equal(jsonParsed.items[0].summary, "Pure JSON feed content.");
});

test("OPML parse/generate round-trips cleanly across edge and browser helpers", () => {
  const feeds = [
    {
      title: "Racket & Scheme",
      feedUrl: "https://blog.racket-lang.org/feeds/all.atom.xml",
      htmlUrl: "https://blog.racket-lang.org/",
      category: "languages",
    },
    {
      title: "Unsafe Local",
      feedUrl: "http://127.0.0.1/rss.xml",
      category: "ignored",
    },
  ];

  const edgeXml = generateOpml(feeds, "Test & List");
  const browserXml = buildOpmlXml(feeds, "Test & List");
  assert.equal(edgeXml.includes("127.0.0.1"), false);
  assert.equal(browserXml.includes("127.0.0.1"), false);

  const edgeParsed = parseOpml(edgeXml);
  const browserParsed = parseOpmlXml(browserXml);
  assert.equal(edgeParsed.length, 1);
  assert.deepEqual(edgeParsed[0], {
    title: "Racket & Scheme",
    feedUrl: "https://blog.racket-lang.org/feeds/all.atom.xml",
    htmlUrl: "https://blog.racket-lang.org/",
    category: "languages",
  });
  assert.deepEqual(browserParsed, edgeParsed);

  assert.throws(() => parseOpml(`<!DOCTYPE opml><opml></opml>`), /DOCTYPE/);
  assert.throws(() => parseOpmlXml(`<!ENTITY x "1"><opml></opml>`), /ENTITY/);
});

test("handleRssFetch enforces auth, same-origin, SSRF validation, HTML auto-discovery, and rate limit", async () => {
  const db = createSimpleD1();
  const token = await seedUserAndSession(db, { userId: "u-fetch", handle: "fetcher" });
  const env = {
    DB: db,
    WEBAUTHN_ORIGIN: TEST_ORIGIN,
    fetchImpl: async (url) => {
      if (url === "https://site.example.org/") {
        return new Response(
          `<html><head><link rel="alternate" type="application/rss+xml" href="/wire.xml"></head></html>`,
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }
      if (url === "https://site.example.org/wire.xml") {
        return new Response(
          `<rss version="2.0"><channel><title>Discovered Feed</title><item><title>First Post</title><link>https://site.example.org/1</link><pubDate>2026-04-01</pubDate><description>Body text</description></item></channel></rss>`,
          { status: 200, headers: { "content-type": "application/rss+xml" } },
        );
      }
      return new Response("Not found", { status: 404 });
    },
  };

  // Unauthenticated -> 401
  const unauthResp = await handleRssFetch(
    new Request(`${TEST_ORIGIN}/api/rss/fetch`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN },
      body: JSON.stringify({ url: "https://site.example.org/" }),
    }),
    env,
  );
  assert.equal(unauthResp.status, 401);

  // Cross-origin -> 403
  const crossResp = await handleRssFetch(
    new Request(`${TEST_ORIGIN}/api/rss/fetch`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example",
        Cookie: `lsl_session=${token}`,
      },
      body: JSON.stringify({ url: "https://site.example.org/" }),
    }),
    env,
  );
  assert.equal(crossResp.status, 403);

  // SSRF URL -> 400
  const ssrfResp = await handleRssFetch(
    new Request(`${TEST_ORIGIN}/api/rss/fetch`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: TEST_ORIGIN,
        Cookie: `lsl_session=${token}`,
      },
      body: JSON.stringify({ url: "https://10.0.0.1/feed.xml" }),
    }),
    env,
  );
  assert.equal(ssrfResp.status, 400);

  // Valid HTML auto-discovery fetch -> 200
  const okResp = await handleRssFetch(
    new Request(`${TEST_ORIGIN}/api/rss/fetch`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: TEST_ORIGIN,
        Cookie: `lsl_session=${token}`,
      },
      body: JSON.stringify({ url: "https://site.example.org/" }),
    }),
    env,
  );
  assert.equal(okResp.status, 200);
  const okData = await okResp.json();
  assert.equal(okData.ok, true);
  assert.equal(okData.feedTitle, "Discovered Feed");
  assert.equal(okData.feedUrl, "https://site.example.org/wire.xml");
  assert.equal(okData.items.length, 1);
  assert.equal(okData.items[0].title, "First Post");

  // Rate limit triggers 429 on 31st request for the same user
  const rateUserToken = await seedUserAndSession(db, {
    userId: "u-rate",
    handle: "rate_tester",
    token: "sess-rate-1",
  });
  let lastStatus = 200;
  for (let i = 0; i < 31; i += 1) {
    const r = await handleRssFetch(
      new Request(`${TEST_ORIGIN}/api/rss/fetch`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: TEST_ORIGIN,
          Cookie: `lsl_session=${rateUserToken}`,
        },
        body: JSON.stringify({ url: "https://site.example.org/wire.xml" }),
      }),
      env,
    );
    lastStatus = r.status;
  }
  assert.equal(lastStatus, 429);
});

test("handleSiteRssSync and syncScheduledRssSites ingest new articles, deduplicate, and persist to D1", async () => {
  const db = createSimpleD1();
  const ownerToken = await seedUserAndSession(db, { userId: "u-owner", handle: "owner_one", token: "tok-owner" });
  const otherToken = await seedUserAndSession(db, { userId: "u-other", handle: "other_one", token: "tok-other" });

  const initialWrapped = initCustomWorld(RSS_WORLD_LSL, "custom-wire");
  const initialExported = exportState(initialWrapped);
  const siteId = "site-wire-1";
  const siteSlug = "my-wire";

  db._sqlite
    .prepare(
      "INSERT INTO sites (id, owner_user_id, slug, title, world_template, state_json, published, version) VALUES (?, ?, ?, ?, ?, ?, 1, 1)",
    )
    .run(siteId, "u-owner", siteSlug, "My Wire", "custom", JSON.stringify(initialExported));
  db._sqlite
    .prepare("INSERT INTO site_specs (site_id, lsl_source) VALUES (?, ?)")
    .run(siteId, RSS_WORLD_LSL);

  const env = {
    DB: db,
    WEBAUTHN_ORIGIN: TEST_ORIGIN,
    fetchImpl: async (url) => {
      if (url === "https://blog.racket-lang.org/feeds/all.atom.xml") {
        return new Response(
          `<feed xmlns="http://www.w3.org/2005/Atom">
            <title>Racket News</title>
            <entry>
              <id>dup-1</id>
              <title>Already Seeded</title>
              <link rel="alternate" href="https://blog.racket-lang.org/2026/01/racket-release.html"/>
              <published>2026-01-15T00:00:00Z</published>
              <content>Duplicate by link</content>
            </entry>
            <entry>
              <id>new-1</id>
              <title>Racket 9.4 Released</title>
              <link rel="alternate" href="https://blog.racket-lang.org/2026/04/racket-9-4.html"/>
              <published>2026-04-10T00:00:00Z</published>
              <content>Highlights from Racket 9.4.</content>
            </entry>
          </feed>`,
          { status: 200, headers: { "content-type": "application/atom+xml" } },
        );
      }
      if (url === "https://lobste.rs/rss") {
        return new Response(
          `<rss version="2.0"><channel><title>Lobsters</title>
            <item>
              <title>Systems Notes</title>
              <link>https://lobste.rs/s/abc123</link>
              <pubDate>Fri, 11 Apr 2026 09:00:00 GMT</pubDate>
              <description>Clean systems notes.</description>
            </item>
          </channel></rss>`,
          { status: 200, headers: { "content-type": "application/rss+xml" } },
        );
      }
      return new Response("Unavailable", { status: 503 });
    },
  };

  // Non-owner -> 403
  const forbiddenResp = await handleSiteRssSync(
    new Request(`${TEST_ORIGIN}/api/sites/${siteSlug}/rss/sync`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: `lsl_session=${otherToken}` },
    }),
    env,
    siteSlug,
    ENGINE_CTX,
  );
  assert.equal(forbiddenResp.status, 403);

  // Owner sync -> ingests 2 new articles, skips 1 duplicate link, fails soft on 3rd feed 503
  const syncResp = await handleSiteRssSync(
    new Request(`${TEST_ORIGIN}/api/sites/${siteSlug}/rss/sync`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: `lsl_session=${ownerToken}` },
    }),
    env,
    siteSlug,
    ENGINE_CTX,
  );
  assert.equal(syncResp.status, 200);
  const syncData = await syncResp.json();
  assert.equal(syncData.ok, true);
  assert.equal(syncData.feedsChecked, 3);
  assert.equal(syncData.articlesAdded, 2);
  assert.equal(syncData.errors.length, 1);
  assert.equal(syncData.site.version, 2);

  // Verify persisted D1 state and normalized site_records
  const persistedRow = db._sqlite.prepare("SELECT version, state_json FROM sites WHERE id = ?").get(siteId);
  assert.equal(persistedRow.version, 2);
  const persistedState = JSON.parse(persistedRow.state_json);
  assert.ok(persistedState.things.some((t) => t.properties?.link === "https://blog.racket-lang.org/2026/04/racket-9-4.html"));
  assert.ok(persistedState.things.some((t) => t.properties?.link === "https://lobste.rs/s/abc123"));

  // Second run adds 0 new articles (deduplicated) and keeps version at 2
  const secondResp = await handleSiteRssSync(
    new Request(`${TEST_ORIGIN}/api/sites/${siteSlug}/rss/sync`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: `lsl_session=${ownerToken}` },
    }),
    env,
    siteSlug,
    ENGINE_CTX,
  );
  assert.equal(secondResp.status, 200);
  const secondData = await secondResp.json();
  assert.equal(secondData.articlesAdded, 0);

  // Cron helper caps at 5 sites per tick
  for (let i = 2; i <= 7; i += 1) {
    const extraId = `site-wire-${i}`;
    db._sqlite
      .prepare(
        "INSERT INTO sites (id, owner_user_id, slug, title, world_template, state_json, published, version) VALUES (?, ?, ?, ?, ?, ?, 1, 1)",
      )
      .run(extraId, "u-owner", `wire-${i}`, `Wire ${i}`, "custom", JSON.stringify(initialExported));
    db._sqlite
      .prepare("INSERT INTO site_specs (site_id, lsl_source) VALUES (?, ?)")
      .run(extraId, RSS_WORLD_LSL);
  }

  const cronRes = await syncScheduledRssSites(env, ENGINE_CTX);
  assert.equal(cronRes.sitesProcessed, 5);
  assert.ok(cronRes.feedsChecked >= 15);
});

test("browser rss-client isFeedWorld, fetchFeedViaEdge, syncFeedIntoApp deduplication, and refreshAllFeedsInApp", async () => {
  const customFeedWorldLsl = `#lang lsl
Title is "Generic Syndication".
A Source is a kind of thing.
A Source has a required text called title and a unique url called feed-url and a boolean called subscribed.
A Dispatch is a kind of content.
A Dispatch has a required text called title and a unique slug called slug and a url called link and a markdown called body and a date called published-on and a boolean called read and a boolean called starred.
Reading Room is a room at "/read".
The player starts in Reading Room.
Carry out creating a Source: create a Source and say "Added source.".
Carry out creating a Dispatch: create a Dispatch and say "Added dispatch.".
`;

  let wrapped = initCustomWorld(customFeedWorldLsl, "generic-wire");
  const blueprint = getBlueprint(wrapped);
  const sitemap = getSitemap(wrapped);

  const nonFeedScene = {
    kinds: {
      dish: { name: "dish", properties: [{ name: "title", type: "text" }, { name: "price", type: "number" }] },
    },
  };
  assert.equal(isFeedWorld(nonFeedScene, null), false);

  const mockApp = {
    getScene: () => getScene(wrapped),
    getBlueprint: () => blueprint,
    getSitemap: () => sitemap,
    travelTo: async (roomId) => {
      const res = runAction(wrapped, "travel", roomId, false, {});
      if (res.ok && res.state) wrapped = res.state;
      return res;
    },
    runAction: async (verb, direct, indirect, payload) => {
      const res = runAction(wrapped, verb, direct ?? false, indirect ?? false, payload || {});
      if (res.ok && res.state) wrapped = res.state;
      return res;
    },
  };

  assert.equal(isFeedWorld(mockApp.getScene(), blueprint), true);
  assert.deepEqual(resolveFeedSchemaKinds(mockApp.getScene(), blueprint), {
    feedKind: "source",
    articleKind: "dispatch",
    hasReadProp: true,
    hasStarredProp: true,
  });

  // fetchFeedViaEdge error handling
  await assert.rejects(
    () =>
      fetchFeedViaEdge("https://example.org/bad", async () =>
        new Response(JSON.stringify({ ok: false, error: "Blocked feed URL" }), { status: 400 }),
      ),
    /Blocked feed URL/,
  );

  const feedData = {
    ok: true,
    feedTitle: "Example Wire",
    feedUrl: "https://example.org/wire.xml",
    siteUrl: "https://example.org/",
    items: [
      {
        guid: "g-1",
        title: "First Story",
        link: "https://example.org/stories/1",
        publishedOn: "2026-04-02",
        summary: "Summary of first story.",
      },
      {
        guid: "g-2",
        title: "Second Story",
        link: "https://example.org/stories/2",
        publishedOn: "2026-04-03",
        summary: "Summary of second story.",
      },
    ],
  };

  const firstSync = await syncFeedIntoApp(mockApp, "https://example.org/wire.xml", { feedData });
  assert.equal(firstSync.ok, true);
  assert.equal(firstSync.feedCreated, true);
  assert.equal(firstSync.articlesAdded, 2);
  assert.equal(firstSync.skippedDuplicates, 0);

  // Syncing again with same link + same slug (different link) skips duplicates
  const secondSync = await syncFeedIntoApp(mockApp, "https://example.org/wire.xml", {
    feedData: {
      ...feedData,
      items: [
        ...feedData.items,
        {
          guid: "g-dup-slug",
          title: "First Story",
          link: "https://example.org/stories/1-mirror",
          publishedOn: "2026-04-04",
          summary: "Duplicate slug should be skipped.",
        },
        {
          guid: "g-3",
          title: "Third Story",
          link: "https://example.org/stories/3",
          publishedOn: "2026-04-05",
          summary: "Summary of third story.",
        },
      ],
    },
  });
  assert.equal(secondSync.feedCreated, false);
  assert.equal(secondSync.articlesAdded, 1);
  assert.equal(secondSync.skippedDuplicates, 3);

  // refreshAllFeedsInApp (local mode)
  const refreshLocal = await refreshAllFeedsInApp(mockApp, {
    feedDataByUrl: {
      "https://example.org/wire.xml": {
        ...feedData,
        items: [
          {
            guid: "g-4",
            title: "Fourth Story",
            link: "https://example.org/stories/4",
            publishedOn: "2026-04-06",
            summary: "Summary of fourth story.",
          },
        ],
      },
    },
  });
  assert.equal(refreshLocal.feedsChecked, 1);
  assert.equal(refreshLocal.articlesAdded, 1);
  assert.deepEqual(refreshLocal.errors, []);

  // refreshAllFeedsInApp (edge sync mode)
  const refreshEdge = await refreshAllFeedsInApp(mockApp, {
    siteSlug: "my-wire",
    useEdgeSync: true,
    fetchImpl: async (url, init) => {
      assert.equal(url, "./api/sites/my-wire/rss/sync");
      assert.equal(init.method, "POST");
      return new Response(
        JSON.stringify({ ok: true, feedsChecked: 2, articlesAdded: 5, errors: [] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  assert.deepEqual(refreshEdge, { feedsChecked: 2, articlesAdded: 5, errors: [] });
});
