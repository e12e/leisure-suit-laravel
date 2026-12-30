import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_STAGE_WIDTH,
  DEFAULT_STAGE_HEIGHT,
  DEFAULT_GRAPHICS_STYLE,
  GRAPHICS_STYLES,
  ROOM_MOTIFS,
  PROP_ICONS,
  hasManifestRoom,
  inferRoomMotif,
  inferPropIcon,
  isSafeBackdropUrl,
  renderProceduralBackdrop,
  renderPropClipart,
  normalizeGraphicsStyle,
  resolveStylePlate,
  resolveStyleForeground,
  resolveStyleEffectName,
  resolveStyleSpriteMeta,
  renderNoirCinematicGrade,
  loadStageManifest,
  resolveRoomConfig,
  percentToStageCoords,
  stageCoordsToPercent,
  computeDepthScale,
  isPointInPolygon,
  clampToWalkPolygon,
  segmentInsidePolygon,
  buildWalkWaypoints,
  computeSpriteFrameRect,
  computeSpriteDrawBox,
  computeHotspotOverlayRect,
  computeExitHotspotRect,
  createParticles,
  stepParticles,
  renderParticles,
  createStageController,
  createSciStage,
} from "../adapters/browser/web/stage.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");
const webDir = path.join(repoRoot, "adapters", "browser", "web");
const manifestPath = path.join(webDir, "assets", "manifest.json");

const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));

function createSeededRng(seed = 1337) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function createFakeScheduler() {
  let now = 1000;
  let nextId = 1;
  const rafCallbacks = new Map();
  const timeoutCallbacks = new Map();

  return {
    nowImpl: () => now,
    advance(ms) {
      now += ms;
    },
    requestAnimationFrameImpl(cb) {
      const id = nextId++;
      rafCallbacks.set(id, cb);
      return id;
    },
    cancelAnimationFrameImpl(id) {
      rafCallbacks.delete(id);
    },
    setTimeoutImpl(cb) {
      const id = nextId++;
      timeoutCallbacks.set(id, cb);
      return id;
    },
    clearTimeoutImpl(id) {
      timeoutCallbacks.delete(id);
    },
    flushNextFrame(dtMs = 32) {
      now += dtMs;
      const batch = [...rafCallbacks.entries()];
      rafCallbacks.clear();
      for (const [, cb] of batch) {
        cb(now);
      }
      return batch.length;
    },
    pendingCount() {
      return rafCallbacks.size + timeoutCallbacks.size;
    },
  };
}

function createFakeMatchMedia(initialMatches = false) {
  const listeners = new Set();
  const mql = {
    media: "(prefers-reduced-motion: reduce)",
    matches: initialMatches,
    addEventListener(type, fn) {
      if (type === "change") {
        listeners.add(fn);
      }
    },
    removeEventListener(type, fn) {
      if (type === "change") {
        listeners.delete(fn);
      }
    },
    dispatchChange(matches) {
      mql.matches = matches;
      for (const fn of [...listeners]) {
        fn({ matches, media: mql.media });
      }
    },
    listenerCount() {
      return listeners.size;
    },
  };
  return {
    matchMedia: () => mql,
    mql,
  };
}

function createRecordingCanvasAndStageFrame() {
  const drawImageCalls = [];
  const ops = [];

  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
    imageSmoothingEnabled: true,
    save() {
      ops.push({ op: "save" });
    },
    restore() {
      ops.push({ op: "restore" });
    },
    clearRect(x, y, w, h) {
      ops.push({ op: "clearRect", x, y, w, h });
    },
    fillRect(x, y, w, h) {
      ops.push({ op: "fillRect", x, y, w, h, fillStyle: ctx.fillStyle });
    },
    beginPath() {},
    moveTo(x, y) {
      ops.push({ op: "moveTo", x, y });
    },
    lineTo(x, y) {
      ops.push({ op: "lineTo", x, y });
    },
    arc(x, y, radius, startAngle, endAngle) {
      ops.push({ op: "arc", x, y, radius, startAngle, endAngle });
    },
    ellipse(x, y, rx, ry, rot, startAngle, endAngle) {
      ops.push({ op: "ellipse", x, y, rx, ry, rot, startAngle, endAngle });
    },
    fill() {},
    stroke() {},
    drawImage(img, ...args) {
      drawImageCalls.push({
        src: img?.src || "<unknown>",
        args,
        imageSmoothingEnabled: ctx.imageSmoothingEnabled,
      });
      ops.push({
        op: "drawImage",
        src: img?.src || "<unknown>",
        args,
        imageSmoothingEnabled: ctx.imageSmoothingEnabled,
      });
    },
  };

  const attrs = new Map();
  const children = [];
  const hotspotLayer = { id: "hotspot-layer", parentNode: null };
  const stageFrame = {
    dataset: {},
    children,
    querySelector(sel) {
      if (sel === "#hotspot-layer") {
        return hotspotLayer;
      }
      if (sel === "canvas.stage-canvas" || sel === "canvas") {
        return children.find((c) => c.tagName === "CANVAS") || null;
      }
      return null;
    },
    insertBefore(newNode, refNode) {
      const idx = children.indexOf(refNode);
      if (idx >= 0) {
        children.splice(idx, 0, newNode);
      } else {
        children.push(newNode);
      }
      newNode.parentNode = stageFrame;
      return newNode;
    },
    append(node) {
      children.push(node);
      node.parentNode = stageFrame;
    },
    ownerDocument: {
      createElement(tag) {
        const el = {
          tagName: tag.toUpperCase(),
          className: "",
          width: 0,
          height: 0,
          parentNode: null,
          style: {},
          classList: {
            set: new Set(),
            add(name) {
              this.set.add(name);
            },
          },
          setAttribute(name, val) {
            attrs.set(name, String(val));
          },
          getAttribute(name) {
            return attrs.get(name) ?? null;
          },
          getContext(kind) {
            return kind === "2d" ? ctx : null;
          },
        };
        return el;
      },
    },
  };
  hotspotLayer.parentNode = stageFrame;
  children.push(hotspotLayer);

  return { stageFrame, hotspotLayer, ctx, drawImageCalls, ops };
}

// 1. Verify manifest rooms, backdrop aliases, .lsl room IDs, and asset files on disk
assert.equal(manifest.stageWidth, DEFAULT_STAGE_WIDTH);
assert.equal(manifest.stageHeight, DEFAULT_STAGE_HEIGHT);

const expectedRoomKeys = [
  "alley",
  "back-alley",
  "bar",
  "leftys-bar",
  "vip",
  "vip-lounge",
  "blog",
  "site",
  "wiki",
  "drafts",
  "linkedin",
  "lobby",
  "rolodex",
  "cv",
];

for (const key of expectedRoomKeys) {
  const room = resolveRoomConfig(manifest, key);
  assert.ok(room, `Room key ${key} must resolve`);
  assert.equal(room.id, key);
  for (const assetRel of [room.plate.webp, room.plate.png, room.svgFallback, room.foreground]) {
    if (assetRel) {
      assert.ok(
        assetRel.startsWith("./assets/"),
        `Asset path must be relative ./assets/...: ${assetRel}`,
      );
      const diskPath = path.join(webDir, assetRel.slice(2));
      const stat = await fs.stat(diskPath);
      assert.ok(stat.isFile() && stat.size > 0, `Asset must exist on disk: ${diskPath}`);
    }
  }
}

assert.ok(manifest.sprites.larry.src.startsWith("./assets/"));
const spriteDiskStat = await fs.stat(path.join(webDir, manifest.sprites.larry.src.slice(2)));
assert.ok(spriteDiskStat.isFile() && spriteDiskStat.size > 0);

for (const [aliasFile, targetRoomId] of Object.entries(manifest.backdropAliases)) {
  const resolved = resolveRoomConfig(manifest, aliasFile);
  assert.equal(resolved.id, targetRoomId, `Backdrop alias ${aliasFile} should resolve to ${targetRoomId}`);
}

const lslWorldRoomMappings = [
  [{ id: "back-alley", backdrop: "alley.svg", route: "/alley" }, "back-alley"],
  [{ id: "leftys-bar", backdrop: "bar.svg", route: "/bar" }, "leftys-bar"],
  [{ id: "vip-lounge", backdrop: "vip.svg", route: "/vip" }, "vip-lounge"],
  [{ id: "editorial-desk", backdrop: "site.svg", route: "/site" }, "site"],
  [{ id: "wiki-archive", backdrop: "wiki.svg", route: "/wiki" }, "wiki"],
  [{ id: "drafts-archive", backdrop: "drafts.svg", route: "/drafts" }, "drafts"],
  [{ id: "networking-lobby", backdrop: "lobby.svg", route: "/lobby" }, "lobby"],
  [{ id: "contact-rolodex", backdrop: "rolodex.svg", route: "/rolodex" }, "rolodex"],
  [{ id: "cv-studio", backdrop: "cv.svg", route: "/cv" }, "cv"],
  [{ id: "editorial-desk", backdrop: "", route: "/site" }, "site"],
  [{ id: "nonexistent-room", backdrop: "missing.svg", route: "/missing" }, "back-alley"],
];

for (const [roomInput, expectedId] of lslWorldRoomMappings) {
  const resolved = resolveRoomConfig(manifest, { room: roomInput });
  assert.equal(
    resolved.id,
    expectedId,
    `Scene room ${JSON.stringify(roomInput)} should resolve to ${expectedId}`,
  );
}

// 2. Verify loadStageManifest with mock fetch
{
  const loaded = await loadStageManifest("./assets/manifest.json", async (url) => {
    assert.equal(url, "./assets/manifest.json");
    return { ok: true, status: 200, async json() { return manifest; } };
  });
  assert.equal(loaded.defaultRoom, "back-alley");
  await assert.rejects(
    loadStageManifest("./assets/missing.json", async () => ({ ok: false, status: 404 })),
    /HTTP 404/,
  );
}

// 3. Coordinate transforms & monotonic Y-depth scaling
{
  const p = percentToStageCoords(50, 82, 1280, 720);
  assert.equal(p.x, 640);
  assert.equal(p.y, 590.4);
  const back = stageCoordsToPercent(p.x, p.y, 1280, 720);
  assert.ok(Math.abs(back.x - 50) < 1e-9);
  assert.ok(Math.abs(back.y - 82) < 1e-9);

  const barBounds = manifest.rooms["leftys-bar"].walkBounds;
  assert.equal(computeDepthScale(barBounds.yMin - 15, barBounds), barBounds.scaleMin);
  assert.equal(computeDepthScale(barBounds.yMax + 10, barBounds), barBounds.scaleMax);
  let prevScale = -Infinity;
  for (let y = barBounds.yMin; y <= barBounds.yMax; y += 1) {
    const s = computeDepthScale(y, barBounds);
    assert.ok(s > prevScale, `Depth scale must increase strictly at y=${y}: ${s} <= ${prevScale}`);
    prevScale = s;
  }
}

