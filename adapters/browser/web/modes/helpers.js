/**
 * Shared pure constants, form field builders, and metadata helpers for Browse & Wizard modes.
 */

export const VALID_MODES = ["adventure", "browse", "wizard"];

export const NIGHT_OWL_DINER_STARTER = `#lang lsl

Title is "Night Owl Diner".
Intro is "A neon-lit 24-hour diner off Figueroa. Take the Counter Key, inspect the Pie Case, or unlock the Kitchen.".

A Dish is a kind of thing.
A Dish has a text called name and a number called price.

The Diner Floor is a room at "/diner".
The description of The Diner Floor is "Checkerboard linoleum and rain-streaked glass overlooking Figueroa Street.".
The backdrop of The Diner Floor is "motif:diner".

The Kitchen is a room at "/kitchen".
The Kitchen is north of The Diner Floor.
The description of The Kitchen is "Stainless steel prep tables and an industrial espresso machine.".
The backdrop of The Kitchen is "motif:clinic".

Counter Key is a thing in The Diner Floor.
The description of Counter Key is "A brass key tagged STAFF ONLY.".

Cherry Pie is a Dish in The Diner Floor with name "Cherry Pie" and price 5.
The description of Cherry Pie is "Warm sour-cherry pie under a glass dome.".

Cold Espresso is a Dish in The Kitchen with name "Cold Espresso" and price 4.
The description of Cold Espresso is "Double shot left by the night cook.".

The player starts in The Diner Floor.
The player starts not authenticated.

Check entering The Kitchen when the player is not authenticated: refuse 401 with "Employees only. Use the Counter Key first.".
Instead of using Counter Key: set authenticated to true and say "You turn the Counter Key in the service latch. The kitchen door swings open.".
Carry out creating a Dish: create a Dish and say "Order ticket clipped onto the rail.".
`;

export function normalizeMode(mode) {
  const raw = typeof mode === "string" ? mode.trim().toLowerCase() : "";
  if (raw === "browse" || raw === "wizard" || raw === "adventure") {
    return raw;
  }
  return "adventure";
}

function getLocationObject() {
  if (typeof globalThis === "undefined") {
    return null;
  }
  return globalThis.window?.location ?? globalThis.location ?? null;
}

