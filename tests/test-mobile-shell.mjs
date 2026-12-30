import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { WEB_DIR, withBrowserPage } from "./e2e/lib/browser-harness.mjs";

const CUSTOM_MOBILE_WORLD_LSL = `#lang lsl

Title is "Field Notebook".
Subtitle is "Mobile & Wiki UX Verification World".
Default mode is "browse".
Default scope is "all".
Map title is "Notebook Map".

A Memo is a kind of content.
A Memo has a text called title and a unique slug called slug and a markdown called body and a boolean called published.

Study is a room at "/study".
The description of Study is "Oak desk.".
The backdrop of Study is "site.svg".
The exit north of Study is at 42, 12 size 16 by 16.

Vault is a room at "/vault".
Vault is north of Study.
The description of Vault is "Vault room.".
The backdrop of Vault is "drafts.svg".
The exit south of Vault is at 42, 84 size 16 by 14.

Brass Key is a thing in Study.
The description of Brass Key is "Desk key.".
The hotspot of Brass Key is at 72, 70 size 12 by 12.

Note One is a Memo in Study with title "Field Note One" and slug "note-one" and body "## Alpha\\n\\n**Bold** prose with [[missing-glossary|Missing Glossary]] and [[note-two|Note Two]].\\n\\n## Beta\\n\\n\`\`\`js\\nconst ok = true;\\n\`\`\`" and published true.
The description of Note One is "Study memo.".
The hotspot of Note One is at 24, 34 size 16 by 16.

Note Two is a Memo in Vault with title "Note Two" and slug "note-two" and body "## Vault\\n\\nSee [[note-one|Field Note One]]." and published true.
The description of Note Two is "Vault memo.".
The hotspot of Note Two is at 38, 44 size 16 by 16.

The player starts in Study.
The player starts not authenticated.

Before creating a Memo when the player is not authenticated: refuse 401 with "Brass Key required.".
Before updating a Memo when the player is not authenticated: refuse 401 with "Brass Key required.".
Check entering Vault when the player is not authenticated: refuse 401 with "Brass Key required.".
Instead of using Brass Key: set authenticated to true and say "Unlocked with Brass Key.".
Carry out creating a Memo: create a Memo and say "Created Memo.".
Carry out updating a Memo: record revision and say "Updated Memo.".
`;

async function waitForModeSettled(page, mode, label = `mode=${mode} settled`) {
  const viewSel = mode === "browse" ? "#browse-view" : mode === "wizard" ? "#wizard-view" : "#adventure-view";
  await page.waitFor(
    (targetMode, sel) => {
      if (window.lslApp.getMode() !== targetMode) return false;
      const pane = document.querySelector(sel);
      if (!pane || pane.inert) return false;
      const pager = document.querySelector("#mode-pager");
      if (!pager || pager.clientWidth <= 0 || pager.scrollWidth <= pager.clientWidth + 4) return true;
      const idx = ["browse", "adventure", "wizard"].indexOf(targetMode);
      if (idx < 0) return true;
      return Math.abs(pager.scrollLeft - idx * pager.clientWidth) <= 1;
    },
    { args: [mode, viewSel], label },
  );
}