// 4. Polygon containment, clamping, and non-convex waypoint routing
{
  const alleyPoly = manifest.rooms["back-alley"].walkPolygon;
  const inside = clampToWalkPolygon(50, 82, alleyPoly);
  assert.equal(inside.clamped, false);
  assert.deepEqual({ x: inside.x, y: inside.y }, { x: 50, y: 82 });

  const outsideTop = clampToWalkPolygon(50, 25, alleyPoly);
  assert.equal(outsideTop.clamped, true);
  assert.ok(
    isPointInPolygon(outsideTop.x, outsideTop.y, alleyPoly),
    "Clamped exterior point must lie on or inside polygon",
  );
  assert.ok(outsideTop.y >= 72, "Projected top wall point should clamp to floor top edge");

  const nonConvexPoly = [
    [10, 70],
    [40, 70],
    [40, 85],
    [60, 85],
    [60, 70],
    [90, 70],
    [90, 95],
    [10, 95],
  ];
  const waypoints = buildWalkWaypoints({ x: 20, y: 74 }, { x: 80, y: 74 }, nonConvexPoly, [], { x: 50, y: 90 });
  assert.ok(waypoints.length >= 3, "Non-convex path should insert intermediate hub waypoint");
  for (const wp of waypoints) {
    assert.ok(isPointInPolygon(wp.x, wp.y, nonConvexPoly), `Waypoint (${wp.x}, ${wp.y}) must be in polygon`);
  }
}

// 5. Sprite frame rect, draw box, hotspot rects, and all 5 particle presets
{
  const larryMeta = manifest.sprites.larry;
  const fWalkLeft2 = computeSpriteFrameRect(larryMeta, "walk-left", 2);
  assert.equal(fWalkLeft2.frameIndex, 10);
  assert.equal(fWalkLeft2.sx, 128);
  assert.equal(fWalkLeft2.sy, 192);
  assert.equal(fWalkLeft2.sw, 64);
  assert.equal(fWalkLeft2.sh, 96);

  const box = computeSpriteDrawBox(50, 81, manifest.rooms["leftys-bar"], larryMeta, 1280, 720);
  assert.ok(box.scale > 0.72 && box.scale < 1.05);
  assert.ok(Math.abs(box.anchorX - 640) < 1e-6);
  assert.ok(Math.abs(box.dx + box.dw * 0.5 - box.anchorX) < 1e-6);
  assert.ok(Math.abs(box.dy + box.dh * 0.92 - box.anchorY) < 1e-6);

  const staticHs = computeHotspotOverlayRect(
    { id: "id-card" },
    { "id-card": { x: 72, y: 78, w: 14, h: 12 } },
    0,
  );
  assert.deepEqual(staticHs, { x: 72, y: 78, w: 14, h: 12 });
  const dynamicHs = computeHotspotOverlayRect({ id: "drink-1" }, {}, 1);
  assert.deepEqual(dynamicHs, { x: 49, y: 56, w: 11, h: 12 });
  assert.equal(
    computeExitHotspotRect("west", 0, {
      west: { x: 3, y: 32, w: 11, h: 46, label: "Door -> Bar" },
    }).label,
    "Door -> Bar",
  );
  assert.equal(computeExitHotspotRect("south", 0, null).x, 4);

  for (const [presetName, effectCfg] of Object.entries(manifest.effects)) {
    const initial = createParticles(effectCfg, 1280, 720, createSeededRng(42));
    assert.equal(initial.length, effectCfg.count, `Particle count mismatch for ${presetName}`);
    const next = stepParticles(initial, effectCfg, 0.05, 1280, 720);
    assert.equal(next.length, effectCfg.count);
    assert.notDeepEqual(next, initial, `stepParticles must advance ${presetName}`);
  }
}

// 6. .webp -> .svg fallback loading + 5-layer z-order (foreground occlusion AFTER sprite)
{
  const { stageFrame, hotspotLayer, drawImageCalls } = createRecordingCanvasAndStageFrame();
  const scheduler = createFakeScheduler();
  const { matchMedia } = createFakeMatchMedia(false);
  const loadedSrcs = [];

  const controller = createSciStage({
    stageFrame,
    manifest,
    matchMedia,
    ...scheduler,
    rng: createSeededRng(7),
    async loadImageImpl(src) {
      loadedSrcs.push(src);
      if (src.endsWith(".webp")) {
        throw new Error(`Simulated WebP failure for ${src}`);
      }
      return { src, width: 1280, height: 720 };
    },
  });

  const canvas = controller.getCanvas();
  assert.ok(canvas, "Stage controller should create and attach <canvas>");
  assert.equal(canvas.getAttribute("aria-hidden"), "true");
  assert.equal(canvas.width, 1280);
  assert.equal(canvas.height, 720);
  assert.ok(
    stageFrame.children.indexOf(canvas) < stageFrame.children.indexOf(hotspotLayer),
    "<canvas> must be inserted before #hotspot-layer",
  );

  // Test Leftys Bar (.webp fails -> .svg fallback, bar-fg.png after larry-sheet.png)
  await controller.setScene(
    {
      room: { id: "leftys-bar", backdrop: "bar.svg", route: "/bar", hotspots: {} },
      things: [{ id: "lefty", name: "Lefty" }],
    },
    { ambient: false },
  );

  assert.equal(stageFrame.dataset.stageReady, "true");
  assert.ok(loadedSrcs.includes("./assets/bar-plate.webp"));
  assert.ok(loadedSrcs.includes("./assets/bar.svg"));

  assert.equal(drawImageCalls.length, 3);
  assert.equal(drawImageCalls[0].src, "./assets/bar.svg");
  assert.equal(drawImageCalls[1].src, "./assets/larry-sheet.png");
  assert.equal(drawImageCalls[1].imageSmoothingEnabled, false);
  assert.equal(drawImageCalls[2].src, "./assets/bar-fg.png");

  // Test VIP Lounge (vip-fg.png strictly after larry-sheet.png)
  drawImageCalls.length = 0;
  await controller.setScene(
    {
      room: { id: "vip-lounge", backdrop: "vip.svg", route: "/vip", hotspots: {} },
      things: [],
    },
    { ambient: false },
  );

  assert.equal(drawImageCalls.length, 3);
  assert.equal(drawImageCalls[0].src, "./assets/vip.svg");
  assert.equal(drawImageCalls[1].src, "./assets/larry-sheet.png");
  assert.equal(drawImageCalls[2].src, "./assets/vip-fg.png");

  controller.destroy();
  assert.equal(scheduler.pendingCount(), 0);
}

// 6b. blog-wiki & tiny-linkedin rooms resolve & render .webp plates without foreground
{
  const { stageFrame, drawImageCalls } = createRecordingCanvasAndStageFrame();
  const scheduler = createFakeScheduler();
  const { matchMedia } = createFakeMatchMedia(false);
  const controller = createSciStage({
    stageFrame,
    manifest,
    matchMedia,
    ...scheduler,
    rng: createSeededRng(7),
    async loadImageImpl(src) {
      return { src, width: 1280, height: 720 };
    },
  });

  drawImageCalls.length = 0;
  await controller.setScene({
    room: { id: "editorial-desk", backdrop: "site.svg", route: "/site", hotspots: {} },
    things: [{ id: "table-of-contents", name: "Table of Contents" }],
  });
  assert.equal(controller.getState().roomId, "site");
  assert.equal(drawImageCalls[0].src, "./assets/blog-plate.webp");
  assert.equal(drawImageCalls[1].src, "./assets/larry-sheet.png");

  drawImageCalls.length = 0;
  await controller.setScene(
    {
      room: { id: "networking-lobby", backdrop: "lobby.svg", route: "/lobby", hotspots: {} },
      things: [{ id: "yellow-pages", name: "Yellow Pages" }],
    },
    { ambient: false },
  );
  assert.equal(controller.getState().roomId, "lobby");
  assert.equal(drawImageCalls[0].src, "./assets/linkedin-plate.webp");
  assert.equal(drawImageCalls[1].src, "./assets/larry-sheet.png");

  controller.destroy();
  assert.equal(scheduler.pendingCount(), 0);
}

// 7. walkTo animation (4-frame walk cycle + depth scale) vs prefers-reduced-motion: reduce (zero timers)
{
  const { stageFrame } = createRecordingCanvasAndStageFrame();
  const scheduler = createFakeScheduler();
  const { matchMedia, mql } = createFakeMatchMedia(false);
  const walkEvents = [];
  const stepFrames = [];

  const controller = createStageController({
    stageFrame,
    manifest,
    matchMedia,
    ...scheduler,
    rng: createSeededRng(99),
    async loadImageImpl(src) {
      return { src, width: 1280, height: 720 };
    },
    onWalkComplete(snapshot) {
      walkEvents.push(snapshot);
    },
  });

  await controller.setRoom("leftys-bar", { spawn: { x: 25, y: 74 }, ambient: true });
  assert.ok(scheduler.pendingCount() >= 1, "Ambient loop should be active when motion is allowed");

  const walkRightPromise = controller.walkTo(82, 88, {
    speedPctPerSec: 120,
    onStep(snap) {
      stepFrames.push({
        anim: snap.animation,
        frameIndex: snap.frameIndex,
        scale: snap.scale,
        y: snap.position.y,
      });
    },
  });

  let guard = 0;
  while (controller.getState().walking && guard < 100) {
    scheduler.flushNextFrame(50);
    guard += 1;
  }
  const arrivedRight = await walkRightPromise;
  assert.equal(arrivedRight.animation, "idle");
  assert.equal(arrivedRight.frameIndex, 0);
  assert.ok(Math.abs(arrivedRight.position.x - 82) < 0.01);
  assert.ok(Math.abs(arrivedRight.position.y - 88) < 0.01);
  assert.equal(walkEvents.length, 1);

  const walkingSteps = stepFrames.filter((s) => s.anim === "walk-right");
  assert.ok(walkingSteps.length >= 2, "Expected walk-right animation frames during traversal");
  assert.ok(
    walkingSteps.every((s) => s.frameIndex >= 4 && s.frameIndex <= 7),
    "walk-right frames must come from row 1 (indices 4..7)",
  );
  assert.ok(
    walkingSteps[walkingSteps.length - 1].scale > walkingSteps[0].scale,
    "Depth scale should increase while walking forward in Y",
  );

  // Walk left and verify row 2 frame indices 8..11
  stepFrames.length = 0;
  const walkLeftPromise = controller.walkTo(24, 76, {
    speedPctPerSec: 120,
    onStep(snap) {
      stepFrames.push({ anim: snap.animation, frameIndex: snap.frameIndex });
    },
  });
  guard = 0;
  while (controller.getState().walking && guard < 100) {
    scheduler.flushNextFrame(50);
    guard += 1;
  }
  const arrivedLeft = await walkLeftPromise;
  assert.equal(arrivedLeft.animation, "idle");
  const leftSteps = stepFrames.filter((s) => s.anim === "walk-left");
  assert.ok(leftSteps.length >= 2);
  assert.ok(leftSteps.every((s) => s.frameIndex >= 8 && s.frameIndex <= 11));

  // Trigger prefers-reduced-motion: reduce via matchMedia change event
  mql.dispatchChange(true);
  assert.equal(controller.isReducedMotion(), true);
  assert.equal(controller.getState().activeTimers, 0);
  assert.equal(scheduler.pendingCount(), 0, "Reduced motion must cancel ambient loop timers");

  // walkTo under reduced motion snaps immediately with zero timers scheduled
  const snapped = await controller.walkTo(68, 86);
  assert.equal(snapped.animation, "idle");
  assert.equal(snapped.frameIndex, 0);
  assert.ok(Math.abs(snapped.position.x - 68) < 0.01);
  assert.ok(Math.abs(snapped.position.y - 86) < 0.01);
  assert.equal(controller.getState().activeTimers, 0);
  assert.equal(scheduler.pendingCount(), 0);

  // Explicit setReducedMotion(false) -> start mid-walk -> destroy() cleans up everything
  controller.setReducedMotion(false);
  assert.ok(scheduler.pendingCount() >= 1);
  const interruptedWalk = controller.walkTo(30, 82, { speedPctPerSec: 20 });
  controller.destroy();
  const interruptedResult = await interruptedWalk;
  assert.equal(interruptedResult.cancelled, true);
  assert.equal(controller.getState().activeTimers, 0);
  assert.equal(scheduler.pendingCount(), 0);
  assert.equal(mql.listenerCount(), 0, "destroy() must remove matchMedia listener");
}

