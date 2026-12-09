import assert from "node:assert/strict";
import test from "node:test";

import { renderPublicArticleHtml, renderPublicSiteHtml } from "../../adapters/edge/cloudflare/src/edge/render.js";
import { compileStaticBundle } from "../../adapters/browser/web/static-bundle.js";
import { buildTalMetalContext, renderSiteWithTalMetal } from "../../dist/js-entry.js";

function makeFixture() {
  const blueprint = {
    title: "Northwind Engineering Handbook",
    subtitle: "Platform decisions and runbooks",
    intro: "Canonical reference handbook.",
    deploySurface: "web",
    design: "corporate-wiki",
    template: "wiki-handbook",
    routes: [
      { id: "architecture", name: "Architecture", route: "/architecture", layout: "sidebar-toc", isSection: true },
    ],
  };
  const state = {
    deploySurface: "web",
    design: "corporate-wiki",
    template: "wiki-handbook",
    subtitle: blueprint.subtitle,
    intro: blueprint.intro,
    things: [
      {
        id: "overview",
        kind: "WikiPage",
        name: "Overview",
        roomId: "architecture",
        properties: {
          slug: "overview",
          title: "Overview",
          published: true,
          body: "# Overview\n\n## Services\n\nSee [[Deployment Topology]].",
        },
      },
      {
        id: "topology",
        kind: "WikiPage",
        name: "Deployment Topology",
        roomId: "architecture",
        properties: {
          slug: "topology",
          title: "Deployment Topology",
          published: true,
          body: "# Deployment Topology\n\nRuns on Workers and static bundles.",
        },
      },
    ],
    revisions: {
      overview: [
        { version: 1, summary: "Initial draft", timestamp: "2026-12-08" },
        { version: 2, summary: "Added service links", timestamp: "2026-12-09" },
      ],
    },
  };
  return { blueprint, state };
}

test("Edge SSR deploySurface=web uses subtle footer audio disclosure and omits game/studio chrome", () => {
  const { blueprint, state } = makeFixture();
  const homeHtml = renderPublicSiteHtml({
    handle: "northwind",
    displayName: "Northwind",
    slug: "handbook",
    title: blueprint.title,
    worldTemplate: "custom",
    state,
    updatedAt: "2026-12-09",
    blueprint,
    siteVersion: 2,
  });

  assert.match(homeHtml, /Northwind Engineering Handbook/);
  assert.match(homeHtml, /class="handbook-shell"/);
  assert.match(homeHtml, /<details class="footer-audio-disclosure">/);
  assert.match(homeHtml, /id="pub-read-btn"/);
  assert.match(homeHtml, /Author Sign In/);
  assert.doesNotMatch(homeHtml, /Play in Game/);
  assert.doesNotMatch(homeHtml, /Open Interactive Reader App/);
  assert.doesNotMatch(homeHtml, /Developer &amp; Machine Endpoints/);

  const pageHtml = renderPublicArticleHtml({
    handle: "northwind",
    displayName: "Northwind",
    slug: "handbook",
    title: blueprint.title,
    worldTemplate: "custom",
    state,
    blueprint,
    record: state.things[0],
    allThings: state.things,
    revisions: state.revisions.overview,
    updatedAt: "2026-12-09",
    siteVersion: 2,
  });

  assert.match(pageHtml, /<span class="version-pill">v2<\/span>/);
  assert.match(pageHtml, /Revision History \(2\)/);
  assert.match(pageHtml, /Added service links/);
  assert.doesNotMatch(pageHtml, /Play in Game/);
});

test("Edge SSR deploySurface=game renders clean game-only launcher without browse chrome", () => {
  const { blueprint, state } = makeFixture();
  const html = renderPublicSiteHtml({
    handle: "arcade",
    displayName: "Arcade",
    slug: "quest",
    title: "Standalone Quest",
    worldTemplate: "custom",
    state: { ...state, deploySurface: "game", design: "", template: "" },
    deploySurface: "game",
    updatedAt: "2026-12-09",
    blueprint: { ...blueprint, deploySurface: "game", design: "", template: "" },
  });

  assert.match(html, /data-surface="game"/);
  assert.match(html, /Launch Game/);
  assert.match(html, /mode=adventure&amp;surface=game/);
  assert.doesNotMatch(html, /Open Interactive Reader App/);
});

test("Edge SSR supports custom user-authored HTML5 TAL/METAL template overrides", () => {
  const { blueprint, state } = makeFixture();
  const customTemplateHtml = `<!doctype html>
<html>
<head><title tal:content="page/docTitle">Custom</title></head>
<body>
  <header data-custom="true" tal:content="site/title">Mock Site</header>
  <main tal:content="structure page/bodyHtml"><p>Mock Body</p></main>
  <footer><span tal:content="page/versionLabel">v0</span></footer>
</body>
</html>`;

  const html = renderPublicArticleHtml({
    handle: "northwind",
    displayName: "Northwind",
    slug: "handbook",
    title: blueprint.title,
    worldTemplate: "custom",
    state,
    blueprint,
    customTemplateHtml,
    record: state.things[0],
    allThings: state.things,
    revisions: state.revisions.overview,
    updatedAt: "2026-12-09",
  });

  assert.match(html, /data-custom="true"/);
  assert.match(html, /<span>v2<\/span>/);
  assert.match(html, /<h1[^>]*>Overview<\/h1>/);
  assert.doesNotMatch(html, /tal:|metal:/);
});

test("compileStaticBundle emits versioned TAL/METAL handbook pages for corporate-wiki deployments", () => {
  const { blueprint, state } = makeFixture();
  const res = compileStaticBundle({
    title: blueprint.title,
    subtitle: blueprint.subtitle,
    intro: blueprint.intro,
    deploySurface: "web",
    design: "corporate-wiki",
    template: "wiki-handbook",
    blueprint,
    state,
    buildTalMetalContext,
    renderSiteWithTalMetal,
    scene: {
      title: blueprint.title,
      deploySurface: "web",
      design: "corporate-wiki",
      template: "wiki-handbook",
      allThings: state.things,
    },
  });

  const indexHtml = res.files["index.html"];
  const overviewHtml = res.files["p/overview.html"];
  assert.ok(indexHtml, "index.html must be generated");
  assert.ok(overviewHtml, "p/overview.html must be generated");
  assert.match(indexHtml, /class="handbook-shell"/);
  assert.match(overviewHtml, /<span class="version-pill">v2<\/span>/);
  assert.match(overviewHtml, /Revision History \(2\)/);
  assert.match(overviewHtml, /<details class="footer-audio-disclosure">/);
  assert.doesNotMatch(overviewHtml, /tal:|metal:/);
});