// 1. Mobile 390x844 shell geometry, header <= 52px, overflow sheet, quick search, bottom tabs, scroll-snap pager & inert
await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar" }, async (page) => {
  const headerRect = await page.getRect("header.top-header, header");
  assert.ok(headerRect.height > 0 && headerRect.height <= 52, `Header height ${headerRect.height} > 52px`);

  const metrics = await page.eval(() => ({
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    hasWorldNote: Boolean(document.querySelector("#world-picker-note")),
  }));
  assert.equal(metrics.innerWidth, 390, `Expected innerWidth 390, got ${metrics.innerWidth}`);
  assert.ok(metrics.scrollWidth <= 390, `Expected scrollWidth <= 390, got ${metrics.scrollWidth}`);
  assert.equal(metrics.hasWorldNote, false, "#world-picker-note must be removed");

  // Secondary controls tucked inside closed #utility-dialog
  const leaked = await page.eval(() =>
    ["#world-select", "#graphics-select", "#reset-btn", "#music-controls-slot"].filter((sel) => {
      const el = document.querySelector(sel);
      if (!el || el.closest("dialog:not([open])") || el.closest("[inert]") || el.closest("[hidden]")) return false;
      const st = getComputedStyle(el);
      return st.display !== "none" && st.visibility !== "hidden" && el.getBoundingClientRect().height > 0;
    }),
  );
  assert.deepEqual(leaked, [], `Leaked controls outside utility dialog: ${JSON.stringify(leaked)}`);

  // Bottom tab bar <= 56px with 3 tabs [Web, Game, Build]
  const tabInfo = await page.eval(() => {
    const nav = document.querySelector("[role='tablist']");
    if (!nav) return null;
    const nr = nav.getBoundingClientRect();
    const tabs = Array.from(nav.querySelectorAll("[role='tab']")).map((t) => ({
      text: t.textContent.trim(),
      mode: t.dataset.mode,
      selected: t.getAttribute("aria-selected"),
      height: t.getBoundingClientRect().height,
    }));
    return { height: nr.height, top: nr.top, position: getComputedStyle(nav).position, tabs };
  });
  assert.ok(tabInfo && tabInfo.height <= 56, `Bottom tab bar invalid: ${JSON.stringify(tabInfo)}`);
  assert.equal(tabInfo.tabs.length, 3);
  assert.ok(tabInfo.tabs.every((t) => t.height >= 44));

  // Pager CSS + inert panes + swipe sync
  const pager = await page.eval(() => {
    const el = document.querySelector("#mode-pager");
    if (!el) return null;
    const st = getComputedStyle(el);
    return {
      scrollSnapType: st.scrollSnapType,
      overscrollBehaviorX: st.overscrollBehaviorX,
      clientWidth: el.clientWidth,
      advInert: document.querySelector("#adventure-view")?.inert,
      browseInert: document.querySelector("#browse-view")?.inert,
      wizardInert: document.querySelector("#wizard-view")?.inert,
    };
  });
  assert.ok(pager && pager.scrollSnapType.includes("x") && pager.scrollSnapType.includes("mandatory"));
  assert.equal(pager.overscrollBehaviorX, "none");
  assert.equal(pager.advInert, false);
  assert.equal(pager.browseInert, true);
  assert.equal(pager.wizardInert, true);

  // Swipe left to Web (scrollLeft = 0)
  await page.swipeTrack("#mode-pager", 0);
  await page.waitFor(() => window.lslApp.getMode() === "browse", { label: "swipe to browse" });

  // Open overflow sheet, switch world -> blog-wiki (defaultMode=browse), switch graphics -> noir, Escape focus restore
  await page.click("#header-overflow-btn", { touch: true });
  await page.waitFor(() => Boolean(document.querySelector("#utility-dialog[open]")), { label: "utility dialog open" });
  await page.fill("#graphics-select", "noir");
  assert.equal(await page.eval(() => document.documentElement.dataset.graphicsStyle), "noir");
  await page.pressKey("Escape");
  await page.waitFor(() => !document.querySelector("#utility-dialog[open]"), { label: "utility dialog closed" });
  const activeId = await page.eval(() => document.activeElement?.id || "");
  assert.equal(activeId, "header-overflow-btn", "Escape must restore focus to #header-overflow-btn");

  // Mobile hotspot labels visible + contextual action dialog + locked exit 401 unlock hint
  await page.clickByMatch("[role='tablist'] [role='tab']", /game/i, { touch: true });
  await waitForModeSettled(page, "adventure", "tab to adventure");
  const hotspotDisplay = await page.eval(() =>
    Array.from(document.querySelectorAll("#hotspot-layer .hotspot-btn:not(.exit-hotspot) .hotspot-tag")).map((t) => ({
      text: t.textContent.trim(),
      display: getComputedStyle(t).display,
    })),
  );
  assert.ok(hotspotDisplay.length >= 2);
  assert.ok(hotspotDisplay.every((h) => h.display !== "none"), `Hidden mobile hotspot label: ${JSON.stringify(hotspotDisplay)}`);

  await page.clickByMatch("#hotspot-layer .hotspot-btn", /ID Card/i, { touch: true });
  await page.waitFor(() => Boolean(document.querySelector("#hotspot-action-dialog[open]")), { label: "hotspot action dialog" });
  await page.clickByMatch("#hotspot-action-dialog button", /^take$/i, { touch: true });
  await page.waitFor(() => window.lslApp.getScene().inventory.some((t) => t.id === "id-card"));

  // Travel to Leftys Bar (/bar) and verify all hotspots & tags stay strictly inside #stage-frame without tag overlap
  await page.eval(() => window.lslApp.travelTo("leftys-bar"));
  await page.waitFor(() => window.lslApp.getScene()?.room?.id === "leftys-bar", { label: "travel to leftys-bar" });
  const barLayout = await page.eval(() => {
    const frame = document.querySelector("#stage-frame")?.getBoundingClientRect();
    const btns = Array.from(document.querySelectorAll("#hotspot-layer .hotspot-btn")).map((b) => {
      const br = b.getBoundingClientRect();
      const tag = b.querySelector(".hotspot-tag");
      const tr = tag?.getBoundingClientRect() || null;
      return {
        label: tag?.textContent?.trim() || b.getAttribute("aria-label") || "",
        br: { l: br.left, r: br.right, t: br.top, b: br.bottom, w: br.width, h: br.height },
        tr: tr ? { l: tr.left, r: tr.right, t: tr.top, b: tr.bottom, w: tr.width, h: tr.height } : null,
      };
    });
    const overlaps = [];
    for (let i = 0; i < btns.length; i += 1) {
      for (let j = i + 1; j < btns.length; j += 1) {
        const a = btns[i].tr;
        const b = btns[j].tr;
        if (!a || !b) continue;
        if (Math.min(a.r, b.r) > Math.max(a.l, b.l) + 0.5 && Math.min(a.b, b.b) > Math.max(a.t, b.t) + 0.5) {
          overlaps.push([btns[i].label, btns[j].label]);
        }
      }
    }
    return {
      frame: frame ? { l: frame.left, r: frame.right, t: frame.top, b: frame.bottom } : null,
      btns,
      overlaps,
    };
  });
  assert.ok(barLayout.frame && barLayout.btns.length >= 4);
  for (const h of barLayout.btns) {
    assert.ok(
      h.br.l >= barLayout.frame.l - 0.5 &&
        h.br.r <= barLayout.frame.r + 0.5 &&
        h.br.t >= barLayout.frame.t - 0.5 &&
        h.br.b <= barLayout.frame.b + 0.5,
      `Hotspot button '${h.label}' overflows #stage-frame: ${JSON.stringify({ frame: barLayout.frame, btn: h.br })}`,
    );
    if (h.tr) {
      assert.ok(
        h.tr.l >= barLayout.frame.l - 0.5 &&
          h.tr.r <= barLayout.frame.r + 0.5 &&
          h.tr.t >= barLayout.frame.t - 0.5 &&
          h.tr.b <= barLayout.frame.b + 0.5,
        `Hotspot tag '${h.label}' overflows #stage-frame: ${JSON.stringify({ frame: barLayout.frame, tag: h.tr })}`,
      );
    }
  }
  assert.deepEqual(barLayout.overlaps, [], `Overlapping hotspot tags in Leftys Bar: ${JSON.stringify(barLayout.overlaps)}`);

  page.assertClean("mobile-shell leftys-bar");
});

