import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createStageController } from "../../adapters/browser/web/stage/renderer.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const WEB_DIR = path.join(REPO_ROOT, "adapters", "browser", "web");
const POSTERS_DIR = path.join(WEB_DIR, "assets", "posters");

function assertValidWebp(filePath, minBytes = 10_000) {
  assert.equal(fs.existsSync(filePath), true, `Missing WebP file: ${filePath}`);
  const buf = fs.readFileSync(filePath);
  assert.ok(buf.byteLength >= minBytes, `${filePath} too small (${buf.byteLength} bytes)`);
  assert.equal(buf.subarray(0, 4).toString("ascii"), "RIFF");
  assert.equal(buf.subarray(8, 12).toString("ascii"), "WEBP");
}

function createCanvasMock() {
  const calls = [];
  const ctx = {
    imageSmoothingEnabled: false,
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
    clearRect(...args) {
      calls.push(["clearRect", ...args]);
    },
    fillRect(...args) {
      calls.push(["fillRect", ...args]);
    },
    strokeRect(...args) {
      calls.push(["strokeRect", ...args]);
    },
    drawImage(...args) {
      calls.push(["drawImage", ...args]);
    },
    beginPath() {},
    ellipse() {},
    arc() {},
    fill() {},
    save() {},
    restore() {},
  };
  return {
    calls,
    canvas: {
      width: 1280,
      height: 720,
      style: {},
      classList: { add() {} },
      setAttribute() {},
      getContext() {
        return ctx;
      },
    },
  };
}

test("Matching close-up WebP posters exist and scripts/check-retro-posters.rkt protects them", () => {
  assertValidWebp(path.join(POSTERS_DIR, "flopperus-sign.webp"), 40_000);
  assertValidWebp(path.join(POSTERS_DIR, "flopperus-sign-noir.webp"), 40_000);
  assertValidWebp(path.join(POSTERS_DIR, "os2-neon-billboard.webp"), 40_000);

  const output = execFileSync(
    process.execPath,
    [path.join(REPO_ROOT, "scripts/run-racket.mjs"), "racket", path.join(REPO_ROOT, "scripts/check-retro-posters.rkt")],
    {
      cwd: REPO_ROOT,
      encoding: "utf8",
    },
  );
  assert.ok(output.includes("verified"));
  assertValidWebp(path.join(POSTERS_DIR, "flopperus-sign.webp"), 40_000);
  assertValidWebp(path.join(POSTERS_DIR, "os2-neon-billboard.webp"), 40_000);
});

test("manifest.json and sw.js configure aligned SCI/Noir posterMounts and lazy runtime caching", () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(WEB_DIR, "assets", "manifest.json"), "utf8"),
  );
  const swText = fs.readFileSync(path.join(WEB_DIR, "sw.js"), "utf8");
  assert.ok(
    swText.includes("assets\\/(?:tts|posters|nsfw\\/img)\\/") && swText.includes("handleStaleWhileRevalidate"),
    "sw.js should cache poster and catalog assets lazily on first fetch via handleStaleWhileRevalidate",
  );

  for (const key of ["alley", "back-alley", "bar", "leftys-bar", "vip", "vip-lounge", "flopperus-loft"]) {
    const room = manifest.rooms[key];
    assert.ok(Array.isArray(room.posterMounts) && room.posterMounts.length >= 1, `${key} needs SCI posterMounts`);
    const noirMounts = room.styles?.noir?.posterMounts;
    assert.ok(Array.isArray(noirMounts) && noirMounts.length >= 1, `${key} needs Noir posterMounts`);
    for (const mount of [...room.posterMounts, ...noirMounts]) {
      assert.ok(typeof mount.thingId === "string" && mount.thingId.length > 0);
      assert.ok(mount.x >= 0 && mount.x <= 1 && mount.y >= 0 && mount.y <= 1);
      assert.ok(mount.w > 0 && mount.w <= 1 && mount.h > 0 && mount.h <= 1);
      assert.ok(mount.mode === "always" || mount.mode === "override-only");
    }
  }

  const noirLoftSign = manifest.rooms["flopperus-loft"].styles.noir.posterMounts.find(
    (m) => m.thingId === "floppies-r-us-sign",
  );
  assert.equal(noirLoftSign?.closeupSrc, "./assets/posters/flopperus-sign-noir.webp");
});

test("stage/renderer.js composites always mounts and updates live when poster overrides are set", async () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(WEB_DIR, "assets", "manifest.json"), "utf8"),
  );
  const { canvas, calls } = createCanvasMock();
  const stage = createStageController({
    canvas,
    manifest,
    reducedMotion: true,
    loadImageImpl: async (src) => ({ src, naturalWidth: 960, naturalHeight: 1200 }),
  });

  await stage.init();
  const alleySnap = await stage.setRoom("back-alley", { ambient: false });
  assert.ok(alleySnap.lastRenderOrder.includes("plate"));
  assert.ok(alleySnap.lastRenderOrder.includes("poster-mounts"));
  const alleyDrawnSrcs = calls.filter((c) => c[0] === "drawImage").map((c) => c[1]?.src);
  assert.ok(alleyDrawnSrcs.includes("./assets/posters/os2-warp-ad.webp"));
  assert.ok(alleyDrawnSrcs.includes("./assets/posters/thinking-machines-1.webp"));

  // Larry's Office uses mode: "override-only" cleanly until customized
  calls.length = 0;
  const officeSnap = await stage.setRoom("flopperus-loft", { ambient: false });
  assert.equal(officeSnap.lastRenderOrder.includes("poster-mounts"), false);
  await stage.setGraphicsStyle("noir");
  assert.equal(stage.getPosterCloseUpUrl("floppies-r-us-sign"), "./assets/posters/flopperus-sign-noir.webp");

  calls.length = 0;
  const customDataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const overriddenSnap = stage.setPosterOverrides({ "floppies-r-us-sign": customDataUrl });
  // Allow lazy override image load promise to resolve cleanly
  await new Promise((resolve) => setTimeout(resolve, 20));
  const afterLoadSnap = stage.getState();
  assert.ok(overriddenSnap.initialized);
  assert.ok(afterLoadSnap.lastRenderOrder.includes("poster-mounts"));
  const loftDrawnSrcs = calls.filter((c) => c[0] === "drawImage").map((c) => c[1]?.src);
  assert.ok(loftDrawnSrcs.includes(customDataUrl));

  stage.destroy();
});
