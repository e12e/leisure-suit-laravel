/**
 * Canvas 2D SCI/VGA 5-Layer Stage Renderer (PR 23)
 *
 * Layer stack:
 *   z=0  Room plate (1280x720 .webp with .png and .svg fallbacks)
 *   z=1  Dynamic atmosphere particles (rain, neon-bar, vip-shimmer, paper-motes, network-pulse)
 *   z=2  Interactive entity markers + floor shadow + depth-scaled protagonist sprite (larry-sheet.png)
 *   z=3  Foreground occlusion cutout (bar-fg.png, vip-fg.png) composited strictly after sprite
 *   z=4  Synchronized DOM <button> hotspot overlays (#hotspot-layer)
 */

import {
  ROOM_MOTIFS,
  PROP_ICONS,
  inferRoomMotif,
  inferPropIcon,
  isSafeBackdropUrl,
  buildProceduralRoomConfig,
  renderProceduralBackdrop,
  renderPropClipart,
} from "./visuals.js";

export {
  ROOM_MOTIFS,
  PROP_ICONS,
  inferRoomMotif,
  inferPropIcon,
  isSafeBackdropUrl,
  buildProceduralRoomConfig,
  renderProceduralBackdrop,
  renderPropClipart,
};

export const DEFAULT_STAGE_WIDTH = 1280;
export const DEFAULT_STAGE_HEIGHT = 720;
export const DEFAULT_MANIFEST_URL = "./assets/manifest.json";
export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
export const GRAPHICS_STYLES = Object.freeze(["sci", "noir"]);
export const DEFAULT_GRAPHICS_STYLE = "sci";

export const EXIT_HOTSPOTS = {
  "back-alley": {
    west: { x: 3, y: 32, w: 11, h: 46, label: "Door -> Bar" },
  },
  alley: {
    west: { x: 3, y: 32, w: 11, h: 46, label: "Door -> Bar" },
  },
  "leftys-bar": {
    north: { x: 76, y: 24, w: 13, h: 40, label: "VIP -> Upstairs" },
    east: { x: 91, y: 28, w: 8, h: 48, label: "Door -> Alley" },
  },
  bar: {
    north: { x: 76, y: 24, w: 13, h: 40, label: "VIP -> Upstairs" },
    east: { x: 91, y: 28, w: 8, h: 48, label: "Door -> Alley" },
  },
  "vip-lounge": {
    south: { x: 42, y: 84, w: 16, h: 14, label: "Stairs -> Bar" },
  },
  vip: {
    south: { x: 42, y: 84, w: 16, h: 14, label: "Stairs -> Bar" },
  },
};

export const ROOM_ID_ALIASES = {
  "editorial-desk": "site",
  "wiki-archive": "wiki",
  "drafts-archive": "drafts",
  "networking-lobby": "lobby",
  "contact-rolodex": "rolodex",
  "cv-studio": "cv",
};

function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) {
    return min;
  }
  return Math.min(max, Math.max(min, n));
}

