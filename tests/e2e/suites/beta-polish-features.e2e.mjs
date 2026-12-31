import assert from "node:assert/strict";
import { withBrowserPage } from "../lib/browser-harness.mjs";

function makeTinyWavBuffer() {
  const dataLen = 32;
  const buf = Buffer.alloc(44 + dataLen);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataLen, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(8000, 24);
  buf.writeUInt32LE(8000, 28);
  buf.writeUInt16LE(1, 32);
  buf.writeUInt16LE(8, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataLen, 40);
  return buf;
}

function makeBuildModeMockRoutes() {
  return (req, res, reqUrl) => {
    const pathname = reqUrl.pathname;
    if (pathname === "/api/auth/me") {
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(
        JSON.stringify({
          ok: true,
          authenticated: true,
          emailVerificationRequired: false,
          emailProviderConfigured: false,
          user: {
            id: "user-beta-tester",
            handle: "betatester",
            displayName: "Beta Tester",
            role: "user",
            emailVerified: true,
          },
        }),
      );
      return true;
    }
    if (pathname === "/api/sites" && req.method === "GET") {
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify({ ok: true, status: 200, sites: [] }));
      return true;
    }
    if (pathname === "/api/mcp/tokens" && req.method === "GET") {
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify({ ok: true, status: 200, tokens: [] }));
      return true;
    }
    return false;
  };
}

async function exerciseBuildModeControls(page, worldId) {
  await page.waitFor(
    (expectedWorld) =>
      window.lslApp?.getWorldId?.() === expectedWorld &&
      window.lslApp?.getMode?.() === "wizard" &&
      Boolean(document.querySelector("#wizard-theme-preset")) &&
      Boolean(document.querySelector("#wizard-hero-starter-select")) &&
      Boolean(document.querySelector("#wizard-contrast-status")) &&
      Boolean(document.querySelector("#wizard-live-preview-btn")) &&
      Boolean(document.querySelector("#wizard-record-voice-btn")),
    { args: [worldId], timeoutMs: 8000, label: `${worldId} Build Mode controls` },
  );

  // Ensure branding details drawer is open before interacting with controls inside it
  await page.eval(() => {
    const details = document.querySelector("#wizard-branding-details");
    if (details && !details.open) {
      details.open = true;
    }
  });

  // Theme preset selector
  await page.fill("#wizard-theme-preset", "classic-editorial");
  const selectedPreset = await page.eval(
    () => document.querySelector("#wizard-theme-preset")?.value || "",
  );
  assert.equal(selectedPreset, "classic-editorial");

  // Hero starter photo selector updates hero image URL input
  await page.fill("#wizard-hero-starter-select", "./assets/starters/studio-desk.webp");
  const heroInputVal = await page.eval(
    () => document.querySelector("#wizard-hero-image-url")?.value || "",
  );
  assert.equal(heroInputVal, "./assets/starters/studio-desk.webp");

  // Brand accent contrast status live validation
  await page.fill("#wizard-brand-accent", "#cccccc");
  const lowContrast = await page.text("#wizard-contrast-status");
  assert.match(lowContrast, /Low contrast/i);

  await page.fill("#wizard-brand-accent", "#1456b8");
  const okContrast = await page.text("#wizard-contrast-status");
  assert.match(okContrast, /WCAG AA contrast OK/i);

  // Live Preview button -> sandboxed iframe + Desktop/Mobile viewport toggle
  await page.click("#wizard-live-preview-btn", { label: "Live Preview" });
  await page.waitFor(
    () => Boolean(document.querySelector("#wizard-live-preview-iframe")),
    { label: "#wizard-live-preview-iframe" },
  );
  const initialPreview = await page.eval(() => {
    const frame = document.querySelector("#wizard-live-preview-iframe");
    return {
      hasSandbox: frame?.hasAttribute("sandbox") || false,
      viewport: frame?.dataset?.viewport || "",
      srcdocLen: (frame?.getAttribute("srcdoc") || "").length,
    };
  });
  assert.equal(initialPreview.hasSandbox, true, "Live preview iframe must have sandbox attribute");
  assert.equal(initialPreview.viewport, "desktop");
  assert.ok(initialPreview.srcdocLen > 100, "Live preview srcdoc must contain rendered HTML");

  await page.click("#wizard-preview-mobile-btn", { label: "Mobile Preview" });
  await page.waitFor(
    () => document.querySelector("#wizard-live-preview-iframe")?.dataset?.viewport === "mobile",
    { label: "Live preview mobile viewport" },
  );
  await page.click("#wizard-preview-desktop-btn", { label: "Desktop Preview" });
  await page.waitFor(
    () => document.querySelector("#wizard-live-preview-iframe")?.dataset?.viewport === "desktop",
    { label: "Live preview desktop viewport" },
  );

  // Tier 0 human voiceover record button remains available after mesm-tts consolidation
  const hasRecordBtn = await page.eval(() => Boolean(document.querySelector("#wizard-record-voice-btn")));
  assert.equal(hasRecordBtn, true, "Expected #wizard-record-voice-btn in Build Mode");
}

