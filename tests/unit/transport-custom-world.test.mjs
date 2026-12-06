import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as jsEntry from "../../dist/js-entry.js";
import { LocalRacketScriptTransport } from "../../adapters/browser/web/transport.js";
import { clearState } from "../../adapters/browser/web/storage.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

const CUSTOM_ATLAS_LSL = `#lang lsl

Title is "Custom Atlas".
Default mode is "browse".
Default scope is "all".

A Entry is a kind of content.
A Entry has a text called title and a unique slug called slug and a markdown called body and a boolean called published.

Hall is a room at "/hall".
The description of Hall is "Main hall.".

Silver Seal is a thing in Hall.
The description of Silver Seal is "A silver seal.".

Atlas Alpha is an Entry in Hall with title "Atlas Alpha" and slug "atlas-alpha" and body "## 1. Overview\\n\\nAlpha text." and published true.
The description of Atlas Alpha is "Alpha entry.".

The player starts in Hall.
The player starts not authenticated.

Before creating an Entry when the player is not authenticated: refuse 401 with "Silver Seal required.".
Instead of examining Silver Seal: set authenticated to true and say "Authenticated via Silver Seal.".
Carry out creating an Entry: create an Entry and say "Created Entry.".
`;

test("LocalRacketScriptTransport preserves arbitrary non-showcase custom worldId across ensureLoaded, getBlueprint, getSitemap, runAction, and reset", async () => {
  const prevWindow = globalThis.window;
  const mockLocation = { pathname: "/", search: "", hash: "" };
  globalThis.window = {
    location: mockLocation,
    history: {
      state: null,
      replaceState(_st, _t, url) {
        const idx = String(url).indexOf("#");
        if (idx >= 0) mockLocation.hash = String(url).slice(idx);
      },
    },
  };

  try {
    const transport = new LocalRacketScriptTransport({
      loadEntry: async () => jsEntry,
    });
    const loadRes = await transport.loadCustomWorld(CUSTOM_ATLAS_LSL, "custom-atlas");
    assert.equal(loadRes.ok, true);
    assert.equal(transport.getWorldId(), "custom-atlas");

    await transport.ensureLoaded();
    assert.equal(transport.getWorldId(), "custom-atlas", "ensureLoaded must preserve custom-atlas worldId");

    const bp = await transport.getBlueprint();
    assert.equal(transport.getWorldId(), "custom-atlas", "getBlueprint must preserve custom-atlas worldId");
    assert.equal(bp.title, "Custom Atlas");

    const sitemap = await transport.getSitemap();
    assert.equal(transport.getWorldId(), "custom-atlas", "getSitemap must preserve custom-atlas worldId");
    assert.ok(sitemap.rooms.some((r) => r.id === "hall"));

    const actionRes = await transport.runAction("examine", "silver-seal", null, {});
    assert.equal(actionRes.ok, true);
    assert.equal(transport.getWorldId(), "custom-atlas", "runAction must preserve custom-atlas worldId");
    assert.equal(actionRes.scene.flags.authenticated, true);

    const resetRes = await transport.reset();
    assert.equal(resetRes.ok, true);
    assert.equal(transport.getWorldId(), "custom-atlas", "reset must preserve custom-atlas worldId");
    assert.equal(resetRes.scene.title, "Custom Atlas");
  } finally {
    await clearState("custom-atlas").catch(() => null);
    await clearState("leftys-bar").catch(() => null);
    globalThis.window = prevWindow;
  }
});

