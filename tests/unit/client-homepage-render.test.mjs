import test from "node:test";
import assert from "node:assert/strict";

import {
  generateClientMonogramSvg,
  resolveStandardWebCss,
  renderStandardWebHomeHtml,
  renderStandardWebPageHtml,
} from "../../adapters/edge/cloudflare/src/edge/render-standard-web.js";
import { buildStaticBundle } from "../../adapters/browser/web/static-bundle.js";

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

test("generateClientMonogramSvg and resolveStandardWebCss sanitize inputs and omit LSL/STATIC branding", () => {
  const svg = generateClientMonogramSvg("Northwind Studio", "#0f766e");
  assert.match(svg, /^<svg\s/);
  assert.match(svg, />NS</);
  assert.match(svg, /fill="#0f766e"/);
  assert.equal(/\bLSL\b/i.test(svg), false);
  assert.equal(/\bSTATIC\b/i.test(svg), false);

  const fallbackSvg = generateClientMonogramSvg("Acme", 'red" onclick="alert(1)');
  assert.match(fallbackSvg, /fill="#1456b8"/);
  assert.equal(fallbackSvg.includes("onclick"), false);
  assert.match(fallbackSvg, />AC</);

  for (const preset of ["clean-business", "editorial", "minimal-studio"]) {
    const css = resolveStandardWebCss(preset, "#1456b8");
    assert.ok(css.includes("color-scheme: light dark;"));
    assert.ok(css.includes(".services-grid"));
    assert.ok(css.includes("max-inline-size: 65ch"));
  }
  const safeCss = resolveStandardWebCss("editorial", "javascript:alert(1)");
  assert.equal(safeCss.includes("javascript:"), false);
});

test("renderStandardWebHomeHtml and renderStandardWebPageHtml produce clean white-label HTML with zero leakage", () => {
  const { pages, services } = makeClientWorldData();
  const homeHtml = renderStandardWebHomeHtml({
    title: "Northwind Studio",
    subtitle: "Independent Design & Web Engineering",
    intro: "We design fast, accessible websites and digital products for small teams.",
    baseSitePath: "/u/northwind/site",
    pages,
    services,
    ctaLabel: "Explore Services",
    ctaUrl: "/u/northwind/site/p/services",
    contactEmail: "hello@northwind.example",
    themePreset: "editorial",
    brandAccent: "#0f766e",
    copyrightName: "Northwind Studio LLC",
    updatedAt: "2026-12-08T00:00:00Z",
  });

  assertNoLeakage(homeHtml, "renderStandardWebHomeHtml");
  assert.ok(homeHtml.includes('<meta name="description"'));
  assert.ok(homeHtml.includes('property="og:title"'));
  assert.ok(homeHtml.includes('property="og:description"'));
  assert.ok(homeHtml.includes('property="og:type" content="website"'));
  assert.ok(homeHtml.includes('rel="icon" href="data:image/svg+xml,'));
  assert.ok(homeHtml.includes('href="/u/northwind/site" aria-current="page"'));
  assert.ok(homeHtml.includes('href="/u/northwind/site/p/services"'));
  assert.ok(homeHtml.includes('href="/u/northwind/site/p/about"'));
  assert.ok(homeHtml.includes('href="/u/northwind/site/p/contact"'));
  assert.equal(homeHtml.includes("Unpublished Pricing Notes"), false);
  assert.equal(homeHtml.includes("Unpublished Service"), false);
  assert.ok(homeHtml.includes("Website Design"));
  assert.ok(homeHtml.includes("From $2,400"));
  assert.ok(homeHtml.includes("Performance Audit"));
  assert.ok(homeHtml.includes("Built for the Open Web"));
  assert.ok(homeHtml.includes("Northwind Studio LLC"));
  assert.ok(homeHtml.includes("mailto:hello@northwind.example"));

  // Check nav ordering (Home -> Services -> About -> Contact)
  const navStart = homeHtml.indexOf("<nav");
  const navEnd = homeHtml.indexOf("</nav>");
  const navSection = homeHtml.slice(navStart, navEnd);
  assert.ok(navSection.indexOf(">Home<") < navSection.indexOf(">Services<"));
  assert.ok(navSection.indexOf(">Services<") < navSection.indexOf(">About<"));
  assert.ok(navSection.indexOf(">About<") < navSection.indexOf(">Contact<"));

  // Subpage rendering + rootRelativeLinks mode
  const servicesPage = pages.find((p) => p.id === "services-overview");
  const subHtml = renderStandardWebPageHtml({
    title: "Northwind Studio",
    pages,
    page: servicesPage,
    contactEmail: "hello@northwind.example",
    themePreset: "clean-business",
    copyrightName: "Northwind Studio LLC",
    rootRelativeLinks: true,
  });

  assertNoLeakage(subHtml, "renderStandardWebPageHtml");
  assert.ok(subHtml.includes("Studio Services"));
  assert.ok(subHtml.includes('href="./index.html"'));
  assert.ok(subHtml.includes('href="./services.html" aria-current="page"'));
  assert.ok(subHtml.includes('href="./contact.html"'));
  assert.ok(subHtml.includes('href="./assets/favicon.svg"'));
});

