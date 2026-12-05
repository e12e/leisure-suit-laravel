/**
 * Stage constants, canvas context guards, graphics-style resolution,
 * manifest loading, and hotspot layout coordinates.
 */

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

export function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) {
    return min;
  }
  return Math.min(max, Math.max(min, n));
}

export function resolvePositiveDimension(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

export function setCtxProp(ctx, prop, value) {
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

export function readCtxProp(ctx, prop) {
  if (!ctx || typeof ctx !== "object") {
    return undefined;
  }
  try {
    return ctx[prop];
  } catch {
    return undefined;
  }
}

export function callCtxMethod(ctx, method, ...args) {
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

function parseRoomLookupInput(roomOrSceneOrId, backdropName = null) {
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

  return { idCandidate, routeCandidate, rawBackdrop };
}

function findDirectManifestRoomKey(manifest, roomOrSceneOrId, backdropName = null) {
  const rooms = manifest?.rooms || {};
  const aliases = manifest?.backdropAliases || {};
  const roomAliases = manifest?.roomAliases || {};
  const { idCandidate, routeCandidate, rawBackdrop } = parseRoomLookupInput(
    roomOrSceneOrId,
    backdropName,
  );

  // (1) Direct match on manifest.rooms[id]
  if (idCandidate && Object.prototype.hasOwnProperty.call(rooms, idCandidate)) {
    return idCandidate;
  }

  // (2) Backdrop alias lookup + stem without .svg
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
      return aliasedKey;
    }
    const stem = stripSvgExtension(file);
    if (stem && Object.prototype.hasOwnProperty.call(rooms, stem)) {
      return stem;
    }
  }

  if (idCandidate && !idCandidate.startsWith("/")) {
    const idStem = stripSvgExtension(stripAssetPrefix(idCandidate));
    if (idStem && Object.prototype.hasOwnProperty.call(rooms, idStem)) {
      return idStem;
    }
  }

  // (3) Stripped room.route (/^\/+/)
  const strippedRoute = stripLeadingSlashes(routeCandidate);
  if (strippedRoute && Object.prototype.hasOwnProperty.call(rooms, strippedRoute)) {
    return strippedRoute;
  }

  // (4) Bare .lsl room ID alias fallback
  if (idCandidate) {
    const mappedId = Object.prototype.hasOwnProperty.call(roomAliases, idCandidate)
      ? roomAliases[idCandidate]
      : Object.prototype.hasOwnProperty.call(ROOM_ID_ALIASES, idCandidate)
        ? ROOM_ID_ALIASES[idCandidate]
        : null;
    if (mappedId && Object.prototype.hasOwnProperty.call(rooms, mappedId)) {
      return mappedId;
    }
  }

  return null;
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
  const matchedKey = findDirectManifestRoomKey(manifest, roomOrSceneOrId, backdropName);
  if (matchedKey) {
    return rooms[matchedKey];
  }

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
  const { rawBackdrop } = parseRoomLookupInput(roomOrSceneOrId, backdropName);
  if (/^motif:/i.test(rawBackdrop) || /^https:\/\//i.test(rawBackdrop)) {
    return false;
  }
  return Boolean(findDirectManifestRoomKey(manifest, roomOrSceneOrId, backdropName));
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
