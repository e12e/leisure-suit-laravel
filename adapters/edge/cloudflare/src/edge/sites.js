/**
 * Multi-Tenant Edge Site Storage, Normalized D1 Sync, Optimistic Locking & Action Handlers.
 */

import {
  listWorlds,
  compileLsl,
  initCustomWorld,
  initWorld,
  getScene,
  getSitemap,
  isThingReadable,
  runCommand,
  runAction,
  getBlueprint,
  exportState,
  importState,
  setSessionContext,
} from "../../../../../dist/js-entry.js";
import { assertSameOrigin, ensureTrackBSchema, ensureTrackCSchema, getSessionUser, sha256Hex } from "./auth.js";
import { renderPublicArticleHtml, renderPublicSiteHtml, resolveDefaultSiteMode } from "./render.js";
import { renderSiteRssXml } from "./render-feed.js";
import { worldAllowsAnonymousWrite } from "./render-wiki-design.js";
import {
  FORBIDDEN_PROP_KEYS,
  HANDLE_RE,
  SLUG_RE,
  checkEdgeRateLimit,
  clientIp,
  copySafeProperties,
  htmlResponse,
  jsonResponse,
  parsePublishedFlag,
  readJsonBody,
  safeDecodeURIComponent,
} from "./security.js";

export const DEFAULT_MAX_SITES_PER_USER = 20;
export const MAX_LSL_SOURCE_BYTES = 128 * 1024;
export const MAX_STATE_JSON_BYTES = 512 * 1024;
export const MAX_REVISIONS_PER_RECORD = 50;
export const VALID_VISIBILITIES = new Set(["private", "unlisted", "public"]);
const READ_ONLY_VERBS = new Set(["look", "examine", "travel", "help", "inventory", "search"]);

