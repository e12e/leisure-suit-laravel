import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { COSEALG, isoBase64URL } from "@simplewebauthn/server/helpers";
import {
  listWorlds,
  compileLsl,
  initCustomWorld,
  initWorld,
  getScene,
  getVocabulary,
  getSitemap,
  searchWorld,
  runCommand,
  runAction,
  getBlueprint,
  exportState,
  importState,
  setSessionContext,
} from "../../../../dist/js-entry.js";
import { handleMainMcpRequest, handleSiteMcpRequest } from "./mcp.js";

const RP_NAME = "Leisure Suit Laravel";
const SUPPORTED_ALGORITHMS = [COSEALG.ES256, COSEALG.EdDSA, COSEALG.RS256];
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const SESSION_TTL_SECONDS = 604800;
const SESSION_COOKIE_NAME = "lsl_session";
const HANDLE_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,48}$/;

const WORLD_DEFAULTS = {
  "leftys-bar": {
    title: "Lefty's CRUD Bar",
    currentRoom: "back-alley",
  },
  "blog-wiki": {
    title: "LSL Blog & Wiki",
    currentRoom: "editorial-desk",
  },
  "tiny-linkedin": {
    title: "Tiny LinkedIn",
    currentRoom: "networking-lobby",
  },
  "oregon-trail": {
    title: "The Oregon Trail (1848)",
    currentRoom: "independence-outpost",
  },
  "where-is-larry": {
    title: "Where in the World Is Larry?",
    currentRoom: "detective-hq",
  },
  custom: {
    title: "Custom #lang lsl World",
    currentRoom: "lobby",
  },
};

function jsonResponse(payload, status = 200, headers = {}) {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Content-Type", "application/json; charset=utf-8");
  responseHeaders.set("Cache-Control", "no-store");
  return new Response(JSON.stringify(payload), {
    status,
    headers: responseHeaders,
  });
}

function htmlResponse(html, status = 200, headers = {}) {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Content-Type", "text/html; charset=utf-8");
  responseHeaders.set("X-Content-Type-Options", "nosniff");
  responseHeaders.set("Referrer-Policy", "same-origin");
  return new Response(html, {
    status,
    headers: responseHeaders,
  });
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const FORBIDDEN_PROP_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function copySafeProperties(target, source) {
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    return target;
  }
  for (const [k, v] of Object.entries(source)) {
    if (!FORBIDDEN_PROP_KEYS.has(k)) {
      target[k] = v;
    }
  }
  return target;
}

function parsePublishedFlag(rawValue, fallbackValue) {
  if (rawValue === undefined) {
    return { ok: true, value: fallbackValue };
  }
  if (typeof rawValue === "boolean") {
    return { ok: true, value: rawValue ? 1 : 0 };
  }
  if (rawValue === 0 || rawValue === 1) {
    return { ok: true, value: rawValue };
  }
  return { ok: false, value: fallbackValue };
}

