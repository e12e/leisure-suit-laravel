/**
 * Multi-Tenant Edge Site Storage, Normalized D1 Sync, Optimistic Locking,
 * Pure-JS LSL Metadata Validation & R2 Static Artifact Serving.
 */

import { assertSameOrigin, ensureTrackBSchema, ensureTrackCSchema, getSessionUser, sha256Hex } from "./auth.js";
import {
  CSP_HEADER,
  EMAIL_RE,
  FORBIDDEN_PROP_KEYS,
  HANDLE_RE,
  NO_JS_CSP_HEADER,
  SLUG_RE,
  checkEdgeRateLimit,
  clientIp,
  copySafeProperties,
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

function slugifyIdent(raw, fallback = "item") {
  const clean = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return clean || fallback;
}

const ensuredDbs = new WeakSet();

export function getDefaultWorldTemplate() {
  return "custom";
}

export function isBundledWorld(_worldId) {
  return false;
}

export function resolveWorldDefaults(worldTemplate, blueprint = null) {
  if (blueprint && typeof blueprint === "object") {
    return {
      title: blueprint.title || worldTemplate || "Custom #lang lsl World",
      currentRoom: blueprint.initialRoom || blueprint.routes?.[0]?.id || "lobby",
    };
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
  try {
    await db.prepare("SELECT static_built_at FROM sites LIMIT 1").first();
  } catch {
    try {
      await db.prepare("ALTER TABLE sites ADD COLUMN static_built_at TEXT").run();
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

// ---------------------------------------------------------------------------
// Pure-JS #lang lsl Metadata Extractor & Structural Validator
// ---------------------------------------------------------------------------

const DANGEROUS_LSL_PATTERNS = [
  /ffi\/unsafe/i,
  /system\/unsafe/i,
  /<script\b/i,
  /<\/script>/i,
  /javascript\s*:/i,
];

function findQuoteBalanceError(src) {
  let inQuotes = false;
  let escaped = false;
  let quoteLine = 1;
  let quoteCol = 1;
  let line = 1;
  let col = 1;
  let inLineComment = false;

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === "\n") {
      line += 1;
      col = 1;
      inLineComment = false;
      continue;
    }
    if (!inQuotes && !inLineComment && ch === "#") {
      inLineComment = true;
    }
    if (!inQuotes && !inLineComment && ch === "/" && src[i + 1] === "/") {
      inLineComment = true;
    }
    if (inLineComment) {
      col += 1;
      continue;
    }
    if (inQuotes) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inQuotes = false;
      }
    } else if (ch === '"') {
      inQuotes = true;
      quoteLine = line;
      quoteCol = col;
    }
    col += 1;
  }

  if (inQuotes) {
    return { line: quoteLine, column: quoteCol, message: "Unterminated string literal." };
  }
  return null;
}

function splitLslSentences(src) {
  const sentences = [];
  let buf = "";
  let inQuotes = false;
  let escaped = false;
  let inComment = false;

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === "\n") {
      inComment = false;
      if (!inQuotes && buf.trim().startsWith("#")) {
        buf = "";
        continue;
      }
      buf += " ";
      continue;
    }
    if (!inQuotes && !inComment && (ch === "#" || (ch === "/" && src[i + 1] === "/"))) {
      inComment = true;
      continue;
    }
    if (inComment) continue;
    if (inQuotes) {
      buf += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inQuotes = false;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      buf += ch;
      continue;
    }
    if (ch === "." || ch === ":") {
      const trimmed = buf.trim();
      if (trimmed) sentences.push({ text: trimmed, terminator: ch });
      buf = "";
      continue;
    }
    buf += ch;
  }
  const tail = buf.trim();
  if (tail) sentences.push({ text: tail, terminator: "" });
  return sentences;
}

function parseWithClauses(rawWith) {
  const props = {};
  const clauseRe =
    /([a-z][a-z0-9-]*)\s+(?:"((?:\\.|[^"\\])*)"|(true|false|-?\d+(?:\.\d+)?))/gi;
  let m;
  while ((m = clauseRe.exec(rawWith)) !== null) {
    const key = m[1].toLowerCase();
    if (FORBIDDEN_PROP_KEYS.has(key)) continue;
    if (m[2] !== undefined) {
      props[key] = m[2].replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    } else if (m[3] === "true") {
      props[key] = true;
    } else if (m[3] === "false") {
      props[key] = false;
    } else {
      props[key] = Number(m[3]);
    }
  }
  return props;
}

