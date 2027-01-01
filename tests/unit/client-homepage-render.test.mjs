import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildStaticBundle } from "../../adapters/browser/web/static-bundle.js";
import { buildTalMetalContext, renderSiteWithTalMetal } from "../../dist/js-entry.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

const FORBIDDEN_LEAKAGE_PATTERNS = [
  /Leisure Suit Laravel/i,
  /\bLSL\b/,
  /\bMCP\b/,
  /Play in Game/i,
  /Open Interactive Reader App/i,
  /Published Records/i,
  /Developer &(?:amp;)? Machine Endpoints/i,
  /Sponsor Hosting/i,
  /lsl:\/\//i,
];

const HTML_ABS_RE = /(?:src|href|action|poster)\s*=\s*["']\/(?!\/)[^"']*["']/i;
const CSS_ABS_RE =
  /url\(\s*["']?\/(?!\/)[^)"'\s]*["']?\s*\)|@import\s+(?:url\s*\(\s*)?["']\/(?!\/)[^"']*["']/i;

function makeClientWorldData() {
  const pages = [
    {
      id: "about-page",
      kind: "page",
      name: "About Page",
      isContent: true,
      roomId: "about",
      properties: {
        title: "About",
        slug: "about",
        "nav-label": "About",
        "nav-order": 3,
        summary: "Meet the independent design and engineering practice.",
        body: "## Independent Practice\n\nFounded in 2021. See [[services|Services]] or [[contact|Contact]].",
        published: true,
      },
    },
    {
      id: "home-page",
      kind: "page",
      name: "Home Page",
      isContent: true,
      roomId: "home",
      properties: {
        title: "Northwind Studio",
        slug: "home",
        "nav-label": "Home",
        "nav-order": 1,
        summary: "Fast, accessible websites for small teams.",
        body: "## Built for the Open Web\n\nExplore [[services|Services]] and [[about|About]].",
        published: true,
      },
    },
    {
      id: "contact-page",
      kind: "page",
      name: "Contact Page",
      isContent: true,
      roomId: "about",
      properties: {
        title: "Contact",
        slug: "contact",
        "nav-label": "Contact",
        "nav-order": 4,
        summary: "Start a conversation about your next site.",
        body: "## Get in Touch\n\nEmail [hello@northwind.example](mailto:hello@northwind.example).",
        published: true,
      },
    },
    {
      id: "services-overview",
      kind: "page",
      name: "Services Overview",
      isContent: true,
      roomId: "services",
      properties: {
        title: "Services",
        slug: "services",
        "nav-label": "Services",
        "nav-order": 2,
        summary: "Fixed-scope design, audits, and support.",
        body: "## Studio Services\n\nClear scope and milestones. Reach out on [[contact|Contact]].",
        published: true,
      },
    },
    {
      id: "internal-draft",
      kind: "page",
      name: "Internal Draft",
      isContent: true,
      roomId: "about",
      properties: {
        title: "Unpublished Pricing Notes",
        slug: "internal-draft",
        "nav-label": "Secret",
        "nav-order": 99,
        summary: "Should not appear publicly.",
        body: "Private draft content.",
        published: false,
      },
    },
  ];

  const services = [
    {
      id: "website-design",
      kind: "service",
      name: "Website Design",
      roomId: "home",
      properties: {
        title: "Website Design",
        slug: "website-design",
        summary: "Responsive marketing sites built for speed and accessibility.",
        "price-note": "From $2,400",
        link: "https://example.org/services/design",
        published: true,
      },
    },
    {
      id: "performance-audit",
      kind: "service",
      name: "Performance Audit",
      roomId: "services",
      properties: {
        title: "Performance Audit",
        slug: "performance-audit",
        summary: "Core Web Vitals and accessibility tune-up.",
        "price-note": "$850 flat",
        link: "https://example.org/services/audit",
        published: true,
      },
    },
    {
      id: "hidden-service",
      kind: "service",
      name: "Hidden Service",
      roomId: "services",
      properties: {
        title: "Unpublished Service",
        slug: "hidden-service",
        summary: "Must not leak.",
        "price-note": "$999",
        link: "https://example.org/hidden",
        published: false,
      },
    },
  ];

  const sitePass = {
    id: "site-pass",
    kind: "thing",
    name: "Site Pass",
    roomId: "home",
    description: "Demo pass for local editing.",
    properties: {},
  };

  return { pages, services, sitePass };
}

function assertNoLeakage(text, label) {
  for (const re of FORBIDDEN_LEAKAGE_PATTERNS) {
    assert.equal(re.test(text), false, `${label} leaked forbidden pattern ${re}`);
  }
  assert.equal(/@[a-z0-9_]+\/[a-z0-9-]+/i.test(text), false, `${label} leaked @handle/slug`);
}

test("Edge V8 SSR standard-web module is removed cleanly (AOT build-app + TAL/METAL handle rendering)", () => {
  assert.equal(
    fs.existsSync(path.join(repoRoot, "adapters/edge/cloudflare/src/edge/render-standard-web.js")),
    false,
    "render-standard-web.js must be deleted in Phase 3A",
  );
  const { pages, services } = makeClientWorldData();
  const publicPages = pages.filter((p) => p.properties.published !== false);
  const homeCtx = buildTalMetalContext({
    title: "Northwind Studio",
    subtitle: "Independent Design & Web Engineering",
    intro: "We design fast, accessible websites and digital products for small teams.",
    staticMode: true,
    isHome: true,
    things: [...publicPages, ...services.filter((s) => s.properties.published !== false)],
    allThings: [...publicPages, ...services.filter((s) => s.properties.published !== false)],
    record: publicPages[1],
  });
  const homeHtml = renderSiteWithTalMetal({
    designKey: "corporate-page",
    layoutName: homeCtx.layoutName,
    context: homeCtx.context,
  });
  assertNoLeakage(homeHtml, "TAL/METAL standard-web index.html");
  assert.ok(homeHtml.includes("Northwind Studio"));
  assert.ok(homeHtml.includes("Website Design"));
  assert.equal(homeHtml.includes("Unpublished Pricing Notes"), false);
  assert.equal(homeHtml.includes("Unpublished Service"), false);
});

test("AOT build-app --target web on examples/client-homepage.lsl emits white-label relative HTML, sitemap.xml, feed.xml, robots.txt, and zero JS", { skip: process.env.LSL_CI_NODE_ONLY === "1" }, () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "lsl-client-aot-"));
  try {
    const useNodeLauncher = process.platform === "win32";
    execFileSync(
      useNodeLauncher ? process.execPath : "sh",
      [
        path.join(repoRoot, useNodeLauncher ? "scripts/run-racket.mjs" : "scripts/run-racket.sh"),
        "racket",
        path.join(repoRoot, "scripts/build-app.rkt"),
        "--world",
        path.join(repoRoot, "examples/client-homepage.lsl"),
        "--target",
        "web",
        "--base-url",
        "https://northwind.example",
        "--out",
        outDir,
      ],
      { cwd: repoRoot, encoding: "utf8" },
    );

    for (const expected of [
      "index.html",
      "p/home.html",
      "p/website-design.html",
      "robots.txt",
      "sitemap.xml",
      "feed.xml",
      "assets/favicon.svg",
    ]) {
      assert.ok(fs.existsSync(path.join(outDir, expected)), `Missing AOT file: ${expected}`);
    }
    assert.ok(fs.readFileSync(path.join(outDir, "robots.txt"), "utf8").includes("https://northwind.example/sitemap.xml"));
    assert.ok(fs.readFileSync(path.join(outDir, "sitemap.xml"), "utf8").includes("https://northwind.example/index.html"));
    for (const rel of ["index.html", "p/home.html", "p/website-design.html"]) {
      const html = fs.readFileSync(path.join(outDir, rel), "utf8");
      assertNoLeakage(html, rel);
      assert.equal(HTML_ABS_RE.test(html), false, `${rel} must use strictly relative URLs`);
      assert.equal(CSS_ABS_RE.test(html), false, `${rel} CSS must use strictly relative URLs`);
      assert.equal(/<script\b/i.test(html), false, `${rel} must be zero-script`);
    }
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test("buildStaticBundle emits Source-Pack (manifest.json, .nojekyll, snapshot.json, world.lsl) and filters unpublished drafts when publicOnly:true", () => {
  const { pages, services, sitePass } = makeClientWorldData();
  const allThings = [...pages, ...services, sitePass];

  const pubOut = buildStaticBundle({
    title: "Northwind Studio",
    publicOnly: true,
    scene: { title: "Northwind Studio", allThings },
    snapshot: { title: "Northwind Studio", things: allThings },
  });
  assert.ok(Object.hasOwn(pubOut.files, "manifest.json"));
  assert.ok(Object.hasOwn(pubOut.files, ".nojekyll"));
  assert.ok(Object.hasOwn(pubOut.files, "snapshot.json"));
  assert.equal(Object.hasOwn(pubOut.files, "world.lsl"), false);
  assert.equal(Object.hasOwn(pubOut.files, "index.html"), false);
  assert.equal(pubOut.files["snapshot.json"].includes("Unpublished Pricing Notes"), false);

  const srcOut = buildStaticBundle({
    title: "Northwind Studio",
    lslSource: 'Title is "Northwind Studio".\n',
    scene: { title: "Northwind Studio", allThings },
    snapshot: { title: "Northwind Studio", things: allThings },
  });
  assert.ok(Object.hasOwn(srcOut.files, "snapshot.json"));
  assert.ok(Object.hasOwn(srcOut.files, "world.lsl"));
});