async function readJsonBody(request, { optional = false } = {}) {
  const raw = await request.text();
  if (!raw.trim()) {
    return optional ? {} : null;
  }
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function getRpContext(request, env) {
  const url = new URL(request.url);
  const rpID = String(env?.WEBAUTHN_RP_ID || url.hostname).trim();
  const expectedOrigin = String(env?.WEBAUTHN_ORIGIN || url.origin).replace(/\/+$/, "");
  return { url, rpID, expectedOrigin };
}

function buildSessionCookie(token, maxAgeSeconds = SESSION_TTL_SECONDS) {
  return `${SESSION_COOKIE_NAME}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`;
}

function readCookie(request, name) {
  const rawCookie = request.headers.get("cookie");
  if (!rawCookie) {
    return null;
  }
  const parts = rawCookie.split(";");
  for (const part of parts) {
    const idx = part.indexOf("=");
    if (idx <= 0) {
      continue;
    }
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return part.slice(idx + 1).trim();
    }
  }
  return null;
}

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function parseTransports(raw) {
  if (Array.isArray(raw)) {
    return raw.filter((item) => typeof item === "string");
  }
  if (typeof raw !== "string" || !raw.trim()) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function extractChallengeFromResponse(response) {
  try {
    const clientDataB64 = response?.response?.clientDataJSON;
    if (typeof clientDataB64 !== "string" || !clientDataB64) {
      return null;
    }
    const decoded = isoBase64URL.toUTF8String(clientDataB64);
    const parsed = JSON.parse(decoded);
    return typeof parsed?.challenge === "string" && parsed.challenge ? parsed.challenge : null;
  } catch {
    return null;
  }
}

async function createSession(env, userId) {
  const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
  const token = isoBase64URL.fromBuffer(tokenBytes);
  const tokenHash = await sha256Hex(token);
  const sessionId = crypto.randomUUID();
  const expiresAt = Date.now() + SESSION_TTL_SECONDS * 1000;

  await env.DB.prepare(
    "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)",
  )
    .bind(sessionId, userId, tokenHash, expiresAt)
    .run();

  return { token, expiresAt };
}

async function getSessionUser(request, env) {
  const token = readCookie(request, SESSION_COOKIE_NAME);
  if (!token) {
    return null;
  }
  const tokenHash = await sha256Hex(token);
  const now = Date.now();
  const row = await env.DB.prepare(
    "SELECT u.id, u.handle, u.display_name, u.passkey_user_id, s.id AS session_id FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?",
  )
    .bind(tokenHash, now)
    .first();
  return row || null;
}

async function consumeChallenge(env, { challengeId, clientChallenge, ceremony }) {
  const now = Date.now();
  if (typeof challengeId === "string" && challengeId.trim()) {
    const row = await env.DB.prepare(
      "UPDATE auth_challenges SET consumed_at = ? WHERE id = ? AND ceremony = ? AND consumed_at IS NULL AND expires_at > ? RETURNING *",
    )
      .bind(now, challengeId.trim(), ceremony, now)
      .first();
    return row || null;
  }
  if (typeof clientChallenge === "string" && clientChallenge.trim()) {
    const row = await env.DB.prepare(
      "UPDATE auth_challenges SET consumed_at = ? WHERE challenge = ? AND ceremony = ? AND consumed_at IS NULL AND expires_at > ? RETURNING *",
    )
      .bind(now, clientChallenge.trim(), ceremony, now)
      .first();
    return row || null;
  }
  return null;
}

async function consumeChallengeBestEffort(env, { challengeId, clientChallenge, ceremony }) {
  const now = Date.now();
  if (typeof challengeId === "string" && challengeId.trim()) {
    await env.DB.prepare(
      "UPDATE auth_challenges SET consumed_at = ? WHERE id = ? AND ceremony = ? AND consumed_at IS NULL",
    )
      .bind(now, challengeId.trim(), ceremony)
      .run();
    return;
  }
  if (typeof clientChallenge === "string" && clientChallenge.trim()) {
    await env.DB.prepare(
      "UPDATE auth_challenges SET consumed_at = ? WHERE challenge = ? AND ceremony = ? AND consumed_at IS NULL",
    )
      .bind(now, clientChallenge.trim(), ceremony)
      .run();
  }
}

function normalizeWorldTemplate(raw) {
  const value = typeof raw === "string" && raw.trim() ? raw.trim() : "leftys-bar";
  return Object.hasOwn(WORLD_DEFAULTS, value) ? value : null;
}

function defaultStateForWorld(worldTemplate) {
  const defaults = WORLD_DEFAULTS[worldTemplate] || WORLD_DEFAULTS["leftys-bar"];
  return {
    worldId: worldTemplate,
    currentRoom: defaults.currentRoom,
    things: [],
    relations: {},
    flags: {},
    nextId: 1,
    log: [],
  };
}

function parseStatePayload(rawState, worldTemplate) {
  if (rawState === undefined || rawState === null) {
    return defaultStateForWorld(worldTemplate);
  }
  let parsed = rawState;
  if (typeof rawState === "string") {
    try {
      parsed = JSON.parse(rawState);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const defaults = WORLD_DEFAULTS[worldTemplate] || WORLD_DEFAULTS["leftys-bar"];
  const normalized = {
    worldId: typeof parsed.worldId === "string" && parsed.worldId.trim() ? parsed.worldId.trim() : worldTemplate,
    currentRoom:
      typeof parsed.currentRoom === "string" && parsed.currentRoom.trim()
        ? parsed.currentRoom.trim()
        : defaults.currentRoom,
    things: Array.isArray(parsed.things) ? parsed.things : [],
    relations:
      parsed.relations && typeof parsed.relations === "object" && !Array.isArray(parsed.relations)
        ? parsed.relations
        : {},
    flags:
      parsed.flags && typeof parsed.flags === "object" && !Array.isArray(parsed.flags)
        ? parsed.flags
        : {},
    nextId: Number.isInteger(parsed.nextId) && parsed.nextId > 0 ? parsed.nextId : 1,
    log: Array.isArray(parsed.log) ? parsed.log : [],
    ...(typeof parsed.lslSource === "string" && parsed.lslSource.trim()
      ? { lslSource: parsed.lslSource }
      : {}),
  };
  return normalized;
}

function stripTransientSessionFlags(exported) {
  if (!exported || typeof exported !== "object") {
    return exported;
  }
  const cloned = { ...exported };
  if (cloned.flags && typeof cloned.flags === "object") {
    const cleanFlags = { ...cloned.flags };
    delete cleanFlags["session-user-id"];
    delete cleanFlags["session-handle"];
    cloned.flags = cleanFlags;
  }
  return cloned;
}

async function getSiteSpecSource(env, siteId) {
  try {
    const specRow = await env.DB.prepare("SELECT lsl_source FROM site_specs WHERE site_id = ?")
      .bind(siteId)
      .first();
    return typeof specRow?.lsl_source === "string" && specRow.lsl_source.trim()
      ? specRow.lsl_source
      : null;
  } catch {
    return null;
  }
}

async function upsertSiteSpecSource(env, siteId, lslSource) {
  await env.DB.prepare(
    "INSERT INTO site_specs (site_id, lsl_source, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(site_id) DO UPDATE SET lsl_source = excluded.lsl_source, updated_at = datetime('now')",
  )
    .bind(siteId, lslSource)
    .run();
}

async function hydrateSiteState(env, siteRow, userContext = null, lslOverride = null) {
  const worldTemplate = siteRow.world_template || "leftys-bar";
  const parsedState = parseStatePayload(siteRow.state_json, worldTemplate);
  const specSource =
    (typeof lslOverride === "string" && lslOverride.trim() ? lslOverride : null) ||
    (await getSiteSpecSource(env, siteRow.id)) ||
    (typeof parsedState?.lslSource === "string" && parsedState.lslSource.trim()
      ? parsedState.lslSource
      : null);

  if (!specSource && worldTemplate === "custom") {
    return {
      isCompiled: false,
      lslSource: null,
      state: parsedState || defaultStateForWorld("custom"),
      scene: null,
      sitemap: null,
      blueprint: null,
      wrapped: null,
    };
  }

  let wrapped = null;
  if (specSource) {
    const targetWid = worldTemplate === "custom" ? "custom" : worldTemplate;
    if (parsedState && typeof parsedState.currentRoom === "string" && parsedState.currentRoom) {
      try {
        wrapped = importState({ ...parsedState, lslSource: specSource, worldId: targetWid }, targetWid);
      } catch {
        wrapped = initCustomWorld(specSource, targetWid);
      }
    } else {
      wrapped = initCustomWorld(specSource, targetWid);
    }
  } else {
    wrapped = initWorld(worldTemplate);
    if (parsedState && typeof parsedState.currentRoom === "string") {
      try {
        wrapped = importState({ ...parsedState, worldId: worldTemplate }, worldTemplate);
      } catch {
        // Fallback to initial template state
      }
    }
  }

  if (userContext && userContext.id) {
    wrapped = setSessionContext(
      wrapped,
      String(userContext.id),
      String(userContext.handle || ""),
      true,
    );
  }

  return {
    isCompiled: Boolean(specSource),
    lslSource: specSource,
    wrapped,
    state: stripTransientSessionFlags(exportState(wrapped)),
    scene: getScene(wrapped),
    sitemap: getSitemap(wrapped),
    blueprint: getBlueprint(wrapped),
  };
}

function applyStructuredAction(state, { verb, direct, indirect, payload }) {
  const cleanVerb = String(verb || "").trim().toLowerCase();
  const body = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
  const nextState = structuredClone(state);
  if (!Array.isArray(nextState.things)) {
    nextState.things = [];
  }
  if (!Array.isArray(nextState.log)) {
    nextState.log = [];
  }
  if (!Number.isInteger(nextState.nextId) || nextState.nextId < 1) {
    nextState.nextId = nextState.things.length + 1;
  }

  const messages = [];
  const diffs = [];

  if (cleanVerb === "travel" || cleanVerb === "go") {
    const dest = String(direct || body.roomId || body.room || "").trim();
    if (!dest) {
      return { ok: false, status: 400, error: "Destination room is required for travel/go." };
    }
    nextState.currentRoom = dest;
    const msg = `Moved to ${dest}.`;
    messages.push(msg);
    diffs.push({ type: "move", roomId: dest });
  } else if (cleanVerb === "create") {
    const rawKind = String(body.kind || direct || "thing").trim() || "thing";
    const rawName = String(body.name || body.title || direct || `Entry ${nextState.nextId}`).trim();
    const id =
      typeof body.id === "string" && body.id.trim()
        ? body.id.trim()
        : `${rawKind.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${nextState.nextId}`;
    nextState.nextId += 1;

    const reserved = new Set([
      "id",
      "kind",
      "name",
      "roomId",
      "ownerId",
      "description",
      "portable",
      "properties",
    ]);
    const properties = {};
    for (const [k, v] of Object.entries(body)) {
      if (!reserved.has(k) && !FORBIDDEN_PROP_KEYS.has(k)) {
        properties[k] = v;
      }
    }
    if (body.properties && typeof body.properties === "object" && !Array.isArray(body.properties)) {
      copySafeProperties(properties, body.properties);
    }

    const record = {
      id,
      kind: rawKind,
      name: rawName,
      roomId:
        body.roomId !== undefined
          ? body.roomId
          : typeof indirect === "string" && indirect.trim()
            ? indirect.trim()
            : nextState.currentRoom,
      ownerId: body.ownerId !== undefined ? body.ownerId : false,
      properties,
      description: typeof body.description === "string" ? body.description : "",
      portable: typeof body.portable === "boolean" ? body.portable : false,
    };
    nextState.things.push(record);
    messages.push(`Created ${rawKind} "${rawName}" (${id}).`);
    diffs.push({ type: "create", id, kind: rawKind });
  } else if (cleanVerb === "update") {
    const targetKey = String(direct || body.id || "").trim();
    if (!targetKey) {
      return { ok: false, status: 400, error: "Target id or name is required for update." };
    }
    const idx = nextState.things.findIndex(
      (item) =>
        item &&
        (item.id === targetKey ||
          (typeof item.name === "string" && item.name.toLowerCase() === targetKey.toLowerCase())),
    );
    if (idx === -1) {
      return { ok: false, status: 404, error: `Target '${targetKey}' not found in site state.` };
    }
    const current = nextState.things[idx];
    const updated = {
      ...current,
      properties: copySafeProperties({}, current.properties),
    };
    if (typeof body.name === "string" && body.name.trim()) {
      updated.name = body.name.trim();
    }
    if (typeof body.description === "string") {
      updated.description = body.description;
    }
    if (body.roomId !== undefined) {
      updated.roomId = body.roomId;
    }
    if (body.ownerId !== undefined) {
      updated.ownerId = body.ownerId;
    }
    if (typeof body.portable === "boolean") {
      updated.portable = body.portable;
    }
    if (body.properties && typeof body.properties === "object" && !Array.isArray(body.properties)) {
      copySafeProperties(updated.properties, body.properties);
    }
    const reserved = new Set([
      "id",
      "kind",
      "name",
      "roomId",
      "ownerId",
      "description",
      "portable",
      "properties",
    ]);
    for (const [k, v] of Object.entries(body)) {
      if (!reserved.has(k) && !FORBIDDEN_PROP_KEYS.has(k)) {
        updated.properties[k] = v;
      }
    }
    nextState.things[idx] = updated;
    messages.push(`Updated ${updated.id}.`);
    diffs.push({ type: "update", id: updated.id });
  } else if (cleanVerb === "delete") {
    const targetKey = String(direct || body.id || "").trim();
    if (!targetKey) {
      return { ok: false, status: 400, error: "Target id or name is required for delete." };
    }
    const idx = nextState.things.findIndex(
      (item) =>
        item &&
        (item.id === targetKey ||
          (typeof item.name === "string" && item.name.toLowerCase() === targetKey.toLowerCase())),
    );
    if (idx === -1) {
      return { ok: false, status: 404, error: `Target '${targetKey}' not found in site state.` };
    }
    const [removed] = nextState.things.splice(idx, 1);
    messages.push(`Deleted ${removed.id}.`);
    diffs.push({ type: "delete", id: removed.id });
  } else if (cleanVerb === "take" || cleanVerb === "drop") {
    const targetKey = String(direct || body.id || "").trim();
    const item = nextState.things.find(
      (entry) =>
        entry &&
        (entry.id === targetKey ||
          (typeof entry.name === "string" && entry.name.toLowerCase() === targetKey.toLowerCase())),
    );
    if (!item) {
      return { ok: false, status: 404, error: `Target '${targetKey}' not found in site state.` };
    }
    if (cleanVerb === "take") {
      item.ownerId = "player";
      item.roomId = false;
      messages.push(`Taken ${item.name || item.id}.`);
    } else {
      item.ownerId = false;
      item.roomId = nextState.currentRoom;
      messages.push(`Dropped ${item.name || item.id}.`);
    }
    diffs.push({ type: cleanVerb, id: item.id });
  } else if (cleanVerb === "look" || cleanVerb === "examine" || !cleanVerb) {
    messages.push(`Room ${nextState.currentRoom} (${nextState.things.length} records).`);
  } else {
    return { ok: false, status: 400, error: `Unsupported site action verb '${cleanVerb}'.` };
  }

  for (const msg of messages) {
    nextState.log.push(msg);
  }
  if (nextState.log.length > 50) {
    nextState.log = nextState.log.slice(-50);
  }

  return { ok: true, state: nextState, messages, diffs };
}

function formatSiteRow(row, includeState = false) {
  const base = {
    id: row.id,
    ownerUserId: row.owner_user_id,
    slug: row.slug,
    title: row.title,
    worldTemplate: row.world_template,
    published: Boolean(row.published),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (includeState) {
    let parsedState = null;
    try {
      parsedState = JSON.parse(row.state_json);
    } catch {
      parsedState = null;
    }
    base.state = parsedState;
  }
  return base;
}

function renderPublicSiteHtml({
  handle,
  displayName,
  slug,
  title,
  worldTemplate,
  state,
  updatedAt,
  hasTrailingSlash = false,
  sitemap = null,
  blueprint = null,
}) {
  const things = Array.isArray(state?.things) ? state.things : [];
  const log = Array.isArray(state?.log) ? state.log : [];
  const rooms = Array.isArray(sitemap?.rooms) ? sitemap.rooms : [];
  const rootPrefix = hasTrailingSlash ? "../../../" : "../../";
  const playHref = `${rootPrefix}?world=${encodeURIComponent(worldTemplate)}#world=${encodeURIComponent(worldTemplate)}`;
  const jsonHref = `?format=json`;
  const mcpHref = `/u/${encodeURIComponent(handle)}/${encodeURIComponent(slug)}/mcp`;
  const introText = blueprint?.intro ? `<p class="meta">${escapeHtml(blueprint.intro)}</p>` : "";
  const roomsHtml = rooms.length
    ? `<section aria-labelledby="site-rooms-heading"><h2 id="site-rooms-heading">Routes &amp; Rooms (${rooms.length})</h2><ul>${rooms
        .map(
          (rm) =>
            `<li><code>${escapeHtml(rm.route || "/")}</code> — <strong>${escapeHtml(
              rm.name || rm.id,
            )}</strong>${rm.description ? `: ${escapeHtml(rm.description)}` : ""}</li>`,
        )
        .join("")}</ul></section>`
    : "";

  const cardsHtml = things.length
    ? things
        .map((item) => {
          const props =
            item?.properties && typeof item.properties === "object"
              ? Object.entries(item.properties)
                  .map(
                    ([k, v]) =>
                      `<li><strong>${escapeHtml(k)}:</strong> ${escapeHtml(
                        typeof v === "object" ? JSON.stringify(v) : v,
                      )}</li>`,
                  )
                  .join("")
              : "";
          return `<article class="card">
  <h3>${escapeHtml(item?.name || item?.id || "Record")}</h3>
  <p class="meta">Kind: <code>${escapeHtml(item?.kind || "thing")}</code> | Room: <code>${escapeHtml(
            item?.roomId || "inventory",
          )}</code></p>
  ${item?.description ? `<p>${escapeHtml(item.description)}</p>` : ""}
  ${props ? `<ul>${props}</ul>` : ""}
</article>`;
        })
        .join("\n")
    : `<p class="empty">No records published in this site yet.</p>`;

  const logHtml = log.length
    ? `<section aria-labelledby="site-log-heading"><h2 id="site-log-heading">Activity Log</h2><ul>${log
        .slice(-10)
        .map((entry) => `<li>${escapeHtml(entry)}</li>`)
        .join("")}</ul></section>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} — @${escapeHtml(handle)}</title>
  <link rel="mcp" href="${escapeHtml(mcpHref)}" />
  <style>
    :root { color-scheme: dark; font-family: system-ui, -apple-system, sans-serif; }
    body { margin: 0; padding: 1.5rem 1rem 3rem; background: #121018; color: #f2ece4; line-height: 1.5; }
    main, header, footer { max-width: 56rem; margin: 0 auto; }
    header { border-bottom: 1px solid #3c3148; padding-bottom: 1rem; margin-bottom: 1.5rem; }
    footer { border-top: 1px solid #3c3148; margin-top: 2rem; padding-top: 1rem; color: #cbbba8; font-size: 0.88rem; }
    .meta { color: #cbbba8; font-size: 0.92rem; }
    .actions, .audio-bar { display: flex; gap: 0.65rem; flex-wrap: wrap; align-items: center; margin-top: 0.75rem; }
    .audio-bar { background: #1a1622; border: 1px solid #3c3148; border-radius: 0.45rem; padding: 0.55rem 0.75rem; margin-bottom: 1rem; }
    .audio-bar button, .audio-bar select { background: #262033; color: #f2ece4; border: 1px solid #594b69; border-radius: 0.35rem; padding: 0.45rem 0.7rem; font: inherit; min-height: 44px; cursor: pointer; }
    .audio-bar button:focus-visible, .audio-bar select:focus-visible, a:focus-visible { outline: 2px solid #f6b24d; outline-offset: 2px; }
    a { color: #f6b24d; }
    .grid { display: grid; gap: 1rem; grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr)); }
    .card { background: #1c1824; border: 1px solid #3c3148; border-radius: 0.5rem; padding: 1rem; }
    code { background: #262033; padding: 0.1rem 0.35rem; border-radius: 0.25rem; }
    .skip-link { position: absolute; left: -9999px; }
    .skip-link:focus { position: static; display: inline-block; margin-bottom: 0.75rem; background: #f6b24d; color: #121018; padding: 0.35rem 0.7rem; border-radius: 0.3rem; font-weight: 700; }
    .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  </style>
</head>
<body>
  <a href="#site-main" class="skip-link">Skip to main content</a>
  <div class="audio-bar" role="region" aria-label="Accessible audio and voice navigation">
    <button type="button" id="pub-read-btn" accesskey="r">Read Page Aloud (Alt+R)</button>
    <button type="button" id="pub-stop-btn">Stop</button>
    <button type="button" id="pub-describe-btn" accesskey="d">Describe Page (Alt+D)</button>
    <label for="pub-rate-select">Rate</label>
    <select id="pub-rate-select" aria-label="Speech speed">
      <option value="0.85">0.85x</option>
      <option value="1" selected>1.0x</option>
      <option value="1.25">1.25x</option>
      <option value="1.5">1.5x</option>
    </select>
    <button type="button" id="pub-voice-btn" accesskey="v">Voice Command (Alt+V)</button>
    <span id="pub-audio-status" class="meta" role="status" aria-live="polite">Audio ready</span>
  </div>
  <header>
    <p class="meta">@${escapeHtml(handle)} (${escapeHtml(displayName)}) &middot; /u/${escapeHtml(handle)}/${escapeHtml(slug)}</p>
    <h1>${escapeHtml(title)}</h1>
    ${introText}
    <p class="meta">Template: <code>${escapeHtml(worldTemplate)}</code> &middot; Current Room: <code>${escapeHtml(
      state?.currentRoom || "",
    )}</code> &middot; Updated: ${escapeHtml(updatedAt)}</p>
    <nav class="actions" aria-label="Site actions and machine endpoints">
      <a href="${escapeHtml(playHref)}">Open World in Adventure Sandbox</a>
      <a href="${escapeHtml(jsonHref)}">View JSON Snapshot</a>
      <a href="${escapeHtml(mcpHref)}">MCP Endpoint</a>
    </nav>
  </header>
  <main id="site-main" tabindex="-1">
    ${roomsHtml}
    <section aria-labelledby="site-records-heading">
      <h2 id="site-records-heading">Published Records (${things.length})</h2>
      <div class="grid" id="pub-records-grid">
        ${cardsHtml}
      </div>
    </section>
    ${logHtml}
  </main>
  <footer>
    <p>Published via Leisure Suit Laravel Edge &middot; MCP JSON-RPC 2.0: <code>${escapeHtml(mcpHref)}</code></p>
  </footer>
  <script>
  (() => {
    const statusEl = document.getElementById("pub-audio-status");
    const rateEl = document.getElementById("pub-rate-select");
    const readBtn = document.getElementById("pub-read-btn");
    const stopBtn = document.getElementById("pub-stop-btn");
    const describeBtn = document.getElementById("pub-describe-btn");
    const voiceBtn = document.getElementById("pub-voice-btn");
    const synth = typeof window !== "undefined" && "speechSynthesis" in window ? window.speechSynthesis : null;
    const Rec = typeof window !== "undefined" ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;
    const savedRate = typeof localStorage !== "undefined" ? localStorage.getItem("lsl_speech_rate") : null;
    if (savedRate && rateEl) rateEl.value = savedRate;
    rateEl?.addEventListener("change", () => {
      try { localStorage.setItem("lsl_speech_rate", rateEl.value); } catch {}
    });
    function speak(text) {
      if (!synth || typeof SpeechSynthesisUtterance === "undefined") {
        if (statusEl) statusEl.textContent = text;
        return;
      }
      synth.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.rate = Number(rateEl?.value || 1) || 1;
      if (statusEl) statusEl.textContent = "Speaking...";
      u.onend = () => { if (statusEl) statusEl.textContent = "Audio ready"; };
      synth.speak(u);
    }
    function buildSummary() {
      const h1 = document.querySelector("h1")?.textContent || "Published site";
      const cards = Array.from(document.querySelectorAll("#pub-records-grid article.card h3")).map((el) => el.textContent);
      return h1 + ". " + cards.length + " published records" + (cards.length ? ": " + cards.join(", ") : ".");
    }
    readBtn?.addEventListener("click", () => {
      const mainText = document.getElementById("site-main")?.innerText || buildSummary();
      speak(mainText.slice(0, 4000));
    });
    stopBtn?.addEventListener("click", () => {
      synth?.cancel();
      if (statusEl) statusEl.textContent = "Speech stopped";
    });
    describeBtn?.addEventListener("click", () => speak(buildSummary()));
    voiceBtn?.addEventListener("click", () => {
      if (!Rec) {
        if (statusEl) statusEl.textContent = "Web Speech recognition is not available in this browser.";
        return;
      }
      const r = new Rec();
      r.lang = "en-US";
      if (statusEl) statusEl.textContent = "Listening...";
      r.onresult = (ev) => {
        const cmd = String(ev.results?.[0]?.[0]?.transcript || "").trim().toLowerCase();
        if (cmd.includes("stop")) { synth?.cancel(); return; }
        if (cmd.includes("describe") || cmd.includes("summary")) { speak(buildSummary()); return; }
        if (cmd.includes("read")) { speak(document.getElementById("site-main")?.innerText || buildSummary()); return; }
        const matches = Array.from(document.querySelectorAll("#pub-records-grid article.card")).filter((c) => c.innerText.toLowerCase().includes(cmd));
        speak(matches.length ? "Found " + matches.length + " matching records: " + matches.map((m) => m.querySelector("h3")?.textContent).join(", ") : "No records matching " + cmd);
      };
      r.onerror = (ev) => { if (statusEl) statusEl.textContent = "Voice error: " + (ev?.error || "unknown"); };
      try { r.start(); } catch { if (statusEl) statusEl.textContent = "Could not start voice input."; }
    });
    window.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") { synth?.cancel(); return; }
      if (ev.altKey && ev.key.toLowerCase() === "d") { ev.preventDefault(); describeBtn?.click(); }
      if (ev.altKey && ev.key.toLowerCase() === "r") { ev.preventDefault(); readBtn?.click(); }
    });
  })();
  </script>
</body>
</html>`;
}

async function handleRegisterOptions(request, env) {
  const body = await readJsonBody(request);
  if (!body) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }
  const handle = String(body.handle ?? "").trim().toLowerCase();
  if (!HANDLE_RE.test(handle)) {
    return jsonResponse(
      {
        ok: false,
        status: 400,
        error: "Invalid handle. Use 2-32 lowercase letters, digits, '-' or '_', starting with alphanumeric.",
      },
      400,
    );
  }
  const rawDisplay = typeof body.displayName === "string" ? body.displayName.trim() : "";
  if (rawDisplay.length > 64) {
    return jsonResponse({ ok: false, status: 400, error: "displayName exceeds 64 characters." }, 400);
  }
  const displayName = rawDisplay || handle;

  const sessionUser = await getSessionUser(request, env);
  const existingUser = await env.DB.prepare(
    "SELECT id, handle, display_name, passkey_user_id FROM users WHERE handle = ?",
  )
    .bind(handle)
    .first();

  let excludeCredentials = [];
  if (existingUser) {
    if (!sessionUser || sessionUser.id !== existingUser.id) {
      return jsonResponse({ ok: false, status: 409, error: "Handle is already registered." }, 409);
    }
    const credsResult = await env.DB.prepare(
      "SELECT id, transports FROM passkey_credentials WHERE user_id = ?",
    )
      .bind(existingUser.id)
      .all();
    const creds = credsResult?.results || [];
    excludeCredentials = creds.map((row) => ({
      id: row.id,
      transports: parseTransports(row.transports),
    }));
  }

  const userIDBytes = existingUser
    ? isoBase64URL.toBuffer(existingUser.passkey_user_id)
    : crypto.getRandomValues(new Uint8Array(32));
  const passkeyUserId = existingUser
    ? existingUser.passkey_user_id
    : isoBase64URL.fromBuffer(userIDBytes);

  const { rpID } = getRpContext(request, env);
  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID,
    userName: handle,
    userDisplayName: displayName,
    userID: userIDBytes,
    attestationType: "none",
    excludeCredentials,
    authenticatorSelection: {
      residentKey: "required",
      requireResidentKey: true,
      userVerification: "preferred",
    },
    supportedAlgorithmIDs: SUPPORTED_ALGORITHMS,
  });

  const challengeId = crypto.randomUUID();
  const expiresAt = Date.now() + CHALLENGE_TTL_MS;
  await env.DB.prepare(
    "INSERT INTO auth_challenges (id, challenge, ceremony, user_id, handle, display_name, passkey_user_id, expected_uv, expires_at) VALUES (?, ?, 'registration', ?, ?, ?, ?, 'preferred', ?)",
  )
    .bind(
      challengeId,
      options.challenge,
      existingUser ? existingUser.id : null,
      handle,
      displayName,
      passkeyUserId,
      expiresAt,
    )
    .run();

  return jsonResponse({
    ok: true,
    status: 200,
    rpId: rpID,
    challengeId,
    options,
  });
}

async function handleRegisterVerify(request, env) {
  const body = await readJsonBody(request);
  if (!body || !body.response || typeof body.response !== "object") {
    return jsonResponse({ ok: false, status: 400, error: "Missing WebAuthn registration response." }, 400);
  }

  const clientChallenge = extractChallengeFromResponse(body.response);
  const ch = await consumeChallenge(env, {
    challengeId: body.challengeId,
    clientChallenge,
    ceremony: "registration",
  });
  if (!ch) {
    return jsonResponse(
      { ok: false, status: 400, error: "Invalid, expired, or already used registration challenge." },
      400,
    );
  }

  if (ch.user_id) {
    const sessionUser = await getSessionUser(request, env);
    if (!sessionUser) {
      return jsonResponse(
        { ok: false, status: 401, error: "Authentication required to add a passkey." },
        401,
      );
    }
    if (sessionUser.id !== ch.user_id) {
      return jsonResponse(
        { ok: false, status: 403, error: "Forbidden: registration challenge belongs to another user." },
        403,
      );
    }
  }

  const { rpID, expectedOrigin } = getRpContext(request, env);
  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response: body.response,
      expectedChallenge: ch.challenge,
      expectedOrigin,
      expectedRPID: rpID,
      requireUserPresence: true,
      requireUserVerification: ch.expected_uv === "required",
      supportedAlgorithmIDs: SUPPORTED_ALGORITHMS,
    });
  } catch (err) {
    return jsonResponse(
      { ok: false, status: 400, error: err?.message || "Passkey registration verification failed." },
      400,
    );
  }

  if (!verification?.verified || !verification.registrationInfo) {
    return jsonResponse({ ok: false, status: 400, error: "Passkey registration could not be verified." }, 400);
  }

  const regInfo = verification.registrationInfo;
  const existingCred = await env.DB.prepare("SELECT id FROM passkey_credentials WHERE id = ?")
    .bind(regInfo.credential.id)
    .first();
  if (existingCred) {
    return jsonResponse({ ok: false, status: 409, error: "Credential ID is already registered." }, 409);
  }

  const existingUser = await env.DB.prepare(
    "SELECT id, handle, display_name, passkey_user_id FROM users WHERE handle = ?",
  )
    .bind(ch.handle)
    .first();

  const transports = parseTransports(
    regInfo.credential.transports || body.response?.response?.transports || [],
  );
  const credentialPublicKey = new Uint8Array(regInfo.credential.publicKey);
  const deviceType = regInfo.credentialDeviceType || "singleDevice";
  const backedUp = regInfo.credentialBackedUp ? 1 : 0;
  const aaguid = regInfo.aaguid || "00000000-0000-0000-0000-000000000000";
  const transportsJson = JSON.stringify(transports);
  const counter = Number(regInfo.credential.counter || 0);

  let userId;
  let displayName;

  if (!ch.user_id) {
    if (existingUser) {
      return jsonResponse({ ok: false, status: 409, error: "Handle is already registered." }, 409);
    }
    userId = crypto.randomUUID();
    displayName = ch.display_name || ch.handle;
    try {
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO users (id, handle, display_name, passkey_user_id) VALUES (?, ?, ?, ?)",
        ).bind(userId, ch.handle, displayName, ch.passkey_user_id),
        env.DB.prepare(
          "INSERT INTO passkey_credentials (id, user_id, passkey_user_id, credential_public_key, credential_device_type, credential_backed_up, aaguid, transports, counter) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        ).bind(
          regInfo.credential.id,
          userId,
          ch.passkey_user_id,
          credentialPublicKey,
          deviceType,
          backedUp,
          aaguid,
          transportsJson,
          counter,
        ),
      ]);
    } catch (err) {
      const msg = String(err?.message || "");
      if (/unique|constraint/i.test(msg)) {
        return jsonResponse(
          { ok: false, status: 409, error: "Handle or credential is already registered." },
          409,
        );
      }
      throw err;
    }
  } else {
    if (
      !existingUser ||
      existingUser.id !== ch.user_id ||
      existingUser.passkey_user_id !== ch.passkey_user_id
    ) {
      return jsonResponse(
        { ok: false, status: 403, error: "Forbidden: registration challenge account mismatch." },
        403,
      );
    }
    userId = existingUser.id;
    displayName = existingUser.display_name;
    try {
      await env.DB.prepare(
        "INSERT INTO passkey_credentials (id, user_id, passkey_user_id, credential_public_key, credential_device_type, credential_backed_up, aaguid, transports, counter) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
        .bind(
          regInfo.credential.id,
          existingUser.id,
          existingUser.passkey_user_id,
          credentialPublicKey,
          deviceType,
          backedUp,
          aaguid,
          transportsJson,
          counter,
        )
        .run();
    } catch (err) {
      const msg = String(err?.message || "");
      if (/unique|constraint/i.test(msg)) {
        return jsonResponse({ ok: false, status: 409, error: "Credential ID is already registered." }, 409);
      }
      throw err;
    }
  }

  const session = await createSession(env, userId);
  return jsonResponse(
    {
      ok: true,
      status: 200,
      verified: true,
      user: {
        id: userId,
        handle: ch.handle,
        displayName,
      },
      credentialId: regInfo.credential.id,
    },
    200,
    { "Set-Cookie": buildSessionCookie(session.token) },
  );
}

