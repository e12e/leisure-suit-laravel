import assert from "node:assert/strict";
import test from "node:test";
import { parseFeedDocument } from "../../adapters/edge/cloudflare/src/edge/rss.js";
import {
  collectCommentsForRecord,
  isCommentRecord,
  renderSiteRssXml,
} from "../../adapters/edge/cloudflare/src/edge/render-feed.js";
import { renderWikiDesignPageHtml } from "../../adapters/edge/cloudflare/src/edge/render-wiki-design.js";
import { compileStaticBundle } from "../../adapters/browser/web/static-bundle.js";

test("renderSiteRssXml emits valid RSS 2.0 XML parseable by LSL Wire Reader and omits drafts & comments", () => {
  const xml = renderSiteRssXml({
    title: "Workshop Journal & Notes",
    subtitle: "Articles <Live> & Syndicated",
    siteUrl: "https://lsl.example.com/u/ada/workshop",
    feedUrl: "https://lsl.example.com/u/ada/workshop/feed.xml",
    updatedAt: "2026-12-08T18:00:00Z",
    items: [
      {
        id: "hello-post",
        name: "Hello Post",
        kind: "post",
        isContent: true,
        properties: {
          title: "First & Verified Dispatch",
          slug: "hello-post",
          body: "## Heading\n\nCross-link to [[architecture|Architecture]].",
          "published-on": "2026-12-08",
          published: true,
        },
      },
      {
        id: "secret-draft",
        name: "Secret Draft",
        kind: "post",
        isContent: true,
        properties: {
          title: "Unpublished Draft",
          slug: "secret-draft",
          body: "Should stay private.",
          published: false,
        },
      },
      {
        id: "reply-1",
        name: "Reply 1",
        kind: "comment",
        isContent: true,
        properties: {
          author: "Grace",
          "target-slug": "hello-post",
          body: "Comment should stay in comment thread, not RSS item.",
          published: true,
        },
      },
    ],
  });

  assert.ok(xml.includes('<rss version="2.0"'));
  assert.ok(xml.includes("First &amp; Verified Dispatch"));
  assert.ok(!xml.includes("Unpublished Draft"));
  assert.ok(!xml.includes("Comment should stay in comment thread"));

  const parsed = parseFeedDocument(
    xml,
    "https://lsl.example.com/u/ada/workshop/feed.xml",
    "application/rss+xml; charset=utf-8",
  );
  assert.equal(parsed.feedTitle, "Workshop Journal & Notes");
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].title, "First & Verified Dispatch");
  assert.equal(parsed.items[0].link, "https://lsl.example.com/u/ada/workshop/p/hello-post");
});

test("collectCommentsForRecord and renderWikiDesignPageHtml render matching comments cleanly without XSS", () => {
  const pages = [
    {
      id: "hello-workshop",
      kind: "post",
      roomId: "workshop-desk",
      properties: {
        title: "Hello Workshop",
        slug: "hello-workshop",
        body: "## Intro\n\nWelcome.",
        published: true,
      },
    },
    {
      id: "c1",
      kind: "comment",
      roomId: "workshop-desk",
      properties: {
        author: "Ada <admin>",
        "target-slug": "hello-workshop",
        body: "<script>alert(1)</script>Great thread.",
        published: true,
      },
    },
    {
      id: "c2",
      kind: "comment",
      roomId: "workshop-desk",
      properties: {
        author: "Draft Commenter",
        "target-slug": "hello-workshop",
        body: "Hidden",
        published: false,
      },
    },
  ];
  assert.equal(isCommentRecord(pages[1]), true);
  assert.equal(isCommentRecord(pages[0]), false);

  const matched = collectCommentsForRecord(pages, pages[0]);
  assert.equal(matched.length, 1);
  assert.equal(matched[0].id, "c1");

  const html = renderWikiDesignPageHtml({
    design: "dokuwiki",
    title: "Workshop",
    baseSitePath: "/u/ada/workshop",
    pages,
    rooms: [{ id: "workshop-desk", name: "Workshop Desk", route: "/blog" }],
    page: pages[0],
  });
  assert.ok(html.includes('type="application/rss+xml"'));
  assert.ok(html.includes("/u/ada/workshop/feed.xml"));
  assert.ok(html.includes("Ada &lt;admin&gt;"));
  assert.ok(!html.includes("<script>alert(1)</script>"));
  assert.ok(!html.includes("Draft Commenter"));
});

test("compileStaticBundle emits feed.xml, omits comment records from top-level cards, and preserves relative paths", () => {
  const res = compileStaticBundle({
    title: "Workshop Static Export",
    subtitle: "Blog & RSS",
    design: "dokuwiki",
    publicOnly: true,
    scene: {
      title: "Workshop Static Export",
      room: { id: "workshop-desk", name: "Workshop Desk", route: "/blog" },
      things: [
        {
          id: "hello-post",
          name: "Hello Post",
          kind: "post",
          isContent: true,
          roomId: "workshop-desk",
          properties: {
            title: "Hello Post",
            slug: "hello-post",
            body: "## Post\n\nBody text.",
            published: true,
          },
        },
        {
          id: "c-hidden-card",
          name: "Reply",
          kind: "comment",
          isContent: true,
          roomId: "workshop-desk",
          properties: {
            author: "Grace",
            "target-slug": "hello-post",
            body: "Sample reply.",
            published: true,
          },
        },
      ],
    },
  });

  const feedXml = res.files["feed.xml"];
  assert.ok(typeof feedXml === "string" && feedXml.includes('<rss version="2.0">'));
  assert.ok(feedXml.includes("<title>Hello Post</title>"));
  assert.ok(!feedXml.includes("Sample reply."));
  assert.ok(res.files["index.html"].includes('href="./feed.xml"'));
  assert.ok(res.files["p/hello-post.html"].includes('href="../feed.xml"'));
  assert.ok(!/(?:src|href|action|poster)\s*=\s*["']\/(?!\/)/i.test(res.files["index.html"]));
});
