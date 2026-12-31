/**
 * Scoped Patch Inbox, Canonical Git PR Export, ADR 0030 5-Part Security Gate,
 * D1 Snapshot Merge, and 1-Click Rollback.
 */

import {
  compileLsl,
  exportState,
  getBlueprint,
  getScene,
  importState,
  initCustomWorld,
  initWorld,
  listWorlds,
} from "../../../../../dist/js-entry.js";
import {
  assertSameOrigin,
  ensureTrackBSchema,
  ensureTrackCSchema,
  getSessionUser,
  sha256Hex,
} from "./auth.js";
import {
  DEFAULT_MAX_SITE_ASSET_BYTES,
  MAX_ASSET_BYTES,
  MAX_VOICEOVER_PACK_BYTES,
  detectAudioFormat,
  detectImageFormat,
} from "./assets.js";
import {
  checkEdgeRateLimit,
  compileCandidateWafPolicy,
  copySafeProperties,
  jsonResponse,
  readBoundedText,
  sanitizePlainObject,
} from "./security.js";
import {
  MAX_LSL_SOURCE_BYTES,
  MAX_STATE_JSON_BYTES,
  createSiteSnapshot,
  ensureNormalizedSchema,
  getSiteSpecSource,
  isBundledWorld,
  parseStatePayload,
  resolveSiteOrCanonicalTarget,
  stripTransientSessionFlags,
  syncNormalizedTables,
  upsertSiteSpecSource,
} from "./sites.js";

export const VALID_PATCH_KINDS = new Set([
  "lsl_diff",
  "record_upsert",
  "voiceover_pack",
  "poster_override",
  "template_patch",
]);

export const MAX_PATCH_PAYLOAD_BYTES = 256 * 1024;
const MAX_PATCH_ROOMS = 64;
const MAX_PATCH_THINGS = 1000;
const MAX_PATCH_RULES = 500;

const DANGEROUS_SOURCE_PATTERNS = [
  /ffi\/unsafe/i,
  /system\/unsafe/i,
  /<script\b/i,
  /<\/script>/i,
  /<svg\b/i,
  /<iframe\b/i,
  /javascript\s*:/i,
  /\bon[a-z]+\s*=/i,
  /;\s*(?:DROP|ALTER|TRUNCATE)\s+TABLE\b/i,
  /\bUNION\s+ALL?\s+SELECT\b/i,
];

function canonicalWorldTargetFile(worldId) {
  const worlds = listWorlds();
  const meta = Array.isArray(worlds) ? worlds.find((w) => w?.id === worldId) : null;
  if (typeof meta?.exampleFile === "string" && meta.exampleFile.trim()) {
    return meta.exampleFile.trim();
  }
  const bp = isBundledWorld(worldId) ? getBlueprint(worldId) : null;
  if (typeof bp?.exampleFile === "string" && bp.exampleFile.trim()) {
    return bp.exampleFile.trim();
  }
  return `examples/${worldId}.lsl`;
}

function decodeBase64Bytes(rawInput) {
  if (typeof rawInput !== "string" || !rawInput.trim()) return null;
  let b64 = rawInput.trim();
  const commaIdx = b64.indexOf(",");
  if (b64.startsWith("data:") && commaIdx !== -1) {
    b64 = b64.slice(commaIdx + 1).trim();
  }
  b64 = b64.replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, "");
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

export function computeUnifiedDiff(baseText, nextText, fileLabel = "spec.lsl") {
  const aLines = String(baseText || "").split("\n");
  const bLines = String(nextText || "").split("\n");
  const header = [`--- a/${fileLabel}`, `+++ b/${fileLabel}`];
  const body = [];
  let added = 0;
  let removed = 0;
  const maxLen = Math.max(aLines.length, bLines.length);
  for (let i = 0; i < maxLen; i += 1) {
    const a = i < aLines.length ? aLines[i] : undefined;
    const b = i < bLines.length ? bLines[i] : undefined;
    if (a === b) continue;
    if (a !== undefined) {
      body.push(`-${a}`);
      removed += 1;
    }
    if (b !== undefined) {
      body.push(`+${b}`);
      added += 1;
    }
  }
  if (body.length === 0) {
    return { unifiedDiff: "", addedLines: 0, removedLines: 0 };
  }
  return {
    unifiedDiff: [...header, `@@ -1,${aLines.length} +1,${bLines.length} @@`, ...body].join("\n"),
    addedLines: added,
    removedLines: removed,
  };
}