export function validateLslSource(rawSource) {
  const src = String(rawSource ?? "");
  if (!src.trim()) {
    return { ok: false, errors: [{ line: 1, column: 1, message: "Empty #lang lsl source." }] };
  }
  if (new TextEncoder().encode(src).byteLength > MAX_LSL_SOURCE_BYTES) {
    return {
      ok: false,
      errors: [{ line: 1, column: 1, message: "lsl_source exceeds 128 KB maximum size." }],
    };
  }
  for (const re of DANGEROUS_LSL_PATTERNS) {
    if (re.test(src)) {
      return {
        ok: false,
        errors: [{ line: 1, column: 1, message: `Forbidden pattern in #lang lsl source: ${re.source}` }],
      };
    }
  }
  const quoteErr = findQuoteBalanceError(src);
  if (quoteErr) {
    return { ok: false, errors: [quoteErr] };
  }

  const sentences = splitLslSentences(src);
  if (sentences.length === 0 || sentences.every((s) => !s.terminator)) {
    return {
      ok: false,
      errors: [{ line: 1, column: 1, message: "Invalid #lang lsl syntax: missing statement terminator '.' or ':'." }],
    };
  }

  let title = "";
  let subtitle = "";
  let intro = "";
  let design = "";
  let template = "";
  let templatesDir = "";
  let templatePack = "";
  let deploySurface = "";
  let initialRoom = "";
  let defaultAuth = true;
  const routes = [];
  const routeMap = new Map();
  const lockedRoomNames = new Set();
  const modelsMap = new Map();
  const rules = [];
  const allowPolicies = [];
  const initialThings = [];

  for (let i = 0; i < sentences.length; i += 1) {
    const stmt = sentences[i].text;
    const term = sentences[i].terminator;
    if (!stmt) continue;

    let m;
    if ((m = /^Title\s+is\s+"([^"]*)"$/i.exec(stmt))) {
      title = m[1];
    } else if ((m = /^Subtitle\s+is\s+"([^"]*)"$/i.exec(stmt))) {
      subtitle = m[1];
    } else if ((m = /^Intro\s+is\s+"([^"]*)"$/i.exec(stmt))) {
      intro = m[1];
    } else if ((m = /^Design\s+is\s+"([^"]*)"$/i.exec(stmt))) {
      design = m[1].trim().toLowerCase();
    } else if ((m = /^Template\s+is\s+"([^"]*)"$/i.exec(stmt))) {
      template = m[1].trim();
    } else if ((m = /^Templates\s+live\s+in\s+"([^"]*)"$/i.exec(stmt))) {
      templatesDir = m[1].trim();
    } else if ((m = /^Template\s+pack\s+is\s+"([^"]*)"$/i.exec(stmt))) {
      templatePack = m[1].trim().toLowerCase();
    } else if ((m = /^Deploy\s+surface\s+is\s+"([^"]*)"$/i.exec(stmt))) {
      deploySurface = m[1].trim().toLowerCase();
    } else if ((m = /^Deploy\s+as\s+([a-z0-9_-]+)$/i.exec(stmt))) {
      deploySurface = m[1].trim().toLowerCase();
    } else if ((m = /^(?:The\s+)?player\s+starts\s+in\s+(?:the\s+)?(.+)$/i.exec(stmt))) {
      initialRoom = slugifyIdent(m[1], "lobby");
    } else if (/^(?:The\s+)?player\s+starts\s+not\s+authenticated$/i.test(stmt)) {
      defaultAuth = false;
    } else if ((m = /^(?:The\s+)?(.+?)\s+is\s+a\s+(locked\s+)?room\s+at\s+"([^"]+)"$/i.exec(stmt))) {
      const name = m[1].trim();
      const id = slugifyIdent(name, "room");
      const locked = Boolean(m[2]);
      const entry = { id, name, route: m[3].trim(), locked };
      if (!routeMap.has(id)) {
        routeMap.set(id, entry);
        routes.push(entry);
      }
      if (locked) lockedRoomNames.add(id);
    } else if ((m = /^(?:The\s+)?(.+?)\s+is\s+locked$/i.exec(stmt))) {
      lockedRoomNames.add(slugifyIdent(m[1], "room"));
    } else if ((m = /^An?\s+([A-Za-z][A-Za-z0-9_-]*)\s+is\s+a\s+kind\s+of\s+([A-Za-z][A-Za-z0-9_-]*)$/i.exec(stmt))) {
      const kName = m[1].trim().toLowerCase();
      const parent = m[2].trim().toLowerCase();
      if (!modelsMap.has(kName)) {
        modelsMap.set(kName, {
          kind: kName,
          name: kName,
          parent,
          isContent: parent === "content",
          properties: [],
        });
      }
    } else if ((m = /^An?\s+([A-Za-z][A-Za-z0-9_-]*)\s+has\s+(.+)$/i.exec(stmt))) {
      const kName = m[1].trim().toLowerCase();
      const existing = modelsMap.get(kName) || {
        kind: kName,
        name: kName,
        parent: "thing",
        isContent: false,
        properties: [],
      };
      const propRe = /(required\s+|unique\s+)*(text|email|url|slug|date|boolean|number|markdown)\s+called\s+([a-z][a-z0-9-]*)/gi;
      let pm;
      while ((pm = propRe.exec(m[2])) !== null) {
        const quals = (pm[1] || "").toLowerCase();
        existing.properties.push({
          name: pm[3].toLowerCase(),
          type: pm[2].toLowerCase(),
          required: quals.includes("required"),
          unique: quals.includes("unique"),
        });
      }
      modelsMap.set(kName, existing);
    } else if ((m = /^Allow\s+([a-z-]+)\s+to\s+([a-z,\s]+?)\s+(?:an?\s+)?([A-Za-z][A-Za-z0-9_-]*)$/i.exec(stmt))) {
      const actor = m[1].trim().toLowerCase();
      const verbs = m[2]
        .split(/(?:,|\band\b)/i)
        .map((v) => v.trim().toLowerCase())
        .filter(Boolean);
      const target = m[3].trim().toLowerCase();
      allowPolicies.push({
        actor,
        roles: [actor],
        verbs,
        target,
      });
    } else if (
      (m = /^(Before|Check|Instead|Carry out)\s+(?:of\s+)?([a-z]+(?:ing)?)\s+(?:the\s+|an?\s+)?(.+?)(?:\s+when\s+(.+))?$/i.exec(stmt)) &&
      term === ":"
    ) {
      const phase = m[1].toLowerCase().replace(/\s+/g, "-");
      const rawVerb = m[2].toLowerCase();
      const verb =
        rawVerb === "creating"
          ? "create"
          : rawVerb === "updating"
            ? "update"
            : rawVerb === "deleting"
              ? "delete"
              : rawVerb === "examining"
                ? "examine"
                : rawVerb === "entering"
                  ? "enter"
                  : rawVerb;
      const targetName = m[3].trim();
      const condText = (m[4] || "").trim().toLowerCase();
      const nextStmt = sentences[i + 1]?.text || "";
      const isUnauthCond = /player\s+is\s+not\s+authenticated/i.test(condText);
      const refMatch = /\brefuse\s+(\d{3})?\s*(?:with\s+"([^"]*)")?/i.exec(nextStmt);
      const effect = refMatch
        ? ["refuse", Number(refMatch[1] || 403), refMatch[2] || "Refused."]
        : ["say", nextStmt];
      if ((phase === "before" || phase === "check") && verb === "enter" && isUnauthCond && refMatch) {
        lockedRoomNames.add(slugifyIdent(targetName, "room"));
      }
      rules.push({
        id: `rule-${rules.length + 1}`,
        phase,
        verb,
        targetSpec: ["kind", slugifyIdent(targetName, "thing")],
        condition: isUnauthCond ? ["flag-not", "authenticated"] : condText ? ["raw", condText] : null,
        effect,
      });
    } else if (
      (m = /^(?:The\s+)?([A-Za-z][A-Za-z0-9 _'-]*?)\s+is\s+an?\s+([A-Za-z][A-Za-z0-9_-]*)\s+in\s+(?:the\s+)?([A-Za-z][A-Za-z0-9_ -]*?)(?:\s+with\s+(.+))?$/i.exec(
        stmt,
      ))
    ) {
      const thingName = m[1].trim();
      const kind = m[2].trim().toLowerCase();
      const roomName = m[3].trim();
      const props = m[4] ? parseWithClauses(m[4]) : {};
      const thingId = slugifyIdent(thingName, `thing-${initialThings.length + 1}`);
      const roomId = slugifyIdent(roomName, "lobby");
      initialThings.push({
        id: thingId,
        kind,
        name: String(props.title || thingName),
        roomId,
        ownerId: false,
        description: String(props.description || ""),
        portable: kind !== "scenery",
        isContent: Boolean(modelsMap.get(kind)?.isContent),
        properties: props,
      });
    }
  }

  for (const r of routes) {
    if (lockedRoomNames.has(r.id)) {
      r.locked = true;
    }
  }

  const models = Array.from(modelsMap.values());
  const createKinds = models.map((md) => ({
    kind: md.kind,
    label: md.name,
    primaryVerb: "create",
    isContent: md.isContent,
    defaultRoomId: initialRoom || routes[0]?.id || "lobby",
    properties: md.properties,
  }));

  const blueprint = {
    worldId: "custom",
    title: title || "Custom #lang lsl World",
    subtitle,
    intro,
    design,
    template,
    templatesDir,
    templatePack,
    deploySurface,
    defaultMode: createKinds.some((ck) => ck.isContent) ? "browse" : "adventure",
    initialRoom: initialRoom || routes[0]?.id || "lobby",
    defaultAuth,
    routes,
    models,
    createKinds,
    rules,
    allowPolicies,
    initialThings,
    lslSource: src,
  };
  blueprint.allowAnonymousWrite = worldAllowsAnonymousWrite(blueprint);

  return { ok: true, blueprint, errors: [] };
}

// ---------------------------------------------------------------------------
// Generic Anonymous Write Policy Detection (Pure JS, ADR 0017 Compliant)
// ---------------------------------------------------------------------------

