import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { compileStaticBundle } from "../../adapters/browser/web/static-bundle.js";
import { buildTalMetalContext, renderSiteWithTalMetal } from "../../dist/js-entry.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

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

test("Edge render.js is removed, static-bundle emits Source-Pack, and canonical TAL/METAL renders web & custom overrides", () => {
  assert.equal(
    fs.existsSync(path.join(repoRoot, "adapters/edge/cloudflare/src/edge/render.js")),
    false,
    "render.js must be deleted in Phase 3A",
  );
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

  const webHomeData = buildTalMetalContext({
    title: blueprint.title,
    subtitle: blueprint.subtitle,
    intro: blueprint.intro,
    staticMode: true,
    isHome: true,
    things: state.things,
    allThings: state.things,
    routes: blueprint.routes,
  });
  const webHtml = renderSiteWithTalMetal({
    designKey: "corporate-wiki",
    templateName: "wiki-handbook",
    layoutName: webHomeData.layoutName,
    context: webHomeData.context,
  });
  assert.match(webHtml, /class="handbook-shell"/);
  assert.doesNotMatch(webHtml, /Play in Game/);
  assert.doesNotMatch(webHtml, /Open Interactive Reader App/);

  const customPageData = buildTalMetalContext({
    title: blueprint.title,
    subtitle: blueprint.subtitle,
    intro: blueprint.intro,
    staticMode: true,
    isHome: false,
    things: state.things,
    allThings: state.things,
    routes: blueprint.routes,
    record: state.things[0],
    revisions: state.revisions.overview,
  });
  const customHtml = renderSiteWithTalMetal({
    customTemplateHtml,
    layoutName: customPageData.layoutName,
    context: customPageData.context,
  });
  assert.match(customHtml, /data-custom="true"/);
  assert.match(customHtml, /<span>v2<\/span>/);
  assert.match(customHtml, /<h1[^>]*>Overview<\/h1>/);
  assert.doesNotMatch(customHtml, /tal:|metal:/);

  const sourcePack = compileStaticBundle({
    title: "Standalone Quest",
    deploySurface: "game",
    lslSource: 'Title is "Standalone Quest".\nDeploy surface is "game".\n',
    blueprint: { ...blueprint, title: "Standalone Quest", deploySurface: "game" },
    state: { ...state, deploySurface: "game" },
    includeWorkflows: true,
  });
  assert.equal(Object.hasOwn(sourcePack.files, "index.html"), false);
  assert.ok(Object.hasOwn(sourcePack.files, "world.lsl"));
  assert.ok(Object.hasOwn(sourcePack.files, "snapshot.json"));
  assert.ok(sourcePack.files[".github/workflows/pages.yml"].includes("target: 'game'"));
});

test("TAL/METAL renders versioned handbook pages for corporate-wiki deployments", () => {
  const { blueprint, state } = makeFixture();
  const homeData = buildTalMetalContext({
    title: blueprint.title,
    subtitle: blueprint.subtitle,
    intro: blueprint.intro,
    staticMode: true,
    isHome: true,
    things: state.things,
    allThings: state.things,
    routes: blueprint.routes,
  });
  const indexHtml = renderSiteWithTalMetal({
    designKey: "corporate-wiki",
    templateName: "wiki-handbook",
    layoutName: homeData.layoutName,
    context: homeData.context,
  });

  const pageData = buildTalMetalContext({
    title: blueprint.title,
    subtitle: blueprint.subtitle,
    intro: blueprint.intro,
    staticMode: false,
    showAudio: true,
    isHome: false,
    things: state.things,
    allThings: state.things,
    routes: blueprint.routes,
    record: state.things[0],
    revisions: state.revisions.overview,
  });
  const overviewHtml = renderSiteWithTalMetal({
    designKey: "corporate-wiki",
    templateName: "wiki-handbook",
    layoutName: pageData.layoutName,
    context: pageData.context,
  });

  assert.match(indexHtml, /class="handbook-shell"/);
  assert.match(overviewHtml, /<span class="version-pill">v2<\/span>/);
  assert.match(overviewHtml, /Revision History \(2\)/);
  assert.match(overviewHtml, /<details class="footer-audio-disclosure">/);
  assert.doesNotMatch(overviewHtml, /tal:|metal:/);
});