export function readModeFromLocation(options = {}) {
  const allowNull = Boolean(options?.allowNull);
  const loc = getLocationObject();
  if (!loc) {
    return allowNull ? null : "adventure";
  }
  if (typeof loc.hash === "string" && loc.hash.length > 1) {
    const rawHash = loc.hash.replace(/^#/, "");
    if (!rawHash.startsWith("wiki/") && !rawHash.startsWith("create/")) {
      const hashParams = new URLSearchParams(rawHash);
      const hashMode = hashParams.get("mode");
      if (hashMode) {
        return normalizeMode(hashMode);
      }
    }
  }
  if (typeof loc.search === "string" && loc.search.length > 1) {
    const searchParams = new URLSearchParams(loc.search);
    const queryMode = searchParams.get("mode");
    if (queryMode) {
      return normalizeMode(queryMode);
    }
  }
  return allowNull ? null : "adventure";
}

function safeHashParams(rawHash) {
  const clean = typeof rawHash === "string" ? rawHash.replace(/^#/, "") : "";
  if (!clean || clean.startsWith("wiki/") || clean.startsWith("create/")) {
    return new URLSearchParams();
  }
  return new URLSearchParams(clean);
}

export function writeModeToLocation(mode, options = {}) {
  const loc = getLocationObject();
  if (!loc) {
    return false;
  }
  const { push = false, stateObj = undefined, wikiSlug = undefined } = options;
  const normalized = normalizeMode(mode);
  const hashParams = safeHashParams(loc.hash);
  hashParams.set("mode", normalized);
  if (normalized !== "browse" || wikiSlug === "") {
    hashParams.delete("wiki");
  } else if (typeof wikiSlug === "string" && wikiSlug.trim()) {
    hashParams.set("wiki", wikiSlug.trim());
  }
  const nextHash = `#${hashParams.toString()}`;

  const historyObj = globalThis.window?.history;
  if (historyObj) {
    try {
      const base = `${loc.pathname || ""}${loc.search || ""}`;
      const nextState = stateObj !== undefined ? stateObj : (historyObj.state ?? null);
      if (push && typeof historyObj.pushState === "function") {
        historyObj.pushState(nextState, "", `${base}${nextHash}`);
        return true;
      }
      if (typeof historyObj.replaceState === "function") {
        historyObj.replaceState(nextState, "", `${base}${nextHash}`);
        return true;
      }
    } catch {
      // Fall through to hash assignment.
    }
  }
  try {
    loc.hash = nextHash;
    return true;
  } catch {
    return false;
  }
}

export function readWikiSlugFromLocation() {
  const loc = getLocationObject();
  if (!loc) {
    return "";
  }
  if (typeof loc.hash === "string" && loc.hash.length > 1) {
    const rawHash = loc.hash.replace(/^#/, "");
    if (rawHash.startsWith("wiki/")) {
      const rawSlug = rawHash.slice("wiki/".length);
      try {
        return decodeURIComponent(rawSlug).trim();
      } catch {
        return "";
      }
    }
    const hashParams = safeHashParams(rawHash);
    const w = hashParams.get("wiki");
    if (w && w.trim()) {
      return w.trim();
    }
  }
  if (typeof loc.search === "string" && loc.search.length > 1) {
    const searchParams = new URLSearchParams(loc.search);
    const w = searchParams.get("wiki");
    if (w && w.trim()) {
      return w.trim();
    }
  }
  return "";
}

export function writeWikiLocation(slug, options = {}) {
  const loc = getLocationObject();
  if (!loc) {
    return false;
  }
  const { push = true, worldId = null, stateObj = null } = options;
  const hashParams = safeHashParams(loc.hash);
  if (worldId && !hashParams.has("world")) {
    hashParams.set("world", String(worldId));
  }
  hashParams.set("mode", "browse");
  const cleanSlug = typeof slug === "string" ? slug.trim() : "";
  if (cleanSlug) {
    hashParams.set("wiki", cleanSlug);
  } else {
    hashParams.delete("wiki");
  }
  const nextHash = `#${hashParams.toString()}`;
  const base = `${loc.pathname || ""}${loc.search || ""}`;
  const nextUrl = `${base}${nextHash}`;
  const historyObj = globalThis.window?.history;
  if (historyObj) {
    try {
      if (push && typeof historyObj.pushState === "function") {
        historyObj.pushState(stateObj, "", nextUrl);
        return true;
      }
      if (!push && typeof historyObj.replaceState === "function") {
        historyObj.replaceState(stateObj, "", nextUrl);
        return true;
      }
    } catch {
      // Fall through to hash assignment.
    }
  }
  try {
    loc.hash = nextHash;
    return true;
  } catch {
    return false;
  }
}

export function isSafeHttpUrl(url) {
  if (typeof url !== "string") {
    return false;
  }
  const trimmed = url.trim();
  return /^https?:\/\/\S+$/i.test(trimmed);
}

export function isSafeMailto(email) {
  if (typeof email !== "string") {
    return false;
  }
  const trimmed = email.trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

export function getPropType(propDef) {
  return String(propDef?.type || "text").toLowerCase();
}

export function formatRuleSexpr(val) {
  if (val === null || val === undefined || val === false) {
    return "always";
  }
  if (typeof val === "string") {
    return val;
  }
  if (Array.isArray(val)) {
    return `(${val.map(formatRuleSexpr).join(" ")})`;
  }
  if (typeof val === "object") {
    return JSON.stringify(val);
  }
  return String(val);
}

const BASE_ABSTRACT_KINDS = new Set(["thing", "person", "scenery", "content", "map"]);

function effectSetsAuthenticatedTrue(effect) {
  if (!Array.isArray(effect) || effect.length === 0) {
    return false;
  }
  if (
    effect[0] === "set-flag" &&
    effect[1] === "authenticated" &&
    effect[2] === true
  ) {
    return true;
  }
  return effect.some((item) => Array.isArray(item) && effectSetsAuthenticatedTrue(item));
}

export function getPreferredCreateKinds(scene, blueprint) {
  const rawCreateKinds =
    Array.isArray(blueprint?.createKinds) && blueprint.createKinds.length > 0
      ? blueprint.createKinds
      : Array.isArray(scene?.createKinds) && scene.createKinds.length > 0
        ? scene.createKinds
        : null;

  if (rawCreateKinds) {
    const normalized = rawCreateKinds
      .filter((k) => {
        const kindName = String(k?.kind || k?.name || "").trim();
        return kindName && kindName !== "map" && k?.parent !== "map";
      })
      .map((k) => {
        const kindName = String(k.kind || k.name).trim();
        return {
          ...k,
          kind: kindName,
          name: String(k.name || kindName).trim(),
          properties: Array.isArray(k.properties) ? k.properties : [],
        };
      });
    if (normalized.length > 0) {
      return normalized;
    }
  }

  const models =
    Array.isArray(blueprint?.models) && blueprint.models.length > 0
      ? blueprint.models
      : Object.values(scene?.kinds || {});
  const concrete = models
    .filter(
      (m) =>
        m?.name &&
        !BASE_ABSTRACT_KINDS.has(m.name) &&
        m.parent !== "map",
    )
    .map((m) => ({
      ...m,
      kind: m.kind || m.name,
      name: m.name,
      properties: Array.isArray(m.properties) ? m.properties : [],
    }));
  if (concrete.length > 0) {
    return concrete;
  }
  return models
    .filter((m) => m?.name && m.name !== "map" && m.parent !== "map")
    .map((m) => ({
      ...m,
      kind: m.kind || m.name,
      name: m.name,
      properties: Array.isArray(m.properties) ? m.properties : [],
    }));
}

export function findAuthUnlockThing(scene, blueprint = null, unlockHint = null) {
  const all = Array.isArray(scene?.allThings) ? scene.allThings : [];
  const hint = unlockHint || scene?.unlockHint || null;
  if (hint && typeof hint === "object" && typeof hint.thingId === "string" && hint.thingId.trim()) {
    const matched = all.find((t) => t?.id === hint.thingId.trim());
    if (matched) {
      return { ...matched, unlockVerb: hint.verb || "use" };
    }
    return {
      id: hint.thingId.trim(),
      name: hint.name || hint.thingId.trim(),
      roomId: null,
      unlockVerb: hint.verb || "use",
    };
  }

  const rules = Array.isArray(blueprint?.rules) ? blueprint.rules : [];
  const unlockRules = rules.filter((r) => effectSetsAuthenticatedTrue(r?.effect));
  for (const rule of unlockRules) {
    const ts = rule?.targetSpec;
    let match = null;
    if (typeof ts === "string" && ts.trim()) {
      match = all.find((t) => t?.id === ts.trim()) || null;
    } else if (Array.isArray(ts) && ts.length >= 2) {
      if (ts[0] === "id" && typeof ts[1] === "string") {
        match = all.find((t) => t?.id === ts[1]) || null;
      } else if (ts[0] === "kind" && typeof ts[1] === "string") {
        const kindName = ts[1];
        const invThings = Array.isArray(scene?.inventory) ? scene.inventory : [];
        const roomThings = Array.isArray(scene?.things) ? scene.things : [];
        match =
          invThings.find((t) => t?.kind === kindName) ||
          roomThings.find((t) => t?.kind === kindName) ||
          all.find((t) => t?.kind === kindName) ||
          null;
      }
    }
    if (match) {
      return { ...match, unlockVerb: rule.verb || "use" };
    }
  }

  const keyItem = all.find((t) => t?.kind === "keyitem") || null;
  return keyItem ? { ...keyItem, unlockVerb: "use" } : null;
}

export function resolveCreateVerbForKind(worldIdOrKind, kindNameOrBlueprint, maybeBlueprint = null) {
  const isThreeArg =
    maybeBlueprint !== null && maybeBlueprint !== undefined
      ? true
      : typeof kindNameOrBlueprint === "string";
  const kindName = isThreeArg ? kindNameOrBlueprint : worldIdOrKind;
  const blueprint = isThreeArg ? maybeBlueprint : kindNameOrBlueprint;
  const cleanKind = typeof kindName === "string" ? kindName.trim().toLowerCase() : "";
  if (!cleanKind) {
    return "create";
  }

  const createKinds = Array.isArray(blueprint?.createKinds) ? blueprint.createKinds : [];
  const ckMatch = createKinds.find(
    (k) =>
      String(k?.kind || "").trim().toLowerCase() === cleanKind ||
      String(k?.name || "").trim().toLowerCase() === cleanKind,
  );
  if (typeof ckMatch?.primaryVerb === "string" && ckMatch.primaryVerb.trim()) {
    return ckMatch.primaryVerb.trim();
  }

  const matchesTargetSpec = (ts) =>
    (Array.isArray(ts) &&
      (ts[0] === "kind" || ts[0] === "id") &&
      String(ts[1] || "").trim().toLowerCase() === cleanKind) ||
    (typeof ts === "string" && ts.trim().toLowerCase() === cleanKind);

  const rules = Array.isArray(blueprint?.rules) ? blueprint.rules : [];
  const hasOrder = rules.some(
    (r) => r?.verb === "order" && matchesTargetSpec(r.targetSpec),
  );
  const hasCreate = rules.some(
    (r) => r?.verb === "create" && matchesTargetSpec(r.targetSpec),
  );
  if (hasOrder && !hasCreate) {
    return "order";
  }
  return "create";
}

export function defaultTargetRoomForKind(kindName, scene, blueprint = null) {
  const createKinds = Array.isArray(blueprint?.createKinds)
    ? blueprint.createKinds
    : Array.isArray(scene?.createKinds)
      ? scene.createKinds
      : [];
  const ckMatch = createKinds.find(
    (k) => k?.kind === kindName || k?.name === kindName,
  );
  if (typeof ckMatch?.defaultRoomId === "string" && ckMatch.defaultRoomId.trim()) {
    return ckMatch.defaultRoomId.trim();
  }
  const allThings = Array.isArray(scene?.allThings) ? scene.allThings : [];
  const sample = allThings.find((t) => t?.kind === kindName && t.roomId);
  if (sample?.roomId) {
    return sample.roomId;
  }
  return scene?.room?.id || null;
}

export function getRoomRouteMap(sitemap, scene) {
  const map = new Map();
  const rooms = Array.isArray(sitemap?.rooms) ? sitemap.rooms : [];
  for (const r of rooms) {
    map.set(r.id, { name: r.name || r.id, route: r.route || "/" });
  }
  if (scene?.room?.id && !map.has(scene.room.id)) {
    map.set(scene.room.id, {
      name: scene.room.name || scene.room.id,
      route: scene.room.route || "/",
    });
  }
  return map;
}

export function slugifyText(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function buildPropFieldInput(doc, idPrefix, propDef, initialValue) {
  const pName = String(propDef.name);
  const pType = getPropType(propDef);
  const isRequired = Boolean(propDef?.required);
  const isUnique = Boolean(propDef?.unique);
  const fieldId = `${idPrefix}-${pName}`;

  const wrapper = doc.createElement("div");
  wrapper.className = pType === "boolean" ? "field-checkbox" : "field-group";

  const qualifiers = [pType];
  if (isRequired) qualifiers.push("required");
  if (isUnique) qualifiers.push("unique");

  const label = doc.createElement("label");
  label.htmlFor = fieldId;
  label.textContent = `${pName} (${qualifiers.join(", ")})`;

  let input;
  if (pType === "boolean") {
    input = doc.createElement("input");
    input.id = fieldId;
    input.type = "checkbox";
    input.checked = Boolean(initialValue);
    wrapper.append(input, label);
  } else if (pType === "number") {
    input = doc.createElement("input");
    input.id = fieldId;
    input.type = "number";
    input.step = "any";
    input.value =
      initialValue !== undefined && initialValue !== null ? String(initialValue) : "0";
    wrapper.append(label, input);
  } else if (pType === "markdown" || pName === "body" || pName === "summary") {
    input = doc.createElement("textarea");
    input.id = fieldId;
    input.rows = pType === "markdown" ? 4 : 3;
    input.value =
      initialValue !== undefined && initialValue !== null ? String(initialValue) : "";
    wrapper.append(label, input);
  } else {
    input = doc.createElement("input");
    input.id = fieldId;
    input.type =
      pType === "email"
        ? "email"
        : pType === "url"
          ? "url"
          : pType === "date"
            ? "date"
            : "text";
    if (pType === "slug") {
      input.pattern = "[a-z0-9]+(-[a-z0-9]+)*";
      input.placeholder = "lowercase-hyphen-slug";
    }
    input.value =
      initialValue !== undefined && initialValue !== null ? String(initialValue) : "";
    wrapper.append(label, input);
  }

  if (isRequired && pType !== "boolean") {
    input.required = true;
  }

  input.name = pName;
  input.dataset.propName = pName;
  input.dataset.propType = pType;
  return { wrapper, input };
}

export async function unlockAuthWithHint(app, unlockHint = null) {
  if (!app || typeof app.runAction !== "function") {
    return { ok: false, status: 500, messages: ["App transport unavailable."] };
  }
  const scene = app.getScene?.() || {};
  const blueprint = app.getBlueprint?.() || null;
  const authItem = findAuthUnlockThing(scene, blueprint, unlockHint);
  if (!authItem) {
    return { ok: false, status: 404, messages: ["No unlock item configured for this world."] };
  }
  const prevRoomId = scene?.room?.id || null;
  const roomThings = Array.isArray(scene?.things) ? scene.things : [];
  const inventory = Array.isArray(scene?.inventory) ? scene.inventory : [];
  const visibleOrCarried =
    roomThings.some((t) => t?.id === authItem.id) ||
    inventory.some((t) => t?.id === authItem.id);

  if (!visibleOrCarried && authItem.roomId && authItem.roomId !== prevRoomId && typeof app.travelTo === "function") {
    const travelRes = await app.travelTo(authItem.roomId);
    if (!travelRes?.ok) {
      return travelRes;
    }
  }

  const verb = authItem.unlockVerb || "use";
  const res = await app.runAction(
    verb,
    authItem.id,
    null,
    {},
    `${verb.toUpperCase()} ${authItem.name || authItem.id}`,
  );

  const afterRoomId = res?.scene?.room?.id || app.getScene?.()?.room?.id || null;
  if (res?.ok && prevRoomId && afterRoomId && prevRoomId !== afterRoomId && typeof app.travelTo === "function") {
    await app.travelTo(prevRoomId).catch(() => null);
  }
  return { ok: Boolean(res?.ok), res, scene: app.getScene?.() || res?.scene || scene, authItem };
}

export function installDialogLightDismiss(dialogEl) {
  if (!dialogEl || typeof dialogEl.addEventListener !== "function") {
    return;
  }
  const hasNativeClosedBy =
    typeof globalThis.HTMLDialogElement === "function" &&
    "closedBy" in globalThis.HTMLDialogElement.prototype;
  if (hasNativeClosedBy) {
    return;
  }
  const outside = (e) => {
    if (typeof dialogEl.getBoundingClientRect !== "function") return false;
    const r = dialogEl.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  dialogEl.addEventListener("pointerdown", (e) => {
    pressedOutside = outside(e);
  });
  dialogEl.addEventListener("pointerup", (e) => {
    if (pressedOutside && outside(e) && dialogEl.open && typeof dialogEl.close === "function") {
      dialogEl.close("backdrop");
    }
    pressedOutside = false;
  });
}

export function readPropInputs(inputs) {
  const payload = {};
  for (const input of inputs) {
    const pName = input.dataset.propName;
    const pType = input.dataset.propType;
    if (!pName) continue;
    if (pType === "boolean") {
      payload[pName] = Boolean(input.checked);
    } else if (pType === "number") {
      const n = Number(input.value);
      if (!Number.isFinite(n)) {
        return { error: `Property '${pName}' requires a valid number.` };
      }
      payload[pName] = n;
    } else {
      payload[pName] = String(input.value ?? "");
    }
  }
  return { payload };
}
