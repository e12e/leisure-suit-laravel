/**
 * Canvas 2D SCI/VGA 5-Layer Stage Controller.
 */

import {
  isSafeBackdropUrl,
  buildProceduralRoomConfig,
  renderProceduralBackdrop,
} from "../visuals.js";
import {
  DEFAULT_STAGE_WIDTH,
  DEFAULT_STAGE_HEIGHT,
  DEFAULT_MANIFEST_URL,
  REDUCED_MOTION_QUERY,
  clamp,
  resolvePositiveDimension,
  setCtxProp,
  readCtxProp,
  callCtxMethod,
  normalizeGraphicsStyle,
  resolveStylePlate,
  resolveStyleForeground,
  resolveStyleEffectName,
  resolveStyleSpriteMeta,
  resolveEntitySpriteMeta,
  loadStageManifest,
  resolveRoomConfig,
  hasManifestRoom,
} from "./assets.js";
import {
  distanceBetween,
  computeDepthScale,
  clampToWalkPolygon,
  buildWalkWaypoints,
  computeSpriteFrameRect,
  computeSpriteDrawBox,
} from "./sprite.js";
import {
  createParticles,
  stepParticles,
  renderParticles,
  renderEntityMarkers,
  renderNoirCinematicGrade,
} from "./particles.js";

