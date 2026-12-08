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
  const wavBuf = makeTinyWavBuffer();
  return (req, res, reqUrl) => {
    const pathname = reqUrl.pathname;
    if (pathname === "/assets/voice/voice-manifest.json") {
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify({ version: 1, clips: {} }));
      return true;
    }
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
    if (pathname === "/api/ai/tts" && req.method === "POST") {
      res.writeHead(200, {
        "Content-Type": "audio/wav",
        "Cache-Control": "no-store",
      });
      res.end(wavBuf);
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
      Boolean(document.querySelector("#wizard-regen-voice-btn")),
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

  // Regenerate voice pack button completes with zero 404s or errors
  await page.click("#wizard-regen-voice-btn", { label: "Regenerate Site Audio" });
  await page.waitFor(
    () => {
      const btn = document.querySelector("#wizard-regen-voice-btn");
      const status = document.querySelector("#wizard-publish-status")?.textContent || "";
      return Boolean(btn && !btn.disabled && /Audio manifest refreshed/i.test(status));
    },
    { timeoutMs: 8000, label: "Voice pack regeneration status" },
  );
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
          await page.click('.verb-btn[data-verb="examine"]', { label: "Examine verb" });
          await page.clickByMatch("#hotspot-layer button", /Thinking Machines Ad/i, {
            label: "Thinking Machines Ad hotspot",
          });

          await page.waitFor(
            () => Boolean(document.querySelector("#poster-dialog[open]")),
            { label: "#poster-dialog open" },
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
    title: "blog-wiki Build Mode theme, starter hero, contrast check, live preview, and voice regen with zero voice-manifest 404s",
    tags: ["wizard", "blog-wiki", "build-mode", "voice-pack", "tier1"],
    fn: async () => {
      await withBrowserPage(
        {
          viewport: "desktop",
          urlPath: "/?world=blog-wiki&mode=wizard",
          extraRoutes: makeBuildModeMockRoutes(),
        },
        async (page) => {
          await exerciseBuildModeControls(page, "blog-wiki");
          const diag = page.getDiagnostics();
          const voice404s = diag.expectedProbe404s.filter((r) =>
            String(r.url || "").includes("voice-manifest.json"),
          );
          assert.deepEqual(voice404s, [], "Expected zero voice-manifest.json 404s");
          page.assertClean("blog-wiki build mode");
        },
      );
    },
  });

  suite.test({
    id: "BETA-T1-04",
    feature: 19,
    tier: 1,
    title: "client-homepage Build Mode theme, starter hero, contrast check, live preview, and voice regen with zero voice-manifest 404s",
    tags: ["wizard", "client-homepage", "build-mode", "voice-pack", "tier1"],
    fn: async () => {
      await withBrowserPage(
        {
          viewport: "desktop",
          urlPath: "/?world=client-homepage&mode=wizard",
          extraRoutes: makeBuildModeMockRoutes(),
        },
        async (page) => {
          await exerciseBuildModeControls(page, "client-homepage");
          const diag = page.getDiagnostics();
          const voice404s = diag.expectedProbe404s.filter((r) =>
            String(r.url || "").includes("voice-manifest.json"),
          );
          assert.deepEqual(voice404s, [], "Expected zero voice-manifest.json 404s");
          page.assertClean("client-homepage build mode");
        },
      );
    },
  });
}
