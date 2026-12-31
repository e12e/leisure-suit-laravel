/**
 * Edge Forking (CoW R2 Media), Xanadu Version-Pinned Transclusion, & Stage-Path Endpoints.
 */

import { exportState, getBlueprint, getSitemap, initWorld, isThingReadable } from "../../../../../dist/js-entry.js";
import {
  assertSameOrigin,
  ensureTrackBSchema,
  ensureTrackCSchema,
  getSessionUser,
  sha256Hex,
} from "./auth.js";
import {
  HANDLE_RE,
  SLUG_RE,
  checkEdgeRateLimit,
  jsonResponse,
  parsePublishedFlag,
  readJsonBody,
  safeDecodeURIComponent,
} from "./security.js";
import {
  DEFAULT_MAX_SITES_PER_USER,
  MAX_STATE_JSON_BYTES,
  VALID_VISIBILITIES,
  createSiteSnapshot,
  ensureNormalizedSchema,
  filterPublicSiteData,
  formatSiteRow,
  getSiteSpecSource,
  hydrateSiteState,
  isBundledWorld,
  resolvePublicSiteRow,
  resolveSiteOrCanonicalTarget,
  stripTransientSessionFlags,
  syncNormalizedTables,
  upsertSiteSpecSource,
} from "./sites.js";

