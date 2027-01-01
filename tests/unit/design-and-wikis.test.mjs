import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { worldAllowsAnonymousWrite } from "../../adapters/edge/cloudflare/src/edge/sites.js";
import { compileStaticBundle } from "../../adapters/browser/web/static-bundle.js";
import { buildTalMetalContext, renderSiteWithTalMetal } from "../../dist/js-entry.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

function makeSampleWikiData() {
  const rooms = [
    { id: "home-section", name: "Home Section", route: "/wiki", locked: false },
    { id: "notes-section", name: "Notes Section", route: "/notes", locked: false },
  ];
  const pages = [
    {
      id: "welcome-page",
      kind: "wikipage",
      name: "Welcome Page",
      roomId: "home-section",
      isContent: true,
      properties: {
        title: "Welcome",
        slug: "welcome",
        author: "Ada Lovelace",
        topic: "Architecture",
        body: "## Field Notes\n\nRead [[architecture-notes|Architecture Notes]] or draft [[missing-roadmap]].",
        published: true,
      },
    },
    {
      id: "architecture-notes",
      kind: "wikipage",
      name: "Architecture Notes",
      roomId: "notes-section",
      isContent: true,
      properties: {
        title: "Architecture Notes",
        slug: "architecture-notes",
        maintainer: "Grace Hopper",
        body: "## Design\n\nBack to [[welcome|Welcome]].",
        published: true,
      },
    },
    {
      id: "hidden-draft",
      kind: "wikipage",
      name: "Hidden Draft",
      roomId: "notes-section",
      isContent: true,
      properties: {
        title: "Secret Unpublished Note",
        slug: "hidden-draft",
        body: "Should not appear.",
        published: false,
      },
    },
  ];
  const revisions = [
    { version: 1, timestamp: "2026-12-08T10:00:00Z" },
    { version: 2, timestamp: "2026-12-08T12:00:00Z" },
  ];
  return { rooms, pages, revisions };
}

test("Edge V8 SSR wiki/standard-web modules are removed cleanly", () => {
  assert.equal(
    fs.existsSync(path.join(repoRoot, "adapters/edge/cloudflare/src/edge/render-wiki-design.js")),
    false,
    "render-wiki-design.js must be deleted in Phase 3A",
  );
  assert.equal(
    fs.existsSync(path.join(repoRoot, "adapters/edge/cloudflare/src/edge/render-standard-web.js")),
    false,
    "render-standard-web.js must be deleted in Phase 3A",
  );
});

test("worldAllowsAnonymousWrite detects anonymous write policies generically from rules and allowPolicies", () => {
  // Open wiki rules without before/check 401 guard
  const openWikiSpec = {
    worldId: "custom-open-wiki",
    createKinds: [{ kind: "wikipage", isContent: true }],
    rules: [
      {
        id: "r1",
        phase: "carry-out",
        verb: "create",
        targetSpec: ["kind", "wikipage"],
        condition: null,
        effect: ["create", "wikipage"],
      },
      {
        id: "r2",
        phase: "carry-out",
        verb: "update",
        targetSpec: ["kind", "wikipage"],
        condition: null,
        effect: ["record-revision"],
      },
    ],
  };
  assert.equal(worldAllowsAnonymousWrite(openWikiSpec), true);

  // Auth-gated spec with before refuse 401 when flag-not authenticated
  const gatedSpec = {
    worldId: "custom-gated-wiki",
    createKinds: [{ kind: "wikipage", isContent: true }],
    rules: [
      {
        id: "r0",
        phase: "before",
        verb: "create",
        targetSpec: ["kind", "wikipage"],
        condition: ["flag-not", "authenticated"],
        effect: ["refuse", 401, "Auth required."],
      },
      {
        id: "r1",
        phase: "before",
        verb: "update",
        targetSpec: ["kind", "wikipage"],
        condition: ["flag-not", "authenticated"],
        effect: ["refuse", 401, "Auth required."],
      },
      {
        id: "r2",
        phase: "carry-out",
        verb: "create",
        targetSpec: ["kind", "wikipage"],
        condition: null,
        effect: ["create", "wikipage"],
      },
    ],
  };
  assert.equal(worldAllowsAnonymousWrite(gatedSpec), false);

  // Mixed spec: Post is gated, WikiPage is open for anonymous create/update
  const mixedSpec = {
    createKinds: [
      { kind: "post", isContent: true },
      { kind: "wikipage", isContent: true },
    ],
    rules: [
      {
        id: "r-post-guard",
        phase: "before",
        verb: "create",
        targetSpec: ["kind", "post"],
        condition: ["flag-not", "authenticated"],
        effect: ["refuse", 401, "Auth required for Post."],
      },
      {
        id: "r-post-create",
        phase: "carry-out",
        verb: "create",
        targetSpec: ["kind", "post"],
        condition: null,
        effect: ["create", "post"],
      },
      {
        id: "r-wiki-create",
        phase: "carry-out",
        verb: "create",
        targetSpec: ["kind", "wikipage"],
        condition: null,
        effect: ["create", "wikipage"],
      },
    ],
  };
  assert.equal(worldAllowsAnonymousWrite(mixedSpec), true);

  // Empty/read-only spec
  assert.equal(worldAllowsAnonymousWrite({ rules: [] }), false);
  assert.equal(worldAllowsAnonymousWrite(null), false);

  // LSL source fallback
  assert.equal(
    worldAllowsAnonymousWrite({
      lslSource: 'Include "wiki".\nAllow anyone to create and update WikiPage.\n',
    }),
    true,
  );
});