async function handleLoginOptions(request, env) {
  const body = await readJsonBody(request, { optional: true });
  if (body === null) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }

  const { rpID } = getRpContext(request, env);
  const options = await generateAuthenticationOptions({
    rpID,
    allowCredentials: [],
    userVerification: "preferred",
  });

  const challengeId = crypto.randomUUID();
  const expiresAt = Date.now() + CHALLENGE_TTL_MS;
  await env.DB.prepare(
    "INSERT INTO auth_challenges (id, challenge, ceremony, expected_uv, expires_at) VALUES (?, ?, 'authentication', 'preferred', ?)",
  )
    .bind(challengeId, options.challenge, expiresAt)
    .run();

  return jsonResponse({
    ok: true,
    status: 200,
    rpId: rpID,
    challengeId,
    options,
  });
}

async function handleLoginVerify(request, env) {
  const body = await readJsonBody(request);
  if (!body || !body.response || typeof body.response !== "object") {
    return jsonResponse({ ok: false, status: 400, error: "Missing WebAuthn authentication response." }, 400);
  }

  const credentialId = typeof body.response.id === "string" ? body.response.id.trim() : "";
  if (!credentialId) {
    return jsonResponse({ ok: false, status: 400, error: "Missing credential id in response." }, 400);
  }

  const clientChallenge = extractChallengeFromResponse(body.response);
  const credRow = await env.DB.prepare(
    "SELECT c.id, c.user_id, c.passkey_user_id, c.credential_public_key, c.transports, c.counter, u.handle, u.display_name FROM passkey_credentials c JOIN users u ON u.id = c.user_id WHERE c.id = ?",
  )
    .bind(credentialId)
    .first();

  if (!credRow) {
    await consumeChallengeBestEffort(env, {
      challengeId: body.challengeId,
      clientChallenge,
      ceremony: "authentication",
    });
    return jsonResponse(
      {
        ok: false,
        status: 404,
        code: "UNKNOWN_CREDENTIAL",
        error: "Unknown passkey credential.",
      },
      404,
    );
  }

  const ch = await consumeChallenge(env, {
    challengeId: body.challengeId,
    clientChallenge,
    ceremony: "authentication",
  });
  if (!ch) {
    return jsonResponse(
      { ok: false, status: 400, error: "Invalid, expired, or already used authentication challenge." },
      400,
    );
  }

  const { rpID, expectedOrigin } = getRpContext(request, env);
  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: body.response,
      expectedChallenge: ch.challenge,
      expectedOrigin,
      expectedRPID: rpID,
      requireUserVerification: ch.expected_uv === "required",
      credential: {
        id: credRow.id,
        publicKey: new Uint8Array(credRow.credential_public_key),
        counter: Number(credRow.counter),
        transports: parseTransports(credRow.transports),
      },
    });
  } catch (err) {
    return jsonResponse(
      { ok: false, status: 400, error: err?.message || "Passkey assertion verification failed." },
      400,
    );
  }

  if (!verification?.verified || !verification.authenticationInfo) {
    return jsonResponse({ ok: false, status: 400, error: "Passkey assertion could not be verified." }, 400);
  }

  const newCounter = Number(verification.authenticationInfo.newCounter ?? credRow.counter);
  await env.DB.prepare(
    "UPDATE passkey_credentials SET counter = ?, last_used_at = datetime('now') WHERE id = ?",
  )
    .bind(newCounter, credRow.id)
    .run();

  const session = await createSession(env, credRow.user_id);
  return jsonResponse(
    {
      ok: true,
      status: 200,
      verified: true,
      user: {
        id: credRow.user_id,
        handle: credRow.handle,
        displayName: credRow.display_name,
      },
      credentialId: credRow.id,
    },
    200,
    { "Set-Cookie": buildSessionCookie(session.token) },
  );
}