function positiveLimit(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function sanitizeTransclusionMarkdown(rawText) {
  return String(rawText || "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, "")
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, "")
    .replace(/<object\b[^>]*>[\s\S]*?<\/object>/gi, "")
    .replace(/<embed\b[^>]*>/gi, "")
    .replace(/\bon[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/javascript\s*:/gi, "");
}

function generateForkSlug(baseSlug) {
  const cleanBase = String(baseSlug || "world")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32) || "world";
  const suffix = crypto.randomUUID().slice(0, 8);
  const candidate = `${cleanBase}-fork-${suffix}`.slice(0, 48).replace(/-+$/g, "");
  return SLUG_RE.test(candidate) ? candidate : `fork-${suffix}`;
}

export async function handleForkSite(request, env, rawSiteId) {
  await ensureTrackCSchema(env.DB);
  await ensureTrackBSchema(env.DB);
  await ensureNormalizedSchema(env.DB);

  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;

  const rate = await checkEdgeRateLimit(env, "RL_SITE", `fork:${user.id}`, 30, 60_000);
  if (!rate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Fork rate limit exceeded." },
      429,
      { "Retry-After": String(rate.retryAfterSeconds || 60) },
    );
  }

  const body = await readJsonBody(request, { optional: true });
  if (body === null) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }

  const resolved = await resolveSiteOrCanonicalTarget(env, rawSiteId, user);
  if (resolved.errorResponse) return resolved.errorResponse;

  let sourceSite = null;
  let upstreamKind = "site";
  let parentSiteId = null;
  let parentVersion = 1;
  let worldTemplate = "custom";
  let baseTitle = "Forked World";
  let baseSlug = "world";
  let baseLslSource = "";
  let baseStateObj = {};

  if (resolved.kind === "site") {
    sourceSite = resolved.site;
    if (sourceSite.quarantined_at) {
      return jsonResponse(
        {
          ok: false,
          status: 451,
          error: "Quarantined",
          quarantined: true,
          quarantine_reason: sourceSite.quarantine_reason || "Quarantined by moderation.",
        },
        451,
      );
    }
    const isOwner = sourceSite.owner_user_id === user.id;
    if (!isOwner && (!sourceSite.published || sourceSite.visibility === "private")) {
      return jsonResponse(
        { ok: false, status: 403, error: "Forbidden: cannot fork private or unpublished site." },
        403,
      );
    }

    const latestSnap = await env.DB.prepare(
      "SELECT * FROM site_snapshots WHERE site_id = ? ORDER BY version DESC LIMIT 1",
    )
      .bind(sourceSite.id)
      .first();
    const specSource = await getSiteSpecSource(env, sourceSite.id);

    upstreamKind = "site";
    parentSiteId = sourceSite.id;
    parentVersion = Number(latestSnap?.version ?? sourceSite.version ?? 1);
    worldTemplate = sourceSite.world_template || "custom";
    baseTitle = `${sourceSite.title} (Fork)`;
    baseSlug = sourceSite.slug;
    baseLslSource =
      (latestSnap?.lsl_source && latestSnap.lsl_source.trim() ? latestSnap.lsl_source : null) ||
      specSource ||
      "";
    const rawStateStr = latestSnap?.state_json || sourceSite.state_json;
    try {
      baseStateObj = JSON.parse(rawStateStr || "{}");
    } catch {
      baseStateObj = {};
    }
    if (!baseLslSource && typeof baseStateObj?.lslSource === "string") {
      baseLslSource = baseStateObj.lslSource;
    }
  } else {
    const worldId = resolved.worldId;
    const bp = getBlueprint(worldId);
    const wrapped = initWorld(worldId);
    const exported = stripTransientSessionFlags(exportState(wrapped));
    upstreamKind = "canonical";
    parentSiteId = null;
    parentVersion = 1;
    worldTemplate = worldId;
    baseTitle = `${bp?.title || worldId} (Fork)`;
    baseSlug = worldId;
    baseLslSource = typeof bp?.lslSource === "string" ? bp.lslSource : "";
    baseStateObj = exported;
  }

  let visibility = "unlisted";
  if (body.visibility !== undefined) {
    const rawVis = typeof body.visibility === "string" ? body.visibility.trim().toLowerCase() : "";
    if (!VALID_VISIBILITIES.has(rawVis)) {
      return jsonResponse(
        { ok: false, status: 400, error: "visibility must be private, unlisted, or public." },
        400,
      );
    }
    visibility = rawVis;
  }
  const trustTier = Number(user.trust_tier ?? 1);
  const isAdmin = user.role === "admin" || user.role === "super_admin";
  if (visibility === "public" && trustTier < 2 && !isAdmin) {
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

  const parsedPublished = parsePublishedFlag(body.published, 0);
  if (!parsedPublished.ok) {
    return jsonResponse({ ok: false, status: 400, error: "published must be a boolean (or 0/1)." }, 400);
  }
  const published = parsedPublished.value;

  let slug = "";
  if (body.slug !== undefined) {
    slug = String(body.slug ?? "").trim().toLowerCase();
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
    const existingSlug = await env.DB.prepare(
      "SELECT id FROM sites WHERE owner_user_id = ? AND slug = ?",
    )
      .bind(user.id, slug)
      .first();
    if (existingSlug) {
      return jsonResponse({ ok: false, status: 409, error: "Site slug already exists for user." }, 409);
    }
  } else {
    slug = generateForkSlug(baseSlug);
  }

  const title =
    typeof body.title === "string" && body.title.trim()
      ? body.title.trim().slice(0, 120)
      : baseTitle.slice(0, 120);

  const maxSitesPerUser = positiveLimit(env?.MAX_SITES_PER_USER, DEFAULT_MAX_SITES_PER_USER);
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

  const serializedState = JSON.stringify(baseStateObj);
  if (serializedState.length > MAX_STATE_JSON_BYTES) {
    return jsonResponse(
      { ok: false, status: 413, error: "state_json exceeds 512 KB maximum size." },
      413,
    );
  }

  const newSiteId = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO sites (
      id, owner_user_id, slug, title, world_template, state_json, published, version,
      parent_site_id, parent_version, upstream_kind, visibility
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
  )
    .bind(
      newSiteId,
      user.id,
      slug,
      title,
      worldTemplate,
      serializedState,
      published,
      parentSiteId,
      parentVersion,
      upstreamKind,
      visibility,
    )
    .run();

  if (baseLslSource.trim()) {
    await upsertSiteSpecSource(env, newSiteId, baseLslSource);
  }
  await syncNormalizedTables(env, newSiteId, baseStateObj);

  const snapshot = await createSiteSnapshot(env, {
    siteId: newSiteId,
    version: 1,
    lslSource: baseLslSource,
    stateJson: serializedState,
    createdByUserId: user.id,
  });

  // Copy-on-Write media cloning: share existing object_key + sha256 with zero R2 byte duplication
  if (sourceSite) {
    const srcMediaRes = await env.DB.prepare(
      "SELECT object_key, content_type, size_bytes, sha256 FROM site_media WHERE site_id = ?",
    )
      .bind(sourceSite.id)
      .all();
    let mediaRows = srcMediaRes?.results || [];

    if (mediaRows.length === 0) {
      const legacyAssets = await env.DB.prepare(
        "SELECT r2_key AS object_key, mime_type AS content_type, byte_size AS size_bytes, sha256 FROM site_assets WHERE owner_user_id = ? AND site_slug = ?",
      )
        .bind(sourceSite.owner_user_id, sourceSite.slug)
        .all()
        .catch(() => ({ results: [] }));
      const legacyVoiceovers = await env.DB.prepare(
        "SELECT r2_key AS object_key, mime_type AS content_type, byte_size AS size_bytes, sha256 FROM site_voiceovers WHERE owner_user_id = ? AND site_slug = ?",
      )
        .bind(sourceSite.owner_user_id, sourceSite.slug)
        .all()
        .catch(() => ({ results: [] }));
      mediaRows = [
        ...(legacyAssets?.results || []),
        ...(legacyVoiceovers?.results || []),
      ];
      for (const m of mediaRows) {
        if (!m?.object_key) continue;
        await env.DB.prepare(
          "INSERT INTO site_media (id, site_id, object_key, content_type, size_bytes, sha256) VALUES (?, ?, ?, ?, ?, ?)",
        )
          .bind(
            crypto.randomUUID(),
            sourceSite.id,
            m.object_key,
            m.content_type || "application/octet-stream",
            Number(m.size_bytes || 0),
            m.sha256 || "",
          )
          .run()
          .catch(() => {});
      }
    }

    for (const m of mediaRows) {
      if (!m?.object_key) continue;
      await env.DB.prepare(
        "INSERT INTO site_media (id, site_id, object_key, content_type, size_bytes, sha256) VALUES (?, ?, ?, ?, ?, ?)",
      )
        .bind(
          crypto.randomUUID(),
          newSiteId,
          m.object_key,
          m.content_type || "application/octet-stream",
          Number(m.size_bytes || 0),
          m.sha256 || "",
        )
        .run();
    }
  }

  const created = await env.DB.prepare("SELECT * FROM sites WHERE id = ?").bind(newSiteId).first();
  const formatted = formatSiteRow(created, true);
  if (baseLslSource.trim()) {
    formatted.lslSource = baseLslSource;
  }

  return jsonResponse(
    {
      ok: true,
      status: 201,
      site: formatted,
      snapshot,
    },
    201,
  );
}

