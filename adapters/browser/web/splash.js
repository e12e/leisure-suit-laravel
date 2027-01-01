/**
 * Declarative World & Room Splash Screen Runtime (ADR 0032).
 *
 * Evaluates compiled `scene.splash` / `blueprint.splash` and `scene.room.splash`
 * completely declaratively from world IR with zero hardcoded world IDs.
 */

import { renderMarkdownDom, parseWorldTeleportHref } from "./modes/markdown.js";

export const SPLASH_STORAGE_PREFIX = "lsl_splash_seen_v1:";
export const SPLASH_MODES = Object.freeze(["once", "always", "guest"]);

function getStorage(explicitStorage) {
  if (explicitStorage) {
    return explicitStorage;
  }
  try {
    return globalThis.window?.localStorage ?? globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function normalizeSplashMode(mode) {
  const clean = typeof mode === "string" ? mode.trim().toLowerCase() : "";
  return SPLASH_MODES.includes(clean) ? clean : "once";
}

const BACKDROP_PLATE_MAP = Object.freeze({
  "alley.svg": "./assets/alley-plate.webp",
  "motif:alley": "./assets/alley-plate.webp",
  "bar.svg": "./assets/bar-plate.webp",
  "motif:bar": "./assets/bar-plate.webp",
  "vip.svg": "./assets/vip-plate.webp",
  "motif:vip": "./assets/vip-plate.webp",
  "flopperus.svg": "./assets/flopperus-plate.webp",
  "motif:flopperus": "./assets/flopperus-plate.webp",
  "blog.svg": "./assets/blog-plate.webp",
  "site.svg": "./assets/blog-plate.webp",
  "wiki.svg": "./assets/blog-plate.webp",
  "drafts.svg": "./assets/blog-plate.webp",
  "linkedin.svg": "./assets/linkedin-plate.webp",
  "lobby.svg": "./assets/linkedin-plate.webp",
  "rolodex.svg": "./assets/linkedin-plate.webp",
  "cv.svg": "./assets/linkedin-plate.webp",
  "motif:studio": "./assets/starters/studio-desk.webp",
  "motif:editorial": "./assets/starters/editorial-table.webp",
  "motif:craft": "./assets/starters/craft-workshop.webp",
  "motif:office": "./assets/starters/minimal-office.webp",
  "motif:archive": "./assets/starters/minimal-office.webp",
});

export function isSafeGalleryImageUrl(rawUrl) {
  if (typeof rawUrl !== "string") return false;
  const u = rawUrl.trim();
  if (!u || u.includes("..") || /[\s\u0000-\u001f\u007f]/.test(u)) return false;
  if (/^(?:javascript|data|vbscript|blob|file):/i.test(u)) return false;
  return u.startsWith("./assets/") || (u.startsWith("/") && !u.startsWith("//") && u.slice(1).startsWith("assets/")) || u.startsWith("https://");
}

export function parseScreenshotsProperty(raw) {
  if (typeof raw !== "string" || !raw.trim()) return [];
  const lines = raw.split(/\r?\n/);
  const entries = [];
  for (const line of lines) {
    const tline = line.trim();
    if (!tline) continue;
    if (tline.includes(",")) {
      for (const seg of tline.split(",")) {
        const tseg = seg.trim();
        if (tseg) entries.push(tseg);
      }
    } else {
      entries.push(tline);
    }
  }
  const seen = new Set();
  const out = [];
  for (const entry of entries) {
    const pipeIdx = entry.indexOf("|");
    const src = (pipeIdx >= 0 ? entry.slice(0, pipeIdx) : entry).trim();
    const caption = (pipeIdx >= 0 ? entry.slice(pipeIdx + 1) : "").trim();
    if (!isSafeGalleryImageUrl(src) || seen.has(src)) continue;
    seen.add(src);
    out.push({ src, alt: caption || "Screenshot", caption });
  }
  return out;
}

export function extractSplashGallery({
  resolved = null,
  scene = null,
  blueprint = null,
  explicitScreenshots = null,
} = {}) {
  const seen = new Set();
  const out = [];
  const pushItem = (src, caption = "", alt = "") => {
    const cleanSrc = typeof src === "string" ? src.trim() : "";
    if (!isSafeGalleryImageUrl(cleanSrc) || seen.has(cleanSrc)) return;
    seen.add(cleanSrc);
    const cleanCaption = String(caption || "").trim();
    const cleanAlt = String(alt || cleanCaption || "Screenshot").trim();
    out.push({ src: cleanSrc, alt: cleanAlt, caption: cleanCaption });
  };

  if (Array.isArray(explicitScreenshots) && explicitScreenshots.length > 0) {
    for (const item of explicitScreenshots) {
      if (typeof item === "string") {
        pushItem(item);
      } else if (item && typeof item === "object") {
        pushItem(item.src || item.url || "", item.caption || item.alt || "", item.alt || item.caption || "");
      }
    }
    if (out.length > 0) return out;
  }

  const thingProps =
    resolved?.thing?.properties && typeof resolved.thing.properties === "object"
      ? resolved.thing.properties
      : null;
  if (thingProps) {
    for (const key of ["screenshots", "gallery", "poster-gallery"]) {
      const parsed = parseScreenshotsProperty(thingProps[key]);
      for (const item of parsed) {
        pushItem(item.src, item.caption, item.alt);
      }
    }
    if (out.length > 0) return out;
  }

  if (resolved?.kind === "route" && Array.isArray(resolved.items)) {
    for (const routeItem of resolved.items) {
      const rProps =
        routeItem?.properties && typeof routeItem.properties === "object"
          ? routeItem.properties
          : null;
      if (!rProps) continue;
      for (const key of ["screenshots", "gallery", "poster-gallery"]) {
        const parsed = parseScreenshotsProperty(rProps[key]);
        for (const item of parsed) {
          pushItem(item.src, item.caption, item.alt);
        }
      }
    }
    if (out.length > 0) return out;
  }

  const md = String(resolved?.bodyMarkdown || "");
  if (md.includes("![")) {
    const imgRe = /!\[([^\]]*)\]\(([^)\s]+)\)/g;
    let m = imgRe.exec(md);
    while (m) {
      pushItem(m[2], m[1], m[1]);
      m = imgRe.exec(md);
    }
    if (out.length > 0) return out;
  }

  const routes = Array.isArray(blueprint?.routes)
    ? blueprint.routes
    : scene?.room
      ? [scene.room]
      : [];
  for (const r of routes) {
    const b = String(r?.backdrop || "").trim().toLowerCase();
    const plate = BACKDROP_PLATE_MAP[b];
    if (plate) {
      pushItem(plate, r?.name || r?.route || "Scene", r?.name || "Scene screenshot");
    }
  }
  return out;
}