async function handleLogout(request, env) {
  const token = readCookie(request, SESSION_COOKIE_NAME);
  if (token) {
    const tokenHash = await sha256Hex(token);
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
  }
  return jsonResponse(
    { ok: true, status: 200, authenticated: false, user: null },
    200,
    { "Set-Cookie": buildSessionCookie("", 0) },
  );
}

async function handleMe(request, env) {
  const user = await getSessionUser(request, env);
  return jsonResponse({
    ok: true,
    status: 200,
    authenticated: Boolean(user),
    user: user
      ? {
          id: user.id,
          handle: user.handle,
          displayName: user.display_name,
        }
      : null,
  });
}

async function handleListSites(request, env) {
  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  const result = await env.DB.prepare(
    "SELECT id, owner_user_id, slug, title, world_template, published, created_at, updated_at FROM sites WHERE owner_user_id = ? ORDER BY updated_at DESC, created_at DESC",
  )
    .bind(user.id)
    .all();
  return jsonResponse({
    ok: true,
    status: 200,
    sites: (result?.results || []).map((row) => formatSiteRow(row, false)),
  });
}

async function handleCreateSite(request, env) {
  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }

  const body = await readJsonBody(request);
  if (!body) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }

  const slug = String(body.slug ?? "").trim().toLowerCase();
  if (!SLUG_RE.test(slug)) {
    return jsonResponse(
      {
        ok: false,
        status: 400,
        error: "Invalid slug. Use 2-49 lowercase letters, digits, or '-', starting with alphanumeric.",
      },
      400,
    );
  }

  const worldTemplate = normalizeWorldTemplate(body.world_template ?? body.worldTemplate);
  if (!worldTemplate) {
    return jsonResponse(
      {
        ok: false,
        status: 400,
        error:
          "Unsupported world_template. Expected 'leftys-bar', 'blog-wiki', 'tiny-linkedin', 'oregon-trail', 'where-is-larry', or 'custom'.",
      },
      400,
    );
  }

  const rawLslSource = body.lsl_source ?? body.lslSource;
  const hasLslSource = typeof rawLslSource === "string" && rawLslSource.trim().length > 0;
  let compiledSpecResult = null;
  if (rawLslSource !== undefined && typeof rawLslSource !== "string") {
    return jsonResponse({ ok: false, status: 400, error: "lsl_source must be a string." }, 400);
  }
  if (worldTemplate === "custom" && !hasLslSource) {
    return jsonResponse(
      { ok: false, status: 400, error: "Custom sites require a non-empty lsl_source." },
      400,
    );
  }
  if (hasLslSource) {
    compiledSpecResult = compileLsl(rawLslSource);
    if (!compiledSpecResult?.ok) {
      const errs = Array.isArray(compiledSpecResult?.errors) ? compiledSpecResult.errors : [];
      const firstMsg = errs[0]
        ? `Line ${errs[0].line}:${errs[0].column} ${errs[0].message}`
        : "Invalid #lang lsl source.";
      return jsonResponse(
        { ok: false, status: 422, error: firstMsg, errors: errs },
        422,
      );
    }
  }

  let parsedState;
  const hasExplicitState = body.state_json !== undefined || body.state !== undefined;
  if (hasExplicitState) {
    parsedState = parseStatePayload(body.state_json ?? body.state, worldTemplate);
    if (!parsedState) {
      return jsonResponse({ ok: false, status: 400, error: "state_json must be a valid JSON object." }, 400);
    }
    if (hasLslSource && !parsedState.lslSource) {
      parsedState.lslSource = rawLslSource;
    }
  } else if (hasLslSource) {
    const initWrapped = initCustomWorld(rawLslSource, worldTemplate);
    parsedState = stripTransientSessionFlags(exportState(initWrapped));
  } else {
    parsedState = defaultStateForWorld(worldTemplate);
  }

  const defaultTitle =
    compiledSpecResult?.blueprint?.title || WORLD_DEFAULTS[worldTemplate]?.title || slug;
  const title =
    typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 120) : defaultTitle;
  const parsedPublished = parsePublishedFlag(body.published, 0);
  if (!parsedPublished.ok) {
    return jsonResponse(
      { ok: false, status: 400, error: "published must be a boolean (or 0/1)." },
      400,
    );
  }
  const published = parsedPublished.value;

  const existing = await env.DB.prepare(
    "SELECT id FROM sites WHERE owner_user_id = ? AND slug = ?",
  )
    .bind(user.id, slug)
    .first();
  if (existing) {
    return jsonResponse({ ok: false, status: 409, error: "Site slug already exists for user." }, 409);
  }

  const siteId = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO sites (id, owner_user_id, slug, title, world_template, state_json, published) VALUES (?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(siteId, user.id, slug, title, worldTemplate, JSON.stringify(parsedState), published)
    .run();

  if (hasLslSource) {
    await upsertSiteSpecSource(env, siteId, rawLslSource);
  }

  const created = await env.DB.prepare("SELECT * FROM sites WHERE id = ?").bind(siteId).first();
  const formatted = formatSiteRow(created, true);
  if (hasLslSource) {
    formatted.lslSource = rawLslSource;
  }
  return jsonResponse(
    {
      ok: true,
      status: 201,
      site: formatted,
    },
    201,
  );
}