function conditionChecksUnauthenticated(cond) {
  if (!cond) return false;
  if (Array.isArray(cond)) {
    const head = String(cond[0] || "").toLowerCase();
    if (head === "flag-not" && String(cond[1] || "").toLowerCase() === "authenticated") {
      return true;
    }
    if (
      head === "flag-is" &&
      String(cond[1] || "").toLowerCase() === "authenticated" &&
      cond[2] === false
    ) {
      return true;
    }
    if (head === "not") {
      const inner = cond[1];
      if (
        Array.isArray(inner) &&
        String(inner[0] || "").toLowerCase() === "flag-is" &&
        String(inner[1] || "").toLowerCase() === "authenticated" &&
        inner[2] === true
      ) {
        return true;
      }
      if (
        Array.isArray(inner) &&
        String(inner[0] || "").toLowerCase() === "flag-true" &&
        String(inner[1] || "").toLowerCase() === "authenticated"
      ) {
        return true;
      }
    }
    return cond.slice(1).some((sub) => conditionChecksUnauthenticated(sub));
  }
  if (typeof cond === "object") {
    return Object.values(cond).some((v) => conditionChecksUnauthenticated(v));
  }
  return false;
}

function effectRefusesAuth(effect) {
  if (!effect) return false;
  if (Array.isArray(effect)) {
    const head = String(effect[0] || "").toLowerCase();
    if (head === "refuse") {
      const code = Number(effect[1]);
      return code === 401 || code === 403 || !Number.isFinite(code);
    }
    return effect.slice(1).some((sub) => effectRefusesAuth(sub));
  }
  return false;
}

function extractRuleTargetKind(targetSpec) {
  if (!targetSpec || targetSpec === "any" || targetSpec === "*") return "*";
  if (Array.isArray(targetSpec)) {
    const head = String(targetSpec[0] || "").toLowerCase();
    if (head === "kind") return String(targetSpec[1] || "").trim().toLowerCase();
    if (head === "id") return `id:${String(targetSpec[1] || "").trim().toLowerCase()}`;
  }
  if (typeof targetSpec === "string") {
    return targetSpec.trim().toLowerCase();
  }
  return "*";
}

function isRuleTargetMatch(ruleTarget, candidateKind) {
  const rt = extractRuleTargetKind(ruleTarget);
  const ck = String(candidateKind || "*").trim().toLowerCase();
  if (rt === "*" || rt === "any" || ck === "*") return true;
  return rt === ck;
}

export function worldAllowsAnonymousWrite(spec) {
  if (!spec || typeof spec !== "object") return false;
  if (spec.allowAnonymousWrite === true) return true;
  if (spec.allowAnonymousWrite === false) return false;

  const bp = spec.blueprint && typeof spec.blueprint === "object" ? spec.blueprint : spec;
  const rules = Array.isArray(bp.rules) ? bp.rules : Array.isArray(spec.rules) ? spec.rules : [];
  const allowPolicies = Array.isArray(bp.allowPolicies)
    ? bp.allowPolicies
    : Array.isArray(spec.allowPolicies)
      ? spec.allowPolicies
      : [];
  const createKinds = Array.isArray(bp.createKinds)
    ? bp.createKinds
    : Array.isArray(spec.createKinds)
      ? spec.createKinds
      : [];
  const models = Array.isArray(bp.models)
    ? bp.models
    : Array.isArray(spec.models)
      ? spec.models
      : [];
  const lslSource = String(bp.lslSource || spec.lslSource || "");

  const contentKinds = new Set();
  for (const ck of createKinds) {
    if (ck && ck.isContent && ck.kind) {
      contentKinds.add(String(ck.kind).trim().toLowerCase());
    }
  }
  for (const m of models) {
    if (m && (m.name === "content" || m.parent === "content")) {
      contentKinds.add(String(m.name).trim().toLowerCase());
    }
  }

  const blockingRules = rules.filter((r) => {
    if (!r || typeof r !== "object") return false;
    const phase = String(r.phase || "").toLowerCase();
    if (phase !== "before" && phase !== "check") return false;
    const verb = String(r.verb || "any").toLowerCase();
    if (verb !== "create" && verb !== "update" && verb !== "any") return false;
    if (!effectRefusesAuth(r.effect)) return false;
    return !r.condition || conditionChecksUnauthenticated(r.condition);
  });

  if (allowPolicies.length > 0) {
    for (const pol of allowPolicies) {
      if (!pol || typeof pol !== "object") continue;
      const roles = Array.isArray(pol.roles)
        ? pol.roles.map((r) => String(r).trim().toLowerCase())
        : [];
      const verbs = Array.isArray(pol.verbs)
        ? pol.verbs.map((v) => String(v).trim().toLowerCase())
        : [];
      const allowsWrite = verbs.includes("create") || verbs.includes("update");
      if (roles.includes("anyone") && allowsWrite) {
        const target = extractRuleTargetKind(pol.target || pol.targetSpec || "*");
        const isBlocked = blockingRules.some(
          (br) =>
            (br.verb === "any" || verbs.includes(String(br.verb || "").toLowerCase())) &&
            isRuleTargetMatch(br.targetSpec, target),
        );
        if (!isBlocked) return true;
      }
    }
  }

  const writeRules = rules.filter((r) => {
    if (!r || typeof r !== "object") return false;
    const phase = String(r.phase || "").toLowerCase();
    if (phase !== "carry-out" && phase !== "instead") return false;
    const verb = String(r.verb || "").toLowerCase();
    return verb === "create" || verb === "update";
  });

  if (writeRules.length > 0) {
    const writablePairs = new Map();
    for (const wr of writeRules) {
      const target = extractRuleTargetKind(wr.targetSpec);
      const verb = String(wr.verb || "").toLowerCase();
      if (
        contentKinds.size > 0 &&
        target !== "*" &&
        !target.startsWith("id:") &&
        !contentKinds.has(target)
      ) {
        continue;
      }
      if (!writablePairs.has(target)) writablePairs.set(target, new Set());
      writablePairs.get(target).add(verb);
    }

    for (const [target, verbs] of writablePairs.entries()) {
      const unblockedCreate =
        verbs.has("create") &&
        !blockingRules.some(
          (br) =>
            (String(br.verb || "any").toLowerCase() === "create" ||
              String(br.verb || "any").toLowerCase() === "any") &&
            isRuleTargetMatch(br.targetSpec, target),
        );
      const unblockedUpdate =
        verbs.has("update") &&
        !blockingRules.some(
          (br) =>
            (String(br.verb || "any").toLowerCase() === "update" ||
              String(br.verb || "any").toLowerCase() === "any") &&
            isRuleTargetMatch(br.targetSpec, target),
        );
      if (unblockedCreate || unblockedUpdate) {
        return true;
      }
    }
    return false;
  }

  if (lslSource) {
    const hasAllowAnyone =
      /^\s*Allow\s+(?:[A-Za-z,\s]+\s+)?anyone\b[^\n.]*\bto\b[^\n.]*\b(?:create|update)\b/im.test(
        lslSource,
      );
    const hasRefuse401 =
      /^\s*(?:Before|Check)\s+(?:creating|updating)\b[^\n:]*when\s+the\s+player\s+is\s+not\s+authenticated[^\n:]*:\s*refuse\b/im.test(
        lslSource,
      );
    if (hasAllowAnyone && !hasRefuse401) return true;
  }

  return false;
}

