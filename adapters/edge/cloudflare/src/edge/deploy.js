/**
 * Permanent Self-Owned Static Deployment Handlers:
 * - POST /api/sites/:slug/deploy/cloudflare-pages
 * - POST /api/sites/:slug/deploy/neocities
 * - GET  /api/sites/:slug/deployments
 *
 * Enforces step-up grants (`deploy`), pre-vault parameter validation, SSRF host allowlisting,
 * pre-built R2 static bundle loading, and secret scrubbing.
 */

import { assertSameOrigin, ensureTrackCSchema, getSessionUser, requireStepUp } from "./auth.js";
import {
  assertAllowedUpstreamUrl,
  checkEdgeRateLimit,
  hasForbiddenEndpointOverride,
  jsonResponse,
  readJsonBody,
  scrubBoundedDetail,
} from "./security.js";
import { findOwnedSiteOrError } from "./sites.js";
import { isMasterKeyConfigured, resolveProviderSecret } from "./vault.js";

const CLOUDFLARE_API_BASE = "https://api.cloudflare.com";
const NEOCITIES_UPLOAD_URL = "https://neocities.org/api/upload";

const GIT_BRANCH_RE = /^[A-Za-z0-9._/-]{1,80}$/;
const CF_ACCOUNT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const CF_PROJECT_RE = /^[a-z0-9][a-z0-9-]{0,62}$/i;
const NEOCITIES_SITE_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/i;

