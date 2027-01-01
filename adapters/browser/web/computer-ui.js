/**
 * Schema-Driven 5-Tab Diegetic Terminal Interface:
 * 1. Form View (FileMaker Browse / Find / Layout)
 * 2. Datasheet View (live filterable/sortable table over Kinds & Relations)
 * 3. Live Web / Template (Dreamweaver-style TAL/METAL preview & template editor)
 * 4. Card Spec (HyperCard #lang lsl & rulebook editor + Patch Inbox)
 * 5. CRT Shell (Connection Machine CRT, 1996 Web, and interactive CLI REPL)
 *
 * Strictly generic over scene IR (`scene.blueprint`, `scene.entities`,
 * `scene.recordsByKind`, `scene.allThings`, `scene.room`, `scene.flags`,
 * `scene.design`) with zero hardcoded worldIds, roomIds, or entityIds (ADR 0017).
 * Zero HTML string injection sinks: all UI nodes are built via pure DOM APIs
 * and `srcdoc` fallback markup uses strict `escapeHtml`.
 */

import {
  BASE_ABSTRACT_KINDS,
  findAuthUnlockThing,
  formatRuleSexpr,
  humanizePropName,
  installDialogLightDismiss,
  isSafeHttpUrl,
  isSafeMailto,
  resolveCreateVerbForKind,
} from "./modes/helpers.js";

const TABS = [
  { id: "form", label: "Form View" },
  { id: "datasheet", label: "Datasheet View" },
  { id: "modern", label: "Live Web / Template" },
  { id: "spec", label: "Card Spec" },
  { id: "vintage", label: "CRT Shell" },
];

const TAB_ALIASES = {
  template: "modern",
  shell: "vintage",
};

const FORM_MODES = [
  { id: "browse", label: "Browse" },
  { id: "find", label: "Find" },
  { id: "layout", label: "Layout" },
];

const INTERNAL_RECORD_KEYS = new Set([
  "id",
  "kind",
  "roomId",
  "ownerId",
  "isContent",
  "properties",
  "props",
  "portable",
  "published",
  "locked",
]);

/**
 * Strict HTML and attribute escaping helper.
 */
export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getPropTypeNormalized(propDef) {
  return String(propDef?.type || "text").trim().toLowerCase() || "text";
}

function normalizePropertyDef(propDef) {
  const name = String(propDef?.name || "").trim();
  if (!name) return null;
  return {
    name,
    label: String(propDef?.label || humanizePropName(name)),
    type: getPropTypeNormalized(propDef),
    required: Boolean(propDef?.required),
    unique: Boolean(propDef?.unique),
    default: propDef?.default,
  };
}

function collectRawSceneEntities(scene) {
  const collected = [];
  if (scene?.recordsByKind && typeof scene.recordsByKind === "object") {
    for (const [kindKey, list] of Object.entries(scene.recordsByKind)) {
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (item && typeof item === "object") {
          collected.push({ ...item, kind: item.kind || kindKey });
        }
      }
    }
  }
  if (Array.isArray(scene?.entities)) {
    for (const item of scene.entities) {
      if (item && typeof item === "object") {
        collected.push(item);
      }
    }
  } else if (scene?.entities && typeof scene.entities === "object") {
    for (const item of Object.values(scene.entities)) {
      if (item && typeof item === "object") {
        collected.push(item);
      }
    }
  }
  if (Array.isArray(scene?.allThings)) {
    for (const item of scene.allThings) {
      if (item && typeof item === "object") {
        collected.push(item);
      }
    }
  }
  return collected;
}

/**
 * Normalize a record from either nested `.properties` IR or flat entity shape.
 */
export function normalizeComputerRecord(raw, fallbackKind = "") {
  if (!raw || typeof raw !== "object") return null;
  const nestedProps =
    raw.properties && typeof raw.properties === "object" && !Array.isArray(raw.properties)
      ? raw.properties
      : raw.props && typeof raw.props === "object" && !Array.isArray(raw.props)
        ? raw.props
        : {};
  const flatProps = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!INTERNAL_RECORD_KEYS.has(k) && v !== undefined) {
      flatProps[k] = v;
    }
  }
  const mergedProps = { ...flatProps, ...nestedProps };
  if (raw.name !== undefined && mergedProps.name === undefined && mergedProps.title === undefined) {
    mergedProps.name = raw.name;
  }
  if (raw.description !== undefined && mergedProps.description === undefined) {
    mergedProps.description = raw.description;
  }
  const id = String(raw.id || mergedProps.slug || mergedProps.name || "").trim();
  const kind = String(raw.kind || fallbackKind || "thing").trim();
  const displayName = String(
    mergedProps.title ?? mergedProps.name ?? raw.name ?? mergedProps.role ?? id ?? "Untitled",
  );
  const description = String(
    mergedProps.description ?? mergedProps.summary ?? raw.description ?? "",
  );
  return {
    id,
    kind,
    name: displayName,
    description,
    roomId: raw.roomId ? String(raw.roomId) : null,
    ownerId: raw.ownerId ? String(raw.ownerId) : null,
    isContent: Boolean(raw.isContent),
    published:
      typeof mergedProps.published === "boolean"
        ? mergedProps.published
        : typeof raw.published === "boolean"
          ? raw.published
          : undefined,
    properties: mergedProps,
  };
}

function inferPropertiesFromRecords(records) {
  const seen = new Map();
  for (const rec of records) {
    const props = rec?.properties || {};
    for (const [key, val] of Object.entries(props)) {
      if (seen.has(key)) continue;
      let inferredType = "text";
      if (typeof val === "boolean") inferredType = "boolean";
      else if (typeof val === "number") inferredType = "number";
      else if (key === "body" || key === "summary" || key === "notes") inferredType = "markdown";
      seen.set(key, {
        name: key,
        label: humanizePropName(key),
        type: inferredType,
        required: false,
        unique: false,
        default: undefined,
      });
    }
  }
  return Array.from(seen.values());
}

/**
 * Derive normalized kind schema descriptors from scene/blueprint IR.
 */
export function resolveComputerKinds(scene = {}, blueprint = null) {
  const activeBp = blueprint || scene?.blueprint || null;
  const rawCreateKinds =
    Array.isArray(activeBp?.createKinds) && activeBp.createKinds.length > 0
      ? activeBp.createKinds
      : Array.isArray(scene?.createKinds) && scene.createKinds.length > 0
        ? scene.createKinds
        : [];
  const rawModels = Array.isArray(activeBp?.models)
    ? activeBp.models
    : Object.values(scene?.kinds || {});

  const byKind = new Map();

  const registerKind = (entry, fallbackPrimaryVerb = "create") => {
    const kindName = String(entry?.kind || entry?.name || "").trim();
    if (!kindName || kindName === "map" || entry?.parent === "map") return;
    const existing = byKind.get(kindName);
    const rawProps = Array.isArray(entry?.properties) ? entry.properties : [];
    const propMap = new Map((existing?.properties || []).map((p) => [p.name, p]));
    for (const rawProp of rawProps) {
      const normalized = normalizePropertyDef(rawProp);
      if (normalized && !propMap.has(normalized.name)) {
        propMap.set(normalized.name, normalized);
      }
    }
    byKind.set(kindName, {
      kind: kindName,
      name: String(entry?.name || existing?.name || kindName),
      label: String(entry?.label || existing?.label || humanizePropName(kindName)),
      parent: entry?.parent ?? existing?.parent ?? null,
      primaryVerb: String(
        entry?.primaryVerb || existing?.primaryVerb || fallbackPrimaryVerb || "create",
      ),
      defaultRoomId: entry?.defaultRoomId || existing?.defaultRoomId || null,
      isContent: Boolean(entry?.isContent ?? existing?.isContent),
      properties: Array.from(propMap.values()),
    });
  };

  for (const ck of rawCreateKinds) {
    registerKind(ck, ck?.primaryVerb || "create");
  }
  for (const m of rawModels) {
    registerKind(m, resolveCreateVerbForKind(m?.kind || m?.name, activeBp));
  }
  if (scene?.recordsByKind && typeof scene.recordsByKind === "object") {
    for (const kindName of Object.keys(scene.recordsByKind)) {
      const clean = String(kindName || "").trim();
      if (clean && clean !== "map" && !byKind.has(clean)) {
        registerKind({ kind: clean, name: clean }, resolveCreateVerbForKind(clean, activeBp));
      }
    }
  }

  const rawEntities = collectRawSceneEntities(scene);
  if (byKind.size === 0) {
    for (const ent of rawEntities) {
      const kindName = String(ent?.kind || "").trim();
      if (kindName && kindName !== "map" && !byKind.has(kindName)) {
        registerKind({ kind: kindName, name: kindName }, resolveCreateVerbForKind(kindName, activeBp));
      }
    }
  }

  const allKinds = Array.from(byKind.values());
  const concrete = allKinds.filter((k) => !BASE_ABSTRACT_KINDS.has(k.kind));
  const selected = concrete.length > 0 ? concrete : allKinds;

  return selected.map((k) => {
    if (k.properties.length > 0) return k;
    const matchingRecords = rawEntities
      .filter((ent) => String(ent?.kind || "").trim() === k.kind)
      .map((ent) => normalizeComputerRecord(ent, k.kind))
      .filter(Boolean);
    return {
      ...k,
      properties: inferPropertiesFromRecords(matchingRecords),
    };
  });
}

function isRecordVisibleToGuest(rec, scene, sitemap = null) {
  if (!rec) return false;
  if (scene?.flags?.authenticated) return true;
  if (rec.published === false || rec.properties?.published === false) return false;
  const activeSitemap = sitemap || scene?.sitemap || null;
  const lockedRooms = new Set(
    (Array.isArray(activeSitemap?.rooms) ? activeSitemap.rooms : [])
      .filter((r) => r?.locked === true && r?.id)
      .map((r) => String(r.id)),
  );
  if (rec.published === true || rec.properties?.published === true) return true;
  if (rec.roomId && lockedRooms.has(String(rec.roomId))) return false;
  return true;
}

/**
 * Resolve normalized, deduplicated records for a given kind.
 */
export function resolveRecordsForKind(scene = {}, kindName = "", options = {}) {
  const cleanKind = String(kindName || "").trim().toLowerCase();
  const rawEntities = collectRawSceneEntities(scene);
  const byId = new Map();

  for (const raw of rawEntities) {
    const norm = normalizeComputerRecord(raw, cleanKind);
    if (!norm) continue;
    if (cleanKind && norm.kind.toLowerCase() !== cleanKind) continue;
    if (!options.includeHiddenForGuests && !isRecordVisibleToGuest(norm, scene, options.sitemap)) {
      continue;
    }
    const key = norm.id || `anon-${byId.size}`;
    if (byId.has(key)) {
      const prev = byId.get(key);
      byId.set(key, {
        ...prev,
        ...norm,
        properties: { ...prev.properties, ...norm.properties },
      });
    } else {
      byId.set(key, norm);
    }
  }
  return Array.from(byId.values());
}

/**
 * Resolve all visible records across every concrete kind (for whole-document CRT retrieval).
 */
export function resolveAllComputerRecords(scene = {}, options = {}) {
  const kinds = resolveComputerKinds(scene, options.blueprint || scene?.blueprint || null);
  const allowedKinds = new Set(kinds.map((k) => k.kind.toLowerCase()));
  const rawEntities = collectRawSceneEntities(scene);
  const byId = new Map();

  for (const raw of rawEntities) {
    const norm = normalizeComputerRecord(raw);
    if (!norm) continue;
    if (norm.kind.toLowerCase() === "map") continue;
    if (allowedKinds.size > 0 && !allowedKinds.has(norm.kind.toLowerCase())) {
      continue;
    }
    if (!options.includeHiddenForGuests && !isRecordVisibleToGuest(norm, scene, options.sitemap)) {
      continue;
    }
    const key = norm.id || `anon-${byId.size}`;
    if (!byId.has(key)) {
      byId.set(key, norm);
    }
  }
  return Array.from(byId.values());
}

function targetSpecMatchesKind(targetSpec, kindName) {
  const clean = String(kindName || "").trim().toLowerCase();
  if (!clean) return false;
  if (typeof targetSpec === "string") {
    return targetSpec.trim().toLowerCase() === clean;
  }
  if (Array.isArray(targetSpec) && targetSpec.length >= 2) {
    return (
      (targetSpec[0] === "kind" || targetSpec[0] === "type") &&
      String(targetSpec[1] || "").trim().toLowerCase() === clean
    );
  }
  return false;
}

/**
 * Extract rules and relations applicable to a Kind for Layout inspection.
 */
export function resolveKindRules(blueprint = null, kindName = "") {
  const clean = String(kindName || "").trim();
  const rules = Array.isArray(blueprint?.rules) ? blueprint.rules : [];
  const relations = Array.isArray(blueprint?.relations) ? blueprint.relations : [];
  const matchingRules = rules.filter((r) => {
    if (!r || typeof r !== "object") return false;
    if (targetSpecMatchesKind(r.targetSpec, clean)) return true;
    if (r.targetSpec === null || r.targetSpec === undefined || r.targetSpec === "any") {
      return ["create", "update", "delete", "order", "read", "search"].includes(String(r.verb || ""));
    }
    return false;
  });
  const matchingRelations = relations.filter(
    (rel) =>
      rel &&
      (String(rel.fromKind || "").toLowerCase() === clean.toLowerCase() ||
        String(rel.toKind || "").toLowerCase() === clean.toLowerCase()),
  );
  return { rules: matchingRules, relations: matchingRelations };
}

/**
 * Validate a record payload against Kind schema constraints (`required`, `unique`, types).
 */