export function getWorldSplashStorageKey(worldId) {
  const cleanWorld = typeof worldId === "string" ? worldId.trim() : "";
  return `${SPLASH_STORAGE_PREFIX}${cleanWorld || "default"}:world`;
}

export function getRoomSplashStorageKey(worldId, roomId) {
  const cleanWorld = typeof worldId === "string" ? worldId.trim() : "";
  const cleanRoom = typeof roomId === "string" ? roomId.trim() : "";
  return `${SPLASH_STORAGE_PREFIX}${cleanWorld || "default"}:room:${cleanRoom || "start"}`;
}

export function readSplashSeen(key, explicitStorage = null) {
  const storage = getStorage(explicitStorage);
  if (!storage || !key || typeof storage.getItem !== "function") {
    return false;
  }
  try {
    return storage.getItem(key) === "1";
  } catch {
    return false;
  }
}

export function markSplashSeen(key, explicitStorage = null) {
  const storage = getStorage(explicitStorage);
  if (!storage || !key || typeof storage.setItem !== "function") {
    return false;
  }
  try {
    storage.setItem(key, "1");
    return true;
  } catch {
    return false;
  }
}

function collectStorageKeys(storage) {
  if (!storage) return [];
  const keys = [];
  if (typeof storage.length === "number" && typeof storage.key === "function") {
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (typeof k === "string") keys.push(k);
    }
  } else if (storage instanceof Map) {
    for (const k of storage.keys()) {
      if (typeof k === "string") keys.push(k);
    }
  } else if (typeof storage === "object") {
    for (const k of Object.keys(storage)) {
      keys.push(k);
    }
  }
  return keys;
}

export function resetSplashSeen(worldId = null, options = {}) {
  const storage = getStorage(options?.storage);
  if (!storage || typeof storage.removeItem !== "function") {
    return 0;
  }
  const cleanWorld = typeof worldId === "string" ? worldId.trim() : "";
  const clearAll = Boolean(options?.all) || !cleanWorld;
  const worldPrefix = `${SPLASH_STORAGE_PREFIX}${cleanWorld}:`;
  const allKeys = collectStorageKeys(storage);
  let removed = 0;
  for (const key of allKeys) {
    if (!key.startsWith(SPLASH_STORAGE_PREFIX)) {
      continue;
    }
    if (clearAll || key.startsWith(worldPrefix)) {
      try {
        storage.removeItem(key);
        removed += 1;
      } catch {
        // Ignore locked storage keys.
      }
    }
  }
  // Ensure the canonical world key is always attempted even when storage mocks omit key() enumeration.
  if (cleanWorld) {
    const worldKey = getWorldSplashStorageKey(cleanWorld);
    try {
      const hadKey = readSplashSeen(worldKey, storage);
      storage.removeItem(worldKey);
      if (hadKey && !allKeys.includes(worldKey)) {
        removed += 1;
      }
    } catch {
      // Ignore locked storage keys.
    }
  }
  return removed;
}

export function hasSplashDisableParam(locationLike = null) {
  const loc = locationLike || globalThis.window?.location || globalThis.location || null;
  if (!loc) return false;
  try {
    if (typeof loc.search === "string" && loc.search.length > 1) {
      const params = new URLSearchParams(loc.search);
      if (params.get("splash") === "0") {
        return true;
      }
    }
    if (typeof loc.hash === "string" && loc.hash.length > 1) {
      const cleanHash = loc.hash.replace(/^#/, "");
      if (cleanHash.includes("splash=0")) {
        const hashParams = new URLSearchParams(cleanHash);
        if (hashParams.get("splash") === "0") {
          return true;
        }
      }
    }
  } catch {
    return false;
  }
  return false;
}

function collectAllThings(scene) {
  const buckets = [
    Array.isArray(scene?.allThings) ? scene.allThings : [],
    Array.isArray(scene?.things) ? scene.things : [],
    Array.isArray(scene?.inventory) ? scene.inventory : [],
  ];
  const seen = new Set();
  const out = [];
  for (const list of buckets) {
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const id = String(item.id || item.name || "");
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(item);
    }
  }
  return out;
}

