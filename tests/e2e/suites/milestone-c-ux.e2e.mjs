import { withBrowserPage } from "../lib/browser-harness.mjs";

export function registerTests(suite) {
  suite.test({
    id: "MC-01",
    feature: 18,
    tier: 4,
    title: "Welcome splash on leftys-bar + guest /about splash on client-homepage + Utility Show/Reset",
    tags: ["milestone-c", "splash", "onboarding", "audio"],
    fn: async ({ assert: t }) => {
      const a = t.assert;

      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar", allowSplash: true }, async (page) => {
        await page.waitFor(
          () => Boolean(document.querySelector("#splash-dialog[open]")),
          { timeoutMs: 3500, label: "welcome splash dialog open on first visit" },
        );

        const splashState = await page.eval(() => {
          const dlg = document.querySelector("#splash-dialog");
          const txt = dlg?.textContent || "";
          const links = Array.from(dlg?.querySelectorAll("a[href]") || []).map((el) =>
            el.getAttribute("href") || "",
          );
          return {
            txt,
            links,
            hasMusicToggle: Boolean(dlg?.querySelector("#splash-audio-toggle-btn")),
          };
        });

        a.ok(splashState.txt.includes("1979 IBM"), "Welcome splash must present 1979-IBM-meets-Sierra pitch");
        a.ok(splashState.links.some((h) => h.includes("/alley")), "Welcome splash must link to /alley");
        a.ok(splashState.links.some((h) => h.includes("mode=tutorial")), "Welcome splash must link to ?mode=tutorial");
        a.ok(splashState.links.some((h) => h.includes("nsfw-catalog")), "Welcome splash must link to NextStar Webshop");
        a.ok(splashState.links.some((h) => h.includes("corporate-wiki")), "Welcome splash must link to Corporate Wiki");
        a.ok(splashState.links.some((h) => h.includes("mode=wizard")), "Welcome splash must link to Build/Fork studio");
        a.equal(splashState.hasMusicToggle, true, "Welcome splash must offer soundtrack toggle");

        await page.click("#splash-continue-btn", { label: "Continue from welcome splash" });
        await page.waitFor(
          () => !document.querySelector("#splash-dialog[open]"),
          { timeoutMs: 2500, label: "welcome splash closed" },
        );

        const seenState = await page.eval(() => ({
          seen: localStorage.getItem("lsl_splash_seen_v1:leftys-bar:world"),
          stageDesc: document.querySelector("#stage-description")?.textContent || "",
          scrollW: document.documentElement.scrollWidth,
          innerW: window.innerWidth,
        }));
        a.equal(seenState.seen, "1", "Dismissing once splash must persist lsl_splash_seen_v1:leftys-bar:world");
        a.ok(seenState.stageDesc.includes("ID card"), "The Back Alley turn-0 cue must guide toward ID card");
        a.ok(seenState.scrollW <= seenState.innerW, "No horizontal overflow on leftys-bar");

        // Verify Utility dialog Reset + Show Splash controls.
        await page.click("#header-overflow-btn", { label: "Open Settings/Utility dialog" });
        await page.waitFor(() => Boolean(document.querySelector("#utility-dialog[open]")), { timeoutMs: 2500 });
        await page.click("#utility-reset-splash-btn", { label: "Reset Intro / Splash Screens" });
        const afterReset = await page.eval(() => localStorage.getItem("lsl_splash_seen_v1:leftys-bar:world"));
        a.equal(afterReset, null, "Reset Intro / Splash Screens must clear stored seen flag");
        await page.click("#utility-show-splash-btn", { label: "Show Splash / Intro" });
        await page.waitFor(() => Boolean(document.querySelector("#splash-dialog[open]")), { timeoutMs: 2500 });
        page.assertClean("MC-01-leftys");
      });

      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=client-homepage", allowSplash: true }, async (page) => {
        await page.waitFor(
          () => Boolean(document.querySelector("#splash-dialog[open]")),
          { timeoutMs: 3500, label: "guest /about splash open on client-homepage" },
        );
        const titleTxt = await page.eval(() => document.querySelector("#splash-dialog")?.textContent || "");
        a.ok(/About/i.test(titleTxt), "Route /about splash must render About room description");
        await page.eval(() => window.lslApp.syncSessionFlags({ authenticated: true, user: { handle: "guest-admin" } }));
        await page.waitFor(
          () => !document.querySelector("#splash-dialog[open]"),
          { timeoutMs: 2500, label: "guest splash auto-hidden on authentication" },
        );
        page.assertClean("MC-01-client-homepage");
      });
    },
  });

  suite.test({
    id: "MC-02",
    feature: 19,
    tier: 4,
    title: "NextStar 1,024-SKU storefront, shopping cart checkout, SKU detail routing, and 390x844 mobile zero overflow",
    tags: ["milestone-c", "shop", "cart", "mobile"],
    fn: async ({ assert: t }) => {
      const a = t.assert;

      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=nsfw-catalog&mode=browse" }, async (page) => {
        await page.waitFor(
          () => Boolean(document.querySelector("#shop-shell .shop-product-card")),
          { timeoutMs: 5000, label: "NextStar 1,024 storefront loaded" },
        );

        const initial = await page.eval(() => ({
          shopTabText: document.querySelector("#shop-tab-shop")?.textContent || "",
          searchCount: document.querySelectorAll("#shop-shell input[type='search']").length,
          scrollW: document.documentElement.scrollWidth,
          innerW: window.innerWidth,
        }));
        a.ok(/1,024/.test(initial.shopTabText), `Expected Shop (1,024) tab, got "${initial.shopTabText}"`);
        a.equal(initial.searchCount, 1, "Storefront must render exactly one unified search input");
        a.equal(initial.innerW, 390);
        a.ok(initial.scrollW <= initial.innerW, `Mobile storefront overflow: ${initial.scrollW} > ${initial.innerW}`);

        // Add first product to cart and verify stepper + live Cart button update.
        await page.click("#shop-shell .shop-product-card .shop-add-btn", { label: "Add first SKU to cart" });
        await page.waitFor(
          () => /Cart \(1\)/.test(document.querySelector("#shop-cart-btn")?.textContent || ""),
          { timeoutMs: 2500, label: "Cart (1) badge updated" },
        );

        // Open Cart Drawer & Place Order.
        await page.click("#shop-cart-btn", { label: "Open shopping cart dialog" });
        await page.waitFor(() => Boolean(document.querySelector("#shop-cart-dialog[open]")), { timeoutMs: 2500 });
        await page.click("#shop-place-order-btn", { label: "Place Order as guest" });
        await page.waitFor(
          () => /PO-/.test(document.querySelector("#shop-orders-view")?.textContent || ""),
          { timeoutMs: 3000, label: "Guest PO order created in Orders tab" },
        );

        // Navigate back to Shop tab and open SKU Detail View.
        await page.click("#shop-tab-shop", { label: "Return to Shop tab" });
        await page.waitFor(() => Boolean(document.querySelector("#shop-shell .shop-product-card")), { timeoutMs: 2500 });
        await page.click("#shop-shell .shop-product-card .record-card-title-link", { label: "Open SKU detail view" });
        await page.waitFor(() => Boolean(document.querySelector("#shop-detail-view")), { timeoutMs: 2500 });

        const detailInfo = await page.eval(() => ({
          hash: window.location.hash,
          relatedCount: document.querySelectorAll("#shop-detail-view .shop-product-card").length,
          scrollW: document.documentElement.scrollWidth,
          innerW: window.innerWidth,
        }));
        a.ok(detailInfo.hash.includes("sku="), `Expected #sku= in URL hash, got "${detailInfo.hash}"`);
        a.ok(detailInfo.relatedCount >= 1, "Product detail page must show Related Products");
        a.ok(detailInfo.scrollW <= detailInfo.innerW, `Mobile SKU detail overflow: ${detailInfo.scrollW} > ${detailInfo.innerW}`);

        page.assertClean("MC-02");
      });
    },
  });

  suite.test({
    id: "MC-03",
    feature: 20,
    tier: 4,
    title: "Website-native Wiki (corporate-wiki), Blog (blog-wiki), and Feed (chirper) archetypes",
    tags: ["milestone-c", "wiki", "blog", "chirper"],
    fn: async ({ assert: t }) => {
      const a = t.assert;

      // 1. corporate-wiki auto-opens Overview + Section->Pages tree + TOC
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=corporate-wiki&mode=browse" }, async (page) => {
        await page.waitFor(
          () => /Northwind/i.test(document.querySelector("#browse-article-reader")?.textContent || ""),
          { timeoutMs: 3500, label: "corporate-wiki auto-opened Overview" },
        );
        const wikiCheck = await page.eval(() => ({
          hasTree: Boolean(document.querySelector("#browse-sitemap-sidebar .wiki-nav-tree, #browse-sitemap-sidebar .wiki-tree-section")),
          hasToc: Boolean(document.querySelector(".wiki-toc-rail, #browse-article-reader .article-toc")),
        }));
        a.equal(wikiCheck.hasTree, true, "corporate-wiki must show Section -> Pages navigation tree");
        a.equal(wikiCheck.hasToc, true, "corporate-wiki must render On This Page TOC");
        page.assertClean("MC-03-wiki");
      });

      // 2. blog-wiki renders Featured Lead Post without raw "All (N)" filter pills
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        await page.waitFor(
          () => Boolean(document.querySelector("#browse-content .blog-lead-card")),
          { timeoutMs: 3500, label: "blog-wiki Featured Lead Post" },
        );
        const blogCheck = await page.eval(() => {
          const btnTexts = Array.from(document.querySelectorAll("#browse-content button")).map((b) =>
            (b.textContent || "").trim(),
          );
          return {
            hasRawAllPill: btnTexts.some((txt) => /^All\s*\(\d+\)$/i.test(txt)),
            hasWikiSidebar: Boolean(document.querySelector("#browse-sitemap-sidebar")),
          };
        });
        a.equal(blogCheck.hasRawAllPill, false, "blog-wiki must omit raw 'All (N)' filter pills");
        a.equal(blogCheck.hasWikiSidebar, true, "blog-wiki must keep Reference Wiki sidebar");
        page.assertClean("MC-03-blog");
      });

      // 3. chirper renders clean feed header without wiki/shop leakage
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=chirper&mode=browse" }, async (page) => {
        await page.waitFor(
          () => Boolean(document.querySelector("#browse-content .site-nav-header")),
          { timeoutMs: 3500, label: "chirper clean header" },
        );
        const chirperCheck = await page.eval(() => ({
          hasShopShell: Boolean(document.querySelector("#shop-shell")),
          hasWikiTree: Boolean(document.querySelector(".wiki-nav-tree")),
        }));
        a.equal(chirperCheck.hasShopShell, false);
        a.equal(chirperCheck.hasWikiTree, false);
        page.assertClean("MC-03-chirper");
      });
    },
  });

  suite.test({
    id: "MC-04",
    feature: 21,
    tier: 4,
    title: "Interactive #lang lsl sandbox inside webapp-tutorial Lesson 1 via ?mode=tutorial compiles live starter and solution",
    tags: ["milestone-c", "tutorial", "live-compiler"],
    fn: async ({ assert: t }) => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/?mode=tutorial" }, async (page) => {
        await page.waitFor(
          () => Boolean(document.querySelector(".lsl-sandbox #sandbox-compile-check-btn")),
          { timeoutMs: 5000, label: "webapp-tutorial Lesson 1 sandbox mounted" },
        );

        await page.waitFor(
          () => !document.querySelector("#tutorial-dialog"),
          { timeoutMs: 2000, label: "no separate #tutorial-dialog modal" },
        );

        // Starter should fail Compile & Check on lesson 1.
        await page.click("#sandbox-compile-check-btn", { label: "Compile & Check starter source" });
        await page.waitFor(
          () => Boolean(document.querySelector(".lsl-sandbox .sandbox-status-banner.is-fail")),
          { timeoutMs: 5000, label: "starter check fails" },
        );

        // Apply solution -> Compile & Check passes.
        await page.click("#sandbox-solution-btn", { label: "Load solution" });
        await page.click("#sandbox-compile-check-btn", { label: "Compile & Check solution" });
        await page.waitFor(
          () => Boolean(document.querySelector(".lsl-sandbox .sandbox-status-banner.is-pass")),
          { timeoutMs: 5000, label: "solution check passes" },
        );

        // Switch to HTML Snapshot and verify zero-JS HTML output.
        await page.clickByMatch(".lsl-sandbox .sandbox-lens-group button", /HTML Snapshot/i);
        await page.waitFor(
          () => (document.querySelector(".lsl-sandbox .sandbox-export-code")?.textContent || "").toLowerCase().includes("<!doctype html>"),
          { timeoutMs: 3000, label: "zero-JS HTML snapshot displayed" },
        );

        page.assertClean("MC-04");
      });
    },
  });
}