test("buildStaticBundle with sitePresentation: standard-web emits white-label root files, SEO metadata, CNAME, and omits world.lsl & snapshot.json", () => {
  const { pages, services, sitePass } = makeClientWorldData();
  const allThings = [...pages, ...services, sitePass];

  const { files, manifest } = buildStaticBundle({
    title: "Northwind Studio",
    subtitle: "Independent Design & Web Engineering",
    intro: "We design fast, accessible websites and digital products for small teams.",
    sitePresentation: "standard-web",
    themePreset: "editorial",
    brandAccent: "#0f766e",
    ctaLabel: "View Services",
    ctaUrl: "./services.html",
    contactEmail: "hello@northwind.example",
    copyrightName: "Northwind Studio LLC",
    customDomain: "northwind.example",
    lslSource: 'Title is "Northwind Studio".\n',
    scene: {
      title: "Northwind Studio",
      allThings,
    },
    snapshot: {
      title: "Northwind Studio",
      things: allThings,
    },
  });

  // Expected files emitted
  for (const expected of [
    "index.html",
    "services.html",
    "about.html",
    "contact.html",
    "robots.txt",
    "sitemap.xml",
    "CNAME",
    "assets/favicon.svg",
    "assets/pwa-icon.svg",
    "manifest.webmanifest",
    "sw.js",
  ]) {
    assert.ok(Object.hasOwn(files, expected), `Missing expected file: ${expected}`);
  }

  // Omitted files in standard-web mode
  assert.equal(Object.hasOwn(files, "world.lsl"), false, "world.lsl must be omitted");
  assert.equal(Object.hasOwn(files, "snapshot.json"), false, "snapshot.json must be omitted");
  assert.equal(Object.hasOwn(files, "internal-draft.html"), false, "unpublished draft must be omitted");
  assert.equal(
    Object.keys(files).some((k) => k.startsWith("p/")),
    false,
    "standard-web must emit root <slug>.html rather than p/<slug>.html",
  );

  // Clean monogram SVG without LSL STATIC
  const faviconSvg = files["assets/favicon.svg"];
  const pwaSvg = files["assets/pwa-icon.svg"];
  assert.equal(faviconSvg, pwaSvg);
  assert.match(faviconSvg, />NS</);
  assert.equal(/\bLSL\b/i.test(faviconSvg), false);
  assert.equal(/\bSTATIC\b/i.test(faviconSvg), false);

  // CNAME, robots.txt, sitemap.xml
  assert.equal(files["CNAME"], "northwind.example\n");
  assert.ok(files["robots.txt"].includes("Sitemap: https://northwind.example/sitemap.xml"));
  assert.ok(files["sitemap.xml"].includes("<loc>https://northwind.example/</loc>"));
  assert.ok(files["sitemap.xml"].includes("<loc>https://northwind.example/services.html</loc>"));
  assert.ok(files["sitemap.xml"].includes("<loc>https://northwind.example/about.html</loc>"));
  assert.ok(files["sitemap.xml"].includes("<loc>https://northwind.example/contact.html</loc>"));

  // Check HTML pages for cleanliness, zero Site Pass leakage, zero absolute URLs
  for (const htmlFile of ["index.html", "services.html", "about.html", "contact.html"]) {
    const html = files[htmlFile];
    assertNoLeakage(html, htmlFile);
    assert.equal(HTML_ABS_RE.test(html), false, `${htmlFile} must use strictly relative URLs`);
    assert.equal(CSS_ABS_RE.test(html), false, `${htmlFile} CSS must use strictly relative URLs`);
    assert.equal(html.includes("Site Pass"), false, `${htmlFile} must filter out Site Pass prop`);
  }

  const indexHtml = files["index.html"];
  assert.ok(indexHtml.includes('href="./services.html"'));
  assert.ok(indexHtml.includes("Website Design"));
  assert.ok(indexHtml.includes("Performance Audit"));
  assert.ok(indexHtml.includes("Built for the Open Web"));
  assert.equal(indexHtml.includes("Unpublished Service"), false);

  // Clean manifest
  assert.equal(manifest.name, "Northwind Studio");
  assert.equal(manifest.icons[0].src, "./assets/pwa-icon.svg");
});