async function ensureClassicControlsOpen(page) {
  const state = await page.eval(() => ({
    classicOpen: Boolean(document.querySelector("#classic-controls-drawer")?.open),
    verbOpen: Boolean(document.querySelector("#mobile-verb-drawer")?.open),
    isMobile: window.innerWidth < 768,
  }));
  if (!state.classicOpen) {
    await page.click("#classic-controls-drawer > summary", { label: "Open Classic Controls" });
    await page.waitFor(() => Boolean(document.querySelector("#classic-controls-drawer")?.open), {
      label: "#classic-controls-drawer open",
    });
  }
  if (state.isMobile && !state.verbOpen) {
    await page.click("#mobile-verb-drawer > summary", { label: "Open SCUMM Verbs" });
    await page.waitFor(() => Boolean(document.querySelector("#mobile-verb-drawer")?.open), {
      label: "#mobile-verb-drawer open",
    });
  }
}

export function registerTests(suite) {
  suite.test({
    id: "BETA-T1-01",
    feature: 3,
    tier: 1,
    title: "leftys-bar back-alley Thinking Machines Ad poster dialog and Bar Terminal Form/Datasheet/Modern/Vintage tabs",
    tags: ["leftys-bar", "poster-dialog", "computer-dialog", "tier1"],
    fn: async () => {
      await withBrowserPage(
        { viewport: "desktop", urlPath: "/?world=leftys-bar&mode=adventure" },
        async (page) => {
          // 1. Start in The Back Alley and examine Thinking Machines Ad via hotspot
          await page.waitFor(
            () => window.lslApp?.getScene?.()?.room?.id === "back-alley",
            { label: "Back Alley initial room" },
          );
          await ensureClassicControlsOpen(page);
          await page.click('.verb-btn[data-verb="examine"]', { label: "Examine verb" });
          await page.clickByMatch("#hotspot-layer button", /Thinking Machines Ad/i, {
            label: "Thinking Machines Ad hotspot",
          });

          await page.waitFor(
            () => {
              const dialog = document.querySelector("#poster-dialog[open]");
              const img = document.querySelector("#poster-dialog-image");
              return Boolean(dialog && img && img.complete);
            },
            { label: "#poster-dialog open and poster image loaded" },
          );
          const posterInfo = await page.eval(() => {
            const img = document.querySelector("#poster-dialog-image");
            const disc = document.querySelector("#poster-dialog-disclaimer");
            const cap = document.querySelector("#poster-dialog-caption");
            return {
              imgHidden: img?.hidden ?? true,
              imgSrcAttr: img?.getAttribute("src") || "",
              imgComplete: img?.complete ?? false,
              imgWidth: img?.naturalWidth ?? 0,
              discHidden: disc?.hidden ?? true,
              discText: (disc?.textContent || "").trim(),
              capText: (cap?.textContent || "").trim(),
            };
          });
          assert.equal(posterInfo.imgHidden, false, "Poster image should be visible");
          assert.equal(
            posterInfo.imgSrcAttr,
            "./assets/posters/thinking-machines-1.webp",
            "Poster image src must point to thinking-machines-1.webp",
          );
          assert.equal(posterInfo.imgComplete, true, "Poster image must load completely");
          assert.ok(posterInfo.imgWidth > 0, "Poster image naturalWidth must be > 0");
          assert.equal(posterInfo.discHidden, false, "Poster AI disclaimer should be visible");
          assert.match(posterInfo.discText, /AI-generated/i);

          // Close poster dialog
          await page.click("#poster-close-btn", { label: "Close poster dialog" });
          await page.waitFor(
            () => !document.querySelector("#poster-dialog")?.open,
            { label: "#poster-dialog closed" },
          );

          // 2. Authenticate in The Back Alley and move west to Leftys Bar
          await ensureClassicControlsOpen(page);
          await page.click('.verb-btn[data-verb="use"]', { label: "Use verb" });
          await page.clickByMatch("#hotspot-layer button", /ID Card/i, {
            label: "The ID Card hotspot",
          });
          await page.waitFor(
            () => Boolean(window.lslApp?.getScene?.()?.flags?.authenticated),
            { label: "player authenticated after using ID Card" },
          );

          await page.fill("#parser-input", "go west");
          await page.pressKey("Enter");
          await page.waitFor(
            () => window.lslApp?.getScene?.()?.room?.id === "leftys-bar",
            { label: "Leftys Bar room after go west" },
          );

          // 3. Use Bar Terminal to open #computer-dialog on Form View
          await page.click('.verb-btn[data-verb="use"]', { label: "Use verb for Bar Terminal" });
          await page.clickByMatch("#hotspot-layer button", /Bar Terminal/i, {
            label: "Bar Terminal hotspot",
          });
          await page.waitFor(
            () => Boolean(document.querySelector("#computer-dialog[open]")),
            { label: "#computer-dialog open" },
          );

          // Verify Form View active and record stepping (Record X of N)
          await page.waitFor(
            () =>
              document.querySelector("#computer-tab-form")?.getAttribute("aria-selected") === "true" &&
              Boolean(document.querySelector('[data-computer-role="record-counter"]')),
            { label: "Computer Form View active" },
          );
          const initialCounter = (
            await page.text('[data-computer-role="record-counter"]')
          ).trim();
          const counterMatch = initialCounter.match(/^Record\s+1\s+of\s+(\d+)/);
          assert.ok(counterMatch, `Expected 'Record 1 of N', got '${initialCounter}'`);
          const totalRecords = Number(counterMatch[1]);
          assert.ok(totalRecords >= 2, `Expected >= 2 records in Leftys Bar, got ${totalRecords}`);

          await page.click('[data-computer-role="next-record"]', { label: "Next record" });
          await page.waitFor(
            () =>
              /^Record\s+2\s+of\s+\d+/.test(
                (document.querySelector('[data-computer-role="record-counter"]')?.textContent || "").trim(),
              ),
            { label: "Record 2 of N after Next" },
          );

          // Switch to Datasheet View
          await page.click("#computer-tab-datasheet", { label: "Datasheet View tab" });
          await page.waitFor(
            () =>
              document.querySelector("#computer-tab-datasheet")?.getAttribute("aria-selected") === "true" &&
              Boolean(document.querySelector('[data-computer-role="datasheet-table"]')),
            { label: "Datasheet View active" },
          );
          const rowCount = await page.eval(
            () => document.querySelectorAll('[data-computer-role="datasheet-row"]').length,
          );
          assert.ok(rowCount >= 2, `Expected >= 2 datasheet rows, got ${rowCount}`);

          // Switch to Modern Web tab and check <iframe sandbox srcdoc>
          await page.click("#computer-tab-modern", { label: "Modern Web tab" });
          await page.waitFor(
            () => Boolean(document.querySelector('iframe[data-preview-mode="modern"]')),
            { label: "Modern Web preview iframe" },
          );
          const modernFrame = await page.eval(() => {
            const iframe = document.querySelector('iframe[data-preview-mode="modern"]');
            return {
              hasSandbox: iframe?.hasAttribute("sandbox") || false,
              srcdoc: iframe?.getAttribute("srcdoc") || "",
            };
          });
          assert.equal(modernFrame.hasSandbox, true, "Modern Web iframe must have sandbox");
          assert.ok(modernFrame.srcdoc.length > 50, "Modern Web iframe must have non-empty srcdoc");

          // Switch to Vintage CRT / 1996 tab and verify CRT + 1996 Web sandboxed iframes
          await page.click("#computer-tab-vintage", { label: "Vintage CRT / 1996 tab" });
          await page.waitFor(
            () => Boolean(document.querySelector('[data-computer-role="crt-surface"]')),
            { label: "Vintage CRT surface" },
          );
          const crtFrame = await page.eval(() => {
            const iframe = document.querySelector('iframe[data-preview-mode="vintage-crt"]');
            return {
              hasSandbox: iframe?.hasAttribute("sandbox") || false,
              srcdoc: iframe?.getAttribute("srcdoc") || "",
            };
          });
          assert.equal(crtFrame.hasSandbox, true, "Vintage CRT snapshot iframe must have sandbox");
          assert.ok(crtFrame.srcdoc.length > 50, "Vintage CRT snapshot iframe must have srcdoc");

          await page.click('button[data-vintage-mode="web-1996"]', { label: "1996 Web toggle" });
          await page.waitFor(
            () => Boolean(document.querySelector('iframe[data-preview-mode="vintage-web-1996"]')),
            { label: "1996 Web preview iframe" },
          );
          const web1996Frame = await page.eval(() => {
            const iframe = document.querySelector('iframe[data-preview-mode="vintage-web-1996"]');
            return {
              hasSandbox: iframe?.hasAttribute("sandbox") || false,
              srcdoc: iframe?.getAttribute("srcdoc") || "",
            };
          });
          assert.equal(web1996Frame.hasSandbox, true, "1996 Web iframe must have sandbox");
          assert.ok(web1996Frame.srcdoc.length > 50, "1996 Web iframe must have non-empty srcdoc");

          page.assertClean("leftys-bar poster + computer dialog");
        },
      );
    },
  });

  suite.test({
    id: "BETA-T1-02",
    feature: 12,
    tier: 1,
    title: "Browse view #browse-design-select switches wikipedia, dokuwiki, c2wiki, vintage-web-1996, and vintage-crt layouts",
    tags: ["browse", "design-select", "tier1"],
    fn: async () => {
      await withBrowserPage(
        { viewport: "desktop", urlPath: "/?world=blog-wiki&mode=browse" },
        async (page) => {
          await page.waitFor(
            () => Boolean(document.querySelector("#browse-design-select")),
            { label: "#browse-design-select" },
          );

          const presets = [
            "wikipedia",
            "dokuwiki",
            "c2wiki",
            "vintage-web-1996",
            "vintage-crt",
          ];
          for (const preset of presets) {
            await page.fill("#browse-design-select", preset);
            await page.waitFor(
              (expected) => document.querySelector("#browse-view")?.dataset?.designView === expected,
              { args: [preset], label: `data-design-view=${preset}` },
            );
            const actual = await page.eval(
              () => document.querySelector("#browse-view")?.dataset?.designView || "",
            );
            assert.equal(actual, preset);
          }

          await page.fill("#browse-design-select", "");
          await page.waitFor(
            () => document.querySelector("#browse-view")?.dataset?.designView === "default",
            { label: "data-design-view=default" },
          );

          page.assertClean("browse design selector");
        },
      );
    },
  });

  suite.test({
    id: "BETA-T1-03",
    feature: 19,
    tier: 1,
    title: "blog-wiki Build Mode theme, starter hero, contrast check, live preview, and human voiceover control",
    tags: ["wizard", "blog-wiki", "build-mode", "voiceover", "tier1"],
    fn: async () => {
      await withBrowserPage(
        {
          viewport: "desktop",
          urlPath: "/?world=blog-wiki&mode=wizard",
          extraRoutes: makeBuildModeMockRoutes(),
        },
        async (page) => {
          await exerciseBuildModeControls(page, "blog-wiki");
          page.assertClean("blog-wiki build mode");
        },
      );
    },
  });

  suite.test({
    id: "BETA-T1-04",
    feature: 19,
    tier: 1,
    title: "client-homepage Build Mode theme, starter hero, contrast check, live preview, and human voiceover control",
    tags: ["wizard", "client-homepage", "build-mode", "voiceover", "tier1"],
    fn: async () => {
      await withBrowserPage(
        {
          viewport: "desktop",
          urlPath: "/?world=client-homepage&mode=wizard",
          extraRoutes: makeBuildModeMockRoutes(),
        },
        async (page) => {
          await exerciseBuildModeControls(page, "client-homepage");
          page.assertClean("client-homepage build mode");
        },
      );
    },
  });

  suite.test({
    id: "BETA-T1-05",
    feature: 17,
    tier: 1,
    title: "Mobile landscape 844x390 activates cinema fullscreen stage without top/bottom bars and allows hotspot action sheet",
    tags: ["mobile", "landscape", "fullscreen", "tier1"],
    fn: async () => {
      await withBrowserPage(
        { viewport: { width: 844, height: 390, deviceScaleFactor: 2, mobile: true }, urlPath: "/?world=leftys-bar&mode=adventure" },
        async (page) => {
          await page.waitFor(
            () => window.lslApp?.getScene?.()?.room?.id === "back-alley",
            { label: "Back Alley landscape ready" },
          );
          const layout = await page.eval(() => {
            const header = document.querySelector(".top-header");
            const tabs = document.querySelector(".mode-tabs");
            const stage = document.querySelector("#stage-frame")?.getBoundingClientRect();
            const shortcut = document.querySelector("#stage-menu-shortcut-btn");
            return {
              headerDisplay: header ? getComputedStyle(header).display : "",
              tabsDisplay: tabs ? getComputedStyle(tabs).display : "",
              stageW: stage?.width || 0,
              stageH: stage?.height || 0,
              shortcutDisplay: shortcut ? getComputedStyle(shortcut).display : "",
            };
          });
          assert.equal(layout.headerDisplay, "none", "Header must hide in 844x390 landscape cinema mode");
          assert.equal(layout.tabsDisplay, "none", "Bottom mode tabs must hide in 844x390 landscape cinema mode");
          assert.notEqual(layout.shortcutDisplay, "none", "Shortcut menu button must be accessible in landscape mode");
          assert.ok(layout.stageH >= 350 && layout.stageW > layout.stageH, `Expected fullscreen landscape stage, got ${JSON.stringify(layout)}`);

          await page.clickByMatch("#hotspot-layer button", /PowerBuilder Sign/i, {
            touch: true,
            label: "PowerBuilder Sign hotspot in landscape",
          });
          await page.waitFor(
            () => Boolean(document.querySelector("#hotspot-action-dialog[open]")),
            { label: "hotspot action sheet opens in landscape" },
          );
          await page.click("#hotspot-action-close-btn", { touch: true });
          page.assertClean("mobile landscape cinema");
        },
      );
    },
  });

  suite.test({
    id: "BETA-T1-06",
    feature: 19,
    tier: 1,
    title: "Fullscreen poster lightbox navigates Thinking Machines 3-slide gallery, zooms, and shows PowerBuilder cardboard sign close-up",
    tags: ["poster-dialog", "gallery", "powerbuilder", "tier1"],
    fn: async () => {
      await withBrowserPage(
        { viewport: "desktop", urlPath: "/?world=leftys-bar&mode=adventure" },
        async (page) => {
          await page.click('.verb-btn[data-verb="examine"]', { label: "Examine verb" });
          await page.clickByMatch("#hotspot-layer button", /Thinking Machines Ad/i);
          await page.waitFor(
            () => Boolean(document.querySelector("#poster-dialog[open]")),
            { label: "Thinking Machines poster open" },
          );
          const slide1 = await page.eval(() => ({
            counter: document.querySelector("#poster-slide-counter")?.textContent?.trim(),
            counterHidden: document.querySelector("#poster-slide-counter")?.hidden,
            src: document.querySelector("#poster-dialog-image")?.getAttribute("src"),
          }));
          assert.equal(slide1.counterHidden, false);
          assert.equal(slide1.counter, "1 / 3");
          assert.equal(slide1.src, "./assets/posters/thinking-machines-1.webp");

          await page.click("#poster-next-btn", { label: "Next poster slide" });
          const slide2Src = await page.eval(() => document.querySelector("#poster-dialog-image")?.getAttribute("src"));
          assert.equal(slide2Src, "./assets/posters/thinking-machines-2.webp");

          await page.click("#poster-zoom-btn", { label: "Zoom poster" });
          const zoomed = await page.eval(() =>
            document.querySelector("#poster-dialog-image")?.classList.contains("is-zoomed"),
          );
          assert.equal(zoomed, true);
          await page.click("#poster-close-btn");

          // Inspect PowerBuilder Sign via typed command -> opens close-up cardboard poster
          await page.fill("#parser-input", "examine cardboard sign");
          await page.pressKey("Enter");
          await page.waitFor(
            () => Boolean(document.querySelector("#poster-dialog[open]")),
            { label: "PowerBuilder Sign poster open via typed command" },
          );
          const pbInfo = await page.eval(() => ({
            src: document.querySelector("#poster-dialog-image")?.getAttribute("src"),
            caption: document.querySelector("#poster-dialog-caption")?.textContent || "",
          }));
          assert.equal(pbInfo.src, "./assets/posters/powerbuilder-sign.webp");
          assert.ok(pbInfo.caption.includes("WILL TRADE GENUINE SYBASE POWERBUILDER 6.5 LICENSES FOR A WARM MEAL"));
          await page.click("#poster-close-btn");
          page.assertClean("poster gallery & powerbuilder lightbox");
        },
      );
    },
  });

  suite.test({
    id: "BETA-T1-07",
    feature: 19,
    tier: 1,
    title: "webapp-tutorial interactive workshop guides keycard unlock, DokuWiki Web browse, and inline comment thread",
    tags: ["webapp-tutorial", "comments", "tier1"],
    fn: async () => {
      await withBrowserPage(
        { viewport: "desktop", urlPath: "/?world=webapp-tutorial&mode=adventure" },
        async (page) => {
          await page.waitFor(
            () => window.lslApp?.getScene?.()?.room?.id === "workshop-desk",
            { label: "Workshop Desk loaded" },
          );
          await ensureClassicControlsOpen(page);
          await page.click('.verb-btn[data-verb="talk"]');
          await page.clickByMatch("#hotspot-layer button", /Grace/i);
          await page.waitFor(
            () => (document.querySelector("#latest-response")?.textContent || "").includes("Step 1"),
            { label: "Grace Step 1 hint" },
          );

          await page.click('.verb-btn[data-verb="use"]');
          await page.clickByMatch("#hotspot-layer button", /Workshop Keycard/i);
          await page.waitFor(
            () => Boolean(window.lslApp?.getScene?.()?.flags?.authenticated),
            { label: "Workshop Keycard authenticated" },
          );

          await page.click("#mode-browse-btn");
          await page.waitFor(
            () => window.lslApp?.getMode?.() === "browse",
            { label: "Browse mode open in webapp-tutorial" },
          );
          await page.clickByMatch("#browse-view .record-card-title-link, #browse-view .record-card button, #browse-view .record-card a", /Building a Blog/i);
          await page.waitFor(
            () => Boolean(document.querySelector("#article-comments")),
            { label: "#article-comments rendered" },
          );
          await page.fill("#comment-author-input", "PlaywrightTester");
          await page.fill("#comment-body-input", "Interactive tutorial reply works.");
          await page.click("#comment-submit-btn");
          await page.waitFor(
            () => (document.querySelector("#article-comments")?.textContent || "").includes("Interactive tutorial reply works."),
            { label: "Posted comment appears in thread" },
          );
          page.assertClean("webapp-tutorial workshop");
        },
      );
    },
  });
}