// 8. Regression suite: Challenger defects #1-#7 & Reviewer findings #1-#3
{
  // (8a) Bare .lsl room IDs resolve without backdrop or route (Reviewer Finding #1)
  const expectedAliases = {
    office: "flopperus-loft",
    "larrys-office": "flopperus-loft",
    flopperus: "flopperus-loft",
    "floppies-r-us": "flopperus-loft",
    "editorial-desk": "site",
    "wiki-archive": "wiki",
    "drafts-archive": "drafts",
    "networking-lobby": "lobby",
    "contact-rolodex": "rolodex",
    "cv-studio": "cv",
  };
  assert.deepEqual(manifest.roomAliases, expectedAliases);
  for (const [lslId, manifestId] of Object.entries(expectedAliases)) {
    assert.equal(resolveRoomConfig(manifest, lslId).id, manifestId);
    assert.equal(resolveRoomConfig(manifest, { id: lslId }).id, manifestId);
  }

  // (8b) Concave U-shape and deep-notch walkPolygon routing without fallbackAnchor (Challenger #4)
  const uShapePoly = [
    [10, 50],
    [35, 50],
    [35, 85],
    [65, 85],
    [65, 50],
    [90, 50],
    [90, 95],
    [10, 95],
  ];
  const uWaypoints = buildWalkWaypoints({ x: 20, y: 55 }, { x: 80, y: 55 }, uShapePoly);
  assert.ok(uWaypoints.length >= 3, "U-shape path must route around the notch");
  for (let i = 0; i < uWaypoints.length; i += 1) {
    assert.ok(isPointInPolygon(uWaypoints[i].x, uWaypoints[i].y, uShapePoly));
    if (i > 0) {
      assert.ok(
        segmentInsidePolygon(uWaypoints[i - 1], uWaypoints[i], uShapePoly),
        `U-shape segment ${i - 1}->${i} must remain strictly inside polygon`,
      );
    }
  }

  const deepNotchPoly = [
    [10, 70],
    [45, 70],
    [50, 90],
    [55, 70],
    [90, 70],
    [90, 95],
    [10, 95],
  ];
  const notchWaypoints = buildWalkWaypoints({ x: 20, y: 72 }, { x: 80, y: 72 }, deepNotchPoly);
  assert.ok(notchWaypoints.length >= 3, "Deep-notch path must route below the notch");
  for (let i = 0; i < notchWaypoints.length; i += 1) {
    assert.ok(isPointInPolygon(notchWaypoints[i].x, notchWaypoints[i].y, deepNotchPoly));
    if (i > 0) {
      assert.ok(
        segmentInsidePolygon(notchWaypoints[i - 1], notchWaypoints[i], deepNotchPoly),
        `Deep-notch segment ${i - 1}->${i} must remain strictly inside polygon`,
      );
    }
  }

  // Degenerate polygons remain finite and safe
  for (const deg of [[], [[10, 80]], [[10, 80], [90, 80]], [[10, 80], [50, 80], [90, 80]]]) {
    const degPath = buildWalkWaypoints({ x: 20, y: 80 }, { x: 80, y: 80 }, deg);
    assert.ok(degPath.length >= 1);
    for (const pt of degPath) {
      assert.ok(Number.isFinite(pt.x) && Number.isFinite(pt.y));
    }
  }

  // (8c) clampToWalkPolygon non-finite & null/non-number inputs (Challenger #5)
  const alleyPoly = manifest.rooms["back-alley"].walkPolygon;
  for (const [badX, badY] of [
    [NaN, NaN],
    [-Infinity, Infinity],
    [null, null],
    ["50", "82"],
    [undefined, 80],
  ]) {
    const res = clampToWalkPolygon(badX, badY, alleyPoly);
    assert.equal(res.clamped, true, `Expected clamped=true for (${String(badX)}, ${String(badY)})`);
    assert.ok(Number.isFinite(res.x) && Number.isFinite(res.y));
    assert.ok(isPointInPolygon(res.x, res.y, alleyPoly));
  }

  // (8d) computeExitHotspotRect prototype safety & idx >= 7 bounds (Challenger #6)
  const protoExit1 = computeExitHotspotRect("bind", 0, "toString");
  assert.equal(protoExit1.x, 4);
  assert.equal(protoExit1.w, 12);
  assert.equal(protoExit1.label, "Go bind");
  const protoExit2 = computeExitHotspotRect("toString", 7, "constructor");
  assert.ok(protoExit2.x >= 0 && protoExit2.x + protoExit2.w <= 100);
  assert.ok(protoExit2.y >= 0 && protoExit2.y + protoExit2.h <= 100);
  const exit20 = computeExitHotspotRect("north", 20, "unknown-room");
  assert.ok(exit20.x >= 0 && exit20.x + exit20.w <= 100);
  assert.ok(exit20.y >= 0 && exit20.y + exit20.h <= 100);

  // (8e) stepParticles non-numeric flickerHz / pulseHz / speed / angleDeg (Challenger #7)
  const baseMotes = createParticles(manifest.effects["neon-bar"], 1280, 720, createSeededRng(11));
  const steppedMotes = stepParticles(
    baseMotes,
    { type: "neon-bar", speed: "fast", flickerHz: "not-a-number", pulseHz: "bad" },
    0.05,
    1280,
    720,
  );
  assert.equal(steppedMotes.length, baseMotes.length);
  for (const p of steppedMotes) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.phase));
  }

  const baseRain = createParticles(manifest.effects.rain, 1280, 720, createSeededRng(12));
  const steppedRain = stepParticles(
    baseRain,
    { type: "rain", speed: "storm", angleDeg: "steep", puddleRipples: true },
    0.05,
    1280,
    720,
  );
  for (const p of steppedRain) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.ripplePhase));
  }

  // (8f) Re-entrant onStep() -> setReducedMotion(true) & walkTo(), negative speedPctPerSec,
  //      post-destroy setScene(), setRoom() ambient cancellation, single renderFrame per walk+ambient tick
  const { stageFrame, ops } = createRecordingCanvasAndStageFrame();
  const scheduler = createFakeScheduler();
  const { matchMedia } = createFakeMatchMedia(false);

  let releaseVipImage = null;
  let blockVipLoad = false;

  const ctrl = createStageController({
    stageFrame,
    manifest,
    matchMedia,
    ...scheduler,
    rng: createSeededRng(55),
    async loadImageImpl(src) {
      if (blockVipLoad && src.includes("vip-plate")) {
        await new Promise((resolve) => {
          releaseVipImage = resolve;
        });
      }
      return { src, width: 1280, height: 720 };
    },
  });

  await ctrl.setRoom("leftys-bar", { spawn: { x: 25, y: 82 }, ambient: true });
  assert.equal(scheduler.pendingCount(), 1);

  // Reviewer #3: During walk + ambient, each animation frame performs 1 renderFrame (not 2)
  const walkAndAmbient = ctrl.walkTo(75, 82, { speedPctPerSec: 120 });
  ops.length = 0;
  scheduler.flushNextFrame(32);
  const clearCount = ops.filter((op) => op.op === "clearRect").length;
  assert.equal(clearCount, 1, "Ambient + walk must only invoke renderFrame once per animation frame");
  while (ctrl.getState().walking) {
    scheduler.flushNextFrame(32);
  }
  await walkAndAmbient;

  // Reviewer #2: setRoom cancels ambient loop BEFORE awaiting async image loads
  blockVipLoad = true;
  const pendingVip = ctrl.setRoom("vip-lounge", { ambient: true });
  assert.equal(
    scheduler.pendingCount(),
    0,
    "setRoom must cancel ambient loop before awaiting image loads",
  );
  releaseVipImage();
  await pendingVip;
  assert.equal(ctrl.getState().roomId, "vip-lounge");
  assert.equal(scheduler.pendingCount(), 1, "Ambient loop must resume once new room settles");

  // Disable ambient to isolate walk timers cleanly
  await ctrl.setRoom("leftys-bar", { spawn: { x: 20, y: 82 }, ambient: false });
  assert.equal(scheduler.pendingCount(), 0);

  // Challenger #3: Negative / zero / NaN speedPctPerSec terminates cleanly
  for (const badSpeed of [-10, 0, NaN, Infinity]) {
    const startX = ctrl.getState().position.x;
    const targetX = startX < 50 ? 60 : 30;
    const w = ctrl.walkTo(targetX, 82, { speedPctPerSec: badSpeed });
    let steps = 0;
    while (ctrl.getState().walking && steps < 100) {
      scheduler.flushNextFrame(50);
      steps += 1;
    }
    const res = await w;
    assert.ok(steps < 100, `walkTo with speed=${String(badSpeed)} must terminate`);
    assert.ok(Math.abs(res.position.x - targetX) < 0.01);
    assert.equal(scheduler.pendingCount(), 0);
  }

  // Challenger #1a: Re-entrant onStep calling setReducedMotion(true) leaks 0 timers
  let triggeredRm = false;
  const walkRm = ctrl.walkTo(80, 82, {
    speedPctPerSec: 20,
    onStep() {
      if (!triggeredRm) {
        triggeredRm = true;
        ctrl.setReducedMotion(true);
      }
    },
  });
  scheduler.flushNextFrame(32);
  const rmResult = await walkRm;
  assert.equal(triggeredRm, true);
  assert.equal(rmResult.animation, "idle");
  assert.equal(ctrl.getState().activeTimers, 0);
  assert.equal(scheduler.pendingCount(), 0, "Re-entrant setReducedMotion(true) must leave 0 timers");

  // Challenger #1b: Re-entrant onStep calling walkTo() schedules only 1 timer (no orphan walk1 tick)
  ctrl.setReducedMotion(false);
  await ctrl.setRoom("leftys-bar", { spawn: { x: 20, y: 82 }, ambient: false });
  let walk2Promise = null;
  const walk1Promise = ctrl.walkTo(80, 82, {
    speedPctPerSec: 20,
    onStep() {
      if (!walk2Promise) {
        walk2Promise = ctrl.walkTo(35, 84, { speedPctPerSec: 80 });
      }
    },
  });
  scheduler.flushNextFrame(32);
  const walk1Res = await walk1Promise;
  assert.equal(walk1Res.cancelled, true);
  assert.equal(
    scheduler.pendingCount(),
    1,
    "Re-entrant walkTo inside onStep must leave only 1 active timer",
  );
  assert.equal(ctrl.getState().activeTimers, 1);
  let g2 = 0;
  while (ctrl.getState().walking && g2 < 100) {
    scheduler.flushNextFrame(50);
    g2 += 1;
  }
  const walk2Res = await walk2Promise;
  assert.ok(Math.abs(walk2Res.position.x - 35) < 0.01);
  assert.equal(scheduler.pendingCount(), 0);

  // Challenger #2: Post-destroy setScene() does not mutate state or entityCount
  await ctrl.setScene(
    {
      room: { id: "back-alley", backdrop: "alley.svg", route: "/alley", hotspots: {} },
      things: [{ id: "trash-bin", name: "Trash Bin" }],
    },
    { ambient: false },
  );
  assert.equal(ctrl.getState().entityCount, 1);
  ctrl.destroy();
  const postDestroyRes = await ctrl.setScene(
    {
      room: { id: "leftys-bar", backdrop: "bar.svg", route: "/bar", hotspots: {} },
      things: [
        { id: "a", name: "A" },
        { id: "b", name: "B" },
        { id: "c", name: "C" },
      ],
    },
    { ambient: true },
  );
  assert.equal(postDestroyRes.destroyed, true);
  assert.equal(postDestroyRes.entityCount, 1);
  assert.equal(postDestroyRes.roomId, "back-alley");
  assert.equal(ctrl.getState().entityCount, 1);
  assert.equal(ctrl.getState().roomId, "back-alley");
  assert.equal(scheduler.pendingCount(), 0);
}