async function readUpstreamErrorDetail(response, secretsToScrub) {
  let raw = "";
  try {
    raw = await response.text();
  } catch {
    raw = "";
  }
  const bounded = raw.slice(0, 16384);
  const scrubbed = scrubBoundedDetail(bounded, secretsToScrub, 500);
  return scrubbed || `Upstream provider returned HTTP ${response.status}.`;
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function toBytes(content) {
  if (content instanceof Uint8Array) return content;
  if (ArrayBuffer.isView(content)) {
    return new Uint8Array(content.buffer, content.byteOffset, content.byteLength);
  }
  return new TextEncoder().encode(String(content ?? ""));
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function mimeForPath(relPath) {
  const lower = String(relPath || "").toLowerCase();
  if (lower.endsWith(".html")) return "text/html; charset=utf-8";
  if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript; charset=utf-8";
  if (lower.endsWith(".css")) return "text/css; charset=utf-8";
  if (lower.endsWith(".json")) return "application/json; charset=utf-8";
  if (lower.endsWith(".webmanifest")) return "application/manifest+json; charset=utf-8";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".lsl")) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

function isValidGitBranch(val) {
  return (
    typeof val === "string" &&
    GIT_BRANCH_RE.test(val) &&
    !val.includes("..") &&
    !val.startsWith("/") &&
    !val.endsWith("/")
  );
}

function isValidCfAccountId(val) {
  return typeof val === "string" && CF_ACCOUNT_ID_RE.test(val) && !val.includes("..");
}

function isValidCfProject(val) {
  return typeof val === "string" && CF_PROJECT_RE.test(val) && !val.includes("..");
}

function isValidNeocitiesSite(val) {
  return typeof val === "string" && NEOCITIES_SITE_RE.test(val) && !val.includes("..");
}

function validatePreVaultBodyParams(target, body) {
  if (!body || typeof body !== "object") return null;
  if (target === "cloudflare-pages") {
    if (
      body.accountId !== undefined &&
      String(body.accountId).trim() !== "" &&
      !isValidCfAccountId(String(body.accountId).trim())
    ) {
      return "Invalid Cloudflare account ID.";
    }
    if (
      body.projectName !== undefined &&
      String(body.projectName).trim() !== "" &&
      !isValidCfProject(String(body.projectName).trim())
    ) {
      return "Invalid Cloudflare Pages project name.";
    }
    if (
      body.productionBranch !== undefined &&
      String(body.productionBranch).trim() !== "" &&
      !isValidGitBranch(String(body.productionBranch).trim())
    ) {
      return "Invalid Cloudflare production branch.";
    }
  } else if (target === "neocities") {
    if (
      body.sitename !== undefined &&
      String(body.sitename).trim() !== "" &&
      !isValidNeocitiesSite(String(body.sitename).trim())
    ) {
      return "Invalid Neocities sitename.";
    }
  }
  return null;
}

function resolveDeployConfig(target, body, metadata) {
  const meta = metadata && typeof metadata === "object" ? metadata : {};
  const pick = (k, fallback = "") => {
    const bVal = typeof body?.[k] === "string" ? body[k].trim() : "";
    if (bVal) return bVal;
    const mVal = typeof meta[k] === "string" ? meta[k].trim() : "";
    return mVal || fallback;
  };

  if (target === "cloudflare-pages") {
    const accountId = pick("accountId");
    const projectName = pick("projectName");
    const productionBranch = pick("productionBranch", "main");
    if (!isValidCfAccountId(accountId)) {
      return { ok: false, error: "Valid Cloudflare accountId is required." };
    }
    if (!isValidCfProject(projectName)) {
      return { ok: false, error: "Valid Cloudflare Pages projectName is required." };
    }
    if (!isValidGitBranch(productionBranch)) {
      return { ok: false, error: "Valid Cloudflare productionBranch is required." };
    }
    return {
      ok: true,
      config: { accountId, projectName, productionBranch },
    };
  }

  if (target === "neocities") {
    const sitename = pick("sitename").toLowerCase();
    if (!isValidNeocitiesSite(sitename)) {
      return { ok: false, error: "Valid Neocities sitename is required." };
    }
    return {
      ok: true,
      config: { sitename },
    };
  }

  return { ok: false, error: "Invalid deployment target." };
}

const MAX_DEPLOY_STATIC_BYTES = 25 * 1024 * 1024;
const MAX_DEPLOY_HISTORY_ROWS = 50;

async function loadStaticBundleFromR2(env, userId, siteSlug) {
  const files = {};
  if (!env?.SITE_ASSETS || typeof env.SITE_ASSETS.list !== "function" || typeof env.SITE_ASSETS.get !== "function") {
    return { ok: false, files };
  }
  const prefix = `sites/${userId}/${siteSlug}/static/`;
  let totalBytes = 0;
  let cursor;

  for (let page = 0; page < 10; page += 1) {
    const listed = await env.SITE_ASSETS.list({ prefix, cursor });
    const objects = Array.isArray(listed?.objects) ? listed.objects : [];
    for (const obj of objects) {
      if (!obj?.key || !obj.key.startsWith(prefix)) continue;
      const relPath = obj.key.slice(prefix.length);
      if (!relPath || relPath.startsWith("/")) continue;
      const stored = await env.SITE_ASSETS.get(obj.key);
      if (!stored || !stored.body) continue;
      const bytes = new Uint8Array(await new Response(stored.body).arrayBuffer());
      if (totalBytes + bytes.byteLength > MAX_DEPLOY_STATIC_BYTES) {
        return { ok: false, files, error: "Pre-built static bundle exceeds 25 MB deployment limit." };
      }
      totalBytes += bytes.byteLength;
      files[relPath] = bytes;
    }
    if (!listed?.truncated || !listed?.cursor) break;
    cursor = listed.cursor;
  }

  return { ok: Object.keys(files).length > 0, files };
}

async function recordSiteDeployment(
  env,
  { userId, siteSlug, dbTarget, destinationUrl = "", externalRef = "", status, detail = "" },
) {
  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO site_deployments (
      id, owner_user_id, site_slug, target, destination_url, external_ref, status, detail
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, userId, siteSlug, dbTarget, destinationUrl, externalRef, status, detail)
    .run();

  await env.DB.prepare(
    `DELETE FROM site_deployments
     WHERE owner_user_id = ? AND site_slug = ?
       AND id NOT IN (
         SELECT id FROM site_deployments
         WHERE owner_user_id = ? AND site_slug = ?
         ORDER BY created_at DESC
         LIMIT ?
       )`,
  )
    .bind(userId, siteSlug, userId, siteSlug, MAX_DEPLOY_HISTORY_ROWS)
    .run()
    .catch(() => {});

  return {
    id,
    siteSlug,
    target: dbTarget,
    destinationUrl,
    externalRef,
    status,
    detail,
  };
}

async function deployToCloudflarePages({ files, config, token }) {
  const { accountId, projectName, productionBranch } = config;
  const uploadUrl = `${CLOUDFLARE_API_BASE}/client/v4/accounts/${encodeURIComponent(accountId)}/pages/projects/${encodeURIComponent(projectName)}/deployments`;
  if (!assertAllowedUpstreamUrl(uploadUrl)) {
    throw new Error("Disallowed Cloudflare upstream host.");
  }

  const manifest = {};
  const formData = new FormData();
  if (productionBranch) {
    formData.append("branch", productionBranch);
  }

  const fileEntries = Object.entries(files).filter(([p]) => !p.startsWith(".github/"));
  const fileBlobs = [];
  for (const [relPath, content] of fileEntries) {
    const bytes = toBytes(content);
    const hash = await sha256Hex(bytes);
    manifest[`/${relPath}`] = hash;
    fileBlobs.push({ hash, relPath, bytes });
  }
  formData.append("manifest", JSON.stringify(manifest));
  for (const item of fileBlobs) {
    formData.append(
      item.hash,
      new Blob([item.bytes], { type: mimeForPath(item.relPath) }),
      item.relPath,
    );
  }

  const res = await fetch(uploadUrl, {
    method: "POST",
    redirect: "manual",
    ...(AbortSignal?.timeout ? { signal: AbortSignal.timeout(25_000) } : {}),
    headers: {
      authorization: `Bearer ${token}`,
    },
    body: formData,
  });
  if (res.status >= 300 && res.status < 400) {
    throw new Error(`Cloudflare Pages returned unexpected redirect (${res.status}).`);
  }
  if (!res.ok) {
    const detail = await readUpstreamErrorDetail(res, [token]);
    throw new Error(`Cloudflare Pages deploy failed (${res.status}): ${detail}`);
  }

  const payload = await res.json().catch(() => ({}));
  if (payload && payload.success === false) {
    const msg = scrubBoundedDetail(JSON.stringify(payload.errors || payload), [token], 500);
    throw new Error(`Cloudflare Pages rejected deployment: ${msg}`);
  }

  const result = payload?.result || {};
  const destinationUrl =
    (typeof result.url === "string" && result.url.startsWith("https://") && result.url) ||
    (typeof result.subdomain === "string" && result.subdomain
      ? `https://${result.subdomain}`
      : `https://${projectName}.pages.dev`);

  return {
    destinationUrl,
    externalRef: String(result.id || ""),
    detail: `Deployed ${fileEntries.length} files to Cloudflare Pages project ${projectName}`,
  };
}

async function deployToNeocities({ files, config, token }) {
  if (!assertAllowedUpstreamUrl(NEOCITIES_UPLOAD_URL)) {
    throw new Error("Disallowed Neocities upstream host.");
  }

  const formData = new FormData();
  const fileEntries = Object.entries(files).filter(([p]) => !p.startsWith(".github/"));
  for (const [relPath, content] of fileEntries) {
    const bytes = toBytes(content);
    formData.append(relPath, new Blob([bytes], { type: mimeForPath(relPath) }), relPath);
  }

  const res = await fetch(NEOCITIES_UPLOAD_URL, {
    method: "POST",
    redirect: "manual",
    ...(AbortSignal?.timeout ? { signal: AbortSignal.timeout(25_000) } : {}),
    headers: {
      authorization: `Bearer ${token}`,
    },
    body: formData,
  });
  if (res.status >= 300 && res.status < 400) {
    throw new Error(`Neocities deploy returned unexpected redirect (${res.status}).`);
  }
  if (!res.ok) {
    const detail = await readUpstreamErrorDetail(res, [token]);
    throw new Error(`Neocities deploy failed (${res.status}): ${detail}`);
  }

  const payload = await res.json().catch(() => ({}));
  if (payload?.result === "error") {
    const msg = scrubBoundedDetail(String(payload.message || "Neocities upload error"), [token], 500);
    throw new Error(`Neocities deploy failed: ${msg}`);
  }

  return {
    destinationUrl: `https://${config.sitename}.neocities.org`,
    externalRef: config.sitename,
    detail: `Uploaded ${fileEntries.length} files to ${config.sitename}.neocities.org`,
  };
}

export async function handleDeploySite(request, env, rawSlug, rawTarget) {
  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;

  const stepUp = await requireStepUp(request, env, user, "deploy");
  if (!stepUp.ok) return stepUp.errorResponse;

  const target = String(rawTarget || "").trim().toLowerCase();
  if (target === "github-pages") {
    return jsonResponse(
      {
        ok: false,
        status: 400,
        code: "GITHUB_PAGES_PROXY_REMOVED",
        error: "Server-proxied GitHub Pages deploy has been removed. Push from your browser or download the static ZIP.",
      },
      400,
    );
  }
  const dbTarget =
    target === "cloudflare-pages"
      ? "cloudflare_pages"
      : target === "neocities"
        ? "neocities"
        : null;
  if (!dbTarget) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid deployment target." }, 400);
  }

  const body = await readJsonBody(request, { optional: true });
  if (body === null || hasForbiddenEndpointOverride(body)) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid deployment request." }, 400);
  }

  const preParamErr = validatePreVaultBodyParams(target, body);
  if (preParamErr) {
    return jsonResponse({ ok: false, status: 400, error: preParamErr }, 400);
  }

  const rate = await checkEdgeRateLimit(env, "RL_DEPLOY", `deploy:${user.id}`, 15, 60_000);
  if (!rate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Deployment rate limit exceeded." },
      429,
      { "Retry-After": String(rate.retryAfterSeconds || 60) },
    );
  }

  const owned = await findOwnedSiteOrError(env, user, String(rawSlug || "").trim().toLowerCase());
  if (owned.errorResponse) return owned.errorResponse;

  if (!isMasterKeyConfigured(env)) {
    return jsonResponse(
      {
        ok: false,
        status: 503,
        code: "MASTER_KEY_UNCONFIGURED",
        error: "BYOK vault master key is not configured.",
      },
      503,
    );
  }

  const secret = await resolveProviderSecret(env, user, dbTarget);
  if (!secret.ok) {
    return jsonResponse(
      { ok: false, status: secret.status, code: secret.code, error: secret.error },
      secret.status,
    );
  }

  const resolved = resolveDeployConfig(target, body, secret.metadata);
  if (!resolved.ok) {
    return jsonResponse({ ok: false, status: 400, error: resolved.error }, 400);
  }

  await ensureTrackCSchema(env.DB);
  const loadedStatic = await loadStaticBundleFromR2(env, user.id, owned.site.slug);
  if (!loadedStatic.ok) {
    if (loadedStatic.error) {
      return jsonResponse(
        { ok: false, status: 413, code: "BUNDLE_TOO_LARGE", error: loadedStatic.error },
        413,
      );
    }
    return jsonResponse(
      {
        ok: false,
        status: 412,
        code: "STATIC_BUILD_REQUIRED",
        error: "No pre-built static files found in R2. Upload via PUT /api/sites/:slug/static first.",
      },
      412,
    );
  }

  try {
    let outcome;
    if (target === "cloudflare-pages") {
      outcome = await deployToCloudflarePages({
        files: loadedStatic.files,
        config: resolved.config,
        token: secret.apiKey,
      });
    } else {
      outcome = await deployToNeocities({
        files: loadedStatic.files,
        config: resolved.config,
        token: secret.apiKey,
      });
    }

    const deployment = await recordSiteDeployment(env, {
      userId: user.id,
      siteSlug: owned.site.slug,
      dbTarget,
      destinationUrl: outcome.destinationUrl,
      externalRef: outcome.externalRef,
      status: "succeeded",
      detail: outcome.detail,
    });

    await env.DB.prepare(
      "UPDATE user_secrets SET last_used_at = datetime('now') WHERE user_id = ? AND provider = ?",
    )
      .bind(user.id, dbTarget)
      .run();

    return jsonResponse({
      ok: true,
      status: 200,
      deployment,
    });
  } catch (err) {
    const safeDetail =
      scrubBoundedDetail(
        err?.message || "Deployment to upstream provider failed.",
        [secret.apiKey],
        500,
      ) || "Deployment to upstream provider failed.";

    const deployment = await recordSiteDeployment(env, {
      userId: user.id,
      siteSlug: owned.site.slug,
      dbTarget,
      destinationUrl: "",
      externalRef: "",
      status: "failed",
      detail: safeDetail,
    });

    return jsonResponse(
      {
        ok: false,
        status: 502,
        code: "DEPLOY_UPSTREAM_FAILED",
        error: safeDetail,
        deployment,
      },
      502,
    );
  }
}

export async function handleListDeployments(request, env, rawSlug) {
  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  await ensureTrackCSchema(env.DB);
  const owned = await findOwnedSiteOrError(env, user, String(rawSlug || "").trim().toLowerCase());
  if (owned.errorResponse) return owned.errorResponse;

  const rowsResult = await env.DB.prepare(
    `SELECT id, site_slug, target, destination_url, external_ref, status, detail, created_at
     FROM site_deployments
     WHERE owner_user_id = ? AND site_slug = ?
     ORDER BY created_at DESC, rowid DESC
     LIMIT 50`,
  )
    .bind(user.id, owned.site.slug)
    .all();

  const deployments = (rowsResult?.results || []).map((row) => ({
    id: row.id,
    siteSlug: row.site_slug,
    target: row.target,
    destinationUrl: row.destination_url,
    externalRef: row.external_ref,
    status: row.status,
    detail: row.detail,
    createdAt: row.created_at,
  }));

  return jsonResponse({
    ok: true,
    status: 200,
    deployments,
  });
}