function resolvePositiveDimension(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

function setCtxProp(ctx, prop, value) {
  if (!ctx || typeof ctx !== "object" || Object.isFrozen(ctx)) {
    return;
  }
  if (!Object.isExtensible(ctx) && !(prop in ctx)) {
    return;
  }
  try {
    const desc = Object.getOwnPropertyDescriptor(ctx, prop);
    if (desc && !desc.set && !desc.writable) {
      return;
    }
    ctx[prop] = value;
  } catch {
    // Ignore non-writable or host-guarded Canvas 2D properties
  }
}

function readCtxProp(ctx, prop) {
  if (!ctx || typeof ctx !== "object") {
    return undefined;
  }
  try {
    return ctx[prop];
  } catch {
    return undefined;
  }
}

function callCtxMethod(ctx, method, ...args) {
  const fn = readCtxProp(ctx, method);
  if (typeof fn === "function") {
    return fn.apply(ctx, args);
  }
  return undefined;
}

function stripAssetPrefix(name) {
  if (typeof name !== "string") {
    return "";
  }
  const trimmed = name.trim();
  if (!trimmed) {
    return "";
  }
  const segments = trimmed.split("/");
  return segments[segments.length - 1] || "";
}

function stripSvgExtension(name) {
  return name.replace(/\.svg$/i, "");
}

function stripLeadingSlashes(route) {
  if (typeof route !== "string") {
    return "";
  }
  return route.trim().replace(/^\/+/, "");
}

function pointOnSegment(px, py, ax, ay, bx, by, epsilon = 1e-9) {
  const dx = bx - ax;
  const dy = by - ay;
  const edgeLen = Math.hypot(dx, dy);
  const cross = (px - ax) * dy - (py - ay) * dx;
  if (edgeLen === 0) {
    return Math.hypot(px - ax, py - ay) <= epsilon;
  }
  if (Math.abs(cross) > epsilon * edgeLen) {
    return false;
  }
  const minX = Math.min(ax, bx) - epsilon;
  const maxX = Math.max(ax, bx) + epsilon;
  const minY = Math.min(ay, by) - epsilon;
  const maxY = Math.max(ay, by) + epsilon;
  return px >= minX && px <= maxX && py >= minY && py <= maxY;
}

function sanitizePolygon(polygon) {
  if (!Array.isArray(polygon)) {
    return [];
  }
  const clean = [];
  for (let i = 0; i < polygon.length; i += 1) {
    const pt = polygon[i];
    if (Array.isArray(pt) && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
      clean.push([pt[0], pt[1]]);
    }
  }
  return clean;
}

function polygonCentroid(polygon) {
  const clean = sanitizePolygon(polygon);
  if (clean.length === 0) {
    return { x: 50, y: 82 };
  }
  let sx = 0;
  let sy = 0;
  for (const pt of clean) {
    sx += pt[0];
    sy += pt[1];
  }
  return { x: sx / clean.length, y: sy / clean.length };
}

function distanceBetween(a, b) {
  return Math.hypot((b.x || 0) - (a.x || 0), (b.y || 0) - (a.y || 0));
}

/**
 * Normalize a graphics style name to a supported preset ("sci" or "noir").
 */
export function normalizeGraphicsStyle(style) {
  return typeof style === "string" && style.trim().toLowerCase() === "noir"
    ? "noir"
    : DEFAULT_GRAPHICS_STYLE;
}

/**
 * Resolve room backdrop plate config for the active graphics style.
 */
export function resolveStylePlate(roomConfig, graphicsStyle = DEFAULT_GRAPHICS_STYLE) {
  const style = normalizeGraphicsStyle(graphicsStyle);
  return roomConfig?.styles?.[style]?.plate || roomConfig?.plate || null;
}

/**
 * Resolve optional foreground occlusion image for the active graphics style.
 * Explicit null in roomConfig.styles[style].foreground intentionally suppresses cutouts.
 */
export function resolveStyleForeground(roomConfig, graphicsStyle = DEFAULT_GRAPHICS_STYLE) {
  const style = normalizeGraphicsStyle(graphicsStyle);
  const styleCfg = roomConfig?.styles?.[style];
  if (styleCfg && typeof styleCfg === "object" && Object.prototype.hasOwnProperty.call(styleCfg, "foreground")) {
    return styleCfg.foreground;
  }
  return roomConfig?.foreground ?? null;
}

/**
 * Resolve room particle effect preset name for the active graphics style.
 */
export function resolveStyleEffectName(roomConfig, graphicsStyle = DEFAULT_GRAPHICS_STYLE) {
  const style = normalizeGraphicsStyle(graphicsStyle);
  return roomConfig?.styles?.[style]?.effect || roomConfig?.effect || null;
}

/**
 * Resolve protagonist sprite metadata from manifest for the active graphics style.
 */
export function resolveStyleSpriteMeta(manifest, graphicsStyle = DEFAULT_GRAPHICS_STYLE) {
  const style = normalizeGraphicsStyle(graphicsStyle);
  const spriteKey = manifest?.graphicsStyles?.[style]?.sprite;
  const sprites = manifest?.sprites;
  if (
    spriteKey &&
    sprites &&
    typeof sprites === "object" &&
    Object.prototype.hasOwnProperty.call(sprites, spriteKey) &&
    sprites[spriteKey]
  ) {
    return sprites[spriteKey];
  }
  if (sprites?.larry) {
    return sprites.larry;
  }
  return null;
}

/**
 * Load and parse stage manifest.json from a relative URL.
 */
export async function loadStageManifest(
  manifestUrl = DEFAULT_MANIFEST_URL,
  fetchImpl = globalThis.fetch,
) {
  if (typeof fetchImpl !== "function") {
    throw new Error("loadStageManifest requires a fetch implementation");
  }
  const response = await fetchImpl(manifestUrl);
  if (!response || !response.ok) {
    const status = response?.status ?? "unknown";
    throw new Error(`Failed to load stage manifest (${manifestUrl}): HTTP ${status}`);
  }
  const manifest = await response.json();
  if (!manifest || typeof manifest !== "object" || !manifest.rooms) {
    throw new Error(`Invalid stage manifest structure at ${manifestUrl}`);
  }
  return manifest;
}

/**
 * Resolve a room entry from manifest.json in priority order:
 *   1. manifest.rooms[id]
 *   2. manifest.rooms[manifest.backdropAliases[backdropFile]] or stem without .svg
 *   3. manifest.rooms[stripped room.route (/^\/+/)]
 *   4. ROOM_ID_ALIASES[id] (bare .lsl room ID fallback)
 *   5. manifest.rooms[manifest.defaultRoom]
 */
export function resolveRoomConfig(manifest, roomOrSceneOrId, backdropName = null) {
  const rooms = manifest?.rooms || {};
  const aliases = manifest?.backdropAliases || {};
  const roomAliases = manifest?.roomAliases || {};

  let roomObj = null;
  let idCandidate = "";
  let routeCandidate = "";

  if (typeof roomOrSceneOrId === "string") {
    idCandidate = roomOrSceneOrId.trim();
    if (idCandidate.startsWith("/")) {
      routeCandidate = idCandidate;
    }
  } else if (roomOrSceneOrId && typeof roomOrSceneOrId === "object") {
    roomObj =
      roomOrSceneOrId.room && typeof roomOrSceneOrId.room === "object"
        ? roomOrSceneOrId.room
        : roomOrSceneOrId;
    if (typeof roomObj.id === "string") {
      idCandidate = roomObj.id.trim();
    }
    if (typeof roomObj.route === "string") {
      routeCandidate = roomObj.route.trim();
    }
  }

  // (1) Direct match on manifest.rooms[id]
  if (idCandidate && Object.prototype.hasOwnProperty.call(rooms, idCandidate)) {
    return rooms[idCandidate];
  }

  // (2) Backdrop alias lookup + stem without .svg
  const rawBackdrop =
    typeof backdropName === "string" && backdropName.trim()
      ? backdropName.trim()
      : typeof roomObj?.backdrop === "string"
        ? roomObj.backdrop.trim()
        : "";

  const backdropCandidates = [];
  if (rawBackdrop) {
    backdropCandidates.push(stripAssetPrefix(rawBackdrop));
  }
  if (idCandidate && /\.svg$/i.test(idCandidate)) {
    backdropCandidates.push(stripAssetPrefix(idCandidate));
  }

  for (const file of backdropCandidates) {
    if (!file) {
      continue;
    }
    const aliasedKey = Object.prototype.hasOwnProperty.call(aliases, file)
      ? aliases[file]
      : null;
    if (aliasedKey && Object.prototype.hasOwnProperty.call(rooms, aliasedKey)) {
      return rooms[aliasedKey];
    }
    const stem = stripSvgExtension(file);
    if (stem && Object.prototype.hasOwnProperty.call(rooms, stem)) {
      return rooms[stem];
    }
  }

  if (idCandidate && !idCandidate.startsWith("/")) {
    const idStem = stripSvgExtension(stripAssetPrefix(idCandidate));
    if (idStem && Object.prototype.hasOwnProperty.call(rooms, idStem)) {
      return rooms[idStem];
    }
  }

  // (3) Stripped room.route (/^\/+/)
  const strippedRoute = stripLeadingSlashes(routeCandidate);
  if (strippedRoute && Object.prototype.hasOwnProperty.call(rooms, strippedRoute)) {
    return rooms[strippedRoute];
  }

  // (4) Bare .lsl room ID alias fallback
  if (idCandidate) {
    const mappedId = Object.prototype.hasOwnProperty.call(roomAliases, idCandidate)
      ? roomAliases[idCandidate]
      : Object.prototype.hasOwnProperty.call(ROOM_ID_ALIASES, idCandidate)
        ? ROOM_ID_ALIASES[idCandidate]
        : null;
    if (mappedId && Object.prototype.hasOwnProperty.call(rooms, mappedId)) {
      return rooms[mappedId];
    }
  }

  // (5) manifest.defaultRoom fallback
  const defaultRoomKey = manifest?.defaultRoom;
  if (defaultRoomKey && Object.prototype.hasOwnProperty.call(rooms, defaultRoomKey)) {
    return rooms[defaultRoomKey];
  }

  const firstKey = Object.keys(rooms)[0];
  return firstKey ? rooms[firstKey] : null;
}

/**
 * Determine whether a room or scene directly resolves to an explicit pre-rendered
 * manifest room entry (priorities 1..4) without falling back to defaultRoom.
 */
export function hasManifestRoom(manifest, roomOrSceneOrId, backdropName = null) {
  const rooms = manifest?.rooms || {};
  const aliases = manifest?.backdropAliases || {};
  const roomAliases = manifest?.roomAliases || {};

  let roomObj = null;
  let idCandidate = "";
  let routeCandidate = "";

  if (typeof roomOrSceneOrId === "string") {
    idCandidate = roomOrSceneOrId.trim();
    if (idCandidate.startsWith("/")) {
      routeCandidate = idCandidate;
    }
  } else if (roomOrSceneOrId && typeof roomOrSceneOrId === "object") {
    roomObj =
      roomOrSceneOrId.room && typeof roomOrSceneOrId.room === "object"
        ? roomOrSceneOrId.room
        : roomOrSceneOrId;
    if (typeof roomObj.id === "string") {
      idCandidate = roomObj.id.trim();
    }
    if (typeof roomObj.route === "string") {
      routeCandidate = roomObj.route.trim();
    }
  }

  const rawBackdrop =
    typeof backdropName === "string" && backdropName.trim()
      ? backdropName.trim()
      : typeof roomObj?.backdrop === "string"
        ? roomObj.backdrop.trim()
        : "";
  if (/^motif:/i.test(rawBackdrop) || /^https:\/\//i.test(rawBackdrop)) {
    return false;
  }

  if (idCandidate && Object.prototype.hasOwnProperty.call(rooms, idCandidate)) {
    return true;
  }

  const backdropCandidates = [];
  if (rawBackdrop) {
    backdropCandidates.push(stripAssetPrefix(rawBackdrop));
  }
  if (idCandidate && /\.svg$/i.test(idCandidate)) {
    backdropCandidates.push(stripAssetPrefix(idCandidate));
  }
  for (const file of backdropCandidates) {
    if (!file) {
      continue;
    }
    const aliasedKey = Object.prototype.hasOwnProperty.call(aliases, file)
      ? aliases[file]
      : null;
    if (aliasedKey && Object.prototype.hasOwnProperty.call(rooms, aliasedKey)) {
      return true;
    }
    const stem = stripSvgExtension(file);
    if (stem && Object.prototype.hasOwnProperty.call(rooms, stem)) {
      return true;
    }
  }

  if (idCandidate && !idCandidate.startsWith("/")) {
    const idStem = stripSvgExtension(stripAssetPrefix(idCandidate));
    if (idStem && Object.prototype.hasOwnProperty.call(rooms, idStem)) {
      return true;
    }
  }

  const strippedRoute = stripLeadingSlashes(routeCandidate);
  if (strippedRoute && Object.prototype.hasOwnProperty.call(rooms, strippedRoute)) {
    return true;
  }

  if (idCandidate) {
    const mappedId = Object.prototype.hasOwnProperty.call(roomAliases, idCandidate)
      ? roomAliases[idCandidate]
      : Object.prototype.hasOwnProperty.call(ROOM_ID_ALIASES, idCandidate)
        ? ROOM_ID_ALIASES[idCandidate]
        : null;
    if (mappedId && Object.prototype.hasOwnProperty.call(rooms, mappedId)) {
      return true;
    }
  }

  return false;
}

/**
 * Convert percentage coordinates (0..100) to logical canvas pixels.
 */
export function percentToStageCoords(
  xPct,
  yPct,
  stageWidth = DEFAULT_STAGE_WIDTH,
  stageHeight = DEFAULT_STAGE_HEIGHT,
) {
  const rawX = Number(xPct);
  const rawY = Number(yPct);
  const safeX = Number.isFinite(rawX) ? rawX : 0;
  const safeY = Number.isFinite(rawY) ? rawY : 0;
  const rawW = Number(stageWidth);
  const rawH = Number(stageHeight);
  const safeW = Number.isFinite(rawW) && rawW > 0 ? rawW : DEFAULT_STAGE_WIDTH;
  const safeH = Number.isFinite(rawH) && rawH > 0 ? rawH : DEFAULT_STAGE_HEIGHT;
  return {
    x: (safeX / 100) * safeW,
    y: (safeY / 100) * safeH,
  };
}

/**
 * Convert logical canvas pixels back to percentage coordinates (0..100).
 */
export function stageCoordsToPercent(
  px,
  py,
  stageWidth = DEFAULT_STAGE_WIDTH,
  stageHeight = DEFAULT_STAGE_HEIGHT,
) {
  const rawX = Number(px);
  const rawY = Number(py);
  const safeX = Number.isFinite(rawX) ? rawX : 0;
  const safeY = Number.isFinite(rawY) ? rawY : 0;
  const rawW = Number(stageWidth);
  const rawH = Number(stageHeight);
  const safeW = Number.isFinite(rawW) && rawW > 0 ? rawW : DEFAULT_STAGE_WIDTH;
  const safeH = Number.isFinite(rawH) && rawH > 0 ? rawH : DEFAULT_STAGE_HEIGHT;
  return {
    x: (safeX / safeW) * 100,
    y: (safeY / safeH) * 100,
  };
}

/**
 * Monotonic linear interpolation across [yMin, yMax] clamped to [scaleMin, scaleMax].
 */
export function computeDepthScale(yPct, walkBounds) {
  const yMin = Number.isFinite(walkBounds?.yMin) ? walkBounds.yMin : 70;
  const yMax = Number.isFinite(walkBounds?.yMax) ? walkBounds.yMax : 92;
  const scaleMin = Number.isFinite(walkBounds?.scaleMin) ? walkBounds.scaleMin : 0.72;
  const scaleMax = Number.isFinite(walkBounds?.scaleMax) ? walkBounds.scaleMax : 1.05;

  if (yMax <= yMin) {
    return scaleMax;
  }
  const clampedY = clamp(yPct, yMin, yMax);
  const t = (clampedY - yMin) / (yMax - yMin);
  return scaleMin + t * (scaleMax - scaleMin);
}

/**
 * Ray-casting point-in-polygon check (inclusive of polygon edges).
 */
export function isPointInPolygon(xPct, yPct, polygon) {
  const clean = sanitizePolygon(polygon);
  if (clean.length < 3) {
    return false;
  }
  if (
    typeof xPct !== "number" ||
    !Number.isFinite(xPct) ||
    typeof yPct !== "number" ||
    !Number.isFinite(yPct)
  ) {
    return false;
  }
  const x = xPct;
  const y = yPct;

  let inside = false;
  for (let i = 0, j = clean.length - 1; i < clean.length; j = i, i += 1) {
    const xi = clean[i][0];
    const yi = clean[i][1];
    const xj = clean[j][0];
    const yj = clean[j][1];

    if (pointOnSegment(x, y, xj, yj, xi, yi)) {
      return true;
    }

    const intersects =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersects) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Keep interior points unchanged; project exterior or non-finite points onto the nearest edge of polygon.
 */
export function clampToWalkPolygon(xPct, yPct, polygon) {
  const xValid = typeof xPct === "number" && Number.isFinite(xPct);
  const yValid = typeof yPct === "number" && Number.isFinite(yPct);
  const x = clamp(xValid ? xPct : 50, 0, 100);
  const y = clamp(yValid ? yPct : 82, 0, 100);
  const inputClamped = !xValid || !yValid || x !== xPct || y !== yPct;

  const clean = sanitizePolygon(polygon);
  if (clean.length < 3) {
    return { x, y, clamped: inputClamped };
  }

  if (isPointInPolygon(x, y, clean)) {
    return { x, y, clamped: inputClamped };
  }

  let bestX = x;
  let bestY = y;
  let bestDistSq = Infinity;

  for (let i = 0; i < clean.length; i += 1) {
    const a = clean[i];
    const b = clean[(i + 1) % clean.length];
    const ax = a[0];
    const ay = a[1];
    const bx = b[0];
    const by = b[1];

    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq > 0 ? clamp(((x - ax) * dx + (y - ay) * dy) / lenSq, 0, 1) : 0;
    const projX = ax + t * dx;
    const projY = ay + t * dy;
    const distSq = (x - projX) ** 2 + (y - projY) ** 2;

    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestX = projX;
      bestY = projY;
    }
  }

  return { x: bestX, y: bestY, clamped: true };
}

export function segmentInsidePolygon(a, b, polygon) {
  const clean = sanitizePolygon(polygon);
  if (clean.length < 3) {
    return false;
  }
  if (
    !a ||
    !b ||
    !Number.isFinite(a.x) ||
    !Number.isFinite(a.y) ||
    !Number.isFinite(b.x) ||
    !Number.isFinite(b.y)
  ) {
    return false;
  }
  if (!isPointInPolygon(a.x, a.y, clean) || !isPointInPolygon(b.x, b.y, clean)) {
    return false;
  }
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    return true;
  }
  if (!isPointInPolygon((a.x + b.x) * 0.5, (a.y + b.y) * 0.5, clean)) {
    return false;
  }

  const segLen = Math.sqrt(lenSq);
  const ts = [0, 0.25, 0.5, 0.75, 1];
  for (let i = 0; i < clean.length; i += 1) {
    const p1 = clean[i];
    const p2 = clean[(i + 1) % clean.length];
    const cx = p1[0];
    const cy = p1[1];
    const ex = p2[0] - cx;
    const ey = p2[1] - cy;
    const edgeLen = Math.hypot(ex, ey);

    const denom = dx * ey - dy * ex;
    const rx = cx - a.x;
    const ry = cy - a.y;

    if (Math.abs(denom) > 1e-12 * segLen * edgeLen) {
      const t = (rx * ey - ry * ex) / denom;
      const u = (rx * dy - ry * dx) / denom;
      if (t >= -1e-6 && t <= 1 + 1e-6 && u >= -1e-6 && u <= 1 + 1e-6) {
        ts.push(clamp(t, 0, 1));
      }
    } else {
      const cross = rx * dy - ry * dx;
      if (Math.abs(cross) <= 1e-6 * segLen) {
        const t1 = ((cx - a.x) * dx + (cy - a.y) * dy) / lenSq;
        const t2 = ((cx + ex - a.x) * dx + (cy + ey - a.y) * dy) / lenSq;
        const tMin = clamp(Math.min(t1, t2), 0, 1);
        const tMax = clamp(Math.max(t1, t2), 0, 1);
        if (tMin <= tMax) {
          ts.push(tMin, tMax);
        }
      }
    }
  }

  ts.sort((p, q) => p - q);
  for (let i = 0; i < ts.length - 1; i += 1) {
    if ((ts[i + 1] - ts[i]) * segLen <= 1e-12) {
      continue;
    }
    const midT = (ts[i] + ts[i + 1]) * 0.5;
    if (!isPointInPolygon(a.x + dx * midT, a.y + dy * midT, clean)) {
      return false;
    }
  }

  return true;
}

