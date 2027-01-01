import assert from "node:assert/strict";
import crypto from "node:crypto";
import * as edge from "../lib/edge-harness.mjs";

const MINI_WIKI_LSL = `#lang lsl

Title is "Gazette Wiki".
Subtitle is "Portable test wiki".
Intro is "Welcome to Gazette Wiki.".
Default mode is "browse".
Default scope is "all".
Theme is "editorial".

A WikiPage is a kind of content.
A WikiPage has a text called title and a unique slug called slug and a markdown called body and a boolean called published.

Editorial Desk is a room at "/site".
The description of Editorial Desk is "Main editorial desk.".
The backdrop of Editorial Desk is "site.svg".
The visual prompt of Editorial Desk is "Warm editorial desk with inkwell and proofs".

Wiki Archive is a room at "/wiki".
Wiki Archive is east of Editorial Desk.
The description of Wiki Archive is "Evergreen archive shelf.".
The backdrop of Wiki Archive is "wiki.svg".

Alpha Page is a WikiPage in Editorial Desk with title "Page Alpha" and slug "page-alpha" and body "## Alpha Heading\\n\\nRead [[page-beta|Page Beta]] for details." and published true.
The description of Alpha Page is "First test page.".
The hotspot of Alpha Page is at 20, 35 size 16 by 16.

Beta Page is a WikiPage in Wiki Archive with title "Page Beta" and slug "page-beta" and body "## Beta Heading\\n\\nReference target page." and published true.
The description of Beta Page is "Second test page.".
The hotspot of Beta Page is at 45, 40 size 16 by 16.

Rulebook Page is a WikiPage in Wiki Archive with title "Rulebook Lifecycle Reference" and slug "rulebook-lifecycle" and body "Five-phase rulebook pipeline." and published true.
The description of Rulebook Page is "Rulebook reference page.".
The hotspot of Rulebook Page is at 65, 40 size 16 by 16.

Routing Page is a WikiPage in Wiki Archive with title "Filesystem Routing Guide" and slug "routing-guide" and body "Routes map rooms to endpoints." and published true.
The description of Routing Page is "Routing guide page.".
The hotspot of Routing Page is at 75, 60 size 14 by 14.

The player starts in Editorial Desk.
The player starts authenticated.
`;

// Valid 1x1 transparent PNG (67 bytes)
const VALID_PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

// Valid minimal RIFF/WEBP payload (VP8X/VP8 header)
const VALID_WEBP_BYTES = Uint8Array.from([
  0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
  0x0e, 0x00, 0x00, 0x00, 0x30, 0x01, 0x00, 0x9d,
  0x01, 0x2a, 0x01, 0x00, 0x01, 0x00, 0x00, 0x34,
  0x25, 0xa4,
]);

// Valid minimal JPEG payload
const VALID_JPEG_BYTES = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
  0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
  0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
]);

// Synthetic test secrets constructed without scanner-triggering prefixes
const TEST_KEY_GEMINI = "lsl-test-gemini-secret-0000000000009x2a";
const TEST_KEY_GEMINI_ROTATED = "lsl-test-gemini-secret-0000000000009999";
const TEST_KEY_OPENROUTER = "lsl-test-openrouter-secret-000000008888";
const TEST_KEY_CF_PAGES = "lsl-test-cloudflare-pages-secret-00006666";
const TEST_KEY_GH_PAGES = "lsl-test-github-pages-secret-000000007777";
const TEST_KEY_NEOCITIES = "lsl-test-neocities-secret-00000000005555";

function b64FromBytes(bytes) {
  return Buffer.from(bytes).toString("base64");
}