function formatPatchRow(row) {
  const parseJson = (raw, fallback) => {
    if (!raw || typeof raw !== "string") return fallback;
    try {
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  };
  return {
    id: row.id,
    targetSiteId: row.target_site_id || null,
    targetWorldId: row.target_world_id || null,
    sourceSiteId: row.source_site_id || null,
    authorUserId: row.author_user_id,
    authorHandle: row.author_handle || undefined,
    patchKind: row.patch_kind,
    baseSnapshotId: row.base_snapshot_id || "",
    baseVersion: Number(row.base_version ?? 1),
    sourceSnapshotId: row.source_snapshot_id || "",
    title: row.title,
    summary: row.summary || "",
    payload: parseJson(row.payload_json, {}),
    diff: parseJson(row.diff_json, {}),
    lslPatchSource: row.lsl_patch_source || "",
    status: row.status,
    gateChecks: parseJson(row.gate_checks_json, {}),
    mergedSnapshotId: row.merged_snapshot_id || null,
    rollbackSnapshotId: row.rollback_snapshot_id || null,
    prExport: parseJson(row.pr_export_json, null),
    reviewedByUserId: row.reviewed_by_user_id || null,
    reviewedAt: row.reviewed_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function buildGitPrExport(target, patchRow, gateChecks = null) {
  const worldId =
    target.kind === "canonical"
      ? target.worldId
      : target.site?.world_template || target.site?.slug || "custom";
  const targetFile =
    target.kind === "canonical"
      ? canonicalWorldTargetFile(target.worldId)
      : `sites/${target.site?.slug || "site"}/world.lsl`;
  const cleanTitleSlug = String(patchRow.title || "patch")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32) || "patch";
  const shortId = String(patchRow.id || "").slice(0, 8) || "00000000";
  let parsedDiff = {};
  try {
    parsedDiff = JSON.parse(patchRow.diff_json || "{}");
  } catch {
    parsedDiff = {};
  }
  let parsedChecks = gateChecks;
  if (!parsedChecks) {
    try {
      parsedChecks = JSON.parse(patchRow.gate_checks_json || "{}");
    } catch {
      parsedChecks = {};
    }
  }
  return {
    target_repo: "e12e/leisure-suit-laravel",
    target_file: targetFile,
    target_world_id: worldId,
    branch_suggestion: `community/${worldId}-${cleanTitleSlug}-${shortId}`,
    commit_message: `${patchRow.patch_kind}: ${patchRow.title}`,
    patch_kind: patchRow.patch_kind,
    base_version: Number(patchRow.base_version ?? 1),
    unified_diff: parsedDiff.unified_diff || patchRow.lsl_patch_source || "",
    security_report: parsedChecks || {},
  };
}

async function loadTargetBaseState(env, target) {
  if (target.kind === "canonical") {
    const worldId = target.worldId;
    const bp = getBlueprint(worldId);
    const wrapped = initWorld(worldId);
    const stateObj = stripTransientSessionFlags(exportState(wrapped));
    const lslSource = typeof bp?.lslSource === "string" ? bp.lslSource : "";
    return {
      version: 1,
      snapshotId: "",
      worldTemplate: worldId,
      lslSource,
      stateObj,
      blueprint: bp,
    };
  }

  const site = target.site;
  const latestSnap = await env.DB.prepare(
    "SELECT * FROM site_snapshots WHERE site_id = ? ORDER BY version DESC LIMIT 1",
  )
    .bind(site.id)
    .first();
  const specSource = await getSiteSpecSource(env, site.id);
  const rawState = latestSnap?.state_json || site.state_json;
  const stateObj = parseStatePayload(rawState, site.world_template) || {
    worldId: site.world_template || "custom",
    currentRoom: "lobby",
    things: [],
    relations: {},
    flags: {},
    revisions: {},
    nextId: 1,
    log: [],
  };
  const lslSource =
    (latestSnap?.lsl_source && latestSnap.lsl_source.trim() ? latestSnap.lsl_source : null) ||
    specSource ||
    (typeof stateObj?.lslSource === "string" ? stateObj.lslSource : "") ||
    "";
  let blueprint = null;
  if (lslSource.trim()) {
    const compiled = compileLsl(lslSource);
    if (compiled?.ok) blueprint = compiled.blueprint;
  } else if (isBundledWorld(site.world_template)) {
    blueprint = getBlueprint(site.world_template);
  }
  return {
    version: Math.max(Number(latestSnap?.version ?? 0), Number(site.version ?? 1)),
    snapshotId: latestSnap?.id || site.published_revision_id || "",
    worldTemplate: site.world_template || "custom",
    lslSource,
    stateObj,
    blueprint,
  };
}

function buildCandidateMerge(base, patchRow) {
  let payload = {};
  try {
    payload = JSON.parse(patchRow.payload_json || "{}");
  } catch {
    payload = {};
  }

  const patchKind = patchRow.patch_kind;
  let candidateLsl = base.lslSource || "";
  const candidateState = structuredClone(base.stateObj || {});
  if (!Array.isArray(candidateState.things)) candidateState.things = [];

  if (patchKind === "lsl_diff") {
    const nextLsl =
      (typeof patchRow.lsl_patch_source === "string" && patchRow.lsl_patch_source.trim()
        ? patchRow.lsl_patch_source
        : null) ||
      (typeof payload.lsl_source === "string" ? payload.lsl_source : null) ||
      (typeof payload.lslSource === "string" ? payload.lslSource : null);
    if (typeof nextLsl === "string") {
      if (payload.mode === "append" && candidateLsl.trim()) {
        candidateLsl = `${candidateLsl.trimEnd()}\n${nextLsl}`;
      } else {
        candidateLsl = nextLsl;
      }
    }
  } else if (patchKind === "record_upsert") {
    const rec = payload.record && typeof payload.record === "object" ? payload.record : payload;
    const recId = String(rec.id || rec.slug || `patch-rec-${Date.now()}`).trim();
    const idx = candidateState.things.findIndex((t) => t && t.id === recId);
    const props = copySafeProperties({}, rec.properties && typeof rec.properties === "object" ? rec.properties : {});
    if (typeof rec.slug === "string" && rec.slug.trim()) props.slug = rec.slug.trim();
    if (typeof rec.body === "string") props.body = rec.body;
    if (typeof rec.summary === "string") props.summary = rec.summary;
    if (typeof rec.title === "string") props.title = rec.title;
    if (typeof rec.published === "boolean") props.published = rec.published;
    const nextThing = {
      id: recId,
      kind: String(rec.kind || "thing"),
      name: String(rec.name || rec.title || recId),
      roomId: rec.roomId !== undefined ? rec.roomId : candidateState.currentRoom || "lobby",
      ownerId: rec.ownerId !== undefined ? rec.ownerId : false,
      description: String(rec.description || ""),
      portable: Boolean(rec.portable),
      properties: props,
    };
    if (idx >= 0) {
      candidateState.things[idx] = nextThing;
    } else {
      candidateState.things.push(nextThing);
    }
  } else if (patchKind === "poster_override") {
    const roomId = String(payload.roomId || payload.room_id || "").trim();
    const posterUrl = String(payload.posterUrl || payload.poster_url || payload.url || "").trim();
    if (!candidateState.posterOverrides || typeof candidateState.posterOverrides !== "object") {
      candidateState.posterOverrides = {};
    }
    if (roomId && posterUrl) {
      candidateState.posterOverrides[roomId] = posterUrl;
    }
  } else if (patchKind === "template_patch") {
    if (typeof payload.template === "string") {
      candidateState.template = payload.template;
    }
    if (typeof payload.customTemplateHtml === "string") {
      candidateState.customTemplateHtml = payload.customTemplateHtml;
    }
    if (typeof payload.deploySurface === "string") {
      candidateState.deploySurface = payload.deploySurface;
    }
    if (typeof payload.allowAnonymousWrite === "boolean") {
      candidateState.allowAnonymousWrite = payload.allowAnonymousWrite;
    }
    if (typeof payload.lsl_source === "string" && payload.lsl_source.trim()) {
      candidateLsl = payload.lsl_source;
    }
  } else if (patchKind === "voiceover_pack") {
    if (!Array.isArray(candidateState.voiceoverPacks)) {
      candidateState.voiceoverPacks = [];
    }
    candidateState.voiceoverPacks.push({
      title: patchRow.title,
      locale: String(payload.locale || "en-GB"),
      clips: Array.isArray(payload.clips) ? payload.clips : [],
    });
  }

  return {
    lslSource: candidateLsl,
    stateObj: candidateState,
    payload,
  };
}

function scanObjectForDangerousStrings(val, depth = 0) {
  if (depth > 8 || val === null || val === undefined) return null;
  if (typeof val === "string") {
    for (const re of DANGEROUS_SOURCE_PATTERNS) {
      if (re.test(val)) return `Dangerous pattern matched: ${re.source}`;
    }
    return null;
  }
  if (Array.isArray(val)) {
    for (const item of val) {
      const hit = scanObjectForDangerousStrings(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (typeof val === "object") {
    for (const v of Object.values(val)) {
      const hit = scanObjectForDangerousStrings(v, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

async function runPreMergeSecurityGate(env, target, patchRow, base, candidate) {
  const checks = {
    compile_and_budget: { ok: false, errors: [] },
    static_policy_diff: { ok: false, errors: [] },
    waf_route_diff: { ok: false, errors: [] },
    media_integrity: { ok: false, errors: [] },
    isolated_sandbox_preview: { ok: false, errors: [] },
  };

  let compiledCandidate = null;
  const candidateLsl = String(candidate.lslSource || "");
  const serializedState = JSON.stringify(candidate.stateObj || {});

  // 1. compile_and_budget
  if (candidateLsl.length > MAX_LSL_SOURCE_BYTES) {
    checks.compile_and_budget.errors.push("lsl_source exceeds 128 KB budget.");
  }
  if (serializedState.length > MAX_STATE_JSON_BYTES) {
    checks.compile_and_budget.errors.push("state_json exceeds 512 KB budget.");
  }
  const patchBaseVer = Number(patchRow.base_version);
  const currentBaseVer = Number(base.version || 1);
  if (!Number.isInteger(patchBaseVer) || patchBaseVer !== currentBaseVer) {
    checks.compile_and_budget.errors.push(
      `Patch base_version (${patchRow.base_version}) does not match current target version (${currentBaseVer}).`,
    );
  }
  if (patchRow.base_snapshot_id && base.snapshotId && patchRow.base_snapshot_id !== base.snapshotId) {
    checks.compile_and_budget.errors.push(
      `Patch base_snapshot_id (${patchRow.base_snapshot_id}) does not match current snapshot (${base.snapshotId}).`,
    );
  }
  const dangerInLsl = scanObjectForDangerousStrings(candidateLsl);
  if (dangerInLsl) {
    checks.compile_and_budget.errors.push(dangerInLsl);
  }
  const dangerInPayload = scanObjectForDangerousStrings(candidate.payload);
  if (dangerInPayload) {
    checks.compile_and_budget.errors.push(dangerInPayload);
  }
  const dangerInTemplateCompile = scanObjectForDangerousStrings(candidate.stateObj?.customTemplateHtml || "");
  if (dangerInTemplateCompile) {
    checks.compile_and_budget.errors.push(dangerInTemplateCompile);
  }
  if (candidateLsl.trim()) {
    try {
      compiledCandidate = compileLsl(candidateLsl);
      if (!compiledCandidate?.ok) {
        const errs = Array.isArray(compiledCandidate?.errors) ? compiledCandidate.errors : [];
        checks.compile_and_budget.errors.push(
          errs[0] ? `Line ${errs[0].line}:${errs[0].column} ${errs[0].message}` : "LSL compilation failed.",
        );
      } else {
        const bp = compiledCandidate.blueprint || {};
        if (Array.isArray(bp.routes) && bp.routes.length > MAX_PATCH_ROOMS) {
          checks.compile_and_budget.errors.push(`Room count exceeds ${MAX_PATCH_ROOMS}.`);
        }
        if (Array.isArray(bp.rules) && bp.rules.length > MAX_PATCH_RULES) {
          checks.compile_and_budget.errors.push(`Rule count exceeds ${MAX_PATCH_RULES}.`);
        }
      }
    } catch (err) {
      checks.compile_and_budget.errors.push(err?.message || "LSL compilation threw.");
    }
  }
  if (Array.isArray(candidate.stateObj?.things) && candidate.stateObj.things.length > MAX_PATCH_THINGS) {
    checks.compile_and_budget.errors.push(`Thing count exceeds ${MAX_PATCH_THINGS}.`);
  }
  checks.compile_and_budget.ok = checks.compile_and_budget.errors.length === 0;

  // 2. static_policy_diff
  const baseRules = Array.isArray(base.blueprint?.rules) ? base.blueprint.rules : [];
  const candRules = Array.isArray(compiledCandidate?.blueprint?.rules)
    ? compiledCandidate.blueprint.rules
    : baseRules;
  const baseGuardCount = baseRules.filter(
    (r) =>
      r &&
      (r.phase === "before" || r.phase === "check") &&
      JSON.stringify(r.effect || "").toLowerCase().includes("refuse"),
  ).length;
  const candGuardCount = candRules.filter(
    (r) =>
      r &&
      (r.phase === "before" || r.phase === "check") &&
      JSON.stringify(r.effect || "").toLowerCase().includes("refuse"),
  ).length;
  if (candGuardCount < baseGuardCount) {
    checks.static_policy_diff.errors.push(
      `Static policy diff detected removal of ${baseGuardCount - candGuardCount} Before/Check refuse guard(s).`,
    );
  }

  const PUBLIC_ALLOW_ROLES = new Set(["anyone", "everyone", "public", "guest", "guests", "anonymous"]);
  const PUBLIC_ALLOW_PREFIX_RE = /\ballow\s+(?:anyone|everyone|public|guests?|anonymous)\s+to\b/gi;
  const PUBLIC_ALLOW_CLAUSE_RE = /\ballow\s+(?:anyone|everyone|public|guests?|anonymous)\s+to\b[^.\n]*/gi;
  const isPublicAllowPolicy = (p) =>
    Boolean(
      p &&
        typeof p === "object" &&
        (PUBLIC_ALLOW_ROLES.has(String(p.actor || "").trim().toLowerCase()) ||
          (Array.isArray(p.roles) &&
            p.roles.some((r) => PUBLIC_ALLOW_ROLES.has(String(r).trim().toLowerCase())))),
    );

  const baseAllowPolicies = Array.isArray(base.blueprint?.allowPolicies) ? base.blueprint.allowPolicies : [];
  const candAllowPolicies = Array.isArray(compiledCandidate?.blueprint?.allowPolicies)
    ? compiledCandidate.blueprint.allowPolicies
    : baseAllowPolicies;
  const basePublicPolicies = baseAllowPolicies.filter(isPublicAllowPolicy);
  const baseAnyoneAllowSet = new Set(basePublicPolicies.map((p) => JSON.stringify(p)));
  for (const pol of candAllowPolicies) {
    if (isPublicAllowPolicy(pol) && !baseAnyoneAllowSet.has(JSON.stringify(pol))) {
      checks.static_policy_diff.errors.push("Static policy diff detected new public Allow policy escalation.");
    }
  }
  const candPublicPrefixMatches = String(candidateLsl || "").match(PUBLIC_ALLOW_PREFIX_RE) || [];
  const extractPublicClauses = (src) =>
    (String(src || "").match(PUBLIC_ALLOW_CLAUSE_RE) || []).map((c) =>
      c.trim().replace(/\s+/g, " ").toLowerCase(),
    );
  if (base.lslSource.trim()) {
    const basePublicPrefixMatches = String(base.lslSource).match(PUBLIC_ALLOW_PREFIX_RE) || [];
    const basePublicClauses = new Set(extractPublicClauses(base.lslSource));
    if (candPublicPrefixMatches.length > basePublicPrefixMatches.length) {
      checks.static_policy_diff.errors.push(
        `Static policy diff detected ${candPublicPrefixMatches.length - basePublicPrefixMatches.length} additional public Allow rule(s).`,
      );
    } else {
      for (const clause of extractPublicClauses(candidateLsl)) {
        if (!basePublicClauses.has(clause)) {
          checks.static_policy_diff.errors.push(`Static policy diff detected new public Allow rule: ${clause}`);
        }
      }
    }
  } else if (candPublicPrefixMatches.length > basePublicPolicies.length) {
    checks.static_policy_diff.errors.push(
      `Static policy diff detected ${candPublicPrefixMatches.length - basePublicPolicies.length} new public Allow rule(s) over base template.`,
    );
  }

  const baseSurface = String(base.stateObj?.deploySurface || base.blueprint?.deploySurface || "").trim().toLowerCase();
  const candSurface = String(
    candidate.stateObj?.deploySurface || compiledCandidate?.blueprint?.deploySurface || "",
  ).trim().toLowerCase();
  if (candSurface && candSurface !== baseSurface) {
    checks.static_policy_diff.errors.push(
      `Static policy diff detected deploySurface escalation (${baseSurface || "default"} -> ${candSurface}).`,
    );
  }

  const baseAnonWrite = Boolean(base.stateObj?.allowAnonymousWrite || base.blueprint?.allowAnonymousWrite);
  const candAnonWrite = Boolean(
    candidate.stateObj?.allowAnonymousWrite || compiledCandidate?.blueprint?.allowAnonymousWrite,
  );
  if (!baseAnonWrite && candAnonWrite) {
    checks.static_policy_diff.errors.push("Static policy diff detected allowAnonymousWrite escalation.");
  }

  const dangerInTemplate = scanObjectForDangerousStrings(candidate.stateObj?.customTemplateHtml || "");
  if (dangerInTemplate) {
    checks.static_policy_diff.errors.push(`Unsafe template markup: ${dangerInTemplate}`);
  }
  if (
    typeof candidate.stateObj?.customTemplateHtml === "string" &&
    /\bhttp:\/\//i.test(candidate.stateObj.customTemplateHtml)
  ) {
    checks.static_policy_diff.errors.push("Insecure http:// external URL rejected in template.");
  }
  if (/\bhttp:\/\//i.test(candidateLsl)) {
    checks.static_policy_diff.errors.push("Insecure http:// external URL rejected in LSL spec.");
  }
  checks.static_policy_diff.ok = checks.static_policy_diff.errors.length === 0;

  // 3. waf_route_diff
  const wafRes = compileCandidateWafPolicy({
    title: compiledCandidate?.blueprint?.title || candidate.stateObj?.title || "Candidate",
    blueprint: compiledCandidate?.blueprint || base.blueprint || { routes: [] },
    lslSource: candidateLsl,
  });
  if (!wafRes.ok) {
    checks.waf_route_diff.errors.push(...(wafRes.errors || ["WAF route validation failed."]));
  }
  checks.waf_route_diff.usedCoreCompiler = Boolean(wafRes.usedCoreCompiler);
  checks.waf_route_diff.ok = checks.waf_route_diff.errors.length === 0;

  // 4. media_integrity
  const p = candidate.payload || {};
  const mediaItems = [];
  if (p.dataB64 || p.imageBase64 || p.audioBase64 || p.bytes || p.svg) {
    mediaItems.push(p);
  }
  if (Array.isArray(p.clips)) mediaItems.push(...p.clips);
  if (Array.isArray(p.referencedMedia)) mediaItems.push(...p.referencedMedia);
  if (Array.isArray(p.media)) mediaItems.push(...p.media);

  let totalAudioBytes = 0;
  for (const item of mediaItems) {
    if (!item || typeof item !== "object") continue;
    if (typeof item.svg === "string" || /<svg\b|<script\b/i.test(String(item.contentType || item.mimeType || ""))) {
      checks.media_integrity.errors.push("Active SVG/script media rejected.");
      continue;
    }
    const inlineImg = item.imageBase64 || (patchRow.patch_kind === "poster_override" ? (item.dataB64 || item.base64) : null);
    const inlineAud = item.audioBase64 || (patchRow.patch_kind === "voiceover_pack" ? (item.dataB64 || item.base64 || item.data) : null);
    if (typeof inlineImg === "string" && inlineImg.trim()) {
      const bytes = decodeBase64Bytes(inlineImg);
      if (!bytes || !detectImageFormat(bytes)) {
        checks.media_integrity.errors.push("Image payload failed PNG/WebP/JPEG magic-byte inspection.");
      } else if (bytes.byteLength > MAX_ASSET_BYTES) {
        checks.media_integrity.errors.push("Image payload exceeds 2 MB cap.");
      }
    }
    if (typeof inlineAud === "string" && inlineAud.trim()) {
      const bytes = decodeBase64Bytes(inlineAud);
      if (!bytes || !detectAudioFormat(bytes)) {
        checks.media_integrity.errors.push("Audio payload failed Ogg/MP3/WAV/WebM/MP4 magic-byte inspection.");
      } else {
        totalAudioBytes += bytes.byteLength;
        if (totalAudioBytes > MAX_VOICEOVER_PACK_BYTES) {
          checks.media_integrity.errors.push("Audio pack exceeds 16 MB quota.");
        }
      }
    }
    const refKey = item.objectKey || item.object_key || item.r2Key || item.r2_key;
    if (typeof refKey === "string" && refKey.trim() && target.kind === "site") {
      const mediaRow = await env.DB.prepare(
        "SELECT size_bytes, sha256 FROM site_media WHERE site_id = ? AND object_key = ?",
      )
        .bind(target.site.id, refKey.trim())
        .first()
        .catch(() => null);
      const assetRow = !mediaRow
        ? await env.DB.prepare(
            "SELECT byte_size AS size_bytes, sha256 FROM site_assets WHERE owner_user_id = ? AND r2_key = ?",
          )
            .bind(target.site.owner_user_id, refKey.trim())
            .first()
            .catch(() => null)
        : null;
      const found = mediaRow || assetRow;
      if (!found) {
        checks.media_integrity.errors.push(`Referenced media key '${refKey}' not found.`);
      } else {
        if (item.sha256 && String(item.sha256).toLowerCase() !== String(found.sha256).toLowerCase()) {
          checks.media_integrity.errors.push(`Referenced media sha256 mismatch for '${refKey}'.`);
        }
        if (Number(found.size_bytes || 0) > DEFAULT_MAX_SITE_ASSET_BYTES) {
          checks.media_integrity.errors.push(`Referenced media '${refKey}' exceeds site quota.`);
        }
        if (env?.SITE_ASSETS && typeof env.SITE_ASSETS.get === "function") {
          const obj = await env.SITE_ASSETS.get(refKey.trim()).catch(() => null);
          if (!obj) {
            checks.media_integrity.errors.push(`Referenced R2 object '${refKey}' missing in storage.`);
          }
        }
      }
    }
  }
  checks.media_integrity.ok = checks.media_integrity.errors.length === 0;

  // 5. isolated_sandbox_preview
  if (checks.compile_and_budget.ok) {
    try {
      const wid = base.worldTemplate === "custom" ? "custom" : base.worldTemplate || "custom";
      let previewWrapped;
      if (candidateLsl.trim()) {
        previewWrapped = initCustomWorld(candidateLsl, wid);
        if (Array.isArray(candidate.stateObj?.things) && candidate.stateObj.things.length > 0 && patchRow.patch_kind === "record_upsert") {
          const mergedImport = {
            ...candidate.stateObj,
            lslSource: candidateLsl,
            worldId: wid,
          };
          previewWrapped = importState(mergedImport, wid);
        }
      } else if (isBundledWorld(wid)) {
        previewWrapped = initWorld(wid);
      } else {
        previewWrapped = null;
      }
      if (previewWrapped) {
        const previewScene = getScene(previewWrapped);
        const previewBp = getBlueprint(previewWrapped);
        checks.isolated_sandbox_preview.entryRoom = previewScene?.room?.id || previewBp?.initialRoom || "lobby";
        checks.isolated_sandbox_preview.thingCount = Array.isArray(candidate.stateObj?.things)
          ? candidate.stateObj.things.length
          : 0;
        checks.isolated_sandbox_preview.ruleCount = Array.isArray(previewBp?.rules)
          ? previewBp.rules.length
          : 0;
      } else {
        checks.isolated_sandbox_preview.entryRoom = candidate.stateObj?.currentRoom || "lobby";
        checks.isolated_sandbox_preview.thingCount = Array.isArray(candidate.stateObj?.things)
          ? candidate.stateObj.things.length
          : 0;
        checks.isolated_sandbox_preview.ruleCount = 0;
      }
      checks.isolated_sandbox_preview.ok = true;
    } catch (err) {
      checks.isolated_sandbox_preview.errors.push(
        err?.message || "Isolated sandbox boot failed.",
      );
      checks.isolated_sandbox_preview.ok = false;
    }
  } else {
    checks.isolated_sandbox_preview.errors.push("Skipped sandbox preview due to compile/budget errors.");
    checks.isolated_sandbox_preview.ok = false;
  }

  const allPassed = Object.values(checks).every((c) => c.ok === true);
  return { ok: allPassed, checks };
}

export async function handleCreatePatch(request, env, rawTargetId) {
  await ensureTrackCSchema(env.DB);
  await ensureTrackBSchema(env.DB);
  await ensureNormalizedSchema(env.DB);

  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;

  const rate = await checkEdgeRateLimit(env, "RL_SITE", `patch_create:${user.id}`, 40, 60_000);
  if (!rate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Patch submission rate limit exceeded." },
      429,
      { "Retry-After": String(rate.retryAfterSeconds || 60) },
    );
  }

  const resolved = await resolveSiteOrCanonicalTarget(env, rawTargetId, user);
  if (resolved.errorResponse) return resolved.errorResponse;
  if (resolved.kind === "site") {
    if (resolved.site.quarantined_at) {
      return jsonResponse(
        {
          ok: false,
          status: 451,
          error: "Quarantined",
          quarantined: true,
          quarantine_reason: resolved.site.quarantine_reason || "Quarantined by moderation.",
        },
        451,
      );
    }
    const isOwner = resolved.site.owner_user_id === user.id;
    const isAdmin = user.role === "admin" || user.role === "super_admin";
    if (!isOwner && !isAdmin && (!resolved.site.published || resolved.site.visibility === "private")) {
      return jsonResponse({ ok: false, status: 403, error: "Forbidden." }, 403);
    }
  }

  const rawBody = await readBoundedText(request, MAX_PATCH_PAYLOAD_BYTES);
  if (rawBody === null) {
    return jsonResponse(
      { ok: false, status: 413, error: "Patch payload exceeds 256 KB maximum size." },
      413,
    );
  }
  let body = null;
  try {
    const parsed = JSON.parse(rawBody);
    body = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? sanitizePlainObject(parsed) : null;
  } catch {
    body = null;
  }
  if (!body) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }

  const patchKind = String(body.patch_kind ?? body.patchKind ?? "").trim();
  if (!VALID_PATCH_KINDS.has(patchKind)) {
    return jsonResponse(
      {
        ok: false,
        status: 400,
        error: "Invalid patch_kind. Expected one of: lsl_diff, record_upsert, voiceover_pack, poster_override, template_patch.",
      },
      400,
    );
  }

  const title = typeof body.title === "string" ? body.title.trim().slice(0, 160) : "";
  if (!title) {
    return jsonResponse({ ok: false, status: 400, error: "Patch title is required." }, 400);
  }
  const summary = typeof body.summary === "string" ? body.summary.trim().slice(0, 1000) : "";
  const lslPatchSource = String(
    body.lsl_patch_source ?? body.lslPatchSource ?? body.lsl_source ?? body.lslSource ?? "",
  );
  const payloadObj =
    body.payload && typeof body.payload === "object" && !Array.isArray(body.payload)
      ? body.payload
      : body;
  const payloadJson = JSON.stringify(payloadObj);
  if (new TextEncoder().encode(payloadJson).byteLength > MAX_PATCH_PAYLOAD_BYTES) {
    return jsonResponse({ ok: false, status: 413, error: "Patch payload exceeds 256 KB limit." }, 413);
  }

  const base = await loadTargetBaseState(env, resolved);
  const baseVersion = Number(body.base_version ?? body.baseVersion ?? base.version ?? 1);
  const baseSnapshotId = String(body.base_snapshot_id ?? body.baseSnapshotId ?? base.snapshotId ?? "");
  const sourceSiteId = typeof (body.source_site_id ?? body.sourceSiteId) === "string"
    ? String(body.source_site_id ?? body.sourceSiteId).trim() || null
    : null;
  if (sourceSiteId) {
    const sourceSite = await env.DB.prepare(
      "SELECT id, owner_user_id, published, visibility FROM sites WHERE id = ?",
    )
      .bind(sourceSiteId)
      .first();
    if (!sourceSite) {
      return jsonResponse({ ok: false, status: 404, error: "Source site not found." }, 404);
    }
    const isSourceOwner = sourceSite.owner_user_id === user.id;
    const isAdmin = user.role === "admin" || user.role === "super_admin";
    if (!isSourceOwner && !isAdmin && (!sourceSite.published || sourceSite.visibility === "private")) {
      return jsonResponse(
        { ok: false, status: 403, error: "Forbidden: source_site_id is private or unpublished." },
        403,
      );
    }
  }
  const sourceSnapshotId = String(body.source_snapshot_id ?? body.sourceSnapshotId ?? "");

  const fileLabel =
    resolved.kind === "canonical"
      ? canonicalWorldTargetFile(resolved.worldId)
      : `${resolved.site.slug}.lsl`;
  const diffResult = computeUnifiedDiff(base.lslSource, lslPatchSource || base.lslSource, fileLabel);
  const diffJson = JSON.stringify({
    patch_kind: patchKind,
    base_version: baseVersion,
    unified_diff: diffResult.unifiedDiff,
    added_lines: diffResult.addedLines,
    removed_lines: diffResult.removedLines,
  });

  const patchId = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO site_patches (
      id, target_site_id, target_world_id, source_site_id, author_user_id, patch_kind,
      base_snapshot_id, base_version, source_snapshot_id, title, summary,
      payload_json, diff_json, lsl_patch_source, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')`,
  )
    .bind(
      patchId,
      resolved.kind === "site" ? resolved.site.id : null,
      resolved.kind === "canonical" ? resolved.worldId : null,
      sourceSiteId,
      user.id,
      patchKind,
      baseSnapshotId,
      baseVersion,
      sourceSnapshotId,
      title,
      summary,
      payloadJson,
      diffJson,
      lslPatchSource,
    )
    .run();

  const row = await env.DB.prepare(
    "SELECT p.*, u.handle AS author_handle FROM site_patches p JOIN users u ON u.id = p.author_user_id WHERE p.id = ?",
  )
    .bind(patchId)
    .first();

  return jsonResponse({ ok: true, status: 201, patch: formatPatchRow(row) }, 201);
}

export async function handleListPatches(request, env, rawTargetId) {
  await ensureTrackCSchema(env.DB);
  await ensureTrackBSchema(env.DB);
  await ensureNormalizedSchema(env.DB);

  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }

  const resolved = await resolveSiteOrCanonicalTarget(env, rawTargetId, user);
  if (resolved.errorResponse) return resolved.errorResponse;

  const isAdmin = user.role === "admin" || user.role === "super_admin";
  const isPrivileged =
    resolved.kind === "site"
      ? resolved.site.owner_user_id === user.id || isAdmin
      : isAdmin;

  const targetClause =
    resolved.kind === "site" ? "p.target_site_id = ?" : "p.target_world_id = ?";
  const targetVal = resolved.kind === "site" ? resolved.site.id : resolved.worldId;

  const rowsRes = isPrivileged
    ? await env.DB.prepare(
        `SELECT p.*, u.handle AS author_handle
         FROM site_patches p
         JOIN users u ON u.id = p.author_user_id
         WHERE ${targetClause}
         ORDER BY p.created_at DESC`,
      )
        .bind(targetVal)
        .all()
    : await env.DB.prepare(
        `SELECT p.*, u.handle AS author_handle
         FROM site_patches p
         JOIN users u ON u.id = p.author_user_id
         WHERE ${targetClause} AND p.author_user_id = ?
         ORDER BY p.created_at DESC`,
      )
        .bind(targetVal, user.id)
        .all();

  const rows = rowsRes?.results || [];
  if (!isPrivileged && rows.length === 0) {
    return jsonResponse(
      { ok: false, status: 403, error: "Forbidden: patch inbox restricted to owner and contributors." },
      403,
    );
  }

  const url = new URL(request.url);
  const wantGitPr = url.searchParams.get("format") === "git-pr";
  const patches = rows.map((row) => {
    const formatted = formatPatchRow(row);
    if (wantGitPr && !formatted.prExport) {
      formatted.prExport = buildGitPrExport(resolved, row);
    }
    return formatted;
  });

  return jsonResponse({ ok: true, status: 200, patches });
}

export async function handleExportPatch(request, env, rawTargetId, rawPatchId) {
  await ensureTrackCSchema(env.DB);
  await ensureTrackBSchema(env.DB);
  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }

  const resolved = await resolveSiteOrCanonicalTarget(env, rawTargetId, user);
  if (resolved.errorResponse) return resolved.errorResponse;

  const patchRow = await env.DB.prepare(
    "SELECT p.*, u.handle AS author_handle FROM site_patches p JOIN users u ON u.id = p.author_user_id WHERE p.id = ?",
  )
    .bind(rawPatchId)
    .first();
  if (!patchRow) {
    return jsonResponse({ ok: false, status: 404, error: "Patch not found." }, 404);
  }
  const matchesTarget =
    resolved.kind === "site"
      ? patchRow.target_site_id === resolved.site.id
      : patchRow.target_world_id === resolved.worldId;
  if (!matchesTarget) {
    return jsonResponse({ ok: false, status: 404, error: "Patch not found for target." }, 404);
  }

  const isAdmin = user.role === "admin" || user.role === "super_admin";
  const isOwner = resolved.kind === "site" && resolved.site.owner_user_id === user.id;
  if (!isOwner && !isAdmin && patchRow.author_user_id !== user.id) {
    return jsonResponse({ ok: false, status: 403, error: "Forbidden." }, 403);
  }

  const prExport = patchRow.pr_export_json
    ? JSON.parse(patchRow.pr_export_json)
    : buildGitPrExport(resolved, patchRow);
  return jsonResponse({ ok: true, status: 200, ...prExport });
}

export async function handleMergePatch(request, env, rawTargetId, rawPatchId) {
  await ensureTrackCSchema(env.DB);
  await ensureTrackBSchema(env.DB);
  await ensureNormalizedSchema(env.DB);

  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;

  const resolved = await resolveSiteOrCanonicalTarget(env, rawTargetId, user);
  if (resolved.errorResponse) return resolved.errorResponse;

  const isAdmin = user.role === "admin" || user.role === "super_admin";
  const isAuthorized =
    resolved.kind === "canonical"
      ? isAdmin
      : resolved.site.owner_user_id === user.id || isAdmin;
  if (!isAuthorized) {
    return jsonResponse(
      {
        ok: false,
        status: 403,
        error:
          resolved.kind === "canonical"
            ? "Forbidden: admin role required to approve canonical world patches."
            : "Forbidden: only the target site owner can merge patches.",
      },
      403,
    );
  }

  const patchRow = await env.DB.prepare(
    "SELECT p.*, u.handle AS author_handle FROM site_patches p JOIN users u ON u.id = p.author_user_id WHERE p.id = ?",
  )
    .bind(rawPatchId)
    .first();
  if (!patchRow) {
    return jsonResponse({ ok: false, status: 404, error: "Patch not found." }, 404);
  }
  const matchesTarget =
    resolved.kind === "site"
      ? patchRow.target_site_id === resolved.site.id
      : patchRow.target_world_id === resolved.worldId;
  if (!matchesTarget) {
    return jsonResponse({ ok: false, status: 404, error: "Patch not found for target." }, 404);
  }
  if (patchRow.status !== "open") {
    return jsonResponse(
      { ok: false, status: 409, error: `Patch is already '${patchRow.status}'.` },
      409,
    );
  }

  const base = await loadTargetBaseState(env, resolved);
  const candidate = buildCandidateMerge(base, patchRow);
  const gateResult = await runPreMergeSecurityGate(env, resolved, patchRow, base, candidate);
  if (!gateResult.ok) {
    return jsonResponse(
      {
        ok: false,
        status: 422,
        error: "Merge gate failed",
        checks: gateResult.checks,
      },
      422,
    );
  }

  const gateChecksJson = JSON.stringify(gateResult.checks);

  if (resolved.kind === "canonical") {
    const prExport = buildGitPrExport(resolved, patchRow, gateResult.checks);
    const claimRes = await env.DB.prepare(
      `UPDATE site_patches
       SET status = 'approved', gate_checks_json = ?, pr_export_json = ?, reviewed_by_user_id = ?, reviewed_at = datetime('now'), updated_at = datetime('now')
       WHERE id = ? AND status = 'open'`,
    )
      .bind(gateChecksJson, JSON.stringify(prExport), user.id, patchRow.id)
      .run();
    if ((claimRes?.meta?.changes ?? 0) !== 1) {
      return jsonResponse(
        { ok: false, status: 409, error: "Concurrent version conflict; patch is no longer open." },
        409,
      );
    }

    await env.DB.prepare(
      `INSERT INTO moderation_audit_log (id, actor_user_id, action, target_type, target_id, reason, metadata_json)
       VALUES (?, ?, 'patch_approve_canonical_pr', 'patch', ?, ?, ?)`,
    )
      .bind(
        crypto.randomUUID(),
        user.id,
        patchRow.id,
        patchRow.title,
        JSON.stringify({ target_world_id: resolved.worldId, branch: prExport.branch_suggestion }),
      )
      .run();

    const updated = await env.DB.prepare(
      "SELECT p.*, u.handle AS author_handle FROM site_patches p JOIN users u ON u.id = p.author_user_id WHERE p.id = ?",
    )
      .bind(patchRow.id)
      .first();

    return jsonResponse({
      ok: true,
      status: 200,
      patch: formatPatchRow(updated),
      pr_export: prExport,
      checks: gateResult.checks,
    });
  }

  // D1 user site merge
  const site = resolved.site;
  let mergedStateObj = candidate.stateObj;
  if (patchRow.patch_kind === "lsl_diff" && candidate.lslSource && candidate.lslSource.trim()) {
    try {
      const wid = base.worldTemplate === "custom" ? "custom" : base.worldTemplate || "custom";
      const reinit = initCustomWorld(candidate.lslSource, wid);
      const compiledState = stripTransientSessionFlags(exportState(reinit));
      const compiledIds = new Set(
        (Array.isArray(compiledState.things) ? compiledState.things : []).map((t) => t?.id),
      );
      const extraThings = (Array.isArray(base.stateObj?.things) ? base.stateObj.things : []).filter(
        (t) => t && t.id && !compiledIds.has(t.id),
      );
      mergedStateObj = {
        ...compiledState,
        things: [...(Array.isArray(compiledState.things) ? compiledState.things : []), ...extraThings],
      };
    } catch {
      mergedStateObj = candidate.stateObj;
    }
  }

  const baseVersion = Number.isInteger(Number(patchRow.base_version))
    ? Number(patchRow.base_version)
    : Number(base.version || 1);
  let baseSnapshotId = patchRow.base_snapshot_id || base.snapshotId;
  if (!baseSnapshotId) {
    try {
      const baseSnap = await createSiteSnapshot(env, {
        siteId: site.id,
        version: baseVersion,
        lslSource: base.lslSource,
        stateJson: JSON.stringify(base.stateObj),
        createdByUserId: site.owner_user_id,
        updateSitePointer: false,
      });
      baseSnapshotId = baseSnap.id;
    } catch (err) {
      if (!/unique|constraint/i.test(String(err?.message || ""))) throw err;
      const existingBase = await env.DB.prepare(
        "SELECT id FROM site_snapshots WHERE site_id = ? AND version = ?",
      )
        .bind(site.id, baseVersion)
        .first();
      baseSnapshotId = existingBase?.id || "";
    }
  }

  // Optimistic concurrency guard: claim patch and site version before inserting snapshot
  const claimPatchRes = await env.DB.prepare(
    `UPDATE site_patches
     SET status = 'merged', updated_at = datetime('now')
     WHERE id = ? AND status = 'open'`,
  )
    .bind(patchRow.id)
    .run();
  if ((claimPatchRes?.meta?.changes ?? 0) !== 1) {
    return jsonResponse(
      { ok: false, status: 409, error: "Concurrent version conflict; patch base version is stale." },
      409,
    );
  }

  const nextVersion = baseVersion + 1;
  const serializedCandidateState = JSON.stringify(mergedStateObj);
  const claimSiteRes = await env.DB.prepare(
    `UPDATE sites
     SET state_json = ?, version = ?, updated_at = datetime('now')
     WHERE id = ? AND COALESCE(version, 1) = ?`,
  )
    .bind(serializedCandidateState, nextVersion, site.id, baseVersion)
    .run();
  if ((claimSiteRes?.meta?.changes ?? 0) !== 1) {
    await env.DB.prepare(
      "UPDATE site_patches SET status = 'open', updated_at = datetime('now') WHERE id = ? AND status = 'merged'",
    )
      .bind(patchRow.id)
      .run();
    return jsonResponse(
      { ok: false, status: 409, error: "Concurrent version conflict; patch base version is stale." },
      409,
    );
  }

  let newSnap;
  try {
    newSnap = await createSiteSnapshot(env, {
      siteId: site.id,
      version: nextVersion,
      lslSource: candidate.lslSource,
      stateJson: serializedCandidateState,
      mergedPatchId: patchRow.id,
      createdByUserId: user.id,
    });
  } catch (err) {
    if (/unique|constraint/i.test(String(err?.message || ""))) {
      await env.DB.prepare(
        "UPDATE sites SET state_json = ?, version = ?, updated_at = datetime('now') WHERE id = ? AND version = ?",
      )
        .bind(site.state_json, baseVersion, site.id, nextVersion)
        .run();
      await env.DB.prepare(
        "UPDATE site_patches SET status = 'open', updated_at = datetime('now') WHERE id = ? AND status = 'merged'",
      )
        .bind(patchRow.id)
        .run();
      return jsonResponse(
        { ok: false, status: 409, error: "Concurrent version conflict; patch base version is stale." },
        409,
      );
    }
    throw err;
  }

  if (candidate.lslSource && candidate.lslSource.trim()) {
    await upsertSiteSpecSource(env, site.id, candidate.lslSource);
  }
  await syncNormalizedTables(env, site.id, mergedStateObj);

  await env.DB.prepare(
    `UPDATE site_patches
     SET status = 'merged', base_snapshot_id = ?, gate_checks_json = ?, merged_snapshot_id = ?,
         reviewed_by_user_id = ?, reviewed_at = datetime('now'), updated_at = datetime('now')
     WHERE id = ?`,
  )
    .bind(baseSnapshotId, gateChecksJson, newSnap.id, user.id, patchRow.id)
    .run();

  await env.DB.prepare(
    `INSERT INTO moderation_audit_log (id, actor_user_id, action, target_type, target_id, reason, metadata_json)
     VALUES (?, ?, 'patch_merge', 'patch', ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      user.id,
      patchRow.id,
      patchRow.title,
      JSON.stringify({ target_site_id: site.id, merged_snapshot_id: newSnap.id, version: nextVersion }),
    )
    .run();

  const updated = await env.DB.prepare(
    "SELECT p.*, u.handle AS author_handle FROM site_patches p JOIN users u ON u.id = p.author_user_id WHERE p.id = ?",
  )
    .bind(patchRow.id)
    .first();

  return jsonResponse({
    ok: true,
    status: 200,
    patch: formatPatchRow(updated),
    snapshot: newSnap,
    checks: gateResult.checks,
  });
}

export async function handleRollbackPatch(request, env, rawTargetId, rawPatchId) {
  await ensureTrackCSchema(env.DB);
  await ensureTrackBSchema(env.DB);
  await ensureNormalizedSchema(env.DB);

  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;

  const resolved = await resolveSiteOrCanonicalTarget(env, rawTargetId, user);
  if (resolved.errorResponse) return resolved.errorResponse;
  if (resolved.kind !== "site") {
    return jsonResponse({ ok: false, status: 400, error: "Rollback applies only to D1 user sites." }, 400);
  }

  const isAdmin = user.role === "admin" || user.role === "super_admin";
  if (resolved.site.owner_user_id !== user.id && !isAdmin) {
    return jsonResponse({ ok: false, status: 403, error: "Forbidden." }, 403);
  }

  const patchRow = await env.DB.prepare(
    "SELECT p.*, u.handle AS author_handle FROM site_patches p JOIN users u ON u.id = p.author_user_id WHERE p.id = ? AND p.target_site_id = ?",
  )
    .bind(rawPatchId, resolved.site.id)
    .first();
  if (!patchRow) {
    return jsonResponse({ ok: false, status: 404, error: "Patch not found." }, 404);
  }
  if (patchRow.status !== "merged") {
    return jsonResponse(
      { ok: false, status: 409, error: "Only merged patches can be rolled back." },
      409,
    );
  }

  let baseSnap = null;
  if (patchRow.base_snapshot_id) {
    baseSnap = await env.DB.prepare("SELECT * FROM site_snapshots WHERE id = ? AND site_id = ?")
      .bind(patchRow.base_snapshot_id, resolved.site.id)
      .first();
  }
  if (!baseSnap) {
    baseSnap = await env.DB.prepare("SELECT * FROM site_snapshots WHERE site_id = ? AND version = ?")
      .bind(resolved.site.id, Number(patchRow.base_version || 1))
      .first();
  }
  if (!baseSnap) {
    return jsonResponse({ ok: false, status: 404, error: "Base snapshot for rollback not found." }, 404);
  }

  const site = resolved.site;
  const nextVersion = Number(site.version ?? 1) + 1;
  const rollbackSnap = await createSiteSnapshot(env, {
    siteId: site.id,
    version: nextVersion,
    lslSource: baseSnap.lsl_source || "",
    stateJson: baseSnap.state_json,
    mergedPatchId: patchRow.id,
    createdByUserId: user.id,
  });

  await env.DB.prepare(
    "UPDATE sites SET state_json = ?, version = ?, published_revision_id = ?, updated_at = datetime('now') WHERE id = ?",
  )
    .bind(baseSnap.state_json, nextVersion, rollbackSnap.id, site.id)
    .run();

  if (baseSnap.lsl_source && baseSnap.lsl_source.trim()) {
    await upsertSiteSpecSource(env, site.id, baseSnap.lsl_source);
  } else {
    await env.DB.prepare("DELETE FROM site_specs WHERE site_id = ?").bind(site.id).run();
  }
  let parsedBaseState = null;
  try {
    parsedBaseState = JSON.parse(baseSnap.state_json || "{}");
  } catch {
    parsedBaseState = null;
  }
  if (parsedBaseState) {
    await syncNormalizedTables(env, site.id, parsedBaseState);
  }

  await env.DB.prepare(
    `UPDATE site_patches
     SET status = 'rolled_back', rollback_snapshot_id = ?, updated_at = datetime('now')
     WHERE id = ?`,
  )
    .bind(rollbackSnap.id, patchRow.id)
    .run();

  await env.DB.prepare(
    `INSERT INTO moderation_audit_log (id, actor_user_id, action, target_type, target_id, reason, metadata_json)
     VALUES (?, ?, 'patch_rollback', 'patch', ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      user.id,
      patchRow.id,
      patchRow.title,
      JSON.stringify({ target_site_id: site.id, rollback_snapshot_id: rollbackSnap.id, restored_from_snapshot_id: baseSnap.id }),
    )
    .run();

  const updated = await env.DB.prepare(
    "SELECT p.*, u.handle AS author_handle FROM site_patches p JOIN users u ON u.id = p.author_user_id WHERE p.id = ?",
  )
    .bind(patchRow.id)
    .first();

  return jsonResponse({
    ok: true,
    status: 200,
    patch: formatPatchRow(updated),
    snapshot: rollbackSnap,
  });
}