function collectVisibilityCandidates(polygon, extraAnchor = null) {
  const clean = sanitizePolygon(polygon);
  if (clean.length < 3) {
    return [];
  }
  const candidates = [];
  const addCandidate = (pt) => {
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
      return;
    }
    if (!isPointInPolygon(pt.x, pt.y, clean)) {
      return;
    }
    for (const existing of candidates) {
      if (distanceBetween(existing, pt) < 1e-10) {
        return;
      }
    }
    candidates.push({ x: pt.x, y: pt.y });
  };

  if (extraAnchor) {
    addCandidate(extraAnchor);
  }
  const centroid = polygonCentroid(clean);
  addCandidate(centroid);

  const n = clean.length;
  for (let i = 0; i < n; i += 1) {
    const prev = clean[(i - 1 + n) % n];
    const curr = clean[i];
    const next = clean[(i + 1) % n];
    const vx = curr[0];
    const vy = curr[1];
    const px = prev[0];
    const py = prev[1];
    const nx = next[0];
    const ny = next[1];

    const d1x = px - vx;
    const d1y = py - vy;
    const l1 = Math.hypot(d1x, d1y);
    const d2x = nx - vx;
    const d2y = ny - vy;
    const l2 = Math.hypot(d2x, d2y);

    if (l1 > 1e-6 && l2 > 1e-6) {
      const u1x = d1x / l1;
      const u1y = d1y / l1;
      const u2x = d2x / l2;
      const u2y = d2y / l2;
      let bx = u1x + u2x;
      let by = u1y + u2y;
      let bl = Math.hypot(bx, by);
      if (bl < 1e-6) {
        bx = -u1y;
        by = u1x;
        bl = 1;
      }
      const ux = bx / bl;
      const uy = by / bl;
      for (const eps of [0.25, 0.05]) {
        addCandidate({ x: vx + ux * eps, y: vy + uy * eps });
        addCandidate({ x: vx - ux * eps, y: vy - uy * eps });
      }
    }

    addCandidate({ x: vx, y: vy });
  }

  return candidates;
}