export function resolveDefaultSiteMode(blueprint, state = null) {
  if (blueprint?.defaultMode === "browse") {
    return "browse";
  }
  const createKinds = Array.isArray(blueprint?.createKinds) ? blueprint.createKinds : [];
  if (createKinds.some((ck) => ck && ck.isContent === true)) {
    return "browse";
  }
  const things = Array.isArray(state?.things) ? state.things : [];
  if (things.some((t) => t && t.isContent === true)) {
    return "browse";
  }
  if (blueprint?.defaultMode === "adventure") {
    return "adventure";
  }
  return "adventure";
}

// ---------------------------------------------------------------------------
// Pure-JS Scene / Sitemap / Vocabulary Builders
// ---------------------------------------------------------------------------

export function buildPureSitemap(state, blueprint = null) {
  const bpRoutes = Array.isArray(blueprint?.routes) ? blueprint.routes : [];
  if (bpRoutes.length > 0) {
    return {
      rooms: bpRoutes.map((r) => ({
        id: r.id,
        name: r.name || r.id,
        route: r.route || `/${r.id}`,
        locked: Boolean(r.locked),
      })),
    };
  }
  const stateRooms = Array.isArray(state?.rooms) ? state.rooms : [];
  if (stateRooms.length > 0) {
    return { rooms: stateRooms };
  }
  const roomId = String(state?.currentRoom || "lobby");
  return {
    rooms: [{ id: roomId, name: roomId, route: `/${roomId}`, locked: false }],
  };
}

export function buildPureScene(state, blueprint = null) {
  const sitemap = buildPureSitemap(state, blueprint);
  const currentRoom = String(state?.currentRoom || blueprint?.initialRoom || sitemap.rooms[0]?.id || "lobby");
  const roomObj =
    sitemap.rooms.find((r) => r.id === currentRoom) || {
      id: currentRoom,
      name: currentRoom,
      route: `/${currentRoom}`,
      locked: false,
    };
  const allThings = Array.isArray(state?.things) ? state.things : [];
  const visibleThings = allThings.filter(
    (t) => t && (t.roomId === currentRoom || (!t.roomId && !t.ownerId)),
  );
  const inventory = allThings.filter((t) => t && t.ownerId === "player");
  const kinds = {};
  for (const ck of Array.isArray(blueprint?.createKinds) ? blueprint.createKinds : []) {
    if (ck?.kind) kinds[ck.kind] = ck;
  }
  return {
    worldId: state?.worldId || blueprint?.worldId || "custom",
    title: state?.title || blueprint?.title || "",
    subtitle: state?.subtitle || blueprint?.subtitle || "",
    intro: state?.intro || blueprint?.intro || "",
    room: roomObj,
    things: visibleThings,
    inventory,
    allThings,
    kinds,
    revisions: state?.revisions && typeof state.revisions === "object" ? state.revisions : {},
    log: Array.isArray(state?.log) ? state.log : [],
  };
}

export function buildPureVocabulary(scene, _blueprint = null) {
  const things = Array.isArray(scene?.things) ? scene.things : [];
  const inventory = Array.isArray(scene?.inventory) ? scene.inventory : [];
  return {
    verbs: ["look", "examine", "travel", "create", "update", "delete", "search", "help", "inventory"],
    "visible-things": things.map((t) => [String(t.id), String(t.name || t.id)]),
    inventory: inventory.map((t) => [String(t.id), String(t.name || t.id)]),
  };
}

// ---------------------------------------------------------------------------
// D1 Snapshots, Normalized Tables & Site Resolution
// ---------------------------------------------------------------------------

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