function getThingProperty(thing, propName) {
  const props = thing?.properties && typeof thing.properties === "object" ? thing.properties : {};
  const val = props[propName];
  return typeof val === "string" ? val : val == null ? "" : String(val);
}

function buildSplashPageIndex(allThings) {
  const out = [];
  for (const thing of allThings) {
    if (thing?.properties?.published === false) continue;
    const slug = getThingProperty(thing, "slug").trim();
    const title = getThingProperty(thing, "title").trim() || String(thing?.name || "").trim();
    const name = String(thing?.name || "").trim();
    const body = getThingProperty(thing, "body").trim();
    if (!slug && !body && !thing?.isContent) continue;
    out.push({
      id: String(thing?.id || slug || name),
      slug: slug || String(thing?.id || ""),
      title: title || name || slug,
      name: name || title || slug,
      properties:
        thing?.properties && typeof thing.properties === "object" ? thing.properties : {},
    });
  }
  return out;
}

export function resolveSplashContent({ target, scene = null, blueprint = null } = {}) {
  const cleanTarget = typeof target === "string" ? target.trim() : "";
  const allThings = collectAllThings(scene);

  if (cleanTarget.startsWith("/")) {
    const targetLower = cleanTarget.toLowerCase();
    const routes = Array.isArray(blueprint?.routes) ? blueprint.routes : [];
    let matchedRoom = routes.find(
      (r) => typeof r?.route === "string" && r.route.trim().toLowerCase() === targetLower,
    );
    if (
      !matchedRoom &&
      typeof scene?.room?.route === "string" &&
      scene.room.route.trim().toLowerCase() === targetLower
    ) {
      matchedRoom = scene.room;
    }
    if (matchedRoom) {
      const roomId = String(matchedRoom.id || "");
      const roomItems = allThings.filter((item) => {
        if (String(item?.roomId || "") !== roomId) return false;
        const body = getThingProperty(item, "body").trim();
        const title = getThingProperty(item, "title").trim();
        return Boolean(item?.isContent || body || title || item?.description);
      });
      return {
        kind: "route",
        target: cleanTarget,
        route: matchedRoom.route || cleanTarget,
        room: matchedRoom,
        title: matchedRoom.name || cleanTarget,
        subtitle: matchedRoom.route || cleanTarget,
        description: matchedRoom.description || "",
        bodyMarkdown: "",
        items: roomItems,
        ctaLabel: `Open ${matchedRoom.name || cleanTarget}`,
        allThings,
      };
    }
  }

  if (cleanTarget) {
    const targetLower = cleanTarget.toLowerCase();
    const matchedThing =
      allThings.find((t) => getThingProperty(t, "slug").trim() === cleanTarget) ||
      allThings.find((t) => String(t?.id || "").trim() === cleanTarget) ||
      allThings.find((t) => getThingProperty(t, "slug").trim().toLowerCase() === targetLower) ||
      allThings.find((t) => String(t?.id || "").trim().toLowerCase() === targetLower) ||
      allThings.find((t) => String(t?.name || "").trim().toLowerCase() === targetLower) ||
      allThings.find((t) => getThingProperty(t, "title").trim().toLowerCase() === targetLower) ||
      null;

    if (matchedThing) {
      const title =
        getThingProperty(matchedThing, "title").trim() ||
        String(matchedThing.name || "").trim() ||
        cleanTarget;
      const subtitle = getThingProperty(matchedThing, "subtitle").trim();
      const bodyMarkdown =
        getThingProperty(matchedThing, "body").trim() ||
        String(matchedThing.body || "").trim() ||
        String(matchedThing.description || "").trim();
      return {
        kind: "entity",
        target: cleanTarget,
        thing: matchedThing,
        title,
        subtitle,
        description: String(matchedThing.description || "").trim(),
        bodyMarkdown,
        items: [],
        ctaLabel: "Continue",
        allThings,
      };
    }
  }

  return {
    kind: "fallback",
    target: cleanTarget,
    title: String(scene?.title || blueprint?.title || "Welcome"),
    subtitle: String(scene?.subtitle || blueprint?.subtitle || ""),
    description: String(scene?.intro || blueprint?.intro || ""),
    bodyMarkdown: "",
    items: [],
    ctaLabel: "Continue",
    allThings,
  };
}

export function pickActiveSplash({ scene = null, blueprint = null, prefer = "auto" } = {}) {
  const worldSplash =
    scene?.splash && typeof scene.splash === "object" && scene.splash.target
      ? scene.splash
      : blueprint?.splash && typeof blueprint.splash === "object" && blueprint.splash.target
        ? blueprint.splash
        : null;
  const roomSplash =
    scene?.room?.splash && typeof scene.room.splash === "object" && scene.room.splash.target
      ? scene.room.splash
      : null;
  const roomId = String(scene?.room?.id || "");

  if (prefer === "room") {
    return roomSplash ? { config: roomSplash, scope: "room", roomId } : null;
  }
  if (prefer === "world") {
    return worldSplash ? { config: worldSplash, scope: "world", roomId: "" } : null;
  }
  if (prefer === "manual") {
    if (roomSplash && !worldSplash) {
      return { config: roomSplash, scope: "room", roomId };
    }
    const startRoomId = String(blueprint?.initialRoom || blueprint?.startRoom || "");
    if (roomSplash && roomId && startRoomId && roomId !== startRoomId) {
      return { config: roomSplash, scope: "room", roomId };
    }
    if (worldSplash) {
      return { config: worldSplash, scope: "world", roomId: "" };
    }
    return roomSplash ? { config: roomSplash, scope: "room", roomId } : null;
  }

  // Initial/auto load precedence: world splash takes priority over room splash.
  if (worldSplash) {
    return { config: worldSplash, scope: "world", roomId: "" };
  }
  if (roomSplash) {
    return { config: roomSplash, scope: "room", roomId };
  }
  return null;
}