function findShortestPolygonPath(start, end, polygon, extraAnchor = null) {
  const candidates = collectVisibilityCandidates(polygon, extraAnchor);
  const nodes = [start, ...candidates, end];
  const n = nodes.length;
  const dist = new Array(n).fill(Infinity);
  const prev = new Array(n).fill(-1);
  const visited = new Array(n).fill(false);
  dist[0] = 0;

  for (let iter = 0; iter < n; iter += 1) {
    let u = -1;
    let best = Infinity;
    for (let i = 0; i < n; i += 1) {
      if (!visited[i] && dist[i] < best) {
        best = dist[i];
        u = i;
      }
    }
    if (u === -1 || u === n - 1) {
      break;
    }
    visited[u] = true;

    for (let v = 0; v < n; v += 1) {
      if (visited[v] || u === v) {
        continue;
      }
      const w = distanceBetween(nodes[u], nodes[v]);
      if (dist[u] + w >= dist[v]) {
        continue;
      }
      if (segmentInsidePolygon(nodes[u], nodes[v], polygon)) {
        dist[v] = dist[u] + w;
        prev[v] = u;
      }
    }
  }

  if (prev[n - 1] === -1) {
    return null;
  }

  const path = [];
  for (let cur = n - 1; cur !== -1; cur = prev[cur]) {
    path.push(nodes[cur]);
  }
  path.reverse();
  return path;
}

/**
 * Build clamped walk waypoints inside walkPolygon, routing via visibility-graph
 * shortest path (or interior fallbackAnchor) if a straight segment exits a concave polygon.
 */
export function buildWalkWaypoints(
  fromPt,
  toPt,
  polygon,
  explicitWaypoints = [],
  fallbackAnchor = null,
) {
  const cleanPoly = sanitizePolygon(polygon);
  const start = clampToWalkPolygon(fromPt?.x ?? 50, fromPt?.y ?? 82, cleanPoly);
  const end = clampToWalkPolygon(toPt?.x ?? 50, toPt?.y ?? 82, cleanPoly);

  const rawList = [
    { x: start.x, y: start.y },
    ...(Array.isArray(explicitWaypoints)
      ? explicitWaypoints
          .filter(
            (pt) =>
              pt &&
              typeof pt.x === "number" &&
              Number.isFinite(pt.x) &&
              typeof pt.y === "number" &&
              Number.isFinite(pt.y),
          )
          .map((pt) => {
            const c = clampToWalkPolygon(pt.x, pt.y, cleanPoly);
            return { x: c.x, y: c.y };
          })
      : []),
    { x: end.x, y: end.y },
  ];

  const hasExplicitAnchor =
    fallbackAnchor &&
    typeof fallbackAnchor.x === "number" &&
    Number.isFinite(fallbackAnchor.x) &&
    typeof fallbackAnchor.y === "number" &&
    Number.isFinite(fallbackAnchor.y);
  const hubClamped = hasExplicitAnchor
    ? clampToWalkPolygon(fallbackAnchor.x, fallbackAnchor.y, cleanPoly)
    : null;
  const hub = hubClamped ? { x: hubClamped.x, y: hubClamped.y } : null;

  const path = [rawList[0]];
  for (let i = 1; i < rawList.length; i += 1) {
    const prev = path[path.length - 1];
    const next = rawList[i];
    if (
      distanceBetween(prev, next) < 1e-6 &&
      segmentInsidePolygon(prev, next, cleanPoly)
    ) {
      continue;
    }
    if (!segmentInsidePolygon(prev, next, cleanPoly)) {
      if (
        hub &&
        distanceBetween(prev, hub) >= 0.5 &&
        distanceBetween(hub, next) >= 0.5 &&
        segmentInsidePolygon(prev, hub, cleanPoly) &&
        segmentInsidePolygon(hub, next, cleanPoly)
      ) {
        path.push(hub);
      } else {
        const routed = findShortestPolygonPath(prev, next, cleanPoly, hub);
        if (routed && routed.length > 2) {
          for (let j = 1; j < routed.length - 1; j += 1) {
            const lastPt = path[path.length - 1];
            const distToLast = distanceBetween(lastPt, routed[j]);
            if (
              distToLast === 0 ||
              (distToLast < 0.05 &&
                segmentInsidePolygon(lastPt, routed[j + 1], cleanPoly))
            ) {
              continue;
            }
            path.push(routed[j]);
          }
        }
      }
    }
    const tail = path[path.length - 1];
    if (
      distanceBetween(tail, next) >= 1e-6 ||
      (distanceBetween(tail, next) > 0 && !segmentInsidePolygon(tail, next, cleanPoly))
    ) {
      path.push(next);
    }
  }

  return path;
}

