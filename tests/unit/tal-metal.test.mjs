import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildTalMetalContext,
  evaluateTales,
  markdownToHtml,
  renderShopTalPage,
  renderSiteWithTalMetal,
  renderTalMetalTemplate,
} from "../../dist/js-entry.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..", "..");
const TEMPLATES_DIR = path.join(ROOT, "adapters", "browser", "web", "templates");

test("METAL define-macro/use-macro/define-slot/fill-slot composes shared shell layouts", () => {
  const baseHtml = `<!doctype html>
<html metal:define-macro="frame">
<head><title tal:content="page/title">Preview Title</title></head>
<body>
  <header tal:content="site/name">Site</header>
  <main metal:define-slot="main"><p>Default body</p></main>
</body>
</html>`;

  const pageHtml = `<html metal:use-macro="shell.html/macros/frame">
<body>
  <main metal:fill-slot="main"><h1 tal:content="page/heading">Heading</h1></main>
</body>
</html>`;

  const out = renderTalMetalTemplate(
    pageHtml,
    {
      site: { name: "Northwind" },
      page: { title: "Docs", heading: "Architecture" },
    },
    { templates: { "shell.html": baseHtml } },
  );

  assert.match(out, /<title>Docs<\/title>/);
  assert.match(out, /<header>Northwind<\/header>/);
  assert.match(out, /<main><h1>Architecture<\/h1><\/main>/);
  assert.doesNotMatch(out, /Default body/);
  assert.doesNotMatch(out, /tal:|metal:/);
});

test("TAL strict precedence executes define -> condition -> repeat -> replace/content -> attributes -> omit-tag", () => {
  const tmpl = `<div>
  <p tal:condition="not:showEmpty">Hidden branch</p>
  <ul tal:define="items page/links" tal:condition="items">
    <li tal:repeat="item items" tal:attributes="data-idx repeat/item/number">
      <a tal:attributes="href item/href; aria-current item/current" tal:content="item/label">Link</a>
    </li>
  </ul>
  <span tal:omit-tag="" tal:content="string:Version \${page/version}">v0</span>
  <em tal:replace="string:Replaced">Old</em>
</div>`;

  const out = renderTalMetalTemplate(tmpl, {
    showEmpty: true,
    page: {
      version: 3,
      links: [
        { label: "Home", href: "/home", current: "page" },
        { label: "Guide", href: "/guide", current: false },
      ],
    },
  });

  assert.doesNotMatch(out, /Hidden branch/);
  assert.match(out, /<li data-idx="1">\s*<a href="\/home" aria-current="page">Home<\/a>\s*<\/li>/);
  assert.match(out, /<li data-idx="2">\s*<a href="\/guide">Guide<\/a>\s*<\/li>/);
  assert.match(out, /Version 3/);
  assert.doesNotMatch(out, /<span>/);
  assert.match(out, /Replaced/);
  assert.doesNotMatch(out, /<em>/);
});

test("TALES supports exists:, not:, path:, string:, pipe alternatives, and default mockup preservation", () => {
  const scope = {
    a: "",
    b: "Fallback Title",
    xfa: { edit: "/edit" },
  };
  assert.equal(evaluateTales("a | b", scope), "Fallback Title");
  assert.equal(evaluateTales("exists:xfa/edit", scope), true);
  assert.equal(evaluateTales("not:xfa/missing", scope), true);
  assert.equal(evaluateTales("string:Prefix - ${b}", scope), "Prefix - Fallback Title");

  const defaultOut = renderTalMetalTemplate(`<h1 tal:content="missing | default">Static Mockup Title</h1>`, {});
  assert.match(defaultOut, /<h1>Static Mockup Title<\/h1>/);
});