export function validateRecordPayload(
  kindDef,
  payload = {},
  existingRecords = [],
  currentRecordId = null,
) {
  const props = Array.isArray(kindDef?.properties) ? kindDef.properties : [];
  const fieldErrors = {};
  const errors = [];

  for (const pd of props) {
    const pName = pd.name;
    const pLabel = pd.label || humanizePropName(pName);
    const pType = getPropTypeNormalized(pd);
    const val = payload[pName];

    if (pd.required) {
      if (pType === "number") {
        if (val === "" || val === null || val === undefined || !Number.isFinite(Number(val))) {
          const msg = `${pLabel} is required and must be a valid number.`;
          fieldErrors[pName] = msg;
          errors.push(msg);
          continue;
        }
      } else if (pType !== "boolean" && String(val ?? "").trim() === "") {
        const msg = `${pLabel} is required.`;
        fieldErrors[pName] = msg;
        errors.push(msg);
        continue;
      }
    }

    if (pType === "number" && val !== "" && val !== null && val !== undefined) {
      if (!Number.isFinite(Number(val))) {
        const msg = `${pLabel} must be a valid number.`;
        fieldErrors[pName] = msg;
        errors.push(msg);
        continue;
      }
    }

    const strVal = String(val ?? "").trim();
    if (strVal) {
      if (pType === "slug" && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(strVal)) {
        const msg = `${pLabel} must be a lowercase hyphenated slug.`;
        fieldErrors[pName] = msg;
        errors.push(msg);
        continue;
      }
      if (pType === "email" && !isSafeMailto(strVal)) {
        const msg = `${pLabel} must be a valid email address.`;
        fieldErrors[pName] = msg;
        errors.push(msg);
        continue;
      }
      if (pType === "url" && !isSafeHttpUrl(strVal)) {
        const msg = `${pLabel} must start with http:// or https://.`;
        fieldErrors[pName] = msg;
        errors.push(msg);
        continue;
      }
    }

    if (pd.unique && strVal) {
      const normalizedNeedle = strVal.toLowerCase();
      const collision = (Array.isArray(existingRecords) ? existingRecords : []).find((rec) => {
        if (!rec || (currentRecordId && rec.id === currentRecordId)) return false;
        const candidate = String(rec.properties?.[pName] ?? rec[pName] ?? "").trim().toLowerCase();
        return candidate !== "" && candidate === normalizedNeedle;
      });
      if (collision) {
        const msg = `${pLabel} must be unique ("${strVal}" already exists).`;
        fieldErrors[pName] = msg;
        errors.push(msg);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    fieldErrors,
  };
}

function getRecordFieldValue(record, fieldKey) {
  if (!record) return "";
  if (fieldKey === "__id") return record.id;
  if (fieldKey === "__name") return record.name;
  if (fieldKey === "__kind") return record.kind;
  if (fieldKey === "__room") return record.roomId || "";
  if (record.properties && Object.prototype.hasOwnProperty.call(record.properties, fieldKey)) {
    return record.properties[fieldKey];
  }
  return record[fieldKey] ?? "";
}

function getRecordTitle(record) {
  if (!record || typeof record !== "object") return "Untitled";
  return String(
    record.properties?.title ||
      record.properties?.name ||
      record.title ||
      record.name ||
      record.id ||
      "Untitled",
  );
}

/**
 * Filter and sort normalized records for Datasheet view & Find matching.
 */
export function filterAndSortRecords(
  records = [],
  { query = "", fieldCriteria = null, sortField = "", sortDir = "asc" } = {},
) {
  const cleanQuery = String(query || "").trim().toLowerCase();
  const criteriaEntries =
    fieldCriteria && typeof fieldCriteria === "object"
      ? Object.entries(fieldCriteria).filter(([, v]) => String(v ?? "").trim() !== "")
      : [];

  let filtered = Array.isArray(records) ? [...records] : [];

  if (cleanQuery) {
    filtered = filtered.filter((rec) => {
      const parts = [
        rec.id,
        rec.name,
        rec.description,
        rec.kind,
        rec.roomId || "",
        ...Object.values(rec.properties || {}).map((v) => String(v ?? "")),
      ];
      return parts.some((p) => String(p).toLowerCase().includes(cleanQuery));
    });
  }

  if (criteriaEntries.length > 0) {
    filtered = filtered.filter((rec) =>
      criteriaEntries.every(([field, rawCriterion]) => {
        const criterion = String(rawCriterion ?? "").trim().toLowerCase();
        const actual = getRecordFieldValue(rec, field);
        if (typeof actual === "boolean") {
          if (criterion === "true" || criterion === "yes" || criterion === "1") return actual === true;
          if (criterion === "false" || criterion === "no" || criterion === "0") return actual === false;
        }
        return String(actual ?? "").toLowerCase().includes(criterion);
      }),
    );
  }

  if (sortField) {
    const dir = sortDir === "desc" ? -1 : 1;
    filtered.sort((a, b) => {
      const av = getRecordFieldValue(a, sortField);
      const bv = getRecordFieldValue(b, sortField);
      if (typeof av === "number" && typeof bv === "number") {
        return (av - bv) * dir;
      }
      if (typeof av === "boolean" && typeof bv === "boolean") {
        return (Number(av) - Number(bv)) * dir;
      }
      return (
        String(av ?? "").localeCompare(String(bv ?? ""), undefined, {
          numeric: true,
          sensitivity: "base",
        }) * dir
      );
    });
  }

  return filtered;
}

/**
 * Pure, zero-script, escapeHtml-sanitized fallback HTML generator for sandboxed
 * `<iframe sandbox="" srcdoc="...">` previews (`modern`, `vintage-crt`, `vintage-web-1996`).
 */
export function buildFallbackDesignHtml(scene = {}, options = {}) {
  const mode = String(options?.mode || "modern").trim().toLowerCase();
  const title = escapeHtml(scene?.design?.siteName || scene?.title || "World Terminal");
  const subtitle = escapeHtml(
    scene?.design?.tagline || scene?.subtitle || scene?.intro || "Published #lang lsl Site",
  );
  const roomName = escapeHtml(scene?.room?.name || "Current Route");
  const roomRoute = escapeHtml(scene?.room?.route || "/");
  const roomDesc = escapeHtml(scene?.room?.description || "");
  const records = resolveAllComputerRecords(scene, { blueprint: scene?.blueprint });
  const activeRecord = options?.activeRecord || records[0] || null;

  const listItemsHtml =
    records.length > 0
      ? records
          .slice(0, 16)
          .map((rec) => {
            const recTitle = escapeHtml(rec.name || rec.id);
            const recKind = escapeHtml(rec.kind);
            const recSnippet = escapeHtml(
              String(rec.properties?.body || rec.properties?.summary || rec.description || "").slice(
                0,
                160,
              ),
            );
            return `<article class="card"><h3>${recTitle}</h3><p class="meta">${recKind}</p>${recSnippet ? `<p>${recSnippet}</p>` : ""}</article>`;
          })
          .join("")
      : `<p class="empty">No visible records in this world.</p>`;

  if (mode === "vintage-web-1996" || mode === "1996") {
    const rowsHtml = records
      .slice(0, 16)
      .map(
        (rec, idx) =>
          `<tr><td><b>${idx + 1}.</b></td><td>${escapeHtml(rec.name || rec.id)}</td><td><code>${escapeHtml(rec.kind)}</code></td><td>${escapeHtml(String(rec.description || "").slice(0, 120))}</td></tr>`,
      )
      .join("");
    return [
      "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\">",
      `<title>${title} (1996 Web)</title>`,
      "<style>",
      "body{background:#c0c0c0;color:#000000;font-family:'Times New Roman',Times,serif;margin:12px;}",
      "a{color:#0000ee;}a:visited{color:#551a8b;}",
      "table{background:#ffffff;border:2px ridge #808080;width:100%;border-collapse:collapse;}",
      "th,td{border:1px solid #808080;padding:6px;text-align:left;vertical-align:top;}",
      "th{background:#000080;color:#ffffff;}",
      ".banner{background:#000080;color:#ffffff;padding:8px 12px;border:2px outset #dfdfdf;}",
      "</style></head><body>",
      `<div class="banner"><h1>${title}</h1><p>${subtitle}</p></div>`,
      `<p><b>Location:</b> ${roomName} (<code>${roomRoute}</code>)</p>`,
      roomDesc ? `<p>${roomDesc}</p>` : "",
      "<hr>",
      "<h2>Directory Index</h2>",
      records.length > 0
        ? `<table><thead><tr><th>#</th><th>Title</th><th>Kind</th><th>Summary</th></tr></thead><tbody>${rowsHtml}</tbody></table>`
        : "<p><i>Directory is empty.</i></p>",
      "<hr>",
      "<p><small>Best viewed at 800x600 &middot; Static Zero-Script HTML &middot; Document Archive</small></p>",
      "</body></html>",
    ].join("");
  }

  if (mode === "vintage-crt" || mode === "crt") {
    const activeTitle = escapeHtml(activeRecord?.name || roomName);
    const activeKind = escapeHtml(activeRecord?.kind || "route");
    const activeBody = escapeHtml(
      String(
        activeRecord?.properties?.body ||
          activeRecord?.properties?.summary ||
          activeRecord?.description ||
          roomDesc ||
          "NO ACTIVE RECORD SELECTED.",
      ),
    );
    const crtList = records
      .slice(0, 12)
      .map(
        (rec, i) =>
          `<li>[${i + 1}] ${escapeHtml(rec.kind.toUpperCase())}: ${escapeHtml(rec.name || rec.id)}</li>`,
      )
      .join("");
    return [
      "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\">",
      `<title>${title} (CRT Retrieval)</title>`,
      "<style>",
      "body{background:#041108;color:#33ff66;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;margin:0;padding:12px;line-height:1.45;}",
      ".hdr{border:1px solid #1e7d3a;padding:8px 10px;margin-bottom:10px;background:#071b0d;}",
      ".split{display:grid;grid-template-columns:1fr 1.4fr;gap:10px;}",
      ".pane{border:1px solid #1e7d3a;padding:8px 10px;background:#05150a;}",
      "ul{margin:6px 0 0;padding-left:18px;}li{margin-bottom:4px;}",
      "@media(max-width:520px){.split{grid-template-columns:1fr;}}",
      "</style></head><body>",
      `<div class="hdr"><strong>WHOLE-DOCUMENT RETRIEVAL // ${title}</strong><div>ROUTE: ${roomRoute} | MATCHES: ${records.length}</div></div>`,
      "<div class=\"split\">",
      `<section class="pane"><h2>MATCH LIST</h2>${crtList ? `<ul>${crtList}</ul>` : "<p>NO MATCHES.</p>"}</section>`,
      `<section class="pane"><h2>${activeTitle} [${activeKind}]</h2><pre style="white-space:pre-wrap;margin:0;">${activeBody}</pre></section>`,
      "</div></body></html>",
    ].join("");
  }

  const presetLabel = escapeHtml(scene?.design?.preset || scene?.theme || "Swiss Editorial");
  return [
    "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\">",
    `<title>${title}</title>`,
    "<style>",
    "body{margin:0;background:#f7f7f8;color:#111214;font-family:ui-sans-serif,system-ui,-apple-system,sans-serif;line-height:1.55;}",
    ".wrap{max-width:860px;margin:0 auto;padding:20px 16px;}",
    "header{border-bottom:2px solid #111214;padding-bottom:12px;margin-bottom:16px;}",
    "h1{margin:0 0 4px;font-size:1.5rem;}",
    ".sub{margin:0;color:#4b5563;font-size:0.95rem;}",
    ".pill{display:inline-block;margin-top:8px;padding:2px 8px;border:1px solid #d1d5db;border-radius:4px;font-size:0.78rem;color:#1d4ed8;background:#eff6ff;}",
    ".grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin-top:16px;}",
    ".card{background:#ffffff;border:1px solid #d1d5db;border-radius:6px;padding:12px;}",
    ".card h3{margin:0 0 4px;font-size:1rem;color:#111214;}",
    ".meta{margin:0 0 6px;font-size:0.78rem;color:#1d4ed8;text-transform:uppercase;letter-spacing:0.04em;}",
    "</style></head><body><div class=\"wrap\">",
    `<header><h1>${title}</h1><p class="sub">${subtitle}</p><span class="pill">${presetLabel} &middot; ${roomRoute}</span></header>`,
    roomDesc ? `<section><p><strong>${roomName}:</strong> ${roomDesc}</p></section>` : "",
    `<main class="grid">${listItemsHtml}</main>`,
    "</div></body></html>",
  ].join("");
}

function buildDatasheetColumns(kindDef) {
  const props = Array.isArray(kindDef?.properties) ? kindDef.properties : [];
  const hasNameOrTitle = props.some((p) => p.name === "name" || p.name === "title");
  const cols = [];
  if (!hasNameOrTitle) {
    cols.push({ key: "__name", label: "Name", type: "text" });
  }
  for (const pd of props) {
    cols.push({ key: pd.name, label: pd.label || humanizePropName(pd.name), type: pd.type });
  }
  if (cols.length === 0) {
    cols.push({ key: "__name", label: "Name", type: "text" });
    cols.push({ key: "__id", label: "ID", type: "text" });
  }
  return cols;
}

function formatCellValue(value, colType) {
  if (colType === "boolean" || typeof value === "boolean") {
    return value ? "Yes" : "No";
  }
  if (value === null || value === undefined) return "";
  const str = String(value);
  return str.length > 72 ? `${str.slice(0, 69)}...` : str;
}

function buildFieldControl(doc, idPrefix, propDef, value, fieldError = "", mode = "browse") {
  const pName = propDef.name;
  const pType = getPropTypeNormalized(propDef);
  const pLabel = propDef.label || humanizePropName(pName);
  const fieldId = `${idPrefix}-${pName}`;

  const wrapper = doc.createElement("div");
  wrapper.className = pType === "boolean" && mode === "browse" ? "computer-field computer-checkbox-field" : "computer-field";

  const label = doc.createElement("label");
  label.htmlFor = fieldId;
  label.textContent = mode === "browse" && propDef.required ? `${pLabel} *` : pLabel;

  let input;
  if (mode === "find" && pType === "boolean") {
    input = doc.createElement("select");
    input.id = fieldId;
    const opts = [
      { value: "", label: "Any" },
      { value: "true", label: "Yes (true)" },
      { value: "false", label: "No (false)" },
    ];
    for (const o of opts) {
      const opt = doc.createElement("option");
      opt.value = o.value;
      opt.textContent = o.label;
      if (String(value ?? "") === o.value) opt.selected = true;
      input.append(opt);
    }
    input.value = String(value ?? "");
    wrapper.append(label, input);
  } else if (pType === "boolean") {
    input = doc.createElement("input");
    input.id = fieldId;
    input.type = "checkbox";
    input.checked = Boolean(value);
    wrapper.append(input, label);
  } else if (pType === "number") {
    input = doc.createElement("input");
    input.id = fieldId;
    input.type = mode === "find" ? "text" : "number";
    if (mode === "browse") {
      input.step = "any";
    }
    input.value = value !== undefined && value !== null ? String(value) : "";
    wrapper.append(label, input);
  } else if (mode === "browse" && (pType === "markdown" || pName === "body" || pName === "summary")) {
    input = doc.createElement("textarea");
    input.id = fieldId;
    input.rows = pType === "markdown" ? 4 : 3;
    input.value = value !== undefined && value !== null ? String(value) : "";
    wrapper.append(label, input);
  } else {
    input = doc.createElement("input");
    input.id = fieldId;
    input.type =
      mode === "find"
        ? "search"
        : pType === "email"
          ? "email"
          : pType === "url"
            ? "url"
            : pType === "date"
              ? "date"
              : "text";
    if (mode === "browse" && pType === "slug") {
      input.placeholder = "lowercase-hyphen-slug";
    }
    input.value = value !== undefined && value !== null ? String(value) : "";
    wrapper.append(label, input);
  }

  input.name = pName;
  input.dataset.propName = pName;
  input.dataset.propType = pType;
  if (mode === "browse" && propDef.required && pType !== "boolean") {
    input.required = true;
  }

  if (fieldError) {
    const errId = `${fieldId}-error`;
    input.setAttribute("aria-invalid", "true");
    input.setAttribute("aria-describedby", errId);
    const errEl = doc.createElement("p");
    errEl.id = errId;
    errEl.className = "computer-field-error";
    errEl.textContent = fieldError;
    wrapper.append(errEl);
  }

  return { wrapper, input };
}

/**
 * Create the keyboard-accessible In-Game Computer `<dialog>` Controller.
 */
export function createComputerScreenController({
  dialogEl,
  titleEl = null,
  bodyEl = null,
  closeBtnEl = null,
  stepBackBtnEl = null,
  onExecuteAction = null,
  onRunCommand = null,
  onTravelRoom = null,
  onStagePortal = null,
  getSitemap = null,
  onSearchWorld = null,
  onCompileWorld = null,
  onFormatLsl = null,
  onForkWorld = null,
  onPortalReturn = null,
  onFetchPatches = null,
  onSubmitPatch = null,
  onMergePatch = null,
  onRollbackPatch = null,
  onExportPatch = null,
  onPreviewPatch = null,
  onApplyTemplate = null,
  renderDesignPreviewHtml = null,
  onClose = null,
  onAnnounce = null,
  crtPageSize = 5,
  doc = null,
} = {}) {
  const documentRef = doc || dialogEl?.ownerDocument || globalThis.document;

  const state = {
    scene: null,
    blueprint: null,
    sitemap: null,
    tab: "form",
    formMode: "browse",
    activeKind: "",
    recordIndex: 0,
    isNewRecord: false,
    draftValues: {},
    fieldErrors: {},
    findQuery: "",
    findCriteria: {},
    foundRecordIds: null,
    findResults: [],
    datasheetFilter: "",
    sortField: "",
    sortDir: "asc",
    modernViewport: "desktop",
    templateDesign: "",
    templateDraftHtml: "",
    templateEditorOpen: false,
    specDraft: "",
    specWorldKey: "",
    specDiagnostics: [],
    specStatusText: "",
    specStatusOk: true,
    patches: [],
    patchesLoaded: false,
    patchStatusText: "",
    patchStatusOk: true,
    patchPreviewResult: null,
    patchExportJson: "",
    vintageMode: "vintage-crt",
    crtQuery: "",
    crtPage: 1,
    crtActiveRecordId: "",
    crtSearchHits: null,
    cliHistory: [],
    cliHistoryIdx: -1,
    cliLog: [
      "Workstation CRT Shell ready. Type 'help' for commands (ls, cd, open, new, look, go, fork, status, return, exit).",
    ],
    restoreSnapshot: null,
    statusText: "",
    statusOk: true,
    unlockHint: null,
    busy: false,
    searchSeq: 0,
    open: false,
  };

  let mountTitleEl = titleEl || dialogEl?.querySelector?.("#computer-dialog-title") || null;
  let mountBodyEl = bodyEl || dialogEl?.querySelector?.("#computer-dialog-body") || null;
  let mountCloseBtnEl = closeBtnEl || dialogEl?.querySelector?.("#computer-close-btn") || null;
  let mountStepBackBtnEl =
    stepBackBtnEl || dialogEl?.querySelector?.('[data-computer-action="step-back"]') || null;
  let shellInitialized = false;
  let closingViaController = false;

  function ensureShell() {
    if (!dialogEl || !documentRef || shellInitialized) return;
    shellInitialized = true;
    if (!mountBodyEl) {
      const header = documentRef.createElement("div");
      header.className = "dialog-header computer-header";

      const h2 = documentRef.createElement("h2");
      h2.id = "computer-dialog-title";
      h2.textContent = "Workstation Terminal";

      const headerActions = documentRef.createElement("div");
      headerActions.className = "computer-header-actions";

      const stepBackBtn = documentRef.createElement("button");
      stepBackBtn.type = "button";
      stepBackBtn.id = "computer-step-back-btn";
      stepBackBtn.className = "action-btn";
      stepBackBtn.dataset.computerAction = "step-back";
      stepBackBtn.setAttribute("aria-label", "Step back to room");
      stepBackBtn.textContent = "Step Back";

      const closeBtn = documentRef.createElement("button");
      closeBtn.type = "button";
      closeBtn.id = "computer-close-btn";
      closeBtn.className = "action-btn dialog-close-btn";
      closeBtn.setAttribute("aria-label", "Close computer terminal");
      closeBtn.textContent = "Close";

      headerActions.append(stepBackBtn, closeBtn);
      header.append(h2, headerActions);

      const body = documentRef.createElement("div");
      body.id = "computer-dialog-body";
      body.className = "computer-dialog-body";

      dialogEl.replaceChildren(header, body);
      mountTitleEl = h2;
      mountBodyEl = body;
      mountCloseBtnEl = closeBtn;
      mountStepBackBtnEl = stepBackBtn;
      if (!dialogEl.getAttribute("aria-labelledby")) {
        dialogEl.setAttribute("aria-labelledby", "computer-dialog-title");
      }
    }

    if (mountStepBackBtnEl) {
      mountStepBackBtnEl.addEventListener("click", () => close("step-back"));
    }
    if (mountCloseBtnEl) {
      mountCloseBtnEl.addEventListener("click", () => close("close"));
    }
    installDialogLightDismiss(dialogEl);
    dialogEl.addEventListener("keydown", (ev) => {
      if (ev?.key === "Escape") {
        if (typeof ev.preventDefault === "function") ev.preventDefault();
        close("escape");
      }
    });
    dialogEl.addEventListener("close", () => {
      state.open = false;
      if ("returnValue" in dialogEl) {
        dialogEl.returnValue = "";
      }
      const snap = state.restoreSnapshot;
      restorePreviousFocusAndScroll(snap);
      if (!closingViaController && typeof onClose === "function") {
        onClose("close", snap);
      }
    });
  }

  function restorePreviousFocusAndScroll(snap) {
    if (!snap) return;
    if (typeof globalThis.window?.scrollTo === "function" && typeof snap.scrollTop === "number") {
      try {
        globalThis.window.scrollTo(0, snap.scrollTop);
      } catch {
        // Ignore scroll restoration failures
      }
    }
    const prevEl = snap.previousFocusElement;
    if (prevEl && typeof prevEl.focus === "function" && prevEl !== dialogEl) {
      try {
        if (prevEl.isConnected !== false) {
          prevEl.focus({ preventScroll: true });
        }
      } catch {
        try {
          prevEl.focus();
        } catch {
          // Ignore focus errors
        }
      }
    }
  }

  ensureShell();

  function announce(msg) {
    if (typeof onAnnounce === "function" && msg) {
      onAnnounce(msg);
    }
  }

  function getActiveBlueprint() {
    return state.blueprint || state.scene?.blueprint || null;
  }

  function getKinds() {
    return resolveComputerKinds(state.scene || {}, getActiveBlueprint());
  }

  function ensureActiveKind(preferredKind = "") {
    const kinds = getKinds();
    if (kinds.length === 0) {
      state.activeKind = "";
      return null;
    }
    if (preferredKind) {
      const match = kinds.find((k) => k.kind.toLowerCase() === String(preferredKind).toLowerCase());
      if (match) {
        state.activeKind = match.kind;
        return match;
      }
    }
    const current = kinds.find((k) => k.kind === state.activeKind);
    if (current) return current;
    const defaultKind = kinds.find((k) => k.isContent) || kinds[0];
    state.activeKind = defaultKind.kind;
    return defaultKind;
  }

  function getRecordsForActiveKind() {
    const all = resolveRecordsForKind(state.scene || {}, state.activeKind, {
      sitemap: state.sitemap,
    });
    if (state.foundRecordIds instanceof Set) {
      return all.filter((r) => state.foundRecordIds.has(r.id));
    }
    return all;
  }

  function getClampedRecordIndex(records) {
    if (!Array.isArray(records) || records.length === 0) {
      state.recordIndex = 0;
      return 0;
    }
    if (state.recordIndex < 0) state.recordIndex = 0;
    if (state.recordIndex >= records.length) state.recordIndex = records.length - 1;
    return state.recordIndex;
  }

  function createDefaultDraft(kindDef) {
    const draft = {};
    for (const pd of kindDef?.properties || []) {
      if (pd.default !== undefined && pd.default !== false) {
        draft[pd.name] = pd.default;
      } else if (pd.type === "boolean") {
        draft[pd.name] = pd.name === "published";
      } else if (pd.type === "number") {
        draft[pd.name] = 0;
      } else {
        draft[pd.name] = "";
      }
    }
    return draft;
  }

  function readInputsMap(inputs) {
    const values = {};
    for (const input of inputs) {
      const pName = input?.dataset?.propName;
      const pType = input?.dataset?.propType;
      if (!pName) continue;
      if (pType === "boolean") {
        values[pName] = Boolean(input.checked);
      } else if (pType === "number") {
        const raw = String(input.value ?? "").trim();
        values[pName] = raw === "" ? "" : Number(raw);
      } else {
        values[pName] = String(input.value ?? "");
      }
    }
    return values;
  }

  function resolveTargetRoomForKind(kindDef) {
    const scene = state.scene || {};
    const bp = getActiveBlueprint();
    if (kindDef?.defaultRoomId) return kindDef.defaultRoomId;
    const allRecs = resolveRecordsForKind(scene, kindDef?.kind, {
      includeHiddenForGuests: true,
      sitemap: state.sitemap,
    });
    const sampleWithRoom = allRecs.find((r) => r.roomId);
    if (sampleWithRoom) return sampleWithRoom.roomId;
    return bp?.initialRoom || scene?.room?.id || null;
  }

  async function runAction(verb, direct, indirect, payload, label) {
    if (typeof onExecuteAction !== "function") {
      return { ok: false, status: 501, messages: ["Action executor is unavailable."] };
    }
    state.busy = true;
    try {
      const res = await onExecuteAction({ verb, direct, indirect, payload, label });
      if (res?.scene) {
        state.scene = res.scene;
        if (res.scene.blueprint) state.blueprint = res.scene.blueprint;
      }
      if (res?.blueprint) {
        state.blueprint = res.blueprint;
      }
      return res;
    } finally {
      state.busy = false;
    }
  }

  async function handleUnlockAttempt() {
    const scene = state.scene || {};
    const bp = getActiveBlueprint();
    const authItem = findAuthUnlockThing(scene, bp, state.unlockHint);
    if (!authItem) {
      state.statusOk = false;
      state.statusText = "No unlock mechanism is configured for this world.";
      render();
      return;
    }
    const prevRoomId = scene?.room?.id || null;
    const roomThings = Array.isArray(scene?.things) ? scene.things : [];
    const inventory = Array.isArray(scene?.inventory) ? scene.inventory : [];
    const visibleHere =
      roomThings.some((t) => t?.id === authItem.id) || inventory.some((t) => t?.id === authItem.id);

    if (!visibleHere && authItem.roomId && authItem.roomId !== prevRoomId) {
      const travelRes = await runAction(
        "travel",
        authItem.roomId,
        null,
        {},
        `TRAVEL ${authItem.roomId}`,
      );
      if (!travelRes?.ok) {
        state.statusOk = false;
        state.statusText = `HTTP ${travelRes?.status ?? 401}: ${travelRes?.messages?.[0] || "Could not reach unlock item."}`;
        render();
        return;
      }
    }

    const verb = state.unlockHint?.verb || authItem.unlockVerb || "use";
    const unlockRes = await runAction(
      verb,
      authItem.id,
      null,
      {},
      `${verb.toUpperCase()} ${authItem.name || authItem.id}`,
    );

    const afterRoomId = state.scene?.room?.id || null;
    if (unlockRes?.ok && prevRoomId && afterRoomId && prevRoomId !== afterRoomId) {
      await runAction("travel", prevRoomId, null, {}, `TRAVEL ${prevRoomId}`).catch(() => null);
    }

    state.statusOk = Boolean(unlockRes?.ok);
    state.statusText = unlockRes?.ok
      ? `${unlockRes?.messages?.[0] || "Unlocked."} You can save your changes now.`
      : `HTTP ${unlockRes?.status ?? 401}: ${unlockRes?.messages?.[0] || "Unlock failed."}`;
    if (unlockRes?.ok) {
      state.unlockHint = null;
    }
    render();
    announce(state.statusText);
  }

  function renderUnlockBanner(nodes) {
    const scene = state.scene || {};
    const authenticated = Boolean(scene?.flags?.authenticated);
    if (authenticated) return;
    const bp = getActiveBlueprint();
    const authItem = findAuthUnlockThing(scene, bp, state.unlockHint);
    const showHint = Boolean(state.unlockHint || (!state.statusOk && authItem));
    if (!showHint) return;

    const banner = documentRef.createElement("div");
    banner.className = "computer-unlock-banner";
    banner.setAttribute("role", "alert");

    const msg = documentRef.createElement("p");
    msg.className = "computer-unlock-msg";
    const hintVerb = state.unlockHint?.verb || authItem?.unlockVerb || "use";
    const hintName = state.unlockHint?.name || authItem?.name || "credential";
    msg.textContent =
      state.statusText && !state.statusOk
        ? `${state.statusText} Recovery: ${hintVerb} ${hintName}.`
        : `Authentication required. Action hint: ${hintVerb} ${hintName}.`;
    banner.append(msg);

    if (authItem) {
      const unlockBtn = documentRef.createElement("button");
      unlockBtn.type = "button";
      unlockBtn.className = "action-btn primary-btn";
      unlockBtn.dataset.computerRole = "unlock-btn";
      const capVerb = hintVerb.charAt(0).toUpperCase() + hintVerb.slice(1);
      unlockBtn.textContent = `${capVerb} ${hintName} (Unlock)`;
      unlockBtn.disabled = state.busy;
      unlockBtn.addEventListener("click", handleUnlockAttempt);
      banner.append(unlockBtn);
    }

    nodes.push(banner);
  }

  function buildKindSelect(kinds, id, role) {
    const select = documentRef.createElement("select");
    select.id = id;
    select.dataset.computerRole = role;
    for (const k of kinds) {
      const opt = documentRef.createElement("option");
      opt.value = k.kind;
      opt.textContent = k.label || k.kind;
      if (k.kind === state.activeKind) opt.selected = true;
      select.append(opt);
    }
    select.value = state.activeKind;
    select.addEventListener("change", () => {
      state.activeKind = select.value;
      state.recordIndex = 0;
      state.isNewRecord = false;
      state.draftValues = {};
      state.fieldErrors = {};
      state.foundRecordIds = null;
      state.findResults = [];
      state.findCriteria = {};
      state.sortField = "";
      state.statusText = "";
      state.unlockHint = null;
      render();
    });
    return select;
  }

  async function executePerformFind(kindDef, allRecords) {
    const seq = ++state.searchSeq;
    const cleanQ = String(state.findQuery || "").trim();
    let matchedRecords = allRecords;

    if (typeof onSearchWorld === "function" && cleanQ) {
      const searchRes = await onSearchWorld(cleanQ, kindDef?.kind || null);
      if (seq !== state.searchSeq) return;
      if (searchRes && !Array.isArray(searchRes) && searchRes.ok === false) {
        state.statusOk = false;
        state.statusText = `HTTP ${searchRes.status ?? 401}: ${searchRes.messages?.[0] || "Search refused."}`;
        if (searchRes.unlockHint) state.unlockHint = searchRes.unlockHint;
        render();
        return;
      }
      const hits = Array.isArray(searchRes)
        ? searchRes
        : Array.isArray(searchRes?.results)
          ? searchRes.results
          : null;
      if (hits) {
        const hitIds = new Set(hits.map((h) => String(h?.id || "")).filter(Boolean));
        const byHits = allRecords.filter((r) => hitIds.has(r.id));
        matchedRecords = filterAndSortRecords(byHits, {
          fieldCriteria: state.findCriteria,
        });
      } else {
        matchedRecords = filterAndSortRecords(allRecords, {
          query: cleanQ,
          fieldCriteria: state.findCriteria,
        });
      }
    } else {
      matchedRecords = filterAndSortRecords(allRecords, {
        query: cleanQ,
        fieldCriteria: state.findCriteria,
      });
    }

    state.foundRecordIds = new Set(matchedRecords.map((r) => r.id));
    state.findResults = matchedRecords;
    state.recordIndex = 0;
    state.statusOk = true;
    state.statusText = `Found ${matchedRecords.length} of ${allRecords.length} ${kindDef?.label || "record"}(s).`;
    render();
    announce(state.statusText);
  }

  function renderFormViewTab(container, kinds, kindDef) {
    const scene = state.scene || {};
    const bp = getActiveBlueprint();
    const allKindRecords = resolveRecordsForKind(scene, state.activeKind, {
      sitemap: state.sitemap,
    });
    const records = getRecordsForActiveKind();
    const idx = getClampedRecordIndex(records);
    const activeRecord = !state.isNewRecord && records.length > 0 ? records[idx] : null;

    // FileMaker Status Toolbar
    const toolbar = documentRef.createElement("div");
    toolbar.className = "computer-fm-toolbar";

    const kindGroup = documentRef.createElement("div");
    kindGroup.className = "computer-toolbar-group";
    const kindLbl = documentRef.createElement("label");
    kindLbl.htmlFor = "computer-kind-select";
    kindLbl.className = "computer-toolbar-label";
    kindLbl.textContent = "Table";
    kindGroup.append(kindLbl, buildKindSelect(kinds, "computer-kind-select", "kind-select"));
    toolbar.append(kindGroup);

    const stepperGroup = documentRef.createElement("div");
    stepperGroup.className = "computer-toolbar-group computer-stepper";

    const prevBtn = documentRef.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "action-btn";
    prevBtn.dataset.computerRole = "prev-record";
    prevBtn.textContent = "Prev";
    prevBtn.disabled = state.formMode !== "browse" || (!state.isNewRecord && idx <= 0);
    prevBtn.addEventListener("click", () => {
      if (state.isNewRecord) {
        state.isNewRecord = false;
        state.recordIndex = Math.max(0, records.length - 1);
      } else {
        state.recordIndex = Math.max(0, idx - 1);
      }
      state.draftValues = {};
      state.fieldErrors = {};
      state.statusText = "";
      render();
    });

    const counter = documentRef.createElement("span");
    counter.className = "computer-record-counter";
    counter.dataset.computerRole = "record-counter";
    if (state.isNewRecord) {
      counter.textContent = "New Record (Unsaved)";
    } else if (records.length === 0) {
      counter.textContent = "Record 0 of 0";
    } else {
      const foundNote = state.foundRecordIds instanceof Set ? " (Found)" : "";
      counter.textContent = `Record ${idx + 1} of ${records.length}${foundNote}`;
    }

    const nextBtn = documentRef.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "action-btn";
    nextBtn.dataset.computerRole = "next-record";
    nextBtn.textContent = "Next";
    nextBtn.disabled = state.formMode !== "browse" || state.isNewRecord || idx >= records.length - 1;
    nextBtn.addEventListener("click", () => {
      state.recordIndex = Math.min(records.length - 1, idx + 1);
      state.draftValues = {};
      state.fieldErrors = {};
      state.statusText = "";
      render();
    });

    stepperGroup.append(prevBtn, counter, nextBtn);
    if (state.foundRecordIds instanceof Set) {
      const showAllInlineBtn = documentRef.createElement("button");
      showAllInlineBtn.type = "button";
      showAllInlineBtn.className = "action-btn";
      showAllInlineBtn.dataset.computerRole = "show-all";
      showAllInlineBtn.textContent = "Show All";
      showAllInlineBtn.addEventListener("click", () => {
        state.foundRecordIds = null;
        state.findResults = [];
        state.recordIndex = 0;
        state.statusText = "";
        render();
      });
      stepperGroup.append(showAllInlineBtn);
    }
    toolbar.append(stepperGroup);

    // Browse / Find / Layout mode pills
    const modeGroup = documentRef.createElement("div");
    modeGroup.className = "computer-mode-pills";
    modeGroup.setAttribute("role", "radiogroup");
    modeGroup.setAttribute("aria-label", "Form mode");
    for (const fm of FORM_MODES) {
      const pill = documentRef.createElement("button");
      pill.type = "button";
      pill.className = "action-btn computer-mode-pill";
      pill.dataset.formMode = fm.id;
      pill.setAttribute("aria-pressed", String(state.formMode === fm.id));
      pill.textContent = fm.label;
      pill.addEventListener("click", () => {
        state.formMode = fm.id;
        state.fieldErrors = {};
        state.statusText = "";
        render();
      });
      modeGroup.append(pill);
    }
    toolbar.append(modeGroup);

    // Record mutation toolbar actions
    const actionGroup = documentRef.createElement("div");
    actionGroup.className = "computer-toolbar-group";

    const newBtn = documentRef.createElement("button");
    newBtn.type = "button";
    newBtn.className = "action-btn";
    newBtn.dataset.computerRole = "new-record";
    newBtn.textContent = "+ New Record";
    newBtn.disabled = !kindDef || state.busy;
    newBtn.addEventListener("click", () => {
      state.formMode = "browse";
      state.isNewRecord = true;
      state.draftValues = createDefaultDraft(kindDef);
      state.fieldErrors = {};
      state.statusText = "";
      state.unlockHint = null;
      render();
    });
    actionGroup.append(newBtn);

    if (state.formMode === "browse") {
      const saveBtn = documentRef.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "action-btn primary-btn";
      saveBtn.dataset.computerRole = "save-record";
      saveBtn.textContent = "Save Record";
      saveBtn.disabled = !kindDef || state.busy || (!state.isNewRecord && !activeRecord);

      const delBtn = documentRef.createElement("button");
      delBtn.type = "button";
      delBtn.className = "action-btn danger-btn";
      delBtn.dataset.computerRole = "delete-record";
      delBtn.textContent = "Delete Record";
      delBtn.disabled = state.busy || state.isNewRecord || !activeRecord;

      actionGroup.append(saveBtn, delBtn);

      const triggerSave = async (inputs) => {
        if (!kindDef || (!state.isNewRecord && !activeRecord)) return;
        const payload = readInputsMap(inputs);
        state.draftValues = { ...payload };
        const validation = validateRecordPayload(
          kindDef,
          payload,
          allKindRecords,
          state.isNewRecord ? null : activeRecord?.id,
        );
        if (!validation.valid) {
          state.fieldErrors = validation.fieldErrors;
          state.statusOk = false;
          state.statusText = validation.errors[0];
          render();
          announce(state.statusText);
          return;
        }
        state.fieldErrors = {};
        const verb = state.isNewRecord
          ? resolveCreateVerbForKind(kindDef.kind, bp)
          : "update";
        const direct = state.isNewRecord ? kindDef.kind : activeRecord.id;
        const targetRoom = resolveTargetRoomForKind(kindDef);
        const finalPayload = state.isNewRecord && targetRoom ? { ...payload, roomId: targetRoom } : payload;
        const label = `${verb.toUpperCase()} ${direct}`;
        const res = await runAction(verb, direct, null, finalPayload, label);
        if (res?.ok) {
          state.statusOk = true;
          state.statusText = res?.messages?.[0] || "Record saved.";
          state.unlockHint = null;
          state.draftValues = {};
          const updatedRecords = resolveRecordsForKind(state.scene || {}, state.activeKind, {
            sitemap: state.sitemap,
          });
          if (state.isNewRecord) {
            state.isNewRecord = false;
            state.foundRecordIds = null;
            const createDiff = Array.isArray(res.diffs)
              ? res.diffs.find((d) => d?.type === "create" && d?.id)
              : null;
            const newIdx = createDiff
              ? updatedRecords.findIndex((r) => r.id === createDiff.id)
              : updatedRecords.length - 1;
            state.recordIndex = newIdx >= 0 ? newIdx : Math.max(0, updatedRecords.length - 1);
          }
        } else {
          state.statusOk = false;
          const code = res?.status ? `HTTP ${res.status}: ` : "";
          state.statusText = `${code}${res?.messages?.[0] || "Action refused."}`;
          state.unlockHint = res?.status === 401 ? res?.unlockHint || state.scene?.unlockHint || null : null;
        }
        render();
        announce(state.statusText);
      };

      delBtn.addEventListener("click", async () => {
        if (!activeRecord) return;
        const res = await runAction(
          "delete",
          activeRecord.id,
          null,
          {},
          `DELETE ${activeRecord.name || activeRecord.id}`,
        );
        if (res?.ok) {
          state.statusOk = true;
          state.statusText = res?.messages?.[0] || "Record deleted.";
          state.unlockHint = null;
          state.draftValues = {};
          const remaining = getRecordsForActiveKind();
          getClampedRecordIndex(remaining);
        } else {
          state.statusOk = false;
          const code = res?.status ? `HTTP ${res.status}: ` : "";
          state.statusText = `${code}${res?.messages?.[0] || "Delete refused."}`;
          state.unlockHint = res?.status === 401 ? res?.unlockHint || state.scene?.unlockHint || null : null;
        }
        render();
        announce(state.statusText);
      });

      // Attach save handler after form inputs are created below
      toolbar.append(actionGroup);
      container.append(toolbar);

      const nodes = [];
      if (state.statusText) {
        const statusP = documentRef.createElement("p");
        statusP.className = state.statusOk ? "computer-status-ok" : "computer-status-err";
        statusP.setAttribute("role", "status");
        statusP.textContent = state.statusText;
        nodes.push(statusP);
      }
      renderUnlockBanner(nodes);

      if (!kindDef) {
        const emptyP = documentRef.createElement("p");
        emptyP.className = "computer-empty";
        emptyP.textContent = "No record schemas are defined in this world.";
        nodes.push(emptyP);
        container.append(...nodes);
        return;
      }

      if (!state.isNewRecord && !activeRecord) {
        const emptyCard = documentRef.createElement("div");
        emptyCard.className = "computer-form-card";
        const p = documentRef.createElement("p");
        p.className = "computer-empty";
        p.textContent = `No ${kindDef.label} records found. Use + New Record to add one.`;
        emptyCard.append(p);
        nodes.push(emptyCard);
        container.append(...nodes);
        return;
      }

      const form = documentRef.createElement("form");
      form.className = "computer-form-card";
      form.dataset.computerRole = "browse-form";

      const formMeta = documentRef.createElement("div");
      formMeta.className = "computer-form-meta";
      const heading = documentRef.createElement("h3");
      heading.textContent = state.isNewRecord
        ? `New ${kindDef.label}`
        : activeRecord.name || activeRecord.id;
      const badge = documentRef.createElement("span");
      badge.className = "route-pill";
      badge.textContent = state.isNewRecord
        ? `${kindDef.kind} · unsaved`
        : `${kindDef.kind} · ${activeRecord.id}`;
      formMeta.append(heading, badge);
      form.append(formMeta);

      const fieldsGrid = documentRef.createElement("div");
      fieldsGrid.className = "computer-fields-grid";
      const inputs = [];
      const props = kindDef.properties.length > 0 ? kindDef.properties : [];

      for (const pd of props) {
        const hasDraft = Object.prototype.hasOwnProperty.call(state.draftValues, pd.name);
        const initVal = hasDraft
          ? state.draftValues[pd.name]
          : state.isNewRecord
            ? pd.default ?? ""
            : activeRecord?.properties?.[pd.name] ?? activeRecord?.[pd.name] ?? "";
        const { wrapper, input } = buildFieldControl(
          documentRef,
          "computer-field",
          pd,
          initVal,
          state.fieldErrors[pd.name] || "",
          "browse",
        );
        inputs.push(input);
        fieldsGrid.append(wrapper);
      }

      form.append(fieldsGrid);

      const formFooter = documentRef.createElement("div");
      formFooter.className = "computer-form-footer";
      const submitBtn = documentRef.createElement("button");
      submitBtn.type = "submit";
      submitBtn.className = "action-btn primary-btn";
      submitBtn.dataset.computerRole = "form-submit-save";
      submitBtn.disabled = state.busy;
      submitBtn.textContent = state.isNewRecord ? `Create ${kindDef.label}` : "Save Changes";
      formFooter.append(submitBtn);
      form.append(formFooter);

      saveBtn.addEventListener("click", () => triggerSave(inputs));
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        triggerSave(inputs);
      });

      nodes.push(form);
      container.append(...nodes);
      return;
    }

    toolbar.append(actionGroup);
    container.append(toolbar);

    const nodes = [];
    if (state.statusText) {
      const statusP = documentRef.createElement("p");
      statusP.className = state.statusOk ? "computer-status-ok" : "computer-status-err";
      statusP.setAttribute("role", "status");
      statusP.textContent = state.statusText;
      nodes.push(statusP);
    }
    renderUnlockBanner(nodes);

    if (state.formMode === "find") {
      const findForm = documentRef.createElement("form");
      findForm.className = "computer-form-card";
      findForm.dataset.computerRole = "find-form";

      const queryGroup = documentRef.createElement("div");
      queryGroup.className = "computer-field";
      const queryLbl = documentRef.createElement("label");
      queryLbl.htmlFor = "computer-find-query";
      queryLbl.textContent = `Search ${kindDef?.label || "Records"} (Any Field)`;
      const queryInput = documentRef.createElement("input");
      queryInput.id = "computer-find-query";
      queryInput.type = "search";
      queryInput.dataset.computerRole = "find-query";
      queryInput.placeholder = "Type keyword across all fields...";
      queryInput.value = state.findQuery;
      queryGroup.append(queryLbl, queryInput);
      findForm.append(queryGroup);

      const criteriaGrid = documentRef.createElement("div");
      criteriaGrid.className = "computer-fields-grid";
      const findInputs = [];
      for (const pd of kindDef?.properties || []) {
        const { wrapper, input } = buildFieldControl(
          documentRef,
          "computer-find",
          pd,
          state.findCriteria[pd.name] ?? "",
          "",
          "find",
        );
        findInputs.push(input);
        criteriaGrid.append(wrapper);
      }
      if (findInputs.length > 0) {
        findForm.append(criteriaGrid);
      }

      const findActions = documentRef.createElement("div");
      findActions.className = "computer-form-footer";
      const performBtn = documentRef.createElement("button");
      performBtn.type = "submit";
      performBtn.className = "action-btn primary-btn";
      performBtn.dataset.computerRole = "perform-find";
      performBtn.textContent = "Perform Find";

      const clearFindBtn = documentRef.createElement("button");
      clearFindBtn.type = "button";
      clearFindBtn.className = "action-btn";
      clearFindBtn.dataset.computerRole = "clear-find";
      clearFindBtn.textContent = "Show All";
      clearFindBtn.addEventListener("click", () => {
        state.findQuery = "";
        state.findCriteria = {};
        state.foundRecordIds = null;
        state.findResults = [];
        state.recordIndex = 0;
        state.statusText = "";
        render();
      });

      findActions.append(performBtn, clearFindBtn);
      findForm.append(findActions);

      findForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        state.findQuery = String(queryInput.value ?? "");
        const nextCriteria = {};
        for (const inp of findInputs) {
          const pName = inp.dataset.propName;
          if (pName) nextCriteria[pName] = String(inp.value ?? "");
        }
        state.findCriteria = nextCriteria;
        await executePerformFind(kindDef, allKindRecords);
      });

      nodes.push(findForm);

      const previewList =
        state.foundRecordIds instanceof Set ? state.findResults : allKindRecords;
      const resultsBox = documentRef.createElement("div");
      resultsBox.className = "computer-find-results";
      const resHeading = documentRef.createElement("h3");
      resHeading.textContent =
        state.foundRecordIds instanceof Set
          ? `Found Set (${previewList.length})`
          : `All ${kindDef?.label || "Records"} (${previewList.length})`;
      resultsBox.append(resHeading);

      if (previewList.length === 0) {
        const emptyP = documentRef.createElement("p");
        emptyP.className = "computer-empty";
        emptyP.textContent = "No matching records.";
        resultsBox.append(emptyP);
      } else {
        const ul = documentRef.createElement("ul");
        ul.className = "computer-find-list";
        for (const rec of previewList) {
          const li = documentRef.createElement("li");
          const btn = documentRef.createElement("button");
          btn.type = "button";
          btn.className = "action-btn computer-find-hit-btn";
          btn.dataset.computerRole = "find-hit";
          btn.dataset.recordId = rec.id;
          btn.textContent = `${rec.name || rec.id} (${rec.kind})`;
          btn.addEventListener("click", () => {
            const visibleNow = getRecordsForActiveKind();
            const foundIdx = visibleNow.findIndex((r) => r.id === rec.id);
            state.formMode = "browse";
            state.isNewRecord = false;
            state.recordIndex = foundIdx >= 0 ? foundIdx : 0;
            state.draftValues = {};
            state.fieldErrors = {};
            render();
          });
          li.append(btn);
          ul.append(li);
        }
        resultsBox.append(ul);
      }
      nodes.push(resultsBox);
      container.append(...nodes);
      return;
    }

    // Layout mode: Inspect Kind fields, constraints, rules & relations
    const layoutCard = documentRef.createElement("div");
    layoutCard.className = "computer-form-card computer-layout-inspector";
    layoutCard.dataset.computerRole = "layout-inspector";

    const layoutHeader = documentRef.createElement("div");
    layoutHeader.className = "computer-form-meta";
    const lh3 = documentRef.createElement("h3");
    lh3.textContent = `${kindDef?.label || "Kind"} Schema & Rules`;
    const verbPill = documentRef.createElement("span");
    verbPill.className = "route-pill";
    verbPill.textContent = `verb: ${resolveCreateVerbForKind(kindDef?.kind || "", bp)}`;
    layoutHeader.append(lh3, verbPill);
    layoutCard.append(layoutHeader);

    const schemaScroll = documentRef.createElement("div");
    schemaScroll.className = "computer-table-scroll";
    const schemaTable = documentRef.createElement("table");
    schemaTable.className = "computer-table";
    const thead = documentRef.createElement("thead");
    const hRow = documentRef.createElement("tr");
    for (const colTitle of ["Field", "Type", "Constraints", "Default"]) {
      const th = documentRef.createElement("th");
      th.scope = "col";
      th.textContent = colTitle;
      hRow.append(th);
    }
    thead.append(hRow);
    const tbody = documentRef.createElement("tbody");
    for (const pd of kindDef?.properties || []) {
      const tr = documentRef.createElement("tr");
      const constraints = [
        pd.required ? "required" : "",
        pd.unique ? "unique" : "",
      ]
        .filter(Boolean)
        .join(", ") || "optional";
      const cells = [
        `${pd.label} (${pd.name})`,
        pd.type,
        constraints,
        pd.default !== undefined ? String(pd.default) : "—",
      ];
      for (const cText of cells) {
        const td = documentRef.createElement("td");
        td.textContent = cText;
        tr.append(td);
      }
      tbody.append(tr);
    }
    schemaTable.append(thead, tbody);
    schemaScroll.append(schemaTable);
    layoutCard.append(schemaScroll);

    const { rules, relations } = resolveKindRules(bp, kindDef?.kind || "");
    const rulesHeading = documentRef.createElement("h4");
    rulesHeading.textContent = `Allowed Actions & Rules (${rules.length})`;
    layoutCard.append(rulesHeading);

    if (rules.length === 0) {
      const noRules = documentRef.createElement("p");
      noRules.className = "computer-empty";
      noRules.textContent = "Default CRUD permissions apply (no custom Kind rulebooks declared).";
      layoutCard.append(noRules);
    } else {
      const rList = documentRef.createElement("ul");
      rList.className = "computer-rules-list";
      for (const rule of rules) {
        const li = documentRef.createElement("li");
        li.className = "computer-rule-item";
        li.textContent = `[${rule.phase || "rule"}] ${rule.verb || "*"} on ${formatRuleSexpr(rule.targetSpec)} when ${formatRuleSexpr(rule.condition)} -> ${formatRuleSexpr(rule.effect)}`;
        rList.append(li);
      }
      layoutCard.append(rList);
    }

    if (relations.length > 0) {
      const relHeading = documentRef.createElement("h4");
      relHeading.textContent = `Relations (${relations.length})`;
      layoutCard.append(relHeading);
      const relList = documentRef.createElement("ul");
      relList.className = "computer-rules-list";
      for (const rel of relations) {
        const li = documentRef.createElement("li");
        li.className = "computer-rule-item";
        li.textContent = `${rel.name}: ${rel.fromKind} -> ${rel.toKind} (${rel.cardinality || "many"})`;
        relList.append(li);
      }
      layoutCard.append(relList);
    }

    nodes.push(layoutCard);
    container.append(...nodes);
  }

  function renderDatasheetViewTab(container, kinds, kindDef) {
    const scene = state.scene || {};
    const allRecords = resolveRecordsForKind(scene, state.activeKind, {
      sitemap: state.sitemap,
    });
    const visibleRows = filterAndSortRecords(allRecords, {
      query: state.datasheetFilter,
      sortField: state.sortField,
      sortDir: state.sortDir,
    });

    const toolbar = documentRef.createElement("div");
    toolbar.className = "computer-fm-toolbar";

    const kindGroup = documentRef.createElement("div");
    kindGroup.className = "computer-toolbar-group";
    const kindLbl = documentRef.createElement("label");
    kindLbl.htmlFor = "computer-ds-kind-select";
    kindLbl.className = "computer-toolbar-label";
    kindLbl.textContent = "Table";
    kindGroup.append(kindLbl, buildKindSelect(kinds, "computer-ds-kind-select", "datasheet-kind-select"));
    toolbar.append(kindGroup);

    const filterGroup = documentRef.createElement("div");
    filterGroup.className = "computer-toolbar-group computer-ds-filter-wrap";
    const filterLbl = documentRef.createElement("label");
    filterLbl.htmlFor = "computer-ds-filter";
    filterLbl.className = "computer-toolbar-label";
    filterLbl.textContent = "Filter";
    const filterInput = documentRef.createElement("input");
    filterInput.id = "computer-ds-filter";
    filterInput.type = "search";
    filterInput.dataset.computerRole = "datasheet-filter";
    filterInput.placeholder = "Filter rows...";
    filterInput.value = state.datasheetFilter;
    filterGroup.append(filterLbl, filterInput);
    toolbar.append(filterGroup);

    const rightGroup = documentRef.createElement("div");
    rightGroup.className = "computer-toolbar-group";
    const countSpan = documentRef.createElement("span");
    countSpan.className = "computer-record-counter";
    countSpan.dataset.computerRole = "datasheet-count";
    countSpan.textContent = `Showing ${visibleRows.length} of ${allRecords.length}`;

    const newBtn = documentRef.createElement("button");
    newBtn.type = "button";
    newBtn.className = "action-btn primary-btn";
    newBtn.dataset.computerRole = "datasheet-new-record";
    newBtn.textContent = "+ New Record";
    newBtn.disabled = !kindDef;
    newBtn.addEventListener("click", () => {
      state.tab = "form";
      state.formMode = "browse";
      state.isNewRecord = true;
      state.draftValues = createDefaultDraft(kindDef);
      state.fieldErrors = {};
      state.statusText = "";
      render();
    });

    rightGroup.append(countSpan, newBtn);
    toolbar.append(rightGroup);
    container.append(toolbar);

    const cols = buildDatasheetColumns(kindDef);
    const scrollWrap = documentRef.createElement("div");
    scrollWrap.className = "computer-table-scroll";

    const table = documentRef.createElement("table");
    table.className = "computer-table computer-datasheet-table";
    table.dataset.computerRole = "datasheet-table";

    const thead = documentRef.createElement("thead");
    const headRow = documentRef.createElement("tr");

    const openColTh = documentRef.createElement("th");
    openColTh.scope = "col";
    openColTh.textContent = "Open";
    headRow.append(openColTh);

    for (const col of cols) {
      const th = documentRef.createElement("th");
      th.scope = "col";
      const isSorted = state.sortField === col.key;
      th.setAttribute(
        "aria-sort",
        isSorted ? (state.sortDir === "desc" ? "descending" : "ascending") : "none",
      );
      const sortBtn = documentRef.createElement("button");
      sortBtn.type = "button";
      sortBtn.className = "computer-sort-btn";
      sortBtn.dataset.computerRole = "sort-col";
      sortBtn.dataset.sortField = col.key;
      const indicator = isSorted ? (state.sortDir === "desc" ? " ▼" : " ▲") : "";
      sortBtn.textContent = `${col.label}${indicator}`;
      sortBtn.addEventListener("click", () => {
        if (state.sortField === col.key) {
          state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
        } else {
          state.sortField = col.key;
          state.sortDir = "asc";
        }
        render();
      });
      th.append(sortBtn);
      headRow.append(th);
    }
    thead.append(headRow);

    const tbody = documentRef.createElement("tbody");

    const renderBodyRows = (rows) => {
      const rowNodes = [];
      if (rows.length === 0) {
        const emptyTr = documentRef.createElement("tr");
        const emptyTd = documentRef.createElement("td");
        emptyTd.colSpan = cols.length + 1;
        emptyTd.className = "computer-empty";
        emptyTd.textContent = "No matching records.";
        emptyTr.append(emptyTd);
        rowNodes.push(emptyTr);
      } else {
        const currentSelectedId = allRecords[state.recordIndex]?.id || "";
        for (const rec of rows) {
          const tr = documentRef.createElement("tr");
          tr.dataset.computerRole = "datasheet-row";
          tr.dataset.recordId = rec.id;
          if (rec.id && rec.id === currentSelectedId) {
            tr.className = "is-selected";
          }

          const jumpToForm = () => {
            state.foundRecordIds = null;
            const targetIdx = allRecords.findIndex((r) => r.id === rec.id);
            state.tab = "form";
            state.formMode = "browse";
            state.isNewRecord = false;
            state.recordIndex = targetIdx >= 0 ? targetIdx : 0;
            state.draftValues = {};
            state.fieldErrors = {};
            state.statusText = "";
            render();
          };

          const openTd = documentRef.createElement("td");
          const openBtn = documentRef.createElement("button");
          openBtn.type = "button";
          openBtn.className = "action-btn computer-row-btn";
          openBtn.dataset.computerRole = "datasheet-open-row";
          openBtn.dataset.recordId = rec.id;
          openBtn.textContent = "Form";
          openBtn.setAttribute("aria-label", `Open ${rec.name || rec.id} in Form View`);
          openBtn.addEventListener("click", (e) => {
            if (typeof e?.stopPropagation === "function") e.stopPropagation();
            jumpToForm();
          });
          openTd.append(openBtn);
          tr.append(openTd);

          for (const col of cols) {
            const td = documentRef.createElement("td");
            td.textContent = formatCellValue(getRecordFieldValue(rec, col.key), col.type);
            tr.append(td);
          }
          tr.addEventListener("click", jumpToForm);
          rowNodes.push(tr);
        }
      }
      tbody.replaceChildren(...rowNodes);
    };

    filterInput.addEventListener("input", () => {
      state.datasheetFilter = String(filterInput.value ?? "");
      const filteredNow = filterAndSortRecords(allRecords, {
        query: state.datasheetFilter,
        sortField: state.sortField,
        sortDir: state.sortDir,
      });
      countSpan.textContent = `Showing ${filteredNow.length} of ${allRecords.length}`;
      renderBodyRows(filteredNow);
    });

    renderBodyRows(visibleRows);
    table.append(thead, tbody);
    scrollWrap.append(table);
    container.append(scrollWrap);
  }

  function resolvePreviewHtml(mode, extraOpts = {}) {
    const scene = state.scene || {};
    const bp = getActiveBlueprint();
    const resolvedDesign =
      extraOpts.design || (mode === "modern" ? state.templateDesign || "" : mode);
    if (state.templateDraftHtml && mode === "modern") {
      const records = getRecordsForActiveKind();
      const activeRecord = extraOpts.activeRecord || records[0] || null;
      const rendered = String(state.templateDraftHtml)
        .replace(/\{\{\s*world\.title\s*\}\}/gi, escapeHtmlAttr(scene?.title || "World"))
        .replace(/\{\{\s*room\.name\s*\}\}/gi, escapeHtmlAttr(scene?.room?.name || ""))
        .replace(/\{\{\s*room\.route\s*\}\}/gi, escapeHtmlAttr(scene?.room?.route || "/"))
        .replace(
          /\{\{\s*record\.title\s*\}\}/gi,
          escapeHtmlAttr(getRecordTitle(activeRecord) || "Untitled"),
        );
      return rendered;
    }
    if (typeof renderDesignPreviewHtml === "function") {
      const out = renderDesignPreviewHtml(scene, {
        mode,
        blueprint: bp,
        design: resolvedDesign,
        customTemplateHtml: state.templateDraftHtml || "",
        ...extraOpts,
      });
      if (typeof out === "string" && out.trim()) {
        return out;
      }
    }
    return buildFallbackDesignHtml(scene, { mode, design: resolvedDesign, ...extraOpts });
  }

  function escapeHtmlAttr(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function buildFallbackLslSpec(scene, bp) {
    const title = String(scene?.title || bp?.title || "Untitled World");
    const roomName = String(scene?.room?.name || "Entry Room");
    const roomRoute = String(scene?.room?.route || "/");
    const kinds = getKinds();
    const lines = [
      "#lang lsl",
      `(world "${title.replace(/"/g, '\\"')}"`,
      `  (room ${String(scene?.room?.id || "entry").replace(/[^a-zA-Z0-9_-]/g, "-")} "${roomName.replace(/"/g, '\\"')}"`,
      `    (route "${roomRoute.replace(/"/g, '\\"')}")))`,
    ];
    for (const k of kinds.slice(0, 6)) {
      lines.push(`(kind ${k.kind})`);
    }
    return `${lines.join("\n")}\n`;
  }

  function renderModernWebTab(container) {
    const scene = state.scene || {};
    const records = getRecordsForActiveKind();
    const activeRecord = records[getClampedRecordIndex(records)] || null;

    const toolbar = documentRef.createElement("div");
    toolbar.className = "computer-fm-toolbar";

    const badge = documentRef.createElement("span");
    badge.className = "route-pill";
    badge.textContent = `Design: ${state.templateDesign || scene?.design?.preset || scene?.theme || "modern"}`;
    toolbar.append(badge);

    const vpGroup = documentRef.createElement("div");
    vpGroup.className = "computer-mode-pills";
    vpGroup.setAttribute("role", "radiogroup");
    vpGroup.setAttribute("aria-label", "Preview viewport");
    for (const vp of [
      { id: "desktop", label: "Desktop" },
      { id: "mobile", label: "Mobile 390px" },
    ]) {
      const btn = documentRef.createElement("button");
      btn.type = "button";
      btn.className = "action-btn";
      btn.dataset.previewViewport = vp.id;
      btn.setAttribute("aria-pressed", String(state.modernViewport === vp.id));
      btn.textContent = vp.label;
      btn.addEventListener("click", () => {
        state.modernViewport = vp.id;
        render();
      });
      vpGroup.append(btn);
    }
    toolbar.append(vpGroup);

    const refreshBtn = documentRef.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.className = "action-btn";
    refreshBtn.dataset.computerRole = "refresh-preview";
    refreshBtn.textContent = "Refresh Preview";
    refreshBtn.addEventListener("click", () => render());
    toolbar.append(refreshBtn);

    const exportBtn = documentRef.createElement("button");
    exportBtn.type = "button";
    exportBtn.className = "action-btn";
    exportBtn.dataset.computerRole = "export-web-bundle";
    exportBtn.textContent = "Export Source Pack ZIP";
    exportBtn.addEventListener("click", async () => {
      try {
        const mod = await import("./static-bundle.js");
        const compileFn = mod?.compileStaticBundle || mod?.buildStaticBundle;
        const zipFn = mod?.createStoredZipBytes;
        if (typeof compileFn === "function" && typeof zipFn === "function") {
          const bp = getActiveBlueprint() || {};
          const slug = String(scene?.worldId || bp?.worldId || scene?.title || "lsl-site")
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9-]+/g, "-")
            .replace(/^-+|-+$/g, "") || "lsl-site";
          const bundle = compileFn({
            worldId: scene?.worldId || bp?.worldId || slug,
            slug,
            title: scene?.title || bp?.title || "LSL Site",
            subtitle: scene?.subtitle || bp?.subtitle || "",
            intro: scene?.intro || bp?.intro || "",
            lslSource: scene?.lslSource || bp?.lslSource || "",
            includeWorkflows: true,
            includeLslSource: true,
            scene,
            blueprint: bp,
            sitemap: state.sitemap,
            snapshot: {
              worldId: scene?.worldId || bp?.worldId || slug,
              title: scene?.title || bp?.title || "LSL Site",
              currentRoom: scene?.room?.id || "",
              things: Array.isArray(scene?.allThings) ? scene.allThings : [],
            },
          });
          const zipBytes = zipFn(bundle.files || {});
          const filename = `${slug}-source-pack.zip`;
          if (typeof globalThis.Blob === "function" && typeof globalThis.URL?.createObjectURL === "function") {
            const blob = new globalThis.Blob([zipBytes], { type: "application/zip" });
            const url = globalThis.URL.createObjectURL(blob);
            const a = documentRef.createElement("a");
            a.href = url;
            a.download = filename;
            documentRef.body?.append?.(a);
            a.click?.();
            a.remove?.();
            globalThis.URL.revokeObjectURL?.(url);
          }
          setStatus(`Source-Pack ZIP exported (${filename}).`, true);
        } else {
          setStatus("Static bundle exporter unavailable.", false);
        }
      } catch (err) {
        setStatus(`Web bundle export unavailable: ${err?.message || "standalone build"}`, false);
      }
      render();
    });
    toolbar.append(exportBtn);

    container.append(toolbar);

    const templateDrawer = documentRef.createElement("details");
    templateDrawer.className = "computer-template-drawer";
    templateDrawer.dataset.computerRole = "template-editor";
    if (state.templateEditorOpen) {
      templateDrawer.open = true;
    }
    templateDrawer.addEventListener("toggle", () => {
      state.templateEditorOpen = Boolean(templateDrawer.open);
    });

    const drawerSummary = documentRef.createElement("summary");
    drawerSummary.textContent = "TAL / METAL Template & Theme Editor";
    templateDrawer.append(drawerSummary);

    const drawerBody = documentRef.createElement("div");
    drawerBody.className = "computer-template-body";

    const presetRow = documentRef.createElement("div");
    presetRow.className = "computer-fm-toolbar";

    const presetLabel = documentRef.createElement("label");
    presetLabel.textContent = "Preset: ";
    const presetSelect = documentRef.createElement("select");
    presetSelect.className = "computer-select";
    presetSelect.dataset.computerRole = "template-preset-select";
    for (const preset of [
      "swiss-business",
      "classic-editorial",
      "warm-craft",
      "minimal-studio",
      "wikipedia",
      "dokuwiki",
      "c2wiki",
      "catalog-store",
      "vintage-web-1996",
      "vintage-crt",
    ]) {
      const opt = documentRef.createElement("option");
      opt.value = preset;
      opt.textContent = preset;
      if ((state.templateDesign || scene?.design?.preset || scene?.theme || "swiss-business") === preset) {
        opt.selected = true;
      }
      presetSelect.append(opt);
    }
    presetSelect.addEventListener("change", () => {
      state.templateDesign = presetSelect.value;
      render();
    });
    presetLabel.append(presetSelect);
    presetRow.append(presetLabel);

    const htmlInput = documentRef.createElement("textarea");
    htmlInput.className = "computer-code-textarea";
    htmlInput.rows = 6;
    htmlInput.dataset.computerRole = "template-html-input";
    htmlInput.setAttribute("aria-label", "HTML template with TAL slots");
    htmlInput.placeholder =
      "<!DOCTYPE html><html><body><h1 tal:content=\"world/title\">{{world.title}}</h1><p>{{room.name}} ({{room.route}})</p></body></html>";
    htmlInput.value = state.templateDraftHtml;
    htmlInput.addEventListener("input", () => {
      state.templateDraftHtml = String(htmlInput.value ?? "");
    });

    const applyTemplateBtn = documentRef.createElement("button");
    applyTemplateBtn.type = "button";
    applyTemplateBtn.className = "action-btn";
    applyTemplateBtn.dataset.computerRole = "apply-template-btn";
    applyTemplateBtn.textContent = "Apply Template Preview";
    applyTemplateBtn.addEventListener("click", async () => {
      if (typeof onApplyTemplate === "function") {
        const res = await onApplyTemplate({
          preset: state.templateDesign || presetSelect.value,
          html: state.templateDraftHtml,
        });
        if (res?.scene) state.scene = res.scene;
      }
      setStatus("Template preview updated.", true);
      render();
    });

    const resetTemplateBtn = documentRef.createElement("button");
    resetTemplateBtn.type = "button";
    resetTemplateBtn.className = "action-btn";
    resetTemplateBtn.textContent = "Reset Template";
    resetTemplateBtn.addEventListener("click", () => {
      state.templateDraftHtml = "";
      state.templateDesign = "";
      setStatus("Template reset to compiled blueprint design.", true);
      render();
    });

    presetRow.append(applyTemplateBtn, resetTemplateBtn);
    drawerBody.append(presetRow, htmlInput);
    templateDrawer.append(drawerBody);
    container.append(templateDrawer);

    const frameWrap = documentRef.createElement("div");
    frameWrap.className =
      state.modernViewport === "mobile"
        ? "computer-preview-wrap is-mobile"
        : "computer-preview-wrap";

    const iframe = documentRef.createElement("iframe");
    iframe.className = "computer-preview-frame";
    iframe.setAttribute("sandbox", "");
    iframe.setAttribute("title", "Modern Web Preview");
    iframe.dataset.previewMode = "modern";
    const html = resolvePreviewHtml("modern", { activeRecord });
    iframe.setAttribute("srcdoc", html);

    frameWrap.append(iframe);
    container.append(frameWrap);
  }

  function renderCardSpecTab(container) {
    const scene = state.scene || {};
    const bp = getActiveBlueprint() || {};
    const worldSource = String(
      scene?.lslSource || bp?.lslSource || buildFallbackLslSpec(scene, bp),
    );
    const worldKey = `${scene?.id || scene?.title || ""}:${worldSource.length}`;
    if (!state.specDraft || state.specWorldKey !== worldKey) {
      state.specDraft = worldSource;
      state.specWorldKey = worldKey;
    }

    const toolbar = documentRef.createElement("div");
    toolbar.className = "computer-fm-toolbar";

    const compileBtn = documentRef.createElement("button");
    compileBtn.type = "button";
    compileBtn.className = "action-btn";
    compileBtn.dataset.computerAction = "compile-spec";
    compileBtn.textContent = "Compile & Apply";
    compileBtn.addEventListener("click", async () => {
      if (typeof onCompileWorld !== "function") {
        state.specStatusText = "Local compile adapter not wired.";
        state.specStatusOk = false;
        render();
        return;
      }
      state.busy = true;
      try {
        const result = await onCompileWorld(state.specDraft);
        state.specDiagnostics = Array.isArray(result?.diagnostics) ? result.diagnostics : [];
        if (result?.ok) {
          if (result.scene) state.scene = result.scene;
          if (result.blueprint) state.blueprint = result.blueprint;
          state.specStatusText = result.message || "Compiled and applied to active world.";
          state.specStatusOk = true;
        } else {
          state.specStatusText = result?.error || "Compilation failed.";
          state.specStatusOk = false;
        }
      } catch (err) {
        state.specStatusText = err?.message || "Compilation error.";
        state.specStatusOk = false;
      } finally {
        state.busy = false;
        render();
      }
    });
    toolbar.append(compileBtn);

    const formatBtn = documentRef.createElement("button");
    formatBtn.type = "button";
    formatBtn.className = "action-btn";
    formatBtn.dataset.computerAction = "format-spec";
    formatBtn.textContent = "Format LSL";
    formatBtn.addEventListener("click", async () => {
      if (typeof onFormatLsl === "function") {
        const formatted = await onFormatLsl(state.specDraft);
        if (typeof formatted === "string" && formatted.trim()) {
          state.specDraft = formatted;
          state.specStatusText = "Formatted LSL source.";
          state.specStatusOk = true;
          render();
        }
      }
    });
    toolbar.append(formatBtn);

    const resetBtn = documentRef.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "action-btn";
    resetBtn.textContent = "Reset Source";
    resetBtn.addEventListener("click", () => {
      state.specDraft = worldSource;
      state.specDiagnostics = [];
      state.specStatusText = "Source reset to loaded world.";
      state.specStatusOk = true;
      render();
    });
    toolbar.append(resetBtn);

    if (typeof onForkWorld === "function") {
      const forkBtn = documentRef.createElement("button");
      forkBtn.type = "button";
      forkBtn.className = "action-btn";
      forkBtn.dataset.action = "fork-world";
      forkBtn.textContent = "Fork This World";
      forkBtn.addEventListener("click", async () => {
        const res = await onForkWorld({ specSource: state.specDraft });
        if (res?.scene) state.scene = res.scene;
        setStatus(res?.message || (res?.ok ? "Fork created." : "Fork failed."), Boolean(res?.ok));
        render();
      });
      toolbar.append(forkBtn);
    }

    container.append(toolbar);

    const editorLabel = documentRef.createElement("label");
    editorLabel.className = "computer-spec-label";
    editorLabel.textContent = "HyperCard / #lang lsl Card Spec";
    const editor = documentRef.createElement("textarea");
    editor.className = "computer-code-textarea computer-spec-textarea";
    editor.rows = 11;
    editor.dataset.computerRole = "spec-editor";
    editor.setAttribute("aria-label", "HyperCard LSL Source Editor");
    editor.value = state.specDraft;
    editor.addEventListener("input", () => {
      state.specDraft = String(editor.value ?? "");
    });
    container.append(editorLabel, editor);

    if (state.specStatusText || state.specDiagnostics.length > 0) {
      const diagBox = documentRef.createElement("div");
      diagBox.className = state.specStatusOk
        ? "computer-spec-diagnostics is-ok"
        : "computer-spec-diagnostics is-error";
      diagBox.dataset.computerRole = "spec-diagnostics";
      const summaryP = documentRef.createElement("p");
      summaryP.textContent =
        state.specStatusText || `${state.specDiagnostics.length} diagnostic(s).`;
      diagBox.append(summaryP);
      if (state.specDiagnostics.length > 0) {
        const ul = documentRef.createElement("ul");
        for (const diag of state.specDiagnostics) {
          const li = documentRef.createElement("li");
          const lineInfo = diag?.line ? `L${diag.line}:${diag.column || 1} ` : "";
          li.textContent = `${lineInfo}${diag?.message || String(diag)}`;
          ul.append(li);
        }
        diagBox.append(ul);
      }
      container.append(diagBox);
    }

    // Rulebook & Xanadu / Stage-Link Inspector
    const inspector = documentRef.createElement("section");
    inspector.className = "computer-spec-inspector";
    inspector.dataset.computerRole = "spec-inspector";
    const inspHeading = documentRef.createElement("h3");
    inspHeading.textContent = "Blueprint Inspector";
    const statsP = documentRef.createElement("p");
    const ruleCount = Array.isArray(bp?.rules) ? bp.rules.length : 0;
    const kindCount = getKinds().length;
    const stageLinks = Array.isArray(bp?.stageLinks) ? bp.stageLinks : [];
    const transclusions = Array.isArray(bp?.transclusions) ? bp.transclusions : [];
    statsP.textContent = `Kinds: ${kindCount} | Rules: ${ruleCount} | Stage Links: ${stageLinks.length} | Transclusions: ${transclusions.length}`;
    inspector.append(inspHeading, statsP);

    if (transclusions.length > 0) {
      const tList = documentRef.createElement("ul");
      tList.className = "computer-inspector-list";
      for (const tr of transclusions) {
        const li = documentRef.createElement("li");
        li.textContent = `[[transclude:@${tr.handle || ""}/${tr.slug || ""}/${tr.record || tr.recordSlug || ""}${tr.version ? `@v${tr.version}` : ""}]]`;
        tList.append(li);
      }
      inspector.append(tList);
    }
    container.append(inspector);

    // Patch Inbox & Diff Preview
    const patchSection = documentRef.createElement("section");
    patchSection.className = "computer-patch-inbox";
    patchSection.dataset.computerRole = "patch-inbox";
    const patchHeader = documentRef.createElement("div");
    patchHeader.className = "computer-fm-toolbar";
    const patchHeading = documentRef.createElement("h3");
    patchHeading.textContent = "Patch Inbox & Sandbox Merge";
    patchHeader.append(patchHeading);

    if (typeof onFetchPatches === "function") {
      const refreshPatchesBtn = documentRef.createElement("button");
      refreshPatchesBtn.type = "button";
      refreshPatchesBtn.className = "action-btn";
      refreshPatchesBtn.dataset.computerAction = "refresh-patches";
      refreshPatchesBtn.textContent = "Refresh Patches";
      refreshPatchesBtn.addEventListener("click", async () => {
        const res = await onFetchPatches();
        state.patches = Array.isArray(res?.patches) ? res.patches : [];
        state.patchesLoaded = true;
        state.patchStatusText = res?.ok
          ? `Loaded ${state.patches.length} patch(es).`
          : res?.error || "Could not load patches.";
        state.patchStatusOk = Boolean(res?.ok);
        render();
      });
      patchHeader.append(refreshPatchesBtn);
    }

    if (typeof onSubmitPatch === "function") {
      const submitPatchBtn = documentRef.createElement("button");
      submitPatchBtn.type = "button";
      submitPatchBtn.className = "action-btn";
      submitPatchBtn.dataset.computerAction = "submit-patch";
      submitPatchBtn.textContent = "Submit Spec as Patch";
      submitPatchBtn.addEventListener("click", async () => {
        const res = await onSubmitPatch({
          patch_kind: "lsl_diff",
          title: `Spec update (${scene?.room?.name || "world"})`,
          lsl_patch_source: state.specDraft,
        });
        if (res?.ok && res?.patch) {
          state.patches = [res.patch, ...state.patches];
          state.patchStatusText = `Submitted patch ${res.patch.id || ""}.`;
          state.patchStatusOk = true;
        } else {
          state.patchStatusText = res?.error || "Patch submission failed.";
          state.patchStatusOk = false;
        }
        render();
      });
      patchHeader.append(submitPatchBtn);
    }
    patchSection.append(patchHeader);

    if (state.patchStatusText) {
      const pStatus = documentRef.createElement("p");
      pStatus.className = state.patchStatusOk ? "computer-status-ok" : "computer-status-err";
      pStatus.textContent = state.patchStatusText;
      patchSection.append(pStatus);
    }

    if (state.patches.length === 0) {
      const emptyP = documentRef.createElement("p");
      emptyP.textContent = "No queued patches for this world.";
      patchSection.append(emptyP);
    } else {
      for (const patch of state.patches) {
        const card = documentRef.createElement("article");
        card.className = "computer-patch-card";
        card.dataset.patchId = String(patch.id || "");
        const titleElPatch = documentRef.createElement("h4");
        titleElPatch.textContent = `${patch.title || "Untitled Patch"} [${patch.status || "pending"}]`;
        const metaEl = documentRef.createElement("p");
        metaEl.textContent = `Author: @${patch.authorHandle || patch.author_handle || "unknown"} | Kind: ${patch.patchKind || patch.patch_kind || "patch"} | Base v${patch.baseVersion || patch.base_version || 1}`;
        const diffPre = documentRef.createElement("pre");
        diffPre.className = "computer-patch-diff";
        diffPre.textContent = String(
          patch?.diff?.unified_diff || patch.lslPatchSource || patch.lsl_patch_source || "",
        );
        const actions = documentRef.createElement("div");
        actions.className = "computer-fm-toolbar";

        if (typeof onPreviewPatch === "function") {
          const prevBtn = documentRef.createElement("button");
          prevBtn.type = "button";
          prevBtn.className = "action-btn";
          prevBtn.dataset.computerAction = "preview-patch";
          prevBtn.textContent = "Preview Patch in Sandbox";
          prevBtn.addEventListener("click", async () => {
            const res = await onPreviewPatch(patch);
            state.patchStatusText = res?.ok
              ? `Sandbox preview compiled cleanly (${patch.id}).`
              : res?.error || "Sandbox preview failed.";
            state.patchStatusOk = Boolean(res?.ok);
            render();
          });
          actions.append(prevBtn);
        }

        if (typeof onMergePatch === "function" && patch.status !== "merged") {
          const mergeBtn = documentRef.createElement("button");
          mergeBtn.type = "button";
          mergeBtn.className = "action-btn";
          mergeBtn.dataset.computerAction = "merge-patch";
          mergeBtn.textContent = "Approve & Merge";
          mergeBtn.addEventListener("click", async () => {
            const res = await onMergePatch(patch);
            if (res?.ok && res?.patch) {
              state.patches = state.patches.map((p) => (p.id === patch.id ? res.patch : p));
              state.patchStatusText = `Merged patch ${patch.id}.`;
              state.patchStatusOk = true;
            } else {
              state.patchStatusText = res?.error || "Merge gate rejected patch.";
              state.patchStatusOk = false;
            }
            render();
          });
          actions.append(mergeBtn);
        }

        if (typeof onRollbackPatch === "function" && patch.status === "merged") {
          const rbBtn = documentRef.createElement("button");
          rbBtn.type = "button";
          rbBtn.className = "action-btn";
          rbBtn.dataset.computerAction = "rollback-patch";
          rbBtn.textContent = "Rollback";
          rbBtn.addEventListener("click", async () => {
            const res = await onRollbackPatch(patch);
            if (res?.ok && res?.patch) {
              state.patches = state.patches.map((p) => (p.id === patch.id ? res.patch : p));
              state.patchStatusText = `Rolled back patch ${patch.id}.`;
              state.patchStatusOk = true;
            } else {
              state.patchStatusText = res?.error || "Rollback failed.";
              state.patchStatusOk = false;
            }
            render();
          });
          actions.append(rbBtn);
        }

        if (typeof onExportPatch === "function") {
          const expBtn = documentRef.createElement("button");
          expBtn.type = "button";
          expBtn.className = "action-btn";
          expBtn.dataset.computerAction = "export-patch";
          expBtn.textContent = "Export Git PR";
          expBtn.addEventListener("click", async () => {
            const res = await onExportPatch(patch);
            state.patchExportJson = res?.ok ? JSON.stringify(res, null, 2) : "";
            state.patchStatusText = res?.ok
              ? `Exported Git PR payload (${res.branch_suggestion || "branch"}).`
              : res?.error || "Export failed.";
            state.patchStatusOk = Boolean(res?.ok);
            render();
          });
          actions.append(expBtn);
        }

        card.append(titleElPatch, metaEl, diffPre, actions);
        patchSection.append(card);
      }
    }

    if (state.patchExportJson) {
      const exportPre = documentRef.createElement("pre");
      exportPre.className = "computer-patch-diff";
      exportPre.dataset.computerRole = "patch-export-preview";
      exportPre.textContent = state.patchExportJson;
      patchSection.append(exportPre);
    }

    container.append(patchSection);
  }

  function renderCliShellSurface(container, scene, allDocs) {
    const shell = documentRef.createElement("div");
    shell.className = "computer-cli-shell";
    shell.dataset.computerRole = "cli-shell";

    const logEl = documentRef.createElement("div");
    logEl.className = "computer-cli-log";
    logEl.dataset.computerRole = "cli-output";
    logEl.setAttribute("role", "log");
    logEl.setAttribute("aria-live", "polite");
    for (const entry of state.cliLog) {
      const line = documentRef.createElement("pre");
      line.className = "computer-cli-line";
      line.textContent = String(entry);
      logEl.append(line);
    }

    const form = documentRef.createElement("form");
    form.className = "computer-cli-form";
    const promptSpan = documentRef.createElement("span");
    promptSpan.className = "computer-cli-prompt";
    promptSpan.textContent = `${scene?.room?.route || "/"} >`;

    const input = documentRef.createElement("input");
    input.type = "text";
    input.className = "computer-input computer-cli-input";
    input.dataset.computerRole = "cli-input";
    input.setAttribute("aria-label", "CRT Shell Command");
    input.placeholder = "help | ls | cd /route | open <record> | new <kind> | look | go <dir> | fork | return | exit";

    input.addEventListener("keydown", (ev) => {
      if (ev?.key === "ArrowUp") {
        if (state.cliHistory.length === 0) return;
        ev.preventDefault?.();
        if (state.cliHistoryIdx < 0) state.cliHistoryIdx = state.cliHistory.length - 1;
        else if (state.cliHistoryIdx > 0) state.cliHistoryIdx -= 1;
        input.value = state.cliHistory[state.cliHistoryIdx] || "";
      } else if (ev?.key === "ArrowDown") {
        if (state.cliHistory.length === 0) return;
        ev.preventDefault?.();
        if (state.cliHistoryIdx >= 0 && state.cliHistoryIdx < state.cliHistory.length - 1) {
          state.cliHistoryIdx += 1;
          input.value = state.cliHistory[state.cliHistoryIdx] || "";
        } else {
          state.cliHistoryIdx = -1;
          input.value = "";
        }
      }
    });

    const runBtn = documentRef.createElement("button");
    runBtn.type = "submit";
    runBtn.className = "action-btn";
    runBtn.textContent = "Run";

    const appendCli = (line) => {
      state.cliLog = [...state.cliLog.slice(-60), String(line)];
    };

    form.addEventListener("submit", async (ev) => {
      ev?.preventDefault?.();
      const raw = String(input.value ?? "").trim();
      if (!raw) return;
      state.cliHistory = [...state.cliHistory.slice(-49), raw];
      state.cliHistoryIdx = -1;
      appendCli(`> ${raw}`);
      input.value = "";

      const parts = raw.split(/\s+/);
      const cmd = (parts[0] || "").toLowerCase();
      const rest = raw.slice(parts[0].length).trim();

      if (cmd === "help") {
        appendCli("Commands: ls, cd /route, open <record>, new <kind>, look, go <dir>, fork, status, return, exit");
        render();
        return;
      }
      if (cmd === "exit") {
        close("cli-exit");
        return;
      }
      if (cmd === "status") {
        const kinds = getKinds();
        appendCli(
          `World: ${scene?.title || "Untitled"} | Room: ${scene?.room?.name || "?"} (${scene?.room?.route || "/"}) | Auth: ${Boolean(scene?.flags?.authenticated)} | Kinds: ${kinds.length} | Records: ${allDocs.length}`,
        );
        render();
        return;
      }
      if (cmd === "ls") {
        const kinds = getKinds().map((k) => k.kind);
        const titles = allDocs.slice(0, 12).map((r) => `${r.kind}:${getRecordTitle(r)} (${r.id})`);
        appendCli(`Kinds: ${kinds.join(", ") || "none"}`);
        appendCli(titles.length ? titles.join("\n") : "(no records)");
        render();
        return;
      }
      if (cmd === "open" && rest) {
        const needle = rest.toLowerCase();
        const match = allDocs.find(
          (r) =>
            String(r?.id || "").toLowerCase() === needle ||
            String(r?.properties?.slug || "").toLowerCase() === needle ||
            getRecordTitle(r).toLowerCase().includes(needle),
        );
        if (match) {
          ensureActiveKind(match.kind);
          const recs = getRecordsForActiveKind();
          const idx = recs.findIndex((r) => r.id === match.id);
          state.recordIndex = idx >= 0 ? idx : 0;
          state.isNewRecord = false;
          state.draftValues = {};
          state.fieldErrors = {};
          state.tab = "form";
          state.formMode = "browse";
          appendCli(`Opened ${match.kind} "${getRecordTitle(match)}" in Form View.`);
        } else {
          appendCli(`Record not found: ${rest}`);
        }
        render();
        return;
      }
      if (cmd === "new" && rest) {
        const kindDef = ensureActiveKind(rest);
        if (kindDef) {
          state.isNewRecord = true;
          state.draftValues = {};
          state.fieldErrors = {};
          state.tab = "form";
          state.formMode = "browse";
          appendCli(`Starting new ${kindDef.kind} in Form View.`);
        } else {
          appendCli(`Unknown kind: ${rest}`);
        }
        render();
        return;
      }
      if (cmd === "fork" && typeof onForkWorld === "function") {
        const res = await onForkWorld({ specSource: state.specDraft });
        if (res?.scene) state.scene = res.scene;
        appendCli(res?.message || (res?.ok ? "Fork created." : "Fork failed."));
        render();
        return;
      }
      if (cmd === "return") {
        if (typeof onPortalReturn === "function") {
          const res = await onPortalReturn();
          if (res?.scene) state.scene = res.scene;
          appendCli(res?.message || "Returned to source world.");
          render();
        } else {
          close("portal-return");
        }
        return;
      }
      if (cmd === "cd" && rest) {
        const cleanRoute = rest.trim().toLowerCase();
        const withSlash = cleanRoute.startsWith("/") ? cleanRoute : `/${cleanRoute}`;
        const stripped = cleanRoute.replace(/^\/+/, "");
        const activeSitemap =
          state.sitemap || (typeof getSitemap === "function" ? getSitemap() : null) || scene?.sitemap || null;
        const rooms = Array.isArray(activeSitemap?.rooms)
          ? activeSitemap.rooms
          : Array.isArray(scene?.rooms)
            ? scene.rooms
            : [];
        const matchedRoom = rooms.find((r) => {
          const rRoute = String(r?.route || "").toLowerCase();
          const rId = String(r?.id || "").toLowerCase();
          return rRoute === cleanRoute || rRoute === withSlash || rId === stripped;
        });
        if (matchedRoom && typeof onTravelRoom === "function") {
          try {
            const res = await onTravelRoom(matchedRoom.id);
            if (res?.scene) state.scene = res.scene;
            appendCli(
              res?.messages?.join("\n") ||
                `Moved to ${matchedRoom.name || matchedRoom.id} (${matchedRoom.route || withSlash}).`,
            );
          } catch (err) {
            appendCli(`Error: ${err?.message || "route travel failed"}`);
          }
          render();
          return;
        }
        const bp = getActiveBlueprint();
        const stageLinks = Array.isArray(bp?.stageLinks) ? bp.stageLinks : [];
        const matchedStage = stageLinks.find((sl) => {
          const mr = String(sl?.mountRoute || sl?.mount_route || "").toLowerCase();
          return mr && (mr === cleanRoute || mr === withSlash);
        });
        if (matchedStage && typeof onStagePortal === "function") {
          try {
            const res = await onStagePortal({
              handle: matchedStage.handle,
              slug: matchedStage.siteSlug || matchedStage.slug,
              room: matchedStage.targetRoom || matchedStage.room || "",
            });
            if (res?.scene) state.scene = res.scene;
            appendCli(res?.message || res?.error || "Entered mounted stage portal.");
          } catch (err) {
            appendCli(`Error: ${err?.message || "stage portal failed"}`);
          }
          render();
          return;
        }
        if (typeof onRunCommand === "function") {
          try {
            const res = await onRunCommand(`go ${rest}`);
            if (res?.scene) state.scene = res.scene;
            appendCli(res?.output || res?.message || "OK");
          } catch (err) {
            appendCli(`Error: ${err?.message || "command failed"}`);
          }
        } else {
          appendCli(`Route not found: ${rest}`);
        }
        render();
        return;
      }
      if (typeof onRunCommand === "function") {
        try {
          const res = await onRunCommand(raw);
          if (res?.scene) state.scene = res.scene;
          appendCli(res?.output || res?.message || "OK");
        } catch (err) {
          appendCli(`Error: ${err?.message || "command failed"}`);
        }
      } else {
        appendCli(`Unknown or unwired command: ${raw}`);
      }
      render();
    });

    form.append(promptSpan, input, runBtn);
    shell.append(logEl, form);
    container.append(shell);
  }

  function renderVintageTab(container) {
    const scene = state.scene || {};
    const allDocs = resolveAllComputerRecords(scene, {
      blueprint: getActiveBlueprint(),
      sitemap: state.sitemap,
    });
    const normalizedVintageMode =
      state.vintageMode === "crt" ? "vintage-crt" : state.vintageMode;

    const toolbar = documentRef.createElement("div");
    toolbar.className = "computer-fm-toolbar";

    const toggleGroup = documentRef.createElement("div");
    toggleGroup.className = "computer-mode-pills";
    toggleGroup.setAttribute("role", "radiogroup");
    toggleGroup.setAttribute("aria-label", "Vintage display mode");

    for (const vm of [
      { id: "vintage-crt", label: "Connection Machine CRT" },
      { id: "web-1996", label: "1996 Web" },
      { id: "cli-shell", label: "CLI Shell" },
    ]) {
      const btn = documentRef.createElement("button");
      btn.type = "button";
      btn.className = "action-btn";
      btn.dataset.vintageMode = vm.id;
      btn.setAttribute("aria-pressed", String(normalizedVintageMode === vm.id));
      btn.textContent = vm.label;
      btn.addEventListener("click", () => {
        state.vintageMode = vm.id;
        render();
      });
      toggleGroup.append(btn);
    }
    toolbar.append(toggleGroup);
    container.append(toolbar);

    if (normalizedVintageMode === "cli-shell") {
      renderCliShellSurface(container, scene, allDocs);
      return;
    }

    if (normalizedVintageMode === "web-1996") {
      const activeRecord =
        allDocs.find((r) => r.id === state.crtActiveRecordId) || allDocs[0] || null;
      const frameWrap = documentRef.createElement("div");
      frameWrap.className = "computer-preview-wrap";
      const iframe = documentRef.createElement("iframe");
      iframe.className = "computer-preview-frame computer-1996-frame";
      iframe.setAttribute("sandbox", "");
      iframe.setAttribute("title", "1996 Web Preview");
      iframe.dataset.previewMode = "vintage-web-1996";
      const html = resolvePreviewHtml("vintage-web-1996", { activeRecord });
      iframe.setAttribute("srcdoc", html);
      frameWrap.append(iframe);
      container.append(frameWrap);
      return;
    }

    // Connection Machine CRT split-pane retrieval UI
    const crtSurface = documentRef.createElement("div");
    crtSurface.className = "computer-crt-surface";
    crtSurface.dataset.computerRole = "crt-surface";

    const baseMatches = Array.isArray(state.crtSearchHits)
      ? state.crtSearchHits
      : filterAndSortRecords(allDocs, { query: state.crtQuery });
    const pageSize = Math.max(1, Number(crtPageSize) || 5);
    const totalPages = Math.max(1, Math.ceil(baseMatches.length / pageSize));
    if (state.crtPage < 1) state.crtPage = 1;
    if (state.crtPage > totalPages) state.crtPage = totalPages;

    const startIdx = (state.crtPage - 1) * pageSize;
    const pageMatches = baseMatches.slice(startIdx, startIdx + pageSize);
    let activeRecord =
      baseMatches.find((r) => r.id === state.crtActiveRecordId) ||
      pageMatches[0] ||
      baseMatches[0] ||
      null;
    if (activeRecord) {
      state.crtActiveRecordId = activeRecord.id;
    }

    const crtHeader = documentRef.createElement("div");
    crtHeader.className = "computer-crt-bar";

    const crtForm = documentRef.createElement("form");
    crtForm.className = "computer-crt-search";
    const crtInput = documentRef.createElement("input");
    crtInput.type = "search";
    crtInput.dataset.computerRole = "crt-query";
    crtInput.setAttribute("aria-label", "Connection Machine retrieval query");
    crtInput.placeholder = "QUERY WHOLE-DOCUMENT ARCHIVE...";
    crtInput.value = state.crtQuery;

    const crtRunBtn = documentRef.createElement("button");
    crtRunBtn.type = "submit";
    crtRunBtn.className = "action-btn computer-crt-btn";
    crtRunBtn.dataset.computerRole = "crt-search-btn";
    crtRunBtn.textContent = "Retrieve";
    crtForm.append(crtInput, crtRunBtn);

    crtForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      state.crtQuery = String(crtInput.value ?? "");
      state.crtPage = 1;
      const cleanQ = state.crtQuery.trim();
      if (typeof onSearchWorld === "function" && cleanQ) {
        const seq = ++state.searchSeq;
        const res = await onSearchWorld(cleanQ, null);
        if (seq !== state.searchSeq) return;
        const hits = Array.isArray(res)
          ? res
          : Array.isArray(res?.results)
            ? res.results
            : null;
        if (hits) {
          const hitIds = new Set(hits.map((h) => String(h?.id || "")).filter(Boolean));
          state.crtSearchHits = allDocs.filter((d) => hitIds.has(d.id));
        } else {
          state.crtSearchHits = null;
        }
      } else {
        state.crtSearchHits = null;
      }
      render();
    });

    const pager = documentRef.createElement("div");
    pager.className = "computer-crt-pager";

    const prevPageBtn = documentRef.createElement("button");
    prevPageBtn.type = "button";
    prevPageBtn.className = "action-btn computer-crt-btn";
    prevPageBtn.dataset.computerRole = "crt-prev-page";
    prevPageBtn.textContent = "-Page";
    prevPageBtn.disabled = state.crtPage <= 1;
    prevPageBtn.addEventListener("click", () => {
      state.crtPage = Math.max(1, state.crtPage - 1);
      const nextSlice = baseMatches.slice((state.crtPage - 1) * pageSize, state.crtPage * pageSize);
      if (nextSlice[0]) state.crtActiveRecordId = nextSlice[0].id;
      render();
    });

    const pageInfo = documentRef.createElement("span");
    pageInfo.className = "computer-crt-page-info";
    pageInfo.dataset.computerRole = "crt-page-info";
    pageInfo.textContent = `Page ${state.crtPage} of ${totalPages} (${baseMatches.length} docs)`;

    const nextPageBtn = documentRef.createElement("button");
    nextPageBtn.type = "button";
    nextPageBtn.className = "action-btn computer-crt-btn";
    nextPageBtn.dataset.computerRole = "crt-next-page";
    nextPageBtn.textContent = "+Page";
    nextPageBtn.disabled = state.crtPage >= totalPages;
    nextPageBtn.addEventListener("click", () => {
      state.crtPage = Math.min(totalPages, state.crtPage + 1);
      const nextSlice = baseMatches.slice((state.crtPage - 1) * pageSize, state.crtPage * pageSize);
      if (nextSlice[0]) state.crtActiveRecordId = nextSlice[0].id;
      render();
    });

    pager.append(prevPageBtn, pageInfo, nextPageBtn);
    crtHeader.append(crtForm, pager);
    crtSurface.append(crtHeader);

    // Split pane: match list + active record body
    const split = documentRef.createElement("div");
    split.className = "computer-crt-split";

    const listPane = documentRef.createElement("section");
    listPane.className = "computer-crt-pane";
    listPane.setAttribute("aria-label", "Whole-document match list");
    const listTitle = documentRef.createElement("h3");
    listTitle.className = "computer-crt-heading";
    listTitle.textContent = "WHOLE-DOCUMENT MATCHES";
    listPane.append(listTitle);

    if (pageMatches.length === 0) {
      const empty = documentRef.createElement("p");
      empty.className = "computer-crt-empty";
      empty.textContent = "NO DOCUMENTS MATCH QUERY.";
      listPane.append(empty);
    } else {
      const ul = documentRef.createElement("ul");
      ul.className = "computer-crt-list";
      pageMatches.forEach((rec, i) => {
        const li = documentRef.createElement("li");
        const itemBtn = documentRef.createElement("button");
        itemBtn.type = "button";
        itemBtn.className = "computer-crt-item";
        itemBtn.dataset.computerRole = "crt-match-item";
        itemBtn.dataset.recordId = rec.id;
        const isCurrent = activeRecord && rec.id === activeRecord.id;
        itemBtn.setAttribute("aria-pressed", String(Boolean(isCurrent)));
        itemBtn.textContent = `${startIdx + i + 1}. [${rec.kind.toUpperCase()}] ${rec.name || rec.id}`;
        itemBtn.addEventListener("click", () => {
          state.crtActiveRecordId = rec.id;
          render();
        });
        li.append(itemBtn);
        ul.append(li);
      });
      listPane.append(ul);
    }

    const bodyPane = documentRef.createElement("section");
    bodyPane.className = "computer-crt-pane";
    bodyPane.dataset.computerRole = "crt-record-body";
    bodyPane.setAttribute("aria-label", "Active retrieved record");

    if (!activeRecord) {
      const none = documentRef.createElement("p");
      none.className = "computer-crt-empty";
      none.textContent = "SELECT A MATCH TO INSPECT RECORD BODY.";
      bodyPane.append(none);
    } else {
      const docTitle = documentRef.createElement("h3");
      docTitle.className = "computer-crt-heading";
      docTitle.textContent = `${activeRecord.name || activeRecord.id} [${activeRecord.kind.toUpperCase()}]`;

      const docMeta = documentRef.createElement("p");
      docMeta.className = "computer-crt-meta";
      docMeta.textContent = `ID: ${activeRecord.id}${activeRecord.roomId ? ` | ROUTE: ${activeRecord.roomId}` : ""}`;

      const preBody = documentRef.createElement("pre");
      preBody.className = "computer-crt-body-text";
      const propLines = Object.entries(activeRecord.properties || {})
        .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== "")
        .map(([k, v]) => `${humanizePropName(k).toUpperCase()}: ${String(v)}`);
      preBody.textContent =
        propLines.length > 0
          ? propLines.join("\n")
          : activeRecord.description || "EMPTY RECORD.";

      const openFormBtn = documentRef.createElement("button");
      openFormBtn.type = "button";
      openFormBtn.className = "action-btn computer-crt-btn";
      openFormBtn.dataset.computerRole = "crt-open-in-form";
      openFormBtn.textContent = "Edit in Form View";
      openFormBtn.addEventListener("click", () => {
        state.activeKind = activeRecord.kind;
        const kindRecs = resolveRecordsForKind(scene, state.activeKind, {
          sitemap: state.sitemap,
        });
        const idx = kindRecs.findIndex((r) => r.id === activeRecord.id);
        state.tab = "form";
        state.formMode = "browse";
        state.isNewRecord = false;
        state.foundRecordIds = null;
        state.recordIndex = idx >= 0 ? idx : 0;
        state.draftValues = {};
        state.fieldErrors = {};
        render();
      });

      bodyPane.append(docTitle, docMeta, preBody, openFormBtn);
    }

    split.append(listPane, bodyPane);
    crtSurface.append(split);

    // Sandboxed CRT design HTML snapshot (for renderDesignPreviewHtml mode: "vintage-crt")
    const crtSnapshotDetails = documentRef.createElement("details");
    crtSnapshotDetails.className = "computer-crt-srcdoc-details";
    const summary = documentRef.createElement("summary");
    summary.textContent = "Sandboxed CRT HTML Output";
    const crtIframe = documentRef.createElement("iframe");
    crtIframe.className = "computer-preview-frame computer-crt-frame";
    crtIframe.setAttribute("sandbox", "");
    crtIframe.setAttribute("title", "Connection Machine CRT Preview");
    crtIframe.dataset.previewMode = "vintage-crt";
    crtIframe.setAttribute(
      "srcdoc",
      resolvePreviewHtml("vintage-crt", {
        activeRecord,
        query: state.crtQuery,
        page: state.crtPage,
      }),
    );
    crtSnapshotDetails.append(summary, crtIframe);
    crtSurface.append(crtSnapshotDetails);

    container.append(crtSurface);
  }

  function resolveTabTarget(tabId) {
    const raw = String(tabId || "").trim().toLowerCase();
    const mapped = TAB_ALIASES[raw] || raw;
    return {
      raw,
      tab: TABS.some((t) => t.id === mapped) ? mapped : "",
    };
  }

  function switchTab(tabId) {
    const { raw, tab } = resolveTabTarget(tabId);
    if (!tab) return;
    if (raw === "template") {
      state.templateEditorOpen = true;
    } else if (raw === "shell") {
      state.vintageMode = "cli-shell";
    }
    state.tab = tab;
    if (tab === "spec" && !state.patchesLoaded && typeof onFetchPatches === "function") {
      state.patchesLoaded = true;
      Promise.resolve(onFetchPatches())
        .then((res) => {
          state.patches = Array.isArray(res?.patches) ? res.patches : [];
          if (state.open && state.tab === "spec") render();
        })
        .catch(() => {});
    }
    render();
  }

  function render() {
    ensureShell();
    if (!mountBodyEl || !documentRef) return;

    const scene = state.scene || {};
    const kinds = getKinds();
    const kindDef = ensureActiveKind();
    const authenticated = Boolean(scene?.flags?.authenticated);

    if (mountTitleEl) {
      const worldTitle = String(scene?.title || "Workstation").trim();
      const roomName = String(scene?.room?.name || "").trim();
      mountTitleEl.textContent = roomName
        ? `${worldTitle} — ${roomName} Console`
        : `${worldTitle} — Console`;
    }

    const rootNodes = [];

    // Status strip inside terminal
    const statusStrip = documentRef.createElement("div");
    statusStrip.className = "computer-terminal-meta";
    const routeBadge = documentRef.createElement("span");
    routeBadge.className = "route-pill";
    routeBadge.textContent = `Route: ${scene?.room?.route || "/"}`;
    const authBadge = documentRef.createElement("span");
    authBadge.className = "status-badge";
    authBadge.dataset.auth = String(authenticated);
    authBadge.textContent = `AUTH: ${authenticated}`;
    statusStrip.append(routeBadge, authBadge);

    const portalStack = Array.isArray(scene?.portalReturnStack) ? scene.portalReturnStack : [];
    if (portalStack.length > 0 && typeof onPortalReturn === "function") {
      const topEntry = portalStack[portalStack.length - 1];
      const returnBtn = documentRef.createElement("button");
      returnBtn.type = "button";
      returnBtn.className = "action-btn";
      returnBtn.dataset.action = "portal-return";
      returnBtn.textContent = `Return to ${topEntry?.worldTitle || topEntry?.slug || "Source World"}`;
      returnBtn.addEventListener("click", async () => {
        const res = await onPortalReturn();
        if (res?.scene) state.scene = res.scene;
        render();
      });
      statusStrip.append(returnBtn);
    }
    rootNodes.push(statusStrip);

    // 5-tab keyboard-accessible tablist
    const tablist = documentRef.createElement("div");
    tablist.className = "computer-tabs";
    tablist.setAttribute("role", "tablist");
    tablist.setAttribute("aria-label", "Computer display views");

    const tabButtons = TABS.map((tab, idx) => {
      const btn = documentRef.createElement("button");
      btn.type = "button";
      btn.id = `computer-tab-${tab.id}`;
      btn.className = "action-btn computer-tab-btn";
      btn.setAttribute("role", "tab");
      const active = state.tab === tab.id;
      btn.setAttribute("aria-selected", String(active));
      btn.setAttribute("aria-controls", "computer-tabpanel");
      btn.setAttribute("tabindex", active ? "0" : "-1");
      btn.dataset.computerTab = tab.id;
      btn.textContent = tab.label;

      btn.addEventListener("click", () => switchTab(tab.id));
      btn.addEventListener("keydown", (ev) => {
        const key = ev?.key;
        let nextIdx = -1;
        if (key === "ArrowRight" || key === "ArrowDown") {
          nextIdx = (idx + 1) % TABS.length;
        } else if (key === "ArrowLeft" || key === "ArrowUp") {
          nextIdx = (idx - 1 + TABS.length) % TABS.length;
        } else if (key === "Home") {
          nextIdx = 0;
        } else if (key === "End") {
          nextIdx = TABS.length - 1;
        }
        if (nextIdx >= 0) {
          if (typeof ev.preventDefault === "function") ev.preventDefault();
          const targetTab = TABS[nextIdx];
          switchTab(targetTab.id);
          const nextBtn = mountBodyEl?.querySelector?.(`#computer-tab-${targetTab.id}`);
          nextBtn?.focus?.();
        }
      });
      return btn;
    });
    tablist.append(...tabButtons);
    rootNodes.push(tablist);

    const panel = documentRef.createElement("div");
    panel.id = "computer-tabpanel";
    panel.className = "computer-tabpanel";
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", `computer-tab-${state.tab}`);

    if (state.tab === "form") {
      renderFormViewTab(panel, kinds, kindDef);
    } else if (state.tab === "datasheet") {
      renderDatasheetViewTab(panel, kinds, kindDef);
    } else if (state.tab === "modern") {
      renderModernWebTab(panel);
    } else if (state.tab === "spec") {
      renderCardSpecTab(panel);
    } else if (state.tab === "vintage") {
      renderVintageTab(panel);
    }

    rootNodes.push(panel);
    mountBodyEl.replaceChildren(...rootNodes);
  }

  function open(sceneOrOpts = {}, blueprintOrOpts = {}, maybeOpts = {}) {
    const isEnvelopeOpts =
      sceneOrOpts &&
      typeof sceneOrOpts === "object" &&
      sceneOrOpts.scene &&
      typeof sceneOrOpts.scene === "object";
    const nextScene = isEnvelopeOpts ? sceneOrOpts.scene : sceneOrOpts;
    const looksLikeBlueprint =
      !isEnvelopeOpts &&
      blueprintOrOpts &&
      typeof blueprintOrOpts === "object" &&
      !Array.isArray(blueprintOrOpts) &&
      (Array.isArray(blueprintOrOpts.rooms) ||
        Array.isArray(blueprintOrOpts.rules) ||
        Array.isArray(blueprintOrOpts.kinds) ||
        typeof blueprintOrOpts.lslSource === "string");
    const hasThirdArg = maybeOpts && typeof maybeOpts === "object" && Object.keys(maybeOpts).length > 0;
    const opts = isEnvelopeOpts
      ? sceneOrOpts
      : hasThirdArg || looksLikeBlueprint
        ? {
            ...(maybeOpts && typeof maybeOpts === "object" ? maybeOpts : {}),
            ...(blueprintOrOpts && typeof blueprintOrOpts === "object" && !maybeOpts?.blueprint
              ? { blueprint: blueprintOrOpts }
              : {}),
          }
        : blueprintOrOpts && typeof blueprintOrOpts === "object"
          ? blueprintOrOpts
          : {};

    state.restoreSnapshot = {
      activeRoomId: String(nextScene?.room?.id || ""),
      previousFocusElement: opts.previousFocusElement || documentRef?.activeElement || null,
      scrollTop:
        typeof globalThis.window?.scrollY === "number" ? globalThis.window.scrollY : 0,
      previousTab: state.tab,
    };

    state.scene = nextScene || {};
    state.blueprint = opts.blueprint || nextScene?.blueprint || null;
    state.sitemap =
      opts.sitemap ||
      nextScene?.sitemap ||
      (typeof getSitemap === "function" ? getSitemap() : null) ||
      null;
    state.unlockHint = opts.unlockHint || nextScene?.unlockHint || null;
    state.isNewRecord = Boolean(opts.newRecord);
    state.draftValues = {};
    state.fieldErrors = {};
    state.foundRecordIds = null;
    state.findResults = [];
    state.findQuery = "";
    state.findCriteria = {};
    state.crtSearchHits = null;
    state.crtPage = 1;
    state.statusText = "";
    state.statusOk = true;
    state.patchesLoaded = false;

    const resolvedTab = resolveTabTarget(opts.tab || "form");
    if (resolvedTab.tab) {
      state.tab = resolvedTab.tab;
      if (resolvedTab.raw === "template") {
        state.templateEditorOpen = true;
      } else if (resolvedTab.raw === "shell") {
        state.vintageMode = "cli-shell";
      } else if (resolvedTab.raw === "vintage" && !opts.vintageMode) {
        state.vintageMode = "vintage-crt";
      }
    } else {
      state.tab = "form";
    }

    if (opts.mode && FORM_MODES.some((m) => m.id === opts.mode)) {
      state.formMode = opts.mode;
    } else {
      state.formMode = "browse";
    }

    if (
      opts.vintageMode === "crt" ||
      opts.vintageMode === "vintage-crt" ||
      opts.vintageMode === "web-1996" ||
      opts.vintageMode === "cli-shell"
    ) {
      state.vintageMode = opts.vintageMode === "crt" ? "vintage-crt" : opts.vintageMode;
    }

    const kindDef = ensureActiveKind(opts.kind || "");
    if (opts.recordId && kindDef) {
      const recs = getRecordsForActiveKind();
      const idx = recs.findIndex((r) => r.id === opts.recordId);
      state.recordIndex = idx >= 0 ? idx : 0;
      state.crtActiveRecordId = opts.recordId;
    } else {
      state.recordIndex = 0;
      state.crtActiveRecordId = "";
    }

    if (dialogEl) {
      if (typeof dialogEl.showModal === "function" && !dialogEl.open) {
        dialogEl.showModal();
      } else {
        dialogEl.open = true;
      }
      state.open = true;
    }

    if (state.tab === "spec" && typeof onFetchPatches === "function") {
      state.patchesLoaded = true;
      Promise.resolve(onFetchPatches())
        .then((res) => {
          state.patches = Array.isArray(res?.patches) ? res.patches : [];
          if (state.open && state.tab === "spec") render();
        })
        .catch(() => {});
    }

    render();
    const activeTabBtn = mountBodyEl?.querySelector?.(`#computer-tab-${state.tab}`);
    activeTabBtn?.focus?.();
  }

  function close(reason = "close") {
    state.open = false;
    const snap = state.restoreSnapshot;
    state.restoreSnapshot = null;
    if (dialogEl) {
      closingViaController = true;
      try {
        if (typeof dialogEl.close === "function" && dialogEl.open) {
          dialogEl.close(reason);
        } else {
          dialogEl.open = false;
        }
      } finally {
        closingViaController = false;
      }
    }
    restorePreviousFocusAndScroll(snap);
    if (typeof onClose === "function") {
      onClose(reason, snap);
    }
  }

  function setScene(nextScene, nextBlueprint = null, nextSitemap = null) {
    state.scene = nextScene || {};
    if (nextBlueprint) state.blueprint = nextBlueprint;
    else if (nextScene?.blueprint) state.blueprint = nextScene.blueprint;
    if (nextSitemap) state.sitemap = nextSitemap;
    else if (nextScene?.sitemap) state.sitemap = nextScene.sitemap;
    else if (typeof getSitemap === "function") {
      const liveSitemap = getSitemap();
      if (liveSitemap) state.sitemap = liveSitemap;
    }
    render();
  }

  return {
    open,
    close,
    render,
    setScene,
    setTab: switchTab,
    switchTab,
    setFormMode(mode) {
      if (FORM_MODES.some((m) => m.id === mode)) {
        state.formMode = mode;
        render();
      }
    },
    selectKind(kindName) {
      ensureActiveKind(kindName);
      state.recordIndex = 0;
      state.isNewRecord = false;
      state.draftValues = {};
      state.fieldErrors = {};
      render();
    },
    selectRecord(recordIdOrIndex) {
      const recs = getRecordsForActiveKind();
      if (typeof recordIdOrIndex === "number") {
        state.recordIndex = recordIdOrIndex;
        getClampedRecordIndex(recs);
      } else {
        const idx = recs.findIndex((r) => r.id === recordIdOrIndex);
        if (idx >= 0) state.recordIndex = idx;
      }
      state.isNewRecord = false;
      state.draftValues = {};
      state.fieldErrors = {};
      render();
    },
    getState() {
      const recs = getRecordsForActiveKind();
      return {
        open: state.open,
        tab: state.tab,
        formMode: state.formMode,
        activeKind: state.activeKind,
        recordIndex: state.recordIndex,
        recordId: recs[state.recordIndex]?.id || null,
        totalRecords: recs.length,
        isNewRecord: state.isNewRecord,
        vintageMode: state.vintageMode,
        templateEditorOpen: state.templateEditorOpen,
        crtPage: state.crtPage,
        crtActiveRecordId: state.crtActiveRecordId,
        sortField: state.sortField,
        sortDir: state.sortDir,
        datasheetFilter: state.datasheetFilter,
        statusText: state.statusText,
        statusOk: state.statusOk,
        unlockHint: state.unlockHint,
      };
    },
  };
}