/**
 * Compute source sprite sheet rectangle for an animation name & step index.
 */
export function computeSpriteFrameRect(spriteMeta, animName = "idle", frameStep = 0) {
  const fw =
    Number.isFinite(spriteMeta?.frameWidth) && spriteMeta.frameWidth > 0
      ? spriteMeta.frameWidth
      : 64;
  const fh =
    Number.isFinite(spriteMeta?.frameHeight) && spriteMeta.frameHeight > 0
      ? spriteMeta.frameHeight
      : 96;
  const rawCols = Number.isFinite(spriteMeta?.columns) ? Math.floor(spriteMeta.columns) : 4;
  const cols = rawCols >= 1 ? rawCols : 4;
  const anims =
    spriteMeta?.animations && typeof spriteMeta.animations === "object"
      ? spriteMeta.animations
      : {};
  const hasAnim =
    typeof animName === "string" && Object.prototype.hasOwnProperty.call(anims, animName);
  const hasIdle = Object.prototype.hasOwnProperty.call(anims, "idle");
  const anim =
    (hasAnim ? anims[animName] : null) ||
    (hasIdle ? anims.idle : null) ||
    { row: 0, frames: 4, frameIndices: [0, 1, 2, 3] };

  const safeStep = Number.isFinite(frameStep) ? Math.floor(frameStep) : 0;

  let frameIndex = 0;
  if (Array.isArray(anim.frameIndices) && anim.frameIndices.length > 0) {
    const len = anim.frameIndices.length;
    const idx = ((safeStep % len) + len) % len;
    const rawFrame = anim.frameIndices[idx];
    frameIndex = Number.isFinite(rawFrame) ? Math.max(0, Math.floor(rawFrame)) : 0;
  } else {
    const rawFrames = Number.isFinite(anim.frames) ? Math.floor(anim.frames) : cols;
    const len = rawFrames >= 1 ? rawFrames : cols;
    const idx = ((safeStep % len) + len) % len;
    const animRow = Number.isFinite(anim.row) ? Math.max(0, Math.floor(anim.row)) : 0;
    frameIndex = Math.max(0, animRow * cols + idx);
  }

  frameIndex = Math.max(0, frameIndex);
  const col = ((frameIndex % cols) + cols) % cols;
  const row = Math.max(0, Math.floor(frameIndex / cols));

  return {
    sx: col * fw,
    sy: row * fh,
    sw: fw,
    sh: fh,
    frameIndex,
    col,
    row,
  };
}

/**
 * Compute destination sprite draw rectangle anchored at anchor ({ x: 0.5, y: 0.92 }).
 */
export function computeSpriteDrawBox(
  xPct,
  yPct,
  roomConfig,
  spriteMeta,
  stageWidth = DEFAULT_STAGE_WIDTH,
  stageHeight = DEFAULT_STAGE_HEIGHT,
) {
  const scale = computeDepthScale(yPct, roomConfig?.walkBounds);
  const stagePos = percentToStageCoords(xPct, yPct, stageWidth, stageHeight);
  const anchor = spriteMeta?.anchor || { x: 0.5, y: 0.92 };
  const anchorXRatio = Number.isFinite(anchor.x) ? anchor.x : 0.5;
  const anchorYRatio = Number.isFinite(anchor.y) ? anchor.y : 0.92;
  const fw =
    Number.isFinite(spriteMeta?.frameWidth) && spriteMeta.frameWidth > 0
      ? spriteMeta.frameWidth
      : 64;
  const fh =
    Number.isFinite(spriteMeta?.frameHeight) && spriteMeta.frameHeight > 0
      ? spriteMeta.frameHeight
      : 96;
  const displayScale =
    Number.isFinite(spriteMeta?.displayScale) && spriteMeta.displayScale > 0
      ? spriteMeta.displayScale
      : 1;
  const dw = fw * displayScale * scale;
  const dh = fh * displayScale * scale;

  return {
    dx: stagePos.x - dw * anchorXRatio,
    dy: stagePos.y - dh * anchorYRatio,
    dw,
    dh,
    scale,
    anchorX: stagePos.x,
    anchorY: stagePos.y,
  };
}

/**
 * Compute DOM <button> hotspot percentage rect matching app.js conventions.
 */
export function computeHotspotOverlayRect(thing, roomHotspots, fallbackIndex = 0) {
  const staticHs =
    thing?.id &&
    roomHotspots &&
    typeof thing.id === "string" &&
    Object.prototype.hasOwnProperty.call(roomHotspots, thing.id)
      ? roomHotspots[thing.id]
      : null;
  if (
    staticHs &&
    Number.isFinite(staticHs.x) &&
    Number.isFinite(staticHs.y) &&
    Number.isFinite(staticHs.w) &&
    Number.isFinite(staticHs.h)
  ) {
    return { x: staticHs.x, y: staticHs.y, w: staticHs.w, h: staticHs.h };
  }
  const safeIdx = Number.isFinite(Number(fallbackIndex))
    ? Math.max(0, Math.floor(Number(fallbackIndex)))
    : 0;
  const col = safeIdx % 4;
  const row = Math.floor(safeIdx / 4);
  return {
    x: 36 + col * 13,
    y: 56 + (row % 2) * 14,
    w: 11,
    h: 12,
  };
}

/**
 * Compute DOM <button> exit hotspot percentage rect matching app.js conventions.
 */
export function computeExitHotspotRect(dir, idx = 0, roomId = "") {
  const hasRoom =
    typeof roomId === "string" &&
    Object.prototype.hasOwnProperty.call(EXIT_HOTSPOTS, roomId);
  const layout = hasRoom ? EXIT_HOTSPOTS[roomId] : null;
  if (
    layout &&
    typeof dir === "string" &&
    Object.prototype.hasOwnProperty.call(layout, dir)
  ) {
    return { ...layout[dir] };
  }
  const w = 12;
  const h = 14;
  const safeIdx = Number.isFinite(Number(idx))
    ? Math.max(0, Math.floor(Number(idx)))
    : 0;
  const col = safeIdx % 7;
  const row = Math.floor(safeIdx / 7);
  return {
    x: clamp(4 + col * 14, 0, 100 - w),
    y: clamp(78 - (row % 4) * 16, 0, 100 - h),
    w,
    h,
    label: `Go ${dir}`,
  };
}