async function findOwnedSiteOrError(env, user, slug) {
  if (!SLUG_RE.test(slug)) {
    return { errorResponse: jsonResponse({ ok: false, status: 400, error: "Invalid site slug." }, 400) };
  }
  const owned = await env.DB.prepare(
    "SELECT * FROM sites WHERE owner_user_id = ? AND slug = ?",
  )
    .bind(user.id, slug)
    .first();
  if (owned) {
    return { site: owned };
  }
  const other = await env.DB.prepare("SELECT id FROM sites WHERE slug = ? LIMIT 1")
    .bind(slug)
    .first();
  if (other) {
    return {
      errorResponse: jsonResponse(
        { ok: false, status: 403, error: "Forbidden: site is owned by another user." },
        403,
      ),
    };
  }
  return { errorResponse: jsonResponse({ ok: false, status: 404, error: "Site not found." }, 404) };
}

async function handleGetSite(request, env, slug) {
  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  const lookup = await findOwnedSiteOrError(env, user, slug);
  if (lookup.errorResponse) {
    return lookup.errorResponse;
  }
  const formatted = formatSiteRow(lookup.site, true);
  const specSource = await getSiteSpecSource(env, lookup.site.id);
  if (specSource) {
    formatted.lslSource = specSource;
  }
  return jsonResponse({
    ok: true,
    status: 200,
    site: formatted,
  });
}

