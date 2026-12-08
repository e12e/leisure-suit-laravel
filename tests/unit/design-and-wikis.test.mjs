import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  isWikiOrVintageDesign,
  resolveDesignKey,
  worldAllowsAnonymousWrite,
  renderWikiDesignHomeHtml,
  renderWikiDesignPageHtml,
} from "../../adapters/edge/cloudflare/src/edge/render-wiki-design.js";
import {
  resolveStandardWebPreset,
  resolveStandardWebCss,
  checkBrandContrast,
  evaluateClientSiteReadiness,
  buildStandardWebPreviewHtml,
  renderStandardWebHomeHtml,
} from "../../adapters/edge/cloudflare/src/edge/render-standard-web.js";
import { compileStaticBundle } from "../../adapters/browser/web/static-bundle.js";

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

test("resolveDesignKey and isWikiOrVintageDesign handle all 9 presets and legacy aliases", () => {
  for (const k of ["wikipedia", "dokuwiki", "c2wiki", "vintage-web-1996", "vintage-crt"]) {
    assert.equal(resolveDesignKey(k), k);
    assert.equal(isWikiOrVintageDesign(k), true);
  }
  assert.equal(resolveDesignKey("Wikipedia"), "wikipedia");
  assert.equal(resolveDesignKey("clean-business"), "swiss-business");
  assert.equal(resolveDesignKey("editorial"), "classic-editorial");
  for (const bk of ["swiss-business", "classic-editorial", "warm-craft", "minimal-studio"]) {
    assert.equal(resolveDesignKey(bk), bk);
    assert.equal(isWikiOrVintageDesign(bk), false);
  }
  assert.equal(resolveDesignKey("unknown-design"), "");
  assert.equal(isWikiOrVintageDesign("unknown-design"), false);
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

test("renderWikiDesignHomeHtml and renderWikiDesignPageHtml render all 5 wiki & vintage layouts cleanly", () => {
  const { rooms, pages, revisions } = makeSampleWikiData();
  const baseOpts = {
    title: "Field Notes Wiki",
    subtitle: "Portable Hypertext Archive",
    intro: "Engineering architecture notes.",
    baseSitePath: "/u/ada/field-notes",
    pages,
    rooms,
    page: pages[0],
    revisions,
    allowAnonymousWrite: true,
    updatedAt: "2026-12-08T12:00:00Z",
  };

  // 1. wikipedia
  const wpHtml = renderWikiDesignPageHtml({ ...baseOpts, design: "wikipedia" });
  assert.ok(wpHtml.includes("wp-sidebar-drawer"));
  assert.ok(wpHtml.includes("wp-toc"));
  assert.ok(wpHtml.includes("wp-tabs"));
  assert.ok(wpHtml.includes("wp-infobox"));
  assert.ok(wpHtml.includes("Ada Lovelace"));
  assert.ok(wpHtml.includes("Read"));
  assert.ok(wpHtml.includes("Edit"));
  assert.ok(wpHtml.includes("History (2)"));
  assert.ok(wpHtml.includes('href="/u/ada/field-notes/p/architecture-notes"'));
  assert.ok(wpHtml.includes("wikilink-missing"));
  assert.equal(wpHtml.includes("Secret Unpublished Note"), false);

  // 2. dokuwiki
  const dwHtml = renderWikiDesignPageHtml({ ...baseOpts, design: "dokuwiki" });
  assert.ok(dwHtml.includes("dw-breadcrumbs"));
  assert.ok(dwHtml.includes("dw-sidebar"));
  assert.ok(dwHtml.includes("dw-toc"));
  assert.ok(dwHtml.includes("?do=diff&amp;rev="));
  assert.ok(dwHtml.includes("Home Section"));

  // 3. c2wiki
  const c2Html = renderWikiDesignPageHtml({ ...baseOpts, design: "c2wiki" });
  assert.ok(c2Html.includes("c2-title"));
  assert.ok(c2Html.includes('href="#backlinks"'));
  assert.ok(c2Html.includes("<hr />"));
  assert.ok(c2Html.includes("EditText"));
  assert.ok(c2Html.includes("RecentChanges"));

  // 4. vintage-web-1996
  const v96Html = renderWikiDesignHomeHtml({ ...baseOpts, design: "vintage-web-1996" });
  assert.ok(v96Html.includes("v96-browser"));
  assert.ok(v96Html.includes("v96-layout-table"));
  assert.ok(v96Html.includes("Netscape"));
  assert.ok(v96Html.includes("#0000ee"));

  // 5. vintage-crt (Thinking Machines Page 10 green-phosphor split-pane)
  const crtHtml = renderWikiDesignPageHtml({ ...baseOpts, design: "vintage-crt" });
  assert.ok(crtHtml.includes("#33ff66"));
  assert.ok(crtHtml.includes("#051107"));
  assert.ok(crtHtml.includes("crt-doc-pane"));
  assert.ok(crtHtml.includes("crt-index-pane"));
  assert.ok(crtHtml.includes("Whole-Document List"));
  for (const btn of ["Top", "+Page", "-Page", "+Half", "-Half", "Search"]) {
    assert.ok(crtHtml.includes(`>${btn}<`), `Missing CRT button: ${btn}`);
  }
});

test("Client Website Studio presets, WCAG AA contrast check, readiness evaluator, and zero-script srcdoc preview", () => {
  assert.equal(resolveStandardWebPreset("clean-business"), "swiss-business");
  assert.equal(resolveStandardWebPreset("editorial"), "classic-editorial");
  assert.equal(resolveStandardWebPreset("warm-craft"), "warm-craft");
  assert.equal(resolveStandardWebPreset("minimal-studio"), "minimal-studio");

  for (const p of ["swiss-business", "classic-editorial", "warm-craft", "minimal-studio"]) {
    const css = resolveStandardWebCss(p);
    assert.ok(css.includes(".proof-grid"));
    assert.ok(css.includes(".faq-list"));
    assert.ok(css.includes(".contact-band"));
    assert.ok(css.includes(".footer-grid"));
  }

  // Contrast checks
  const good = checkBrandContrast("#1d4ed8", "#ffffff");
  assert.equal(good.valid, true);
  assert.equal(good.aaNormal, true);
  assert.ok(good.ratio >= 4.5);

  const poor = checkBrandContrast("#94a3b8", "#ffffff");
  assert.equal(poor.valid, true);
  assert.equal(poor.aaNormal, false);
  assert.ok(poor.warning.includes("WCAG AA 4.5:1"));

  const badHex = checkBrandContrast("not-a-hex");
  assert.equal(badHex.valid, false);

  // Readiness evaluator
  const readinessOk = evaluateClientSiteReadiness({
    title: "Northwind Studio",
    subtitle: "Web Engineering",
    pages: [{ id: "home", properties: { title: "Home", slug: "home", published: true } }],
    services: [{ id: "svc1", properties: { title: "Design", published: true } }],
    contactEmail: "hello@northwind.example",
    brandAccent: "#1d4ed8",
    heroImageUrl: "./assets/starters/studio-desk.webp",
  });
  assert.equal(readinessOk.ready, true);
  assert.equal(readinessOk.warnings.length, 0);

  const readinessWarn = evaluateClientSiteReadiness({
    title: "Northwind Studio",
    pages: [{ id: "home", properties: { title: "Home", slug: "home", published: true } }],
    brandAccent: "#cccccc",
  });
  assert.equal(readinessWarn.ready, true);
  assert.ok(readinessWarn.warnings.some((w) => w.includes("WCAG AA")));

  // Structured Proof / FAQ / Contact / Footer + srcdoc preview
  const pages = [
    {
      id: "home-page",
      kind: "page",
      properties: { title: "Home", slug: "home", body: "Welcome.", published: true },
    },
    {
      id: "about-page",
      kind: "page",
      properties: { title: "About", slug: "about", body: "About us.", published: true },
    },
  ];
  const services = [
    {
      id: "svc1",
      kind: "service",
      properties: { title: "Design", summary: "Fast sites.", "price-note": "$2,400", published: true },
    },
    {
      id: "proof1",
      kind: "proof",
      properties: { quote: "Shipped on time.", author: "Maya Lin", role: "Founder", published: true },
    },
    {
      id: "faq1",
      kind: "faq",
      properties: { question: "How long?", answer: "Three weeks.", published: true },
    },
    {
      id: "contact1",
      kind: "contactinfo",
      properties: {
        email: "hello@northwind.example",
        hours: "Mon-Fri 9:00-17:00",
        location: "Portland, OR",
        published: true,
      },
    },
  ];
  const homeHtml = renderStandardWebHomeHtml({
    title: "Northwind Studio",
    pages,
    services,
    themePreset: "warm-craft",
  });
  assert.ok(homeHtml.includes("Shipped on time."));
  assert.ok(homeHtml.includes("Maya Lin, Founder"));
  assert.ok(homeHtml.includes("How long?"));
  assert.ok(homeHtml.includes("Three weeks."));
  assert.ok(homeHtml.includes("Mon-Fri 9:00-17:00"));
  assert.ok(homeHtml.includes("Portland, OR"));
  assert.ok(homeHtml.includes("mailto:hello@northwind.example"));

  const previewHtml = buildStandardWebPreviewHtml({
    title: "Northwind Studio",
    pages,
    services,
    themePreset: "swiss-business",
  });
  assert.equal(/<script\b/i.test(previewHtml), false, "Preview srcdoc must be zero-script");
  assert.ok(previewHtml.includes("Northwind Studio"));
  const subPreview = buildStandardWebPreviewHtml({
    title: "Northwind Studio",
    pages,
    pageSlug: "about",
  });
  assert.ok(subPreview.includes("About us."));
});

test("static-bundle emits white-label bundles for all 5 wiki/vintage presets", () => {
  const { pages } = makeSampleWikiData();
  for (const design of ["wikipedia", "dokuwiki", "c2wiki", "vintage-web-1996", "vintage-crt"]) {
    const out = compileStaticBundle({
      title: "Field Notes Wiki",
      subtitle: "Engineering Notes",
      design,
      whiteLabel: true,
      scene: { title: "Field Notes Wiki", allThings: pages },
      snapshot: { title: "Field Notes Wiki", things: pages },
    });
    assert.ok(Object.hasOwn(out.files, "index.html"));
    assert.ok(Object.hasOwn(out.files, "p/welcome.html"));
    assert.ok(Object.hasOwn(out.files, "p/architecture-notes.html"));
    assert.equal(Object.hasOwn(out.files, "world.lsl"), false, `${design} whiteLabel must omit world.lsl`);
    assert.equal(Object.hasOwn(out.files, "snapshot.json"), false, `${design} whiteLabel must omit snapshot.json`);
    assert.equal(/\bSTATIC\b/.test(out.files["assets/pwa-icon.svg"]), false);
    assert.equal(out.files["index.html"].includes("Leisure Suit Laravel"), false);
  }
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