test("TAL/METAL renders zero-script white-label wiki/page templates cleanly", () => {
  const { rooms, pages, revisions } = makeSampleWikiData();
  const publicPages = pages.filter((p) => p.properties.published !== false);
  const homeCtx = buildTalMetalContext({
    title: "Field Notes Wiki",
    subtitle: "Engineering Notes",
    staticMode: true,
    isHome: true,
    things: publicPages,
    allThings: publicPages,
    routes: rooms,
  });
  const homeHtml = renderSiteWithTalMetal({
    designKey: "corporate-wiki",
    templateName: "wiki-handbook",
    layoutName: homeCtx.layoutName,
    context: homeCtx.context,
  });
  assert.equal(/<script\b/i.test(homeHtml), false, "TAL/METAL static output must be zero-script");
  assert.equal(homeHtml.includes("Leisure Suit Laravel"), false);
  assert.equal(homeHtml.includes("Secret Unpublished Note"), false);

  const pageCtx = buildTalMetalContext({
    title: "Field Notes Wiki",
    subtitle: "Engineering Notes",
    staticMode: true,
    isHome: false,
    things: publicPages,
    allThings: publicPages,
    routes: rooms,
    record: publicPages[0],
    revisions,
  });
  const pageHtml = renderSiteWithTalMetal({
    designKey: "corporate-wiki",
    templateName: "wiki-handbook",
    layoutName: pageCtx.layoutName,
    context: pageCtx.context,
  });
  assert.ok(pageHtml.includes("Welcome"));
  assert.ok(pageHtml.includes("./architecture-notes.html"));
});

test("static-bundle emits publicOnly Source-Pack omitting world.lsl and unpublished drafts", () => {
  const { pages } = makeSampleWikiData();
  const out = compileStaticBundle({
    title: "Field Notes Wiki",
    subtitle: "Engineering Notes",
    publicOnly: true,
    scene: { title: "Field Notes Wiki", allThings: pages },
    snapshot: { title: "Field Notes Wiki", things: pages },
  });
  assert.ok(Object.hasOwn(out.files, "manifest.json"));
  assert.ok(Object.hasOwn(out.files, "snapshot.json"));
  assert.equal(Object.hasOwn(out.files, "world.lsl"), false, "publicOnly must omit world.lsl");
  assert.equal(Object.hasOwn(out.files, "index.html"), false, "Source-Pack must not emit index.html");
  assert.equal(out.files["snapshot.json"].includes("Secret Unpublished Note"), false);
});

test("Magpie Anti-Slop CSS cleanup removes indigo dark neutrals, 4px cyan stripes, and noir radial-gradient blobs", () => {
  const tokensCss = fs.readFileSync(path.join(repoRoot, "adapters/browser/web/styles/tokens.css"), "utf8");
  const modesCss = fs.readFileSync(path.join(repoRoot, "adapters/browser/web/styles/modes.css"), "utf8");

  for (const oldHex of ["#0b0c15", "#151828", "#1e2238", "#0e101c"]) {
    assert.equal(tokensCss.includes(oldHex), false, `tokens.css still contains ${oldHex}`);
  }
  for (const newHex of ["#111214", "#18191c", "#202226", "#0d0e11", "#fafafa", "#1d4ed8", "#60a5fa"]) {
    assert.ok(tokensCss.includes(newHex), `tokens.css missing ${newHex}`);
  }
  assert.equal(tokensCss.includes("radial-gradient"), false, "tokens.css must not contain radial-gradient blobs");
  assert.equal(
    /\.record-card\s*\{[^}]*border-inline-start:\s*4px\s+solid\s+var\(--accent-cyan\)/.test(modesCss),
    false,
    "modes.css .record-card must not have 4px cyan left border stripe",
  );
});

test("curated WebP starter photos exist, are <= 120 KB, and have valid WEBP headers", () => {
  for (const name of ["studio-desk.webp", "editorial-table.webp", "craft-workshop.webp", "minimal-office.webp"]) {
    const filePath = path.join(repoRoot, "adapters/browser/web/assets/starters", name);
    assert.equal(fs.existsSync(filePath), true, `Missing starter image: ${name}`);
    const bytes = fs.readFileSync(filePath);
    assert.ok(bytes.byteLength > 1024 && bytes.byteLength <= 120 * 1024, `${name} size out of bounds: ${bytes.byteLength}`);
    assert.equal(bytes.subarray(0, 4).toString("ascii"), "RIFF", `${name} missing RIFF header`);
    assert.equal(bytes.subarray(8, 12).toString("ascii"), "WEBP", `${name} missing WEBP signature`);
  }
});