async function handleSiteAction(request, env, slug) {
  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  const lookup = await findOwnedSiteOrError(env, user, slug);
  if (lookup.errorResponse) {
    return lookup.errorResponse;
  }

  const body = await readJsonBody(request);
  if (!body) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }

  const siteRow = lookup.site;
  let nextWorldTemplate = siteRow.world_template;
  if (body.world_template !== undefined || body.worldTemplate !== undefined) {
    const candidate = normalizeWorldTemplate(body.world_template ?? body.worldTemplate);
    if (!candidate) {
      return jsonResponse({ ok: false, status: 400, error: "Unsupported world_template." }, 400);
    }
    nextWorldTemplate = candidate;
  }

  let nextTitle = siteRow.title;
  if (typeof body.title === "string" && body.title.trim()) {
    nextTitle = body.title.trim().slice(0, 120);
  }

  const parsedPublished = parsePublishedFlag(body.published, Number(siteRow.published) ? 1 : 0);
  if (!parsedPublished.ok) {
    return jsonResponse(
      { ok: false, status: 400, error: "published must be a boolean (or 0/1)." },
      400,
    );
  }
  const nextPublished = parsedPublished.value;

  const rawNewLsl = body.lsl_source ?? body.lslSource;
  let newLslSource = null;
  if (rawNewLsl !== undefined) {
    if (typeof rawNewLsl !== "string" || !rawNewLsl.trim()) {
      return jsonResponse({ ok: false, status: 400, error: "lsl_source must be a non-empty string." }, 400);
    }
    const compiled = compileLsl(rawNewLsl);
    if (!compiled?.ok) {
      const errs = Array.isArray(compiled?.errors) ? compiled.errors : [];
      const firstMsg = errs[0]
        ? `Line ${errs[0].line}:${errs[0].column} ${errs[0].message}`
        : "Invalid #lang lsl source.";
      return jsonResponse({ ok: false, status: 422, error: firstMsg, errors: errs }, 422);
    }
    newLslSource = rawNewLsl;
  }

  const existingSpecSource = newLslSource || (await getSiteSpecSource(env, siteRow.id));

  let nextState = parseStatePayload(siteRow.state_json, nextWorldTemplate);
  if (!nextState) {
    nextState = defaultStateForWorld(nextWorldTemplate);
  }

  let messages = [];
  let diffs = [];
  let engineScene = null;
  let engineBlueprint = null;

  if (body.state_json !== undefined || body.state !== undefined) {
    const snapshot = parseStatePayload(body.state_json ?? body.state, nextWorldTemplate);
    if (!snapshot) {
      return jsonResponse({ ok: false, status: 400, error: "state_json must be a valid JSON object." }, 400);
    }
    if (newLslSource && !snapshot.lslSource) {
      snapshot.lslSource = newLslSource;
    }
    nextState = snapshot;
    messages = ["Site snapshot saved."];
    diffs = [{ type: "snapshot", slug }];
  } else if (newLslSource && body.command === undefined && body.verb === undefined) {
    const reinit = initCustomWorld(newLslSource, nextWorldTemplate);
    nextState = stripTransientSessionFlags(exportState(reinit));
    engineScene = getScene(reinit);
    engineBlueprint = getBlueprint(reinit);
    if (body.title === undefined && engineBlueprint?.title) {
      nextTitle = engineBlueprint.title.slice(0, 120);
    }
    messages = ["Compiled and saved #lang lsl specification."];
    diffs = [{ type: "spec", slug }];
  } else if (body.command !== undefined || (body.verb !== undefined && (existingSpecSource || nextState?.lslSource))) {
    const effectiveRow = {
      ...siteRow,
      world_template: nextWorldTemplate,
      state_json: JSON.stringify(
        newLslSource && body.command === undefined && body.verb === undefined
          ? nextState
          : nextState,
      ),
    };
    const hydrated = await hydrateSiteState(
      env,
      effectiveRow,
      { id: user.id, handle: user.handle },
      newLslSource || existingSpecSource || null,
    );
    if (!hydrated.wrapped) {
      return jsonResponse(
        { ok: false, status: 400, error: "Unable to initialize world runtime for site action." },
        400,
      );
    }
    const execRes =
      body.command !== undefined
        ? runCommand(hydrated.wrapped, String(body.command))
        : runAction(
            hydrated.wrapped,
            String(body.verb ?? ""),
            body.direct ?? false,
            body.indirect ?? false,
            body.payload && typeof body.payload === "object" ? body.payload : {},
          );
    if (!execRes?.ok) {
      const errStatus = Number(execRes?.status || 422);
      return jsonResponse(
        {
          ok: false,
          status: errStatus,
          error: execRes?.messages?.[0] || "Action refused.",
          messages: execRes?.messages || [],
          diffs: execRes?.diffs || [],
          scene: execRes?.scene || null,
        },
        errStatus,
      );
    }
    nextState = stripTransientSessionFlags(exportState(execRes.state));
    engineScene = execRes.scene || null;
    engineBlueprint = getBlueprint(execRes.state);
    messages = Array.isArray(execRes.messages) ? execRes.messages : [];
    diffs = Array.isArray(execRes.diffs) ? execRes.diffs : [];
  } else if (body.verb !== undefined) {
    const applied = applyStructuredAction(nextState, {
      verb: body.verb,
      direct: body.direct,
      indirect: body.indirect,
      payload: body.payload,
    });
    if (!applied.ok) {
      return jsonResponse({ ok: false, status: applied.status, error: applied.error }, applied.status);
    }
    nextState = applied.state;
    messages = applied.messages;
    diffs = applied.diffs;
  } else if (
    body.title === undefined &&
    body.published === undefined &&
    body.world_template === undefined &&
    body.worldTemplate === undefined &&
    newLslSource === null
  ) {
    return jsonResponse(
      { ok: false, status: 400, error: "Provide state_json/state, lsl_source, command, verb action, or site metadata updates." },
      400,
    );
  }

  if (newLslSource) {
    await upsertSiteSpecSource(env, siteRow.id, newLslSource);
  }

  await env.DB.prepare(
    "UPDATE sites SET title = ?, world_template = ?, state_json = ?, published = ?, updated_at = datetime('now') WHERE id = ? AND owner_user_id = ?",
  )
    .bind(nextTitle, nextWorldTemplate, JSON.stringify(nextState), nextPublished, siteRow.id, user.id)
    .run();

  const updated = await env.DB.prepare("SELECT * FROM sites WHERE id = ?").bind(siteRow.id).first();
  const formattedUpdated = formatSiteRow(updated, true);
  const persistedSpec = newLslSource || existingSpecSource;
  if (persistedSpec) {
    formattedUpdated.lslSource = persistedSpec;
  }
  return jsonResponse({
    ok: true,
    status: 200,
    site: formattedUpdated,
    state: nextState,
    ...(engineScene ? { scene: engineScene } : {}),
    ...(engineBlueprint ? { blueprint: engineBlueprint } : {}),
    messages,
    diffs,
  });
}