/**
 * Create initial deterministic particle state for an effect preset.
 */
export function createParticles(
  effectConfig,
  width = DEFAULT_STAGE_WIDTH,
  height = DEFAULT_STAGE_HEIGHT,
  rng = Math.random,
) {
  if (!effectConfig || typeof effectConfig !== "object") {
    return [];
  }
  const safeW = resolvePositiveDimension(width, DEFAULT_STAGE_WIDTH);
  const safeH = resolvePositiveDimension(height, DEFAULT_STAGE_HEIGHT);
  const sampleRng = typeof rng === "function" ? rng : Math.random;
  const count = Math.max(0, Number(effectConfig.count) || 0);
  const type = effectConfig.type || "paper-motes";
  const particles = [];

  for (let i = 0; i < count; i += 1) {
    const r1 = sampleRng();
    const r2 = sampleRng();
    const r3 = sampleRng();
    const r4 = sampleRng();
    if (type === "rain") {
      particles.push({
        type,
        x: r1 * safeW,
        y: r2 * safeH,
        length: 14 + r3 * 14,
        speedScale: 0.75 + r4 * 0.5,
        alpha: 0.35 + r3 * 0.55,
        accent: r4 > 0.82,
        ripplePhase: r2,
      });
    } else if (type === "neon-bar") {
      particles.push({
        type,
        x: r1 * safeW,
        y: r2 * (safeH * 0.78),
        radius: 1.5 + r3 * 3.2,
        phase: r4 * Math.PI * 2,
        vx: (r3 - 0.5) * 12,
        vy: -4 - r4 * 10,
        accent: i % 3 === 0,
      });
    } else if (type === "vip-shimmer") {
      particles.push({
        type,
        x: r1 * safeW,
        y: r2 * safeH,
        radius: 1.5 + r3 * 2.5,
        phase: r4 * Math.PI * 2,
        vx: (r3 - 0.5) * 8,
        vy: -(6 + r4 * 14),
        accent: i % 4 === 0,
      });
    } else if (type === "network-pulse") {
      particles.push({
        type,
        x: r1 * safeW,
        y: r2 * (safeH * 0.78),
        radius: 2 + r3 * 2.5,
        phase: r4 * Math.PI * 2,
        vx: (r3 - 0.5) * 20,
        vy: (r4 - 0.5) * 12,
        accent: i % 3 === 0,
      });
    } else {
      // paper-motes and generic ambient dust
      particles.push({
        type,
        x: r1 * safeW,
        y: r2 * safeH,
        radius: 1.2 + r3 * 2.2,
        phase: r4 * Math.PI * 2,
        vx: (r3 - 0.5) * 10,
        vy: -3 - r4 * 8,
        accent: i % 3 === 0,
      });
    }
  }
  return particles;
}

function wrapPositiveMod(value, span) {
  if (!Number.isFinite(value) || !Number.isFinite(span) || span <= 0) {
    return 0;
  }
  return ((value % span) + span) % span;
}

/**
 * Purely advance particles by dtSec seconds. Returns a new array of particle states.
 */
export function stepParticles(
  particles,
  effectConfig,
  dtSec,
  width = DEFAULT_STAGE_WIDTH,
  height = DEFAULT_STAGE_HEIGHT,
) {
  if (!Array.isArray(particles) || particles.length === 0 || !effectConfig) {
    return [];
  }
  const dt = clamp(dtSec, 0, 0.25);
  const type = effectConfig.type || "paper-motes";
  const rawSpeed = Number(effectConfig.speed);
  const speed = Number.isFinite(rawSpeed) ? rawSpeed : 18;
  const safeW = resolvePositiveDimension(width, DEFAULT_STAGE_WIDTH);
  const safeH = resolvePositiveDimension(height, DEFAULT_STAGE_HEIGHT);

  if (type === "rain") {
    const rawAngle = Number(effectConfig.angleDeg);
    const angleRad = ((Number.isFinite(rawAngle) ? rawAngle : 12) * Math.PI) / 180;
    const sinA = Math.sin(angleRad);
    const cosA = Math.cos(angleRad);
    const nextParticles = [];

    for (let i = 0; i < particles.length; i += 1) {
      const p = particles[i];
      if (!p || typeof p !== "object") {
        continue;
      }
      const speedScale = Number.isFinite(p.speedScale) ? p.speedScale : 1;
      const dist = speed * speedScale * dt;
      const rawX = (Number.isFinite(p.x) ? p.x : 0) - sinA * dist;
      const rawY = (Number.isFinite(p.y) ? p.y : 0) + cosA * dist;
      const nx = wrapPositiveMod(rawX, safeW);
      const ny = wrapPositiveMod(rawY, safeH);
      const prevRipple = Number.isFinite(p.ripplePhase) ? p.ripplePhase : 0;
      nextParticles.push({
        ...p,
        x: nx,
        y: ny,
        ripplePhase: wrapPositiveMod(prevRipple + dt * 1.4, 1),
      });
    }
    return nextParticles;
  }

  const rawFlicker = Number(effectConfig.flickerHz);
  const rawPulse = Number(effectConfig.pulseHz);
  const freq =
    Number.isFinite(rawFlicker) && rawFlicker > 0
      ? rawFlicker
      : Number.isFinite(rawPulse) && rawPulse > 0
        ? rawPulse
        : 0.7;
  const phaseStep = dt * freq * Math.PI * 2;
  const twoPi = Math.PI * 2;
  const nextParticles = [];

  for (let i = 0; i < particles.length; i += 1) {
    const p = particles[i];
    if (!p || typeof p !== "object") {
      continue;
    }
    const speedFactor = speed / 18;
    const vx = Number.isFinite(p.vx) ? p.vx : 0;
    const vy = Number.isFinite(p.vy) ? p.vy : 0;
    const rawX = (Number.isFinite(p.x) ? p.x : 0) + vx * speedFactor * dt;
    const rawY = (Number.isFinite(p.y) ? p.y : 0) + vy * speedFactor * dt;
    const nx = wrapPositiveMod(rawX, safeW);
    const ny = wrapPositiveMod(rawY, safeH);

    const prevPhase = Number.isFinite(p.phase) ? p.phase : 0;
    nextParticles.push({
      ...p,
      x: nx,
      y: ny,
      phase: wrapPositiveMod(prevPhase + phaseStep, twoPi),
    });
  }
  return nextParticles;
}