export async function resolveSiteOrCanonicalTarget(
  env,
  rawTargetId,
  user = null,
  { allowCanonical = false } = {},
) {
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

  const bySlugRows = await env.DB.prepare(
    "SELECT s.*, u.handle AS owner_handle, u.display_name AS owner_display_name FROM sites s JOIN users u ON u.id = s.owner_user_id WHERE s.slug = ? ORDER BY s.updated_at DESC LIMIT 2",
  )
    .bind(lower)
    .all();
  const slugMatches = bySlugRows?.results || [];
  if (slugMatches.length >= 1) {
    return { kind: "site", site: slugMatches[0] };
  }

  if (allowCanonical && SLUG_RE.test(lower)) {
    return { kind: "canonical", worldId: lower };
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
  if (lower === "custom" || SLUG_RE.test(lower)) {
    return lower;
  }
  return null;
}

export function defaultStateForWorld(worldTemplate, blueprint = null) {
  const resolvedTemplate = worldTemplate || getDefaultWorldTemplate();
  const defaults = resolveWorldDefaults(resolvedTemplate, blueprint);
  const initialThings = Array.isArray(blueprint?.initialThings)
    ? structuredClone(blueprint.initialThings)
    : [];
  return {
    worldId: resolvedTemplate,
    currentRoom: defaults.currentRoom,
    things: initialThings,
    relations: {},
    flags: {},
    revisions: {},
    nextId: initialThings.length + 1,
    log: [],
    ...(blueprint?.deploySurface ? { deploySurface: blueprint.deploySurface } : {}),
    ...(blueprint?.design ? { design: blueprint.design } : {}),
    ...(blueprint?.template ? { template: blueprint.template } : {}),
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

export function extractSiteMetaFields(source) {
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

export async function hydrateSiteState(env, siteRow, _userContext = null, lslOverride = null) {
  const worldTemplate = siteRow.world_template || getDefaultWorldTemplate();
  const parsedState = parseStatePayload(siteRow.state_json, worldTemplate);
  const specSource =
    (typeof lslOverride === "string" && lslOverride.trim() ? lslOverride : null) ||
    (await getSiteSpecSource(env, siteRow.id)) ||
    (typeof parsedState?.lslSource === "string" && parsedState.lslSource.trim()
      ? parsedState.lslSource
      : null);

  if (!specSource) {
    return {
      isCompiled: false,
      lslSource: null,
      state: parsedState || defaultStateForWorld(worldTemplate),
      scene: parsedState ? buildPureScene(parsedState, null) : null,
      sitemap: parsedState ? buildPureSitemap(parsedState, null) : null,
      blueprint: null,
      wrapped: null,
    };
  }

  const parsedSpec = validateLslSource(specSource);
  const blueprint = parsedSpec.ok ? parsedSpec.blueprint : null;
  const baseState = parsedState || defaultStateForWorld(worldTemplate, blueprint);
  if (blueprint && (!Array.isArray(baseState.things) || baseState.things.length === 0) && blueprint.initialThings?.length) {
    baseState.things = structuredClone(blueprint.initialThings);
  }
  const preservedMeta = extractSiteMetaFields(baseState);
  const state = {
    ...stripTransientSessionFlags(baseState),
    ...preservedMeta,
  };
  const sitemap = buildPureSitemap(state, blueprint);
  const scene = buildPureScene(state, blueprint);

  return {
    isCompiled: true,
    lslSource: specSource,
    wrapped: null,
    state,
    scene,
    sitemap,
    blueprint,
  };
}

function validateKindFields(kindName, payload, blueprint, { isCreate = false } = {}) {
  const body = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
  const createKinds = Array.isArray(blueprint?.createKinds) ? blueprint.createKinds : [];
  const kd = createKinds.find(
    (c) => c && String(c.kind || "").toLowerCase() === String(kindName || "").toLowerCase(),
  );
  if (!kd || !Array.isArray(kd.properties)) return null;

  for (const pd of kd.properties) {
    const pName = String(pd?.name || "").trim();
    if (!pName) continue;
    const val = body[pName] ?? body.properties?.[pName];
    if (isCreate && pd.required && (val === undefined || val === null || String(val).trim() === "")) {
      return { ok: false, status: 422, error: `Missing required ${pName} field.` };
    }
    if (val === undefined || val === null || val === "") continue;
    const pType = String(pd.type || "text").toLowerCase();
    if (pType === "email" && !EMAIL_RE.test(String(val).trim())) {
      return { ok: false, status: 422, error: `Invalid email address for '${pName}'.` };
    }
    if (pType === "url") {
      try {
        const u = new URL(String(val).trim());
        if (u.protocol !== "https:" && u.protocol !== "http:") {
          return { ok: false, status: 422, error: `Invalid URL protocol for '${pName}'.` };
        }
      } catch {
        return { ok: false, status: 422, error: `Invalid URL for '${pName}'.` };
      }
    }
  }
  return null;
}

export function applyStructuredAction(
  state,
  { verb, direct, indirect, payload },
  userContext = null,
  blueprint = null,
) {
  const cleanVerb = String(verb || "").trim().toLowerCase();
  const body = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
  const nextState = structuredClone(state || defaultStateForWorld("custom", blueprint));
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
    const fieldErr = validateKindFields(rawKind, body, blueprint, { isCreate: true });
    if (fieldErr) return fieldErr;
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
    const kindDef = Array.isArray(blueprint?.createKinds)
      ? blueprint.createKinds.find((ck) => ck && ck.kind === rawKind.toLowerCase())
      : null;
    nextState.things.push({
      id,
      kind: rawKind.toLowerCase(),
      name: rawName,
      roomId:
        body.roomId !== undefined
          ? body.roomId
          : typeof indirect === "string" && indirect.trim()
            ? indirect.trim()
            : nextState.currentRoom,
      ownerId: body.ownerId !== undefined ? body.ownerId : userContext?.id ? String(userContext.id) : false,
      properties,
      description: typeof body.description === "string" ? body.description : "",
      portable: typeof body.portable === "boolean" ? body.portable : false,
      ...(kindDef?.isContent ? { isContent: true } : {}),
    });
    messages.push(`Created ${rawKind} "${rawName}" (${id}).`);
    diffs.push({ type: "create", id, kind: rawKind });
    return { ok: true, status: 201, state: nextState, messages, diffs };
  } else if (cleanVerb === "update") {
    const targetKey = String(direct || body.id || "").trim();
    if (!targetKey) return { ok: false, status: 400, error: "Target id or name is required for update." };
    const idx = nextState.things.findIndex(
      (item) =>
        item &&
        (item.id === targetKey ||
          (typeof item.name === "string" && item.name.toLowerCase() === targetKey.toLowerCase()) ||
          (typeof item.properties?.slug === "string" &&
            item.properties.slug.toLowerCase() === targetKey.toLowerCase())),
    );
    if (idx === -1) return { ok: false, status: 404, error: `Target '${targetKey}' not found in site state.` };
    const current = nextState.things[idx];
    const fieldErr = validateKindFields(current.kind, body, blueprint, { isCreate: false });
    if (fieldErr) return fieldErr;
    const existingList = Array.isArray(nextState.revisions[current.id]) ? nextState.revisions[current.id] : [];
    nextState.revisions[current.id] = [
      {
        version: existingList.length + 1,
        name: current.name,
        properties: copySafeProperties({}, current.properties),
        timestamp: new Date().toISOString(),
      },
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
      (item) =>
        item &&
        (item.id === targetKey ||
          (typeof item.name === "string" && item.name.toLowerCase() === targetKey.toLowerCase())),
    );
    if (idx === -1) return { ok: false, status: 404, error: `Target '${targetKey}' not found in site state.` };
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
  } else if (cleanVerb === "look" || cleanVerb === "examine" || cleanVerb === "help" || cleanVerb === "inventory" || cleanVerb === "search" || cleanVerb === "use" || !cleanVerb) {
    messages.push(
      cleanVerb === "use"
        ? `Used ${String(direct || body.id || "item").trim()}.`
        : `Room ${nextState.currentRoom} (${nextState.things.length} records).`,
    );
  } else {
    return { ok: false, status: 400, error: `Unsupported site action verb '${cleanVerb}'.` };
  }

  for (const msg of messages) nextState.log.push(msg);
  if (nextState.log.length > 50) nextState.log = nextState.log.slice(-50);
  return { ok: true, status: 200, state: nextState, messages, diffs };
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
    staticBuiltAt: row.static_built_at || null,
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
    "SELECT id, owner_user_id, slug, title, world_template, published, version, parent_site_id, parent_version, upstream_kind, visibility, published_revision_id, static_built_at, quarantined_at, quarantine_reason, created_at, updated_at FROM sites WHERE owner_user_id = ? ORDER BY updated_at DESC, created_at DESC",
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
              s.parent_site_id, s.parent_version, s.upstream_kind, s.visibility, s.published_revision_id, s.static_built_at, s.updated_at, s.created_at
       FROM sites s
       JOIN users u ON u.id = s.owner_user_id
       WHERE s.published = 1 AND s.visibility = 'public' AND s.quarantined_at IS NULL
         AND (LOWER(s.title) LIKE ? OR LOWER(s.slug) LIKE ? OR LOWER(u.handle) LIKE ?)
       ORDER BY s.updated_at DESC, s.created_at DESC
       LIMIT ?`
    : `SELECT s.id, s.owner_user_id, u.handle, u.display_name, s.slug, s.title, s.world_template, s.published, s.version,
              s.parent_site_id, s.parent_version, s.upstream_kind, s.visibility, s.published_revision_id, s.static_built_at, s.updated_at, s.created_at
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
    staticBuiltAt: row.static_built_at || null,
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
      { ok: false, status: 400, error: "Unsupported world_template. Provide a valid world slug or 'custom'." },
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
    compiledSpecResult = validateLslSource(rawLslSource);
    if (!compiledSpecResult.ok) {
      const errs = compiledSpecResult.errors || [];
      const firstMsg = errs[0] ? `Line ${errs[0].line}:${errs[0].column} ${errs[0].message}` : "Invalid #lang lsl source.";
      return jsonResponse({ ok: false, status: 422, error: firstMsg, errors: errs }, 422);
    }
  }

  let parsedState;
  const hasExplicitState = body.state_json !== undefined || body.state !== undefined;
  if (hasExplicitState) {
    parsedState = parseStatePayload(body.state_json ?? body.state, worldTemplate, compiledSpecResult?.blueprint);
    if (!parsedState) return jsonResponse({ ok: false, status: 400, error: "state_json must be a valid JSON object." }, 400);
    if (hasLslSource && !parsedState.lslSource) parsedState.lslSource = rawLslSource;
  } else {
    parsedState = defaultStateForWorld(worldTemplate, compiledSpecResult?.blueprint);
    if (hasLslSource) parsedState.lslSource = rawLslSource;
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
  let compiledNewSpec = null;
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
    compiledNewSpec = validateLslSource(rawNewLsl);
    if (!compiledNewSpec.ok) {
      const errs = compiledNewSpec.errors || [];
      const firstMsg = errs[0] ? `Line ${errs[0].line}:${errs[0].column} ${errs[0].message}` : "Invalid #lang lsl source.";
      return jsonResponse({ ok: false, status: 422, error: firstMsg, errors: errs }, 422);
    }
    newLslSource = rawNewLsl;
  }

  const existingSpecSource = newLslSource || (await getSiteSpecSource(env, siteRow.id));
  const activeSpecCheck = existingSpecSource ? validateLslSource(existingSpecSource) : null;
  const activeBlueprint = compiledNewSpec?.blueprint || activeSpecCheck?.blueprint || null;
  let nextState = parseStatePayload(siteRow.state_json, nextWorldTemplate, activeBlueprint) || defaultStateForWorld(nextWorldTemplate, activeBlueprint);

  let messages = [];
  let diffs = [];
  let engineScene = null;
  let engineBlueprint = activeBlueprint;

  if (body.state_json !== undefined || body.state !== undefined) {
    const snapshot = parseStatePayload(body.state_json ?? body.state, nextWorldTemplate, activeBlueprint);
    if (!snapshot) return jsonResponse({ ok: false, status: 400, error: "state_json must be a valid JSON object." }, 400);
    if (newLslSource && !snapshot.lslSource) snapshot.lslSource = newLslSource;
    nextState = snapshot;
    messages = ["Site snapshot saved."];
    diffs = [{ type: "snapshot", slug }];
  } else if (newLslSource && body.command === undefined && body.verb === undefined) {
    nextState = defaultStateForWorld(nextWorldTemplate, activeBlueprint);
    nextState.lslSource = newLslSource;
    engineScene = buildPureScene(nextState, activeBlueprint);
    if (body.title === undefined && activeBlueprint?.title) nextTitle = activeBlueprint.title.slice(0, 120);
    messages = ["Validated and saved #lang lsl specification."];
    diffs = [{ type: "spec", slug }];
  } else if (body.command !== undefined) {
    if (!existingSpecSource && !nextState?.lslSource) {
      return jsonResponse({ ok: false, status: 400, error: "Unable to initialize world runtime for site action." }, 400);
    }
    const parts = String(body.command).trim().split(/\s+/);
    const cmdVerb = (parts[0] || "look").toLowerCase();
    const cmdDirect = parts.slice(1).join(" ");
    const applied = applyStructuredAction(
      nextState,
      { verb: cmdVerb, direct: cmdDirect, indirect: false, payload: {} },
      user,
      activeBlueprint,
    );
    if (!applied.ok) return jsonResponse({ ok: false, status: applied.status, error: applied.error }, applied.status);
    nextState = applied.state;
    messages = applied.messages;
    diffs = applied.diffs;
    engineScene = buildPureScene(nextState, activeBlueprint);
  } else if (body.verb !== undefined) {
    const applied = applyStructuredAction(
      nextState,
      { verb: body.verb, direct: body.direct, indirect: body.indirect, payload: body.payload },
      user,
      activeBlueprint,
    );
    if (!applied.ok) return jsonResponse({ ok: false, status: applied.status, error: applied.error }, applied.status);
    nextState = applied.state;
    messages = applied.messages;
    diffs = applied.diffs;
    engineScene = buildPureScene(nextState, activeBlueprint);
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
  const customReadableFn =
    typeof engine?.isThingReadable === "function" ? engine.isThingReadable : null;
  const canGuestReadThing = (t) => {
    if (!t || typeof t !== "object") return false;
    const pubVal = t.properties?.published ?? t.props?.published;
    if (pubVal === false) return false;
    if (hydrated.wrapped && customReadableFn && t.id) {
      return Boolean(customReadableFn(hydrated.wrapped, String(t.id)));
    }
    if (t.roomId && lockedRoomIds.has(String(t.roomId))) return false;
    if (pubVal === true) return true;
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

  const hydrated = await hydrateSiteState(env, row, null);
  await ensureLazyNormalizedBackfill(env, row, hydrated.state);
  const filtered = filterPublicSiteData({
    wrapped: null,
    state: hydrated.state,
    sitemap: hydrated.sitemap,
    scene: hydrated.scene,
  });
  return {
    row,
    specSource: hydrated.lslSource,
    state: filtered.state,
    sitemap: hydrated.sitemap,
    blueprint: hydrated.blueprint,
  };
}

function canUsePublicEdgeCache(request) {
  if (typeof caches === "undefined" || !caches?.default) return false;
  const cookieHeader = request?.headers?.get?.("cookie") || "";
  if (cookieHeader.includes("lsl_session=")) return false;
  return request?.method?.toUpperCase?.() === "GET";
}

function withPublicCacheHeaders(response, siteRow, maxAgeSeconds = 15) {
  const headers = new Headers(response.headers);
  const etag = `W/"site-${siteRow.id}-v${Number(siteRow.version ?? 1)}"`;
  headers.set("Cache-Control", `public, max-age=${maxAgeSeconds}, stale-while-revalidate=60`);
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
        staticBuiltAt: row.static_built_at || null,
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

function mimeForStaticPath(relPath) {
  const lower = String(relPath || "").toLowerCase();
  if (lower.endsWith(".html")) return "text/html; charset=utf-8";
  if (lower.endsWith(".css")) return "text/css; charset=utf-8";
  if (lower.endsWith(".js")) return "application/javascript; charset=utf-8";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".json")) return "application/json; charset=utf-8";
  if (lower.endsWith(".xml")) return "application/xml; charset=utf-8";
  if (lower.endsWith(".txt")) return "text/plain; charset=utf-8";
  if (lower.endsWith(".webmanifest")) return "application/manifest+json; charset=utf-8";
  return "application/octet-stream";
}

function buildStaticCandidatePaths(rawSubPath) {
  const clean = String(rawSubPath || "").replace(/^\/+/, "");
  if (!clean) {
    return ["index.html"];
  }
  const pMatch = /^p\/([^/]+)\/?$/i.exec(clean);
  if (pMatch) {
    const rec = pMatch[1];
    if (rec.toLowerCase().endsWith(".html")) {
      return [`p/${rec}`, rec];
    }
    return [`p/${rec}.html`, `${rec}.html`];
  }
  if (clean.endsWith("/")) {
    return [`${clean}index.html`];
  }
  const lastSeg = clean.split("/").pop() || "";
  if (lastSeg.includes(".")) {
    return [clean];
  }
  return [clean, `${clean}.html`, `${clean}/index.html`];
}

function isSafeSubPath(subPath) {
  if (!subPath) return true;
  if (subPath.includes("\0") || subPath.includes("\\")) return false;
  const parts = subPath.split("/").filter((p) => p.length > 0);
  return !parts.some((p) => p === "." || p === ".." || p.startsWith("."));
}

export async function handleServeUserSite(request, env, rawHandle, rawSlug, rawSubPath = "") {
  const decodedHandle = safeDecodeURIComponent(rawHandle);
  const decodedSlug = safeDecodeURIComponent(rawSlug);
  const decodedSub = safeDecodeURIComponent(rawSubPath);
  if (decodedHandle === null || decodedSlug === null || decodedSub === null) {
    return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
  }
  const handle = decodedHandle.trim().toLowerCase();
  const slug = decodedSlug.trim().toLowerCase();
  if (!HANDLE_RE.test(handle) || !SLUG_RE.test(slug)) {
    return jsonResponse({ ok: false, status: 404, error: "Site not found." }, 404);
  }
  if (!isSafeSubPath(decodedSub)) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid path." }, 400);
  }

  await ensureNormalizedSchema(env.DB);
  const row = await env.DB.prepare(
    "SELECT s.*, u.handle, u.display_name FROM sites s JOIN users u ON u.id = s.owner_user_id WHERE u.handle = ? AND s.slug = ?",
  )
    .bind(handle, slug)
    .first();
  if (!row) {
    return jsonResponse({ ok: false, status: 404, error: "Site not found." }, 404);
  }
  if (row.quarantined_at) {
    return jsonResponse(
      {
        ok: false,
        status: 451,
        error: "Quarantined",
        quarantined: true,
        quarantine_reason: row.quarantine_reason || "Quarantined by moderation.",
      },
      451,
    );
  }

  const isRestricted = !row.published || row.visibility === "private";
  const cookieHeader = request.headers?.get?.("cookie") || "";
  const sessionUser =
    isRestricted || cookieHeader.includes("lsl_session=")
      ? await getSessionUser(request, env)
      : null;
  const isOwnerOrAdmin = Boolean(
    sessionUser &&
      (sessionUser.id === row.owner_user_id ||
        sessionUser.role === "admin" ||
        sessionUser.role === "super_admin"),
  );

  if (row.visibility === "private") {
    if (!sessionUser) {
      const res = jsonResponse(
        { ok: false, status: 401, error: "Authentication required for private site." },
        401,
      );
      res.headers.set("Cache-Control", "private, no-store");
      return res;
    }
    if (!isOwnerOrAdmin) {
      const res = jsonResponse(
        { ok: false, status: 403, error: "Forbidden: private site." },
        403,
      );
      res.headers.set("Cache-Control", "private, no-store");
      return res;
    }
  } else if (!row.published && !isOwnerOrAdmin) {
    const res = jsonResponse({ ok: false, status: 404, error: "Published site not found." }, 404);
    res.headers.set("Cache-Control", "private, no-store");
    return res;
  }

  const url = new URL(request.url);
  const accept = (request.headers?.get?.("accept") || "").toLowerCase();
  const wantsJson =
    url.searchParams.get("format") === "json" ||
    (accept.includes("application/json") && !accept.includes("text/html"));

  if (wantsJson) {
    const hydrated = await hydrateSiteState(env, row, isOwnerOrAdmin ? sessionUser : null);
    await ensureLazyNormalizedBackfill(env, row, hydrated.state);
    const outHydrated = isOwnerOrAdmin
      ? hydrated
      : filterPublicSiteData({
          wrapped: null,
          state: hydrated.state,
          sitemap: hydrated.sitemap,
          scene: hydrated.scene,
        });

    const pRecMatch = /^p\/([^/]+)\/?$/i.exec(String(decodedSub || "").replace(/^\/+/, ""));
    if (pRecMatch) {
      const targetKey = pRecMatch[1].trim().toLowerCase();
      const things = Array.isArray(outHydrated.state?.things) ? outHydrated.state.things : [];
      const record = things.find(
        (t) =>
          t &&
          (String(t.properties?.slug || "").toLowerCase() === targetKey ||
            String(t.id || "").toLowerCase() === targetKey),
      );
      if (!record) {
        return jsonResponse({ ok: false, status: 404, error: "Record not found." }, 404);
      }
      const resHeaders = {};
      if (row.visibility === "unlisted") resHeaders["X-Robots-Tag"] = "noindex, nofollow";
      const recRes = jsonResponse(
        {
          ok: true,
          status: 200,
          handle: row.handle,
          slug: row.slug,
          record,
          updatedAt: row.updated_at,
        },
        200,
        resHeaders,
      );
      if (isRestricted) recRes.headers.set("Cache-Control", "private, no-store");
      return recRes;
    }

    const jsonHeaders = {};
    if (row.visibility === "unlisted") jsonHeaders["X-Robots-Tag"] = "noindex, nofollow";
    const jsonRes = jsonResponse(
      {
        ok: true,
        status: 200,
        handle: row.handle,
        author: row.display_name,
        slug: row.slug,
        title: row.title,
        worldTemplate: row.world_template,
        visibility: row.visibility || "unlisted",
        published: Boolean(row.published),
        staticBuiltAt: row.static_built_at || null,
        state: outHydrated.state,
        ...(hydrated.lslSource ? { lslSource: hydrated.lslSource } : {}),
        ...(hydrated.sitemap ? { sitemap: hydrated.sitemap } : {}),
        ...(hydrated.blueprint ? { blueprint: hydrated.blueprint } : {}),
        updatedAt: row.updated_at,
      },
      200,
      jsonHeaders,
    );
    if (isRestricted) {
      jsonRes.headers.set("Cache-Control", "private, no-store");
      return jsonRes;
    }
    if (row.visibility === "public") {
      return withPublicCacheHeaders(jsonRes, row, 60);
    }
    return jsonRes;
  }

  // Static R2 artifact serving (ZERO V8 HTML SSR)
  if (env?.SITE_ASSETS && typeof env.SITE_ASSETS.get === "function") {
    const candidates = buildStaticCandidatePaths(decodedSub);
    for (const relPath of candidates) {
      const r2Key = `sites/${row.owner_user_id}/${row.slug}/static/${relPath}`;
      const obj = await env.SITE_ASSETS.get(r2Key).catch(() => null);
      if (!obj) continue;

      const contentType = obj.httpMetadata?.contentType || mimeForStaticPath(relPath);
      const headers = new Headers();
      headers.set("Content-Type", contentType);
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("Referrer-Policy", "no-referrer");

      const baseMime = contentType.split(";")[0].trim().toLowerCase();
      if (baseMime === "text/html") {
        headers.set(
          "Content-Security-Policy",
          obj.customMetadata?.csp === "self" ? CSP_HEADER : NO_JS_CSP_HEADER,
        );
      } else if (baseMime === "image/svg+xml") {
        headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
      }

      if (isRestricted) {
        headers.set("Cache-Control", "private, no-store");
      } else if (row.visibility === "unlisted") {
        headers.set("X-Robots-Tag", "noindex, nofollow");
        headers.set("Cache-Control", "private, no-cache");
      } else {
        headers.set("Cache-Control", "public, max-age=60");
      }

      return new Response(obj.body, { status: 200, headers });
    }
  }

  const studioUrl = `/index.html?site=@${encodeURIComponent(row.handle)}/${encodeURIComponent(row.slug)}`;
  const notFoundHeaders = isRestricted ? { "Cache-Control": "private, no-store" } : {};
  return jsonResponse(
    {
      ok: false,
      status: 404,
      code: row.static_built_at ? "STATIC_ASSET_NOT_FOUND" : "STATIC_NOT_BUILT",
      error: row.static_built_at
        ? "Static asset not found."
        : "No static build uploaded for this site.",
      studioUrl,
    },
    404,
    notFoundHeaders,
  );
}

export async function handlePublicUserSite(request, env, rawHandle, rawSlug) {
  return handleServeUserSite(request, env, rawHandle, rawSlug, "");
}

export async function handlePublicUserArticle(request, env, rawHandle, rawSlug, rawRecordSlug) {
  const decRec = safeDecodeURIComponent(rawRecordSlug);
  if (decRec === null) {
    return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
  }
  return handleServeUserSite(request, env, rawHandle, rawSlug, `p/${decRec}`);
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

  const execRes = applyStructuredAction(
    hydrated.state,
    { verb, direct, indirect: null, payload },
    { id: "anonymous", handle: "guest", role: "anonymous" },
    hydrated.blueprint,
  );
  if (!execRes?.ok) {
    const errStatus = Number(execRes?.status || 422);
    return jsonResponse(
      { ok: false, status: errStatus, error: execRes?.error || "Wiki edit refused." },
      errStatus,
    );
  }

  const nextState = stripTransientSessionFlags(execRes.state);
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

// ---------------------------------------------------------------------------
// Pure-JS RSS 2.0 Feed Emitter (Zero V8 HTML SSR / Zero RacketScript runtime)
// ---------------------------------------------------------------------------

export function escapeXml(raw) {
  return String(raw ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function isCommentRecord(item) {
  if (!item || typeof item !== "object") return false;
  const kind = String(item.kind || "").trim().toLowerCase();
  if (kind === "comment" || kind === "reply") return true;
  const props = item.properties || item.props || {};
  const hasTarget = Boolean(
    props["target-slug"] || props.targetSlug || props["post-slug"] || props.postSlug,
  );
  return hasTarget && kind !== "post" && kind !== "article" && kind !== "wikipage" && kind !== "page";
}

function toRfc2822Date(rawDate, fallback = new Date()) {
  if (typeof rawDate === "string" && rawDate.trim()) {
    const parsed = Date.parse(rawDate.trim());
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toUTCString();
    }
  }
  return fallback.toUTCString();
}

function plainTextExcerpt(item) {
  const props = item?.properties || item?.props || {};
  const body = String(props.body || props.summary || props.message || item?.description || "");
  if (!body) return "";
  return body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[#>*_`~]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 280);
}

export function renderSiteRssXml({
  title = "Published LSL Site",
  subtitle = "",
  intro = "",
  siteUrl = "",
  feedUrl = "",
  updatedAt = "",
  items = [],
} = {}) {
  const safeSiteUrl = String(siteUrl || "").trim() || "https://example.org/";
  const safeFeedUrl = String(feedUrl || "").trim() || `${safeSiteUrl.replace(/\/+$/, "")}/feed.xml`;
  const buildDate = toRfc2822Date(updatedAt, new Date(Date.UTC(2026, 0, 1, 0, 0, 0)));
  const channelDesc = String(subtitle || intro || `${title} feed`).trim();

  const publicContent = (Array.isArray(items) ? items : []).filter((item) => {
    if (!item || typeof item !== "object" || isCommentRecord(item)) return false;
    const props = item.properties || item.props || {};
    if (props.published === false) return false;
    return Boolean(
      item.isContent === true ||
        typeof props.body === "string" ||
        typeof props.summary === "string" ||
        typeof props.message === "string",
    );
  });

  const itemXml = publicContent
    .slice(0, 50)
    .map((item) => {
      const props = item.properties || item.props || {};
      const itemTitle = String(props.title || item.name || item.id || "Untitled").trim();
      const rawSlug = String(props.slug || item.slug || item.id || "entry")
        .trim()
        .replace(/^\/+/, "");
      const link = String(
        props.link && /^https?:\/\//i.test(String(props.link))
          ? props.link
          : `${safeSiteUrl.replace(/\/+$/, "")}/p/${encodeURIComponent(rawSlug)}`,
      );
      const pubDate = toRfc2822Date(
        props["published-on"] || props.publishedOn || props["posted-on"] || updatedAt,
        new Date(Date.UTC(2026, 0, 1, 0, 0, 0)),
      );
      const summary = plainTextExcerpt(item) || String(item.description || itemTitle);
      return `    <item>
      <title>${escapeXml(itemTitle)}</title>
      <link>${escapeXml(link)}</link>
      <guid isPermaLink="true">${escapeXml(link)}</guid>
      <pubDate>${escapeXml(pubDate)}</pubDate>
      <description>${escapeXml(summary)}</description>
    </item>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(title)}</title>
    <link>${escapeXml(safeSiteUrl)}</link>
    <description>${escapeXml(channelDesc)}</description>
    <atom:link href="${escapeXml(safeFeedUrl)}" rel="self" type="application/rss+xml" />
    <lastBuildDate>${escapeXml(buildDate)}</lastBuildDate>
${itemXml}
  </channel>
</rss>
`;
}

export async function handlePublicSiteFeed(request, env, rawHandle, rawSlug) {
  const resolved = await resolvePublicSiteRow(env, rawHandle, rawSlug);
  if (resolved.errorResponse) return resolved.errorResponse;
  const { row, state, blueprint } = resolved;

  let items = Array.isArray(state?.things) ? state.things : [];
  if (items.length === 0 && env?.DB) {
    const recRows = await env.DB.prepare(
      "SELECT record_id, kind, name, slug, room_id, owner_id, description, properties_json FROM site_records WHERE site_id = ?",
    )
      .bind(row.id)
      .all()
      .catch(() => ({ results: [] }));
    items = (recRows?.results || []).map((r) => {
      let props = {};
      try {
        props = JSON.parse(r.properties_json || "{}");
      } catch {
        props = {};
      }
      return {
        id: r.record_id,
        kind: r.kind,
        name: r.name,
        slug: r.slug,
        roomId: r.room_id,
        ownerId: r.owner_id,
        description: r.description,
        properties: props,
      };
    });
  }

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
    items,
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
  return /^\s*Allow\s+anyone\s+to\s+create\s+(?:a\s+)?Comment\s*\./im.test(String(specSource || ""));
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
  const createKinds = Array.isArray(hydrated.blueprint?.createKinds) ? hydrated.blueprint.createKinds : [];
  const commentCk =
    createKinds.find((ck) => String(ck?.kind || "").toLowerCase() === "comment") ||
    createKinds.find((ck) =>
      Array.isArray(ck?.properties) &&
      ck.properties.some((p) => ["target-slug", "post-slug", "parent-slug"].includes(String(p?.name || "").toLowerCase())),
    );
  const commentKind = commentCk?.kind || "comment";
  const propNames = new Set((commentCk?.properties || []).map((p) => String(p?.name || "").toLowerCase()));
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
    published: true,
  };

  const execRes = applyStructuredAction(
    hydrated.state,
    { verb: "create", direct: commentKind, indirect: null, payload },
    { id: "anonymous", handle: "guest", role: "anonymous" },
    hydrated.blueprint,
  );
  if (!execRes?.ok) {
    const errStatus = Number(execRes?.status || 422);
    return jsonResponse(
      { ok: false, status: errStatus, error: execRes?.error || "Comment refused." },
      errStatus,
    );
  }

  const nextState = stripTransientSessionFlags(execRes.state);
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
  validateLslSource,
  buildPureSitemap,
  buildPureScene,
  buildPureVocabulary,
  applyStructuredAction,
};