// 9. Regression suite: Challenger 2 defects #1-#8
{
  // (9.1) Post-destroy setReducedMotion() must not mutate reducedMotion, animation, or schedule timers
  for (const initialRm of [false, true]) {
    const { stageFrame } = createRecordingCanvasAndStageFrame();
    const scheduler = createFakeScheduler();
    const { matchMedia } = createFakeMatchMedia(initialRm);
    const ctrl = createStageController({
      stageFrame,
      manifest,
      matchMedia,
      ...scheduler,
      async loadImageImpl(src) {
        return { src, width: 1280, height: 720 };
      },
    });
    await ctrl.setRoom("leftys-bar", { spawn: { x: 30, y: 82 }, ambient: false });
    ctrl.destroy();
    const snap = ctrl.setReducedMotion(!initialRm);
    assert.equal(ctrl.isReducedMotion(), initialRm, "isReducedMotion must not mutate post-destroy");
    assert.equal(snap.reducedMotion, initialRm, "snapshot.reducedMotion must not mutate post-destroy");
    assert.equal(snap.destroyed, true);
    assert.equal(scheduler.pendingCount(), 0);
  }

  // (9.2) buildWalkWaypoints corner-proximity (< 0.05) must not skip reflex corner if shortcut exits polygon
  const uShapePoly = [
    [10, 50],
    [35, 50],
    [35, 85],
    [65, 85],
    [65, 50],
    [90, 50],
    [90, 95],
    [10, 95],
  ];
  for (const [fromPt, toPt] of [
    [{ x: 34.99, y: 84.97 }, { x: 80, y: 55 }],
    [{ x: 80, y: 55 }, { x: 34.99, y: 84.97 }],
  ]) {
    const path = buildWalkWaypoints(fromPt, toPt, uShapePoly);
    assert.ok(path.length >= 3, "Corner-proximity U-shape path must preserve routing around reflex corner");
    for (let i = 0; i < path.length; i += 1) {
      assert.ok(isPointInPolygon(path[i].x, path[i].y, uShapePoly));
      if (i > 0) {
        assert.ok(
          segmentInsidePolygon(path[i - 1], path[i], uShapePoly),
          `Corner-proximity segment ${i - 1}->${i} escaped uShape`,
        );
      }
    }
  }

  // (9.3) isPointInPolygon & segmentInsidePolygon safely handle null/undefined/non-finite entries
  const sparseInvalidPoly = [null, undefined, [10, 70], [NaN, 80], [90, 70]];
  assert.equal(isPointInPolygon(50, 80, sparseInvalidPoly), false);
  assert.equal(segmentInsidePolygon({ x: 20, y: 80 }, { x: 80, y: 80 }, sparseInvalidPoly), false);
  const clampedSparse = clampToWalkPolygon(50, 80, sparseInvalidPoly);
  assert.deepEqual({ x: clampedSparse.x, y: clampedSparse.y }, { x: 50, y: 80 });

  const mixedValidPoly = [[10, 70], null, [90, 70], undefined, [90, 95], [NaN, NaN], [10, 95]];
  assert.equal(isPointInPolygon(50, 82, mixedValidPoly), true);
  assert.equal(segmentInsidePolygon({ x: 20, y: 82 }, { x: 80, y: 82 }, mixedValidPoly), true);

  // (9.4) computeHotspotOverlayRect rejects NaN / Infinity in static hotspots
  for (const badStatic of [
    { x: NaN, y: 10, w: 10, h: 10 },
    { x: 10, y: Infinity, w: 10, h: 10 },
    { x: 10, y: 10, w: -Infinity, h: 10 },
    { x: 10, y: 10, w: 10, h: NaN },
  ]) {
    const rect = computeHotspotOverlayRect({ id: "broken" }, { broken: badStatic }, 2);
    assert.deepEqual(rect, { x: 62, y: 56, w: 11, h: 12 });
  }

  // (9.5) renderEntityMarkers uses hasOwnProperty (thing.id = "toString" does not collide with fallbackIndex 0)
  {
    const { stageFrame, ops } = createRecordingCanvasAndStageFrame();
    const scheduler = createFakeScheduler();
    const { matchMedia } = createFakeMatchMedia(true);
    const ctrl = createStageController({
      stageFrame,
      manifest,
      matchMedia,
      ...scheduler,
      async loadImageImpl(src) {
        return { src, width: 1280, height: 720 };
      },
    });
    ops.length = 0;
    await ctrl.setScene(
      {
        room: { id: "leftys-bar", backdrop: "bar.svg", route: "/bar", hotspots: {} },
        things: [
          { id: "toString", name: "Proto Key" },
          { id: "normal-thing", name: "Normal" },
        ],
      },
      { ambient: false },
    );
    const markerArcs = ops.filter((op) => op.op === "arc" && op.radius === 4);
    assert.equal(markerArcs.length, 2);
    assert.notEqual(
      markerArcs[0].x,
      markerArcs[1].x,
      "thing.id='toString' must advance fallbackIndex instead of matching Object.prototype.toString",
    );
    ctrl.destroy();
  }

  // (9.6) stepParticles positive modulo wrapping under huge speed & null particle resilience
  {
    const rainCfg = { type: "rain", count: 5, speed: 500000, angleDeg: 15, puddleRipples: true };
    const rain = createParticles(rainCfg, 1280, 720, createSeededRng(101));
    const steppedRainHuge = stepParticles([null, undefined, "bad", ...rain], rainCfg, 0.2, 1280, 720);
    assert.equal(steppedRainHuge.length, rain.length);
    for (const p of steppedRainHuge) {
      assert.ok(p.x >= 0 && p.x < 1280, `Rain x out of bounds: ${p.x}`);
      assert.ok(p.y >= 0 && p.y < 720, `Rain y out of bounds: ${p.y}`);
      assert.ok(Number.isFinite(p.ripplePhase) && p.ripplePhase >= 0 && p.ripplePhase < 1);
    }

    const neonCfg = { type: "neon-bar", count: 5, speed: 500000, flickerHz: 2 };
    const neon = createParticles(neonCfg, 1280, 720, createSeededRng(202));
    const steppedNeonHuge = stepParticles([null, ...neon], neonCfg, 0.2, 1280, 720);
    assert.equal(steppedNeonHuge.length, neon.length);
    for (const p of steppedNeonHuge) {
      assert.ok(p.x >= 0 && p.x < 1280, `Neon x out of bounds: ${p.x}`);
      assert.ok(p.y >= 0 && p.y < 720, `Neon y out of bounds: ${p.y}`);
      assert.ok(Number.isFinite(p.phase));
    }
  }

  // (9.7) renderParticles guards NaN / negative radius / null particles before Canvas 2D calls
  {
    const { ctx, ops } = createRecordingCanvasAndStageFrame();
    const badRainParticles = [
      null,
      { type: "rain", x: NaN, y: 280.8, length: 16, ripplePhase: 0.1 },
      { type: "rain", x: 400, y: 650, length: NaN, ripplePhase: -2 },
      { type: "rain", x: 500, y: 650, length: 18, ripplePhase: 0.1 },
    ];
    renderParticles(ctx, badRainParticles, { type: "rain", puddleRipples: true }, 1280, 720, false);
    renderParticles(ctx, badRainParticles, { type: "rain", puddleRipples: true }, 1280, 720, true);

    const badPulseParticles = [
      null,
      { type: "network-pulse", x: NaN, y: 200, radius: 3, phase: 0 },
      { type: "network-pulse", x: 300, y: 200, radius: -5, phase: NaN },
      { type: "network-pulse", x: 350, y: 220, radius: 0, phase: 0.5 },
    ];
    renderParticles(ctx, badPulseParticles, { type: "network-pulse" }, 1280, 720, false);

    for (const op of ops) {
      if (op.op === "arc") {
        assert.ok(
          Number.isFinite(op.x) && Number.isFinite(op.y) && Number.isFinite(op.radius) && op.radius > 0,
          `Invalid arc call: ${JSON.stringify(op)}`,
        );
      }
      if (op.op === "moveTo" || op.op === "lineTo") {
        assert.ok(
          Number.isFinite(op.x) && Number.isFinite(op.y),
          `Invalid line call: ${JSON.stringify(op)}`,
        );
      }
    }
  }

  // (9.8) computeSpriteFrameRect guards prototype animName ("toString") & NaN / negative frameStep
  {
    const larryMeta = manifest.sprites.larry;
    const protoAnim = computeSpriteFrameRect(larryMeta, "toString", NaN);
    assert.equal(protoAnim.frameIndex, 0);
    assert.equal(protoAnim.sx, 0);
    assert.equal(protoAnim.sy, 0);
    assert.equal(protoAnim.sw, 64);
    assert.equal(protoAnim.sh, 96);

    const negStep = computeSpriteFrameRect(larryMeta, "walk-left", -1);
    assert.equal(negStep.frameIndex, 11);
    assert.ok(Number.isFinite(negStep.sx) && Number.isFinite(negStep.sy));

    const infStep = computeSpriteFrameRect(larryMeta, "walk-right", Infinity);
    assert.equal(infStep.frameIndex, 4);
    assert.ok(Number.isFinite(infStep.sx) && Number.isFinite(infStep.sy));
  }
}