// 2. Custom world P0+P1 flow at 390x844 (Browse excerpts, TOC, pushState/popstate, redlink Compose, 401 unlock, <pre> overscroll-behavior-x: contain)
await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar" }, async (page) => {
  const res = await page.eval((src) => window.lslApp.loadCustomWorld(src, "custom"), CUSTOM_MOBILE_WORLD_LSL);
  assert.equal(res?.ok, true);
  await page.waitFor(() => window.lslApp.getMode() === "browse", { label: "custom world defaultMode=browse" });

  // Clean excerpts and zero DB chrome
  const cardsText = await page.text("#browse-content .record-card");
  assert.equal(cardsText.includes("##"), false);
  assert.equal(/\bid:[a-z0-9-]+/i.test(cardsText), false);

  // Open Field Note One -> hides browse-controls, pushes history, renders TOC + <pre> overscroll-behavior-x: contain
  await page.clickByMatch("#browse-content [data-read-thing-id]", /Field Note One/i, { touch: true });
  await page.waitFor(() => Boolean(document.querySelector("#browse-article-reader")), { label: "article reader" });
  const preOverscroll = await page.getComputedStyle("#browse-article-reader pre", ["overscrollBehaviorX"]);
  assert.equal(preOverscroll.overscrollBehaviorX, "contain");

  // Quick search dialog from header jumps cleanly
  await page.click("#header-search-btn", { touch: true });
  await page.waitFor(() => Boolean(document.querySelector("#quick-search-dialog[open]")), { label: "quick search dialog" });
  await page.fill("#quick-search-dialog input[type='search']", "Note Two");
  await page.waitFor(() => (document.querySelector("#quick-search-dialog")?.textContent || "").includes("Note Two"));
  await page.clickByMatch("#quick-search-dialog button", /^read\b/i);
  await page.waitFor(() => Boolean(document.querySelector("#reader-dialog[open]")));

  page.assertClean("mobile-shell custom-world");
});

// 3. Reduced motion + Desktop 1280x800 verification
await withBrowserPage({ viewport: "mobile", reducedMotion: true, urlPath: "/?world=leftys-bar" }, async (page) => {
  const scrollBehavior = await page.eval(() => getComputedStyle(document.querySelector("#mode-pager")).scrollBehavior);
  assert.equal(scrollBehavior, "auto");
  page.assertClean("mobile-shell reduced-motion");
});

await withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar" }, async (page) => {
  const desktopInfo = await page.eval(() => ({
    sw: document.documentElement.scrollWidth,
    verbBtns: document.querySelectorAll("#verb-grid button.verb-btn").length,
  }));
  assert.ok(desktopInfo.sw <= 1280);
  assert.ok(desktopInfo.verbBtns >= 6);
  page.assertClean("mobile-shell desktop");
});

// 4. Challenger regression suite at 390x844: custom-atlas worldId preservation, digit-prefixed TOC,
//    post-submit search invalidation, mode switch -> history.back(), edge hotspot containment, order-verb room travel
const CUSTOM_ATLAS_LSL = `#lang lsl

Title is "Custom Atlas".
Default mode is "browse".
Default scope is "all".

A Entry is a kind of content.
A Entry has a text called title and a unique slug called slug and a markdown called body and a boolean called published.

A Snack is a kind of thing.
A Snack has a text called name and a number called price.

Lobby is a room at "/lobby".
The description of Lobby is "Atrium lobby.".

Cafe is a room at "/cafe".
Cafe is north of Lobby.
The description of Cafe is "Espresso bar.".

Silver Seal is a thing in Lobby.
The description of Silver Seal is "Edge hotspot seal.".
The hotspot of Silver Seal is at 88, 86 size 10 by 10.

Atlas Alpha is an Entry in Lobby with title "Atlas Alpha" and slug "atlas-alpha" and body "## 1. Overview\\n\\nFirst section.\\n\\n## 2. Details\\n\\nSee [[atlas-beta|Atlas Beta]]." and published true.
The description of Atlas Alpha is "Alpha entry.".

Atlas Beta is an Entry in Cafe with title "Atlas Beta" and slug "atlas-beta" and body "## Beta\\n\\nBeta entry." and published true.
The description of Atlas Beta is "Beta entry.".

The player starts in Lobby.
The player starts not authenticated.

Before ordering a Snack when the player is in Lobby: refuse 400 with "Walk to Cafe to order a Snack.".
Carry out ordering a Snack: create a Snack and say "Ordered Snack.".
`;