test("buildStaticBundle standard-web omits CNAME when customDomain is missing or invalid and preserves legacy mode", () => {
  const { pages, services, sitePass } = makeClientWorldData();
  const allThings = [...pages, ...services, sitePass];

  // Invalid customDomain rejected & no CNAME
  const noDomainOut = buildStaticBundle({
    title: "Northwind Studio",
    sitePresentation: "standard-web",
    customDomain: "https://northwind.example/bad",
    scene: { title: "Northwind Studio", allThings },
    snapshot: { title: "Northwind Studio", things: allThings },
  });
  assert.equal(Object.hasOwn(noDomainOut.files, "CNAME"), false);
  assert.ok(noDomainOut.files["robots.txt"].includes("Sitemap: ./sitemap.xml"));
  assert.ok(noDomainOut.files["sitemap.xml"].includes("<loc>./</loc>"));
  assert.ok(noDomainOut.files["sitemap.xml"].includes("<loc>./services.html</loc>"));

  // includeSourceFiles: true restores snapshot.json and world.lsl when explicitly requested
  const withSrcOut = buildStaticBundle({
    title: "Northwind Studio",
    sitePresentation: "standard-web",
    includeSourceFiles: true,
    lslSource: 'Title is "Northwind Studio".\n',
    scene: { title: "Northwind Studio", allThings },
    snapshot: { title: "Northwind Studio", things: allThings },
  });
  assert.ok(Object.hasOwn(withSrcOut.files, "snapshot.json"));
  assert.ok(Object.hasOwn(withSrcOut.files, "world.lsl"));

  // Legacy default mode unchanged
  const legacyOut = buildStaticBundle({
    title: "Northwind Studio",
    lslSource: 'Title is "Northwind Studio".\n',
    scene: { title: "Northwind Studio", allThings },
    snapshot: { title: "Northwind Studio", things: allThings },
  });
  assert.ok(Object.hasOwn(legacyOut.files, "p/home.html"));
  assert.ok(Object.hasOwn(legacyOut.files, "p/services.html"));
  assert.ok(Object.hasOwn(legacyOut.files, "snapshot.json"));
  assert.ok(Object.hasOwn(legacyOut.files, "world.lsl"));
  assert.ok(legacyOut.files["assets/pwa-icon.svg"].includes("STATIC"));
});