export function renderParticles(ctx, particles, effectConfig, width, height, reducedMotion) {
  if (
    !ctx ||
    typeof ctx !== "object" ||
    Object.isFrozen(ctx) ||
    !Array.isArray(particles) ||
    particles.length === 0 ||
    !effectConfig
  ) {
    return;
  }
  const safeHeight = resolvePositiveDimension(height, DEFAULT_STAGE_HEIGHT);
  const type = effectConfig.type || "paper-motes";
  const primaryColor = effectConfig.color || "rgba(255, 255, 255, 0.25)";
  const accentColor = effectConfig.accentColor || primaryColor;

  callCtxMethod(ctx, "save");

  if (type === "rain") {
    const rawAngle = Number(effectConfig.angleDeg);
    const angleRad = ((Number.isFinite(rawAngle) ? rawAngle : 12) * Math.PI) / 180;
    const sinA = Math.sin(angleRad);
    const cosA = Math.cos(angleRad);

    if (reducedMotion) {
      // Static calm rain mist without jarring motion streaks
      setCtxProp(ctx, "fillStyle", primaryColor);
      for (let i = 0; i < particles.length; i += 3) {
        const p = particles[i];
        if (!p || typeof p !== "object" || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
          continue;
        }
        callCtxMethod(ctx, "beginPath");
        callCtxMethod(ctx, "arc", p.x, p.y, 1.5, 0, Math.PI * 2);
        callCtxMethod(ctx, "fill");
      }
      callCtxMethod(ctx, "restore");
      return;
    }

    setCtxProp(ctx, "lineWidth", 1.5);
    for (const p of particles) {
      if (!p || typeof p !== "object" || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
        continue;
      }
      const len = Number.isFinite(p.length) && p.length > 0 ? p.length : 14;
      const endX = p.x - sinA * len;
      const endY = p.y + cosA * len;
      if (!Number.isFinite(endX) || !Number.isFinite(endY)) {
        continue;
      }
      setCtxProp(ctx, "strokeStyle", p.accent ? accentColor : primaryColor);
      callCtxMethod(ctx, "beginPath");
      callCtxMethod(ctx, "moveTo", p.x, p.y);
      callCtxMethod(ctx, "lineTo", endX, endY);
      callCtxMethod(ctx, "stroke");

      const ripplePhase = Number.isFinite(p.ripplePhase) ? p.ripplePhase : 1;
      if (
        effectConfig.puddleRipples &&
        p.y > safeHeight * 0.76 &&
        ripplePhase >= 0 &&
        ripplePhase < 0.25
      ) {
        const radius = 3 + ripplePhase * 28;
        if (Number.isFinite(radius) && radius > 0) {
          callCtxMethod(ctx, "beginPath");
          callCtxMethod(ctx, "arc", p.x, p.y, radius, 0, Math.PI * 2);
          callCtxMethod(ctx, "stroke");
        }
      }
    }
    callCtxMethod(ctx, "restore");
    return;
  }

  for (let i = 0; i < particles.length; i += 1) {
    const p = particles[i];
    if (!p || typeof p !== "object" || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
      continue;
    }
    const rawPhase = Number.isFinite(p.phase) ? p.phase : 0;
    const pulse = reducedMotion ? 0.65 : 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(rawPhase));
    const alpha = readCtxProp(ctx, "globalAlpha");
    if (typeof alpha === "number" || alpha === undefined) {
      setCtxProp(ctx, "globalAlpha", clamp(pulse, 0.15, 0.9));
    }
    const radius = Number.isFinite(p.radius) && p.radius > 0 ? p.radius : 2;
    setCtxProp(ctx, "fillStyle", p.accent ? accentColor : primaryColor);
    callCtxMethod(ctx, "beginPath");
    callCtxMethod(ctx, "arc", p.x, p.y, radius, 0, Math.PI * 2);
    callCtxMethod(ctx, "fill");

    if (type === "network-pulse" && !reducedMotion && i % 5 === 0) {
      const ringRadius = radius + 4 + pulse * 6;
      if (Number.isFinite(ringRadius) && ringRadius > 0) {
        setCtxProp(ctx, "strokeStyle", accentColor);
        setCtxProp(ctx, "lineWidth", 1);
        callCtxMethod(ctx, "beginPath");
        callCtxMethod(ctx, "arc", p.x, p.y, ringRadius, 0, Math.PI * 2);
        callCtxMethod(ctx, "stroke");
      }
    }
  }

  callCtxMethod(ctx, "restore");
}

function renderEntityMarkers(
  ctx,
  entities,
  roomHotspots,
  roomConfig,
  width,
  height,
  graphicsStyle = "sci",
) {
  if (!ctx || typeof ctx !== "object" || Object.isFrozen(ctx) || !Array.isArray(entities) || entities.length === 0) {
    return;
  }
  const safeWidth = resolvePositiveDimension(width, DEFAULT_STAGE_WIDTH);
  const safeHeight = resolvePositiveDimension(height, DEFAULT_STAGE_HEIGHT);
  const accent = roomConfig?.palette?.accent || "#ffbe55";
  const isProceduralRoom = Boolean(roomConfig?.procedural);
  callCtxMethod(ctx, "save");
  let fallbackIndex = 0;
  for (const thing of entities) {
    const staticHs =
      thing?.id &&
      roomHotspots &&
      typeof thing.id === "string" &&
      Object.prototype.hasOwnProperty.call(roomHotspots, thing.id)
        ? roomHotspots[thing.id]
        : null;
    const hasStatic = Boolean(
      staticHs &&
        Number.isFinite(staticHs.x) &&
        Number.isFinite(staticHs.y) &&
        Number.isFinite(staticHs.w) &&
        Number.isFinite(staticHs.h),
    );
    const rect = computeHotspotOverlayRect(thing, roomHotspots, fallbackIndex);
    if (!hasStatic) {
      fallbackIndex += 1;
    }
    const cx = ((rect.x + rect.w / 2) / 100) * safeWidth;
    const cy = ((rect.y + rect.h / 2) / 100) * safeHeight;
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
      continue;
    }
    if (isProceduralRoom || thing?.properties?.icon) {
      const iconKey = inferPropIcon(thing);
      const scale = computeDepthScale(rect.y + rect.h / 2, roomConfig?.walkBounds);
      renderPropClipart(ctx, iconKey, cx, cy, scale, graphicsStyle, thing?.name || "");
      continue;
    }
    setCtxProp(ctx, "fillStyle", accent);
    const alpha = readCtxProp(ctx, "globalAlpha");
    if (typeof alpha === "number" || alpha === undefined) {
      setCtxProp(ctx, "globalAlpha", 0.28);
    }
    callCtxMethod(ctx, "beginPath");
    callCtxMethod(ctx, "arc", cx, cy, 4, 0, Math.PI * 2);
    callCtxMethod(ctx, "fill");
  }
  callCtxMethod(ctx, "restore");
}

function addGradientStop(grad, offset, color) {
  if (grad && typeof grad.addColorStop === "function") {
    grad.addColorStop(offset, color);
  }
}

/**
 * Dreamy Blade Runner atmospheric pass: haze, horizontal anamorphic bloom,
 * optional sweeping penthouse searchlight, and subtle 35mm noir vignette.
 */