async function handlePublicUserSite(request, env, rawHandle, rawSlug) {
  const decodedHandle = safeDecodeURIComponent(rawHandle);
  const decodedSlug = safeDecodeURIComponent(rawSlug);
  if (decodedHandle === null || decodedSlug === null) {
    return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
  }
  const handle = decodedHandle.trim().toLowerCase();
  const slug = decodedSlug.trim().toLowerCase();
  if (!HANDLE_RE.test(handle) || !SLUG_RE.test(slug)) {
    return jsonResponse({ ok: false, status: 404, error: "Published site not found." }, 404);
  }

  const row = await env.DB.prepare(
    "SELECT s.*, u.handle, u.display_name FROM sites s JOIN users u ON u.id = s.owner_user_id WHERE u.handle = ? AND s.slug = ? AND s.published = 1",
  )
    .bind(handle, slug)
    .first();
  if (!row) {
    return jsonResponse({ ok: false, status: 404, error: "Published site not found." }, 404);
  }

  const specSource = await getSiteSpecSource(env, row.id);
  const rawParsedState = parseStatePayload(row.state_json, row.world_template);
  let state = rawParsedState || defaultStateForWorld(row.world_template);
  let sitemap = null;
  let blueprint = null;

  if (specSource || rawParsedState?.lslSource) {
    const hydrated = await hydrateSiteState(env, row, null, specSource);
    if (hydrated?.wrapped) {
      state = hydrated.state;
      sitemap = hydrated.sitemap;
      blueprint = hydrated.blueprint;
    }
  }

  const url = new URL(request.url);
  const accept = (request.headers.get("accept") || "").toLowerCase();
  const wantsJson =
    url.searchParams.get("format") === "json" ||
    (accept.includes("application/json") && !accept.includes("text/html"));

  if (wantsJson) {
    return jsonResponse({
      ok: true,
      status: 200,
      handle: row.handle,
      author: row.display_name,
      slug: row.slug,
      title: row.title,
      worldTemplate: row.world_template,
      state,
      ...(specSource ? { lslSource: specSource } : {}),
      ...(sitemap ? { sitemap } : {}),
      ...(blueprint ? { blueprint } : {}),
      updatedAt: row.updated_at,
    });
  }

  return htmlResponse(
    renderPublicSiteHtml({
      handle: row.handle,
      displayName: row.display_name,
      slug: row.slug,
      title: row.title,
      worldTemplate: row.world_template,
      state,
      updatedAt: row.updated_at,
      hasTrailingSlash: url.pathname.endsWith("/"),
      sitemap,
      blueprint,
    }),
  );
}