test("LocalRacketScriptTransport restores persisted custom-atlas across reload, getBlueprint before init, reset, and selectWorld", async () => {
  const prevWindow = globalThis.window;
  const mockLocation = { pathname: "/", search: "", hash: "" };
  globalThis.window = {
    location: mockLocation,
    history: {
      state: null,
      replaceState(_st, _t, url) {
        const idx = String(url).indexOf("#");
        if (idx >= 0) mockLocation.hash = String(url).slice(idx);
      },
    },
  };

  try {
    await clearState("custom-atlas");
    const t1 = new LocalRacketScriptTransport({ loadEntry: async () => jsEntry });
    const loaded = await t1.loadCustomWorld(CUSTOM_ATLAS_LSL, "custom-atlas");
    assert.equal(loaded.ok, true);
    const examRes = await t1.runAction("examine", "silver-seal", null, {});
    assert.equal(examRes.ok, true);
    assert.equal(examRes.scene.flags.authenticated, true);

    // Simulate full page reload on #world=custom-atlas&mode=browse with fresh transport
    mockLocation.hash = "#world=custom-atlas&mode=browse";
    const t2 = new LocalRacketScriptTransport({ loadEntry: async () => jsEntry });
    const initRes = await t2.init();
    assert.equal(initRes.ok, true);
    assert.equal(t2.getWorldId(), "custom-atlas");
    assert.equal(initRes.scene.title, "Custom Atlas");
    assert.equal(initRes.scene.flags.authenticated, true);

    // Calling getBlueprint() before init() on a fresh transport restores custom-atlas
    const t3 = new LocalRacketScriptTransport({ loadEntry: async () => jsEntry });
    const bp = await t3.getBlueprint();
    assert.equal(bp.worldId, "custom-atlas");
    assert.equal(bp.title, "Custom Atlas");
    assert.equal(t3.getWorldId(), "custom-atlas");

    // Reset on custom-atlas keeps custom-atlas and resets flags
    const resetRes = await t2.reset();
    assert.equal(resetRes.ok, true);
    assert.equal(t2.getWorldId(), "custom-atlas");
    assert.equal(resetRes.scene.title, "Custom Atlas");
    assert.equal(resetRes.scene.flags.authenticated, false);

    // selectWorld away to leftys-bar and back to persisted custom-atlas; missing-id returns 404
    const swLeftys = await t2.selectWorld("leftys-bar");
    assert.equal(swLeftys.ok, true);
    assert.equal(t2.getWorldId(), "leftys-bar");

    const swAtlas = await t2.selectWorld("custom-atlas");
    assert.equal(swAtlas.ok, true);
    assert.equal(t2.getWorldId(), "custom-atlas");
    assert.equal(swAtlas.scene.title, "Custom Atlas");

    const swMissing = await t2.selectWorld("missing-id");
    assert.equal(swMissing.ok, false);
    assert.equal(swMissing.status, 404);
    assert.equal(t2.getWorldId(), "custom-atlas");
  } finally {
    await clearState("custom-atlas").catch(() => null);
    await clearState("leftys-bar").catch(() => null);
    globalThis.window = prevWindow;
  }
});

test("LocalRacketScriptTransport falls back cleanly for unpersisted custom worldId on reload", async () => {
  const prevWindow = globalThis.window;
  const mockLocation = { pathname: "/", search: "", hash: "#world=unpersisted-custom&mode=browse" };
  globalThis.window = {
    location: mockLocation,
    history: {
      state: null,
      replaceState(_st, _t, url) {
        const idx = String(url).indexOf("#");
        if (idx >= 0) mockLocation.hash = String(url).slice(idx);
      },
    },
  };

  try {
    await clearState("unpersisted-custom");
    const t4 = new LocalRacketScriptTransport({ loadEntry: async () => jsEntry });
    const initRes = await t4.init();
    assert.equal(initRes.ok, true);
    assert.equal(t4.getWorldId(), "leftys-bar");

    const t5 = new LocalRacketScriptTransport({ loadEntry: async () => jsEntry });
    const bp = await t5.getBlueprint();
    assert.equal(bp.worldId, "leftys-bar");
    assert.equal(t5.getWorldId(), "leftys-bar");
  } finally {
    await clearState("unpersisted-custom").catch(() => null);
    await clearState("leftys-bar").catch(() => null);
    globalThis.window = prevWindow;
  }
});

test("transport.js has zero isCustomWorld flag and zero 'custom' checks in ensureLoaded, init, reset, or importState", () => {
  const src = fs.readFileSync(path.join(repoRoot, "adapters/browser/web/transport.js"), "utf8");
  assert.equal(/\bisCustomWorld\b/.test(src), false, "transport.js must not use isCustomWorld");

  const extractMethod = (name) => {
    const startRe = new RegExp(`async\\s+${name}\\s*\\(`);
    const m = startRe.exec(src);
    assert.ok(m, `Expected method ${name} in transport.js`);
    const braceStart = src.indexOf("{", m.index);
    let depth = 0;
    for (let i = braceStart; i < src.length; i += 1) {
      if (src[i] === "{") depth += 1;
      else if (src[i] === "}") {
        depth -= 1;
        if (depth === 0) return src.slice(braceStart, i + 1);
      }
    }
    throw new Error(`Unclosed method ${name}`);
  };

  for (const methodName of ["ensureLoaded", "init", "reset", "importState"]) {
    const body = extractMethod(methodName);
    assert.equal(
      /["'`]custom["'`]/.test(body),
      false,
      `${methodName}() in transport.js must not contain hardcoded "custom" checks`,
    );
  }
});
