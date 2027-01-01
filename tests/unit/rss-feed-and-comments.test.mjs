import assert from "node:assert/strict";
import test from "node:test";
import {
  isCommentRecord,
  renderSiteRssXml,
} from "../../adapters/edge/cloudflare/src/edge/sites.js";
import { compileStaticBundle } from "../../adapters/browser/web/static-bundle.js";
import { buildTalMetalContext, renderSiteWithTalMetal } from "../../dist/js-entry.js";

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
  assert.ok(xml.includes("<title>Workshop Journal &amp; Notes</title>"));
  assert.ok(xml.includes("<link>https://lsl.example.com/u/ada/workshop/p/hello-post</link>"));
  assert.ok(xml.includes('href="https://lsl.example.com/u/ada/workshop/feed.xml"'));
  assert.ok(xml.includes('<guid isPermaLink="true">https://lsl.example.com/u/ada/workshop/p/hello-post</guid>'));
  assert.equal((xml.match(/<item>/g) || []).length, 1);
});

test("isCommentRecord distinguishes comment records and canonical TAL/METAL renders pages cleanly without XSS", () => {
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

  const pageCtx = buildTalMetalContext({
    title: "Workshop",
    staticMode: true,
    isHome: false,
    things: [pages[0]],
    allThings: [pages[0]],
    routes: [{ id: "workshop-desk", name: "Workshop Desk", route: "/blog" }],
    record: pages[0],
  });
  const html = renderSiteWithTalMetal({
    designKey: "corporate-wiki",
    templateName: "wiki-handbook",
    layoutName: pageCtx.layoutName,
    context: pageCtx.context,
  });
  assert.ok(html.includes('href="../index.html"'));
  assert.ok(!html.includes("<script>alert(1)</script>"));
  assert.ok(!html.includes("Draft Commenter"));
});

test("renderSiteRssXml omits comment records and static-bundle Source-Pack preserves relative paths", () => {
  const things = [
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
  ];
  const feedXml = renderSiteRssXml({
    title: "Workshop Static Export",
    subtitle: "Blog & RSS",
    siteUrl: "https://example.test/u/ada/workshop",
    feedUrl: "https://example.test/u/ada/workshop/feed.xml",
    items: things,
  });
  assert.ok(feedXml.includes('<rss version="2.0"'));
  assert.ok(feedXml.includes("<title>Hello Post</title>"));
  assert.ok(!feedXml.includes("Sample reply."));

  const res = compileStaticBundle({
    title: "Workshop Static Export",
    subtitle: "Blog & RSS",
    publicOnly: true,
    scene: {
      title: "Workshop Static Export",
      room: { id: "workshop-desk", name: "Workshop Desk", route: "/blog" },
      things,
    },
  });
  const manifest = JSON.parse(res.files["manifest.json"]);
  assert.equal(manifest.start_url, "./");
  assert.equal(Object.hasOwn(res.files, "index.html"), false);
});