async function resolveMcpAuth(request, env) {
  const authHeader = request.headers.get("authorization") || "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (match && match[1]) {
    const rawToken = match[1].trim();
    if (rawToken.startsWith("lsl_mcp_")) {
      const tokenHash = await sha256Hex(rawToken);
      const row = await env.DB.prepare(
        "SELECT t.id AS token_id, t.site_slug, t.scope, u.id, u.handle, u.display_name, u.passkey_user_id FROM mcp_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ? AND t.revoked_at IS NULL",
      )
        .bind(tokenHash)
        .first();
      if (row) {
        await env.DB.prepare("UPDATE mcp_tokens SET last_used_at = datetime('now') WHERE id = ?")
          .bind(row.token_id)
          .run();
        return {
          via: "token",
          tokenId: row.token_id,
          siteSlug: row.site_slug || null,
          scope: row.scope || "read-write",
          user: {
            id: row.id,
            handle: row.handle,
            display_name: row.display_name,
            passkey_user_id: row.passkey_user_id,
          },
        };
      }
      return { via: "invalid-token", user: null, scope: null, siteSlug: null };
    }
  }
  const sessionUser = await getSessionUser(request, env);
  if (sessionUser) {
    return {
      via: "session",
      tokenId: null,
      siteSlug: null,
      scope: "read-write",
      user: sessionUser,
    };
  }
  return { via: "anonymous", tokenId: null, siteSlug: null, scope: null, user: null };
}

async function handleListMcpTokens(request, env) {
  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  const rows = await env.DB.prepare(
    "SELECT id, site_slug, label, scope, revoked_at, created_at, last_used_at FROM mcp_tokens WHERE user_id = ? ORDER BY created_at DESC",
  )
    .bind(user.id)
    .all();
  const tokens = (rows?.results || []).map((r) => ({
    id: r.id,
    siteSlug: r.site_slug || null,
    label: r.label,
    scope: r.scope,
    revoked: Boolean(r.revoked_at),
    revokedAt: r.revoked_at || null,
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at || null,
  }));
  return jsonResponse({ ok: true, status: 200, tokens });
}

async function handleCreateMcpToken(request, env) {
  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  const body = await readJsonBody(request, { optional: true });
  if (body === null) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }
  const label =
    typeof body.label === "string" && body.label.trim()
      ? body.label.trim().slice(0, 64)
      : "MCP Client Token";
  const scope = body.scope === "read" ? "read" : "read-write";
  let siteSlug = null;
  if (typeof body.site_slug === "string" && body.site_slug.trim()) {
    siteSlug = body.site_slug.trim().toLowerCase();
  } else if (typeof body.siteSlug === "string" && body.siteSlug.trim()) {
    siteSlug = body.siteSlug.trim().toLowerCase();
  }
  if (siteSlug && !SLUG_RE.test(siteSlug)) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid site_slug." }, 400);
  }

  const randBytes = crypto.getRandomValues(new Uint8Array(24));
  const rawHex = Array.from(randBytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const plaintextToken = `lsl_mcp_${rawHex}`;
  const tokenHash = await sha256Hex(plaintextToken);
  const id = crypto.randomUUID();

  await env.DB.prepare(
    "INSERT INTO mcp_tokens (id, user_id, site_slug, label, token_hash, scope) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(id, user.id, siteSlug, label, tokenHash, scope)
    .run();

  return jsonResponse(
    {
      ok: true,
      status: 201,
      token: plaintextToken,
      tokenMeta: {
        id,
        siteSlug,
        label,
        scope,
        revoked: false,
      },
    },
    201,
  );
}

async function handleRevokeMcpToken(request, env, tokenId) {
  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  const existing = await env.DB.prepare("SELECT id, user_id FROM mcp_tokens WHERE id = ?")
    .bind(tokenId)
    .first();
  if (!existing) {
    return jsonResponse({ ok: false, status: 404, error: "MCP token not found." }, 404);
  }
  if (existing.user_id !== user.id) {
    return jsonResponse({ ok: false, status: 403, error: "Forbidden: token belongs to another user." }, 403);
  }
  await env.DB.prepare("UPDATE mcp_tokens SET revoked_at = ? WHERE id = ? AND user_id = ?")
    .bind(Math.floor(Date.now() / 1000), tokenId, user.id)
    .run();
  return jsonResponse({ ok: true, status: 200, revoked: true, id: tokenId });
}

const MCP_ENGINE_CTX = {
  listWorlds,
  compileLsl,
  initCustomWorld,
  initWorld,
  getScene,
  getVocabulary,
  getSitemap,
  searchWorld,
  runCommand,
  runAction,
  getBlueprint,
  exportState,
  importState,
  setSessionContext,
  hydrateSiteState,
  upsertSiteSpecSource,
  getSiteSpecSource,
  parseStatePayload,
  defaultStateForWorld,
  stripTransientSessionFlags,
  normalizeWorldTemplate,
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method.toUpperCase();

    if (pathname === "/api/mcp") {
      const authCtx = method === "OPTIONS" ? null : await resolveMcpAuth(request, env);
      return handleMainMcpRequest(request, env, authCtx, MCP_ENGINE_CTX);
    }
    if (pathname === "/api/mcp/tokens" && method === "GET") {
      return handleListMcpTokens(request, env);
    }
    if (pathname === "/api/mcp/tokens" && method === "POST") {
      return handleCreateMcpToken(request, env);
    }
    const mcpTokenMatch = pathname.match(/^\/api\/mcp\/tokens\/([^/]+)$/);
    if (mcpTokenMatch && method === "DELETE") {
      const decodedId = safeDecodeURIComponent(mcpTokenMatch[1]);
      if (decodedId === null) {
        return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      }
      return handleRevokeMcpToken(request, env, decodedId.trim());
    }

    const siteMcpMatch = pathname.match(/^\/u\/([^/]+)\/([^/]+)\/mcp\/?$/);
    if (siteMcpMatch) {
      const decHandle = safeDecodeURIComponent(siteMcpMatch[1]);
      const decSlug = safeDecodeURIComponent(siteMcpMatch[2]);
      if (decHandle === null || decSlug === null) {
        return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      }
      const authCtx = method === "OPTIONS" ? null : await resolveMcpAuth(request, env);
      return handleSiteMcpRequest(request, env, decHandle, decSlug, authCtx, MCP_ENGINE_CTX);
    }

    if (pathname === "/api/auth/register/options" && method === "POST") {
      return handleRegisterOptions(request, env);
    }
    if (pathname === "/api/auth/register/verify" && method === "POST") {
      return handleRegisterVerify(request, env);
    }
    if (pathname === "/api/auth/login/options" && method === "POST") {
      return handleLoginOptions(request, env);
    }
    if (pathname === "/api/auth/login/verify" && method === "POST") {
      return handleLoginVerify(request, env);
    }
    if (pathname === "/api/auth/logout" && method === "POST") {
      return handleLogout(request, env);
    }
    if (pathname === "/api/auth/me" && method === "GET") {
      return handleMe(request, env);
    }
    if (pathname === "/api/sites" && method === "GET") {
      return handleListSites(request, env);
    }
    if (pathname === "/api/sites" && method === "POST") {
      return handleCreateSite(request, env);
    }

    const siteActionMatch = pathname.match(/^\/api\/sites\/([^/]+)\/action$/);
    if (siteActionMatch && method === "PUT") {
      const decodedSlug = safeDecodeURIComponent(siteActionMatch[1]);
      if (decodedSlug === null) {
        return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      }
      return handleSiteAction(request, env, decodedSlug.trim().toLowerCase());
    }

    const siteMatch = pathname.match(/^\/api\/sites\/([^/]+)$/);
    if (siteMatch && method === "GET") {
      const decodedSlug = safeDecodeURIComponent(siteMatch[1]);
      if (decodedSlug === null) {
        return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      }
      return handleGetSite(request, env, decodedSlug.trim().toLowerCase());
    }

    const publicSiteMatch = pathname.match(/^\/u\/([^/]+)\/([^/]+)\/?$/);
    if (publicSiteMatch && method === "GET") {
      return handlePublicUserSite(request, env, publicSiteMatch[1], publicSiteMatch[2]);
    }

    if (pathname.startsWith("/api/") || pathname.startsWith("/u/")) {
      return jsonResponse({ ok: false, status: 404, error: "Route not found." }, 404);
    }

    if (env?.ASSETS && typeof env.ASSETS.fetch === "function") {
      return env.ASSETS.fetch(request);
    }

    return jsonResponse({ ok: false, status: 404, error: "Not found." }, 404);
  },
};