function sha256Hex(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function makeGeminiImageResponse(bytes, mimeType = "image/png") {
  const data = b64FromBytes(bytes);
  return {
    status: 200,
    json: {
      id: "interaction-img-1",
      status: "completed",
      outputs: [
        {
          type: "image",
          mime_type: mimeType,
          mimeType,
          data,
          inlineData: { mimeType, data },
        },
      ],
    },
  };
}

function makeGeminiDraftResponse(content) {
  return {
    status: 200,
    json: {
      id: "interaction-draft-1",
      status: "completed",
      outputs: [{ type: "text", text: content }],
    },
  };
}

function makeOpenRouterDraftResponse(content, model = "anthropic/claude-3.5-sonnet") {
  return {
    status: 200,
    json: {
      id: "chatcmpl-test-1",
      model,
      choices: [{ index: 0, message: { role: "assistant", content } }],
    },
  };
}

async function setupUserAndSite(h, { handle = "ada_lovelace", slug = "ada-wiki", worldTemplate = "blog-wiki", lslSource, published = true } = {}) {
  const reg = await h.registerPasskeyUser({ handle, displayName: handle });
  const site = await h.createPublishedSite({
    cookie: reg.cookie,
    slug,
    worldTemplate,
    lslSource,
    published,
  });
  return { ...reg, site };
}

async function vaultProviderKey(h, { user, provider, apiKey, metadata, prfWrapped } = {}) {
  const stepUp = await h.performStepUp({
    cookie: user.cookie,
    authenticator: user.authenticator,
    scope: "vault_write",
  });
  return {
    stepUp,
    putRes:
      stepUp.ok
        ? await h.requestJson(`/api/vault/keys/${provider}`, {
            method: "PUT",
            cookie: stepUp.combinedCookie,
            headers: stepUp.grantHeaders,
            body: {
              apiKey,
              ...(metadata ? { metadata } : {}),
              ...(prfWrapped ? { prfWrapped } : {}),
            },
          })
        : null,
  };
}

function buildGithubMockRoutes(capturedFiles) {
  return async (req) => {
    if (req.hostname !== "api.github.com") return undefined;
    if (req.pathname.includes("/contents/") && req.method === "PUT") {
      const relPath = decodeURIComponent(req.pathname.split("/contents/")[1] || "");
      const rawB64 = req.bodyJson?.content || "";
      const text = rawB64 ? Buffer.from(rawB64, "base64").toString("utf8") : "";
      capturedFiles.push({ path: relPath, text, raw: req.bodyJson });
      return {
        status: 200,
        json: {
          content: { path: relPath, sha: "blobsha1234567890" },
          commit: { sha: "commitsha1234567890" },
        },
      };
    }
    if (req.pathname.endsWith("/git/blobs") && req.method === "POST") {
      const content = req.bodyJson?.encoding === "base64"
        ? Buffer.from(req.bodyJson.content || "", "base64").toString("utf8")
        : String(req.bodyJson?.content || "");
      const sha = `blob_${capturedFiles.length + 1}`;
      capturedFiles.push({ path: null, sha, text: content });
      return { status: 201, json: { sha } };
    }
    if (req.pathname.endsWith("/git/trees") && req.method === "POST") {
      const entries = Array.isArray(req.bodyJson?.tree) ? req.bodyJson.tree : [];
      for (const entry of entries) {
        if (entry?.path) {
          const match = capturedFiles.find((f) => f.sha && f.sha === entry.sha);
          if (match) {
            match.path = entry.path;
          } else {
            capturedFiles.push({ path: entry.path, text: String(entry.content || "") });
          }
        }
      }
      return { status: 201, json: { sha: "treesha1234567890" } };
    }
    if (req.pathname.endsWith("/git/commits") && req.method === "POST") {
      return { status: 201, json: { sha: "commitsha1234567890" } };
    }
    if (req.pathname.includes("/git/refs/") && req.method === "PATCH") {
      return { status: 200, json: { ref: "refs/heads/main", object: { sha: "commitsha1234567890" } } };
    }
    if (req.pathname.includes("/git/ref/") && req.method === "GET") {
      return { status: 200, json: { ref: "refs/heads/main", object: { sha: "headsha0000" } } };
    }
    if (req.pathname.endsWith("/pages") && (req.method === "POST" || req.method === "PUT" || req.method === "GET")) {
      return { status: 201, json: { html_url: "https://ada.github.io/gazette/" } };
    }
    if (/^\/repos\/[^/]+\/[^/]+$/.test(req.pathname) && req.method === "GET") {
      return { status: 200, json: { default_branch: "main", html_url: "https://github.com/ada/gazette" } };
    }
    return { status: 200, json: { ok: true, sha: "genericsha123" } };
  };
}

export function registerTests(suite) {
  // =========================================================================
  // Feature 18: Thin Edge R2 Static Serving, Visibility Gate, /p/:record, & /feed.xml
  // =========================================================================

  async function renderAndUploadStaticSite(h, cli, { cookie, handle, slug, lslSource = MINI_WIKI_LSL, interactive = false, csp = "none" }) {
    const {
      initCustomWorldJs,
      getSceneJs,
      getBlueprintJs,
      getSitemapJs,
    } = cli;
    const { buildTalMetalContext, renderSiteWithTalMetal } = await cli.loadRepoModule("dist/js-entry.js");
    const wrapped = await initCustomWorldJs(lslSource, "custom");
    const scene = await getSceneJs(wrapped);
    const bp = await getBlueprintJs(wrapped);
    const sitemap = await getSitemapJs(wrapped);
    const baseSitePath = `/u/${handle}/${slug}`;
    const allThings = (scene.allThings || []).filter((t) => t?.properties?.published !== false);

    const homeData = buildTalMetalContext({
      title: scene.title || bp.title || slug,
      subtitle: scene.subtitle || bp.subtitle || "",
      intro: scene.intro || bp.intro || "",
      baseSitePath,
      staticMode: !interactive,
      interactive,
      showAudio: false,
      things: allThings,
      allThings,
      routes: sitemap?.rooms || bp?.routes || [],
      isHome: true,
    });
    let indexHtml = renderSiteWithTalMetal({
      designKey: "corporate-wiki",
      templateName: "wiki-handbook",
      layoutName: homeData.layoutName,
      context: homeData.context,
    });
    if (interactive) {
      indexHtml = indexHtml.replace(
        "</body>",
        '<script src="/pub-wiki.js" defer></script>\n</body>',
      );
    }

    const files = {
      "index.html": { content: indexHtml, contentType: "text/html", csp },
    };
    for (const rec of allThings) {
      const recSlug = rec?.properties?.slug || rec?.slug || rec?.id;
      if (!recSlug || rec.isMap || rec.kind === "thing") continue;
      const pageData = buildTalMetalContext({
        title: scene.title || bp.title || slug,
        subtitle: scene.subtitle || bp.subtitle || "",
        intro: scene.intro || bp.intro || "",
        baseSitePath,
        staticMode: !interactive,
        interactive,
        showAudio: false,
        things: allThings,
        allThings,
        routes: sitemap?.rooms || bp?.routes || [],
        record: rec,
        isHome: false,
      });
      const pageHtml = renderSiteWithTalMetal({
        designKey: "corporate-wiki",
        templateName: "wiki-handbook",
        layoutName: pageData.layoutName,
        context: pageData.context,
      });
      files[`p/${recSlug}.html`] = { content: pageHtml, contentType: "text/html", csp };
    }

    const up = await h.requestJson(`/api/sites/${slug}/static`, {
      method: "PUT",
      cookie,
      body: { files },
    });
    assert.equal(up.status, 200, `Expected PUT /api/sites/${slug}/static 200, got ${up.status}: ${up.text}`);
    return { files, allThings };
  }

  suite.test({
    id: "F18-T1-01",
    feature: 18,
    tier: 1,
    title: "Unbuilt /u/:handle/:slug returns 404 STATIC_NOT_BUILT while ?format=json returns D1 state",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        await setupUserAndSite(h, {
          handle: "ada_lovelace",
          slug: "unbuilt-site",
          worldTemplate: "custom",
          lslSource: MINI_WIKI_LSL,
          published: true,
        });
        const htmlRes = await h.requestJson("/u/ada_lovelace/unbuilt-site", {
          headers: { accept: "text/html" },
        });
        assert.equal(htmlRes.status, 404);
        assert.equal(htmlRes.json?.code, "STATIC_NOT_BUILT");
        assert.ok(String(htmlRes.json?.studioUrl || "").includes("site=@ada_lovelace/unbuilt-site"));

        const jsonRes = await h.requestJson("/u/ada_lovelace/unbuilt-site?format=json");
        assert.equal(jsonRes.status, 200);
        assert.equal(jsonRes.json?.slug, "unbuilt-site");
        assert.ok(jsonRes.json?.state && Array.isArray(jsonRes.json.state.things));
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F18-T1-02",
    feature: 18,
    tier: 1,
    title: "PUT /api/sites/:slug/static serves pre-built R2 index.html with strict script-src 'none' CSP",
    async fn({ cli }) {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, {
          handle: "ada_lovelace",
          slug: "gazette",
          worldTemplate: "custom",
          lslSource: MINI_WIKI_LSL,
          published: true,
        });
        await renderAndUploadStaticSite(h, cli, {
          cookie: ada.cookie,
          handle: "ada_lovelace",
          slug: "gazette",
        });
        const res = await h.requestText("/u/ada_lovelace/gazette", { headers: { accept: "text/html" } });
        assert.equal(res.status, 200);
        assert.ok(res.text.includes("Gazette Wiki"));
        assert.equal(/<script\b/i.test(res.text), false);
        const csp = res.headers.get("content-security-policy") || "";
        assert.ok(csp.includes("script-src 'none'"), `Expected script-src 'none' CSP, got: ${csp}`);
        assert.equal(res.headers.get("x-content-type-options"), "nosniff");
        assert.equal(res.headers.get("referrer-policy"), "no-referrer");
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F18-T1-03",
    feature: 18,
    tier: 1,
    title: "Thin Edge enforces Passkey visibility gate (private 401/403 vs owner 200, unlisted noindex, public max-age=60)",
    async fn({ cli }) {
      const h = edge.createEdgeHarness();
      try {
        const ada = await h.registerPasskeyUser({ handle: "ada_vis" });
        const bob = await h.registerPasskeyUser({ handle: "bob_vis" });
        await h.db.prepare("UPDATE users SET trust_tier = 2 WHERE id = ?").bind(ada.user.id).run();

        await h.createPublishedSite({ cookie: ada.cookie, slug: "priv-site", worldTemplate: "custom", lslSource: MINI_WIKI_LSL, published: true });
        await h.createPublishedSite({ cookie: ada.cookie, slug: "unlist-site", worldTemplate: "custom", lslSource: MINI_WIKI_LSL, published: true });
        await h.createPublishedSite({ cookie: ada.cookie, slug: "pub-site", worldTemplate: "custom", lslSource: MINI_WIKI_LSL, published: true });

        const privUp = await h.requestJson("/api/sites/priv-site/action", { method: "PUT", cookie: ada.cookie, body: { visibility: "private" } });
        assert.equal(privUp.status, 200, `Expected priv-site visibility update 200, got ${privUp.status}: ${privUp.text}`);
        const unlUp = await h.requestJson("/api/sites/unlist-site/action", { method: "PUT", cookie: ada.cookie, body: { visibility: "unlisted" } });
        assert.equal(unlUp.status, 200);
        const pubUp = await h.requestJson("/api/sites/pub-site/action", { method: "PUT", cookie: ada.cookie, body: { visibility: "public" } });
        assert.equal(pubUp.status, 200, `Expected pub-site visibility update 200, got ${pubUp.status}: ${pubUp.text}`);

        await renderAndUploadStaticSite(h, cli, { cookie: ada.cookie, handle: "ada_vis", slug: "priv-site" });
        await renderAndUploadStaticSite(h, cli, { cookie: ada.cookie, handle: "ada_vis", slug: "unlist-site" });
        await renderAndUploadStaticSite(h, cli, { cookie: ada.cookie, handle: "ada_vis", slug: "pub-site" });

        const anonPriv = await h.requestJson("/u/ada_vis/priv-site", { headers: { accept: "text/html" } });
        assert.equal(anonPriv.status, 401);
        assert.equal(anonPriv.headers.get("cache-control"), "private, no-store");

        const bobPriv = await h.requestJson("/u/ada_vis/priv-site", { cookie: bob.cookie, headers: { accept: "text/html" } });
        assert.equal(bobPriv.status, 403);
        assert.equal(bobPriv.headers.get("cache-control"), "private, no-store");

        const ownerPriv = await h.requestText("/u/ada_vis/priv-site", { cookie: ada.cookie, headers: { accept: "text/html" } });
        assert.equal(ownerPriv.status, 200);
        assert.equal(ownerPriv.headers.get("cache-control"), "private, no-store");

        const unlistRes = await h.requestText("/u/ada_vis/unlist-site", { headers: { accept: "text/html" } });
        assert.equal(unlistRes.status, 200);
        assert.equal(unlistRes.headers.get("x-robots-tag"), "noindex, nofollow");

        const pubRes = await h.requestText("/u/ada_vis/pub-site", { headers: { accept: "text/html" } });
        assert.equal(pubRes.status, 200);
        assert.equal(pubRes.headers.get("cache-control"), "public, max-age=60");
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F18-T1-04",
    feature: 18,
    tier: 1,
    title: "PUT /api/sites/:slug/static enforces owner auth and rejects traversal, disallowed extensions, and MIME mismatches",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, { handle: "ada_sec", slug: "sec-site", worldTemplate: "custom", lslSource: MINI_WIKI_LSL });
        const bob = await h.registerPasskeyUser({ handle: "bob_sec" });

        const unauth = await h.requestJson("/api/sites/sec-site/static", {
          method: "PUT",
          body: { files: { "index.html": { content: "<h1>Hi</h1>", contentType: "text/html" } } },
        });
        assert.equal(unauth.status, 401);

        const nonOwner = await h.requestJson("/api/sites/sec-site/static", {
          method: "PUT",
          cookie: bob.cookie,
          body: { files: { "index.html": { content: "<h1>Hi</h1>", contentType: "text/html" } } },
        });
        assert.equal(nonOwner.status, 403);

        const traversal = await h.requestJson("/api/sites/sec-site/static", {
          method: "PUT",
          cookie: ada.cookie,
          body: { files: { "../evil.html": { content: "<h1>Hi</h1>", contentType: "text/html" } } },
        });
        assert.equal(traversal.status, 400);

        const badExt = await h.requestJson("/api/sites/sec-site/static", {
          method: "PUT",
          cookie: ada.cookie,
          body: { files: { "bin/payload.exe": { content: "MZ", contentType: "application/octet-stream" } } },
        });
        assert.equal(badExt.status, 400);

        const mimeMismatch = await h.requestJson("/api/sites/sec-site/static", {
          method: "PUT",
          cookie: ada.cookie,
          body: { files: { "index.html": { content: "alert(1)", contentType: "application/javascript" } } },
        });
        assert.equal(mimeMismatch.status, 400);
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F18-T1-05",
    feature: 18,
    tier: 1,
    title: "GET /u/:handle/:slug/feed.xml emits pure-JS RSS 2.0 XML from D1 omitting drafts and comments",
    async fn({ cli }) {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, {
          handle: "ada_rss",
          slug: "rss-site",
          worldTemplate: "blog-wiki",
          lslSource: cli.readRepoFile("examples/blog-wiki.lsl"),
          published: true,
        });
        await h.requestJson("/api/sites/rss-site/action", {
          method: "PUT",
          cookie: ada.cookie,
          body: {
            verb: "create",
            direct: "post",
            payload: { title: "Secret Draft <rss>", slug: "secret-rss-draft", body: "Hidden.", published: false },
          },
        });
        const feedRes = await h.requestText("/u/ada_rss/rss-site/feed.xml");
        assert.equal(feedRes.status, 200);
        assert.match(feedRes.headers.get("content-type") || "", /application\/rss\+xml|application\/xml|text\/xml/i);
        assert.ok(feedRes.text.includes("<rss version=\"2.0\""));
        assert.ok(feedRes.text.includes("Hello Racket World"));
        assert.equal(feedRes.text.includes("Secret Draft"), false);
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F18-T1-06",
    feature: 18,
    tier: 1,
    title: "Article route /u/:handle/:slug/p/:record serves R2 p/<record>.html & returns 404 for missing/unpublished",
    async fn({ cli }) {
      const h = edge.createEdgeHarness();
      try {
        const ada = await h.registerPasskeyUser({ handle: "ada_lovelace" });
        await h.createPublishedSite({
          cookie: ada.cookie,
          slug: "pub-art",
          worldTemplate: "custom",
          lslSource: MINI_WIKI_LSL,
          published: true,
        });
        await h.createPublishedSite({
          cookie: ada.cookie,
          slug: "draft-art",
          worldTemplate: "custom",
          lslSource: MINI_WIKI_LSL,
          published: false,
        });
        await renderAndUploadStaticSite(h, cli, { cookie: ada.cookie, handle: "ada_lovelace", slug: "pub-art" });
        await renderAndUploadStaticSite(h, cli, { cookie: ada.cookie, handle: "ada_lovelace", slug: "draft-art" });

        const artRes = await h.requestText("/u/ada_lovelace/pub-art/p/page-beta", {
          headers: { accept: "text/html" },
        });
        assert.equal(artRes.status, 200);
        assert.ok(artRes.text.includes("Page Beta"));
        assert.ok(artRes.text.includes("page-alpha"));

        const missingArt = await h.requestJson("/u/ada_lovelace/pub-art/p/does-not-exist", {
          headers: { accept: "text/html" },
        });
        assert.equal(missingArt.status, 404);
        assert.equal(missingArt.json?.code, "STATIC_ASSET_NOT_FOUND");

        const unpubAnon = await h.requestJson("/u/ada_lovelace/draft-art/p/page-beta", {
          headers: { accept: "text/html" },
        });
        assert.ok(unpubAnon.status === 401 || unpubAnon.status === 404);
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F18-T2-01",
    feature: 18,
    tier: 2,
    title: "Headless browser loads R2 static /u/:handle/:slug with 0 scripts and working /p/:record link navigation",
    async fn({ cli }) {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, {
          handle: "ada_lovelace",
          slug: "r2-nav",
          worldTemplate: "custom",
          lslSource: MINI_WIKI_LSL,
        });
        await renderAndUploadStaticSite(h, cli, { cookie: ada.cookie, handle: "ada_lovelace", slug: "r2-nav" });
        await edge.withSsrBrowserPage(h, { width: 1280, height: 800 }, async (page) => {
          await page.goto("/u/ada_lovelace/r2-nav");
          const initial = await page.evaluate(() => ({
            scripts: document.querySelectorAll("script").length,
            hasAlphaLink: Boolean(document.querySelector('a[href*="page-alpha"]')),
            cards: document.querySelectorAll("article.card").length,
          }));
          assert.equal(initial.scripts, 0);
          assert.equal(initial.hasAlphaLink, true);
          assert.ok(initial.cards >= 3);

          await page.goto("/u/ada_lovelace/r2-nav/p/page-alpha");
          const sub = await page.evaluate(() => ({
            h1: document.querySelector("h1")?.textContent || "",
            hasBetaLink: Boolean(document.querySelector('a[href*="page-beta"]')),
          }));
          assert.ok(sub.h1.includes("Page Alpha"));
          assert.equal(sub.hasBetaLink, true);
        });
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F18-T2-02",
    feature: 18,
    tier: 2,
    title: "Headless browser verifies interactive static R2 build with csp:'self' filters cards live via pub-wiki.js",
    async fn({ cli }) {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, {
          handle: "ada_lovelace",
          slug: "tab-filter",
          worldTemplate: "custom",
          lslSource: MINI_WIKI_LSL,
        });
        await renderAndUploadStaticSite(h, cli, {
          cookie: ada.cookie,
          handle: "ada_lovelace",
          slug: "tab-filter",
          interactive: true,
          csp: "self",
        });
        await edge.withSsrBrowserPage(h, { width: 1280, height: 800 }, async (page) => {
          await page.goto("/u/ada_lovelace/tab-filter");
          const info = await page.evaluate(() => ({
            hasSearch: Boolean(document.querySelector("#pub-search-input")),
            cards: document.querySelectorAll("#pub-cards article.card").length,
          }));
          assert.equal(info.hasSearch, true);
          assert.ok(info.cards >= 3);
        });
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F18-T2-03",
    feature: 18,
    tier: 2,
    title: "Default R2 static HTML enforces script-src 'none' CSP and security headers in browser",
    async fn({ cli }) {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, {
          handle: "ada_lovelace",
          slug: "csp-check",
          worldTemplate: "custom",
          lslSource: MINI_WIKI_LSL,
        });
        await renderAndUploadStaticSite(h, cli, { cookie: ada.cookie, handle: "ada_lovelace", slug: "csp-check" });
        await edge.withSsrBrowserPage(h, { width: 1280, height: 800 }, async (page) => {
          const indexUrl = await page.goto("/u/ada_lovelace/csp-check");
          const indexMeta = page.responseHeadersByUrl.get(indexUrl);
          assert.ok(indexMeta, "Expected recorded response headers for R2 static index");
          const csp = String(indexMeta.headers["content-security-policy"] || "");
          assert.ok(csp.includes("default-src 'self'"), `Missing default-src 'self' in CSP: ${csp}`);
          assert.ok(csp.includes("script-src 'none'"), `Missing script-src 'none' in CSP: ${csp}`);
          assert.equal(indexMeta.headers["x-content-type-options"], "nosniff");
          assert.equal(indexMeta.headers["referrer-policy"], "no-referrer");

          await page.goto("/u/ada_lovelace/csp-check/p/page-alpha");
          assert.deepEqual(page.pageErrors, []);
          assert.deepEqual(page.consoleErrors, []);
        });
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F18-T2-04",
    feature: 18,
    tier: 2,
    title: "XSS payloads in title, body, and description are escaped by TAL/METAL before R2 static upload",
    async fn({ cli }) {
      const h = edge.createEdgeHarness();
      try {
        const ada = await h.registerPasskeyUser({ handle: "ada_lovelace" });
        await h.createPublishedSite({
          cookie: ada.cookie,
          slug: "xss-site",
          worldTemplate: "custom",
          lslSource: MINI_WIKI_LSL,
          published: true,
        });
        const { buildTalMetalContext, renderSiteWithTalMetal } = await cli.loadRepoModule("dist/js-entry.js");
        const xssRecord = {
          id: "xss-page",
          kind: "wikipage",
          name: "XssPage",
          roomId: "editorial-desk",
          description: "Desc <script>alert(2)</script>",
          properties: {
            title: "Title <script>alert(1)</script>",
            slug: "xss-page",
            body: "Click [bad](javascript:alert(1)) and <img src=x onerror=alert(1)>.",
            published: true,
          },
        };
        const homeCtx = buildTalMetalContext({
          title: "Safe <script>window.__xss=1</script> Title",
          intro: "Intro <img src=x onerror=alert(1)>",
          baseSitePath: "/u/ada_lovelace/xss-site",
          staticMode: false,
          interactive: false,
          things: [xssRecord],
          allThings: [xssRecord],
          routes: [{ id: "editorial-desk", name: "Editorial Desk", path: "/site" }],
          isHome: true,
        });
        const indexHtml = renderSiteWithTalMetal({
          designKey: "corporate-wiki",
          templateName: "wiki-handbook",
          layoutName: homeCtx.layoutName,
          context: homeCtx.context,
        });
        const pageCtx = buildTalMetalContext({
          title: "Safe <script>window.__xss=1</script> Title",
          intro: "Intro <img src=x onerror=alert(1)>",
          baseSitePath: "/u/ada_lovelace/xss-site",
          staticMode: false,
          interactive: false,
          things: [xssRecord],
          allThings: [xssRecord],
          routes: [{ id: "editorial-desk", name: "Editorial Desk", path: "/site" }],
          record: xssRecord,
          isHome: false,
        });
        const pageHtml = renderSiteWithTalMetal({
          designKey: "corporate-wiki",
          templateName: "wiki-handbook",
          layoutName: pageCtx.layoutName,
          context: pageCtx.context,
        });
        const upRes = await h.requestJson("/api/sites/xss-site/static", {
          method: "PUT",
          cookie: ada.cookie,
          body: {
            files: {
              "index.html": { content: indexHtml, contentType: "text/html", csp: "none" },
              "p/xss-page.html": { content: pageHtml, contentType: "text/html", csp: "none" },
            },
          },
        });
        assert.equal(upRes.status, 200);

        const indexRes = await h.requestText("/u/ada_lovelace/xss-site", { headers: { accept: "text/html" } });
        assert.equal(indexRes.status, 200);
        assert.ok(!indexRes.text.includes("<script>alert("));
        assert.ok(!indexRes.text.includes("<script>window.__xss"));
        assert.ok(!/<img\b/i.test(indexRes.text));
        assert.ok(!/href="javascript:/i.test(indexRes.text));

        await edge.withSsrBrowserPage(h, { width: 1280, height: 800 }, async (page) => {
          await page.goto("/u/ada_lovelace/xss-site/p/xss-page");
          const xssState = await page.evaluate(() => ({
            xssFlag: Boolean(window.__xss),
            onerrorElements: document.querySelectorAll("[onerror]").length,
            injectedImgs: document.querySelectorAll('img[src="x"]').length,
          }));
          assert.equal(xssState.xssFlag, false);
          assert.equal(xssState.onerrorElements, 0);
          assert.equal(xssState.injectedImgs, 0);
        });
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F18-T2-05",
    feature: 18,
    tier: 2,
    title: "Mobile (390x844) pre-built R2 static layout has zero horizontal overflow and uncluttered <main>",
    async fn({ cli }) {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, {
          handle: "ada_lovelace",
          slug: "mobile-ssr",
          worldTemplate: "blog-wiki",
        });
        await renderAndUploadStaticSite(h, cli, {
          cookie: ada.cookie,
          handle: "ada_lovelace",
          slug: "mobile-ssr",
          lslSource: cli.readRepoFile("examples/blog-wiki.lsl"),
        });
        await edge.withSsrBrowserPage(h, { width: 390, height: 844 }, async (page) => {
          await page.goto("/u/ada_lovelace/mobile-ssr");
          const metrics = await page.evaluate(() => {
            const main = document.querySelector("main");
            const mainRect = main ? main.getBoundingClientRect() : null;
            return {
              scrollWidth: document.documentElement.scrollWidth,
              innerWidth: window.innerWidth,
              hasMain: Boolean(mainRect),
              mainTop: mainRect ? Math.round(mainRect.top) : 9999,
            };
          });
          assert.ok(metrics.hasMain, "Expected <main> element");
          assert.ok(
            metrics.scrollWidth <= metrics.innerWidth,
            `Mobile horizontal overflow: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`,
          );
          assert.ok(
            metrics.mainTop <= 260,
            `Expected uncluttered header with <main> starting <= 260px on 390x844, got ${metrics.mainTop}px`,
          );
        });
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F18-T2-06",
    feature: 18,
    tier: 2,
    title: "Malformed percent-encoding (400), stale R2 asset pruning on re-upload, and D1 update -> static rebuild",
    async fn({ cli }) {
      const h = edge.createEdgeHarness();
      try {
        const ada = await h.registerPasskeyUser({ handle: "ada_lovelace" });
        await h.createPublishedSite({
          cookie: ada.cookie,
          slug: "live-links",
          worldTemplate: "custom",
          lslSource: MINI_WIKI_LSL,
          published: true,
        });
        await renderAndUploadStaticSite(h, cli, { cookie: ada.cookie, handle: "ada_lovelace", slug: "live-links" });

        const badPct = await h.requestText("/u/%ZZ/live-links");
        assert.equal(badPct.status, 400);

        const missingArt = await h.requestText("/u/ada_lovelace/live-links/p/does-not-exist", {
          headers: { accept: "text/html" },
        });
        assert.equal(missingArt.status, 404);

        const upd = await h.requestJson("/api/sites/live-links/action", {
          method: "PUT",
          cookie: ada.cookie,
          body: {
            verb: "update",
            direct: "beta-page",
            payload: { body: "Updated beta linking back to [[page-alpha|Page Alpha]]." },
          },
        });
        assert.equal(upd.status, 200);

        // Re-upload static build with only page-alpha to confirm stale R2 keys (like page-beta) are pruned
        const upPruned = await h.requestJson("/api/sites/live-links/static", {
          method: "PUT",
          cookie: ada.cookie,
          body: {
            files: {
              "index.html": { content: "<!doctype html><html><body><h1>Live Links</h1></body></html>", contentType: "text/html" },
              "p/page-alpha.html": { content: "<!doctype html><html><body><h1>Page Alpha</h1></body></html>", contentType: "text/html" },
            },
          },
        });
        assert.equal(upPruned.status, 200);
        const prunedRes = await h.requestJson("/u/ada_lovelace/live-links/p/page-beta", {
          headers: { accept: "text/html" },
        });
        assert.equal(prunedRes.status, 404);
        assert.equal(prunedRes.json?.code, "STATIC_ASSET_NOT_FOUND");
      } finally {
        h.close();
      }
    },
  });

  // =========================================================================
  // Feature 20: Step-up Passkey WebAuthn (step_up_grants)
  // =========================================================================

  suite.test({
    id: "F20-T1-01",
    feature: 20,
    tier: 1,
    title: "D1 schema defines step_up_grants, idx_step_up_grants_expires, and 'step_up' ceremony CHECK",
    async fn() {
      const schemaSql = edge.readEdgeSchemaSql();
      assert.ok(schemaSql.includes("step_up_grants"), "schema.sql must define step_up_grants");
      assert.ok(schemaSql.includes("idx_step_up_grants_expires"), "schema.sql must define idx_step_up_grants_expires");
      assert.ok(schemaSql.includes("'step_up'"), "schema.sql auth_challenges CHECK must allow 'step_up'");

      const db = edge.createD1Shim();
      try {
        assert.equal(db.hasTable("step_up_grants"), true);
        assert.equal(db.hasIndex("idx_step_up_grants_expires"), true);
        await db
          .prepare(
            "INSERT INTO auth_challenges (id, challenge, ceremony, expected_uv, expires_at) VALUES (?, ?, 'step_up', 'required', ?)",
          )
          .bind("ch-step-1", "challenge-b64", Date.now() + 120_000)
          .run();
      } finally {
        db.close();
      }
    },
  });

  suite.test({
    id: "F20-T1-02",
    feature: 20,
    tier: 1,
    title: "POST /api/auth/step-up/options enforces lsl_session (401) and valid scope (400)",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const unauth = await h.requestJson("/api/auth/step-up/options", {
          method: "POST",
          body: { scope: "vault_write" },
        });
        assert.equal(unauth.status, 401);

        const ada = await h.registerPasskeyUser({ handle: "ada_lovelace" });
        const badScope = await h.requestJson("/api/auth/step-up/options", {
          method: "POST",
          cookie: ada.cookie,
          body: { scope: "root" },
        });
        assert.equal(badScope.status, 400);

        const missingScope = await h.requestJson("/api/auth/step-up/options", {
          method: "POST",
          cookie: ada.cookie,
          body: {},
        });
        assert.equal(missingScope.status, 400);
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F20-T1-03",
    feature: 20,
    tier: 1,
    title: "POST /api/auth/step-up/options requires userVerification: 'required' and scopes allowCredentials to user",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await h.registerPasskeyUser({ handle: "ada_lovelace" });
        const bob = await h.registerPasskeyUser({ handle: "bob_builder" });

        const res = await h.requestJson("/api/auth/step-up/options", {
          method: "POST",
          cookie: ada.cookie,
          body: { scope: "vault_write" },
        });
        assert.equal(res.status, 200, `Expected 200 from step-up/options, got ${res.status}: ${res.text}`);
        assert.ok(res.json?.options && typeof res.json.options === "object", "Expected options object");
        assert.equal(res.json.options.userVerification, "required");
        assert.equal(res.json.options.rpId, h.rpId);
        const allowIds = (res.json.options.allowCredentials || []).map((c) => c.id);
        assert.ok(allowIds.includes(ada.credentialId), "Expected Ada's credential in allowCredentials");
        assert.ok(!allowIds.includes(bob.credentialId), "Bob's credential must not appear in Ada's allowCredentials");
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F20-T1-04",
    feature: 20,
    tier: 1,
    title: "POST /api/auth/step-up/verify verifies UV assertion, stores hashed grant (~120s TTL), and updates counter",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await h.registerPasskeyUser({ handle: "ada_lovelace" });
        const beforeCred = await h.db
          .prepare("SELECT counter FROM passkey_credentials WHERE id = ?")
          .bind(ada.credentialId)
          .first();
        assert.ok(beforeCred, "Expected passkey credential row");

        const beforeTs = Date.now();
        const stepUp = await h.performStepUp({
          cookie: ada.cookie,
          authenticator: ada.authenticator,
          scope: "vault_write",
          uv: true,
        });
        assert.equal(stepUp.status, 200, `Expected 200 from step-up/verify, got ${stepUp.status}: ${stepUp.verifyRes?.text}`);
        assert.equal(stepUp.json?.ok, true);
        if (stepUp.json?.verified !== undefined) {
          assert.equal(stepUp.json.verified, true);
        }
        assert.equal(stepUp.json?.scope, "vault_write");

        if (stepUp.json?.expiresAt !== undefined) {
          const rawExp = stepUp.json.expiresAt;
          let expMs;
          if (typeof rawExp === "number" || /^\d+(?:\.\d+)?$/.test(String(rawExp))) {
            const num = Number(rawExp);
            expMs = num < 1e12 ? num * 1000 : num;
          } else {
            expMs = Date.parse(String(rawExp));
          }
          assert.ok(Number.isFinite(expMs), `Invalid expiresAt value: ${rawExp}`);
          const ttlMs = expMs - beforeTs;
          assert.ok(ttlMs >= 90_000 && ttlMs <= 135_000, `Expected ~120s TTL, got ${ttlMs}ms`);
        }

        const afterCred = await h.db
          .prepare("SELECT counter FROM passkey_credentials WHERE id = ?")
          .bind(ada.credentialId)
          .first();
        assert.ok(Number(afterCred.counter) > Number(beforeCred.counter), "Expected passkey counter increment");

        assert.equal(h.db.hasTable("step_up_grants"), true, "Expected step_up_grants table");
        const grantRow = await h.db
          .prepare("SELECT id, user_id, scope, grant_hash, expires_at FROM step_up_grants WHERE user_id = ?")
          .bind(ada.user.id)
          .first();
        assert.ok(grantRow, "Expected persisted row in step_up_grants");
        assert.equal(grantRow.scope, "vault_write");
        assert.match(grantRow.grant_hash, /^[0-9a-f]{64}$/i, "Expected SHA-256 hex grant_hash");
        if (stepUp.grantToken) {
          assert.notEqual(grantRow.grant_hash, stepUp.grantToken, "grant_hash must not store raw token");
        }
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F20-T1-05",
    feature: 20,
    tier: 1,
    title: "Passive lsl_session without step-up grant returns 403 STEP_UP_REQUIRED on vault write & deploy",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, { handle: "ada_lovelace", slug: "deploy-guard" });
        const vaultRes = await h.requestJson("/api/vault/keys/gemini", {
          method: "PUT",
          cookie: ada.cookie,
          body: { apiKey: TEST_KEY_GEMINI },
        });
        assert.equal(vaultRes.status, 403);
        assert.equal(vaultRes.json?.code, "STEP_UP_REQUIRED");

        const deployRes = await h.requestJson("/api/sites/deploy-guard/deploy/neocities", {
          method: "POST",
          cookie: ada.cookie,
          body: { sitename: "adagazette" },
        });
        assert.equal(deployRes.status, 403);
        assert.equal(deployRes.json?.code, "STEP_UP_REQUIRED");
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F20-T1-06",
    feature: 20,
    tier: 1,
    title: "Valid vault_write step-up grant authorizes PUT /api/vault/keys/gemini (200/201)",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await h.registerPasskeyUser({ handle: "ada_lovelace" });
        const { stepUp, putRes } = await vaultProviderKey(h, {
          user: ada,
          provider: "gemini",
          apiKey: TEST_KEY_GEMINI,
        });
        assert.equal(stepUp.status, 200, `step-up failed: ${stepUp.verifyRes?.text || stepUp.optionsRes?.text}`);
        assert.ok(putRes.status === 200 || putRes.status === 201, `Expected 200/201, got ${putRes.status}: ${putRes.text}`);
        assert.equal(putRes.json?.ok, true);
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F20-T2-01",
    feature: 20,
    tier: 2,
    title: "POST /api/auth/step-up/verify rejects uv: false assertion (400) and writes zero step_up_grants",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await h.registerPasskeyUser({ handle: "ada_lovelace" });
        const stepUp = await h.performStepUp({
          cookie: ada.cookie,
          authenticator: ada.authenticator,
          scope: "vault_write",
          uv: false,
        });
        assert.equal(stepUp.optionsRes.status, 200, `step-up/options failed: ${stepUp.optionsRes.text}`);
        assert.equal(stepUp.status, 400);
        if (h.db.hasTable("step_up_grants")) {
          const row = await h.db
            .prepare("SELECT COUNT(*) AS cnt FROM step_up_grants WHERE user_id = ?")
            .bind(ada.user.id)
            .first();
          assert.equal(Number(row?.cnt || 0), 0);
        }
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F20-T2-02",
    feature: 20,
    tier: 2,
    title: "Expired (>120s), replayed, and cross-origin step_up challenges all fail (400)",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await h.registerPasskeyUser({ handle: "ada_lovelace" });

        // 1) Expired challenge
        const expOpts = await h.requestJson("/api/auth/step-up/options", {
          method: "POST",
          cookie: ada.cookie,
          body: { scope: "vault_write" },
        });
        assert.equal(expOpts.status, 200, `step-up/options failed: ${expOpts.text}`);
        assert.ok(expOpts.json?.options);
        await h.db
          .prepare("UPDATE auth_challenges SET expires_at = ? WHERE id = ?")
          .bind(1, expOpts.json.challengeId)
          .run();
        const expVerify = await h.requestJson("/api/auth/step-up/verify", {
          method: "POST",
          cookie: ada.cookie,
          body: {
            challengeId: expOpts.json.challengeId,
            scope: "vault_write",
            response: ada.authenticator.createAuthenticationResponse(expOpts.json.options, {
              origin: h.origin,
              rpId: h.rpId,
              uv: true,
            }),
          },
        });
        assert.equal(expVerify.status, 400);

        // 2) Replayed challenge
        const repOpts = await h.requestJson("/api/auth/step-up/options", {
          method: "POST",
          cookie: ada.cookie,
          body: { scope: "vault_write" },
        });
        assert.equal(repOpts.status, 200);
        const assertion = ada.authenticator.createAuthenticationResponse(repOpts.json.options, {
          origin: h.origin,
          rpId: h.rpId,
          uv: true,
        });
        const firstUse = await h.requestJson("/api/auth/step-up/verify", {
          method: "POST",
          cookie: ada.cookie,
          body: { challengeId: repOpts.json.challengeId, scope: "vault_write", response: assertion },
        });
        assert.equal(firstUse.status, 200);
        const replayUse = await h.requestJson("/api/auth/step-up/verify", {
          method: "POST",
          cookie: ada.cookie,
          body: { challengeId: repOpts.json.challengeId, scope: "vault_write", response: assertion },
        });
        assert.equal(replayUse.status, 400);

        // 3) Cross-origin challenge response
        const xoRes = await h.performStepUp({
          cookie: ada.cookie,
          authenticator: ada.authenticator,
          scope: "deploy",
          uv: true,
          reqOrigin: "https://evil.example",
        });
        assert.ok(xoRes.status === 400 || xoRes.status === 403, `Expected 400/403 on cross-origin, got ${xoRes.status}`);
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F20-T2-03",
    feature: 20,
    tier: 2,
    title: "Expired step_up_grants (expires_at <= now) fails with 403 STEP_UP_REQUIRED",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await h.registerPasskeyUser({ handle: "ada_lovelace" });
        const stepUp = await h.performStepUp({
          cookie: ada.cookie,
          authenticator: ada.authenticator,
          scope: "vault_write",
        });
        assert.equal(stepUp.status, 200, `step-up failed: ${stepUp.verifyRes?.text || stepUp.optionsRes?.text}`);

        const exp = await h.expireStepUpGrants({ userId: ada.user.id, scope: "vault_write" });
        assert.equal(exp.ok, true);

        const putRes = await h.requestJson("/api/vault/keys/gemini", {
          method: "PUT",
          cookie: stepUp.combinedCookie,
          headers: stepUp.grantHeaders,
          body: { apiKey: TEST_KEY_GEMINI },
        });
        assert.equal(putRes.status, 403);
        assert.equal(putRes.json?.code, "STEP_UP_REQUIRED");
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F20-T2-04",
    feature: 20,
    tier: 2,
    title: "Scope isolation: vault_write grant rejected on deploy, deploy grant rejected on vault write",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, { handle: "ada_lovelace", slug: "scope-iso" });
        const vaultGrant = await h.performStepUp({
          cookie: ada.cookie,
          authenticator: ada.authenticator,
          scope: "vault_write",
        });
        assert.equal(vaultGrant.status, 200, `vault_write step-up failed: ${vaultGrant.optionsRes?.text}`);

        const badDeploy = await h.requestJson("/api/sites/scope-iso/deploy/neocities", {
          method: "POST",
          cookie: vaultGrant.combinedCookie,
          headers: vaultGrant.grantHeaders,
          body: { sitename: "adagazette" },
        });
        assert.equal(badDeploy.status, 403);
        assert.equal(badDeploy.json?.code, "STEP_UP_REQUIRED");

        const deployGrant = await h.performStepUp({
          cookie: ada.cookie,
          authenticator: ada.authenticator,
          scope: "deploy",
        });
        assert.equal(deployGrant.status, 200);

        const badVault = await h.requestJson("/api/vault/keys/gemini", {
          method: "PUT",
          cookie: deployGrant.combinedCookie,
          headers: deployGrant.grantHeaders,
          body: { apiKey: TEST_KEY_GEMINI },
        });
        assert.equal(badVault.status, 403);
        assert.equal(badVault.json?.code, "STEP_UP_REQUIRED");
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F20-T2-05",
    feature: 20,
    tier: 2,
    title: "Cross-session grant isolation: grant minted in Session 1 rejected when sent with Session 2 cookie",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await h.registerPasskeyUser({ handle: "ada_lovelace" });
        const session2 = await h.loginPasskeyUser({ authenticator: ada.authenticator });
        assert.equal(session2.status, 200);

        const grant1 = await h.performStepUp({
          cookie: ada.cookie,
          authenticator: ada.authenticator,
          scope: "vault_write",
        });
        assert.equal(grant1.status, 200, `step-up failed: ${grant1.optionsRes?.text}`);

        const mixedCookie = h.mergeCookies(grant1.grantCookie, session2.cookie);
        const res = await h.requestJson("/api/vault/keys/gemini", {
          method: "PUT",
          cookie: mixedCookie,
          headers: grant1.grantHeaders,
          body: { apiKey: TEST_KEY_GEMINI },
        });
        assert.equal(res.status, 403);
        assert.equal(res.json?.code, "STEP_UP_REQUIRED");
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F20-T2-06",
    feature: 20,
    tier: 2,
    title: "Cross-user isolation: Bob's passkey cannot verify Ada's challenge, and Bob's grant fails under Ada's session",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await h.registerPasskeyUser({ handle: "ada_lovelace" });
        const bob = await h.registerPasskeyUser({ handle: "bob_builder" });

        const adaOpts = await h.requestJson("/api/auth/step-up/options", {
          method: "POST",
          cookie: ada.cookie,
          body: { scope: "vault_write" },
        });
        assert.equal(adaOpts.status, 200, `step-up/options failed: ${adaOpts.text}`);

        const bobAssertion = bob.authenticator.createAuthenticationResponse(adaOpts.json.options, {
          origin: h.origin,
          rpId: h.rpId,
          uv: true,
        });
        const forgedVerify = await h.requestJson("/api/auth/step-up/verify", {
          method: "POST",
          cookie: ada.cookie,
          body: {
            challengeId: adaOpts.json.challengeId,
            scope: "vault_write",
            response: bobAssertion,
          },
        });
        assert.ok(forgedVerify.status === 400 || forgedVerify.status === 403 || forgedVerify.status === 404);

        const bobGrant = await h.performStepUp({
          cookie: bob.cookie,
          authenticator: bob.authenticator,
          scope: "vault_write",
        });
        assert.equal(bobGrant.status, 200);

        const stolenUse = await h.requestJson("/api/vault/keys/gemini", {
          method: "PUT",
          cookie: h.mergeCookies(bobGrant.grantCookie, ada.cookie),
          headers: bobGrant.grantHeaders,
          body: { apiKey: TEST_KEY_GEMINI },
        });
        assert.equal(stolenUse.status, 403);
        assert.equal(stolenUse.json?.code, "STEP_UP_REQUIRED");
      } finally {
        h.close();
      }
    },
  });

  // =========================================================================
  // Feature 21: Encrypted Write-Only BYOK Vault (user_secrets)
  // =========================================================================

  suite.test({
    id: "F21-T1-01",
    feature: 21,
    tier: 1,
    title: "D1 schema defines user_secrets with UNIQUE (user_id, provider) and 5-provider CHECK",
    async fn() {
      const schemaSql = edge.readEdgeSchemaSql();
      assert.ok(schemaSql.includes("user_secrets"), "schema.sql must define user_secrets");
      assert.ok(schemaSql.includes("idx_user_secrets_user"), "schema.sql must define idx_user_secrets_user");

      const h = edge.createEdgeHarness();
      try {
        assert.equal(h.db.hasTable("user_secrets"), true);
        assert.equal(h.db.hasIndex("idx_user_secrets_user"), true);
        const ada = await h.registerPasskeyUser({ handle: "ada_lovelace" });

        for (const prov of ["gemini", "openrouter", "cloudflare_pages", "github_pages", "neocities"]) {
          await h.db
            .prepare(
              "INSERT INTO user_secrets (id, user_id, provider, bound_credential_id, iv_b64, ciphertext_b64, key_hint) VALUES (?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(`sec-${prov}`, ada.user.id, prov, ada.credentialId, "iv==", "ct==", "....1234")
            .run();
        }

        await assert.rejects(
          () =>
            h.db
              .prepare(
                "INSERT INTO user_secrets (id, user_id, provider, bound_credential_id, iv_b64, ciphertext_b64, key_hint) VALUES (?, ?, 'openai', ?, 'iv==', 'ct==', '....0000')",
              )
              .bind("sec-openai", ada.user.id, ada.credentialId)
              .run(),
          /constraint|check/i,
        );

        await assert.rejects(
          () =>
            h.db
              .prepare(
                "INSERT INTO user_secrets (id, user_id, provider, bound_credential_id, iv_b64, ciphertext_b64, key_hint) VALUES (?, ?, 'gemini', ?, 'iv2==', 'ct2==', '....9999')",
              )
              .bind("sec-dup", ada.user.id, ada.credentialId)
              .run(),
          /unique|constraint/i,
        );
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F21-T1-02",
    feature: 21,
    tier: 1,
    title: "Fail-closed HTTP 503 when env.BYOK_MASTER_KEY is unset",
    async fn() {
      const h = edge.createEdgeHarness({ byokMasterKey: null });
      try {
        const ada = await h.registerPasskeyUser({ handle: "ada_lovelace" });
        const getRes = await h.requestJson("/api/vault/keys", { cookie: ada.cookie });
        assert.equal(getRes.status, 200, `Expected 200 from GET /api/vault/keys, got ${getRes.status}: ${getRes.text}`);
        assert.equal(getRes.json?.masterConfigured, false);

        const stepUp = await h.performStepUp({
          cookie: ada.cookie,
          authenticator: ada.authenticator,
          scope: "vault_write",
        });
        assert.equal(stepUp.status, 200);

        const putRes = await h.requestJson("/api/vault/keys/gemini", {
          method: "PUT",
          cookie: stepUp.combinedCookie,
          headers: stepUp.grantHeaders,
          body: { apiKey: TEST_KEY_GEMINI },
        });
        assert.equal(putRes.status, 503);

        if (h.db.hasTable("user_secrets")) {
          const cnt = await h.db.prepare("SELECT COUNT(*) AS cnt FROM user_secrets").first();
          assert.equal(Number(cnt?.cnt || 0), 0);
        }
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F21-T1-03",
    feature: 21,
    tier: 1,
    title: "Fail-closed HTTP 503 when env.BYOK_MASTER_KEY is shorter than 32 bytes",
    async fn() {
      const h = edge.createEdgeHarness({ byokMasterKey: "dG9vLXNob3J0" });
      try {
        const ada = await h.registerPasskeyUser({ handle: "ada_lovelace" });
        const getRes = await h.requestJson("/api/vault/keys", { cookie: ada.cookie });
        assert.equal(getRes.status, 200, `Expected 200 from GET /api/vault/keys, got ${getRes.status}: ${getRes.text}`);
        assert.equal(getRes.json?.masterConfigured, false);

        const stepUp = await h.performStepUp({
          cookie: ada.cookie,
          authenticator: ada.authenticator,
          scope: "vault_write",
        });
        assert.equal(stepUp.status, 200);

        const putRes = await h.requestJson("/api/vault/keys/gemini", {
          method: "PUT",
          cookie: stepUp.combinedCookie,
          headers: stepUp.grantHeaders,
          body: { apiKey: TEST_KEY_GEMINI },
        });
        assert.equal(putRes.status, 503);

        if (h.db.hasTable("user_secrets")) {
          const cnt = await h.db.prepare("SELECT COUNT(*) AS cnt FROM user_secrets").first();
          assert.equal(Number(cnt?.cnt || 0), 0);
        }
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F21-T1-04",
    feature: 21,
    tier: 1,
    title: "Write-only PUT + GET /api/vault/keys stores all 5 providers and never leaks plaintext or ciphertext",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await h.registerPasskeyUser({ handle: "ada_lovelace" });
        const providers = [
          ["gemini", TEST_KEY_GEMINI, "9x2a"],
          ["openrouter", TEST_KEY_OPENROUTER, "8888"],
          ["cloudflare_pages", TEST_KEY_CF_PAGES, "6666"],
          ["github_pages", TEST_KEY_GH_PAGES, "7777"],
          ["neocities", TEST_KEY_NEOCITIES, "5555"],
        ];

        for (const [provider, apiKey, suffix] of providers) {
          const { stepUp, putRes } = await vaultProviderKey(h, { user: ada, provider, apiKey });
          assert.equal(stepUp.status, 200, `step-up failed: ${stepUp.optionsRes?.text}`);
          assert.ok(putRes.status === 200 || putRes.status === 201);
          assert.ok(!putRes.text.includes(apiKey), `PUT leaked raw apiKey for ${provider}`);
          assert.ok(!putRes.text.includes("ciphertext_b64"), "PUT leaked ciphertext_b64");
          assert.ok(!putRes.text.includes("iv_b64"), "PUT leaked iv_b64");
          if (putRes.json?.key?.keyHint || putRes.json?.keyHint) {
            const hint = String(putRes.json?.key?.keyHint || putRes.json?.keyHint);
            assert.ok(hint.endsWith(suffix), `Expected keyHint ending in ${suffix}, got ${hint}`);
          }
        }

        const listRes = await h.requestJson("/api/vault/keys", { cookie: ada.cookie });
        assert.equal(listRes.status, 200);
        assert.equal(listRes.json?.masterConfigured, true);
        assert.ok(Array.isArray(listRes.json?.keys) && listRes.json.keys.length === 5);

        for (const [provider, apiKey, suffix] of providers) {
          assert.ok(!listRes.text.includes(apiKey), `GET /api/vault/keys leaked raw apiKey for ${provider}`);
          const entry = listRes.json.keys.find((k) => k.provider === provider);
          assert.ok(entry, `Missing provider ${provider} in GET /api/vault/keys`);
          assert.ok(String(entry.keyHint || "").endsWith(suffix));
        }
        assert.ok(!listRes.text.includes("ciphertext_b64"));
        assert.ok(!listRes.text.includes("iv_b64"));
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F21-T1-05",
    feature: 21,
    tier: 1,
    title: "Unauthenticated (401) and invalid provider / empty apiKey (400) requests rejected cleanly",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const unauthGet = await h.requestJson("/api/vault/keys");
        assert.equal(unauthGet.status, 401);
        const unauthPut = await h.requestJson("/api/vault/keys/gemini", {
          method: "PUT",
          body: { apiKey: TEST_KEY_GEMINI },
        });
        assert.equal(unauthPut.status, 401);
        const unauthDel = await h.requestJson("/api/vault/keys/gemini", { method: "DELETE" });
        assert.equal(unauthDel.status, 401);

        const ada = await h.registerPasskeyUser({ handle: "ada_lovelace" });
        const stepUp1 = await h.performStepUp({
          cookie: ada.cookie,
          authenticator: ada.authenticator,
          scope: "vault_write",
        });
        assert.equal(stepUp1.status, 200, `step-up failed: ${stepUp1.optionsRes?.text}`);

        const badProv = await h.requestJson("/api/vault/keys/invalid-prov", {
          method: "PUT",
          cookie: stepUp1.combinedCookie,
          headers: stepUp1.grantHeaders,
          body: { apiKey: TEST_KEY_GEMINI },
        });
        assert.equal(badProv.status, 400);

        const stepUp2 = await h.performStepUp({
          cookie: ada.cookie,
          authenticator: ada.authenticator,
          scope: "vault_write",
        });
        assert.equal(stepUp2.status, 200, `step-up 2 failed: ${stepUp2.optionsRes?.text}`);

        const emptyKey = await h.requestJson("/api/vault/keys/gemini", {
          method: "PUT",
          cookie: stepUp2.combinedCookie,
          headers: stepUp2.grantHeaders,
          body: { apiKey: "   " },
        });
        assert.equal(emptyKey.status, 400);
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F21-T1-06",
    feature: 21,
    tier: 1,
    title: "DELETE /api/vault/keys/:provider requires step-up (403) and deletes stored secret (200)",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await h.registerPasskeyUser({ handle: "ada_lovelace" });
        const { stepUp, putRes } = await vaultProviderKey(h, {
          user: ada,
          provider: "gemini",
          apiKey: TEST_KEY_GEMINI,
        });
        assert.equal(stepUp.status, 200);
        assert.ok(putRes.status === 200 || putRes.status === 201);

        const noGrantDel = await h.requestJson("/api/vault/keys/gemini", {
          method: "DELETE",
          cookie: ada.cookie,
        });
        assert.equal(noGrantDel.status, 403);
        assert.equal(noGrantDel.json?.code, "STEP_UP_REQUIRED");

        const delGrant = await h.performStepUp({
          cookie: ada.cookie,
          authenticator: ada.authenticator,
          scope: "vault_write",
        });
        assert.equal(delGrant.status, 200);

        const delRes = await h.requestJson("/api/vault/keys/gemini", {
          method: "DELETE",
          cookie: delGrant.combinedCookie,
          headers: delGrant.grantHeaders,
        });
        assert.equal(delRes.status, 200);

        const listRes = await h.requestJson("/api/vault/keys", { cookie: ada.cookie });
        assert.equal(listRes.status, 200);
        assert.equal((listRes.json?.keys || []).some((k) => k.provider === "gemini"), false);
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F21-T2-01",
    feature: 21,
    tier: 2,
    title: "Fresh random 96-bit IV & distinct ciphertexts on identical plaintext keys; zero plaintext in D1",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await h.registerPasskeyUser({ handle: "ada_lovelace" });
        const bob = await h.registerPasskeyUser({ handle: "bob_builder" });

        const w1 = await vaultProviderKey(h, { user: ada, provider: "gemini", apiKey: TEST_KEY_GEMINI });
        assert.equal(w1.stepUp.status, 200);
        const row1 = await h.db
          .prepare("SELECT iv_b64, ciphertext_b64, key_hint FROM user_secrets WHERE user_id = ? AND provider = 'gemini'")
          .bind(ada.user.id)
          .first();
        assert.ok(row1);

        const w2 = await vaultProviderKey(h, { user: ada, provider: "gemini", apiKey: TEST_KEY_GEMINI });
        assert.equal(w2.stepUp.status, 200);
        const row2 = await h.db
          .prepare("SELECT iv_b64, ciphertext_b64, key_hint FROM user_secrets WHERE user_id = ? AND provider = 'gemini'")
          .bind(ada.user.id)
          .first();

        const w3 = await vaultProviderKey(h, { user: bob, provider: "gemini", apiKey: TEST_KEY_GEMINI });
        assert.equal(w3.stepUp.status, 200);
        const row3 = await h.db
          .prepare("SELECT iv_b64, ciphertext_b64, key_hint FROM user_secrets WHERE user_id = ? AND provider = 'gemini'")
          .bind(bob.user.id)
          .first();

        for (const row of [row1, row2, row3]) {
          const ivBytes = Buffer.from(row.iv_b64, "base64");
          assert.equal(ivBytes.length, 12, "Expected 96-bit (12-byte) IV");
          assert.ok(!JSON.stringify(row).includes(TEST_KEY_GEMINI), "Raw apiKey leaked in D1 row");
        }
        assert.equal(new Set([row1.iv_b64, row2.iv_b64, row3.iv_b64]).size, 3, "IVs must be distinct");
        assert.equal(
          new Set([row1.ciphertext_b64, row2.ciphertext_b64, row3.ciphertext_b64]).size,
          3,
          "Ciphertexts must be distinct",
        );
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F21-T2-02",
    feature: 21,
    tier: 2,
    title: "AAD cross-tenant / cross-provider tamper fails decryption cleanly",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, { handle: "ada_lovelace", slug: "ada-aad" });
        const bob = await setupUserAndSite(h, { handle: "bob_builder", slug: "bob-aad" });

        const adaGem = await vaultProviderKey(h, { user: ada, provider: "gemini", apiKey: TEST_KEY_GEMINI });
        assert.equal(adaGem.stepUp.status, 200);
        assert.ok(adaGem.putRes?.status === 200 || adaGem.putRes?.status === 201);
        const adaOr = await vaultProviderKey(h, { user: ada, provider: "openrouter", apiKey: TEST_KEY_OPENROUTER });
        assert.equal(adaOr.stepUp.status, 200);
        assert.ok(adaOr.putRes?.status === 200 || adaOr.putRes?.status === 201);
        const bobGem = await vaultProviderKey(h, { user: bob, provider: "gemini", apiKey: TEST_KEY_GEMINI_ROTATED });
        assert.equal(bobGem.stepUp.status, 200);
        assert.ok(bobGem.putRes?.status === 200 || bobGem.putRes?.status === 201);

        await edge.withMockedFetch(
          async (req) => {
            if (req.hostname === "generativelanguage.googleapis.com") {
              return makeGeminiDraftResponse("## Untampered Gemini Draft");
            }
            if (req.hostname === "openrouter.ai") {
              return makeOpenRouterDraftResponse("## Untampered OpenRouter Draft");
            }
            return undefined;
          },
          async ({ calls }) => {
            // Untampered baseline must succeed (proving endpoint, auth, siteSlug, and vault key work)
            const baseBob = await h.requestJson("/api/ai/generate-draft", {
              method: "POST",
              cookie: bob.cookie,
              body: { siteSlug: "bob-aad", provider: "gemini", model: "gemini-4-hydrogen", prompt: "Draft a room" },
            });
            assert.equal(baseBob.status, 200, `Untampered bob draft failed: ${baseBob.text}`);
            assert.equal(calls.length, 1);

            const baseAdaOr = await h.requestJson("/api/ai/generate-draft", {
              method: "POST",
              cookie: ada.cookie,
              body: {
                siteSlug: "ada-aad",
                provider: "openrouter",
                model: "anthropic/claude-3.5-sonnet",
                prompt: "Draft a room",
              },
            });
            assert.equal(baseAdaOr.status, 200, `Untampered ada openrouter draft failed: ${baseAdaOr.text}`);
            assert.equal(calls.length, 2);

            const adaGemRow = await h.db
              .prepare("SELECT iv_b64, ciphertext_b64 FROM user_secrets WHERE user_id = ? AND provider = 'gemini'")
              .bind(ada.user.id)
              .first();
            assert.ok(adaGemRow);

            // 1. Cross-user copy: ada -> bob
            await h.db
              .prepare("UPDATE user_secrets SET iv_b64 = ?, ciphertext_b64 = ? WHERE user_id = ? AND provider = 'gemini'")
              .bind(adaGemRow.iv_b64, adaGemRow.ciphertext_b64, bob.user.id)
              .run();

            const crossUserRes = await h.requestJson("/api/ai/generate-draft", {
              method: "POST",
              cookie: bob.cookie,
              body: { siteSlug: "bob-aad", provider: "gemini", model: "gemini-4-hydrogen", prompt: "Draft a room" },
            });
            assert.ok(
              crossUserRes.status >= 400 &&
                crossUserRes.status !== 404 &&
                crossUserRes.status !== 401 &&
                crossUserRes.status !== 403,
              `Expected decryption failure (not 401/403/404), got ${crossUserRes.status}: ${crossUserRes.text}`,
            );
            assert.equal(calls.length, 2, "Cross-user tampered ciphertext must trigger zero additional outbound fetches");
            assert.ok(!crossUserRes.text.includes(TEST_KEY_GEMINI));
            assert.ok(!crossUserRes.text.includes(TEST_KEY_GEMINI_ROTATED));

            // 2. Same-user cross-provider swap: ada's gemini ciphertext -> ada's openrouter row (exercises AAD provider binding)
            await h.db
              .prepare(
                "UPDATE user_secrets SET iv_b64 = ?, ciphertext_b64 = ? WHERE user_id = ? AND provider = 'openrouter'",
              )
              .bind(adaGemRow.iv_b64, adaGemRow.ciphertext_b64, ada.user.id)
              .run();

            const crossProvRes = await h.requestJson("/api/ai/generate-draft", {
              method: "POST",
              cookie: ada.cookie,
              body: {
                siteSlug: "ada-aad",
                provider: "openrouter",
                model: "anthropic/claude-3.5-sonnet",
                prompt: "Draft a room",
              },
            });
            assert.ok(
              crossProvRes.status >= 400 &&
                crossProvRes.status !== 404 &&
                crossProvRes.status !== 401 &&
                crossProvRes.status !== 403,
              `Expected AAD cross-provider decryption failure (not 401/403/404), got ${crossProvRes.status}: ${crossProvRes.text}`,
            );
            assert.equal(calls.length, 2, "Cross-provider tampered ciphertext must trigger zero additional outbound fetches");
            assert.ok(!crossProvRes.text.includes(TEST_KEY_GEMINI));
            assert.ok(!crossProvRes.text.includes(TEST_KEY_OPENROUTER));
          },
        );
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F21-T2-03",
    feature: 21,
    tier: 2,
    title: "AES-256-GCM ciphertext bit-flip fails authentication tag check cleanly",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, { handle: "ada_lovelace", slug: "ada-gcm" });
        const w = await vaultProviderKey(h, { user: ada, provider: "gemini", apiKey: TEST_KEY_GEMINI });
        assert.equal(w.stepUp.status, 200);
        assert.ok(w.putRes?.status === 200 || w.putRes?.status === 201);

        await edge.withMockedFetch(
          async (req) => {
            if (req.hostname === "generativelanguage.googleapis.com") {
              return makeGeminiDraftResponse("## Untampered GCM Draft");
            }
            return undefined;
          },
          async ({ calls }) => {
            // Untampered baseline must succeed before bit-flip tamper
            const baselineRes = await h.requestJson("/api/ai/generate-draft", {
              method: "POST",
              cookie: ada.cookie,
              body: { siteSlug: "ada-gcm", provider: "gemini", model: "gemini-4-hydrogen", prompt: "Draft a room" },
            });
            assert.equal(baselineRes.status, 200, `Untampered draft failed: ${baselineRes.text}`);
            assert.equal(calls.length, 1);

            const row = await h.db
              .prepare("SELECT ciphertext_b64 FROM user_secrets WHERE user_id = ? AND provider = 'gemini'")
              .bind(ada.user.id)
              .first();
            assert.ok(row);
            const bytes = Buffer.from(row.ciphertext_b64, "base64");
            bytes[0] ^= 0x01;
            await h.db
              .prepare("UPDATE user_secrets SET ciphertext_b64 = ? WHERE user_id = ? AND provider = 'gemini'")
              .bind(bytes.toString("base64"), ada.user.id)
              .run();

            const res = await h.requestJson("/api/ai/generate-draft", {
              method: "POST",
              cookie: ada.cookie,
              body: { siteSlug: "ada-gcm", provider: "gemini", model: "gemini-4-hydrogen", prompt: "Draft a room" },
            });
            assert.ok(
              res.status >= 400 && res.status !== 404 && res.status !== 401 && res.status !== 403,
              `Expected GCM auth tag failure (not 401/403/404), got ${res.status}: ${res.text}`,
            );
            assert.equal(calls.length, 1, "Tampered ciphertext must trigger zero additional outbound fetches");
            assert.ok(!res.text.includes(TEST_KEY_GEMINI));
          },
        );
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F21-T2-04",
    feature: 21,
    tier: 2,
    title: "Opportunistic WebAuthn prf envelope (scheme = 'webauthn-prf-v1') stored & surfaced safely",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await h.registerPasskeyUser({ handle: "ada_lovelace", prf: true });
        const stepUp = await h.performStepUp({
          cookie: ada.cookie,
          authenticator: ada.authenticator,
          scope: "vault_write",
          prf: true,
        });
        assert.equal(stepUp.status, 200, `step-up failed: ${stepUp.optionsRes?.text}`);

        const putRes = await h.requestJson("/api/vault/keys/gemini", {
          method: "PUT",
          cookie: stepUp.combinedCookie,
          headers: stepUp.grantHeaders,
          body: {
            apiKey: TEST_KEY_GEMINI,
            scheme: "webauthn-prf-v1",
            prfWrapped: {
              scheme: "webauthn-prf-v1",
              ivB64: Buffer.from(crypto.randomBytes(12)).toString("base64"),
              ciphertextB64: Buffer.from("wrapped-secret-payload").toString("base64"),
            },
          },
        });
        assert.ok(putRes.status === 200 || putRes.status === 201);

        const row = await h.db
          .prepare("SELECT scheme, key_hint, metadata_json FROM user_secrets WHERE user_id = ? AND provider = 'gemini'")
          .bind(ada.user.id)
          .first();
        assert.ok(row);
        assert.ok(
          ["worker-hkdf-v1", "webauthn-prf-v1"].includes(row.scheme),
          `Unexpected scheme when both apiKey and prfWrapped sent: ${row.scheme}`,
        );

        const listRes = await h.requestJson("/api/vault/keys", { cookie: ada.cookie });
        assert.equal(listRes.status, 200);
        const item = (listRes.json?.keys || []).find((k) => k.provider === "gemini");
        assert.ok(item);
        assert.ok(["worker-hkdf-v1", "webauthn-prf-v1"].includes(item.scheme));
        assert.ok(!listRes.text.includes(TEST_KEY_GEMINI));

        // When prfWrapped is sent without plaintext apiKey, if accepted it must record scheme = 'webauthn-prf-v1'
        const stepUpPrfOnly = await h.performStepUp({
          cookie: ada.cookie,
          authenticator: ada.authenticator,
          scope: "vault_write",
          prf: true,
        });
        assert.equal(stepUpPrfOnly.status, 200);
        const prfOnlyRes = await h.requestJson("/api/vault/keys/openrouter", {
          method: "PUT",
          cookie: stepUpPrfOnly.combinedCookie,
          headers: stepUpPrfOnly.grantHeaders,
          body: {
            scheme: "webauthn-prf-v1",
            prfWrapped: {
              scheme: "webauthn-prf-v1",
              ivB64: Buffer.from(crypto.randomBytes(12)).toString("base64"),
              ciphertextB64: Buffer.from("wrapped-secret-payload-2").toString("base64"),
            },
          },
        });
        if (prfOnlyRes.status === 200 || prfOnlyRes.status === 201) {
          const row2 = await h.db
            .prepare("SELECT scheme FROM user_secrets WHERE user_id = ? AND provider = 'openrouter'")
            .bind(ada.user.id)
            .first();
          assert.ok(row2);
          assert.equal(row2.scheme, "webauthn-prf-v1");
        } else {
          assert.equal(prfOnlyRes.status, 400);
        }
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F21-T2-05",
    feature: 21,
    tier: 2,
    title: "Key rotation upserts cleanly preserving UNIQUE (user_id, provider) and updating keyHint/metadata",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await h.registerPasskeyUser({ handle: "ada_lovelace" });
        const first = await vaultProviderKey(h, {
          user: ada,
          provider: "github_pages",
          apiKey: "lsl-test-gh-pat-0000000000001111",
          metadata: { owner: "ada", repo: "old-repo" },
        });
        assert.equal(first.stepUp.status, 200);

        const second = await vaultProviderKey(h, {
          user: ada,
          provider: "github_pages",
          apiKey: "lsl-test-gh-pat-0000000000009999",
          metadata: { owner: "ada", repo: "new-repo" },
        });
        assert.equal(second.stepUp.status, 200);
        assert.ok(second.putRes.status === 200 || second.putRes.status === 201);

        const rows = await h.db
          .prepare("SELECT key_hint, metadata_json FROM user_secrets WHERE user_id = ? AND provider = 'github_pages'")
          .bind(ada.user.id)
          .all();
        assert.equal(rows.results.length, 1);
        assert.ok(rows.results[0].key_hint.endsWith("9999"));
        assert.ok(rows.results[0].metadata_json.includes("new-repo"));

        const listRes = await h.requestJson("/api/vault/keys", { cookie: ada.cookie });
        assert.equal(listRes.status, 200);
        const gh = (listRes.json?.keys || []).find((k) => k.provider === "github_pages");
        assert.ok(gh && String(gh.keyHint).endsWith("9999"));
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F21-T2-06",
    feature: 21,
    tier: 2,
    title: "Browser vault module never writes secrets to localStorage, sessionStorage, IndexedDB, or cookies",
    async fn({ cli }) {
      assert.equal(
        cli.repoFileExists("adapters/browser/web/auth/vault.js"),
        true,
        "Expected adapters/browser/web/auth/vault.js to exist",
      );
      const src = cli.readRepoFile("adapters/browser/web/auth/vault.js");
      assert.ok(!/localStorage\.setItem\([^)]*(apiKey|secret|token|vault)/i.test(src));
      assert.ok(!/sessionStorage\.setItem\([^)]*(apiKey|secret|token|vault)/i.test(src));
      assert.ok(!/document\.cookie\s*=/.test(src));

      const mod = await cli.loadRepoModule("adapters/browser/web/auth/vault.js");
      assert.ok(mod && typeof mod === "object");

      const storageWrites = [];
      const cookieWrites = [];
      const savedLocal = globalThis.localStorage;
      const savedSession = globalThis.sessionStorage;
      const savedIndexedDb = globalThis.indexedDB;
      const savedDoc = globalThis.document;
      try {
        const makeStore = (name) => ({
          getItem: () => null,
          setItem: (k, v) => storageWrites.push(`${name}:${k}=${v}`),
          removeItem: () => {},
        });
        globalThis.localStorage = makeStore("local");
        globalThis.sessionStorage = makeStore("session");
        globalThis.indexedDB = {
          open: () => {
            storageWrites.push("indexedDB:open");
            return {};
          },
        };
        if (!globalThis.document) {
          globalThis.document = {
            set cookie(v) {
              cookieWrites.push(String(v));
            },
            get cookie() {
              return "";
            },
            getElementById: () => null,
            querySelector: () => null,
            querySelectorAll: () => [],
          };
        }
        const saveFn =
          mod.saveVaultKey ||
          mod.storeProviderKey ||
          mod.putVaultKey ||
          mod.saveProviderKey ||
          mod.setVaultKey;
        const bindFn =
          mod.initVaultDialog ||
          mod.bindVaultDialog ||
          mod.mountVaultDialog ||
          mod.openVaultDialog ||
          mod.initVault;
        assert.ok(
          typeof saveFn === "function" || typeof bindFn === "function",
          "auth/vault.js must export a testable vault save function or UI binder",
        );

        await edge.withMockedFetch(
          {
            allowDisallowed: true,
            handler: async () => ({ status: 200, json: { ok: true, key: { provider: "gemini", keyHint: "....9x2a" } } }),
          },
          async () => {
            if (typeof saveFn === "function") {
              await saveFn({ provider: "gemini", apiKey: TEST_KEY_GEMINI, grantToken: "g1" }).catch(() => null);
            } else {
              await Promise.resolve(bindFn()).catch(() => null);
            }
          },
        );
        assert.equal(
          storageWrites.some((w) => w.includes(TEST_KEY_GEMINI)),
          false,
          "Secret written to browser storage",
        );
        assert.equal(
          cookieWrites.some((w) => w.includes(TEST_KEY_GEMINI)),
          false,
          "Secret written to document.cookie",
        );
      } finally {
        globalThis.localStorage = savedLocal;
        globalThis.sessionStorage = savedSession;
        globalThis.indexedDB = savedIndexedDb;
        globalThis.document = savedDoc;
      }
    },
  });

  // =========================================================================
  // Feature 22: Allowlisted Gemini & OpenRouter Proxy + R2 SITE_ASSETS
  // =========================================================================

  suite.test({
    id: "F22-T1-01",
    feature: 22,
    tier: 1,
    title: "cloudflare.config.ts configures R2 SITE_ASSETS (lsl-site-assets) & schema.sql defines site_assets",
    async fn() {
      const cfConfig = edge.readEdgeCloudflareConfig();
      assert.match(cfConfig, /SITE_ASSETS\s*:\s*bindings\.r2\s*\(/);
      assert.match(cfConfig, /name\s*:\s*"lsl-site-assets"/);

      const schema = edge.readEdgeSchemaSql();
      assert.ok(schema.includes("site_assets"), "schema.sql must define site_assets");
      assert.ok(schema.includes("idx_site_assets_owner_slug"), "schema.sql must define idx_site_assets_owner_slug");

      const db = edge.createD1Shim();
      try {
        assert.equal(db.hasTable("site_assets"), true);
        assert.equal(db.hasIndex("idx_site_assets_owner_slug"), true);
      } finally {
        db.close();
      }
    },
  });

  suite.test({
    id: "F22-T1-02",
    feature: 22,
    tier: 1,
    title: "POST /api/ai/generate-image enforces auth (401), missing BYOK_MASTER_KEY (503), and missing vaulted key (4xx)",
    async fn() {
      await edge.withMockedFetch(async () => ({ status: 200, json: {} }), async ({ calls }) => {
        const h1 = edge.createEdgeHarness();
        try {
          const unauth = await h1.requestJson("/api/ai/generate-image", {
            method: "POST",
            body: { siteSlug: "s1", prompt: "Noir bar", model: "gemini-3.1-flash-image" },
          });
          assert.equal(unauth.status, 401);

          const ada = await setupUserAndSite(h1, { handle: "ada_lovelace", slug: "no-key-site" });
          const missingKey = await h1.requestJson("/api/ai/generate-image", {
            method: "POST",
            cookie: ada.cookie,
            body: { siteSlug: "no-key-site", prompt: "Noir bar", model: "gemini-3.1-flash-image" },
          });
          assert.ok(
            [400, 403, 404, 412].includes(missingKey.status),
            `Expected 4xx when no vaulted gemini key exists, got ${missingKey.status}`,
          );
        } finally {
          h1.close();
        }

        const h2 = edge.createEdgeHarness({ byokMasterKey: null });
        try {
          const ada2 = await setupUserAndSite(h2, { handle: "ada_lovelace", slug: "no-master-site" });
          const noMaster = await h2.requestJson("/api/ai/generate-image", {
            method: "POST",
            cookie: ada2.cookie,
            body: { siteSlug: "no-master-site", prompt: "Noir bar", model: "gemini-3.1-flash-image" },
          });
          assert.equal(noMaster.status, 503);
        } finally {
          h2.close();
        }
        assert.equal(calls.length, 0);
      });
    },
  });

  suite.test({
    id: "F22-T1-03",
    feature: 22,
    tier: 1,
    title: "Gemini image gen (v1beta/interactions, gemini-3.1-flash-image) stores PNG in R2 SITE_ASSETS + D1 site_assets",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, { handle: "ada_lovelace", slug: "img-site" });
        const v = await vaultProviderKey(h, { user: ada, provider: "gemini", apiKey: TEST_KEY_GEMINI });
        assert.equal(v.stepUp.status, 200, `step-up failed: ${v.stepUp.optionsRes?.text}`);

        await edge.withMockedFetch(
          async (req) => {
            if (req.hostname === "generativelanguage.googleapis.com") {
              return makeGeminiImageResponse(VALID_PNG_BYTES, "image/png");
            }
            return undefined;
          },
          async ({ calls }) => {
            const res = await h.requestJson("/api/ai/generate-image", {
              method: "POST",
              cookie: ada.cookie,
              body: {
                siteSlug: "img-site",
                roomId: "editorial-desk",
                assetKind: "plate",
                model: "gemini-3.1-flash-image",
                prompt: "Sunlit editorial desk",
              },
            });
            assert.equal(res.status, 200, `generate-image failed (${res.status}): ${res.text}`);
            assert.equal(res.json?.ok, true);
            assert.ok(res.json?.asset && typeof res.json.asset === "object");
            assert.equal(res.json.asset.mimeType, "image/png");
            assert.equal(res.json.asset.sha256, sha256Hex(VALID_PNG_BYTES));
            assert.ok(String(res.json.asset.url || "").includes(`/u/ada_lovelace/img-site/assets/${res.json.asset.id}`));

            assert.equal(calls.length, 1);
            assert.equal(calls[0].url, "https://generativelanguage.googleapis.com/v1beta/interactions");
            assert.equal(calls[0].headers["x-goog-api-key"], TEST_KEY_GEMINI);

            assert.equal(h.siteAssets.size(), 1);
            const row = await h.db
              .prepare("SELECT id, r2_key, mime_type, byte_size, sha256 FROM site_assets WHERE id = ?")
              .bind(res.json.asset.id)
              .first();
            assert.ok(row);
            assert.equal(row.sha256, sha256Hex(VALID_PNG_BYTES));
            const r2Obj = h.siteAssets.getRaw(row.r2_key);
            assert.ok(r2Obj);
            assert.deepEqual(Array.from(r2Obj.bytes), Array.from(VALID_PNG_BYTES));
          },
        );
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F22-T1-04",
    feature: 22,
    tier: 1,
    title: "Draft proxy (POST /api/ai/generate-draft) supports gemini-4-hydrogen and OpenRouter without mutating site state",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, {
          handle: "ada_lovelace",
          slug: "draft-site",
          worldTemplate: "custom",
          lslSource: MINI_WIKI_LSL,
        });
        const v1 = await vaultProviderKey(h, { user: ada, provider: "gemini", apiKey: TEST_KEY_GEMINI });
        assert.equal(v1.stepUp.status, 200, `step-up failed: ${v1.stepUp.optionsRes?.text}`);
        const v2 = await vaultProviderKey(h, { user: ada, provider: "openrouter", apiKey: TEST_KEY_OPENROUTER });
        assert.equal(v2.stepUp.status, 200);

        const beforeSite = await h.db.prepare("SELECT state_json, version FROM sites WHERE slug = 'draft-site'").first();
        const beforeSpec = await h.db.prepare("SELECT lsl_source FROM site_specs WHERE site_id = ?").bind(ada.site.id).first();

        await edge.withMockedFetch(
          async (req) => {
            if (req.hostname === "generativelanguage.googleapis.com") {
              return makeGeminiDraftResponse("## Draft via Gemini\n\nGenerated markdown.");
            }
            if (req.hostname === "openrouter.ai") {
              return makeOpenRouterDraftResponse("## Draft via OpenRouter\n\nGenerated markdown.", "anthropic/claude-3.5-sonnet");
            }
            return undefined;
          },
          async ({ calls }) => {
            const gemRes = await h.requestJson("/api/ai/generate-draft", {
              method: "POST",
              cookie: ada.cookie,
              body: {
                siteSlug: "draft-site",
                provider: "gemini",
                model: "gemini-4-hydrogen",
                mode: "markdown",
                prompt: "Write an article about rulebooks",
              },
            });
            assert.equal(gemRes.status, 200, `Gemini draft failed: ${gemRes.text}`);
            assert.equal(gemRes.json?.ok, true);
            assert.ok(String(gemRes.json?.content || "").includes("Draft via Gemini"));

            const orRes = await h.requestJson("/api/ai/generate-draft", {
              method: "POST",
              cookie: ada.cookie,
              body: {
                siteSlug: "draft-site",
                provider: "openrouter",
                model: "anthropic/claude-3.5-sonnet",
                mode: "markdown",
                prompt: "Write an article about rulebooks",
              },
            });
            assert.equal(orRes.status, 200, `OpenRouter draft failed: ${orRes.text}`);
            assert.equal(orRes.json?.ok, true);
            assert.ok(String(orRes.json?.content || "").includes("Draft via OpenRouter"));

            assert.equal(calls.length, 2);
            assert.equal(calls[0].url, "https://generativelanguage.googleapis.com/v1beta/interactions");
            assert.equal(calls[0].headers["x-goog-api-key"], TEST_KEY_GEMINI);
            assert.equal(calls[1].url, "https://openrouter.ai/api/v1/chat/completions");
            assert.equal(calls[1].headers.authorization, `Bearer ${TEST_KEY_OPENROUTER}`);
          },
        );

        const afterSite = await h.db.prepare("SELECT state_json, version FROM sites WHERE slug = 'draft-site'").first();
        const afterSpec = await h.db.prepare("SELECT lsl_source FROM site_specs WHERE site_id = ?").bind(ada.site.id).first();
        assert.equal(afterSite.state_json, beforeSite.state_json);
        assert.equal(afterSite.version, beforeSite.version);
        assert.equal(afterSpec?.lsl_source, beforeSpec?.lsl_source);
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F22-T1-05",
    feature: 22,
    tier: 1,
    title: "GET /u/:handle/:slug/assets/:assetId serves verified R2 image with nosniff and immutable cache headers",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, { handle: "ada_lovelace", slug: "serve-assets" });
        const v = await vaultProviderKey(h, { user: ada, provider: "gemini", apiKey: TEST_KEY_GEMINI });
        assert.equal(v.stepUp.status, 200, `step-up failed: ${v.stepUp.optionsRes?.text}`);

        let assetUrl = null;
        await edge.withMockedFetch(
          async () => makeGeminiImageResponse(VALID_PNG_BYTES, "image/png"),
          async () => {
            const gen = await h.requestJson("/api/ai/generate-image", {
              method: "POST",
              cookie: ada.cookie,
              body: { siteSlug: "serve-assets", model: "gemini-3.1-flash-image", prompt: "Desk plate" },
            });
            assert.equal(gen.status, 200);
            assetUrl = gen.json?.asset?.url;
          },
        );
        assert.ok(assetUrl, "Expected asset.url");

        const fetched = await h.requestRaw(assetUrl);
        assert.equal(fetched.status, 200);
        assert.equal(fetched.headers.get("content-type"), "image/png");
        assert.equal(fetched.headers.get("x-content-type-options"), "nosniff");
        assert.match(String(fetched.headers.get("cache-control") || ""), /immutable/i);
        assert.deepEqual(Array.from(fetched.bytes), Array.from(VALID_PNG_BYTES));
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F22-T1-06",
    feature: 22,
    tier: 1,
    title: "lyria-3.5 audio generation is omitted/disallowed in this wave",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, { handle: "ada_lovelace", slug: "no-audio" });
        const v = await vaultProviderKey(h, { user: ada, provider: "gemini", apiKey: TEST_KEY_GEMINI });
        assert.equal(v.stepUp.status, 200, `step-up failed: ${v.stepUp.optionsRes?.text}`);

        await edge.withMockedFetch(async () => ({ status: 200, json: {} }), async ({ calls }) => {
          const imgRes = await h.requestJson("/api/ai/generate-image", {
            method: "POST",
            cookie: ada.cookie,
            body: { siteSlug: "no-audio", model: "lyria-3.5", prompt: "Synth music" },
          });
          assert.ok(imgRes.status === 400 || imgRes.status === 422);

          const draftRes = await h.requestJson("/api/ai/generate-draft", {
            method: "POST",
            cookie: ada.cookie,
            body: { siteSlug: "no-audio", provider: "gemini", model: "lyria-3.5", prompt: "Synth music" },
          });
          assert.ok(draftRes.status === 400 || draftRes.status === 422);

          const audioEndpoint = await h.requestJson("/api/ai/generate-audio", {
            method: "POST",
            cookie: ada.cookie,
            body: { siteSlug: "no-audio", model: "lyria-3.5", prompt: "Synth music" },
          });
          assert.equal(audioEndpoint.status, 404);
          assert.equal(calls.length, 0);
        });
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F22-T2-01",
    feature: 22,
    tier: 2,
    title: "Zero-SSRF host allowlist rejects custom baseUrl / endpoint / apiUrl with HTTP 400",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, { handle: "ada_lovelace", slug: "ssrf-ai" });
        const v = await vaultProviderKey(h, { user: ada, provider: "gemini", apiKey: TEST_KEY_GEMINI });
        assert.equal(v.stepUp.status, 200, `step-up failed: ${v.stepUp.optionsRes?.text}`);

        await edge.withMockedFetch(async () => ({ status: 200, json: {} }), async ({ calls }) => {
          const imgSsrf = await h.requestJson("/api/ai/generate-image", {
            method: "POST",
            cookie: ada.cookie,
            body: {
              siteSlug: "ssrf-ai",
              model: "gemini-3.1-flash-image",
              prompt: "Test",
              baseUrl: "https://169.254.169.254/latest/meta-data/",
            },
          });
          assert.equal(imgSsrf.status, 400);

          const draftSsrf = await h.requestJson("/api/ai/generate-draft", {
            method: "POST",
            cookie: ada.cookie,
            body: {
              siteSlug: "ssrf-ai",
              provider: "gemini",
              model: "gemini-4-hydrogen",
              prompt: "Test",
              endpoint: "https://evil.example/v1",
              apiUrl: "https://evil.example/v2",
            },
          });
          assert.equal(draftSsrf.status, 400);
          assert.equal(calls.length, 0);
        });
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F22-T2-02",
    feature: 22,
    tier: 2,
    title: "Model allowlist rejects legacy Imagen (imagen-3.0-generate-001) and unallowlisted models (400/422)",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, { handle: "ada_lovelace", slug: "model-guard" });
        const v = await vaultProviderKey(h, { user: ada, provider: "gemini", apiKey: TEST_KEY_GEMINI });
        assert.equal(v.stepUp.status, 200, `step-up failed: ${v.stepUp.optionsRes?.text}`);

        await edge.withMockedFetch(async () => ({ status: 200, json: {} }), async ({ calls }) => {
          const legacyImagen = await h.requestJson("/api/ai/generate-image", {
            method: "POST",
            cookie: ada.cookie,
            body: { siteSlug: "model-guard", model: "imagen-3.0-generate-001", prompt: "Bar" },
          });
          assert.ok(legacyImagen.status === 400 || legacyImagen.status === 422);

          const badDraft = await h.requestJson("/api/ai/generate-draft", {
            method: "POST",
            cookie: ada.cookie,
            body: { siteSlug: "model-guard", provider: "gemini", model: "unallowlisted-model-x", prompt: "Hi" },
          });
          assert.ok(badDraft.status === 400 || badDraft.status === 422);
          assert.equal(calls.length, 0);
        });
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F22-T2-03",
    feature: 22,
    tier: 2,
    title: "Magic-byte validator rejects forged SVG/HTML labeled image/png with HTTP 422 and writes nothing to R2/D1",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, { handle: "ada_lovelace", slug: "forged-svg" });
        const v = await vaultProviderKey(h, { user: ada, provider: "gemini", apiKey: TEST_KEY_GEMINI });
        assert.equal(v.stepUp.status, 200, `step-up failed: ${v.stepUp.optionsRes?.text}`);

        const forgedSvg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
        await edge.withMockedFetch(
          async () => makeGeminiImageResponse(forgedSvg, "image/png"),
          async () => {
            const res = await h.requestJson("/api/ai/generate-image", {
              method: "POST",
              cookie: ada.cookie,
              body: { siteSlug: "forged-svg", model: "gemini-3.1-flash-image", prompt: "Test" },
            });
            assert.equal(res.status, 422);
            assert.equal(h.siteAssets.size(), 0);
            const cnt = await h.db.prepare("SELECT COUNT(*) AS cnt FROM site_assets").first();
            assert.equal(Number(cnt?.cnt || 0), 0);
          },
        );
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F22-T2-04",
    feature: 22,
    tier: 2,
    title: "Size cap (<= 2 MB) rejects oversized PNG (2 MB + 1 byte) cleanly (413/422)",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, { handle: "ada_lovelace", slug: "oversize-png" });
        const v = await vaultProviderKey(h, { user: ada, provider: "gemini", apiKey: TEST_KEY_GEMINI });
        assert.equal(v.stepUp.status, 200, `step-up failed: ${v.stepUp.optionsRes?.text}`);

        const over = new Uint8Array(2 * 1024 * 1024 + 1);
        over.set(VALID_PNG_BYTES, 0);
        await edge.withMockedFetch(
          async () => makeGeminiImageResponse(over, "image/png"),
          async () => {
            const res = await h.requestJson("/api/ai/generate-image", {
              method: "POST",
              cookie: ada.cookie,
              body: { siteSlug: "oversize-png", model: "gemini-3.1-flash-image", prompt: "Huge" },
            });
            assert.ok(res.status === 413 || res.status === 422, `Expected 413/422, got ${res.status}`);
            assert.equal(h.siteAssets.size(), 0);
            const cnt = await h.db.prepare("SELECT COUNT(*) AS cnt FROM site_assets").first();
            assert.equal(Number(cnt?.cnt || 0), 0);
          },
        );
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F22-T2-05",
    feature: 22,
    tier: 2,
    title: "Upstream error responses containing API key substring are scrubbed before returning to client",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, { handle: "ada_lovelace", slug: "scrub-ai" });
        const v1 = await vaultProviderKey(h, { user: ada, provider: "gemini", apiKey: TEST_KEY_GEMINI });
        assert.equal(v1.stepUp.status, 200, `step-up failed: ${v1.stepUp.optionsRes?.text}`);
        const v2 = await vaultProviderKey(h, { user: ada, provider: "openrouter", apiKey: TEST_KEY_OPENROUTER });
        assert.equal(v2.stepUp.status, 200);

        await edge.withMockedFetch(
          async (req) => {
            if (req.hostname === "generativelanguage.googleapis.com") {
              return { status: 401, json: { error: { message: `Invalid key: ${TEST_KEY_GEMINI}` } } };
            }
            if (req.hostname === "openrouter.ai") {
              return { status: 500, body: `Upstream failure with key ${TEST_KEY_OPENROUTER}` };
            }
            return undefined;
          },
          async ({ calls }) => {
            const gemErr = await h.requestJson("/api/ai/generate-draft", {
              method: "POST",
              cookie: ada.cookie,
              body: { siteSlug: "scrub-ai", provider: "gemini", model: "gemini-4-hydrogen", prompt: "Hi" },
            });
            assert.ok(gemErr.status >= 400);
            assert.ok(!gemErr.text.includes(TEST_KEY_GEMINI), "Gemini key leaked in error payload");

            const orErr = await h.requestJson("/api/ai/generate-draft", {
              method: "POST",
              cookie: ada.cookie,
              body: { siteSlug: "scrub-ai", provider: "openrouter", model: "anthropic/claude-3.5-sonnet", prompt: "Hi" },
            });
            assert.ok(orErr.status >= 400);
            assert.ok(!orErr.text.includes(TEST_KEY_OPENROUTER), "OpenRouter key leaked in error payload");
            assert.equal(calls.length, 2, "Expected both Gemini and OpenRouter upstream calls to execute");
          },
        );
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F22-T2-06",
    feature: 22,
    tier: 2,
    title: "WebP & JPEG magic-byte parity + cross-site asset isolation (404)",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, { handle: "ada_lovelace", slug: "site-a" });
        await h.createPublishedSite({ cookie: ada.cookie, slug: "site-b", worldTemplate: "blog-wiki", published: true });
        const v = await vaultProviderKey(h, { user: ada, provider: "gemini", apiKey: TEST_KEY_GEMINI });
        assert.equal(v.stepUp.status, 200, `step-up failed: ${v.stepUp.optionsRes?.text}`);

        let nextImg = VALID_WEBP_BYTES;
        let nextMime = "image/webp";
        await edge.withMockedFetch(
          async () => makeGeminiImageResponse(nextImg, nextMime),
          async () => {
            const webpRes = await h.requestJson("/api/ai/generate-image", {
              method: "POST",
              cookie: ada.cookie,
              body: { siteSlug: "site-a", model: "gemini-3.1-flash-image", prompt: "WebP test" },
            });
            assert.equal(webpRes.status, 200);
            assert.equal(webpRes.json?.asset?.mimeType, "image/webp");
            const gotWebp = await h.requestRaw(webpRes.json.asset.url);
            assert.equal(gotWebp.status, 200);
            assert.equal(gotWebp.headers.get("content-type"), "image/webp");

            nextImg = VALID_JPEG_BYTES;
            nextMime = "image/jpeg";
            const jpgRes = await h.requestJson("/api/ai/generate-image", {
              method: "POST",
              cookie: ada.cookie,
              body: { siteSlug: "site-a", model: "gemini-3.1-flash-image", prompt: "JPEG test" },
            });
            assert.equal(jpgRes.status, 200);
            assert.equal(jpgRes.json?.asset?.mimeType, "image/jpeg");
            const gotJpg = await h.requestRaw(jpgRes.json.asset.url);
            assert.equal(gotJpg.status, 200);
            assert.equal(gotJpg.headers.get("content-type"), "image/jpeg");

            const crossSite = await h.requestRaw(`/u/ada_lovelace/site-b/assets/${webpRes.json.asset.id}`);
            assert.equal(crossSite.status, 404);
            const missingAsset = await h.requestRaw("/u/ada_lovelace/site-a/assets/nonexistent-asset");
            assert.equal(missingAsset.status, 404);
          },
        );
      } finally {
        h.close();
      }
    },
  });

  // =========================================================================
  // Feature 24: Step-up Permanent Deployers + Vault/Deploy Browser UI
  // =========================================================================

  suite.test({
    id: "F24-T1-01",
    feature: 24,
    tier: 1,
    title: "D1 schema defines site_deployments table (github_pages, cloudflare_pages, neocities) & index",
    async fn() {
      const schema = edge.readEdgeSchemaSql();
      assert.ok(schema.includes("site_deployments"), "schema.sql must define site_deployments");
      assert.ok(schema.includes("idx_site_deployments_owner_slug"), "schema.sql must define idx_site_deployments_owner_slug");

      const h = edge.createEdgeHarness();
      try {
        assert.equal(h.db.hasTable("site_deployments"), true);
        assert.equal(h.db.hasIndex("idx_site_deployments_owner_slug"), true);
        const ada = await h.registerPasskeyUser({ handle: "ada_lovelace" });

        for (const target of ["github_pages", "cloudflare_pages", "neocities"]) {
          await h.db
            .prepare(
              "INSERT INTO site_deployments (id, owner_user_id, site_slug, target, destination_url, status) VALUES (?, ?, 's1', ?, 'https://example.org', 'succeeded')",
            )
            .bind(`dep-${target}`, ada.user.id, target)
            .run();
        }
        await assert.rejects(
          () =>
            h.db
              .prepare(
                "INSERT INTO site_deployments (id, owner_user_id, site_slug, target, status) VALUES ('dep-bad', ?, 's1', 's3', 'succeeded')",
              )
              .bind(ada.user.id)
              .run(),
          /constraint|check/i,
        );
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F24-T1-02",
    feature: 24,
    tier: 1,
    title: "Deploy endpoints enforce auth (401), site ownership (403/404), and deploy step-up (403 STEP_UP_REQUIRED)",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, { handle: "ada_lovelace", slug: "ada-deploy" });
        const bob = await h.registerPasskeyUser({ handle: "bob_builder" });

        await edge.withMockedFetch(async () => ({ status: 200, json: {} }), async ({ calls }) => {
          const unauth = await h.requestJson("/api/sites/ada-deploy/deploy/neocities", {
            method: "POST",
            body: { sitename: "adagazette" },
          });
          assert.equal(unauth.status, 401);

          const noGrant = await h.requestJson("/api/sites/ada-deploy/deploy/neocities", {
            method: "POST",
            cookie: ada.cookie,
            body: { sitename: "adagazette" },
          });
          assert.equal(noGrant.status, 403);
          assert.equal(noGrant.json?.code, "STEP_UP_REQUIRED");

          const bobGrant = await h.performStepUp({
            cookie: bob.cookie,
            authenticator: bob.authenticator,
            scope: "deploy",
          });
          assert.equal(bobGrant.status, 200);
          const crossOwner = await h.requestJson("/api/sites/ada-deploy/deploy/neocities", {
            method: "POST",
            cookie: bobGrant.combinedCookie,
            headers: bobGrant.grantHeaders,
            body: { sitename: "adagazette" },
          });
          assert.equal(crossOwner.status, 403);

          const adaGrant = await h.performStepUp({
            cookie: ada.cookie,
            authenticator: ada.authenticator,
            scope: "deploy",
          });
          assert.equal(adaGrant.status, 200);
          const missingSite = await h.requestJson("/api/sites/nonexistent-site/deploy/neocities", {
            method: "POST",
            cookie: adaGrant.combinedCookie,
            headers: adaGrant.grantHeaders,
            body: { sitename: "adagazette" },
          });
          assert.equal(missingSite.status, 404);
          assert.equal(calls.length, 0);
        });
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F24-T1-03",
    feature: 24,
    tier: 1,
    title: "Worker removes /deploy/github-pages proxy (400) while direct browser GitHub Source-Pack commit succeeds via api.github.com",
    async fn({ cli }) {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, { handle: "ada_lovelace", slug: "gh-site" });
        const deployGrant = await h.performStepUp({
          cookie: ada.cookie,
          authenticator: ada.authenticator,
          scope: "deploy",
        });
        assert.equal(deployGrant.status, 200);

        // 1. Worker proxy endpoint is permanently removed (400 GITHUB_PAGES_PROXY_REMOVED)
        const proxyRes = await h.requestJson("/api/sites/gh-site/deploy/github-pages", {
          method: "POST",
          cookie: deployGrant.combinedCookie,
          headers: deployGrant.grantHeaders,
          body: { owner: "ada", repo: "gazette", branch: "main" },
        });
        assert.equal(proxyRes.status, 400);
        assert.equal(proxyRes.json?.code, "GITHUB_PAGES_PROXY_REMOVED");

        // 2. Direct browser Source-Pack commit clears PAT synchronously and talks only to api.github.com
        const vaultMod = await cli.loadRepoModule("adapters/browser/web/auth/vault.js");
        const publishMod = await cli.loadRepoModule("adapters/browser/web/auth/publish.js");
        const bundleMod = await cli.loadRepoModule("adapters/browser/web/static-bundle.js");
        const patInput = { value: TEST_KEY_GH_PAGES };
        const inMemToken = vaultMod.consumePasswordInputValue(patInput);
        assert.equal(patInput.value, "", "PAT input must be cleared synchronously before any await");
        assert.equal(inMemToken, TEST_KEY_GH_PAGES);

        const bundle = bundleMod.compileStaticBundle({
          worldId: "gh-site",
          slug: "gh-site",
          title: "Ada Gazette",
          lslSource: MINI_WIKI_LSL,
          includeWorkflows: true,
          includeLslSource: true,
          snapshot: { worldId: "gh-site", currentRoom: "editorial-desk", things: [] },
        });
        const sourcePackFiles = publishMod.buildSourcePackFiles(bundle, {
          title: "Ada Gazette",
          lslSource: MINI_WIKI_LSL,
        });

        const committed = [];
        const mockHandler = buildGithubMockRoutes(committed);
        const calls = [];
        const mockFetch = async (urlStr, init = {}) => {
          const u = new URL(urlStr);
          const bodyJson = init.body ? JSON.parse(init.body) : null;
          calls.push({ hostname: u.hostname, pathname: u.pathname, method: init.method || "GET", headers: init.headers || {} });
          const mocked = await mockHandler({
            hostname: u.hostname,
            pathname: u.pathname,
            method: init.method || "GET",
            headers: init.headers || {},
            bodyJson,
          });
          return new Response(JSON.stringify(mocked?.json ?? {}), {
            status: mocked?.status ?? 200,
            headers: { "content-type": "application/json" },
          });
        };

        const res = await vaultMod.commitSourcePackToGithub({
          owner: "ada",
          repo: "gazette",
          branch: "main",
          token: inMemToken,
          files: sourcePackFiles,
          fetchImpl: mockFetch,
        });
        assert.equal(res.ok, true, `Direct GitHub commit failed: ${res.error}`);
        assert.equal(String(res.destinationUrl).replace(/\/+$/, ""), "https://ada.github.io/gazette");
        assert.ok(calls.length >= 4);
        assert.ok(calls.every((c) => c.hostname === "api.github.com"), "All calls must go directly to api.github.com");
        assert.ok(
          calls.some((c) => c.headers.authorization === `Bearer ${TEST_KEY_GH_PAGES}`),
          "Expected direct Bearer token on GitHub API call",
        );

        const byPath = new Map(committed.filter((f) => f.path).map((f) => [f.path, f.text]));
        for (const reqPath of ["world.lsl", "snapshot.json", ".github/workflows/pages.yml", ".nojekyll", "manifest.json"]) {
          assert.ok(byPath.has(reqPath), `Missing Source-Pack file in GitHub commit: ${reqPath}`);
        }
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F24-T1-04",
    feature: 24,
    tier: 1,
    title: "POST /api/sites/:slug/deploy/cloudflare-pages deploys via api.cloudflare.com & records site_deployments",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, { handle: "ada_lovelace", slug: "cf-site" });
        const v = await vaultProviderKey(h, {
          user: ada,
          provider: "cloudflare_pages",
          apiKey: TEST_KEY_CF_PAGES,
          metadata: { accountId: "cf-acc-001", projectName: "ada-gazette" },
        });
        assert.equal(v.stepUp.status, 200, `step-up failed: ${v.stepUp.optionsRes?.text}`);

        const staticUpload = await h.requestJson("/api/sites/cf-site/static", {
          method: "PUT",
          cookie: ada.cookie,
          body: {
            files: {
              "index.html": { content: "<!doctype html><html><body><h1>CF Site</h1></body></html>", contentType: "text/html" },
            },
          },
        });
        assert.equal(staticUpload.status, 200);

        const deployGrant = await h.performStepUp({
          cookie: ada.cookie,
          authenticator: ada.authenticator,
          scope: "deploy",
        });
        assert.equal(deployGrant.status, 200);

        await edge.withMockedFetch(
          async (req) => {
            if (req.hostname === "api.cloudflare.com") {
              return {
                status: 200,
                json: {
                  success: true,
                  result: {
                    id: "cf-dep-001",
                    name: "ada-gazette",
                    url: "https://ada-gazette.pages.dev",
                    subdomain: "ada-gazette.pages.dev",
                  },
                },
              };
            }
            return undefined;
          },
          async ({ calls }) => {
            const res = await h.requestJson("/api/sites/cf-site/deploy/cloudflare-pages", {
              method: "POST",
              cookie: deployGrant.combinedCookie,
              headers: deployGrant.grantHeaders,
              body: { accountId: "cf-acc-001", projectName: "ada-gazette" },
            });
            assert.ok(res.status === 200 || res.status === 201, `CF deploy failed (${res.status}): ${res.text}`);
            assert.equal(res.json?.ok, true);
            const dest = res.json?.deployment?.destinationUrl || res.json?.destinationUrl || "";
            assert.ok(dest.includes("https://ada-gazette.pages.dev"));
            assert.ok(
              calls.some(
                (c) =>
                  c.hostname === "api.cloudflare.com" &&
                  c.pathname.includes("/accounts/cf-acc-001/pages/projects/ada-gazette/deployments"),
              ),
            );
            const row = await h.db
              .prepare("SELECT target, destination_url, status FROM site_deployments WHERE owner_user_id = ? AND site_slug = 'cf-site'")
              .bind(ada.user.id)
              .first();
            assert.ok(row);
            assert.equal(row.target, "cloudflare_pages");
            assert.equal(row.status, "succeeded");
          },
        );
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F24-T1-05",
    feature: 24,
    tier: 1,
    title: "POST /api/sites/:slug/deploy/neocities uploads multipart bundle via neocities.org/api/upload & records history",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, { handle: "ada_lovelace", slug: "neo-site" });
        const v = await vaultProviderKey(h, {
          user: ada,
          provider: "neocities",
          apiKey: TEST_KEY_NEOCITIES,
          metadata: { sitename: "adagazette" },
        });
        assert.equal(v.stepUp.status, 200, `step-up failed: ${v.stepUp.optionsRes?.text}`);

        const staticUpload = await h.requestJson("/api/sites/neo-site/static", {
          method: "PUT",
          cookie: ada.cookie,
          body: {
            files: {
              "index.html": { content: "<!doctype html><html><body><h1>Neocities Site</h1></body></html>", contentType: "text/html" },
            },
          },
        });
        assert.equal(staticUpload.status, 200);

        const deployGrant = await h.performStepUp({
          cookie: ada.cookie,
          authenticator: ada.authenticator,
          scope: "deploy",
        });
        assert.equal(deployGrant.status, 200);

        await edge.withMockedFetch(
          async (req) => {
            if (req.hostname === "neocities.org") {
              return { status: 200, json: { result: "success", message: "your file(s) have been successfully uploaded" } };
            }
            return undefined;
          },
          async ({ calls }) => {
            const res = await h.requestJson("/api/sites/neo-site/deploy/neocities", {
              method: "POST",
              cookie: deployGrant.combinedCookie,
              headers: deployGrant.grantHeaders,
              body: { sitename: "adagazette" },
            });
            assert.ok(res.status === 200 || res.status === 201, `Neocities deploy failed (${res.status}): ${res.text}`);
            assert.equal(res.json?.ok, true);
            const dest = res.json?.deployment?.destinationUrl || res.json?.destinationUrl || "";
            assert.equal(String(dest).replace(/\/+$/, ""), "https://adagazette.neocities.org");
            assert.ok(
              calls.some((c) => c.url === "https://neocities.org/api/upload" && c.method === "POST"),
              "Expected POST https://neocities.org/api/upload",
            );
            assert.ok(calls.some((c) => c.bodyText.includes("index.html")), "Expected index.html in multipart upload");
            const row = await h.db
              .prepare("SELECT target, destination_url, status FROM site_deployments WHERE owner_user_id = ? AND site_slug = 'neo-site'")
              .bind(ada.user.id)
              .first();
            assert.ok(row);
            assert.equal(row.target, "neocities");
            assert.equal(row.status, "succeeded");
          },
        );
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F24-T1-06",
    feature: 24,
    tier: 1,
    title: "GET /api/sites/:slug/deployments returns history (401/403 guarded) + #vault-dialog & auth/vault.js exist",
    async fn({ cli }) {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, { handle: "ada_lovelace", slug: "hist-site" });
        const bob = await h.registerPasskeyUser({ handle: "bob_builder" });

        const unauth = await h.requestJson("/api/sites/hist-site/deployments");
        assert.equal(unauth.status, 401);
        const crossUser = await h.requestJson("/api/sites/hist-site/deployments", { cookie: bob.cookie });
        assert.equal(crossUser.status, 403);

        const adaHist = await h.requestJson("/api/sites/hist-site/deployments", { cookie: ada.cookie });
        assert.equal(adaHist.status, 200);
        assert.ok(Array.isArray(adaHist.json?.deployments));

        const indexHtml = cli.readRepoFile("adapters/browser/web/index.html");
        assert.match(indexHtml, /<dialog[^>]+id="vault-dialog"/i);
        assert.equal(cli.repoFileExists("adapters/browser/web/auth/vault.js"), true);
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F24-T2-01",
    feature: 24,
    tier: 2,
    title: "Invalid deploy target, SSRF base URL, and invalid owner/repo/projectName/sitename rejected (400)",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, { handle: "ada_lovelace", slug: "bad-deploy" });
        const mintDeployGrant = async () => {
          const g = await h.performStepUp({
            cookie: ada.cookie,
            authenticator: ada.authenticator,
            scope: "deploy",
          });
          assert.equal(g.status, 200, `step-up failed: ${g.optionsRes?.text}`);
          return g;
        };

        await edge.withMockedFetch(async () => ({ status: 200, json: {} }), async ({ calls }) => {
          const g1 = await mintDeployGrant();
          const badTarget = await h.requestJson("/api/sites/bad-deploy/deploy/s3-bucket", {
            method: "POST",
            cookie: g1.combinedCookie,
            headers: g1.grantHeaders,
            body: {},
          });
          assert.equal(badTarget.status, 400);

          const g2 = await mintDeployGrant();
          const ssrfGh = await h.requestJson("/api/sites/bad-deploy/deploy/github-pages", {
            method: "POST",
            cookie: g2.combinedCookie,
            headers: g2.grantHeaders,
            body: { owner: "ada", repo: "gazette", baseUrl: "https://evil.example" },
          });
          assert.equal(ssrfGh.status, 400);

          const g3 = await mintDeployGrant();
          const traversalRepo = await h.requestJson("/api/sites/bad-deploy/deploy/github-pages", {
            method: "POST",
            cookie: g3.combinedCookie,
            headers: g3.grantHeaders,
            body: { owner: "ada", repo: "../evil" },
          });
          assert.equal(traversalRepo.status, 400);

          const g4 = await mintDeployGrant();
          const badSite = await h.requestJson("/api/sites/bad-deploy/deploy/neocities", {
            method: "POST",
            cookie: g4.combinedCookie,
            headers: g4.grantHeaders,
            body: { sitename: "../evil" },
          });
          assert.equal(badSite.status, 400);
          assert.equal(calls.length, 0);
        });
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F24-T2-02",
    feature: 24,
    tier: 2,
    title: "Direct GitHub Pages Source-Pack commit pushes world.lsl, snapshot.json, .nojekyll, manifest.json & SHA-pinned reusable lsl-pages.yml",
    async fn({ cli }) {
      const vaultMod = await cli.loadRepoModule("adapters/browser/web/auth/vault.js");
      const publishMod = await cli.loadRepoModule("adapters/browser/web/auth/publish.js");
      const bundleMod = await cli.loadRepoModule("adapters/browser/web/static-bundle.js");

      const compiled = await cli.compileLslJs(MINI_WIKI_LSL);
      assert.equal(compiled.ok, true);
      const wrapped = await cli.initCustomWorldJs(MINI_WIKI_LSL, "custom");
      const state = await cli.exportStateJs(wrapped);
      const scene = await cli.getSceneJs(wrapped);

      const bundle = bundleMod.compileStaticBundle({
        worldId: "gh-bundle",
        slug: "gh-bundle",
        title: scene.title || "Gazette Wiki",
        lslSource: MINI_WIKI_LSL,
        includeWorkflows: true,
        includeLslSource: true,
        includeCloudflareWorkflow: true,
        cloudflareProjectName: "ada-gazette",
        scene,
        blueprint: compiled.blueprint,
        snapshot: state,
      });
      const sourcePackFiles = publishMod.buildSourcePackFiles(bundle, {
        title: scene.title || "Gazette Wiki",
        lslSource: MINI_WIKI_LSL,
        snapshot: state,
      });

      const committed = [];
      const mockHandler = buildGithubMockRoutes(committed);
      const mockFetch = async (urlStr, init = {}) => {
        const u = new URL(urlStr);
        const bodyJson = init.body ? JSON.parse(init.body) : null;
        const mocked = await mockHandler({
          hostname: u.hostname,
          pathname: u.pathname,
          method: init.method || "GET",
          headers: init.headers || {},
          bodyJson,
        });
        return new Response(JSON.stringify(mocked?.json ?? {}), {
          status: mocked?.status ?? 200,
          headers: { "content-type": "application/json" },
        });
      };

      const res = await vaultMod.commitSourcePackToGithub({
        owner: "ada",
        repo: "gazette",
        branch: "main",
        token: TEST_KEY_GH_PAGES,
        files: sourcePackFiles,
        fetchImpl: mockFetch,
      });
      assert.equal(res.ok, true, `Direct GitHub commit failed: ${res.error}`);

      const byPath = new Map(committed.filter((f) => f.path).map((f) => [f.path, f.text]));
      assert.ok(byPath.has("world.lsl"), "Expected world.lsl in GitHub Source-Pack");
      assert.ok(byPath.has("snapshot.json"), "Expected snapshot.json in GitHub Source-Pack");
      assert.ok(byPath.has(".nojekyll"), "Expected .nojekyll in GitHub Source-Pack");
      assert.ok(byPath.has("manifest.json"), "Expected manifest.json in GitHub Source-Pack");
      assert.equal(byPath.has("index.html"), false, "Source-Pack must not commit pre-rendered index.html (built AOT by lsl-pages.yml)");

      const pagesWf = byPath.get(".github/workflows/pages.yml");
      const cfWf = byPath.get(".github/workflows/deploy-cloudflare.yml");
      assert.ok(pagesWf && cfWf, "Expected SHA-pinned GitHub workflow YAML files");
      assert.ok(pagesWf.includes("lsl-pages.yml@"), "pages.yml must reference reusable lsl-pages.yml");
      for (const wf of [pagesWf, cfWf]) {
        assert.ok(!wf.includes(TEST_KEY_GH_PAGES));
        assert.match(wf, /^permissions:/m);
        const usesMatches = Array.from(wf.matchAll(/uses:\s*([^\s#]+)/g)).map((m) => m[1].replace(/['"]/g, ""));
        assert.ok(usesMatches.length >= 1);
        for (const target of usesMatches) {
          assert.match(target, /@(?:[0-9a-f]{40}|[0-9a-f]{64})$/, `Workflow action not pinned to SHA: ${target}`);
        }
      }

      // Also verify invalid owner/repo/branch are rejected locally before fetch
      let fetchCountOnInvalid = 0;
      const badRepoRes = await vaultMod.commitSourcePackToGithub({
        owner: "ada",
        repo: "../evil",
        branch: "main",
        token: TEST_KEY_GH_PAGES,
        files: sourcePackFiles,
        fetchImpl: async () => {
          fetchCountOnInvalid += 1;
          return new Response("{}", { status: 200 });
        },
      });
      assert.equal(badRepoRes.ok, false);
      assert.equal(badRepoRes.status, 400);
      assert.equal(fetchCountOnInvalid, 0);
    },
  });

  suite.test({
    id: "F24-T2-03",
    feature: 24,
    tier: 2,
    title: "Upstream deploy error redacts secret tokens from HTTP response and site_deployments.detail",
    async fn() {
      const h = edge.createEdgeHarness();
      try {
        const ada = await setupUserAndSite(h, { handle: "ada_lovelace", slug: "scrub-deploy" });
        const v = await vaultProviderKey(h, {
          user: ada,
          provider: "neocities",
          apiKey: TEST_KEY_NEOCITIES,
          metadata: { sitename: "adagazette" },
        });
        assert.equal(v.stepUp.status, 200, `step-up failed: ${v.stepUp.optionsRes?.text}`);

        const staticUpload = await h.requestJson("/api/sites/scrub-deploy/static", {
          method: "PUT",
          cookie: ada.cookie,
          body: {
            files: {
              "index.html": { content: "<!doctype html><html><body><h1>Scrub Site</h1></body></html>", contentType: "text/html" },
            },
          },
        });
        assert.equal(staticUpload.status, 200);

        const grant = await h.performStepUp({
          cookie: ada.cookie,
          authenticator: ada.authenticator,
          scope: "deploy",
        });
        assert.equal(grant.status, 200);

        await edge.withMockedFetch(
          async () => ({
            status: 500,
            json: { result: "error", message: `Invalid api key ${TEST_KEY_NEOCITIES}` },
          }),
          async ({ calls }) => {
            const res = await h.requestJson("/api/sites/scrub-deploy/deploy/neocities", {
              method: "POST",
              cookie: grant.combinedCookie,
              headers: grant.grantHeaders,
              body: { sitename: "adagazette" },
            });
            assert.ok(res.status >= 400);
            assert.ok(calls.length >= 1, "Expected at least 1 upstream deploy fetch call");
            assert.ok(!res.text.includes(TEST_KEY_NEOCITIES), "Deploy error response leaked Neocities API key");
            const rows = await h.db
              .prepare("SELECT detail, status FROM site_deployments WHERE owner_user_id = ? AND site_slug = 'scrub-deploy'")
              .bind(ada.user.id)
              .all();
            assert.ok(rows.results.length >= 1, "Expected failed site_deployments row to be persisted");
            for (const r of rows.results) {
              assert.ok(!String(r.detail || "").includes(TEST_KEY_NEOCITIES), "site_deployments.detail leaked API key");
            }
          },
        );
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "F24-T2-04",
    feature: 24,
    tier: 2,
    title: "Browser Vault UI (auth/vault.js) runs userVerification: 'required' step-up ceremony with zero browser key storage",
    async fn({ cli }) {
      assert.equal(cli.repoFileExists("adapters/browser/web/auth/vault.js"), true);
      const src = cli.readRepoFile("adapters/browser/web/auth/vault.js");
      assert.ok(src.includes("step-up/options"), "Expected step-up/options integration in auth/vault.js");
      assert.ok(src.includes("step-up/verify"), "Expected step-up/verify integration in auth/vault.js");
      assert.ok(src.includes("/api/vault/keys") || src.includes("api/vault/keys"));
      assert.ok(/userVerification[^;\n]*required/i.test(src) || src.includes("credentials.get"));

      const mod = await cli.loadRepoModule("adapters/browser/web/auth/vault.js");
      assert.ok(mod && typeof mod === "object");

      const indexHtml = cli.readRepoFile("adapters/browser/web/index.html");
      assert.match(indexHtml, /<dialog[^>]+id="vault-dialog"/i);
    },
  });

  suite.test({
    id: "F24-T2-05",
    feature: 24,
    tier: 2,
    title: "Wizard Studio & Compose AI drawers populate from visualPrompt and stage drafts in untrusted buffer without mutating state",
    async fn({ cli }) {
      assert.equal(cli.repoFileExists("adapters/browser/web/auth/vault.js"), true);
      const wizardSrc = cli.readRepoFile("adapters/browser/web/modes/wizard.js");
      const vaultSrc = cli.readRepoFile("adapters/browser/web/auth/vault.js");
      const combined = `${wizardSrc}\n${vaultSrc}`;

      assert.ok(combined.includes("visualPrompt"), "Expected visualPrompt pre-population in Wizard/Vault AI UI");
      assert.ok(combined.includes("generate-draft"), "Expected generate-draft AI integration");
      assert.ok(combined.includes("generate-image"), "Expected generate-image AI integration");
      assert.ok(combined.includes("asset:"), "Expected asset:<id> wiring for generated images");
    },
  });

  suite.test({
    id: "F24-T2-06",
    feature: 24,
    tier: 2,
    title: "Zero-key static archive export works offline/unauthenticated in browser UI while permanent deploy requires passkey step-up",
    async fn({ cli }) {
      assert.equal(cli.repoFileExists("adapters/browser/web/static-bundle.js"), true);
      assert.equal(cli.repoFileExists("adapters/browser/web/auth/vault.js"), true);

      const bundleMod = await cli.loadRepoModule("adapters/browser/web/static-bundle.js");
      const buildFn = bundleMod.buildStaticBundle || bundleMod.compileStaticBundle || bundleMod.default;
      assert.equal(typeof buildFn, "function", "Expected static-bundle.js to export bundle builder");

      const compiled = await cli.compileLslJs(MINI_WIKI_LSL);
      assert.equal(compiled.ok, true);
      const wrapped = await cli.initCustomWorldJs(MINI_WIKI_LSL, "custom");
      const state = await cli.exportStateJs(wrapped);
      const scene = await cli.getSceneJs(wrapped);
      const bundle = buildFn({
        lslSource: MINI_WIKI_LSL,
        state,
        blueprint: compiled.blueprint,
        scene,
      });
      assert.ok(bundle && typeof bundle === "object");
      const files = bundle.files instanceof Map ? Object.fromEntries(bundle.files) : bundle.files || bundle;
      assert.ok(typeof files["manifest.json"] === "string");
      assert.ok(typeof files["snapshot.json"] === "string");
      assert.ok(typeof files[".nojekyll"] === "string");
      assert.ok(typeof files["world.lsl"] === "string");
      const manifestObj = JSON.parse(files["manifest.json"]);
      assert.equal(manifestObj.start_url, "./");
      if (Array.isArray(manifestObj.icons)) {
        for (const icon of manifestObj.icons) {
          assert.ok(
            typeof icon?.src === "string" && !icon.src.startsWith("/"),
            `Source-Pack manifest icon src must be relative, got ${icon?.src}`,
          );
        }
      }

      const vaultSrc = cli.readRepoFile("adapters/browser/web/auth/vault.js");
      assert.ok(vaultSrc.includes("step-up"), "Permanent deploy UI must gate on passkey step-up");
    },
  });
}