export function shouldShowSplash({
  worldId = "",
  roomId = "",
  scope = "world",
  splashConfig = null,
  scene = null,
  blueprint = null,
  storage = null,
  authenticated = undefined,
  edgeSessionUser = null,
  deepLinkWiki = "",
  deepLinkSku = "",
  queryDisableSplash = undefined,
  force = false,
} = {}) {
  const cfg = splashConfig || scene?.splash || blueprint?.splash || null;
  if (!cfg || typeof cfg !== "object" || !String(cfg.target || "").trim()) {
    return false;
  }
  if (force) {
    return true;
  }

  const disabled =
    queryDisableSplash === true ||
    globalThis.__LSL_DISABLE_SPLASH__ === true ||
    (queryDisableSplash === undefined && hasSplashDisableParam());
  if (disabled) {
    return false;
  }

  const mode = normalizeSplashMode(cfg.mode);
  const hasDeepLink = Boolean(
    (typeof deepLinkWiki === "string" && deepLinkWiki.trim()) ||
      (typeof deepLinkSku === "string" && deepLinkSku.trim()),
  );
  if (hasDeepLink && mode !== "always") {
    return false;
  }

  if (mode === "always") {
    return true;
  }

  if (mode === "guest") {
    const isAuth = Boolean(
      authenticated === true ||
        scene?.flags?.authenticated === true ||
        Boolean(edgeSessionUser),
    );
    return !isAuth;
  }

  const resolvedRoomId = roomId || String(scene?.room?.id || "");
  const storageKey =
    scope === "room" && resolvedRoomId
      ? getRoomSplashStorageKey(worldId, resolvedRoomId)
      : getWorldSplashStorageKey(worldId);
  return !readSplashSeen(storageKey, storage);
}

function defaultActionLabel(href) {
  if (typeof href !== "string") return "";
  return href.trim();
}

function closeDialogElement(dialogEl) {
  if (!dialogEl) return;
  try {
    if (typeof dialogEl.close === "function" && dialogEl.open) {
      dialogEl.close();
      return;
    }
  } catch {
    // Fall through to attribute cleanup.
  }
  dialogEl.removeAttribute?.("open");
  dialogEl.hidden = true;
}

function openDialogElement(dialogEl) {
  if (!dialogEl) return;
  dialogEl.hidden = false;
  try {
    if (typeof dialogEl.showModal === "function") {
      if (!dialogEl.open) {
        dialogEl.showModal();
      }
      return;
    }
  } catch {
    // Fall back to non-modal open attribute in headless or detached DOM mocks.
  }
  dialogEl.setAttribute?.("open", "");
}

