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

export function readModeFromLocation() {
  const loc = getLocationObject();
  if (!loc) {
    return "adventure";
  }
  if (typeof loc.hash === "string" && loc.hash.length > 1) {
    const hashParams = new URLSearchParams(loc.hash.replace(/^#/, ""));
    const hashMode = hashParams.get("mode");
    if (hashMode) {
      return normalizeMode(hashMode);
    }
  }
  if (typeof loc.search === "string" && loc.search.length > 1) {
    const searchParams = new URLSearchParams(loc.search);
    const queryMode = searchParams.get("mode");
    if (queryMode) {
      return normalizeMode(queryMode);
    }
  }
  return "adventure";
}

export function writeModeToLocation(mode) {
  const loc = getLocationObject();
  if (!loc) {
    return false;
  }
  const normalized = normalizeMode(mode);
  const rawHash = typeof loc.hash === "string" ? loc.hash.replace(/^#/, "") : "";
  const hashParams = new URLSearchParams(rawHash);
  hashParams.set("mode", normalized);
  const nextHash = `#${hashParams.toString()}`;

  const historyObj = globalThis.window?.history;
  if (historyObj && typeof historyObj.replaceState === "function") {
    try {
      const base = `${loc.pathname || ""}${loc.search || ""}`;
      historyObj.replaceState(null, "", `${base}${nextHash}`);
      return true;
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

export function getPreferredCreateKinds(scene, blueprint) {
  const models =
    Array.isArray(blueprint?.models) && blueprint.models.length > 0
      ? blueprint.models
      : Object.values(scene?.kinds || {});
  const concrete = models.filter(
    (m) =>
      m?.name &&
      m.name !== "thing" &&
      m.name !== "person" &&
      m.name !== "scenery" &&
      m.name !== "content",
  );
  return concrete.length > 0 ? concrete : models.filter((m) => m?.name);
}

export function findAuthUnlockThing(scene) {
  const all = Array.isArray(scene?.allThings) ? scene.allThings : [];
  return all.find((t) => t.id === "id-card" || t.id === "author-badge") || null;
}

export function resolveCreateVerbForKind(worldId, kindName, blueprint) {
  const rules = Array.isArray(blueprint?.rules) ? blueprint.rules : [];
  const hasOrder = rules.some(
    (r) => r?.verb === "order" && formatRuleSexpr(r.targetSpec).includes(kindName),
  );
  const hasCreate = rules.some(
    (r) => r?.verb === "create" && formatRuleSexpr(r.targetSpec).includes(kindName),
  );
  if ((hasOrder && !hasCreate) || (worldId === "leftys-bar" && kindName === "drink")) {
    return "order";
  }
  return "create";
}

export function defaultTargetRoomForKind(kindName, scene) {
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

  input.dataset.propName = pName;
  input.dataset.propType = pType;
  return { wrapper, input };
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