// 10. Regression suite: Challenger 3 defects #1-#6 & Reviewer 3 minor findings #2-#3
{
  // (10.1) In-flight async init() and setRoom() before manifest load cancelled by destroy()
  {
    const { stageFrame } = createRecordingCanvasAndStageFrame();
    const scheduler = createFakeScheduler();
    const { matchMedia } = createFakeMatchMedia(false);
    let resolveManifest = null;
    const ctrl = createStageController({
      stageFrame,
      matchMedia,
      ...scheduler,
      async fetchImpl() {
        await new Promise((resolve) => {
          resolveManifest = resolve;
        });
        return {
          ok: true,
          status: 200,
          async json() {
            return { ...manifest, stageWidth: 800, stageHeight: 450 };
          },
        };
      },
    });
    const canvas = ctrl.getCanvas();
    assert.equal(canvas.width, 1280);
    const initPromise = ctrl.init();
    ctrl.destroy();
    resolveManifest();
    const snap = await initPromise;
    assert.equal(snap.destroyed, true);
    assert.equal(snap.initialized, false, "In-flight init() must not set initialized after destroy()");
    assert.equal(snap.roomId, null);
    assert.equal(snap.roomKey, null);
    assert.equal(canvas.width, 1280, "In-flight init() must not re-configure canvas after destroy()");
    assert.equal(ctrl.getState().initialized, false);
    assert.equal(ctrl.getRoomConfig(), null);
  }

  {
    const { stageFrame, ops } = createRecordingCanvasAndStageFrame();
    const scheduler = createFakeScheduler();
    const { matchMedia } = createFakeMatchMedia(false);
    let resolveManifest = null;
    const ctrl = createStageController({
      stageFrame,
      matchMedia,
      ...scheduler,
      async fetchImpl() {
        await new Promise((resolve) => {
          resolveManifest = resolve;
        });
        return {
          ok: true,
          status: 200,
          async json() {
            return manifest;
          },
        };
      },
      async loadImageImpl(src) {
        return { src, width: 1280, height: 720 };
      },
    });
    const setRoomPromise = ctrl.setRoom("back-alley", { ambient: true });
    ctrl.destroy();
    resolveManifest();
    const snap = await setRoomPromise;
    assert.equal(snap.destroyed, true);
    assert.equal(snap.initialized, false, "In-flight setRoom()->init() must not set initialized after destroy()");
    assert.equal(snap.roomId, null);
    assert.equal(snap.stageReady, false);
    assert.equal(scheduler.pendingCount(), 0);
    assert.equal(ops.length, 0);
  }

  // (10.2) buildWalkWaypoints keeps reflex vertex when start is < 1e-6 from reflex corner in uShape
  {
    const uShapePoly = [
      [10, 50],
      [35, 50],
      [35, 85],
      [65, 85],
      [65, 50],
      [90, 50],
      [90, 95],
      [10, 95],
    ];
    const path = buildWalkWaypoints({ x: 34.9999995, y: 84.9999995 }, { x: 80, y: 55 }, uShapePoly);
    assert.ok(path.length >= 3, "Corner < 1e-6 path must retain reflex corner");
    for (let i = 0; i < path.length; i += 1) {
      assert.ok(isPointInPolygon(path[i].x, path[i].y, uShapePoly));
      if (i > 0) {
        assert.ok(
          segmentInsidePolygon(path[i - 1], path[i], uShapePoly),
          `Corner < 1e-6 segment ${i - 1}->${i} escaped uShape`,
        );
      }
    }
  }

  // (10.3) buildWalkWaypoints routes around < 0.05-wide notch and includes destination
  {
    const narrowNotchPoly = [
      [10, 50],
      [34.995, 50],
      [34.995, 85],
      [35.015, 85],
      [35.015, 50],
      [90, 50],
      [90, 95],
      [10, 95],
    ];
    const fromPt = { x: 34.99, y: 60 };
    const toPt = { x: 35.02, y: 60 };
    const path = buildWalkWaypoints(fromPt, toPt, narrowNotchPoly);
    assert.ok(path.length >= 3, "Path across 0.03-wide notch must route around notch");
    const last = path[path.length - 1];
    assert.ok(
      Math.abs(last.x - toPt.x) < 1e-9 && Math.abs(last.y - toPt.y) < 1e-9,
      `Expected destination (35.02, 60) to be included, got ${JSON.stringify(last)}`,
    );
    for (let i = 0; i < path.length; i += 1) {
      assert.ok(isPointInPolygon(path[i].x, path[i].y, narrowNotchPoly));
      if (i > 0) {
        assert.ok(
          segmentInsidePolygon(path[i - 1], path[i], narrowNotchPoly),
          `Narrow-notch segment ${i - 1}->${i} escaped polygon`,
        );
      }
    }
  }

  // (10.4) renderParticles(null/undefined, ...) exits cleanly without throwing
  {
    assert.doesNotThrow(() => {
      renderParticles(null, [{ type: "rain", x: 10, y: 10 }], { type: "rain" }, 1280, 720, false);
      renderParticles(undefined, [{ type: "neon-bar", x: 10, y: 10 }], { type: "neon-bar" }, 1280, 720, false);
    });
  }

  // (10.5) computeSpriteFrameRect guards fractional (0, 1) columns/frames & negative row
  {
    const fractionalMeta = {
      frameWidth: 64,
      frameHeight: 96,
      columns: 0.5,
      animations: {
        bad: { row: -1, frames: 0.5 },
        negIdx: { frameIndices: [-3, -1] },
      },
    };
    const rBad = computeSpriteFrameRect(fractionalMeta, "bad", 3);
    assert.ok(
      Number.isFinite(rBad.sx) &&
        Number.isFinite(rBad.sy) &&
        Number.isFinite(rBad.frameIndex) &&
        rBad.sx >= 0 &&
        rBad.sy >= 0 &&
        rBad.frameIndex >= 0 &&
        rBad.col >= 0 &&
        rBad.row >= 0,
      `Expected finite non-negative frame rect for fractional cols/frames and negative row, got ${JSON.stringify(rBad)}`,
    );
    const rNegIdx = computeSpriteFrameRect(fractionalMeta, "negIdx", 1);
    assert.equal(rNegIdx.frameIndex, 0);
    assert.equal(rNegIdx.sx, 0);
    assert.equal(rNegIdx.sy, 0);
  }

  // (10.6) walkTo handles NaN / Infinity rAF timestamps without NaN frameStep or position
  {
    const { stageFrame } = createRecordingCanvasAndStageFrame();
    const { matchMedia } = createFakeMatchMedia(false);
    let now = 1000;
    let nextId = 1;
    const rafQueue = new Map();
    const stepSnapshots = [];

    const ctrl = createStageController({
      stageFrame,
      manifest,
      matchMedia,
      nowImpl: () => now,
      requestAnimationFrameImpl(cb) {
        const id = nextId++;
        rafQueue.set(id, cb);
        return id;
      },
      cancelAnimationFrameImpl(id) {
        rafQueue.delete(id);
      },
      async loadImageImpl(src) {
        return { src, width: 1280, height: 720 };
      },
    });

    await ctrl.setRoom("leftys-bar", { spawn: { x: 25, y: 82 }, ambient: false });
    const walkPromise = ctrl.walkTo(75, 82, {
      speedPctPerSec: 100,
      onStep(snap) {
        stepSnapshots.push(snap);
      },
    });

    const badTimestamps = [NaN, Infinity, -Infinity];
    let iter = 0;
    while (ctrl.getState().walking && iter < 100) {
      now += 60;
      const batch = [...rafQueue.entries()];
      rafQueue.clear();
      const passedTs = iter < badTimestamps.length ? badTimestamps[iter] : now;
      for (const [, cb] of batch) {
        cb(passedTs);
      }
      iter += 1;
    }

    const done = await walkPromise;
    assert.ok(stepSnapshots.length >= 2);
    for (const snap of stepSnapshots) {
      assert.ok(Number.isFinite(snap.frameStep), `frameStep must stay finite: ${snap.frameStep}`);
      assert.ok(Number.isFinite(snap.frameIndex), `frameIndex must stay finite: ${snap.frameIndex}`);
      assert.ok(Number.isFinite(snap.position.x) && Number.isFinite(snap.position.y));
    }
    assert.equal(done.animation, "idle");
    assert.equal(done.frameStep, 0);
    assert.ok(Math.abs(done.position.x - 75) < 0.01);
    ctrl.destroy();
  }

  // (10.7) percentToStageCoords, stageCoordsToPercent, and computeSpriteDrawBox guard NaN / Infinity
  {
    const pt = percentToStageCoords(NaN, Infinity);
    assert.ok(Number.isFinite(pt.x) && Number.isFinite(pt.y));
    const ptBadDims = percentToStageCoords(50, 50, NaN, -Infinity);
    assert.equal(ptBadDims.x, 640);
    assert.equal(ptBadDims.y, 360);

    const pct = stageCoordsToPercent(NaN, -Infinity, NaN, 0);
    assert.ok(Number.isFinite(pct.x) && Number.isFinite(pct.y));

    const drawBox = computeSpriteDrawBox(
      NaN,
      Infinity,
      manifest.rooms["leftys-bar"],
      { frameWidth: 0, frameHeight: NaN, anchor: { x: NaN, y: Infinity } },
    );
    assert.ok(
      Number.isFinite(drawBox.dx) &&
        Number.isFinite(drawBox.dy) &&
        Number.isFinite(drawBox.dw) &&
        Number.isFinite(drawBox.dh) &&
        Number.isFinite(drawBox.scale) &&
        Number.isFinite(drawBox.anchorX) &&
        Number.isFinite(drawBox.anchorY),
    );
  }

  // (10.8) isPointInPolygon does not coerce null / empty string to 0
  {
    const originPoly = [
      [-10, -10],
      [10, -10],
      [10, 10],
      [-10, 10],
    ];
    assert.equal(isPointInPolygon(0, 0, originPoly), true);
    assert.equal(isPointInPolygon(null, 0, originPoly), false);
    assert.equal(isPointInPolygon("", 0, originPoly), false);
    assert.equal(isPointInPolygon(0, null, originPoly), false);
    assert.equal(isPointInPolygon("0", "0", originPoly), false);
  }
}