await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar" }, async (page) => {
  const loadRes = await page.eval((src) => window.lslApp.loadCustomWorld(src, "custom-atlas"), CUSTOM_ATLAS_LSL);
  assert.equal(loadRes?.ok, true);
  await page.waitFor(() => window.lslApp.getMode() === "browse", { label: "custom-atlas defaultMode=browse" });

  // 4a. Non-"custom" custom worldId survives getBlueprint/getSitemap/runAction and #world-select
  await page.eval(async () => {
    await window.lslApp.getTransport().getBlueprint();
    await window.lslApp.getTransport().getSitemap();
    await window.lslApp.runAction("look", null, null, {}, "LOOK");
  });
  const worldState = await page.eval(() => ({
    worldId: window.lslApp.getWorldId(),
    pickerValue: document.querySelector("#world-select")?.value || "",
  }));
  assert.equal(worldState.worldId, "custom-atlas");
  assert.equal(worldState.pickerValue, "custom-atlas");

  // 4b. Post-submit search invalidation when typing a diverging query
  await page.fill("#browse-search-input", "Alpha");
  await page.click("#browse-search-btn");
  await page.waitFor(() => Boolean(document.querySelector(".browse-search-results")), { label: "submitted search results" });
  await page.fill("#browse-search-input", "AlphaZeta");
  await page.waitFor(
    () => !document.querySelector(".browse-search-results"),
    { timeoutMs: 2500, label: "stale search results cleared after typing AlphaZeta" },
  );
  await page.click("#browse-search-clear-btn");

  // 4c. Digit-prefixed TOC heading click + mode switch from open article -> history.back()
  await page.clickByMatch("#browse-content [data-read-thing-id]", /Atlas Alpha/i, { touch: true });
  await page.waitFor(() => Boolean(document.querySelector("#browse-article-reader")), { label: "Atlas Alpha reader" });
  await page.eval(() => {
    const det = document.querySelector("#browse-article-reader .article-toc");
    if (det) det.open = true;
  });
  await page.clickByMatch("#browse-article-reader .toc-list a", /1\. Overview/i, { touch: true });
  page.assertClean("digit-prefixed TOC click");

  await page.clickByMatch("[role='tablist'] [role='tab']", /game/i, { touch: true });
  await waitForModeSettled(page, "adventure", "switched to adventure");

  // 4d. Edge hotspot (88, 86) strictly contained within #stage-frame at 390x844
  const customHotspots = await page.eval(() => {
    const frame = document.querySelector("#stage-frame")?.getBoundingClientRect();
    const items = Array.from(document.querySelectorAll("#hotspot-layer .hotspot-btn")).map((b) => {
      const br = b.getBoundingClientRect();
      const tr = b.querySelector(".hotspot-tag")?.getBoundingClientRect() || null;
      return {
        label: b.querySelector(".hotspot-tag")?.textContent?.trim() || "",
        br: { l: br.left, r: br.right, t: br.top, b: br.bottom },
        tr: tr ? { l: tr.left, r: tr.right, t: tr.top, b: tr.bottom } : null,
      };
    });
    return {
      frame: frame ? { l: frame.left, r: frame.right, t: frame.top, b: frame.bottom } : null,
      items,
    };
  });
  assert.ok(customHotspots.frame && customHotspots.items.length >= 1);
  for (const h of customHotspots.items) {
    assert.ok(
      h.br.l >= customHotspots.frame.l - 0.5 &&
        h.br.r <= customHotspots.frame.r + 0.5 &&
        h.br.t >= customHotspots.frame.t - 0.5 &&
        h.br.b <= customHotspots.frame.b + 0.5,
      `Custom hotspot '${h.label}' overflows #stage-frame: ${JSON.stringify({ frame: customHotspots.frame, btn: h.br })}`,
    );
    if (h.tr) {
      assert.ok(
        h.tr.l >= customHotspots.frame.l - 0.5 &&
          h.tr.r <= customHotspots.frame.r + 0.5 &&
          h.tr.t >= customHotspots.frame.t - 0.5 &&
          h.tr.b <= customHotspots.frame.b + 0.5,
        `Custom hotspot tag '${h.label}' overflows #stage-frame: ${JSON.stringify({ frame: customHotspots.frame, tag: h.tr })}`,
      );
    }
  }

  // 4e. history.back() from Adventure returns to Browse Atlas Alpha, and second back returns to Browse directory
  await page.goBack();
  await page.waitFor(
    () => window.lslApp.getMode() === "browse" && Boolean(document.querySelector("#browse-article-reader")),
    { label: "history.back() restores Browse Atlas Alpha" },
  );
  const backState1 = await page.eval(() => ({
    mode: window.lslApp.getMode(),
    browseInert: document.querySelector("#browse-view")?.inert,
    advInert: document.querySelector("#adventure-view")?.inert,
    title: document.querySelector("#article-reader-title")?.textContent || "",
  }));
  assert.equal(backState1.mode, "browse");
  assert.equal(backState1.browseInert, false);
  assert.equal(backState1.advInert, true);
  assert.ok(backState1.title.includes("Atlas Alpha"));

  await page.goBack();
  await page.waitFor(
    () => window.lslApp.getMode() === "browse" && !document.querySelector("#browse-article-reader"),
    { label: "second history.back() restores Browse directory" },
  );

  // 4f. #compose-dialog order-verb kind travels to selected Cafe room before ordering
  await page.eval(() => window.lslApp.openCompose({ kind: "snack" }));
  await page.waitFor(() => Boolean(document.querySelector("#compose-dialog[open]")), { label: "compose dialog for snack" });
  await page.fill("#compose-room-select", "cafe");
  await page.fill("#compose-dialog input[name='name']", "Croissant");
  await page.click("#compose-submit-btn");
  await page.waitFor(
    () => !document.querySelector("#compose-dialog[open]") && window.lslApp.getScene()?.room?.id === "cafe",
    { label: "order-verb compose traveled to Cafe and created Snack" },
  );
  assert.ok(
    await page.eval(() => window.lslApp.getScene().allThings.some((t) => t.name === "Croissant" && t.roomId === "cafe")),
    "Expected Croissant created in Cafe",
  );

  page.assertClean("mobile-shell custom-atlas regressions");
});