export function showSplash(dialogEl, options = {}) {
  if (!dialogEl || !dialogEl.ownerDocument) {
    return null;
  }
  const doc = dialogEl.ownerDocument;
  const {
    worldId = "",
    roomId = "",
    scope = "world",
    splashConfig = null,
    scene = null,
    blueprint = null,
    storage = null,
    explicitScreenshots = null,
    explicitResolved = null,
    primaryActionLabel = "",
    onPrimaryAction = null,
    hasSoundtrack = false,
    isAudioPlaying = false,
    onToggleAudio = null,
    onWorldTeleport = null,
    onWikilink = null,
    onOpenRoute = null,
    onOpenArticle = null,
    onOpenTutorial = null,
    onSwitchMode = null,
    onDismiss = null,
  } = options;

  const target = splashConfig?.target || "";
  const mode = normalizeSplashMode(splashConfig?.mode);
  const resolved = explicitResolved || resolveSplashContent({ target, scene, blueprint });
  const gallery = extractSplashGallery({ resolved, scene, blueprint, explicitScreenshots });
  const storageKey =
    scope === "room" && (roomId || resolved?.room?.id)
      ? getRoomSplashStorageKey(worldId, roomId || resolved?.room?.id)
      : getWorldSplashStorageKey(worldId);

  let dismissed = false;
  let onDialogClick = null;
  let onDialogCancel = null;
  let onKeyDown = null;
  let lightboxEl = null;
  let lightboxIdx = -1;
  let lightboxTriggerEl = null;
  let suppressNextCancel = false;
  let suppressCancelTimer = null;

  const closeLightbox = ({ restoreFocus = true } = {}) => {
    if (!lightboxEl) return;
    if (typeof lightboxEl.remove === "function") {
      lightboxEl.remove();
    } else if (typeof lightboxEl.parentNode?.removeChild === "function") {
      lightboxEl.parentNode.removeChild(lightboxEl);
    }
    const prevTrigger = lightboxTriggerEl;
    lightboxEl = null;
    lightboxIdx = -1;
    lightboxTriggerEl = null;
    if (restoreFocus && prevTrigger && typeof prevTrigger.focus === "function") {
      prevTrigger.focus();
    }
  };

  const finishDismiss = (reason = "close") => {
    if (dismissed) return;
    dismissed = true;
    closeLightbox({ restoreFocus: false });
    if (onDialogClick) {
      dialogEl.removeEventListener?.("click", onDialogClick);
    }
    if (onDialogCancel) {
      dialogEl.removeEventListener?.("cancel", onDialogCancel);
    }
    if (onKeyDown) {
      doc.removeEventListener?.("keydown", onKeyDown);
    }
    const systemReplacement =
      reason === "replaced" || reason === "world-switch" || reason === "custom-compile" || reason === "preview";
    if (mode === "once" && worldId && !systemReplacement && !explicitResolved) {
      markSplashSeen(storageKey, storage);
    }
    closeDialogElement(dialogEl);
    onDismiss?.({ reason, scope, worldId, roomId, mode, target });
  };

  dialogEl.setAttribute("role", "dialog");
  dialogEl.setAttribute("aria-modal", "true");
  dialogEl.dataset.splashScope = scope;
  dialogEl.dataset.splashMode = mode;
  dialogEl.dataset.splashTarget = target;

  const surface = doc.createElement("div");
  surface.className = "splash-modal-surface";

  const header = doc.createElement("header");
  header.className = "splash-modal-header";

  const titleGroup = doc.createElement("div");
  titleGroup.className = "splash-modal-titles";

  const badge = doc.createElement("span");
  badge.className = "splash-scope-badge";
  badge.textContent = scope === "room" ? "Location Guide" : "World Intro";

  const titleEl = doc.createElement("h2");
  titleEl.className = "splash-modal-title";
  titleEl.id = "splash-dialog-title";
  titleEl.textContent = resolved.title || scene?.title || "Welcome";
  dialogEl.setAttribute("aria-labelledby", titleEl.id);

  titleGroup.append(badge, titleEl);

  if (resolved.subtitle) {
    const subtitleEl = doc.createElement("p");
    subtitleEl.className = "splash-modal-subtitle";
    subtitleEl.textContent = resolved.subtitle;
    titleGroup.append(subtitleEl);
  }

  const headerControls = doc.createElement("div");
  headerControls.className = "splash-header-controls";

  let audioBtn = null;
  if (hasSoundtrack && typeof onToggleAudio === "function") {
    audioBtn = doc.createElement("button");
    audioBtn.type = "button";
    audioBtn.id = "splash-audio-toggle-btn";
    audioBtn.className = "action-btn splash-audio-btn";
    const applyAudioLabel = (playing) => {
      audioBtn.setAttribute("aria-pressed", String(Boolean(playing)));
      audioBtn.textContent = playing ? "Music: On" : "Music: Off";
    };
    applyAudioLabel(Boolean(isAudioPlaying));
    audioBtn.addEventListener("click", async () => {
      const nextPlaying = await onToggleAudio();
      applyAudioLabel(Boolean(nextPlaying));
    });
    headerControls.append(audioBtn);
  }

  const closeBtn = doc.createElement("button");
  closeBtn.type = "button";
  closeBtn.id = "splash-close-btn";
  closeBtn.className = "action-btn splash-close-btn";
  closeBtn.setAttribute("aria-label", "Close splash screen");
  closeBtn.textContent = "×";
  closeBtn.addEventListener("click", () => finishDismiss("close-button"));

  headerControls.append(closeBtn);
  header.append(titleGroup, headerControls);

  const body = doc.createElement("div");
  body.className = "splash-modal-body";

  const interceptInteractiveLink = async (href) => {
    const cleanHref = defaultActionLabel(href);
    if (!cleanHref) return false;

    const worldTeleport = parseWorldTeleportHref(cleanHref);
    if (worldTeleport && typeof onWorldTeleport === "function") {
      finishDismiss("world-teleport");
      await onWorldTeleport(worldTeleport);
      return true;
    }

    if (
      cleanHref === "lsl://tutorial" ||
      cleanHref.includes("mode=tutorial")
    ) {
      finishDismiss("tutorial");
      onOpenTutorial?.();
      return true;
    }

    if (cleanHref.includes("mode=wizard")) {
      finishDismiss("wizard");
      onSwitchMode?.("wizard");
      return true;
    }

    if (cleanHref.includes("mode=browse")) {
      finishDismiss("browse");
      onSwitchMode?.("browse");
      return true;
    }

    if (cleanHref.includes("mode=adventure")) {
      finishDismiss("adventure");
      onSwitchMode?.("adventure");
      return true;
    }

    if (cleanHref.startsWith("/") && !cleanHref.startsWith("//") && typeof onOpenRoute === "function") {
      finishDismiss("route");
      await onOpenRoute(cleanHref);
      return true;
    }

    return false;
  };

  const renderLightbox = (index, triggerEl = null) => {
    if (gallery.length === 0) return;
    const savedTrigger = triggerEl || lightboxTriggerEl;
    closeLightbox({ restoreFocus: false });
    lightboxTriggerEl = savedTrigger || null;
    lightboxIdx = ((index % gallery.length) + gallery.length) % gallery.length;
    const item = gallery[lightboxIdx];

    const overlay = doc.createElement("div");
    overlay.className = "splash-lightbox";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", `Screenshot ${lightboxIdx + 1} of ${gallery.length}`);

    const bar = doc.createElement("div");
    bar.className = "splash-lightbox-bar";
    const counter = doc.createElement("span");
    counter.className = "splash-lightbox-counter";
    counter.textContent = `${lightboxIdx + 1} / ${gallery.length}`;
    const lbClose = doc.createElement("button");
    lbClose.type = "button";
    lbClose.className = "action-btn splash-close-btn splash-lightbox-close";
    lbClose.setAttribute("aria-label", "Close screenshot");
    lbClose.textContent = "×";
    lbClose.addEventListener("click", () => closeLightbox());
    bar.append(counter, lbClose);

    const stage = doc.createElement("div");
    stage.className = "splash-lightbox-stage";

    if (gallery.length > 1) {
      const prevBtn = doc.createElement("button");
      prevBtn.type = "button";
      prevBtn.className = "action-btn splash-lightbox-nav splash-lightbox-prev";
      prevBtn.setAttribute("aria-label", "Previous screenshot");
      prevBtn.textContent = "‹";
      prevBtn.addEventListener("click", () => renderLightbox(lightboxIdx - 1));
      stage.append(prevBtn);
    }

    const fullImg = doc.createElement("img");
    fullImg.className = "splash-lightbox-img";
    fullImg.src = item.src;
    fullImg.alt = item.alt || item.caption || "Screenshot";
    stage.append(fullImg);

    if (gallery.length > 1) {
      const nextBtn = doc.createElement("button");
      nextBtn.type = "button";
      nextBtn.className = "action-btn splash-lightbox-nav splash-lightbox-next";
      nextBtn.setAttribute("aria-label", "Next screenshot");
      nextBtn.textContent = "›";
      nextBtn.addEventListener("click", () => renderLightbox(lightboxIdx + 1));
      stage.append(nextBtn);
    }

    overlay.append(bar, stage);
    if (item.caption) {
      const cap = doc.createElement("p");
      cap.className = "splash-lightbox-caption";
      cap.textContent = item.caption;
      overlay.append(cap);
    }
    overlay.addEventListener("click", (ev) => {
      if (ev.target === overlay) closeLightbox();
    });

    lightboxEl = overlay;
    surface.append(overlay);
    lbClose.focus?.();
  };

  if (gallery.length > 0) {
    const gallerySec = doc.createElement("section");
    gallerySec.className = "splash-gallery";
    gallerySec.setAttribute("aria-label", "Screenshots");
    const track = doc.createElement("div");
    track.className = "splash-gallery-track";
    gallery.forEach((item, idx) => {
      const cardBtn = doc.createElement("button");
      cardBtn.type = "button";
      cardBtn.className = "splash-gallery-card";
      cardBtn.dataset.screenshotIndex = String(idx);
      cardBtn.setAttribute("aria-label", `View screenshot: ${item.caption || item.alt || idx + 1}`);
      const fig = doc.createElement("figure");
      fig.className = "splash-gallery-figure";
      const img = doc.createElement("img");
      img.className = "splash-gallery-img";
      img.src = item.src;
      img.alt = item.alt || item.caption || "Screenshot";
      img.loading = "lazy";
      img.decoding = "async";
      fig.append(img);
      if (item.caption) {
        const cap = doc.createElement("figcaption");
        cap.className = "splash-gallery-caption";
        cap.textContent = item.caption;
        fig.append(cap);
      }
      cardBtn.append(fig);
      cardBtn.addEventListener("click", () => renderLightbox(idx, cardBtn));
      track.append(cardBtn);
    });
    gallerySec.append(track);
    body.append(gallerySec);
  }

  if (resolved.kind === "route") {
    if (resolved.description) {
      const descEl = doc.createElement("p");
      descEl.className = "splash-route-description";
      descEl.textContent = resolved.description;
      body.append(descEl);
    }

    if (Array.isArray(resolved.items) && resolved.items.length > 0) {
      const list = doc.createElement("div");
      list.className = "splash-route-items";
      for (const item of resolved.items) {
        const card = doc.createElement("article");
        card.className = "splash-route-item-card";

        const itemTitle = doc.createElement("h3");
        itemTitle.className = "splash-route-item-title";
        itemTitle.textContent =
          getThingProperty(item, "title").trim() || String(item.name || "Entry");
        card.append(itemTitle);

        const itemMd = getThingProperty(item, "body").trim() || String(item.description || "").trim();
        if (itemMd) {
          const prose = renderMarkdownDom(doc, itemMd, buildSplashPageIndex(resolved.allThings), {
            onWikilink: (resolvedTarget) => {
              const targetSlug =
                typeof resolvedTarget === "string"
                  ? resolvedTarget
                  : String(
                      resolvedTarget?.properties?.slug ||
                        resolvedTarget?.slug ||
                        resolvedTarget?.id ||
                        "",
                    );
              finishDismiss("wikilink");
              if (targetSlug) onWikilink?.(targetSlug);
            },
            onWorldTeleport: (targetWorldId, roomRoute) => {
              finishDismiss("world-teleport");
              onWorldTeleport?.(targetWorldId, roomRoute);
            },
          });
          card.append(prose);
        }

        const slug = getThingProperty(item, "slug").trim();
        if (slug && typeof onOpenArticle === "function") {
          const openBtn = doc.createElement("button");
          openBtn.type = "button";
          openBtn.className = "action-btn splash-item-open-btn";
          openBtn.textContent = "Read Entry";
          openBtn.addEventListener("click", () => {
            finishDismiss("open-article");
            onOpenArticle(slug, item);
          });
          card.append(openBtn);
        }

        list.append(card);
      }
      body.append(list);
    }
  } else if (resolved.bodyMarkdown) {
    const pageIndex = buildSplashPageIndex(resolved.allThings);
    const prose = renderMarkdownDom(doc, resolved.bodyMarkdown, pageIndex, {
      onWikilink: (resolvedTarget) => {
        const targetSlug =
          typeof resolvedTarget === "string"
            ? resolvedTarget
            : String(
                resolvedTarget?.properties?.slug ||
                  resolvedTarget?.slug ||
                  resolvedTarget?.id ||
                  "",
              );
        finishDismiss("wikilink");
        if (targetSlug) onWikilink?.(targetSlug);
      },
      onWorldTeleport: (targetWorldId, roomRoute) => {
        finishDismiss("world-teleport");
        onWorldTeleport?.(targetWorldId, roomRoute);
      },
    });
    body.append(prose);
  } else if (resolved.description) {
    const descEl = doc.createElement("p");
    descEl.className = "splash-fallback-description";
    descEl.textContent = resolved.description;
    body.append(descEl);
  }

  body.addEventListener("click", (ev) => {
    const anchor = ev.target?.closest?.("a[href]");
    if (!anchor) return;
    const href = anchor.getAttribute("href") || "";
    const lower = href.trim().toLowerCase();
    const shouldIntercept =
      lower === "lsl://tutorial" ||
      lower.includes("mode=tutorial") ||
      lower.includes("mode=wizard") ||
      lower.includes("mode=browse") ||
      lower.includes("mode=adventure") ||
      (lower.startsWith("/") && !lower.startsWith("//"));
    if (shouldIntercept) {
      ev.preventDefault();
      void interceptInteractiveLink(href);
    }
  });

  const footer = doc.createElement("footer");
  footer.className = "splash-modal-footer";

  const modeHint = doc.createElement("span");
  modeHint.className = "splash-mode-hint";
  modeHint.textContent =
    resolved.kind === "preview"
      ? "World preview"
      : mode === "guest"
        ? "Guest intro (auto-hides on login)"
        : mode === "always"
          ? "Always shown on entry"
          : "Shown once per visit";

  const footerActions = doc.createElement("div");
  footerActions.className = "splash-footer-actions";

  if (resolved.kind === "route" && resolved.route && typeof onOpenRoute === "function") {
    const routeBtn = doc.createElement("button");
    routeBtn.type = "button";
    routeBtn.id = "splash-route-action-btn";
    routeBtn.className = "action-btn";
    routeBtn.textContent = resolved.ctaLabel || `Open ${resolved.route}`;
    routeBtn.addEventListener("click", () => {
      finishDismiss("route-cta");
      void onOpenRoute(resolved.route);
    });
    footerActions.append(routeBtn);
  }

  const continueBtn = doc.createElement("button");
  continueBtn.type = "button";
  continueBtn.id = "splash-continue-btn";
  continueBtn.className = "action-btn primary-btn";
  continueBtn.textContent =
    primaryActionLabel || (resolved.kind === "route" ? "Dismiss" : resolved.ctaLabel || "Continue");
  continueBtn.addEventListener("click", () => {
    if (typeof onPrimaryAction === "function") {
      finishDismiss("preview-open");
      void onPrimaryAction();
    } else {
      finishDismiss("continue");
    }
  });
  footerActions.append(continueBtn);

  footer.append(modeHint, footerActions);
  surface.append(header, body, footer);
  dialogEl.replaceChildren(surface);

  onDialogClick = (ev) => {
    if (ev.target === dialogEl) {
      finishDismiss("backdrop");
    }
  };
  onDialogCancel = (ev) => {
    ev.preventDefault?.();
    if (suppressNextCancel) {
      suppressNextCancel = false;
      if (suppressCancelTimer) {
        clearTimeout(suppressCancelTimer);
        suppressCancelTimer = null;
      }
      return;
    }
    if (lightboxEl) {
      closeLightbox();
      return;
    }
    finishDismiss("escape");
  };
  onKeyDown = (ev) => {
    if (!lightboxEl) return;
    if (ev.key === "ArrowRight") {
      ev.preventDefault?.();
      renderLightbox(lightboxIdx + 1);
    } else if (ev.key === "ArrowLeft") {
      ev.preventDefault?.();
      renderLightbox(lightboxIdx - 1);
    } else if (ev.key === "Escape") {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      suppressNextCancel = true;
      if (suppressCancelTimer) clearTimeout(suppressCancelTimer);
      suppressCancelTimer = setTimeout(() => {
        suppressNextCancel = false;
        suppressCancelTimer = null;
      }, 100);
      closeLightbox();
    }
  };
  dialogEl.addEventListener("click", onDialogClick);
  dialogEl.addEventListener("cancel", onDialogCancel);
  doc.addEventListener?.("keydown", onKeyDown);

  openDialogElement(dialogEl);

  return {
    resolved,
    mode,
    scope,
    storageKey,
    close: (reason = "programmatic") => finishDismiss(reason),
    syncAudioState: (playing) => {
      if (audioBtn) {
        audioBtn.setAttribute("aria-pressed", String(Boolean(playing)));
        audioBtn.textContent = playing ? "Music: On" : "Music: Off";
      }
    },
  };
}