export async function handleTranscludeRecord(request, env, rawHandle, rawSlug, rawRecordSlug) {
  const decHandle = safeDecodeURIComponent(rawHandle);
  const decSlug = safeDecodeURIComponent(rawSlug);
  const decRecordSlug = safeDecodeURIComponent(rawRecordSlug);
  if (decHandle === null || decSlug === null || decRecordSlug === null) {
    return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding." }, 400);
  }
  const handle = decHandle.trim().toLowerCase();
  const slug = decSlug.trim().toLowerCase();
  const recordKey = decRecordSlug.trim().toLowerCase();
  if (!HANDLE_RE.test(handle) || !SLUG_RE.test(slug) || !recordKey) {
    return jsonResponse({ ok: false, status: 404, error: "Transclusion target not found." }, 404);
  }

  await ensureTrackCSchema(env.DB);
  await ensureTrackBSchema(env.DB);
  await ensureNormalizedSchema(env.DB);

  const siteRow = await env.DB.prepare(
    "SELECT s.*, u.handle, u.display_name FROM sites s JOIN users u ON u.id = s.owner_user_id WHERE u.handle = ? AND s.slug = ?",
  )
    .bind(handle, slug)
    .first();
  if (!siteRow) {
    return jsonResponse({ ok: false, status: 404, error: "Transclusion target not found." }, 404);
  }
  if (siteRow.quarantined_at) {
    return jsonResponse(
      {
        ok: false,
        status: 451,
        error: "Quarantined",
        quarantined: true,
        quarantine_reason: siteRow.quarantine_reason || "Quarantined by moderation.",
      },
      451,
    );
  }
  if (!siteRow.published || siteRow.visibility === "private") {
    return jsonResponse({ ok: false, status: 404, error: "Transclusion target not found." }, 404);
  }

  const maxSnapRow = await env.DB.prepare(
    "SELECT COALESCE(MAX(version), 0) AS max_ver FROM site_snapshots WHERE site_id = ?",
  )
    .bind(siteRow.id)
    .first();
  const latestVersion = Math.max(Number(maxSnapRow?.max_ver || 0), Number(siteRow.version ?? 1));

  const url = new URL(request.url);
  const rawVersion = url.searchParams.get("version");
  let pinnedVersion = latestVersion;
  if (rawVersion !== null && rawVersion.trim() !== "") {
    const parsedVer = Number(rawVersion);
    if (!Number.isInteger(parsedVer) || parsedVer < 1) {
      return jsonResponse({ ok: false, status: 400, error: "Invalid version parameter." }, 400);
    }
    pinnedVersion = parsedVer;
  }

  let snapRow = await env.DB.prepare(
    "SELECT * FROM site_snapshots WHERE site_id = ? AND version = ?",
  )
    .bind(siteRow.id, pinnedVersion)
    .first();

  let stateObj = null;
  let snapLslSource = "";
  if (snapRow) {
    try {
      stateObj = JSON.parse(snapRow.state_json || "{}");
    } catch {
      stateObj = {};
    }
    snapLslSource =
      (typeof snapRow.lsl_source === "string" && snapRow.lsl_source.trim() ? snapRow.lsl_source : "") ||
      (typeof stateObj?.lslSource === "string" ? stateObj.lslSource : "");
  } else if (pinnedVersion === latestVersion) {
    try {
      stateObj = JSON.parse(siteRow.state_json || "{}");
    } catch {
      stateObj = {};
    }
    snapLslSource =
      (await getSiteSpecSource(env, siteRow.id)) ||
      (typeof stateObj?.lslSource === "string" ? stateObj.lslSource : "") ||
      "";
  } else {
    return jsonResponse(
      { ok: false, status: 404, error: `Snapshot @v${pinnedVersion} not found.` },
      404,
    );
  }

  let wrapped = null;
  let sitemap = null;
  let blueprint = null;
  let hydratedState = stateObj;
  if (snapLslSource.trim() || isBundledWorld(siteRow.world_template)) {
    const snapSiteRow = { ...siteRow, state_json: JSON.stringify(stateObj) };
    const hydrated = await hydrateSiteState(
      env,
      snapSiteRow,
      null,
      snapLslSource.trim() ? snapLslSource : null,
    );
    if (hydrated?.wrapped) {
      wrapped = hydrated.wrapped;
      hydratedState = hydrated.state || stateObj;
      sitemap = hydrated.sitemap;
      blueprint = hydrated.blueprint;
    } else if (isBundledWorld(siteRow.world_template)) {
      const bw = initWorld(siteRow.world_template);
      sitemap = getSitemap(bw);
      blueprint = getBlueprint(bw);
    }
  }
  const lockedRoomIds = new Set(
    [
      ...(Array.isArray(sitemap?.rooms) ? sitemap.rooms : []),
      ...(Array.isArray(hydratedState?.rooms) ? hydratedState.rooms : []),
      ...(Array.isArray(blueprint?.rooms) ? blueprint.rooms : []),
    ]
      .filter((r) => r?.locked === true && r?.id)
      .map((r) => String(r.id)),
  );
  const filtered = filterPublicSiteData(
    { wrapped, state: hydratedState, sitemap },
    { isThingReadable },
  );
  const things = Array.isArray(filtered?.state?.things) ? filtered.state.things : [];
  const record = things.find(
    (t) =>
      t &&
      (String(t.properties?.slug || "").trim().toLowerCase() === recordKey ||
        String(t.id || "").trim().toLowerCase() === recordKey),
  );
  if (!record || (record.roomId && lockedRoomIds.has(String(record.roomId)))) {
    return jsonResponse({ ok: false, status: 404, error: "Record not found in target snapshot." }, 404);
  }

  const resolvedRecordSlug = String(record.properties?.slug || record.id || recordKey).trim();
  const title = String(record.properties?.title || record.name || record.id || resolvedRecordSlug).trim();
  const rawBody = String(
    record.properties?.body ||
      record.properties?.summary ||
      record.properties?.notes ||
      record.description ||
      "",
  );
  const contentMarkdown = sanitizeTransclusionMarkdown(rawBody);

  const canonicalPayload = JSON.stringify({
    handle,
    slug,
    recordSlug: resolvedRecordSlug,
    version: pinnedVersion,
    title,
    contentMarkdown,
  });
  const actualSha256 = await sha256Hex(canonicalPayload);

  const expectedSha256 = String(url.searchParams.get("sha256") || "").trim().toLowerCase();
  if (expectedSha256 && expectedSha256 !== actualSha256) {
    return jsonResponse(
      {
        ok: false,
        status: 409,
        error: "Integrity mismatch",
        expected_sha256: expectedSha256,
        actual_sha256: actualSha256,
        pinned_version: pinnedVersion,
        latest_version: latestVersion,
      },
      409,
    );
  }

  return jsonResponse({
    ok: true,
    status: 200,
    source: `@${handle}/${slug}/p/${resolvedRecordSlug}@v${pinnedVersion}`,
    handle,
    slug,
    record_slug: resolvedRecordSlug,
    title,
    content_markdown: contentMarkdown,
    pinned_version: pinnedVersion,
    latest_version: latestVersion,
    update_available: latestVersion > pinnedVersion,
    sha256: actualSha256,
  });
}