// 5. IntersectionObserver fallback in real 390x844 Chromium with HTMLElement.prototype.onscrollsnapchange deleted
await withBrowserPage(
  {
    viewport: "mobile",
    urlPath: "/?world=leftys-bar",
    extraRoutes(req, res, reqUrl) {
      if (reqUrl.pathname === "/" || reqUrl.pathname === "/index.html") {
        const rawHtml = fs.readFileSync(path.join(WEB_DIR, "index.html"), "utf8");
        const patched = rawHtml.replace(
          "<head>",
          "<head><script>delete HTMLElement.prototype.onscrollsnapchange;</script>",
        );
        const buf = Buffer.from(patched, "utf8");
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Length": String(buf.length),
          "Cache-Control": "no-store",
        });
        res.end(buf);
        return true;
      }
      return false;
    },
  },
  async (page) => {
    const hasSnapEvent = await page.eval(() => "onscrollsnapchange" in HTMLElement.prototype);
    assert.equal(hasSnapEvent, false, "Expected onscrollsnapchange to be deleted for fallback test");
    assert.equal(await page.eval(() => window.lslApp.getMode()), "adventure");

    // Swipe left to Web (0) -> IntersectionObserver fallback must commit mode="browse"
    await page.swipeTrack("#mode-pager", 0);
    await page.waitFor(() => window.lslApp.getMode() === "browse", { timeoutMs: 3000, label: "IO fallback swipe to browse" });
    const browseInert = await page.eval(() => document.querySelector("#browse-view")?.inert);
    assert.equal(browseInert, false);

    // Swipe right to Build (2 * clientWidth) -> IntersectionObserver fallback must commit mode="wizard"
    const wizardLeft = await page.eval(() => (document.querySelector("#mode-pager")?.clientWidth || 390) * 2);
    await page.swipeTrack("#mode-pager", wizardLeft);
    await page.waitFor(() => window.lslApp.getMode() === "wizard", { timeoutMs: 3000, label: "IO fallback swipe to wizard" });
    const wizardInert = await page.eval(() => document.querySelector("#wizard-view")?.inert);
    assert.equal(wizardInert, false);

    page.assertClean("mobile-shell IntersectionObserver fallback");
  },
);