// 11. Regression suite: Challenger 4 defects #1-#4
{
  // (11.1a) setScene cancelled before manifest fetch resolves must not mutate entityCount or roomId
  {
    const { stageFrame, ops } = createRecordingCanvasAndStageFrame();
    const scheduler = createFakeScheduler();
    const { matchMedia } = createFakeMatchMedia(false);
    let resolveManifest = null;
    const ctrl = createStageController({
      stageFrame,
      matchMedia,
      ...scheduler,
      async fetchImpl() {
        await new Promise((resolve) => {
          resolveManifest = resolve;
        });
        return {
          ok: true,
          status: 200,
          async json() {
            return manifest;
          },
        };
      },
      async loadImageImpl(src) {
        return { src, width: 1280, height: 720 };
      },
    });
    const pendingScene = ctrl.setScene(
      {
        room: { id: "leftys-bar", backdrop: "bar.svg", route: "/bar", hotspots: { a: { x: 10, y: 10, w: 10, h: 10 } } },
        things: [
          { id: "a", name: "A" },
          { id: "b", name: "B" },
        ],
      },
      { ambient: true },
    );
    ctrl.destroy();
    resolveManifest();
    const snap = await pendingScene;
    assert.equal(snap.destroyed, true);
    assert.equal(snap.initialized, false);
    assert.equal(snap.entityCount, 0, "Cancelled pre-manifest setScene must not mutate entityCount");
    assert.equal(snap.roomId, null, "Cancelled pre-manifest setScene must not mutate roomId");
    assert.equal(snap.stageReady, false);
    assert.equal(ctrl.getState().entityCount, 0);
    assert.equal(ctrl.getState().roomId, null);
    assert.equal(ops.length, 0);
    assert.equal(scheduler.pendingCount(), 0);
  }

  // (11.1b) setScene cancelled before plate image loads resolve must not mutate entityCount or roomId
  {
    const { stageFrame, ops } = createRecordingCanvasAndStageFrame();
    const scheduler = createFakeScheduler();
    const { matchMedia } = createFakeMatchMedia(false);
    let resolveImg = null;
    let signalPlateStarted = null;
    const plateStarted = new Promise((resolve) => {
      signalPlateStarted = resolve;
    });
    const ctrl = createStageController({
      stageFrame,
      matchMedia,
      ...scheduler,
      async fetchImpl() {
        return {
          ok: true,
          status: 200,
          async json() {
            return manifest;
          },
        };
      },
      async loadImageImpl(src) {
        if (src.includes("bar-plate")) {
          signalPlateStarted();
          await new Promise((resolve) => {
            resolveImg = resolve;
          });
        }
        return { src, width: 1280, height: 720 };
      },
    });
    const pendingScene = ctrl.setScene(
      {
        room: { id: "leftys-bar", backdrop: "bar.svg", route: "/bar", hotspots: {} },
        things: [
          { id: "a", name: "A" },
          { id: "b", name: "B" },
        ],
      },
      { ambient: true },
    );
    await plateStarted;
    assert.ok(typeof resolveImg === "function", "Expected plate image load to be pending");
    ctrl.destroy();
    resolveImg();
    const snap = await pendingScene;
    assert.equal(snap.destroyed, true);
    assert.equal(snap.entityCount, 0, "Cancelled pre-plate setScene must not mutate entityCount");
    assert.equal(snap.roomId, null, "Cancelled pre-plate setScene must not mutate roomId");
    assert.equal(snap.stageReady, false);
    assert.equal(ctrl.getState().entityCount, 0);
    assert.equal(ctrl.getState().roomId, null);
    assert.equal(ops.length, 0);
    assert.equal(scheduler.pendingCount(), 0);
  }

  // (11.1c) setRoom cancelled before plate image loads resolve must not mutate roomId
  {
    const { stageFrame, ops } = createRecordingCanvasAndStageFrame();
    const scheduler = createFakeScheduler();
    const { matchMedia } = createFakeMatchMedia(false);
    let resolveImg = null;
    let signalPlateStarted = null;
    const plateStarted = new Promise((resolve) => {
      signalPlateStarted = resolve;
    });
    const ctrl = createStageController({
      stageFrame,
      matchMedia,
      ...scheduler,
      async fetchImpl() {
        return {
          ok: true,
          status: 200,
          async json() {
            return manifest;
          },
        };
      },
      async loadImageImpl(src) {
        if (src.includes("vip-plate")) {
          signalPlateStarted();
          await new Promise((resolve) => {
            resolveImg = resolve;
          });
        }
        return { src, width: 1280, height: 720 };
      },
    });
    const pendingRoom = ctrl.setRoom("vip-lounge", { ambient: true });
    await plateStarted;
    assert.ok(typeof resolveImg === "function", "Expected vip plate image load to be pending");
    ctrl.destroy();
    resolveImg();
    const snap = await pendingRoom;
    assert.equal(snap.destroyed, true);
    assert.equal(snap.roomId, null, "Cancelled pre-plate setRoom must not mutate roomId");
    assert.equal(snap.stageReady, false);
    assert.equal(ctrl.getState().roomId, null);
    assert.equal(ctrl.getRoomConfig(), null);
    assert.equal(ops.length, 0);
    assert.equal(scheduler.pendingCount(), 0);
  }

  // (11.1d) Out-of-order concurrent setRoom before manifest resolves keeps newer room (vip-lounge)
  {
    const { stageFrame } = createRecordingCanvasAndStageFrame();
    const scheduler = createFakeScheduler();
    const { matchMedia } = createFakeMatchMedia(false);
    let fetchCalls = 0;
    let resolveManifest = null;
    let resolveSlowBarImg = null;
    const ctrl = createStageController({
      stageFrame,
      matchMedia,
      ...scheduler,
      async fetchImpl() {
        fetchCalls += 1;
        await new Promise((resolve) => {
          resolveManifest = resolve;
        });
        return {
          ok: true,
          status: 200,
          async json() {
            return manifest;
          },
        };
      },
      async loadImageImpl(src) {
        if (src.includes("bar-plate")) {
          await new Promise((resolve) => {
            resolveSlowBarImg = resolve;
          });
        }
        return { src, width: 1280, height: 720 };
      },
    });

    const pSlowBar = ctrl.setRoom("leftys-bar", { ambient: false });
    const pFastVip = ctrl.setRoom("vip-lounge", { ambient: false });
    resolveManifest();
    const vipSnap = await pFastVip;
    assert.equal(vipSnap.roomId, "vip-lounge");
    if (typeof resolveSlowBarImg === "function") {
      resolveSlowBarImg();
    }
    await pSlowBar;
    assert.equal(fetchCalls, 1, "Concurrent pre-manifest setRoom calls must coalesce manifest fetch");
    assert.equal(ctrl.getState().roomId, "vip-lounge", "Stale first setRoom must not overwrite newer vip-lounge");
    ctrl.destroy();
  }

  // (11.2) renderParticles handles primitive and frozen/non-extensible contexts without throwing
  {
    const rain = [{ type: "rain", x: 100, y: 100, length: 14, accent: false, ripplePhase: 0.1 }];
    const pulse = [{ type: "network-pulse", x: 100, y: 100, radius: 3, phase: 0.2, accent: true }];
    for (const badCtx of [
      42,
      "ctx",
      true,
      Object.freeze({}),
      Object.preventExtensions({}),
      Object.seal({}),
    ]) {
      assert.doesNotThrow(() => {
        renderParticles(badCtx, rain, { type: "rain", puddleRipples: true }, 1280, 720, false);
        renderParticles(badCtx, rain, { type: "rain", puddleRipples: true }, 1280, 720, true);
        renderParticles(badCtx, pulse, { type: "network-pulse" }, 1280, 720, false);
      });
    }
  }

  // (11.3) segmentInsidePolygon & buildWalkWaypoints handle ultra-narrow < 1e-5 notch
  {
    const ultraNarrowNotchPoly = [
      [10, 50],
      [34.999998, 50],
      [34.999998, 85],
      [35.000002, 85],
      [35.000002, 50],
      [90, 50],
      [90, 95],
      [10, 95],
    ];
    const a = { x: 34.999996, y: 60 };
    const b = { x: 35.000004, y: 60 };
    assert.equal(
      segmentInsidePolygon(a, b, ultraNarrowNotchPoly),
      false,
      "Segment crossing < 1e-5 notch must return false",
    );
    const routed = buildWalkWaypoints(a, b, ultraNarrowNotchPoly);
    assert.ok(routed.length >= 3, "buildWalkWaypoints must route around < 1e-5 notch");
    for (let i = 0; i < routed.length; i += 1) {
      assert.ok(isPointInPolygon(routed[i].x, routed[i].y, ultraNarrowNotchPoly));
      if (i > 0) {
        assert.ok(
          segmentInsidePolygon(routed[i - 1], routed[i], ultraNarrowNotchPoly),
          `Ultra-narrow notch segment ${i - 1}->${i} escaped polygon`,
        );
      }
    }
  }

  // (11.4) createParticles & renderFrame validate positive-finite stage dimensions
  {
    for (const [presetName, effectCfg] of Object.entries(manifest.effects)) {
      const pts = createParticles(effectCfg, NaN, -5, createSeededRng(7));
      assert.equal(pts.length, effectCfg.count);
      for (const p of pts) {
        assert.ok(
          Number.isFinite(p.x) && p.x >= 0 && p.x <= DEFAULT_STAGE_WIDTH,
          `Invalid x for ${presetName}: ${p.x}`,
        );
        assert.ok(
          Number.isFinite(p.y) && p.y >= 0 && p.y <= DEFAULT_STAGE_HEIGHT,
          `Invalid y for ${presetName}: ${p.y}`,
        );
      }
    }

    const { stageFrame, ops } = createRecordingCanvasAndStageFrame();
    const scheduler = createFakeScheduler();
    const { matchMedia } = createFakeMatchMedia(true);
    const badManifest = { ...manifest, stageWidth: "invalid", stageHeight: -100 };
    const ctrl = createStageController({
      stageFrame,
      manifest: badManifest,
      matchMedia,
      ...scheduler,
      async loadImageImpl(src) {
        return { src, width: 1280, height: 720 };
      },
    });
    ctrl.getCanvas().width = -50;
    ctrl.getCanvas().height = 0;
    ops.length = 0;
    await ctrl.setRoom("leftys-bar", { ambient: false });
    const clearOp = ops.find((op) => op.op === "clearRect");
    assert.ok(clearOp, "Expected clearRect op during renderFrame");
    assert.equal(clearOp.w, DEFAULT_STAGE_WIDTH);
    assert.equal(clearOp.h, DEFAULT_STAGE_HEIGHT);
    const fillOp = ops.find((op) => op.op === "fillRect");
    assert.equal(fillOp.w, DEFAULT_STAGE_WIDTH);
    assert.equal(fillOp.h, DEFAULT_STAGE_HEIGHT);
    ctrl.destroy();
  }
}