export function createSplashController(options = {}) {
  const {
    dialogEl = null,
    storage = null,
    hasSoundtrack = null,
    isAudioPlaying = null,
    onToggleAudio = null,
    onWorldTeleport = null,
    onWikilink = null,
    onOpenRoute = null,
    onOpenArticle = null,
    onOpenTutorial = null,
    onSwitchMode = null,
    onAnnounce = null,
  } = options;

  let activeHandle = null;
  let activeMeta = null;

  function isOpen() {
    if (!dialogEl) return false;
    return Boolean(dialogEl.open || (dialogEl.hasAttribute?.("open") && !dialogEl.hidden));
  }

  function close(reason = "programmatic") {
    if (activeHandle) {
      activeHandle.close(reason);
      activeHandle = null;
      activeMeta = null;
    } else if (dialogEl) {
      closeDialogElement(dialogEl);
    }
  }

  function openSplash({ worldId, scene, blueprint, scope = "world", splashConfig = null, force = false } = {}) {
    if (!dialogEl || !splashConfig?.target) {
      return false;
    }
    if (activeHandle) {
      activeHandle.close("replaced");
      activeHandle = null;
      activeMeta = null;
    }
    const roomId = String(scene?.room?.id || "");
    activeMeta = { worldId, roomId, scope, config: splashConfig };
    activeHandle = showSplash(dialogEl, {
      worldId,
      roomId,
      scope,
      splashConfig,
      scene,
      blueprint,
      storage,
      hasSoundtrack: typeof hasSoundtrack === "function" ? Boolean(hasSoundtrack(scene)) : Boolean(hasSoundtrack),
      isAudioPlaying: typeof isAudioPlaying === "function" ? Boolean(isAudioPlaying()) : false,
      onToggleAudio,
      onWorldTeleport,
      onWikilink,
      onOpenRoute,
      onOpenArticle,
      onOpenTutorial,
      onSwitchMode,
      onDismiss: () => {
        activeHandle = null;
        activeMeta = null;
      },
    });
    if (activeHandle && force) {
      onAnnounce?.(`Opened splash screen: ${activeHandle.resolved?.title || splashConfig.target}`);
    }
    return Boolean(activeHandle);
  }

  function evaluate({
    worldId = "",
    scene = null,
    blueprint = null,
    prefer = "auto",
    force = false,
    authenticated = undefined,
    edgeSessionUser = null,
    deepLinkWiki = "",
    deepLinkSku = "",
    queryDisableSplash = undefined,
  } = {}) {
    const picked = pickActiveSplash({ scene, blueprint, prefer });
    if (!picked) {
      return false;
    }
    const ok = shouldShowSplash({
      worldId,
      roomId: picked.roomId,
      scope: picked.scope,
      splashConfig: picked.config,
      scene,
      blueprint,
      storage,
      authenticated,
      edgeSessionUser,
      deepLinkWiki,
      deepLinkSku,
      queryDisableSplash,
      force,
    });
    if (!ok) {
      return false;
    }
    return openSplash({
      worldId,
      scene,
      blueprint,
      scope: picked.scope,
      splashConfig: picked.config,
      force,
    });
  }

  function syncAuthState({ authenticated = false, edgeSessionUser = null } = {}) {
    if (!activeHandle || !activeMeta) return false;
    const isAuth = Boolean(authenticated || edgeSessionUser);
    if (isAuth && normalizeSplashMode(activeMeta.config?.mode) === "guest") {
      close("auth-unlocked");
      return true;
    }
    return false;
  }

  function syncAudioState(playing) {
    activeHandle?.syncAudioState?.(playing);
  }

  function previewWorldMeta(worldMeta, { onOpenWorld = null, onDismiss = null, isCurrent = false } = {}) {
    if (!dialogEl || !worldMeta?.id) return false;
    if (activeHandle) {
      activeHandle.close("replaced");
      activeHandle = null;
      activeMeta = null;
    }
    const previewMode = normalizeSplashMode(worldMeta.splash?.mode || "once");
    const resolvedPreview = {
      kind: "preview",
      target: String(worldMeta.splash?.target || worldMeta.id),
      title: String(worldMeta.title || worldMeta.splashTitle || worldMeta.id),
      subtitle: String(worldMeta.subtitle || ""),
      description: String(worldMeta.intro || ""),
      bodyMarkdown: String(worldMeta.splashBody || worldMeta.splashSummary || worldMeta.intro || ""),
      items: [],
      ctaLabel: isCurrent ? "Continue" : "Open World",
      allThings: [],
    };
    activeMeta = { worldId: worldMeta.id, roomId: "", scope: "world", config: { target: worldMeta.id, mode: previewMode } };
    activeHandle = showSplash(dialogEl, {
      worldId: worldMeta.id,
      scope: "world",
      splashConfig: { target: worldMeta.id, mode: previewMode },
      explicitResolved: resolvedPreview,
      explicitScreenshots: Array.isArray(worldMeta.screenshots) ? worldMeta.screenshots : [],
      primaryActionLabel: isCurrent ? "Continue" : "Open World",
      onPrimaryAction: isCurrent || typeof onOpenWorld !== "function" ? null : () => onOpenWorld(worldMeta.id),
      onWorldTeleport,
      onWikilink,
      onOpenRoute,
      onOpenArticle,
      onOpenTutorial,
      onSwitchMode,
      onDismiss: (info) => {
        activeHandle = null;
        activeMeta = null;
        onDismiss?.(info);
      },
    });
    return Boolean(activeHandle);
  }

  return {
    isOpen,
    close,
    evaluate,
    previewWorldMeta,
    openManual: (ctx = {}) => evaluate({ ...ctx, prefer: "manual", force: true }),
    syncAuthState,
    syncAudioState,
  };
}