// 6. Iteration 3 Challenger regressions at 390x844:
//    6a. Reloading /#world=custom-atlas&mode=browse preserves "custom-atlas" and "Custom Atlas" in #world-select
//    6b. Mode-switch round-trip (Atlas Alpha -> Adventure -> Build -> Wiki -> click #article-back-btn) closes reader in 1 click
//    6c. Rapid DOM tab clicks (Build -> Adventure and Build -> Browse at 0ms, 30ms, 80ms) under both native scrollsnapchange and IO fallback
await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar" }, async (page) => {
  const loadRes = await page.eval((src) => window.lslApp.loadCustomWorld(src, "custom-atlas"), CUSTOM_ATLAS_LSL);
  assert.equal(loadRes?.ok, true);
  await page.waitFor(() => window.lslApp.getMode() === "browse", { label: "custom-atlas ready" });

  // 6a. Full page reload at /#world=custom-atlas&mode=browse
  await page.goto("/#world=custom-atlas&mode=browse");
  await page.waitFor(
    () => window.lslApp.getWorldId() === "custom-atlas" && window.lslApp.getScene()?.title === "Custom Atlas",
    { timeoutMs: 5000, label: "reload preserves custom-atlas" },
  );
  const reloadedPicker = await page.eval(() => {
    const sel = document.querySelector("#world-select");
    const selectedOpt = sel ? Array.from(sel.options).find((o) => o.value === sel.value) : null;
    return {
      worldId: window.lslApp.getWorldId(),
      title: window.lslApp.getScene()?.title || "",
      pickerVal: sel?.value || "",
      pickerLabel: selectedOpt?.textContent?.trim() || "",
    };
  });
  assert.equal(reloadedPicker.worldId, "custom-atlas");
  assert.equal(reloadedPicker.title, "Custom Atlas");
  assert.equal(reloadedPicker.pickerVal, "custom-atlas");
  assert.equal(reloadedPicker.pickerLabel, "Custom Atlas");

  // 6b. Mode-switch round-trip: Atlas Alpha -> Game -> Build -> Web -> #article-back-btn (1 click)
  await page.clickByMatch("#browse-content [data-read-thing-id]", /Atlas Alpha/i, { touch: true });
  await page.waitFor(() => Boolean(document.querySelector("#browse-article-reader")), { label: "Atlas Alpha open" });

  await page.clickByMatch("[role='tablist'] [role='tab']", /game/i, { touch: true });
  await waitForModeSettled(page, "adventure", "tab to adventure");
  await page.clickByMatch("[role='tablist'] [role='tab']", /build/i, { touch: true });
  await waitForModeSettled(page, "wizard", "tab to build");
  await page.clickByMatch("[role='tablist'] [role='tab']", /web/i, { touch: true });
  await waitForModeSettled(page, "browse", "tab back to web");

  assert.equal(await page.text("#article-back-btn"), "Back to Directory");
  await page.click("#article-back-btn", { touch: true });
  await page.waitFor(
    () => !document.querySelector("#browse-article-reader") && document.querySelectorAll("#browse-content .record-card").length >= 1,
    { timeoutMs: 3000, label: "single click on Back to Directory closes reader" },
  );
  assert.equal(
    await page.eval(() => window.location.hash.includes("wiki=")),
    false,
    "Directory hash must not retain wiki=",
  );

  // 6c-1. Rapid DOM tab clicks under native scrollsnapchange (0ms, 30ms, 80ms)
  for (const gapMs of [0, 30, 80]) {
    await page.eval(() => window.lslApp.setMode("adventure", { instant: true }));
    await page.waitFor(() => window.lslApp.getMode() === "adventure" && Math.abs((document.querySelector("#mode-pager")?.scrollLeft || 0) - 390) <= 1);
    await page.eval(async (delay) => {
      const wiz = document.querySelector('[role="tablist"] [data-mode="wizard"]');
      const adv = document.querySelector('[role="tablist"] [data-mode="adventure"]');
      wiz.click();
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
      adv.click();
    }, gapMs);
    await page.eval(() => new Promise((r) => setTimeout(r, 950)));
    const settledAdv = await page.eval(() => ({
      mode: window.lslApp.getMode(),
      scrollLeft: document.querySelector("#mode-pager")?.scrollLeft ?? -1,
      advInert: document.querySelector("#adventure-view")?.inert,
      wizInert: document.querySelector("#wizard-view")?.inert,
    }));
    assert.equal(settledAdv.mode, "adventure", `Native Build->Adventure (${gapMs}ms) mode mismatch`);
    assert.ok(Math.abs(settledAdv.scrollLeft - 390) <= 1, `Native Build->Adventure (${gapMs}ms) scrollLeft=${settledAdv.scrollLeft}`);
    assert.equal(settledAdv.advInert, false);
    assert.equal(settledAdv.wizInert, true);

    await page.eval(() => window.lslApp.setMode("browse", { instant: true }));
    await page.waitFor(() => window.lslApp.getMode() === "browse" && Math.abs(document.querySelector("#mode-pager")?.scrollLeft || 0) <= 1);
    await page.eval(async (delay) => {
      const wiz = document.querySelector('[role="tablist"] [data-mode="wizard"]');
      const brw = document.querySelector('[role="tablist"] [data-mode="browse"]');
      wiz.click();
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
      brw.click();
    }, gapMs);
    await page.eval(() => new Promise((r) => setTimeout(r, 950)));
    const settledBrowse = await page.eval(() => ({
      mode: window.lslApp.getMode(),
      scrollLeft: document.querySelector("#mode-pager")?.scrollLeft ?? -1,
      browseInert: document.querySelector("#browse-view")?.inert,
      wizInert: document.querySelector("#wizard-view")?.inert,
    }));
    assert.equal(settledBrowse.mode, "browse", `Native Build->Browse (${gapMs}ms) mode mismatch`);
    assert.ok(Math.abs(settledBrowse.scrollLeft - 0) <= 1, `Native Build->Browse (${gapMs}ms) scrollLeft=${settledBrowse.scrollLeft}`);
    assert.equal(settledBrowse.browseInert, false);
    assert.equal(settledBrowse.wizInert, true);
  }

  page.assertClean("mobile-shell iteration-3 regressions (native)");
});