test("TAL/METAL enforces strict XSS sanitization, prototype-pollution guard, and URL scheme filtering", () => {
  const hostileTmpl = `<div tal:attributes="href evilUrl; onclick evilHandler">
  <script>alert(1)</script>
  <a tal:attributes="href jsUrl">Bad link</a>
  <div tal:content="structure dirtyHtml"></div>
  <span tal:content="protoProbe">safe</span>
</div>`;

  const out = renderTalMetalTemplate(hostileTmpl, {
    evilUrl: "javascript:alert(1)",
    evilHandler: "alert(2)",
    jsUrl: "data:text/html,<script>alert(3)</script>",
    dirtyHtml: `<p onclick="alert(4)">Hello</p><script>evil()</script><a href="javascript:void(0)">click</a>`,
    protoProbe: "{{__proto__}}",
  });

  assert.doesNotMatch(out, /<script/i);
  assert.doesNotMatch(out, /onclick/i);
  assert.doesNotMatch(out, /javascript:/i);
  assert.doesNotMatch(out, /data:text\/html/i);
  assert.match(out, /href="#blocked"/);
  assert.match(out, /<p>Hello<\/p>/);

  assert.equal(evaluateTales("__proto__/polluted", {}), undefined);
  assert.equal(evaluateTales("constructor/prototype", { constructor: {} }), undefined);
});

test("Compiled Racket built-in standalone HTML5 templates render cleanly and disk files stay script-free", () => {
  for (const name of ["corporate-shell.html", "corporate-page.html", "wiki-handbook.html"]) {
    const diskHtml = fs.readFileSync(path.join(TEMPLATES_DIR, name), "utf8");
    assert.match(diskHtml, /^<!doctype html>/i);
    assert.doesNotMatch(diskHtml, /<script/i);
  }

  const mdHtml = markdownToHtml("# Heading\n\nSee [[Overview]].", [
    { id: "overview", kind: "WikiPage", name: "Overview", properties: { slug: "overview", title: "Overview" } },
  ]);
  assert.match(mdHtml, /<h1 id="heading">Heading<\/h1>/);
  assert.match(mdHtml, /href="#wiki\/overview"/);

  const rendered = renderSiteWithTalMetal({
    templateName: "wiki-handbook",
    context: {
      site: { title: "Northwind", subtitle: "Handbook", footerNote: "Public docs", homeHref: "/index.html" },
      nav: {
        primary: [{ label: "Home", href: "/index.html", ariaCurrent: "page" }],
        sections: [{ label: "Architecture", items: [{ title: "Topology", href: "/p/topology", ariaCurrent: null }] }],
      },
      page: {
        docTitle: "Topology — Northwind",
        title: "Topology",
        sectionName: "Architecture",
        bodyHtml: "<p>Verified HTML body</p>",
        versionLabel: "v2",
        updatedLabel: "Updated 2026-12-09",
        showSearch: true,
        hasCards: false,
        cards: [],
        hasBacklinks: false,
        backlinks: [],
        hasToc: true,
        toc: [{ level: 2, anchor: "overview", text: "Overview" }],
        hasRevisions: true,
        revisionCount: 1,
        revisions: [{ versionLabel: "v2", summary: "Added topology", timestamp: "2026-12-09" }],
      },
      xfa: { signIn: "/?mode=wizard", edit: "", sponsor: "", sponsorLabel: "" },
    },
  });

  assert.match(rendered, /<h1>Topology<\/h1>/);
  assert.match(rendered, /<span class="version-pill">v2<\/span>/);
  assert.match(rendered, /<details class="footer-audio-disclosure">/);
  assert.match(rendered, /Author Sign In/);
  assert.doesNotMatch(rendered, /tal:|metal:/);
});