function positiveSiteLimit(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

const ensuredDbs = new WeakSet();

export function getDefaultWorldTemplate() {
  const worlds = listWorlds();
  return (Array.isArray(worlds) && worlds[0]?.id) || "custom";
}

export function isBundledWorld(worldId) {
  const worlds = listWorlds();
  return Array.isArray(worlds) && worlds.some((w) => w?.id === worldId);
}

export function resolveWorldDefaults(worldTemplate, blueprint = null) {
  if (blueprint && typeof blueprint === "object") {
    return {
      title: blueprint.title || worldTemplate || "Custom #lang lsl World",
      currentRoom: blueprint.initialRoom || blueprint.routes?.[0]?.id || "lobby",
    };
  }
  if (worldTemplate && worldTemplate !== "custom" && isBundledWorld(worldTemplate)) {
    const bp = getBlueprint(worldTemplate);
    if (bp && typeof bp === "object") {
      return {
        title: bp.title || worldTemplate,
        currentRoom: bp.initialRoom || bp.routes?.[0]?.id || "lobby",
      };
    }
  }
  return {
    title:
      worldTemplate && worldTemplate !== "custom"
        ? worldTemplate
        : "Custom #lang lsl World",
    currentRoom: "lobby",
  };
}

export async function ensureNormalizedSchema(db) {
  if (!db || ensuredDbs.has(db)) return;
  try {
    await db.prepare("SELECT version FROM sites LIMIT 1").first();
  } catch {
    try {
      await db.prepare("ALTER TABLE sites ADD COLUMN version INTEGER NOT NULL DEFAULT 1").run();
    } catch {
      // Column already exists or SQLite pragma skipped
    }
  }
  const ddls = [
    `CREATE TABLE IF NOT EXISTS site_records (
      site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      record_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      slug TEXT NOT NULL DEFAULT '',
      room_id TEXT,
      owner_id TEXT,
      description TEXT NOT NULL DEFAULT '',
      portable INTEGER NOT NULL DEFAULT 0,
      properties_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (site_id, record_id)
    )`,
    `CREATE TABLE IF NOT EXISTS site_relations (
      site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      relation_name TEXT NOT NULL,
      from_id TEXT NOT NULL,
      to_id TEXT NOT NULL,
      PRIMARY KEY (site_id, relation_name, from_id, to_id)
    )`,
    `CREATE TABLE IF NOT EXISTS site_revisions (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      record_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      snapshot_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
  ];
  for (const sql of ddls) {
    try {
      await db.prepare(sql).run();
    } catch {
      // Table already exists
    }
  }
  await ensureTrackCSchema(db);
  await ensureTrackBSchema(db);
  ensuredDbs.add(db);
}

export async function computeContentSha256(lslSource = "", stateJson = "{}") {
  return sha256Hex(`${String(lslSource || "")}\n---\n${String(stateJson || "{}")}`);
}

export async function createSiteSnapshot(
  env,
  {
    siteId,
    version = null,
    lslSource = "",
    stateJson = "{}",
    mergedPatchId = null,
    createdByUserId = null,
    updateSitePointer = true,
  },
) {
  await ensureNormalizedSchema(env.DB);
  let targetVersion = Number.isInteger(version) && version > 0 ? version : null;
  if (!targetVersion) {
    const maxRow = await env.DB.prepare(
      "SELECT COALESCE(MAX(version), 0) AS max_ver FROM site_snapshots WHERE site_id = ?",
    )
      .bind(siteId)
      .first();
    targetVersion = Number(maxRow?.max_ver || 0) + 1;
  }
  const cleanLsl = String(lslSource || "");
  const cleanState = typeof stateJson === "string" ? stateJson : JSON.stringify(stateJson || {});
  const contentSha256 = await computeContentSha256(cleanLsl, cleanState);
  const snapId = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO site_snapshots (
      id, site_id, version, lsl_source, state_json, content_sha256, merged_patch_id, created_by_user_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      snapId,
      siteId,
      targetVersion,
      cleanLsl,
      cleanState,
      contentSha256,
      mergedPatchId || null,
      createdByUserId || null,
    )
    .run();

  if (updateSitePointer) {
    await env.DB.prepare(
      "UPDATE sites SET published_revision_id = ?, version = CASE WHEN version < ? THEN ? ELSE version END WHERE id = ?",
    )
      .bind(snapId, targetVersion, targetVersion, siteId)
      .run();
  }

  return {
    id: snapId,
    siteId,
    version: targetVersion,
    lslSource: cleanLsl,
    stateJson: cleanState,
    contentSha256,
    mergedPatchId: mergedPatchId || null,
    createdByUserId: createdByUserId || null,
  };
}

export async function resolveSiteOrCanonicalTarget(env, rawTargetId, user = null) {
  const decoded = safeDecodeURIComponent(String(rawTargetId ?? ""));
  if (decoded === null) {
    return { errorResponse: jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding." }, 400) };
  }
  const cleanId = decoded.trim();
  if (!cleanId) {
    return { errorResponse: jsonResponse({ ok: false, status: 400, error: "Target identifier is required." }, 400) };
  }
  await ensureNormalizedSchema(env.DB);

  const byId = await env.DB.prepare(
    "SELECT s.*, u.handle AS owner_handle, u.display_name AS owner_display_name FROM sites s JOIN users u ON u.id = s.owner_user_id WHERE s.id = ?",
  )
    .bind(cleanId)
    .first();
  if (byId) {
    return { kind: "site", site: byId };
  }

  const lower = cleanId.toLowerCase();
  if (user?.id) {
    const ownedBySlug = await env.DB.prepare(
      "SELECT s.*, u.handle AS owner_handle, u.display_name AS owner_display_name FROM sites s JOIN users u ON u.id = s.owner_user_id WHERE s.owner_user_id = ? AND s.slug = ?",
    )
      .bind(user.id, lower)
      .first();
    if (ownedBySlug) {
      return { kind: "site", site: ownedBySlug };
    }
  }

  if (isBundledWorld(lower)) {
    return { kind: "canonical", worldId: lower };
  }

  const bySlugRows = await env.DB.prepare(
    "SELECT s.*, u.handle AS owner_handle, u.display_name AS owner_display_name FROM sites s JOIN users u ON u.id = s.owner_user_id WHERE s.slug = ? ORDER BY s.updated_at DESC LIMIT 2",
  )
    .bind(lower)
    .all();
  const slugMatches = bySlugRows?.results || [];
  if (slugMatches.length >= 1) {
    return { kind: "site", site: slugMatches[0] };
  }

  return { errorResponse: jsonResponse({ ok: false, status: 404, error: "Site or world not found." }, 404) };
}

export async function syncNormalizedTables(env, siteId, stateObj) {
  if (!env?.DB || !siteId || !stateObj || typeof stateObj !== "object") return;
  await ensureNormalizedSchema(env.DB);
  const stmts = [
    env.DB.prepare("DELETE FROM site_records WHERE site_id = ?").bind(siteId),
    env.DB.prepare("DELETE FROM site_relations WHERE site_id = ?").bind(siteId),
  ];

  const things = Array.isArray(stateObj.things) ? stateObj.things : [];
  for (const t of things) {
    if (!t || !t.id) continue;
    const slugVal = String(t.properties?.slug || "").trim().toLowerCase();
    stmts.push(
      env.DB.prepare(
        "INSERT OR REPLACE INTO site_records (site_id, record_id, kind, name, slug, room_id, owner_id, description, portable, properties_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))",
      ).bind(
        siteId,
        String(t.id),
        String(t.kind || "thing"),
        String(t.name || t.id),
        slugVal,
        t.roomId ? String(t.roomId) : null,
        t.ownerId ? String(t.ownerId) : null,
        String(t.description || ""),
        t.portable ? 1 : 0,
        JSON.stringify(t.properties && typeof t.properties === "object" ? t.properties : {}),
      ),
    );
  }

  const relations =
    stateObj.relations && typeof stateObj.relations === "object" ? stateObj.relations : {};
  for (const [relName, pairs] of Object.entries(relations)) {
    if (!Array.isArray(pairs)) continue;
    for (const pair of pairs) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      stmts.push(
        env.DB.prepare(
          "INSERT OR IGNORE INTO site_relations (site_id, relation_name, from_id, to_id) VALUES (?, ?, ?, ?)",
        ).bind(siteId, String(relName), String(pair[0]), String(pair[1])),
      );
    }
  }

  const revMap = stateObj.revisions && typeof stateObj.revisions === "object" ? stateObj.revisions : {};
  const existingRevRow = await env.DB.prepare(
    "SELECT COUNT(*) AS cnt FROM site_revisions WHERE site_id = ?",
  )
    .bind(siteId)
    .first()
    .catch(() => ({ cnt: 0 }));
  if (Number(existingRevRow?.cnt || 0) === 0) {
    for (const [recId, list] of Object.entries(revMap)) {
      if (!Array.isArray(list)) continue;
      list.forEach((snap, idx) => {
        stmts.push(
          env.DB.prepare(
            "INSERT OR IGNORE INTO site_revisions (id, site_id, record_id, version, snapshot_json) VALUES (?, ?, ?, ?, ?)",
          ).bind(
            `${siteId}:${recId}:${snap?.version || idx + 1}`,
            siteId,
            String(recId),
            Number(snap?.version || idx + 1),
            JSON.stringify(snap),
          ),
        );
      });
    }
  }

  if (typeof env.DB.batch === "function") {
    await env.DB.batch(stmts);
  } else {
    for (const s of stmts) {
      await s.run();
    }
  }
}

export async function recordNormalizedRevision(env, siteId, recordId, snapshot) {
  if (!env?.DB || !siteId || !recordId || !snapshot) return;
  await ensureNormalizedSchema(env.DB);
  const revId = crypto.randomUUID();
  const ver = Number(snapshot.version || Date.now());
  await env.DB.prepare(
    "INSERT INTO site_revisions (id, site_id, record_id, version, snapshot_json) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(revId, siteId, String(recordId), ver, JSON.stringify(snapshot))
    .run();
  await env.DB.prepare(
    `DELETE FROM site_revisions
     WHERE site_id = ? AND record_id = ?
       AND id NOT IN (
         SELECT id FROM site_revisions
         WHERE site_id = ? AND record_id = ?
         ORDER BY version DESC, created_at DESC
         LIMIT ?
       )`,
  )
    .bind(siteId, String(recordId), siteId, String(recordId), MAX_REVISIONS_PER_RECORD)
    .run()
    .catch(() => {});
}

async function ensureLazyNormalizedBackfill(env, siteRow, stateObj) {
  if (!env?.DB || !siteRow?.id || !stateObj) return;
  await ensureNormalizedSchema(env.DB);
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS cnt FROM site_records WHERE site_id = ?",
  )
    .bind(siteRow.id)
    .first()
    .catch(() => null);
  const things = Array.isArray(stateObj.things) ? stateObj.things : [];
  if (row && Number(row.cnt) === 0 && things.length > 0) {
    await syncNormalizedTables(env, siteRow.id, stateObj);
  }
}

export function normalizeWorldTemplate(raw) {
  if (raw === undefined || raw === null) {
    return getDefaultWorldTemplate();
  }
  if (typeof raw !== "string") {
    return null;
  }
  const value = raw.trim();
  if (!value) {
    return getDefaultWorldTemplate();
  }
  const lower = value.toLowerCase();
  if (lower === "custom" || isBundledWorld(lower) || SLUG_RE.test(lower)) {
    return lower;
  }
  return null;
}

export function defaultStateForWorld(worldTemplate, blueprint = null) {
  const resolvedTemplate = worldTemplate || getDefaultWorldTemplate();
  const defaults = resolveWorldDefaults(resolvedTemplate, blueprint);
  return {
    worldId: resolvedTemplate,
    currentRoom: defaults.currentRoom,
    things: [],
    relations: {},
    flags: {},
    revisions: {},
    nextId: 1,
    log: [],
  };
}

const SITE_META_LIMITS = {
  sponsorUrl: 512,
  sitePresentation: 32,
  deploySurface: 16,
  themePreset: 32,
  design: 32,
  brandAccent: 16,
  contactEmail: 254,
  ctaLabel: 80,
  ctaUrl: 512,
  copyrightName: 120,
  heroImageUrl: 512,
  customDomain: 253,
};

function extractSiteMetaFields(source) {
  const out = {};
  if (!source || typeof source !== "object" || Array.isArray(source)) return out;
  for (const [key, maxLen] of Object.entries(SITE_META_LIMITS)) {
    if (typeof source[key] === "string" && source[key].trim()) {
      out[key] = source[key].trim().slice(0, maxLen);
    }
  }
  if (typeof source.allowAnonymousWrite === "boolean") {
    out.allowAnonymousWrite = source.allowAnonymousWrite;
  }
  return out;
}

export function parseStatePayload(rawState, worldTemplate, blueprint = null) {
  if (rawState === undefined || rawState === null) {
    return defaultStateForWorld(worldTemplate, blueprint);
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
  const resolvedTemplate = worldTemplate || getDefaultWorldTemplate();
  const defaults = resolveWorldDefaults(resolvedTemplate, blueprint);
  return {
    worldId: typeof parsed.worldId === "string" && parsed.worldId.trim() ? parsed.worldId.trim() : resolvedTemplate,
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
    revisions:
      parsed.revisions && typeof parsed.revisions === "object" && !Array.isArray(parsed.revisions)
        ? parsed.revisions
        : {},
    nextId: Number.isInteger(parsed.nextId) && parsed.nextId > 0 ? parsed.nextId : 1,
    log: Array.isArray(parsed.log) ? parsed.log : [],
    ...(typeof parsed.lslSource === "string" && parsed.lslSource.trim()
      ? { lslSource: parsed.lslSource }
      : {}),
    ...extractSiteMetaFields(parsed),
  };
}

export function stripTransientSessionFlags(exported) {
  if (!exported || typeof exported !== "object") return exported;
  const cloned = { ...exported };
  if (cloned.flags && typeof cloned.flags === "object") {
    const cleanFlags = { ...cloned.flags };
    delete cleanFlags["session-user-id"];
    delete cleanFlags["session-handle"];
    delete cleanFlags["session-role"];
    delete cleanFlags["session-auth-enforced"];
    cloned.flags = cleanFlags;
  }
  return cloned;
}

export async function getSiteSpecSource(env, siteId) {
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

export async function upsertSiteSpecSource(env, siteId, lslSource) {
  await env.DB.prepare(
    "INSERT INTO site_specs (site_id, lsl_source, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(site_id) DO UPDATE SET lsl_source = excluded.lsl_source, updated_at = datetime('now')",
  )
    .bind(siteId, lslSource)
    .run();
}

export async function hydrateSiteState(env, siteRow, userContext = null, lslOverride = null) {
  const worldTemplate = siteRow.world_template || getDefaultWorldTemplate();
  const parsedState = parseStatePayload(siteRow.state_json, worldTemplate);
  const specSource =
    (typeof lslOverride === "string" && lslOverride.trim() ? lslOverride : null) ||
    (await getSiteSpecSource(env, siteRow.id)) ||
    (typeof parsedState?.lslSource === "string" && parsedState.lslSource.trim()
      ? parsedState.lslSource
      : null);

  if (!specSource && !isBundledWorld(worldTemplate)) {
    return {
      isCompiled: false,
      lslSource: null,
      state: parsedState || defaultStateForWorld(worldTemplate),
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
      String(userContext.role || "owner"),
      true,
    );
  } else {
    wrapped = setSessionContext(wrapped, false, false, false, "guest", true);
  }

  const baseExported = stripTransientSessionFlags(exportState(wrapped));
  const preservedMeta = extractSiteMetaFields(parsedState);
  return {
    isCompiled: Boolean(specSource),
    lslSource: specSource,
    wrapped,
    state: { ...baseExported, ...preservedMeta },
    scene: getScene(wrapped),
    sitemap: getSitemap(wrapped),
    blueprint: getBlueprint(wrapped),
  };
}

function applyStructuredAction(state, { verb, direct, indirect, payload }) {
  const cleanVerb = String(verb || "").trim().toLowerCase();
  const body = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
  const nextState = structuredClone(state);
  if (!Array.isArray(nextState.things)) nextState.things = [];
  if (!Array.isArray(nextState.log)) nextState.log = [];
  if (!nextState.revisions || typeof nextState.revisions !== "object") nextState.revisions = {};
  if (!Number.isInteger(nextState.nextId) || nextState.nextId < 1) {
    nextState.nextId = nextState.things.length + 1;
  }

  const messages = [];
  const diffs = [];

  if (cleanVerb === "travel" || cleanVerb === "go") {
    const dest = String(direct || body.roomId || body.room || "").trim();
    if (!dest) return { ok: false, status: 400, error: "Destination room is required for travel/go." };
    nextState.currentRoom = dest;
    messages.push(`Moved to ${dest}.`);
    diffs.push({ type: "move", roomId: dest });
  } else if (cleanVerb === "create") {
    const rawKind = String(body.kind || direct || "thing").trim() || "thing";
    const rawName = String(body.name || body.title || direct || `Entry ${nextState.nextId}`).trim();
    const id =
      typeof body.id === "string" && body.id.trim()
        ? body.id.trim()
        : `${rawKind.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${nextState.nextId}`;
    nextState.nextId += 1;
    const reserved = new Set(["id", "kind", "name", "roomId", "ownerId", "description", "portable", "properties"]);
    const properties = {};
    for (const [k, v] of Object.entries(body)) {
      if (!reserved.has(k) && !FORBIDDEN_PROP_KEYS.has(k)) properties[k] = v;
    }
    if (body.properties && typeof body.properties === "object" && !Array.isArray(body.properties)) {
      copySafeProperties(properties, body.properties);
    }
    nextState.things.push({
      id,
      kind: rawKind,
      name: rawName,
      roomId: body.roomId !== undefined ? body.roomId : typeof indirect === "string" && indirect.trim() ? indirect.trim() : nextState.currentRoom,
      ownerId: body.ownerId !== undefined ? body.ownerId : false,
      properties,
      description: typeof body.description === "string" ? body.description : "",
      portable: typeof body.portable === "boolean" ? body.portable : false,
    });
    messages.push(`Created ${rawKind} "${rawName}" (${id}).`);
    diffs.push({ type: "create", id, kind: rawKind });
  } else if (cleanVerb === "update") {
    const targetKey = String(direct || body.id || "").trim();
    if (!targetKey) return { ok: false, status: 400, error: "Target id or name is required for update." };
    const idx = nextState.things.findIndex(
      (item) => item && (item.id === targetKey || (typeof item.name === "string" && item.name.toLowerCase() === targetKey.toLowerCase())),
    );
    if (idx === -1) return { ok: false, status: 404, error: `Target '${targetKey}' not found in site state.` };
    const current = nextState.things[idx];
    const existingList = Array.isArray(nextState.revisions[current.id]) ? nextState.revisions[current.id] : [];
    nextState.revisions[current.id] = [
      { version: existingList.length + 1, name: current.name, properties: copySafeProperties({}, current.properties) },
      ...existingList,
    ].slice(0, 20);

    const updated = { ...current, properties: copySafeProperties({}, current.properties) };
    if (typeof body.name === "string" && body.name.trim()) updated.name = body.name.trim();
    if (typeof body.description === "string") updated.description = body.description;
    if (body.roomId !== undefined) updated.roomId = body.roomId;
    if (body.ownerId !== undefined) updated.ownerId = body.ownerId;
    if (typeof body.portable === "boolean") updated.portable = body.portable;
    if (body.properties && typeof body.properties === "object" && !Array.isArray(body.properties)) {
      copySafeProperties(updated.properties, body.properties);
    }
    const reserved = new Set(["id", "kind", "name", "roomId", "ownerId", "description", "portable", "properties"]);
    for (const [k, v] of Object.entries(body)) {
      if (!reserved.has(k) && !FORBIDDEN_PROP_KEYS.has(k)) updated.properties[k] = v;
    }
    nextState.things[idx] = updated;
    messages.push(`Updated ${updated.id}.`);
    diffs.push({ type: "update", id: updated.id });
  } else if (cleanVerb === "delete") {
    const targetKey = String(direct || body.id || "").trim();
    if (!targetKey) return { ok: false, status: 400, error: "Target id or name is required for delete." };
    const idx = nextState.things.findIndex(
      (item) => item && (item.id === targetKey || (typeof item.name === "string" && item.name.toLowerCase() === targetKey.toLowerCase())),
    );
    if (idx === -1) return { ok: false, status: 404, error: `Target '${targetKey}' not found in site state.` };
    const [removed] = nextState.things.splice(idx, 1);
    messages.push(`Deleted ${removed.id}.`);
    diffs.push({ type: "delete", id: removed.id });
  } else if (cleanVerb === "take" || cleanVerb === "drop") {
    const targetKey = String(direct || body.id || "").trim();
    const item = nextState.things.find(
      (entry) => entry && (entry.id === targetKey || (typeof entry.name === "string" && entry.name.toLowerCase() === targetKey.toLowerCase())),
    );
    if (!item) return { ok: false, status: 404, error: `Target '${targetKey}' not found in site state.` };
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

  for (const msg of messages) nextState.log.push(msg);
  if (nextState.log.length > 50) nextState.log = nextState.log.slice(-50);
  return { ok: true, state: nextState, messages, diffs };
}

export function formatSiteRow(row, includeState = false) {
  const base = {
    id: row.id,
    ownerUserId: row.owner_user_id,
    slug: row.slug,
    title: row.title,
    worldTemplate: row.world_template,
    published: Boolean(row.published),
    version: Number(row.version ?? 1),
    parentSiteId: row.parent_site_id || null,
    parentVersion: row.parent_version !== null && row.parent_version !== undefined ? Number(row.parent_version) : null,
    upstreamKind: row.upstream_kind || "none",
    visibility: row.visibility || "unlisted",
    publishedRevisionId: row.published_revision_id || null,
    quarantined: Boolean(row.quarantined_at),
    quarantinedAt: row.quarantined_at || null,
    quarantineReason: row.quarantine_reason || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (includeState) {
    try {
      base.state = JSON.parse(row.state_json);
    } catch {
      base.state = null;
    }
  }
  return base;
}

export async function handleListSites(request, env) {
  const user = await getSessionUser(request, env);
  if (!user) return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  await ensureNormalizedSchema(env.DB);
  const result = await env.DB.prepare(
    "SELECT id, owner_user_id, slug, title, world_template, published, version, parent_site_id, parent_version, upstream_kind, visibility, published_revision_id, quarantined_at, quarantine_reason, created_at, updated_at FROM sites WHERE owner_user_id = ? ORDER BY updated_at DESC, created_at DESC",
  )
    .bind(user.id)
    .all();
  return jsonResponse({
    ok: true,
    status: 200,
    sites: (result?.results || []).map((row) => formatSiteRow(row, false)),
  });
}

export async function handleListPublicSites(request, env) {
  await ensureNormalizedSchema(env.DB);
  const url = new URL(request.url);
  const q = String(url.searchParams.get("q") || "").trim().toLowerCase().slice(0, 64);
  const rawLimit = Number.parseInt(url.searchParams.get("limit") || "50", 10);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 100) : 50;

  const sql = q
    ? `SELECT s.id, s.owner_user_id, u.handle, u.display_name, s.slug, s.title, s.world_template, s.published, s.version,
              s.parent_site_id, s.parent_version, s.upstream_kind, s.visibility, s.published_revision_id, s.updated_at, s.created_at
       FROM sites s
       JOIN users u ON u.id = s.owner_user_id
       WHERE s.published = 1 AND s.visibility = 'public' AND s.quarantined_at IS NULL
         AND (LOWER(s.title) LIKE ? OR LOWER(s.slug) LIKE ? OR LOWER(u.handle) LIKE ?)
       ORDER BY s.updated_at DESC, s.created_at DESC
       LIMIT ?`
    : `SELECT s.id, s.owner_user_id, u.handle, u.display_name, s.slug, s.title, s.world_template, s.published, s.version,
              s.parent_site_id, s.parent_version, s.upstream_kind, s.visibility, s.published_revision_id, s.updated_at, s.created_at
       FROM sites s
       JOIN users u ON u.id = s.owner_user_id
       WHERE s.published = 1 AND s.visibility = 'public' AND s.quarantined_at IS NULL
       ORDER BY s.updated_at DESC, s.created_at DESC
       LIMIT ?`;

  const pattern = `%${q}%`;
  const res = q
    ? await env.DB.prepare(sql).bind(pattern, pattern, pattern, limit).all()
    : await env.DB.prepare(sql).bind(limit).all();

  const sites = (res?.results || []).map((row) => ({
    id: row.id,
    handle: row.handle,
    author: row.display_name,
    slug: row.slug,
    title: row.title,
    worldTemplate: row.world_template,
    version: Number(row.version ?? 1),
    visibility: row.visibility || "public",
    parentSiteId: row.parent_site_id || null,
    parentVersion: row.parent_version !== null && row.parent_version !== undefined ? Number(row.parent_version) : null,
    upstreamKind: row.upstream_kind || "none",
    publishedRevisionId: row.published_revision_id || null,
    stagePath: `@${row.handle}/${row.slug}`,
    updatedAt: row.updated_at,
    createdAt: row.created_at,
  }));

  return jsonResponse({ ok: true, status: 200, sites });
}

export async function handleCreateSite(request, env) {
  const user = await getSessionUser(request, env);
  if (!user) return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
  await ensureNormalizedSchema(env.DB);

  const body = await readJsonBody(request);
  if (!body) return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);

  const slug = String(body.slug ?? "").trim().toLowerCase();
  if (!SLUG_RE.test(slug)) {
    return jsonResponse(
      { ok: false, status: 400, error: "Invalid slug. Use 2-49 lowercase letters, digits, or '-', starting with alphanumeric." },
      400,
    );
  }

  const worldTemplate = normalizeWorldTemplate(body.world_template ?? body.worldTemplate);
  if (!worldTemplate) {
    return jsonResponse(
      { ok: false, status: 400, error: "Unsupported world_template. Provide a bundled world id, 'custom', or a valid slug." },
      400,
    );
  }

  const rawLslSource = body.lsl_source ?? body.lslSource;
  const hasLslSource = typeof rawLslSource === "string" && rawLslSource.trim().length > 0;
  let compiledSpecResult = null;
  if (rawLslSource !== undefined && typeof rawLslSource !== "string") {
    return jsonResponse({ ok: false, status: 400, error: "lsl_source must be a string." }, 400);
  }
  if (hasLslSource && rawLslSource.length > MAX_LSL_SOURCE_BYTES) {
    return jsonResponse(
      { ok: false, status: 413, error: "lsl_source exceeds 128 KB maximum size." },
      413,
    );
  }
  if (worldTemplate === "custom" && !hasLslSource) {
    return jsonResponse({ ok: false, status: 400, error: "Custom sites require a non-empty lsl_source." }, 400);
  }
  if (hasLslSource) {
    try {
      compiledSpecResult = compileLsl(rawLslSource);
    } catch (err) {
      return jsonResponse({ ok: false, status: 422, error: err?.message || "Invalid #lang lsl source." }, 422);
    }
    if (!compiledSpecResult?.ok) {
      const errs = Array.isArray(compiledSpecResult?.errors) ? compiledSpecResult.errors : [];
      const firstMsg = errs[0] ? `Line ${errs[0].line}:${errs[0].column} ${errs[0].message}` : "Invalid #lang lsl source.";
      return jsonResponse({ ok: false, status: 422, error: firstMsg, errors: errs }, 422);
    }
  }

  let parsedState;
  const hasExplicitState = body.state_json !== undefined || body.state !== undefined;
  if (worldTemplate !== "custom" && !isBundledWorld(worldTemplate) && !hasLslSource && !hasExplicitState) {
    return jsonResponse(
      { ok: false, status: 400, error: `Unknown world_template '${worldTemplate}' requires lsl_source or state_json.` },
      400,
    );
  }
  if (hasExplicitState) {
    parsedState = parseStatePayload(body.state_json ?? body.state, worldTemplate, compiledSpecResult?.blueprint);
    if (!parsedState) return jsonResponse({ ok: false, status: 400, error: "state_json must be a valid JSON object." }, 400);
    if (hasLslSource && !parsedState.lslSource) parsedState.lslSource = rawLslSource;
  } else if (hasLslSource) {
    try {
      parsedState = stripTransientSessionFlags(exportState(initCustomWorld(rawLslSource, worldTemplate)));
    } catch (err) {
      return jsonResponse({ ok: false, status: 422, error: err?.message || "Invalid #lang lsl source." }, 422);
    }
  } else {
    parsedState = defaultStateForWorld(worldTemplate, compiledSpecResult?.blueprint);
  }

  const defaultTitle =
    compiledSpecResult?.blueprint?.title ||
    resolveWorldDefaults(worldTemplate, compiledSpecResult?.blueprint).title ||
    slug;
  const title = typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 120) : defaultTitle;
  const parsedPublished = parsePublishedFlag(body.published, 0);
  if (!parsedPublished.ok) {
    return jsonResponse({ ok: false, status: 400, error: "published must be a boolean (or 0/1)." }, 400);
  }
  const published = parsedPublished.value;

  let visibility = "unlisted";
  if (body.visibility !== undefined) {
    const rawVis = typeof body.visibility === "string" ? body.visibility.trim().toLowerCase() : "";
    if (!VALID_VISIBILITIES.has(rawVis)) {
      return jsonResponse({ ok: false, status: 400, error: "visibility must be private, unlisted, or public." }, 400);
    }
    visibility = rawVis;
  }
  const userTrustTier = Number(user.trust_tier ?? 1);
  const isAdminUser = user.role === "admin" || user.role === "super_admin";
  if (visibility === "public" && userTrustTier < 2 && !isAdminUser) {
    return jsonResponse(
      {
        ok: false,
        status: 403,
        code: "TRUST_TIER_REQUIRED",
        error: "Tier 2 trust verification is required to publish publicly.",
      },
      403,
    );
  }

  const existing = await env.DB.prepare("SELECT id FROM sites WHERE owner_user_id = ? AND slug = ?").bind(user.id, slug).first();
  if (existing) {
    return jsonResponse({ ok: false, status: 409, error: "Site slug already exists for user." }, 409);
  }

  const maxSitesPerUser = positiveSiteLimit(env?.MAX_SITES_PER_USER, DEFAULT_MAX_SITES_PER_USER);
  const userSitesRow = await env.DB.prepare(
    "SELECT COUNT(*) AS cnt FROM sites WHERE owner_user_id = ?",
  )
    .bind(user.id)
    .first();
  if (Number(userSitesRow?.cnt || 0) >= maxSitesPerUser) {
    return jsonResponse(
      { ok: false, status: 429, code: "SITE_QUOTA_EXCEEDED", error: "Maximum sites per user quota reached." },
      429,
    );
  }

  const serializedState = JSON.stringify(parsedState);
  if (serializedState.length > MAX_STATE_JSON_BYTES) {
    return jsonResponse(
      { ok: false, status: 413, error: "state_json exceeds 512 KB maximum size." },
      413,
    );
  }

  const siteId = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO sites (id, owner_user_id, slug, title, world_template, state_json, published, version, visibility) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)",
  )
    .bind(siteId, user.id, slug, title, worldTemplate, serializedState, published, visibility)
    .run();

  if (hasLslSource) await upsertSiteSpecSource(env, siteId, rawLslSource);
  await syncNormalizedTables(env, siteId, parsedState);
  await createSiteSnapshot(env, {
    siteId,
    version: 1,
    lslSource: hasLslSource ? rawLslSource : (typeof parsedState?.lslSource === "string" ? parsedState.lslSource : ""),
    stateJson: serializedState,
    createdByUserId: user.id,
  });

  const created = await env.DB.prepare("SELECT * FROM sites WHERE id = ?").bind(siteId).first();
  const formatted = formatSiteRow(created, true);
  if (hasLslSource) formatted.lslSource = rawLslSource;
  return jsonResponse({ ok: true, status: 201, site: formatted }, 201);
}

export async function findOwnedSiteOrError(env, user, slug) {
  if (!SLUG_RE.test(slug)) {
    return { errorResponse: jsonResponse({ ok: false, status: 400, error: "Invalid site slug." }, 400) };
  }
  const owned = await env.DB.prepare("SELECT * FROM sites WHERE owner_user_id = ? AND slug = ?").bind(user.id, slug).first();
  if (owned) return { site: owned };
  const other = await env.DB.prepare("SELECT id FROM sites WHERE slug = ? LIMIT 1").bind(slug).first();
  if (other) {
    return { errorResponse: jsonResponse({ ok: false, status: 403, error: "Forbidden: site is owned by another user." }, 403) };
  }
  return { errorResponse: jsonResponse({ ok: false, status: 404, error: "Site not found." }, 404) };
}

export async function handleGetSite(request, env, slug) {
  const user = await getSessionUser(request, env);
  if (!user) return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  await ensureNormalizedSchema(env.DB);
  const lookup = await findOwnedSiteOrError(env, user, slug);
  if (lookup.errorResponse) return lookup.errorResponse;
  const formatted = formatSiteRow(lookup.site, true);
  await ensureLazyNormalizedBackfill(env, lookup.site, formatted.state);
  const specSource = await getSiteSpecSource(env, lookup.site.id);
  if (specSource) formatted.lslSource = specSource;
  return jsonResponse({ ok: true, status: 200, site: formatted });
}

export async function handleSiteAction(request, env, slug) {
  const user = await getSessionUser(request, env);
  if (!user) return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
  const rate = await checkEdgeRateLimit(env, "RL_SITE", `site_act:${user.id}`, 120, 60_000);
  if (!rate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Site update rate limit exceeded." },
      429,
      { "Retry-After": String(rate.retryAfterSeconds || 60) },
    );
  }
  await ensureNormalizedSchema(env.DB);
  const lookup = await findOwnedSiteOrError(env, user, slug);
  if (lookup.errorResponse) return lookup.errorResponse;

  const body = await readJsonBody(request);
  if (!body) return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);

  const siteRow = lookup.site;
  const currentVersion = Number(siteRow.version ?? 1);
  if (body.expectedVersion !== undefined && Number(body.expectedVersion) !== currentVersion) {
    const conflictSite = formatSiteRow(siteRow, true);
    const conflictSpec = await getSiteSpecSource(env, siteRow.id);
    if (conflictSpec) conflictSite.lslSource = conflictSpec;
    return jsonResponse(
      {
        ok: false,
        status: 409,
        code: "VERSION_CONFLICT",
        error: "Version conflict: site was updated concurrently.",
        version: currentVersion,
        site: conflictSite,
      },
      409,
    );
  }

  let nextWorldTemplate = siteRow.world_template;
  if (body.world_template !== undefined || body.worldTemplate !== undefined) {
    const candidate = normalizeWorldTemplate(body.world_template ?? body.worldTemplate);
    if (!candidate) return jsonResponse({ ok: false, status: 400, error: "Unsupported world_template." }, 400);
    nextWorldTemplate = candidate;
  }

  let nextTitle = siteRow.title;
  if (typeof body.title === "string" && body.title.trim()) nextTitle = body.title.trim().slice(0, 120);

  const parsedPublished = parsePublishedFlag(body.published, Number(siteRow.published) ? 1 : 0);
  if (!parsedPublished.ok) {
    return jsonResponse({ ok: false, status: 400, error: "published must be a boolean (or 0/1)." }, 400);
  }
  const nextPublished = parsedPublished.value;

  let nextVisibility = siteRow.visibility || "unlisted";
  if (body.visibility !== undefined) {
    const rawVis = typeof body.visibility === "string" ? body.visibility.trim().toLowerCase() : "";
    if (!VALID_VISIBILITIES.has(rawVis)) {
      return jsonResponse({ ok: false, status: 400, error: "visibility must be private, unlisted, or public." }, 400);
    }
    const userTrustTier = Number(user.trust_tier ?? 1);
    const isAdminUser = user.role === "admin" || user.role === "super_admin";
    if (rawVis === "public" && userTrustTier < 2 && !isAdminUser) {
      return jsonResponse(
        {
          ok: false,
          status: 403,
          code: "TRUST_TIER_REQUIRED",
          error: "Tier 2 trust verification is required to publish publicly.",
        },
        403,
      );
    }
    nextVisibility = rawVis;
  }

  const rawNewLsl = body.lsl_source ?? body.lslSource;
  let newLslSource = null;
  if (rawNewLsl !== undefined) {
    if (typeof rawNewLsl !== "string" || !rawNewLsl.trim()) {
      return jsonResponse({ ok: false, status: 400, error: "lsl_source must be a non-empty string." }, 400);
    }
    if (rawNewLsl.length > MAX_LSL_SOURCE_BYTES) {
      return jsonResponse(
        { ok: false, status: 413, error: "lsl_source exceeds 128 KB maximum size." },
        413,
      );
    }
    let compiled;
    try {
      compiled = compileLsl(rawNewLsl);
    } catch (err) {
      return jsonResponse({ ok: false, status: 422, error: err?.message || "Invalid #lang lsl source." }, 422);
    }
    if (!compiled?.ok) {
      const errs = Array.isArray(compiled?.errors) ? compiled.errors : [];
      const firstMsg = errs[0] ? `Line ${errs[0].line}:${errs[0].column} ${errs[0].message}` : "Invalid #lang lsl source.";
      return jsonResponse({ ok: false, status: 422, error: firstMsg, errors: errs }, 422);
    }
    newLslSource = rawNewLsl;
  }

  const existingSpecSource = newLslSource || (await getSiteSpecSource(env, siteRow.id));
  let nextState = parseStatePayload(siteRow.state_json, nextWorldTemplate) || defaultStateForWorld(nextWorldTemplate);

  let messages = [];
  let diffs = [];
  let engineScene = null;
  let engineBlueprint = null;

  if (body.state_json !== undefined || body.state !== undefined) {
    const snapshot = parseStatePayload(body.state_json ?? body.state, nextWorldTemplate);
    if (!snapshot) return jsonResponse({ ok: false, status: 400, error: "state_json must be a valid JSON object." }, 400);
    if (newLslSource && !snapshot.lslSource) snapshot.lslSource = newLslSource;
    nextState = snapshot;
    messages = ["Site snapshot saved."];
    diffs = [{ type: "snapshot", slug }];
  } else if (newLslSource && body.command === undefined && body.verb === undefined) {
    let reinit;
    try {
      reinit = initCustomWorld(newLslSource, nextWorldTemplate);
    } catch (err) {
      return jsonResponse({ ok: false, status: 422, error: err?.message || "Invalid #lang lsl source." }, 422);
    }
    nextState = stripTransientSessionFlags(exportState(reinit));
    engineScene = getScene(reinit);
    engineBlueprint = getBlueprint(reinit);
    if (body.title === undefined && engineBlueprint?.title) nextTitle = engineBlueprint.title.slice(0, 120);
    messages = ["Compiled and saved #lang lsl specification."];
    diffs = [{ type: "spec", slug }];
  } else if (body.command !== undefined || (body.verb !== undefined && (existingSpecSource || nextState?.lslSource))) {
    const effectiveRow = { ...siteRow, world_template: nextWorldTemplate, state_json: JSON.stringify(nextState) };
    const effectiveRole =
      user.role === "admin" || user.role === "super_admin" ? user.role : "owner";
    const hydrated = await hydrateSiteState(
      env,
      effectiveRow,
      { id: user.id, handle: user.handle, role: effectiveRole },
      newLslSource || existingSpecSource || null,
    );
    if (!hydrated.wrapped) {
      return jsonResponse({ ok: false, status: 400, error: "Unable to initialize world runtime for site action." }, 400);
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
        { ok: false, status: errStatus, error: execRes?.messages?.[0] || "Action refused.", messages: execRes?.messages || [], diffs: execRes?.diffs || [], scene: execRes?.scene || null },
        errStatus,
      );
    }
    nextState = stripTransientSessionFlags(exportState(execRes.state));
    const preservedMeta = extractSiteMetaFields(hydrated.state);
    for (const [k, v] of Object.entries(preservedMeta)) {
      if (!nextState[k]) nextState[k] = v;
    }
    engineScene = execRes.scene || null;
    engineBlueprint = getBlueprint(execRes.state);
    messages = Array.isArray(execRes.messages) ? execRes.messages : [];
    diffs = Array.isArray(execRes.diffs) ? execRes.diffs : [];
  } else if (body.verb !== undefined) {
    const applied = applyStructuredAction(nextState, { verb: body.verb, direct: body.direct, indirect: body.indirect, payload: body.payload });
    if (!applied.ok) return jsonResponse({ ok: false, status: applied.status, error: applied.error }, applied.status);
    nextState = applied.state;
    messages = applied.messages;
    diffs = applied.diffs;
  } else if (
    body.title === undefined &&
    body.published === undefined &&
    body.visibility === undefined &&
    body.world_template === undefined &&
    body.worldTemplate === undefined &&
    newLslSource === null
  ) {
    return jsonResponse(
      { ok: false, status: 400, error: "Provide state_json/state, lsl_source, command, verb action, or site metadata updates." },
      400,
    );
  }

  const serializedNextState = JSON.stringify(nextState);
  if (serializedNextState.length > MAX_STATE_JSON_BYTES) {
    return jsonResponse(
      { ok: false, status: 413, error: "state_json exceeds 512 KB maximum size." },
      413,
    );
  }

  const nextVersion = currentVersion + 1;
  const updRes = await env.DB.prepare(
    "UPDATE sites SET title = ?, world_template = ?, state_json = ?, published = ?, visibility = ?, version = ?, updated_at = datetime('now') WHERE id = ? AND owner_user_id = ? AND version = ?",
  )
    .bind(nextTitle, nextWorldTemplate, serializedNextState, nextPublished, nextVisibility, nextVersion, siteRow.id, user.id, currentVersion)
    .run();
  if (Number(updRes?.meta?.changes ?? 1) === 0) {
    const latest = await env.DB.prepare("SELECT * FROM sites WHERE id = ?").bind(siteRow.id).first();
    const conflictSite = latest ? formatSiteRow(latest, true) : formatSiteRow(siteRow, true);
    const conflictSpec = await getSiteSpecSource(env, siteRow.id);
    if (conflictSpec) conflictSite.lslSource = conflictSpec;
    return jsonResponse(
      {
        ok: false,
        status: 409,
        code: "VERSION_CONFLICT",
        error: "Version conflict: site modified concurrently.",
        version: Number(conflictSite.version ?? currentVersion),
        site: conflictSite,
      },
      409,
    );
  }

  if (newLslSource) await upsertSiteSpecSource(env, siteRow.id, newLslSource);

  const verbLower = typeof body.verb === "string" ? body.verb.trim().toLowerCase() : "";
  const isReadOnlyNoDiffAction =
    diffs.length === 0 &&
    body.command === undefined &&
    body.state_json === undefined &&
    body.state === undefined &&
    newLslSource === null &&
    READ_ONLY_VERBS.has(verbLower);
  if (!isReadOnlyNoDiffAction) {
    await syncNormalizedTables(env, siteRow.id, nextState);
  }
  for (const d of diffs) {
    if (d?.type === "update" && d.id) {
      const revs = nextState.revisions?.[d.id];
      if (Array.isArray(revs) && revs.length > 0) {
        await recordNormalizedRevision(env, siteRow.id, d.id, revs[0]);
      }
    }
  }

  const persistedSpec = newLslSource || existingSpecSource;
  await createSiteSnapshot(env, {
    siteId: siteRow.id,
    version: nextVersion,
    lslSource: persistedSpec || (typeof nextState?.lslSource === "string" ? nextState.lslSource : ""),
    stateJson: serializedNextState,
    createdByUserId: user.id,
  });

  const updated = await env.DB.prepare("SELECT * FROM sites WHERE id = ?").bind(siteRow.id).first();
  const formattedUpdated = formatSiteRow(updated, true);
  if (persistedSpec) formattedUpdated.lslSource = persistedSpec;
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

export function filterPublicSiteData(hydrated, engine = null) {
  if (!hydrated || typeof hydrated !== "object") return hydrated;
  const lockedRoomIds = new Set(
    (Array.isArray(hydrated.sitemap?.rooms) ? hydrated.sitemap.rooms : [])
      .filter((r) => r?.locked === true && r?.id)
      .map((r) => String(r.id)),
  );
  const checkReadable =
    typeof engine?.isThingReadable === "function" ? engine.isThingReadable : isThingReadable;
  const canGuestReadThing = (t) => {
    if (!t || typeof t !== "object") return false;
    const pubVal = t.properties?.published ?? t.props?.published;
    if (pubVal === false) return false;
    if (hydrated.wrapped && typeof checkReadable === "function" && t.id) {
      return Boolean(checkReadable(hydrated.wrapped, String(t.id)));
    }
    if (pubVal === true) return true;
    if (t.roomId && lockedRoomIds.has(String(t.roomId))) return false;
    return true;
  };
  const rawStateThings = Array.isArray(hydrated.state?.things) ? hydrated.state.things : [];
  const filteredStateThings = rawStateThings.filter(canGuestReadThing);
  const visibleIds = new Set(filteredStateThings.map((t) => String(t.id)));
  const filterRevMap = (revMap) => {
    if (!revMap || typeof revMap !== "object") return {};
    const out = {};
    for (const [k, v] of Object.entries(revMap)) {
      if (visibleIds.has(k)) out[k] = v;
    }
    return out;
  };
  const nextState = hydrated.state
    ? {
        ...hydrated.state,
        things: filteredStateThings,
        revisions: filterRevMap(hydrated.state.revisions),
        log: [],
      }
    : hydrated.state;
  const nextScene = hydrated.scene
    ? {
        ...hydrated.scene,
        things: (Array.isArray(hydrated.scene.things) ? hydrated.scene.things : []).filter(canGuestReadThing),
        inventory: (Array.isArray(hydrated.scene.inventory) ? hydrated.scene.inventory : []).filter(canGuestReadThing),
        allThings: (Array.isArray(hydrated.scene.allThings) ? hydrated.scene.allThings : []).filter(canGuestReadThing),
        revisions: filterRevMap(hydrated.scene.revisions),
        log: [],
      }
    : hydrated.scene;
  return {
    ...hydrated,
    state: nextState,
    scene: nextScene,
  };
}

export async function resolvePublicSiteRow(env, rawHandle, rawSlug) {
  const decodedHandle = safeDecodeURIComponent(rawHandle);
  const decodedSlug = safeDecodeURIComponent(rawSlug);
  if (decodedHandle === null || decodedSlug === null) {
    return { errorResponse: jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400) };
  }
  const handle = decodedHandle.trim().toLowerCase();
  const slug = decodedSlug.trim().toLowerCase();
  if (!HANDLE_RE.test(handle) || !SLUG_RE.test(slug)) {
    return { errorResponse: jsonResponse({ ok: false, status: 404, error: "Published site not found." }, 404) };
  }
  await ensureNormalizedSchema(env.DB);
  const row = await env.DB.prepare(
    "SELECT s.*, u.handle, u.display_name FROM sites s JOIN users u ON u.id = s.owner_user_id WHERE u.handle = ? AND s.slug = ?",
  )
    .bind(handle, slug)
    .first();
  if (!row) {
    return { errorResponse: jsonResponse({ ok: false, status: 404, error: "Published site not found." }, 404) };
  }
  if (row.quarantined_at) {
    return {
      errorResponse: jsonResponse(
        {
          ok: false,
          status: 451,
          error: "Quarantined",
          quarantined: true,
          quarantine_reason: row.quarantine_reason || "Quarantined by moderation.",
        },
        451,
      ),
    };
  }
  if (!row.published || row.visibility === "private") {
    return { errorResponse: jsonResponse({ ok: false, status: 404, error: "Published site not found." }, 404) };
  }
  const specSource = await getSiteSpecSource(env, row.id);
  const rawParsedState = parseStatePayload(row.state_json, row.world_template);
  let state = rawParsedState || defaultStateForWorld(row.world_template);
  let sitemap = null;
  let blueprint = null;
  let wrapped = null;

  if (specSource || rawParsedState?.lslSource || isBundledWorld(row.world_template)) {
    const hydrated = await hydrateSiteState(env, row, null, specSource);
    if (hydrated?.wrapped) {
      wrapped = hydrated.wrapped;
      state = hydrated.state;
      sitemap = hydrated.sitemap;
      blueprint = hydrated.blueprint;
    } else if (isBundledWorld(row.world_template)) {
      blueprint = getBlueprint(row.world_template);
      sitemap = getSitemap(initWorld(row.world_template));
    }
  }
  await ensureLazyNormalizedBackfill(env, row, state);
  const filtered = filterPublicSiteData({ wrapped, state, sitemap }, { isThingReadable });
  return { row, specSource, state: filtered.state, sitemap, blueprint };
}

function canUsePublicEdgeCache(request) {
  if (typeof caches === "undefined" || !caches?.default) return false;
  const cookieHeader = request?.headers?.get?.("cookie") || "";
  if (cookieHeader.includes("lsl_session=")) return false;
  return request?.method?.toUpperCase?.() === "GET";
}

function buildPublicCacheKey(request) {
  const url = new URL(request.url);
  const accept = (request.headers?.get?.("accept") || "").toLowerCase();
  const wantsJson =
    url.searchParams.get("format") === "json" ||
    (accept.includes("application/json") && !accept.includes("text/html"));
  url.searchParams.set("__fmt", wantsJson ? "json" : "html");
  return new Request(url.toString(), { method: "GET" });
}

function withPublicCacheHeaders(response, siteRow) {
  const headers = new Headers(response.headers);
  const etag = `W/"site-${siteRow.id}-v${Number(siteRow.version ?? 1)}"`;
  headers.set("Cache-Control", "public, max-age=15, stale-while-revalidate=60");
  headers.set("ETag", etag);
  headers.set("Vary", "Accept");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export async function handleGetPublicSiteJson(request, env, rawHandle, rawSlug) {
  const useCache = canUsePublicEdgeCache(request);
  const cacheKey = useCache ? new Request(request.url, { method: "GET" }) : null;
  if (useCache) {
    const cached = await caches.default.match(cacheKey).catch(() => null);
    if (cached) return cached;
  }
  const resolved = await resolvePublicSiteRow(env, rawHandle, rawSlug);
  if (resolved.errorResponse) return resolved.errorResponse;
  const { row, specSource, state, sitemap, blueprint } = resolved;
  const res = withPublicCacheHeaders(
    jsonResponse({
      ok: true,
      status: 200,
      site: {
        handle: row.handle,
        author: row.display_name,
        slug: row.slug,
        title: row.title,
        worldTemplate: row.world_template,
        version: Number(row.version ?? 1),
        state,
        ...(specSource ? { lslSource: specSource } : {}),
        ...(sitemap ? { sitemap } : {}),
        ...(blueprint ? { blueprint } : {}),
        updatedAt: row.updated_at,
      },
    }),
    row,
  );
  if (useCache) {
    await caches.default.put(cacheKey, res.clone()).catch(() => {});
  }
  return res;
}

export async function handlePublicUserSite(request, env, rawHandle, rawSlug) {
  const useCache = canUsePublicEdgeCache(request);
  const cacheKey = useCache ? buildPublicCacheKey(request) : null;
  if (useCache) {
    const cached = await caches.default.match(cacheKey).catch(() => null);
    if (cached) return cached;
  }
  const resolved = await resolvePublicSiteRow(env, rawHandle, rawSlug);
  if (resolved.errorResponse) return resolved.errorResponse;
  const { row, specSource, state, sitemap, blueprint } = resolved;
  const url = new URL(request.url);
  const accept = (request.headers.get("accept") || "").toLowerCase();
  const wantsJson =
    url.searchParams.get("format") === "json" ||
    (accept.includes("application/json") && !accept.includes("text/html"));

  if (wantsJson) {
    const jsonRes = withPublicCacheHeaders(
      jsonResponse({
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
      }),
      row,
    );
    if (useCache) {
      await caches.default.put(cacheKey, jsonRes.clone()).catch(() => {});
    }
    return jsonRes;
  }

  const siteSponsor =
    typeof state?.sponsorUrl === "string" ? state.sponsorUrl.trim().slice(0, 512) : "";
  const envSponsor =
    typeof env?.SPONSOR_URL === "string" ? env.SPONSOR_URL.trim().slice(0, 512) : "";
  const resolvedSponsorUrl = siteSponsor || envSponsor;
  const resolvedSponsorLabel = siteSponsor ? "Support This Project" : "Sponsor Hosting";

  const designParam = String(url.searchParams.get("design") || "").trim().toLowerCase();
  const surfaceParam = String(url.searchParams.get("surface") || "").trim().toLowerCase();
  const templateParam = String(url.searchParams.get("template") || "").trim();
  const htmlRes = withPublicCacheHeaders(
    htmlResponse(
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
        specSource,
        design: designParam,
        deploySurface: surfaceParam,
        template: templateParam,
        siteVersion: Number(row.version ?? 1),
        sponsorUrl: resolvedSponsorUrl,
        sponsorLabel: resolvedSponsorLabel,
      }),
    ),
    row,
  );
  if (useCache) {
    await caches.default.put(cacheKey, htmlRes.clone()).catch(() => {});
  }
  return htmlRes;
}

export async function handlePublicUserArticle(request, env, rawHandle, rawSlug, rawRecordSlug) {
  const useCache = canUsePublicEdgeCache(request);
  const cacheKey = useCache ? new Request(request.url, { method: "GET" }) : null;
  if (useCache) {
    const cached = await caches.default.match(cacheKey).catch(() => null);
    if (cached) return cached;
  }
  const resolved = await resolvePublicSiteRow(env, rawHandle, rawSlug);
  if (resolved.errorResponse) return resolved.errorResponse;
  const decRecSlug = safeDecodeURIComponent(rawRecordSlug);
  if (decRecSlug === null) {
    return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
  }
  const targetKey = decRecSlug.trim().toLowerCase();
  const { row, specSource, state, blueprint } = resolved;
  const things = Array.isArray(state?.things) ? state.things : [];
  const record = things.find(
    (t) =>
      t &&
      (String(t.properties?.slug || "").toLowerCase() === targetKey ||
        String(t.id || "").toLowerCase() === targetKey),
  );
  if (!record) {
    return jsonResponse({ ok: false, status: 404, error: "Article not found." }, 404);
  }
  const revisions = Array.isArray(state?.revisions?.[record.id]) ? state.revisions[record.id] : [];
  const siteSponsor =
    typeof state?.sponsorUrl === "string" ? state.sponsorUrl.trim().slice(0, 512) : "";
  const envSponsor =
    typeof env?.SPONSOR_URL === "string" ? env.SPONSOR_URL.trim().slice(0, 512) : "";
  const resolvedSponsorUrl = siteSponsor || envSponsor;
  const resolvedSponsorLabel = siteSponsor ? "Support This Project" : "Sponsor Hosting";
  const url = new URL(request.url);
  const designParam = String(url.searchParams.get("design") || "").trim().toLowerCase();
  const surfaceParam = String(url.searchParams.get("surface") || "").trim().toLowerCase();
  const templateParam = String(url.searchParams.get("template") || "").trim();

  const articleRes = withPublicCacheHeaders(
    htmlResponse(
      renderPublicArticleHtml({
        handle: row.handle,
        displayName: row.display_name,
        slug: row.slug,
        title: row.title,
        worldTemplate: row.world_template,
        state,
        blueprint,
        specSource,
        design: designParam,
        deploySurface: surfaceParam,
        template: templateParam,
        siteVersion: Number(row.version ?? 1),
        record,
        allThings: things,
        revisions,
        updatedAt: row.updated_at,
        sponsorUrl: resolvedSponsorUrl,
        sponsorLabel: resolvedSponsorLabel,
      }),
    ),
    row,
  );
  if (useCache) {
    await caches.default.put(cacheKey, articleRes.clone()).catch(() => {});
  }
  return articleRes;
}

export async function handlePublicWikiEdit(request, env, rawHandle, rawSlug) {
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
  const ip = clientIp(request);
  const rate = await checkEdgeRateLimit(env, "RL_SITE", `pub_wiki:${ip}`, 30, 60_000);
  if (!rate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Anonymous wiki edit rate limit exceeded." },
      429,
      { "Retry-After": String(rate.retryAfterSeconds || 60) },
    );
  }
  const resolved = await resolvePublicSiteRow(env, rawHandle, rawSlug);
  if (resolved.errorResponse) return resolved.errorResponse;
  const { row, specSource, state, blueprint } = resolved;

  const canWrite =
    state?.allowAnonymousWrite === true &&
    worldAllowsAnonymousWrite({
      allowAnonymousWrite: state?.allowAnonymousWrite,
      blueprint,
      lslSource: specSource,
    });
  if (!canWrite) {
    return jsonResponse(
      {
        ok: false,
        status: 403,
        error: "Anonymous wiki writes are not enabled for this published site.",
      },
      403,
    );
  }

  const body = await readJsonBody(request);
  if (!body || typeof body !== "object") {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }
  const rawTitle = typeof body.title === "string" ? body.title.trim().slice(0, 160) : "";
  const rawRecordSlug = typeof body.slug === "string" ? body.slug.trim().toLowerCase().slice(0, 80) : "";
  const rawMarkdown = typeof body.body === "string" ? body.body.slice(0, 32 * 1024) : "";
  const targetId = typeof body.id === "string" ? body.id.trim().slice(0, 80) : "";
  if (!rawTitle && !targetId) {
    return jsonResponse({ ok: false, status: 400, error: "Wiki title or id is required." }, 400);
  }

  const hydrated = await hydrateSiteState(env, row, null, specSource);
  if (!hydrated?.wrapped) {
    return jsonResponse({ ok: false, status: 422, error: "Site runtime engine unavailable." }, 422);
  }

  const guestWrapped = setSessionContext(hydrated.wrapped, "anonymous", "guest", false, "anonymous", true);
  const existingThings = Array.isArray(hydrated.state?.things) ? hydrated.state.things : [];
  const existing = existingThings.find(
    (t) =>
      t &&
      ((targetId && String(t.id).toLowerCase() === targetId.toLowerCase()) ||
        (rawRecordSlug && String(t.properties?.slug || "").toLowerCase() === rawRecordSlug)),
  );

  const verb = existing ? "update" : "create";
  const direct = existing ? existing.id : String(body.kind || "wikipage").trim().toLowerCase();
  const payload = {
    ...(rawTitle ? { title: rawTitle } : {}),
    ...(rawRecordSlug ? { slug: rawRecordSlug } : {}),
    ...(rawMarkdown ? { body: rawMarkdown } : {}),
    published: true,
  };

  const execRes = runAction(guestWrapped, verb, direct, null, payload);
  if (!execRes?.ok) {
    const errStatus = Number(execRes?.status || 422);
    return jsonResponse(
      { ok: false, status: errStatus, error: execRes?.messages?.[0] || "Wiki edit refused." },
      errStatus,
    );
  }

  const nextState = stripTransientSessionFlags(exportState(execRes.state));
  const preservedMeta = extractSiteMetaFields(hydrated.state);
  for (const [k, v] of Object.entries(preservedMeta)) {
    if (nextState[k] === undefined || nextState[k] === "") nextState[k] = v;
  }
  const serialized = JSON.stringify(nextState);
  if (serialized.length > MAX_STATE_JSON_BYTES) {
    return jsonResponse({ ok: false, status: 413, error: "state_json exceeds 512 KB limit." }, 413);
  }

  const currentVersion = Number(row.version ?? 1);
  const updRes = await env.DB.prepare(
    "UPDATE sites SET state_json = ?, version = ?, updated_at = datetime('now') WHERE id = ? AND version = ?",
  )
    .bind(serialized, currentVersion + 1, row.id, currentVersion)
    .run();
  if (Number(updRes?.meta?.changes ?? 1) === 0) {
    return jsonResponse({ ok: false, status: 409, error: "Version conflict; retry wiki edit." }, 409);
  }
  await syncNormalizedTables(env, row.id, nextState);
  await createSiteSnapshot(env, {
    siteId: row.id,
    version: currentVersion + 1,
    lslSource: specSource || (typeof nextState?.lslSource === "string" ? nextState.lslSource : ""),
    stateJson: serialized,
  });
  const diffs = Array.isArray(execRes.diffs) ? execRes.diffs : [];
  for (const d of diffs) {
    if (d?.type === "update" && d.id) {
      const revs = nextState.revisions?.[d.id];
      if (Array.isArray(revs) && revs.length > 0) {
        await recordNormalizedRevision(env, row.id, d.id, revs[0]);
      }
    }
  }
  return jsonResponse({
    ok: true,
    status: 200,
    version: currentVersion + 1,
    messages: Array.isArray(execRes.messages) ? execRes.messages : [],
    diffs,
  });
}

export async function handlePublicSiteManifest(_request, env, rawHandle, rawSlug) {
  const resolved = await resolvePublicSiteRow(env, rawHandle, rawSlug);
  if (resolved.errorResponse) return resolved.errorResponse;
  const { row, blueprint, state } = resolved;
  const siteParam = `@${row.handle}/${row.slug}`;
  const defaultMode = resolveDefaultSiteMode(blueprint, state);
  const siteTitle = String(row.title || row.slug).trim() || row.slug;
  const shortName = siteTitle.slice(0, 16).trim() || row.slug.slice(0, 16);
  const manifest = {
    id: `/u/${encodeURIComponent(row.handle)}/${encodeURIComponent(row.slug)}`,
    name: `${siteTitle} — @${row.handle}`,
    short_name: shortName,
    description: `${siteTitle} compiled with #lang lsl (offline-capable PWA).`,
    start_url: `/?site=${encodeURIComponent(siteParam)}&mode=${defaultMode}`,
    scope: "/",
    display: "standalone",
    background_color: "#0b0c15",
    theme_color: "#0b0c15",
    icons: [
      {
        src: "/assets/pwa-icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any maskable",
      },
      {
        src: "/assets/pwa-icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any maskable",
      },
      {
        src: "/assets/pwa-icon.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any",
      },
    ],
  };
  return new Response(JSON.stringify(manifest), {
    status: 200,
    headers: {
      "Content-Type": "application/manifest+json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function worldAllowsPublicComments(state, blueprint, specSource) {
  if (state?.allowAnonymousWrite === true) return true;
  if (worldAllowsAnonymousWrite({ allowAnonymousWrite: state?.allowAnonymousWrite, blueprint, lslSource: specSource })) {
    return true;
  }
  const policies = Array.isArray(blueprint?.allowPolicies) ? blueprint.allowPolicies : [];
  if (
    policies.some(
      (p) =>
        p &&
        String(p.actor || "").toLowerCase() === "anyone" &&
        String(p.verb || "").toLowerCase() === "create" &&
        String(p.target || "").toLowerCase().includes("comment"),
    )
  ) {
    return true;
  }
  return /^\s*Allow\s+anyone\s+to\s+create\s+Comment\s*\./im.test(String(specSource || ""));
}

export async function handlePublicSiteFeed(request, env, rawHandle, rawSlug) {
  const resolved = await resolvePublicSiteRow(env, rawHandle, rawSlug);
  if (resolved.errorResponse) return resolved.errorResponse;
  const { row, state, blueprint } = resolved;
  const siteTitle = String(state?.title || blueprint?.title || row.title || row.slug).trim();
  const origin = new URL(request.url).origin;
  const basePath = `/u/${encodeURIComponent(row.handle)}/${encodeURIComponent(row.slug)}`;
  const siteUrl = `${origin}${basePath}`;
  const feedUrl = `${siteUrl}/feed.xml`;
  const xml = renderSiteRssXml({
    title: siteTitle,
    subtitle: state?.subtitle || blueprint?.subtitle || "",
    intro: state?.intro || blueprint?.intro || "",
    siteUrl,
    feedUrl,
    updatedAt: row.updated_at || "",
    items: Array.isArray(state?.things) ? state.things : [],
  });
  return new Response(xml, {
    status: 200,
    headers: {
      "Content-Type": "application/rss+xml; charset=utf-8",
      "Cache-Control": "public, max-age=60",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function handlePublicSiteComment(request, env, rawHandle, rawSlug) {
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;
  const ip = clientIp(request);
  const rate = await checkEdgeRateLimit(env, "RL_SITE", `pub_comment:${ip}`, 30, 60_000);
  if (!rate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Comment rate limit exceeded." },
      429,
      { "Retry-After": String(rate.retryAfterSeconds || 60) },
    );
  }
  const resolved = await resolvePublicSiteRow(env, rawHandle, rawSlug);
  if (resolved.errorResponse) return resolved.errorResponse;
  const { row, specSource, state, blueprint } = resolved;

  if (!worldAllowsPublicComments(state, blueprint, specSource)) {
    return jsonResponse(
      { ok: false, status: 403, error: "Public comments are not enabled for this site." },
      403,
    );
  }

  const body = await readJsonBody(request);
  if (!body || typeof body !== "object") {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }
  const author = typeof body.author === "string" ? body.author.trim().slice(0, 80) : "Reader";
  const targetSlug = typeof body.targetSlug === "string"
    ? body.targetSlug.trim().toLowerCase().slice(0, 120)
    : typeof body["target-slug"] === "string"
      ? body["target-slug"].trim().toLowerCase().slice(0, 120)
      : "";
  const commentText = typeof body.body === "string" ? body.body.trim().slice(0, 4096) : "";
  if (!targetSlug || !commentText) {
    return jsonResponse(
      { ok: false, status: 400, error: "targetSlug and comment body are required." },
      400,
    );
  }

  const hydrated = await hydrateSiteState(env, row, null, specSource);
  if (!hydrated?.wrapped) {
    return jsonResponse({ ok: false, status: 422, error: "Site runtime engine unavailable." }, 422);
  }
  const createKinds = Array.isArray(hydrated.blueprint?.createKinds) ? hydrated.blueprint.createKinds : [];
  const commentCk =
    createKinds.find((ck) => String(ck?.kind || "").toLowerCase() === "comment") ||
    createKinds.find((ck) =>
      Array.isArray(ck?.properties) &&
      ck.properties.some((p) => ["target-slug", "post-slug", "parent-slug"].includes(String(p?.name || "").toLowerCase())),
    );
  if (!commentCk) {
    return jsonResponse({ ok: false, status: 422, error: "Site schema has no Comment model." }, 422);
  }
  const propNames = new Set((commentCk.properties || []).map((p) => String(p?.name || "").toLowerCase()));
  const targetProp = propNames.has("target-slug")
    ? "target-slug"
    : propNames.has("post-slug")
      ? "post-slug"
      : "target-slug";
  const payload = {
    ...(propNames.has("title") ? { title: `Comment by ${author || "Reader"}` } : {}),
    author: author || "Reader",
    [targetProp]: targetSlug,
    body: commentText,
    ...(propNames.has("published") ? { published: true } : {}),
  };

  const guestWrapped = setSessionContext(hydrated.wrapped, "anonymous", "guest", false, "anonymous", true);
  const execRes = runAction(guestWrapped, "create", commentCk.kind, null, payload);
  if (!execRes?.ok) {
    const errStatus = Number(execRes?.status || 422);
    return jsonResponse(
      { ok: false, status: errStatus, error: execRes?.messages?.[0] || "Comment refused." },
      errStatus,
    );
  }

  const nextState = stripTransientSessionFlags(exportState(execRes.state));
  const preservedMeta = extractSiteMetaFields(hydrated.state);
  for (const [k, v] of Object.entries(preservedMeta)) {
    if (nextState[k] === undefined || nextState[k] === "") nextState[k] = v;
  }
  const serialized = JSON.stringify(nextState);
  if (serialized.length > MAX_STATE_JSON_BYTES) {
    return jsonResponse({ ok: false, status: 413, error: "state_json exceeds 512 KB limit." }, 413);
  }
  const currentVersion = Number(row.version ?? 1);
  const updRes = await env.DB.prepare(
    "UPDATE sites SET state_json = ?, version = ?, updated_at = datetime('now') WHERE id = ? AND version = ?",
  )
    .bind(serialized, currentVersion + 1, row.id, currentVersion)
    .run();
  if (Number(updRes?.meta?.changes ?? 1) === 0) {
    return jsonResponse({ ok: false, status: 409, error: "Version conflict; retry comment." }, 409);
  }
  await syncNormalizedTables(env, row.id, nextState);
  await createSiteSnapshot(env, {
    siteId: row.id,
    version: currentVersion + 1,
    lslSource: specSource || (typeof nextState?.lslSource === "string" ? nextState.lslSource : ""),
    stateJson: serialized,
  });
  return jsonResponse(
    {
      ok: true,
      status: 201,
      version: currentVersion + 1,
      messages: Array.isArray(execRes.messages) ? execRes.messages : [],
      diffs: Array.isArray(execRes.diffs) ? execRes.diffs : [],
    },
    201,
  );
}

export const SITE_ENGINE_HELPERS = {
  hydrateSiteState,
  upsertSiteSpecSource,
  getSiteSpecSource,
  parseStatePayload,
  defaultStateForWorld,
  stripTransientSessionFlags,
  normalizeWorldTemplate,
  syncNormalizedTables,
  recordNormalizedRevision,
  filterPublicSiteData,
};