export function renderNoirCinematicGrade(
  ctx,
  width,
  height,
  roomConfig,
  effectConfig,
  nowMs = 0,
  reducedMotion = false,
) {
  if (!ctx || typeof ctx !== "object" || Object.isFrozen(ctx)) {
    return;
  }
  const safeW = resolvePositiveDimension(width, DEFAULT_STAGE_WIDTH);
  const safeH = resolvePositiveDimension(height, DEFAULT_STAGE_HEIGHT);
  const atmo = effectConfig?.noirAtmosphere || {};
  const hazeColor = atmo.hazeColor || "rgba(18, 52, 74, 0.20)";
  const bloomColor = atmo.bloomColor || "rgba(255, 188, 94, 0.18)";
  const bloomCenterY = clamp(atmo.bloomY ?? 0.36, 0.15, 0.75) * safeH;
  const vignetteAlpha = clamp(atmo.vignetteAlpha ?? 0.44, 0.1, 0.75);
  const createLinearGrad = readCtxProp(ctx, "createLinearGradient");
  const createRadialGrad = readCtxProp(ctx, "createRadialGradient");

  callCtxMethod(ctx, "save");

  // 1. Soft teal/slate atmospheric ground mist rising over lower background
  if (typeof createLinearGrad === "function") {
    const hazeGrad = createLinearGrad.call(ctx, 0, safeH * 0.28, 0, safeH);
    addGradientStop(hazeGrad, 0, "rgba(10, 22, 34, 0)");
    addGradientStop(hazeGrad, 0.6, hazeColor);
    addGradientStop(hazeGrad, 1, "rgba(6, 10, 18, 0.14)");
    setCtxProp(ctx, "fillStyle", hazeGrad);
  } else {
    setCtxProp(ctx, "fillStyle", hazeColor);
  }
  callCtxMethod(ctx, "fillRect", 0, safeH * 0.28, safeW, safeH * 0.72);

  // 2. Subtle horizontal anamorphic light flare / halation band
  const prevComp = readCtxProp(ctx, "globalCompositeOperation");
  setCtxProp(ctx, "globalCompositeOperation", "screen");
  if (typeof createLinearGrad === "function") {
    const bandHalf = safeH * 0.085;
    const bloomGrad = createLinearGrad.call(
      ctx,
      0,
      bloomCenterY - bandHalf,
      0,
      bloomCenterY + bandHalf,
    );
    addGradientStop(bloomGrad, 0, "rgba(0, 0, 0, 0)");
    addGradientStop(bloomGrad, 0.5, bloomColor);
    addGradientStop(bloomGrad, 1, "rgba(0, 0, 0, 0)");
    setCtxProp(ctx, "fillStyle", bloomGrad);
    callCtxMethod(ctx, "fillRect", 0, bloomCenterY - bandHalf, safeW, bandHalf * 2);
  }

  // 3. Optional slow Blade Runner searchlight cone (e.g. penthouse skyline)
  if (atmo.searchlight) {
    const sway = reducedMotion ? 0 : Math.sin((Number(nowMs) || 0) / 2600) * (safeW * 0.12);
    const originX = safeW * 0.62;
    const originY = safeH * 0.74;
    const tipX = safeW * 0.44 + sway;
    setCtxProp(ctx, "fillStyle", "rgba(125, 211, 252, 0.09)");
    callCtxMethod(ctx, "beginPath");
    callCtxMethod(ctx, "moveTo", originX - 24, originY);
    callCtxMethod(ctx, "lineTo", tipX - 110, 0);
    callCtxMethod(ctx, "lineTo", tipX + 70, 0);
    callCtxMethod(ctx, "lineTo", originX + 24, originY);
    callCtxMethod(ctx, "closePath");
    callCtxMethod(ctx, "fill");
  }

  // 3b. Warm upper-left sodium-vapor streetlight halo (90s LA Street-Noir)
  if (typeof createRadialGrad === "function") {
    const sodiumGrad = createRadialGrad.call(
      ctx,
      safeW * 0.14,
      safeH * 0.14,
      4,
      safeW * 0.14,
      safeH * 0.14,
      safeW * 0.36,
    );
    addGradientStop(sodiumGrad, 0, "rgba(255, 174, 66, 0.14)");
    addGradientStop(sodiumGrad, 0.55, "rgba(255, 140, 42, 0.05)");
    addGradientStop(sodiumGrad, 1, "rgba(0, 0, 0, 0)");
    setCtxProp(ctx, "fillStyle", sodiumGrad);
    callCtxMethod(ctx, "fillRect", 0, 0, safeW * 0.55, safeH * 0.55);
  }

  // 3c. Wet-asphalt reflection streaks along lower street band
  if (typeof createLinearGrad === "function") {
    const asphaltGrad = createLinearGrad.call(
      ctx,
      0,
      safeH * 0.78,
      0,
      safeH * 0.96,
    );
    addGradientStop(asphaltGrad, 0, "rgba(114, 222, 252, 0.08)");
    addGradientStop(asphaltGrad, 0.5, "rgba(255, 174, 66, 0.06)");
    addGradientStop(asphaltGrad, 1, "rgba(4, 8, 15, 0)");
    setCtxProp(ctx, "fillStyle", asphaltGrad);
    callCtxMethod(ctx, "fillRect", 0, safeH * 0.78, safeW, safeH * 0.18);
  }

  if (prevComp !== undefined) {
    setCtxProp(ctx, "globalCompositeOperation", prevComp);
  } else {
    setCtxProp(ctx, "globalCompositeOperation", "source-over");
  }

  // 3d. Subtle rising street-grate steam wisps
  const steamBaseY = safeH * 0.79;
  for (let i = 0; i < 4; i += 1) {
    const driftX = reducedMotion
      ? i * 18
      : Math.sin((Number(nowMs) || 0) / 1400 + i) * 14 + i * 18;
    const wispX = safeW * (0.22 + i * 0.16) + driftX;
    const wispY = steamBaseY - i * 14;
    if (typeof createRadialGrad === "function") {
      const steamGrad = createRadialGrad.call(
        ctx,
        wispX,
        wispY,
        2,
        wispX,
        wispY,
        36 + i * 6,
      );
      addGradientStop(steamGrad, 0, "rgba(196, 224, 240, 0.06)");
      addGradientStop(steamGrad, 1, "rgba(196, 224, 240, 0)");
      setCtxProp(ctx, "fillStyle", steamGrad);
      callCtxMethod(ctx, "fillRect", wispX - 44, wispY - 44, 88, 88);
    }
  }

  // 3e. Deterministic low-alpha 35mm film grain dots
  setCtxProp(ctx, "fillStyle", "rgba(232, 244, 252, 0.04)");
  const grainPhase = reducedMotion ? 0 : Math.floor((Number(nowMs) || 0) / 180) % 7;
  for (let g = 0; g < 18; g += 1) {
    const gx = ((g * 193 + grainPhase * 53) % Math.max(1, Math.floor(safeW)));
    const gy = ((g * 137 + grainPhase * 31) % Math.max(1, Math.floor(safeH)));
    callCtxMethod(ctx, "fillRect", gx, gy, 1.5, 1.5);
  }

  // 4. 35mm film-noir edge vignette keeping center stage warm and clear
  if (typeof createRadialGrad === "function") {
    const vigGrad = createRadialGrad.call(
      ctx,
      safeW * 0.5,
      safeH * 0.52,
      safeH * 0.34,
      safeW * 0.5,
      safeH * 0.52,
      safeW * 0.72,
    );
    addGradientStop(vigGrad, 0, "rgba(4, 7, 14, 0)");
    addGradientStop(vigGrad, 1, `rgba(4, 7, 14, ${vignetteAlpha.toFixed(2)})`);
    setCtxProp(ctx, "fillStyle", vigGrad);
    callCtxMethod(ctx, "fillRect", 0, 0, safeW, safeH);
  } else if (roomConfig?.palette?.floorShadow) {
    setCtxProp(ctx, "fillStyle", "rgba(4, 7, 14, 0.16)");
    callCtxMethod(ctx, "fillRect", 0, 0, safeW, safeH * 0.08);
  }

  callCtxMethod(ctx, "restore");
}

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
      // Advance idle breathing cadence and render when not walking (walkTo renders active walk frames)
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

  return {
    init,
    setScene,
    setRoom,
    walkTo,
    renderFrame,
    setGraphicsStyle,
    getGraphicsStyle: () => graphicsStyle,
    setReducedMotion,
    isReducedMotion: () => reducedMotion,
    getState: buildStateSnapshot,
    getCanvas: () => canvasEl,
    getRoomConfig: () => currentRoomConfig,
    destroy,
  };
}

export const createSciStage = createStageController;