// 12. Regression suite: Reviewer 5 & Challenger 5 defects
{
  // (12.1) walkTo started while setRoom("vip-lounge") awaits plate load is cancelled cleanly on commit
  {
    const { stageFrame } = createRecordingCanvasAndStageFrame();
    const scheduler = createFakeScheduler();
    const { matchMedia } = createFakeMatchMedia(false);
    let blockVipPlate = false;
    let signalVipPlateStarted = null;
    let releaseVipPlate = null;
    const vipPlateStarted = new Promise((resolve) => {
      signalVipPlateStarted = resolve;
    });

    const ctrl = createStageController({
      stageFrame,
      manifest,
      matchMedia,
      ...scheduler,
      async loadImageImpl(src) {
        if (blockVipPlate && src.includes("vip-plate")) {
          signalVipPlateStarted();
          await new Promise((resolve) => {
            releaseVipPlate = resolve;
          });
        }
        return { src, width: 1280, height: 720 };
      },
    });

    await ctrl.setRoom("leftys-bar", { spawn: { x: 25, y: 82 }, ambient: false });
    assert.equal(ctrl.getState().roomId, "leftys-bar");

    blockVipPlate = true;
    const pendingRoom = ctrl.setRoom("vip-lounge", { ambient: false });
    await vipPlateStarted;
    assert.ok(typeof releaseVipPlate === "function");

    // (90, 72) is inside leftys-bar walkPolygon, outside vip-lounge walkPolygon
    const midTransitionWalk = ctrl.walkTo(90, 72, { speedPctPerSec: 120 });
    assert.equal(ctrl.getState().walking, true);
    scheduler.flushNextFrame(32);

    releaseVipPlate();
    const committedSnap = await pendingRoom;
    const walkSnap = await midTransitionWalk;

    assert.equal(committedSnap.roomId, "vip-lounge");
    assert.equal(walkSnap.cancelled, true);
    assert.equal(ctrl.getState().roomId, "vip-lounge");
    assert.equal(ctrl.getState().walking, false);
    assert.equal(ctrl.getState().animation, "idle");
    assert.equal(scheduler.pendingCount(), 0);

    const vipPoly = manifest.rooms["vip-lounge"].walkPolygon;
    assert.ok(
      isPointInPolygon(ctrl.getState().position.x, ctrl.getState().position.y, vipPoly),
      `Sprite escaped vip-lounge walkPolygon: (${ctrl.getState().position.x}, ${ctrl.getState().position.y})`,
    );
    ctrl.destroy();
  }

  // (12.2) segmentInsidePolygon & buildWalkWaypoints detect < 1e-5 notches on room-span segments
  {
    const ultraNarrowNotchPoly = [
      [10, 50],
      [34.999998, 50],
      [34.999998, 85],
      [35.000002, 85],
      [35.000002, 50],
      [90, 50],
      [90, 95],
      [10, 95],
    ];
    assert.equal(
      segmentInsidePolygon({ x: 20, y: 60 }, { x: 80, y: 60 }, ultraNarrowNotchPoly),
      false,
      "Room-span segment crossing 4e-6 notch must return false",
    );
    const routedUltra = buildWalkWaypoints(
      { x: 15, y: 60 },
      { x: 85, y: 60 },
      ultraNarrowNotchPoly,
    );
    assert.ok(routedUltra.length >= 3, "Room-span walk across 4e-6 notch must route around notch");
    for (let i = 0; i < routedUltra.length; i += 1) {
      assert.ok(isPointInPolygon(routedUltra[i].x, routedUltra[i].y, ultraNarrowNotchPoly));
      if (i > 0) {
        const segA = routedUltra[i - 1];
        const segB = routedUltra[i];
        assert.ok(
          segmentInsidePolygon(segA, segB, ultraNarrowNotchPoly),
          `Room-span 4e-6 notch segment ${i - 1}->${i} escaped polygon`,
        );
        assert.ok(
          isPointInPolygon((segA.x + segB.x) * 0.5, (segA.y + segB.y) * 0.5, ultraNarrowNotchPoly),
        );
      }
    }

    const tinyNotchPoly = [
      [10, 50],
      [34.9999995, 50],
      [34.9999995, 85],
      [35.0000005, 85],
      [35.0000005, 50],
      [90, 50],
      [90, 95],
      [10, 95],
    ];
    assert.equal(
      segmentInsidePolygon({ x: 15, y: 60 }, { x: 85, y: 60 }, tinyNotchPoly),
      false,
      "Room-span segment crossing 1e-6 notch must return false",
    );
    const routedTiny = buildWalkWaypoints({ x: 25, y: 60 }, { x: 45, y: 60 }, tinyNotchPoly);
    assert.ok(routedTiny.length >= 3, "Asymmetric walk across 1e-6 notch must route around notch");
    for (let i = 0; i < routedTiny.length; i += 1) {
      assert.ok(isPointInPolygon(routedTiny[i].x, routedTiny[i].y, tinyNotchPoly));
      if (i > 0) {
        const segA = routedTiny[i - 1];
        const segB = routedTiny[i];
        assert.ok(
          segmentInsidePolygon(segA, segB, tinyNotchPoly),
          `1e-6 notch segment ${i - 1}->${i} escaped polygon`,
        );
        assert.ok(
          isPointInPolygon((segA.x + segB.x) * 0.5, (segA.y + segB.y) * 0.5, tinyNotchPoly),
        );
        if ((segA.x - 35) * (segB.x - 35) <= 0 && segA.x !== segB.x) {
          const tCross = (35 - segA.x) / (segB.x - segA.x);
          const yCross = segA.y + (segB.y - segA.y) * tCross;
          assert.ok(
            isPointInPolygon(35, yCross, tinyNotchPoly),
            `Crossing at x=35 (y=${yCross}) must stay inside tinyNotchPoly`,
          );
        }
      }
    }

    const eightMicroNotchPoly = [
      [5, 50],
      [34.999996, 50],
      [34.999996, 85],
      [35.000004, 85],
      [35.000004, 50],
      [95, 50],
      [95, 95],
      [5, 95],
    ];
    assert.equal(
      segmentInsidePolygon({ x: 8, y: 60 }, { x: 90, y: 60 }, eightMicroNotchPoly),
      false,
      "Length-82 segment crossing 8e-6 notch must return false",
    );
  }

  // (12.3) renderParticles & renderFrame do not throw when ctx.globalAlpha getter throws
  {
    const throwingAlphaCtx = {
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      imageSmoothingEnabled: true,
      get globalAlpha() {
        throw new Error("Simulated host-guarded globalAlpha getter failure");
      },
      set globalAlpha(_v) {
        throw new Error("Simulated host-guarded globalAlpha setter failure");
      },
      save() {},
      restore() {},
      clearRect() {},
      fillRect() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      ellipse() {},
      fill() {},
      stroke() {},
      drawImage() {},
    };

    const motes = [{ type: "neon-bar", x: 200, y: 150, radius: 2.5, phase: 0.4, accent: false }];
    assert.doesNotThrow(() => {
      renderParticles(throwingAlphaCtx, motes, { type: "neon-bar" }, 1280, 720, false);
      renderParticles(throwingAlphaCtx, motes, { type: "neon-bar" }, 1280, 720, true);
    });

    const scheduler = createFakeScheduler();
    const { matchMedia } = createFakeMatchMedia(true);
    const canvasWithThrowingCtx = {
      width: 1280,
      height: 720,
      style: {},
      classList: { add() {} },
      setAttribute() {},
      getContext(kind) {
        return kind === "2d" ? throwingAlphaCtx : null;
      },
    };
    const ctrl = createStageController({
      canvas: canvasWithThrowingCtx,
      manifest,
      matchMedia,
      ...scheduler,
      async loadImageImpl(src) {
        return { src, width: 1280, height: 720 };
      },
    });
    await assert.doesNotReject(async () => {
      await ctrl.setScene(
        {
          room: { id: "leftys-bar", backdrop: "bar.svg", route: "/bar", hotspots: {} },
          things: [{ id: "lefty", name: "Lefty" }],
        },
        { ambient: false },
      );
      ctrl.renderFrame();
    });
    ctrl.destroy();
  }

  // (12.4) stepParticles(particles, effect, 0.016, true, true) falls back to 1280x720, not 1x1
  {
    const rainEffect = { type: "rain", speed: 40, angleDeg: 12, puddleRipples: true };
    const rainInput = [{ type: "rain", x: 640, y: 360, length: 16, speedScale: 1, ripplePhase: 0.2 }];
    const steppedRain = stepParticles(rainInput, rainEffect, 0.016, true, true);
    assert.equal(steppedRain.length, 1);
    assert.ok(
      steppedRain[0].x > 600 && steppedRain[0].x < 680,
      `Expected rain x near 640 with 1280 fallback, got ${steppedRain[0].x}`,
    );
    assert.ok(
      steppedRain[0].y > 320 && steppedRain[0].y < 400,
      `Expected rain y near 360 with 720 fallback, got ${steppedRain[0].y}`,
    );

    const moteEffect = { type: "neon-bar", speed: 18, flickerHz: 0.7 };
    const moteInput = [{ type: "neon-bar", x: 512, y: 400, vx: 10, vy: -8, phase: 0.1 }];
    const steppedMote = stepParticles(moteInput, moteEffect, 0.016, true, true);
    assert.equal(steppedMote.length, 1);
    assert.ok(
      steppedMote[0].x > 500 && steppedMote[0].x < 524,
      `Expected mote x near 512 with 1280 fallback, got ${steppedMote[0].x}`,
    );
    assert.ok(
      steppedMote[0].y > 390 && steppedMote[0].y < 410,
      `Expected mote y near 400 with 720 fallback, got ${steppedMote[0].y}`,
    );
  }
}