test("renderShopTalPage renders all 7 canonical shop templates via JS boundary with 0 B JS", () => {
  const site = {
    brandTitle: "NextStar For Workgroups 3.11 (NSFW)",
    subtitle: "Zero-JS industrial catalog",
    deploySurface: "edge",
    productCount: 1024,
    collectionCount: 12,
    cartCount: 2,
    user: null,
    accountLabel: "Operator Sign In",
    homeHref: "/shop",
    orderHref: "/shop/order",
    orderHistoryHref: "/shop/order-history",
    wishlistHref: "/shop/wishlist",
    accountHref: "/shop/account",
    analyticsHref: "/shop/analytics",
    architectureHref: "/shop/architecture",
    searchAction: "/shop/search",
    themeAction: "/shop/theme",
    wishlistToggleAction: "/shop/wishlist/toggle",
    checkoutAction: "/shop/checkout",
    cartClearAction: "/shop/cart/clear",
    passkeyHref: "/?mode=auth",
    nav: [
      { href: "/shop/products/tools", name: "Tools", count: 42 },
      { href: "/shop/products/safety", name: "Safety", count: 18 },
    ],
  };

  const sampleProduct = {
    name: "Canvas Tool Bag",
    slug: "canvas-tool-bag",
    price: "$24.50",
    description: "Heavy-duty bag.",
    image: "/assets/nsfw/img/bag.webp",
    href: "/shop/products/tools/canvas-tool-bag",
    addAction: "/shop/cart/add/canvas-tool-bag",
    wishlistAction: "/shop/wishlist/toggle/canvas-tool-bag",
    wishlistLabel: "Save to Workgroup List",
    hasRelated: true,
    related: [
      {
        name: "Torque Wrench",
        price: "$49.00",
        description: "Calibrated.",
        image: "/assets/nsfw/img/wrench.webp",
        href: "/shop/products/tools/torque-wrench",
        addAction: "/shop/cart/add/torque-wrench",
      },
    ],
    prevHref: "/shop/products/tools/prev",
    prevName: "Prev",
    nextHref: "/shop/products/tools/next",
    nextName: "Next",
  };

  const cases = [
    [
      "shell",
      {
        site,
        page: {
          title: "Shell",
          currentPath: "/shop",
          splashResetAction: "/shop/splash/reset",
        },
      },
      /Tools[\s\S]*42[\s\S]*Safety[\s\S]*18/,
    ],
    [
      "catalog",
      {
        site,
        page: {
          title: "Catalog",
          heading: "Catalog",
          currentPath: "/shop",
          splashResetAction: "/shop/splash/reset",
          isHome: true,
          hasCrumbs: true,
          crumbs: [{ name: "Home", href: "/shop" }],
          hasSortLinks: true,
          sortLinks: [{ href: "/shop?sort=featured", label: "Featured", active: "page" }],
          hasSections: true,
          sections: [
            {
              name: "Tools",
              href: "/shop/products/tools",
              countLabel: "1 item",
              tiles: [
                {
                  name: "Hand Tools",
                  href: "/shop/products/hand-tools",
                  meta: "42 SKUs",
                  image: "/assets/nsfw/img/tools.webp",
                },
              ],
            },
          ],
          hasProducts: true,
          products: [sampleProduct],
          hasPager: true,
          prevPageHref: "/shop?page=1",
          pageLabel: "Page 1 of 2",
          nextPageHref: "/shop?page=2",
        },
      },
      /Canvas Tool Bag[\s\S]*\$24\.50/,
    ],
    [
      "product",
      {
        site,
        page: {
          title: "Canvas Tool Bag",
          currentPath: "/shop/products/tools/canvas-tool-bag",
          splashResetAction: "/shop/splash/reset",
          canWishlist: true,
          crumbs: [{ name: "Catalog", href: "/shop" }],
          product: sampleProduct,
        },
      },
      /Torque Wrench[\s\S]*\$49\.00/,
    ],
    [
      "order",
      {
        site,
        page: {
          title: "Requisition",
          heading: "Requisition Cart",
          currentPath: "/shop/order",
          splashResetAction: "/shop/splash/reset",
          isHistory: false,
          canCheckout: true,
          hasCart: true,
          cartTotalPrice: "$24.50",
          cart: [
            {
              name: "Canvas Tool Bag",
              slug: "canvas-tool-bag",
              description: "Heavy-duty bag.",
              image: "/assets/nsfw/img/bag.webp",
              href: "/shop/products/tools/canvas-tool-bag",
              unitPrice: "$24.50",
              quantity: 1,
              lineTotal: "$24.50",
              decreaseAction: "/shop/cart/decrease/canvas-tool-bag",
              increaseAction: "/shop/cart/increase/canvas-tool-bag",
              removeAction: "/shop/cart/remove/canvas-tool-bag",
            },
          ],
        },
      },
      /Canvas Tool Bag[\s\S]*Submit Purchase Order/,
    ],
    [
      "wishlist",
      {
        site,
        page: {
          title: "Saved Lists",
          currentPath: "/shop/wishlist",
          splashResetAction: "/shop/splash/reset",
          canWishlist: true,
          hasWishlist: true,
          wishlistItems: [
            {
              name: "Canvas Tool Bag",
              slug: "canvas-tool-bag",
              description: "Heavy-duty bag.",
              price: "$24.50",
              image: "/assets/nsfw/img/bag.webp",
              href: "/shop/products/tools/canvas-tool-bag",
              addAction: "/shop/cart/add/canvas-tool-bag",
              toggleAction: "/shop/wishlist/toggle/canvas-tool-bag",
            },
          ],
        },
      },
      /Canvas Tool Bag/,
    ],
    [
      "account",
      {
        site,
        page: {
          title: "Account",
          currentPath: "/shop/account",
          splashResetAction: "/shop/splash/reset",
          hidePasswordForms: true,
          edgeAccountMode: true,
          accountUpdateAction: "/shop/account/update",
          costCenter: "ENG-42",
        },
      },
      /Save Workgroup Defaults[\s\S]*Manage Passkey Session/,
    ],
    [
      "architecture",
      {
        site,
        page: {
          title: "Architecture",
          heading: "Architecture & Telemetry",
          currentPath: "/shop/architecture",
          splashResetAction: "/shop/splash/reset",
          hasBenchRows: true,
          benchRows: [
            {
              store: "NSFW-LSL",
              arch: "SSR Zero JS",
              clientJs: "0 B",
              p50: "0.19 ms",
              rss: "67.5 MB",
              rps: "4,873 rps*",
            },
          ],
          metrics: { requests: "100", hitRate: "99%", latencySummary: "0.19 / 0.42 ms" },
          spec: {
            title: "NextStar",
            subtitle: "Supply",
            deploySurface: "edge",
            kindsSummary: "Page",
            ruleCount: "4",
            sections: [{ name: "Catalog", route: "/shop", layout: "grid" }],
          },
          hasNotices: true,
          notices: [{ title: "Policy", bodyHtml: "<p>Zero JS</p>" }],
        },
      },
      /NSFW-LSL[\s\S]*4,873 rps\*/,
    ],
  ];

  for (const [name, ctx, expectedPattern] of cases) {
    const htmlPositional = renderShopTalPage(name, ctx);
    const htmlOpts = renderShopTalPage({ template: `${name}.html`, context: ctx });

    for (const html of [htmlPositional, htmlOpts]) {
      assert.match(html, /^<!doctype html>/i, `${name}: doctype`);
      assert.doesNotMatch(html, /<script/i, `${name}: zero script tags`);
      assert.doesNotMatch(html, /<[^>]*\son[a-z]+\s*=/i, `${name}: zero inline handlers`);
      assert.doesNotMatch(html, /\b(?:tal|metal):[a-z-]+/i, `${name}: no leftover TAL/METAL`);
      assert.doesNotMatch(html, /\$\{/, `${name}: no unexpanded TALES interpolation`);
      assert.match(html, /<style>[\s\S]*\.wfw-shell/, `${name}: inline workgroups CSS`);
      assert.match(html, /<svg class="wfw-brand-mark"/, `${name}: IBM waterline SVG mark`);
      assert.match(html, /<path d=/, `${name}: SVG path geometry`);
      assert.match(html, expectedPattern, `${name}: template body`);
    }
  }

  assert.throws(() => renderShopTalPage("unknown-template", {}));
});

test("renderShopTalPage handles splash show/hide, Reset Intro form, empty arrays, and options object", () => {
  const splashOn = renderShopTalPage("catalog", {
    page: {
      title: "Home",
      currentPath: "/shop",
      showSplash: true,
      splashBenchHref: "/shop/analytics",
      splashDismissAction: "/shop/splash/dismiss",
      splashResetAction: "/shop/splash/reset",
      products: [],
      hasProducts: false,
    },
  });
  assert.match(splashOn, /class="wfw-panel wfw-splash"/);
  assert.match(splashOn, /action="\/shop\/splash\/dismiss"/);
  assert.match(splashOn, /Dismiss Intro/);
  assert.doesNotMatch(splashOn, /Reset Intro/);
  assert.doesNotMatch(splashOn, /class="wfw-product-tile"/);
  assert.doesNotMatch(splashOn, /\$\{/);
  assert.match(splashOn, /Requisition \(0\)/);
  assert.match(splashOn, /0 SKUs/);

  const zeroCounts = renderShopTalPage("catalog", {
    site: { productCount: 0, cartCount: 0 },
    page: { title: "Zero Counts" },
  });
  assert.doesNotMatch(zeroCounts, /\$\{/);
  assert.match(zeroCounts, /Requisition \(0\)/);
  assert.match(zeroCounts, /0 SKUs/);

  const splashOff = renderShopTalPage({
    template: "catalog",
    context: {
      page: {
        title: "Home",
        currentPath: "/shop",
        showSplash: false,
        splashResetAction: "/shop/splash/reset",
      },
    },
    slotOverrides: {
      "footer-extra": "<p>Override Footer<script>evil()</script></p>",
    },
    inlineCss: ".wfw-shell { color: #111; }",
  });
  assert.doesNotMatch(splashOff, /class="wfw-panel wfw-splash"/);
  assert.doesNotMatch(splashOff, /Dismiss Intro/);
  assert.match(splashOff, /action="\/shop\/splash\/reset"/);
  assert.match(splashOff, /Reset Intro/);
  assert.match(splashOff, /<p>Override Footer<\/p>/);
  assert.match(splashOff, /\.wfw-shell \{ color: #111; \}/);
  assert.doesNotMatch(splashOff, /<script/i);
});

test("renderShopTalPage enforces HTML escaping and unconditionally ignores allowScripts", () => {
  const hostileCtx = {
    site: {
      brandTitle: "<script>alert(1)</script> & Co",
      nav: [{ href: "javascript:alert(9)", name: "<b onclick=alert(2)>Tools</b>", count: 3 }],
    },
    page: {
      title: "XSS <Test>",
      heading: 'Heading & "Quotes"',
      currentPath: "/shop",
      isHome: false,
      hasProducts: true,
      products: [
        {
          name: "<img onerror=alert(1)>",
          slug: "xss-item",
          price: "$1.00",
          href: "javascript:alert(1)",
          addAction: "javascript:evil()",
        },
      ],
    },
  };

  const html = renderShopTalPage("catalog", hostileCtx, {
    allowScripts: true,
    slotOverrides: {
      "footer-extra": "<div onclick=\"evil()\"><script>alert(4)</script><span>Safe</span></div>",
    },
  });

  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /<[^>]*\son[a-z]+\s*=/i);
  assert.doesNotMatch(html, /javascript:/i);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; Co/);
  assert.match(html, /&lt;img onerror=alert\(1\)&gt;/);
  assert.match(html, /&lt;b onclick=alert\(2\)&gt;Tools&lt;\/b&gt;/);
  assert.match(html, /href="#blocked"/);
  assert.match(html, /action="#blocked"/);
  assert.match(html, /<span>Safe<\/span>/);
});

test("zero-JS TAL/METAL corporate-page and wiki-handbook emit CSS :target gallery lightbox with 0 script tags", () => {
  const built = buildTalMetalContext({
    title: "Gallery Site",
    subtitle: "Zero JS gallery test",
    intro: "Static site with screenshots.",
    staticMode: true,
    interactive: false,
    showAudio: false,
    isHome: true,
    things: [
      {
        id: "overview",
        name: "Overview",
        kind: "wikipage",
        isContent: true,
        properties: {
          title: "Overview",
          slug: "overview",
          body: "Gallery test page.",
          screenshots: "./assets/alley-plate.webp|Alley Scene\n./assets/bar-plate.webp|Bar Scene",
          published: true,
        },
      },
    ],
    routes: [{ id: "home", name: "Home", route: "/" }],
  });
  const html = renderSiteWithTalMetal({
    designKey: "corporate-wiki",
    context: built.context,
    layoutName: built.layoutName,
  });
  assert.doesNotMatch(html, /<script\b/i);
  assert.match(html, /\.tal-lightbox:target\s*\{/);
  assert.match(html, /id="shot-1"/);
  assert.match(html, /id="shot-2"/);
  assert.match(html, /href="#shot-1"/);
  assert.match(html, /href="#shot-2"/);
  assert.match(html, /href="#tal-gallery"/);
  assert.match(html, /1 \/ 2/);
  assert.match(html, /2 \/ 2/);
});