function defaultLoadImage(src) {
  return new Promise((resolve, reject) => {
    const ImageCtor = globalThis.Image;
    if (typeof ImageCtor !== "function") {
      reject(new Error(`No Image constructor available to load ${src}`));
      return;
    }
    const img = new ImageCtor();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load image: ${src}`));
    img.src = src;
  });
}

function defaultNow() {
  if (globalThis.performance && typeof globalThis.performance.now === "function") {
    return globalThis.performance.now();
  }
  return Date.now();
}

function configureCanvasElement(canvasEl, stageFrame, stageWidth, stageHeight) {
  if (!canvasEl) {
    return;
  }
  canvasEl.width = stageWidth;
  canvasEl.height = stageHeight;
  if (typeof canvasEl.setAttribute === "function") {
    canvasEl.setAttribute("aria-hidden", "true");
  } else {
    canvasEl.ariaHidden = "true";
  }
  if (canvasEl.classList && typeof canvasEl.classList.add === "function") {
    canvasEl.classList.add("stage-canvas");
  }
  if (canvasEl.style) {
    canvasEl.style.position = "absolute";
    canvasEl.style.inset = "0";
    canvasEl.style.width = "100%";
    canvasEl.style.height = "100%";
    canvasEl.style.display = "block";
    canvasEl.style.pointerEvents = "none";
  }

  if (stageFrame && !canvasEl.parentNode) {
    const hotspotLayer =
      typeof stageFrame.querySelector === "function"
        ? stageFrame.querySelector("#hotspot-layer")
        : null;
    if (hotspotLayer && typeof stageFrame.insertBefore === "function") {
      stageFrame.insertBefore(canvasEl, hotspotLayer);
    } else if (typeof stageFrame.append === "function") {
      stageFrame.append(canvasEl);
    } else if (typeof stageFrame.appendChild === "function") {
      stageFrame.appendChild(canvasEl);
    }
  }
}

/**
 * Create a Canvas 2D SCI stage controller.
 *
 * @param {object} options
 * @returns {object} Stage controller API
 */
export function createStageController(options = {}) {
  const manifestUrl = options.manifestUrl || DEFAULT_MANIFEST_URL;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const loadImageFn = options.loadImageImpl || defaultLoadImage;
  const matchMediaFn =
    options.matchMedia ||
    (typeof globalThis.window?.matchMedia === "function"
      ? globalThis.window.matchMedia.bind(globalThis.window)
      : null);
  const rafFn =
    options.requestAnimationFrameImpl ||
    (typeof globalThis.requestAnimationFrame === "function"
      ? globalThis.requestAnimationFrame.bind(globalThis)
      : null);
  const cancelRafFn =
    options.cancelAnimationFrameImpl ||
    (typeof globalThis.cancelAnimationFrame === "function"
      ? globalThis.cancelAnimationFrame.bind(globalThis)
      : null);
  const setTimeoutFn = options.setTimeoutImpl || globalThis.setTimeout.bind(globalThis);
  const clearTimeoutFn = options.clearTimeoutImpl || globalThis.clearTimeout.bind(globalThis);
  const nowFn = options.nowImpl || defaultNow;
  const rng = typeof options.rng === "function" ? options.rng : Math.random;

  const stageFrame = options.stageFrame || options.container || null;
  let canvasEl = options.canvas || null;
  if (!canvasEl && stageFrame && typeof stageFrame.querySelector === "function") {
    canvasEl =
      stageFrame.querySelector("canvas.stage-canvas") || stageFrame.querySelector("canvas");
  }
  if (!canvasEl && stageFrame) {
    const doc = stageFrame.ownerDocument || globalThis.document;
    if (doc && typeof doc.createElement === "function") {
      canvasEl = doc.createElement("canvas");
      canvasEl.className = "stage-canvas";
    }
  }

  let manifest = options.manifest || null;
  let manifestPromise = null;
  let initialized = Boolean(manifest);
  let destroyed = false;
  let stageReady = false;
  let graphicsStyle = normalizeGraphicsStyle(
    options.graphicsStyle || manifest?.defaultGraphicsStyle,
  );
  let lastRoomAmbient = true;

  let currentScene = null;
  let currentEntities = [];
  let currentHotspots = {};
  let currentRoomKey = null;
  let currentRoomConfig = manifest ? resolveRoomConfig(manifest, manifest.defaultRoom) : null;

  let position = { x: 50, y: 82 };
  let animation = "idle";
  let lastWalkAnim = "walk-right";
  let frameStep = 0;

  let plateImage = null;
  let fgImage = null;
  let spriteImage = null;
  let entitySpriteImages = new Map();
  let posterOverrides = new Map();
  const posterLoadingSet = new Set();
  const posterFailedSet = new Set();
  let particles = [];
  let lastRenderOrder = [];
  let assetLoadToken = 0;

  const imageCache = new Map();
  const pendingRafIds = new Set();
  const pendingTimeoutIds = new Set();
  let ambientLoopToken = null;
  let lastAmbientTs = null;
  let activeWalk = null;

  const mql = typeof matchMediaFn === "function" ? matchMediaFn(REDUCED_MOTION_QUERY) : null;
  let reducedMotion =
    typeof options.reducedMotion === "boolean" ? options.reducedMotion : Boolean(mql?.matches);

  if (stageFrame?.dataset) {
    stageFrame.dataset.graphicsStyle = graphicsStyle;
  }

  if (canvasEl) {
    configureCanvasElement(
      canvasEl,
      stageFrame,
      resolvePositiveDimension(manifest?.stageWidth, DEFAULT_STAGE_WIDTH),
      resolvePositiveDimension(manifest?.stageHeight, DEFAULT_STAGE_HEIGHT),
    );
  }

  function scheduleTick(cb) {
    if (destroyed) {
      return null;
    }
    if (typeof rafFn === "function") {
      let id;
      id = rafFn((ts) => {
        pendingRafIds.delete(id);
        const resolvedTs = typeof ts === "number" && Number.isFinite(ts) ? ts : nowFn();
        cb(resolvedTs);
      });
      pendingRafIds.add(id);
      return { kind: "raf", id };
    }
    let id;
    id = setTimeoutFn(() => {
      pendingTimeoutIds.delete(id);
      cb(nowFn());
    }, 16);
    pendingTimeoutIds.add(id);
    return { kind: "timeout", id };
  }

  function cancelTick(token) {
    if (!token) {
      return;
    }
    if (token.kind === "raf") {
      pendingRafIds.delete(token.id);
      if (typeof cancelRafFn === "function") {
        cancelRafFn(token.id);
      }
    } else if (token.kind === "timeout") {
      pendingTimeoutIds.delete(token.id);
      clearTimeoutFn(token.id);
    }
  }

  function cancelAmbientLoop() {
    if (ambientLoopToken) {
      cancelTick(ambientLoopToken);
      ambientLoopToken = null;
    }
    lastAmbientTs = null;
  }

  function loadCachedImage(src) {
    if (!src) {
      return Promise.resolve(null);
    }
    if (imageCache.has(src)) {
      return Promise.resolve(imageCache.get(src));
    }
    return Promise.resolve(loadImageFn(src)).then((img) => {
      if (img) {
        imageCache.set(src, img);
      }
      return img;
    });
  }

  async function loadPlateImage(roomConfig, style = graphicsStyle) {
    if (roomConfig?.procedural) {
      if (roomConfig.customBackdropUrl && isSafeBackdropUrl(roomConfig.customBackdropUrl)) {
        try {
          const customImg = await loadCachedImage(roomConfig.customBackdropUrl);
          if (customImg) {
            return customImg;
          }
        } catch (err) {
          options.onError?.(err);
        }
      }
      return null;
    }
    const activePlate = resolveStylePlate(roomConfig, style);
    const candidates = [
      activePlate?.webp,
      activePlate?.png,
      roomConfig?.svgFallback,
    ].filter((s) => typeof s === "string" && s.length > 0);

    for (const src of candidates) {
      try {
        const img = await loadCachedImage(src);
        if (img) {
          return img;
        }
      } catch (err) {
        options.onError?.(err);
      }
    }
    return null;
  }

  function getSpriteMeta(style = graphicsStyle) {
    return (
      resolveStyleSpriteMeta(manifest, style) || {
        src: "./assets/larry-sheet.png",
        frameWidth: 64,
        frameHeight: 96,
        columns: 4,
        rows: 3,
        frames: 12,
        fps: 8,
        anchor: { x: 0.5, y: 0.92 },
        animations: {
          idle: { row: 0, frames: 4, frameIndices: [0, 1, 2, 3], fps: 3 },
          "walk-right": { row: 1, frames: 4, frameIndices: [4, 5, 6, 7], fps: 8 },
          "walk-left": { row: 2, frames: 4, frameIndices: [8, 9, 10, 11], fps: 8 },
        },
      }
    );
  }

  function getEffectConfig(style = graphicsStyle) {
    const effectName = resolveStyleEffectName(currentRoomConfig, style);
    if (!effectName) {
      return null;
    }
    return manifest?.effects?.[effectName] || null;
  }

  function resolveRoomPosterMounts(roomConfig = currentRoomConfig, style = graphicsStyle) {
    if (!roomConfig || typeof roomConfig !== "object") {
      return [];
    }
    const styleMounts =
      style !== "sci" && Array.isArray(roomConfig?.styles?.[style]?.posterMounts)
        ? roomConfig.styles[style].posterMounts
        : null;
    if (styleMounts) {
      return styleMounts;
    }
    return Array.isArray(roomConfig.posterMounts) ? roomConfig.posterMounts : [];
  }

  function normalizePosterThingId(thingId) {
    return String(thingId || "")
      .trim()
      .toLowerCase();
  }

  function findScenePosterUrl(thingIdNorm) {
    for (const thing of currentEntities) {
      if (normalizePosterThingId(thing?.id) === thingIdNorm) {
        const u = String(thing?.properties?.poster || thing?.props?.poster || "").trim();
        if (u) {
          return u;
        }
      }
    }
    return "";
  }

  function resolvePosterMountSource(mount) {
    const thingIdNorm = normalizePosterThingId(mount?.thingId);
    if (!thingIdNorm) {
      return { src: "", overridden: false };
    }
    const overrideUrl = posterOverrides.get(thingIdNorm) || "";
    if (mount?.mode === "override-only" && !overrideUrl) {
      return { src: "", overridden: false };
    }
    if (overrideUrl) {
      return { src: overrideUrl, overridden: true };
    }
    const sceneUrl = findScenePosterUrl(thingIdNorm);
    const defaultSrc = String(mount?.defaultSrc || "").trim();
    return { src: sceneUrl || defaultSrc, overridden: false };
  }

  function drawPosterMount(ctx, width, height, mount, img, overridden) {
    const dx = Number(mount.x || 0) * width;
    const dy = Number(mount.y || 0) * height;
    const dw = Number(mount.w || 0) * width;
    const dh = Number(mount.h || 0) * height;
    if (!(dw > 0 && dh > 0)) {
      return;
    }
    const iw = resolvePositiveDimension(img?.naturalWidth ?? img?.width, dw);
    const ih = resolvePositiveDimension(img?.naturalHeight ?? img?.height, dh);
    const cropBottom = overridden
      ? 0
      : clamp(Number(mount.srcCropBottom || 0), 0, 0.45);
    const sh = Math.max(1, ih * (1 - cropBottom));

    callCtxMethod(ctx, "save");
    if (mount.matteColor) {
      setCtxProp(ctx, "fillStyle", mount.matteColor);
      callCtxMethod(ctx, "fillRect", dx, dy, dw, dh);
    }

    let rx = dx;
    let ry = dy;
    let rw = dw;
    let rh = dh;
    if (mount.fit === "contain" && iw > 0 && sh > 0) {
      const scale = Math.min(dw / iw, dh / sh);
      rw = iw * scale;
      rh = sh * scale;
      rx = dx + (dw - rw) / 2;
      ry = dy + (dh - rh) / 2;
    }

    setCtxProp(ctx, "imageSmoothingEnabled", true);
    if (cropBottom > 0 && (img?.naturalWidth || img?.width) && (img?.naturalHeight || img?.height)) {
      callCtxMethod(ctx, "drawImage", img, 0, 0, iw, sh, rx, ry, rw, rh);
    } else {
      callCtxMethod(ctx, "drawImage", img, rx, ry, rw, rh);
    }

    if (mount.tint) {
      setCtxProp(ctx, "fillStyle", mount.tint);
      callCtxMethod(ctx, "fillRect", dx, dy, dw, dh);
    }
    if (mount.frameColor && Number(mount.frameWidth) > 0) {
      setCtxProp(ctx, "strokeStyle", mount.frameColor);
      setCtxProp(ctx, "lineWidth", Number(mount.frameWidth));
      callCtxMethod(ctx, "strokeRect", dx, dy, dw, dh);
    }
    callCtxMethod(ctx, "restore");
  }

  function buildStateSnapshot() {
    const spriteMeta = getSpriteMeta();
    const frameRect = computeSpriteFrameRect(spriteMeta, animation, frameStep);
    const scale = computeDepthScale(position.y, currentRoomConfig?.walkBounds);
    return {
      initialized,
      destroyed,
      graphicsStyle,
      roomId: currentRoomConfig?.id || null,
      roomKey: currentRoomKey,
      position: { x: position.x, y: position.y },
      scale,
      animation,
      frameStep,
      frameIndex: frameRect.frameIndex,
      walking: Boolean(activeWalk),
      reducedMotion,
      stageReady,
      activeTimers: pendingRafIds.size + pendingTimeoutIds.size,
      entityCount: currentEntities.length,
      lastRenderOrder: [...lastRenderOrder],
    };
  }

  function renderFrame(_nowMs = nowFn()) {
    if (destroyed || !canvasEl) {
      return buildStateSnapshot();
    }
    const ctx = typeof canvasEl.getContext === "function" ? canvasEl.getContext("2d") : null;
    if (!ctx || typeof ctx !== "object") {
      return buildStateSnapshot();
    }

    const width = resolvePositiveDimension(
      manifest?.stageWidth,
      resolvePositiveDimension(canvasEl.width, DEFAULT_STAGE_WIDTH),
    );
    const height = resolvePositiveDimension(
      manifest?.stageHeight,
      resolvePositiveDimension(canvasEl.height, DEFAULT_STAGE_HEIGHT),
    );
    const renderOrder = [];

    // z=0: Clear canvas, ambient base fill, and room plate (or procedural motif)
    callCtxMethod(ctx, "clearRect", 0, 0, width, height);
    setCtxProp(ctx, "fillStyle", currentRoomConfig?.palette?.ambient || "#090b1a");
    callCtxMethod(ctx, "fillRect", 0, 0, width, height);
    if (plateImage) {
      callCtxMethod(ctx, "drawImage", plateImage, 0, 0, width, height);
      renderOrder.push("plate");
    } else if (currentRoomConfig?.procedural) {
      renderProceduralBackdrop(
        ctx,
        width,
        height,
        currentScene?.room || currentRoomConfig,
        graphicsStyle,
        _nowMs,
        reducedMotion,
      );
      renderOrder.push("procedural-plate");
    }

    // z=0.5: Mounted wall posters + live user-customized poster overrides
    const posterMounts = resolveRoomPosterMounts(currentRoomConfig, graphicsStyle);
    let drewPosterMount = false;
    for (const mount of posterMounts) {
      const { src, overridden } = resolvePosterMountSource(mount);
      if (!src) {
        continue;
      }
      if (imageCache.has(src)) {
        const posterImg = imageCache.get(src);
        if (posterImg) {
          drawPosterMount(ctx, width, height, mount, posterImg, overridden);
          drewPosterMount = true;
        }
      } else if (!posterLoadingSet.has(src) && !posterFailedSet.has(src)) {
        posterLoadingSet.add(src);
        loadCachedImage(src)
          .then((loadedPosterImg) => {
            posterLoadingSet.delete(src);
            if (!loadedPosterImg) {
              posterFailedSet.add(src);
              return;
            }
            if (!destroyed && stageReady) {
              renderFrame(nowFn());
            }
          })
          .catch(() => {
            posterLoadingSet.delete(src);
            posterFailedSet.add(src);
          });
      }
    }
    if (drewPosterMount) {
      renderOrder.push("poster-mounts");
    }

    // z=1: Ambient particles (static atmospheric frame when reducedMotion is active)
    const effectConfig = getEffectConfig();
    if (effectConfig && particles.length > 0) {
      renderParticles(ctx, particles, effectConfig, width, height, reducedMotion);
      renderOrder.push("particles");
    }

    // z=2: Scene entity markers / vector clipart + floor shadow + depth-scaled protagonist sprite
    if (currentEntities.length > 0) {
      renderEntityMarkers(
        ctx,
        currentEntities,
        currentHotspots,
        currentRoomConfig,
        width,
        height,
        graphicsStyle,
        { manifest, entitySpriteImages },
      );
      renderOrder.push("entities");
    }

    const spriteMeta = getSpriteMeta();
    const frameRect = computeSpriteFrameRect(spriteMeta, animation, frameStep);
    const drawBox = computeSpriteDrawBox(
      position.x,
      position.y,
      currentRoomConfig,
      spriteMeta,
      width,
      height,
    );

    const shadowRx = Math.max(1, Number.isFinite(drawBox.scale) ? 18 * drawBox.scale : 18);
    const shadowRy = Math.max(1, Number.isFinite(drawBox.scale) ? 6 * drawBox.scale : 6);
    const shadowR = Math.max(1, Number.isFinite(drawBox.scale) ? 12 * drawBox.scale : 12);
    if (Number.isFinite(drawBox.anchorX) && Number.isFinite(drawBox.anchorY)) {
      if (graphicsStyle === "noir") {
        // Subtle wet-floor specular reflection ellipse beneath character stance
        callCtxMethod(ctx, "save");
        setCtxProp(ctx, "fillStyle", "rgba(125, 211, 252, 0.16)");
        callCtxMethod(ctx, "beginPath");
        if (typeof readCtxProp(ctx, "ellipse") === "function") {
          callCtxMethod(
            ctx,
            "ellipse",
            drawBox.anchorX,
            drawBox.anchorY + 4 * drawBox.scale,
            shadowRx * 1.45,
            shadowRy * 1.85,
            0,
            0,
            Math.PI * 2,
          );
        } else {
          callCtxMethod(ctx, "arc", drawBox.anchorX, drawBox.anchorY + 4, shadowR, 0, Math.PI * 2);
        }
        callCtxMethod(ctx, "fill");
        callCtxMethod(ctx, "restore");
      }

      callCtxMethod(ctx, "save");
      setCtxProp(ctx, "fillStyle", currentRoomConfig?.palette?.floorShadow || "#060811");
      const alpha = readCtxProp(ctx, "globalAlpha");
      if (typeof alpha === "number" || alpha === undefined) {
        setCtxProp(ctx, "globalAlpha", graphicsStyle === "noir" ? 0.56 : 0.45);
      }
      callCtxMethod(ctx, "beginPath");
      if (typeof readCtxProp(ctx, "ellipse") === "function") {
        callCtxMethod(
          ctx,
          "ellipse",
          drawBox.anchorX,
          drawBox.anchorY,
          shadowRx,
          shadowRy,
          0,
          0,
          Math.PI * 2,
        );
      } else {
        callCtxMethod(ctx, "arc", drawBox.anchorX, drawBox.anchorY, shadowR, 0, Math.PI * 2);
      }
      callCtxMethod(ctx, "fill");
      callCtxMethod(ctx, "restore");
    }
    renderOrder.push("shadow");

    const styleConfig = manifest?.graphicsStyles?.[graphicsStyle] || null;
    const useImageSmoothing =
      typeof styleConfig?.imageSmoothing === "boolean"
        ? styleConfig.imageSmoothing
        : graphicsStyle === "noir";

    if (spriteImage) {
      callCtxMethod(ctx, "save");
      setCtxProp(ctx, "imageSmoothingEnabled", useImageSmoothing);
      callCtxMethod(
        ctx,
        "drawImage",
        spriteImage,
        frameRect.sx,
        frameRect.sy,
        frameRect.sw,
        frameRect.sh,
        drawBox.dx,
        drawBox.dy,
        drawBox.dw,
        drawBox.dh,
      );
      callCtxMethod(ctx, "restore");
      renderOrder.push("sprite");
    }

    // z=3: Foreground occlusion cutout strictly AFTER sprite drawImage (suppressed if style sets foreground: null)
    const activeForeground = resolveStyleForeground(currentRoomConfig, graphicsStyle);
    if (fgImage && activeForeground) {
      callCtxMethod(ctx, "drawImage", fgImage, 0, 0, width, height);
      renderOrder.push("foreground");
    }

    // z=3.5: Dreamy Blade Runner cinematic haze, bloom, searchlight & vignette
    if (graphicsStyle === "noir" && styleConfig?.cinematicGrade !== false) {
      renderNoirCinematicGrade(
        ctx,
        width,
        height,
        currentRoomConfig,
        effectConfig,
        _nowMs,
        reducedMotion,
      );
      renderOrder.push("noir-grade");
    }

    lastRenderOrder = renderOrder;
    return buildStateSnapshot();
  }

  function startAmbientLoop() {
    if (destroyed || reducedMotion || ambientLoopToken || !currentRoomConfig) {
      return;
    }
    const effectConfig = getEffectConfig();
    if (!effectConfig) {
      return;
    }
    const width = resolvePositiveDimension(manifest?.stageWidth, DEFAULT_STAGE_WIDTH);
    const height = resolvePositiveDimension(manifest?.stageHeight, DEFAULT_STAGE_HEIGHT);
    lastAmbientTs = nowFn();

    const tick = (ts) => {
      ambientLoopToken = null;
      if (destroyed || reducedMotion) {
        return;
      }
      const prevTs = lastAmbientTs ?? ts;
      lastAmbientTs = ts;
      const dtSec = clamp((ts - prevTs) / 1000, 0, 0.1);
      const eff = getEffectConfig();
      if (eff && particles.length > 0) {
        particles = stepParticles(particles, eff, dtSec, width, height);
      }
      if (!activeWalk) {
        const idleFps = getSpriteMeta()?.animations?.idle?.fps || 3;
        frameStep = Math.floor((ts / 1000) * idleFps) % 4;
        renderFrame(ts);
      }
      if (!destroyed && !reducedMotion) {
        ambientLoopToken = scheduleTick(tick);
      }
    };

    ambientLoopToken = scheduleTick(tick);
  }

  function cancelActiveWalk(snapToTarget = false) {
    if (!activeWalk) {
      return;
    }
    const walk = activeWalk;
    activeWalk = null;
    if (walk.token) {
      cancelTick(walk.token);
      walk.token = null;
    }
    if (snapToTarget) {
      position = { x: walk.target.x, y: walk.target.y };
      animation = "idle";
      frameStep = 0;
      renderFrame(nowFn());
      const snapshot = buildStateSnapshot();
      walk.onArrive?.(snapshot);
      options.onWalkComplete?.(snapshot);
      walk.resolve(snapshot);
    } else {
      animation = "idle";
      frameStep = 0;
      const snapshot = buildStateSnapshot();
      walk.resolve({ ...snapshot, cancelled: true });
    }
  }

  async function ensureManifestLoaded() {
    if (destroyed) {
      return null;
    }
    if (manifest) {
      initialized = true;
      return manifest;
    }
    if (!manifestPromise) {
      manifestPromise = loadStageManifest(manifestUrl, fetchImpl)
        .then((loaded) => {
          if (destroyed) {
            return null;
          }
          if (!manifest) {
            manifest = loaded;
          }
          initialized = true;
          if (canvasEl) {
            configureCanvasElement(
              canvasEl,
              stageFrame,
              resolvePositiveDimension(manifest.stageWidth, DEFAULT_STAGE_WIDTH),
              resolvePositiveDimension(manifest.stageHeight, DEFAULT_STAGE_HEIGHT),
            );
          }
          return manifest;
        })
        .finally(() => {
          manifestPromise = null;
        });
    }
    return manifestPromise;
  }

  async function init() {
    if (destroyed) {
      return buildStateSnapshot();
    }
    const loaded = await ensureManifestLoaded();
    if (destroyed || !loaded) {
      return buildStateSnapshot();
    }
    if (!currentRoomConfig && assetLoadToken === 0) {
      currentRoomConfig = resolveRoomConfig(manifest, manifest.defaultRoom);
      currentRoomKey = currentRoomConfig?.id || manifest.defaultRoom || null;
    }
    return buildStateSnapshot();
  }

  async function applyRoomState(roomOrKey, roomOptions = {}, scenePayload = null) {
    if (destroyed) {
      return buildStateSnapshot();
    }
    const token = ++assetLoadToken;
    cancelActiveWalk(false);
    cancelAmbientLoop();

    if (!manifest) {
      await ensureManifestLoaded();
    }
    if (destroyed || token !== assetLoadToken || !manifest) {
      return buildStateSnapshot();
    }

    const effectiveTarget =
      roomOrKey !== undefined && roomOrKey !== null
        ? roomOrKey
        : scenePayload?.room || roomOptions.room || manifest.defaultRoom;
    const isManifestMatch = hasManifestRoom(manifest, effectiveTarget, roomOptions.backdrop);
    const resolved = isManifestMatch
      ? resolveRoomConfig(manifest, effectiveTarget, roomOptions.backdrop)
      : buildProceduralRoomConfig(effectiveTarget, manifest, roomOptions.backdrop);
    const nextRoomKey = resolved?.id || null;

    const poly = resolved?.walkPolygon;
    let nextPosition;
    if (roomOptions.preservePosition) {
      const clamped = clampToWalkPolygon(position.x, position.y, poly);
      nextPosition = { x: clamped.x, y: clamped.y };
    } else {
      const spawn = roomOptions.spawn || resolved?.spawn || { x: 50, y: 82 };
      const clamped = clampToWalkPolygon(spawn.x, spawn.y, poly);
      nextPosition = { x: clamped.x, y: clamped.y };
    }

    const width = resolvePositiveDimension(manifest?.stageWidth, DEFAULT_STAGE_WIDTH);
    const height = resolvePositiveDimension(manifest?.stageHeight, DEFAULT_STAGE_HEIGHT);
    lastRoomAmbient = roomOptions.ambient !== false;
    const styleForRoom = graphicsStyle;
    const nextEffectName = resolveStyleEffectName(resolved, styleForRoom);
    const nextEffectConfig = nextEffectName
      ? manifest?.effects?.[nextEffectName] || null
      : null;
    const nextParticles = createParticles(nextEffectConfig, width, height, rng);
    const spriteSrc = getSpriteMeta(styleForRoom)?.src || "./assets/larry-sheet.png";
    const nextFgSrc = resolveStyleForeground(resolved, styleForRoom);
    const entitySpriteSrcs = new Set();
    const pendingEntities = Array.isArray(scenePayload?.entities) ? scenePayload.entities : [];
    for (const thing of pendingEntities) {
      const entityMeta = resolveEntitySpriteMeta(manifest, thing, styleForRoom);
      if (entityMeta?.src) {
        entitySpriteSrcs.add(entityMeta.src);
      }
    }
    const nextEntitySpriteImages = new Map();
    const pendingMounts = resolveRoomPosterMounts(resolved, styleForRoom);
    const pendingPosterSrcs = new Set();
    for (const mount of pendingMounts) {
      const idNorm = normalizePosterThingId(mount?.thingId);
      const ov = idNorm ? posterOverrides.get(idNorm) || "" : "";
      if (mount?.mode === "override-only" && !ov) {
        continue;
      }
      let src = ov;
      if (!src) {
        for (const t of pendingEntities) {
          if (normalizePosterThingId(t?.id) === idNorm) {
            src = String(t?.properties?.poster || t?.props?.poster || "").trim();
            if (src) break;
          }
        }
      }
      if (!src) {
        src = String(mount?.defaultSrc || "").trim();
      }
      if (src && !imageCache.has(src) && !posterFailedSet.has(src)) {
        pendingPosterSrcs.add(src);
      }
    }

    const [loadedPlate, loadedFg, loadedSprite] = await Promise.all([
      resolved ? loadPlateImage(resolved, styleForRoom) : Promise.resolve(null),
      nextFgSrc
        ? loadCachedImage(nextFgSrc).catch((err) => {
            options.onError?.(err);
            return null;
          })
        : Promise.resolve(null),
      loadCachedImage(spriteSrc).catch((err) => {
        options.onError?.(err);
        return null;
      }),
      ...Array.from(entitySpriteSrcs).map((src) =>
        loadCachedImage(src)
          .then((img) => {
            if (img) {
              nextEntitySpriteImages.set(src, img);
            }
          })
          .catch((err) => {
            options.onError?.(err);
          }),
      ),
      ...Array.from(pendingPosterSrcs).map((src) =>
        loadCachedImage(src).catch(() => {
          posterFailedSet.add(src);
          return null;
        }),
      ),
    ]);

    if (destroyed || token !== assetLoadToken) {
      return buildStateSnapshot();
    }

    cancelActiveWalk(false);
    cancelAmbientLoop();

    if (scenePayload) {
      currentScene = scenePayload.scene;
      currentEntities = scenePayload.entities;
      currentHotspots = scenePayload.hotspots;
    } else if (!roomOptions.preserveScene) {
      currentScene = null;
      currentEntities = [];
      currentHotspots = {};
    }
    currentRoomConfig = resolved;
    currentRoomKey = nextRoomKey;
    position = nextPosition;
    animation = "idle";
    frameStep = 0;
    particles = nextParticles;
    plateImage = loadedPlate;
    fgImage = loadedFg;
    spriteImage = loadedSprite;
    entitySpriteImages = nextEntitySpriteImages;
    stageReady = true;

    if (stageFrame?.dataset) {
      stageFrame.dataset.stageReady = "true";
      stageFrame.dataset.graphicsStyle = styleForRoom;
    }

    const snapshot = renderFrame(nowFn());

    if (!reducedMotion && roomOptions.ambient !== false) {
      startAmbientLoop();
    } else {
      cancelAmbientLoop();
    }

    return snapshot;
  }

  async function setRoom(roomOrKey, roomOptions = {}) {
    return applyRoomState(roomOrKey, roomOptions, null);
  }

  async function setScene(scene, sceneOptions = {}) {
    if (destroyed) {
      return buildStateSnapshot();
    }
    const scenePayload = {
      scene: scene || null,
      entities: Array.isArray(scene?.things) ? scene.things : [],
      hotspots: scene?.room?.hotspots || {},
      room: scene?.room || null,
    };
    const roomTarget = scene?.room || sceneOptions.room;
    return applyRoomState(roomTarget, sceneOptions, scenePayload);
  }

  function walkTo(xPct, yPct, walkOptions = {}) {
    if (destroyed) {
      return Promise.resolve({ ...buildStateSnapshot(), cancelled: true });
    }

    cancelActiveWalk(false);

    const poly = currentRoomConfig?.walkPolygon;
    const clampedTarget = clampToWalkPolygon(xPct, yPct, poly);
    const target = { x: clampedTarget.x, y: clampedTarget.y };

    const waypoints = buildWalkWaypoints(
      position,
      target,
      poly,
      walkOptions.waypoints || [],
      currentRoomConfig?.spawn,
    );

    const dxTotal = target.x - position.x;
    if (dxTotal < -0.5) {
      lastWalkAnim = "walk-left";
    } else if (dxTotal > 0.5) {
      lastWalkAnim = "walk-right";
    }

    const totalDist = waypoints.reduce((acc, pt, idx) => {
      if (idx === 0) return 0;
      return acc + distanceBetween(waypoints[idx - 1], pt);
    }, 0);

    if (reducedMotion || walkOptions.instant || totalDist < 0.05) {
      position = { x: target.x, y: target.y };
      animation = "idle";
      frameStep = 0;
      renderFrame(nowFn());
      const snapshot = buildStateSnapshot();
      walkOptions.onArrive?.(snapshot);
      options.onWalkComplete?.(snapshot);
      return Promise.resolve(snapshot);
    }

    return new Promise((resolve) => {
      const rawSpeed = Number(walkOptions.speedPctPerSec);
      const speedPctPerSec = Number.isFinite(rawSpeed) && rawSpeed > 0 ? rawSpeed : 44;
      const walkFps =
        getSpriteMeta()?.animations?.[lastWalkAnim]?.fps || getSpriteMeta()?.fps || 8;
      const startTime = nowFn();
      let prevTs = startTime;
      let segIndex = 0;
      let segProgress = 0;

      const walkRecord = {
        target,
        token: null,
        resolve,
        onArrive: walkOptions.onArrive,
      };
      activeWalk = walkRecord;

      const step = (ts) => {
        if (destroyed || activeWalk !== walkRecord) {
          return;
        }
        if (reducedMotion) {
          cancelActiveWalk(true);
          return;
        }

        const dtSec = clamp((ts - prevTs) / 1000, 0.001, 0.1);
        prevTs = ts;
        let remainingMove = speedPctPerSec * dtSec;

        while (remainingMove > 0 && segIndex < waypoints.length - 1) {
          const a = waypoints[segIndex];
          const b = waypoints[segIndex + 1];
          const segLen = distanceBetween(a, b);
          if (segLen < 1e-4) {
            segIndex += 1;
            segProgress = 0;
            continue;
          }
          const segDx = b.x - a.x;
          if (segDx < -0.2) {
            lastWalkAnim = "walk-left";
          } else if (segDx > 0.2) {
            lastWalkAnim = "walk-right";
          }

          const distLeftInSeg = segLen * (1 - segProgress);
          if (remainingMove >= distLeftInSeg) {
            remainingMove -= distLeftInSeg;
            segIndex += 1;
            segProgress = 0;
            position = { x: b.x, y: b.y };
          } else {
            segProgress += remainingMove / segLen;
            remainingMove = 0;
            position = {
              x: a.x + (b.x - a.x) * segProgress,
              y: a.y + (b.y - a.y) * segProgress,
            };
          }
        }

        const elapsedSec = Math.max(0, (ts - startTime) / 1000);
        animation = lastWalkAnim;
        frameStep = Math.floor(elapsedSec * walkFps) % 4;

        const arrived = segIndex >= waypoints.length - 1;
        if (arrived) {
          position = { x: target.x, y: target.y };
          animation = "idle";
          frameStep = 0;
          activeWalk = null;
          walkRecord.token = null;
          renderFrame(ts);
          const snapshot = buildStateSnapshot();
          walkOptions.onStep?.(snapshot);
          walkRecord.onArrive?.(snapshot);
          options.onWalkComplete?.(snapshot);
          resolve(snapshot);
          return;
        }

        const snapshot = renderFrame(ts);
        walkOptions.onStep?.(snapshot);
        if (destroyed || activeWalk !== walkRecord || reducedMotion) {
          return;
        }
        walkRecord.token = scheduleTick(step);
      };

      animation = lastWalkAnim;
      frameStep = 0;
      renderFrame(startTime);
      walkRecord.token = scheduleTick(step);
    });
  }

  async function setGraphicsStyle(nextStyle) {
    if (destroyed) {
      return buildStateSnapshot();
    }
    const normalized = normalizeGraphicsStyle(nextStyle);
    graphicsStyle = normalized;
    if (stageFrame?.dataset) {
      stageFrame.dataset.graphicsStyle = normalized;
    }
    if (stageReady && currentRoomKey) {
      const target = currentRoomConfig?.procedural
        ? currentScene?.room || currentRoomConfig
        : currentRoomKey;
      return applyRoomState(target, {
        preservePosition: true,
        preserveScene: true,
        ambient: lastRoomAmbient,
      });
    }
    return buildStateSnapshot();
  }

  function setReducedMotion(enabled) {
    if (destroyed) {
      return buildStateSnapshot();
    }
    const next = Boolean(enabled);
    if (reducedMotion === next) {
      return buildStateSnapshot();
    }
    reducedMotion = next;
    if (reducedMotion) {
      cancelAmbientLoop();
      if (activeWalk) {
        cancelActiveWalk(true);
      } else {
        animation = "idle";
        frameStep = 0;
        renderFrame(nowFn());
      }
    } else if (!destroyed && currentRoomConfig) {
      renderFrame(nowFn());
      startAmbientLoop();
    }
    return buildStateSnapshot();
  }

  function onMediaChange(event) {
    setReducedMotion(Boolean(event?.matches));
  }

  if (mql) {
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", onMediaChange);
    } else if (typeof mql.addListener === "function") {
      mql.addListener(onMediaChange);
    }
  }

  function destroy() {
    if (destroyed) {
      return;
    }
    cancelAmbientLoop();
    cancelActiveWalk(false);

    for (const id of [...pendingRafIds]) {
      if (typeof cancelRafFn === "function") {
        cancelRafFn(id);
      }
      pendingRafIds.delete(id);
    }
    for (const id of [...pendingTimeoutIds]) {
      clearTimeoutFn(id);
      pendingTimeoutIds.delete(id);
    }

    if (mql) {
      if (typeof mql.removeEventListener === "function") {
        mql.removeEventListener("change", onMediaChange);
      } else if (typeof mql.removeListener === "function") {
        mql.removeListener(onMediaChange);
      }
    }

    destroyed = true;
    assetLoadToken += 1;
    currentScene = null;
  }

  function setPosterOverrides(overrides = {}) {
    if (destroyed) {
      return buildStateSnapshot();
    }
    const nextMap = new Map();
    if (overrides instanceof Map) {
      for (const [k, v] of overrides.entries()) {
        const normKey = normalizePosterThingId(k);
        const normVal = String(v || "").trim();
        if (normKey && normVal) {
          nextMap.set(normKey, normVal);
        }
      }
    } else if (overrides && typeof overrides === "object") {
      for (const [k, v] of Object.entries(overrides)) {
        const normKey = normalizePosterThingId(k);
        const normVal = String(v || "").trim();
        if (normKey && normVal) {
          nextMap.set(normKey, normVal);
        }
      }
    }
    posterOverrides = nextMap;
    if (stageReady) {
      return renderFrame(nowFn());
    }
    return buildStateSnapshot();
  }

  function getPosterCloseUpUrl(thingId) {
    const normId = normalizePosterThingId(thingId);
    if (!normId) {
      return null;
    }
    const mounts = resolveRoomPosterMounts(currentRoomConfig, graphicsStyle);
    const found = mounts.find((m) => normalizePosterThingId(m?.thingId) === normId);
    const candidate = String(found?.closeupSrc || "").trim();
    return candidate || null;
  }

  return {
    init,
    setScene,
    setRoom,
    walkTo,
    renderFrame,
    setGraphicsStyle,
    getGraphicsStyle: () => graphicsStyle,
    setPosterOverrides,
    getPosterCloseUpUrl,
    setReducedMotion,
    isReducedMotion: () => reducedMotion,
    getState: buildStateSnapshot,
    getCanvas: () => canvasEl,
    getRoomConfig: () => currentRoomConfig,
    destroy,
  };
}

export const createSciStage = createStageController;