export async function handleGetPublicStage(request, env, rawHandle, rawSlug) {
  const resolved = await resolvePublicSiteRow(env, rawHandle, rawSlug);
  if (resolved.errorResponse) return resolved.errorResponse;
  const { row, specSource, state, blueprint } = resolved;

  const url = new URL(request.url);
  const requestedRoom = String(url.searchParams.get("room") || "").trim() || null;
  const entryRoom =
    blueprint?.initialRoom ||
    blueprint?.routes?.[0]?.id ||
    state?.currentRoom ||
    "lobby";

  const packsRes = await env.DB.prepare(
    `SELECT p.id, p.title, p.locale, p.visibility, p.manifest_json, p.total_bytes, p.created_at, u.handle AS author_handle
     FROM voiceover_packs p
     JOIN users u ON u.id = p.author_user_id
     WHERE p.site_id = ? AND p.quarantined_at IS NULL AND p.visibility != 'private'
     ORDER BY p.created_at DESC`,
  )
    .bind(row.id)
    .all()
    .catch(() => ({ results: [] }));

  const voiceoverPacks = (packsRes?.results || []).map((p) => {
    let manifest = { clips: [] };
    try {
      manifest = JSON.parse(p.manifest_json || "{}");
    } catch {
      manifest = { clips: [] };
    }
    return {
      id: p.id,
      title: p.title,
      locale: p.locale || "en-GB",
      authorHandle: p.author_handle,
      totalBytes: Number(p.total_bytes || 0),
      manifest,
      createdAt: p.created_at,
    };
  });

  return jsonResponse({
    ok: true,
    status: 200,
    handle: row.handle,
    slug: row.slug,
    title: row.title,
    version: Number(row.version ?? 1),
    entry_room: entryRoom,
    requested_room: requestedRoom,
    lsl_source: specSource || (typeof state?.lslSource === "string" ? state.lslSource : "") || "",
    state_json: state,
    voiceover_packs: voiceoverPacks,
  });
}