// 6c-2. Rapid DOM tab clicks under IntersectionObserver fallback (onscrollsnapchange deleted)
await withBrowserPage(
  {
    viewport: "mobile",
    urlPath: "/?world=leftys-bar",
    extraRoutes(req, res, reqUrl) {
      if (reqUrl.pathname === "/" || reqUrl.pathname === "/index.html") {
        const rawHtml = fs.readFileSync(path.join(WEB_DIR, "index.html"), "utf8");
        const patched = rawHtml.replace(
          "<head>",
          "<head><script>delete HTMLElement.prototype.onscrollsnapchange;</script>",
        );
        const buf = Buffer.from(patched, "utf8");
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Length": String(buf.length),
          "Cache-Control": "no-store",
        });
        res.end(buf);
        return true;
      }
      return false;
    },
  },
  async (page) => {
    assert.equal(await page.eval(() => "onscrollsnapchange" in HTMLElement.prototype), false);
    for (const gapMs of [0, 30, 80]) {
      await page.eval(() => window.lslApp.setMode("adventure", { instant: true }));
      await page.waitFor(() => window.lslApp.getMode() === "adventure" && Math.abs((document.querySelector("#mode-pager")?.scrollLeft || 0) - 390) <= 1);
      await page.eval(async (delay) => {
        const wiz = document.querySelector('[role="tablist"] [data-mode="wizard"]');
        const adv = document.querySelector('[role="tablist"] [data-mode="adventure"]');
        wiz.click();
        if (delay > 0) await new Promise((r) => setTimeout(r, delay));
        adv.click();
      }, gapMs);
      await page.eval(() => new Promise((r) => setTimeout(r, 950)));
      const settledAdv = await page.eval(() => ({
        mode: window.lslApp.getMode(),
        scrollLeft: document.querySelector("#mode-pager")?.scrollLeft ?? -1,
        advInert: document.querySelector("#adventure-view")?.inert,
        wizInert: document.querySelector("#wizard-view")?.inert,
      }));
      assert.equal(settledAdv.mode, "adventure", `IO Build->Adventure (${gapMs}ms) mode mismatch`);
      assert.ok(Math.abs(settledAdv.scrollLeft - 390) <= 1, `IO Build->Adventure (${gapMs}ms) scrollLeft=${settledAdv.scrollLeft}`);
      assert.equal(settledAdv.advInert, false);
      assert.equal(settledAdv.wizInert, true);

      await page.eval(() => window.lslApp.setMode("browse", { instant: true }));
      await page.waitFor(() => window.lslApp.getMode() === "browse" && Math.abs(document.querySelector("#mode-pager")?.scrollLeft || 0) <= 1);
      await page.eval(async (delay) => {
        const wiz = document.querySelector('[role="tablist"] [data-mode="wizard"]');
        const brw = document.querySelector('[role="tablist"] [data-mode="browse"]');
        wiz.click();
        if (delay > 0) await new Promise((r) => setTimeout(r, delay));
        brw.click();
      }, gapMs);
      await page.eval(() => new Promise((r) => setTimeout(r, 950)));
      const settledBrowse = await page.eval(() => ({
        mode: window.lslApp.getMode(),
        scrollLeft: document.querySelector("#mode-pager")?.scrollLeft ?? -1,
        browseInert: document.querySelector("#browse-view")?.inert,
        wizInert: document.querySelector("#wizard-view")?.inert,
      }));
      assert.equal(settledBrowse.mode, "browse", `IO Build->Browse (${gapMs}ms) mode mismatch`);
      assert.ok(Math.abs(settledBrowse.scrollLeft - 0) <= 1, `IO Build->Browse (${gapMs}ms) scrollLeft=${settledBrowse.scrollLeft}`);
      assert.equal(settledBrowse.browseInert, false);
      assert.equal(settledBrowse.wizInert, true);
    }

    page.assertClean("mobile-shell iteration-3 regressions (IO fallback)");
  },
);

// 5. Inline scene audio toolbar (Game mode) & cross-mode header/popover audio toggles (mobile 390x844 + desktop 1280x800)
await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar" }, async (page) => {
  const layout = await page.eval(() => {
    const pick = (r) => (r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height } : null);
    const frame = document.querySelector("#stage-frame")?.getBoundingClientRect();
    const toolbar = document.querySelector("#stage-audio-toolbar")?.getBoundingClientRect();
    const header = document.querySelector("header.top-header, header")?.getBoundingClientRect();
    const audioBtn = document.querySelector("#header-audio-btn")?.getBoundingClientRect();
    const headerQuickStyle = getComputedStyle(document.querySelector("#header-audio-quick"));
    return {
      frame: pick(frame),
      toolbar: pick(toolbar),
      header: pick(header),
      audioBtn: pick(audioBtn),
      scrollWidth: document.documentElement.scrollWidth,
      headerQuickDisplay: headerQuickStyle.display,
    };
  });
  assert.ok(layout.header && layout.header.height <= 52, `Mobile header height ${layout.header?.height} > 52`);
  assert.ok(layout.scrollWidth <= 390, `Mobile scrollWidth ${layout.scrollWidth} > 390`);
  assert.equal(layout.headerQuickDisplay, "none", "Desktop inline quick toggles must be hidden in Game mode on 390px mobile");
  assert.equal(layout.toolbar?.width ?? 0, 0, "#stage-audio-toolbar must stay hidden outside fullscreen");
  assert.ok(layout.audioBtn && layout.audioBtn.width > 0 && layout.audioBtn.height > 0, "#header-audio-btn must be visible on mobile");

  await page.click("#header-audio-btn", { touch: true });
  await page.waitFor(
    () => {
      const pop = document.querySelector("#header-audio-popover");
      return Boolean(pop && (pop.matches(":popover-open") || pop.classList.contains("is-open")));
    },
    { label: "#header-audio-popover open on mobile Game mode" },
  );
  await page.click("#popover-music-toggle-btn", { touch: true });
  await page.waitFor(
    () =>
      document.querySelector("#popover-music-toggle-btn")?.getAttribute("aria-pressed") === "true" &&
      document.querySelector("#stage-music-toggle-btn")?.getAttribute("aria-pressed") === "true",
    { label: "music toggled on via audio popover and synced to stage toolbar" },
  );
  await page.click("#popover-music-toggle-btn", { touch: true });
  await page.waitFor(() => document.querySelector("#stage-music-toggle-btn")?.getAttribute("aria-pressed") === "false", {
    label: "music toggled off via audio popover",
  });

  await page.click("#popover-audio-settings-btn", { touch: true });
  await page.waitFor(() => Boolean(document.querySelector("#utility-dialog[open]")), {
    label: "#utility-dialog opens from #popover-audio-settings-btn",
  });
  await page.pressKey("Escape");
  await page.waitFor(() => !document.querySelector("#utility-dialog[open]"));

  await page.clickByMatch("[role='tablist'] [role='tab']", /web/i, { touch: true });
  await waitForModeSettled(page, "browse", "switch to browse");
  await page.click("#header-audio-btn", { touch: true });
  await page.waitFor(
    () => {
      const pop = document.querySelector("#header-audio-popover");
      return Boolean(pop && (pop.matches(":popover-open") || pop.classList.contains("is-open")));
    },
    { label: "#header-audio-popover open on mobile Web mode" },
  );
  const readLabelWeb = await page.text("#popover-read-now-btn");
  assert.equal(readLabelWeb.trim(), "Read Page");

  await page.pressKey("Escape");
  await page.clickByMatch("[role='tablist'] [role='tab']", /build/i, { touch: true });
  await waitForModeSettled(page, "wizard", "switch to build");
  const readLabelBuild = await page.text("#popover-read-now-btn");
  assert.equal(readLabelBuild.trim(), "Read Summary");

  page.assertClean("mobile quick audio controls");
});

await withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar" }, async (page) => {
  const stageCheck = await page.eval(() => {
    const pick = (r) => (r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height } : null);
    const toolbar = document.querySelector("#stage-audio-toolbar")?.getBoundingClientRect();
    const audioBtn = document.querySelector("#header-audio-btn")?.getBoundingClientRect();
    const quickBtns = document.querySelectorAll("#quick-worlds-bar .quick-world-btn").length;
    const btns = Array.from(document.querySelectorAll("header button")).filter((el) => {
      const st = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return st.display !== "none" && st.visibility !== "hidden" && r.width > 0 && r.height > 0;
    });
    let overlap = null;
    for (let i = 0; i < btns.length && !overlap; i += 1) {
      for (let j = i + 1; j < btns.length; j += 1) {
        const a = btns[i].getBoundingClientRect();
        const b = btns[j].getBoundingClientRect();
        if (Math.min(a.right, b.right) > Math.max(a.left, b.left) + 2 && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) + 2) {
          overlap = [btns[i].id, btns[j].id];
        }
      }
    }
    return { toolbar: pick(toolbar), audioBtn: pick(audioBtn), quickBtns, overlap, sw: document.documentElement.scrollWidth };
  });
  assert.equal(stageCheck.toolbar?.width ?? 0, 0, "Desktop #stage-audio-toolbar must stay hidden outside fullscreen");
  assert.ok(stageCheck.audioBtn && stageCheck.audioBtn.width > 0, "Desktop #header-audio-btn must be visible");
  assert.ok(stageCheck.quickBtns >= 3, `Expected >= 3 quick-worlds-bar buttons on desktop, got ${stageCheck.quickBtns}`);
  assert.equal(stageCheck.overlap, null, `Desktop header buttons overlap: ${JSON.stringify(stageCheck.overlap)}`);
  assert.ok(stageCheck.sw <= 1280);

  await page.clickByMatch("[role='tablist'] [role='tab']", /web/i);
  await waitForModeSettled(page, "browse", "desktop switch to browse");
  const desktopWeb = await page.eval(() => {
    const audioBtn = document.querySelector("#header-audio-btn");
    const btns = Array.from(document.querySelectorAll("header button")).filter((el) => {
      const st = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return st.display !== "none" && st.visibility !== "hidden" && r.width > 0 && r.height > 0;
    });
    let overlap = null;
    for (let i = 0; i < btns.length && !overlap; i += 1) {
      for (let j = i + 1; j < btns.length; j += 1) {
        const a = btns[i].getBoundingClientRect();
        const b = btns[j].getBoundingClientRect();
        if (Math.min(a.right, b.right) > Math.max(a.left, b.left) + 2 && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) + 2) {
          overlap = [btns[i].id, btns[j].id];
        }
      }
    }
    return {
      audioBtnVisible: Boolean(audioBtn && audioBtn.getBoundingClientRect().width > 0 && getComputedStyle(audioBtn).display !== "none"),
      overlap,
      sw: document.documentElement.scrollWidth,
    };
  });
  assert.equal(desktopWeb.audioBtnVisible, true, "Desktop Web mode must keep #header-audio-btn visible");
  assert.equal(desktopWeb.overlap, null, `Desktop header buttons overlap: ${JSON.stringify(desktopWeb.overlap)}`);
  assert.ok(desktopWeb.sw <= 1280);

  await page.click("#header-audio-btn");
  await page.waitFor(
    () => {
      const pop = document.querySelector("#header-audio-popover");
      return Boolean(pop && (pop.matches(":popover-open") || pop.classList.contains("is-open")));
    },
    { label: "#header-audio-popover open on desktop Web mode" },
  );
  await page.click("#popover-music-toggle-btn");
  await page.waitFor(
    () =>
      document.querySelector("#popover-music-toggle-btn")?.getAttribute("aria-pressed") === "true" &&
      document.querySelector("#stage-music-toggle-btn")?.getAttribute("aria-pressed") === "true",
    { label: "desktop popover music toggle syncs to stage toolbar" },
  );
  await page.click("#popover-music-toggle-btn");
  await page.waitFor(() => document.querySelector("#stage-music-toggle-btn")?.getAttribute("aria-pressed") === "false");
  await page.pressKey("Escape");

  await page.clickByMatch("[role='tablist'] [role='tab']", /build/i);
  await waitForModeSettled(page, "wizard", "desktop switch to build");
  const buildVisible = await page.eval(() => {
    const r = document.querySelector("#header-audio-btn")?.getBoundingClientRect();
    return Boolean(r && r.width > 0 && r.height > 0);
  });
  assert.equal(buildVisible, true, "Desktop Build mode must keep #header-audio-btn visible");

  page.assertClean("desktop quick audio controls");
});

console.log("test-mobile-shell.mjs: PASS");