// 13. Dual Graphics Style ("sci" vs photorealistic "noir") switcher & cinematic pass
{
  assert.deepEqual(GRAPHICS_STYLES, ["sci", "noir"]);
  assert.equal(DEFAULT_GRAPHICS_STYLE, "sci");
  assert.equal(normalizeGraphicsStyle("noir"), "noir");
  assert.equal(normalizeGraphicsStyle(" NOIR "), "noir");
  assert.equal(normalizeGraphicsStyle("sci"), "sci");
  assert.equal(normalizeGraphicsStyle("vga"), "sci");
  assert.equal(normalizeGraphicsStyle(null), "sci");

  const barCfg = resolveRoomConfig(manifest, "leftys-bar");
  const sciPlate = resolveStylePlate(barCfg, "sci");
  const noirPlate = resolveStylePlate(barCfg, "noir");
  assert.equal(sciPlate.webp, "./assets/bar-plate.webp");
  assert.equal(noirPlate.webp, "./assets/bar-noir-plate.webp");
  assert.equal(resolveStyleForeground(barCfg, "sci"), "./assets/bar-fg.png");
  assert.equal(resolveStyleForeground(barCfg, "noir"), null);
  assert.equal(resolveStyleEffectName(barCfg, "sci"), "neon-bar");
  assert.equal(resolveStyleEffectName(barCfg, "noir"), "noir-lounge");

  const sciSpriteMeta = resolveStyleSpriteMeta(manifest, "sci");
  const noirSpriteMeta = resolveStyleSpriteMeta(manifest, "noir");
  assert.equal(sciSpriteMeta.src, "./assets/larry-sheet.png");
  assert.equal(noirSpriteMeta.src, "./assets/larry-noir-sheet.png");
  assert.equal(sciSpriteMeta.displayScale, 3.0);
  assert.equal(noirSpriteMeta.displayScale, 1.5);

  const sciBox = computeSpriteDrawBox(50, 81, barCfg, sciSpriteMeta, 1280, 720);
  const noirBox = computeSpriteDrawBox(50, 81, barCfg, noirSpriteMeta, 1280, 720);
  assert.ok(Math.abs(noirBox.dw - sciBox.dw) < 1e-6);
  assert.ok(Math.abs(noirBox.dh - sciBox.dh) < 1e-6);

  // Full controller toggle with gradients & reduced motion support
  const { stageFrame, ctx, drawImageCalls } = createRecordingCanvasAndStageFrame();
  const gradientCalls = [];
  ctx.createLinearGradient = (x0, y0, x1, y1) => {
    gradientCalls.push({ kind: "linear", x0, y0, x1, y1 });
    return { addColorStop() {} };
  };
  ctx.createRadialGradient = (x0, y0, r0, x1, y1, r1) => {
    gradientCalls.push({ kind: "radial", x0, y0, r0, x1, y1, r1 });
    return { addColorStop() {} };
  };

  const scheduler = createFakeScheduler();
  const { matchMedia, mql } = createFakeMatchMedia(false);
  const controller = createStageController({
    stageFrame,
    manifest,
    matchMedia,
    ...scheduler,
    rng: createSeededRng(77),
    async loadImageImpl(src) {
      return { src, width: 1280, height: 720 };
    },
  });

  await controller.setScene(
    {
      room: { id: "leftys-bar", backdrop: "bar.svg", route: "/bar", hotspots: {} },
      things: [{ id: "lefty", name: "Lefty" }],
    },
    { ambient: false },
  );

  assert.equal(controller.getGraphicsStyle(), "sci");
  assert.equal(stageFrame.dataset.graphicsStyle, "sci");
  assert.equal(drawImageCalls[0].src, "./assets/bar-plate.webp");
  assert.equal(drawImageCalls[1].src, "./assets/posters/lotus-notes-ad.webp");
  assert.equal(drawImageCalls[2].src, "./assets/larry-sheet.png");
  assert.equal(drawImageCalls[2].imageSmoothingEnabled, false);
  assert.equal(drawImageCalls[3].src, "./assets/bar-fg.png");
  assert.ok(!controller.getState().lastRenderOrder.includes("noir-grade"));

  // Switch to noir mode and verify plate, 2x sprite, smoothing, suppressed pixel cutout, and noir-grade
  await controller.walkTo(36, 84, { instant: true });
  drawImageCalls.length = 0;
  gradientCalls.length = 0;
  const noirSnap = await controller.setGraphicsStyle("noir");
  assert.equal(noirSnap.graphicsStyle, "noir");
  assert.equal(stageFrame.dataset.graphicsStyle, "noir");
  assert.ok(Math.abs(noirSnap.position.x - 36) < 0.01);
  assert.ok(Math.abs(noirSnap.position.y - 84) < 0.01);
  assert.equal(
    drawImageCalls.some((c) => c.src === "./assets/bar-fg.png"),
    false,
    "noir mode suppresses bar-fg.png pixel cutout",
  );
  assert.equal(drawImageCalls[0].src, "./assets/bar-noir-plate.webp");
  assert.equal(drawImageCalls[1].src, "./assets/posters/lotus-notes-ad.webp");
  assert.equal(drawImageCalls[2].src, "./assets/larry-noir-sheet.png");
  assert.equal(drawImageCalls[2].imageSmoothingEnabled, true);
  assert.ok(noirSnap.lastRenderOrder.includes("noir-grade"));
  assert.ok(gradientCalls.length >= 2, "noir cinematic pass renders atmospheric gradients");

  // Searchlight penthouse scene renders cleanly too
  drawImageCalls.length = 0;
  await controller.setRoom("vip-lounge", { ambient: false });
  assert.equal(drawImageCalls[0].src, "./assets/vip-noir-plate.webp");
  assert.ok(controller.getState().lastRenderOrder.includes("noir-grade"));

  // Reduced-motion stays zero-timer under noir mode
  mql.dispatchChange(true);
  await controller.setGraphicsStyle("noir");
  assert.equal(controller.getState().activeTimers, 0);
  assert.equal(scheduler.pendingCount(), 0);

  // Explicit renderNoirCinematicGrade call on frozen ctx must not throw
  assert.doesNotThrow(() => {
    renderNoirCinematicGrade(Object.freeze({}), 1280, 720, barCfg, manifest.effects["noir-penthouse"], 1200, true);
  });

  // Switch back to sci restores pixel-art pipeline
  drawImageCalls.length = 0;
  const sciRestored = await controller.setGraphicsStyle("sci");
  assert.equal(sciRestored.graphicsStyle, "sci");
  assert.equal(stageFrame.dataset.graphicsStyle, "sci");
  assert.equal(drawImageCalls[0].src, "./assets/vip-plate.webp");
  assert.equal(drawImageCalls[1].src, "./assets/larry-sheet.png");
  assert.equal(drawImageCalls[1].imageSmoothingEnabled, false);
  assert.equal(drawImageCalls[2].src, "./assets/vip-fg.png");
  assert.ok(!sciRestored.lastRenderOrder.includes("noir-grade"));

  controller.destroy();
}

// ---------------------------------------------------------------------------
// 11. Wave A: Procedural Room Synthesizer & Clipart Prop Engine (visuals.js)
// ---------------------------------------------------------------------------
{
  assert.ok(ROOM_MOTIFS.includes("diner"));
  assert.ok(ROOM_MOTIFS.includes("office"));
  assert.ok(PROP_ICONS.length >= 20, `Expected >= 20 clipart icons, got ${PROP_ICONS.length}`);

  assert.equal(hasManifestRoom(manifest, "back-alley"), true);
  assert.equal(hasManifestRoom(manifest, { id: "diner-booth", route: "/diner" }), false);
  assert.equal(
    hasManifestRoom(manifest, { id: "back-alley", backdrop: "motif:diner" }),
    false,
    "Explicit motif override bypasses built-in plate",
  );

  assert.equal(inferRoomMotif({ id: "midnight-diner", name: "Starlight Diner" }), "diner");
  assert.equal(inferRoomMotif({ id: "precinct", backdrop: "motif:office" }), "office");
  assert.equal(inferRoomMotif({ id: "custom-99", description: "Neon street corner" }), "street");

  assert.equal(inferPropIcon({ kind: "drink", name: "Cold Espresso" }), "drink");
  assert.equal(inferPropIcon({ kind: "record", name: "Terminal Kiosk", properties: { icon: "computer" } }), "computer");
  assert.equal(inferPropIcon({ kind: "evidence", name: "Brass Key" }), "key");

  assert.equal(isSafeBackdropUrl("https://example.com/plate.webp"), true);
  assert.equal(isSafeBackdropUrl("./assets/bar-plate.webp"), true);
  assert.equal(isSafeBackdropUrl("javascript:alert(1)"), false);
  assert.equal(isSafeBackdropUrl("data:image/svg+xml,<svg/>"), false);
  assert.equal(isSafeBackdropUrl("http://insecure.example/a.png"), false);
  assert.equal(isSafeBackdropUrl("//evil.example/a.png"), false);

  const { stageFrame, ctx, ops, drawImageCalls } = createRecordingCanvasAndStageFrame();
  ctx.createLinearGradient = () => ({ addColorStop() {} });
  ctx.createRadialGradient = () => ({ addColorStop() {} });
  ctx.strokeRect = () => {};
  ctx.fillText = () => {};

  const scheduler = createFakeScheduler();
  const controller = createStageController({
    stageFrame,
    manifest,
    reducedMotion: true,
    ...scheduler,
    async loadImageImpl(src) {
      return { src, width: 1280, height: 720 };
    },
  });

  const snapSci = await controller.setScene(
    {
      room: {
        id: "night-diner",
        name: "Night Owl Diner",
        route: "/diner",
        description: "Chrome stools and coffee pot",
        hotspots: {},
      },
      things: [
        { id: "coffee-mug", kind: "drink", name: "Coffee Mug" },
        { id: "jukebox", kind: "machine", name: "Vintage Jukebox" },
      ],
    },
    { ambient: false },
  );

  assert.ok(snapSci.lastRenderOrder.includes("procedural-plate"));
  assert.equal(controller.getRoomConfig()?.procedural, true);
  assert.equal(controller.getRoomConfig()?.motif, "diner");
  assert.ok(ops.some((o) => o.op === "arc"), "procedural entities draw scaled clipart arcs");

  await controller.setGraphicsStyle("noir");
  const snapNoir = controller.getState();
  assert.equal(snapNoir.graphicsStyle, "noir");
  assert.ok(snapNoir.lastRenderOrder.includes("procedural-plate"));
  assert.ok(snapNoir.lastRenderOrder.includes("noir-grade"));

  // Custom safe https:// backdrop URL loads via loadImageImpl
  drawImageCalls.length = 0;
  await controller.setScene(
    {
      room: {
        id: "custom-skyline",
        name: "Skyline Deck",
        route: "/skyline",
        backdrop: "https://cdn.example.com/skyline.webp",
        hotspots: {},
      },
      things: [],
    },
    { ambient: false },
  );
  assert.equal(drawImageCalls[0]?.src, "https://cdn.example.com/skyline.webp");

  // Direct frozen-context safety checks
  assert.doesNotThrow(() => {
    renderProceduralBackdrop(Object.freeze({}), 1280, 720, { id: "diner" }, "noir", 0, true);
    renderPropClipart(Object.freeze({}), "key", 100, 100, 1, "sci", "Key");
  });

  controller.destroy();
}

console.log("test-stage-smoke.mjs: all assertions passed");
