/**
 * Permanent Self-Owned Static Deployment Handlers:
 * - POST /api/sites/:slug/deploy/github-pages
 * - POST /api/sites/:slug/deploy/cloudflare-pages
 * - POST /api/sites/:slug/deploy/neocities
 * - GET  /api/sites/:slug/deployments
 *
 * Enforces step-up grants (`deploy`), pre-vault parameter validation, SSRF host allowlisting,
 * R2 asset inclusion, relative-path static-bundle compilation, and secret scrubbing.
 */

import { buildStaticBundle } from "../../../../browser/web/static-bundle.js";
import {
  buildTalMetalContext,
  markdownExcerpt,
  markdownToc,
  renderSiteWithTalMetal,
} from "../../../../../dist/js-entry.js";
import { assertSameOrigin, ensureTrackCSchema, getSessionUser, requireStepUp } from "./auth.js";
import {
  assertAllowedUpstreamUrl,
  checkEdgeRateLimit,
  hasForbiddenEndpointOverride,
  jsonResponse,
  readJsonBody,
  scrubBoundedDetail,
} from "./security.js";
import { filterPublicSiteData, findOwnedSiteOrError, hydrateSiteState } from "./sites.js";
import { isMasterKeyConfigured, resolveProviderSecret } from "./vault.js";

const GITHUB_API_BASE = "https://api.github.com";
const CLOUDFLARE_API_BASE = "https://api.cloudflare.com";
const NEOCITIES_UPLOAD_URL = "https://neocities.org/api/upload";

const GITHUB_OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const GITHUB_REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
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

function isValidGithubOwner(val) {
  return typeof val === "string" && GITHUB_OWNER_RE.test(val) && !val.includes("..");
}

function isValidGithubRepo(val) {
  return (
    typeof val === "string" &&
    GITHUB_REPO_RE.test(val) &&
    !val.includes("..") &&
    val !== "."
  );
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
  if (target === "github-pages") {
    if (body.owner !== undefined && String(body.owner).trim() !== "" && !isValidGithubOwner(String(body.owner).trim())) {
      return "Invalid GitHub owner.";
    }
    if (body.repo !== undefined && String(body.repo).trim() !== "" && !isValidGithubRepo(String(body.repo).trim())) {
      return "Invalid GitHub repository name.";
    }
    if (body.branch !== undefined && String(body.branch).trim() !== "" && !isValidGitBranch(String(body.branch).trim())) {
      return "Invalid Git branch name.";
    }
    if (
      body.cloudflareProjectName !== undefined &&
      String(body.cloudflareProjectName).trim() !== "" &&
      !isValidCfProject(String(body.cloudflareProjectName).trim())
    ) {
      return "Invalid Cloudflare project name.";
    }
  } else if (target === "cloudflare-pages") {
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

  if (target === "github-pages") {
    const owner = pick("owner");
    const repo = pick("repo");
    const branch = pick("branch", "main");
    const includeWorkflows = body?.includeWorkflows !== false;
    const includeCloudflareWorkflow = Boolean(body?.includeCloudflareWorkflow);
    const explicitCfProjectName = pick("cloudflareProjectName", "");
    if (!isValidGithubOwner(owner)) {
      return { ok: false, error: "Valid GitHub owner is required." };
    }
    if (!isValidGithubRepo(repo)) {
      return { ok: false, error: "Valid GitHub repo is required." };
    }
    if (!isValidGitBranch(branch)) {
      return { ok: false, error: "Valid Git branch is required." };
    }
    let cloudflareProjectName = explicitCfProjectName;
    if (includeCloudflareWorkflow) {
      if (explicitCfProjectName) {
        if (!isValidCfProject(explicitCfProjectName)) {
          return { ok: false, error: "Invalid Cloudflare project name." };
        }
      } else {
        const sanitizedFallback = repo
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 63)
          .replace(/-+$/g, "");
        cloudflareProjectName = sanitizedFallback || "lsl-site";
        if (!isValidCfProject(cloudflareProjectName)) {
          return { ok: false, error: "Invalid Cloudflare project name." };
        }
      }
    } else if (explicitCfProjectName && !isValidCfProject(explicitCfProjectName)) {
      return { ok: false, error: "Invalid Cloudflare project name." };
    }
    return {
      ok: true,
      config: {
        owner,
        repo,
        branch,
        includeWorkflows,
        includeCloudflareWorkflow,
        cloudflareProjectName,
      },
    };
  }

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

const MAX_DEPLOY_ASSETS = 12;
const MAX_DEPLOY_ASSET_BYTES = 16 * 1024 * 1024;
const MAX_DEPLOY_HISTORY_ROWS = 50;

async function loadGeneratedAssetsForSite(env, userId, siteSlug) {
  const out = [];
  if (!env?.SITE_ASSETS || typeof env.SITE_ASSETS.get !== "function") {
    return out;
  }
  const rowsResult = await env.DB.prepare(
    "SELECT id, mime_type, byte_size, r2_key FROM site_assets WHERE owner_user_id = ? AND site_slug = ? ORDER BY created_at DESC LIMIT ?",
  )
    .bind(userId, siteSlug, MAX_DEPLOY_ASSETS)
    .all();

  let totalBytes = 0;
  for (const row of rowsResult?.results || []) {
    if (!row?.r2_key || !row?.id) continue;
    const estSize = Number(row.byte_size || 0);
    if (totalBytes + estSize > MAX_DEPLOY_ASSET_BYTES) continue;
    try {
      const obj = await env.SITE_ASSETS.get(row.r2_key);
      if (!obj || !obj.body) continue;
      const bytes = new Uint8Array(await new Response(obj.body).arrayBuffer());
      if (totalBytes + bytes.byteLength > MAX_DEPLOY_ASSET_BYTES) continue;
      totalBytes += bytes.byteLength;
      out.push({
        id: row.id,
        mimeType: row.mime_type || "image/png",
        bytes,
      });
    } catch {
      // Skip unreadable R2 objects rather than failing unrelated site deploys
    }
  }
  return out;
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

async function githubFetchJson(url, token, { method = "GET", body = null } = {}) {
  if (!assertAllowedUpstreamUrl(url)) {
    throw new Error("Disallowed GitHub upstream host.");
  }
  const init = {
    method,
    redirect: "manual",
    ...(AbortSignal?.timeout ? { signal: AbortSignal.timeout(25_000) } : {}),
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "user-agent": "leisure-suit-laravel-edge",
      "x-github-api-version": "2022-11-28",
      ...(body !== null ? { "content-type": "application/json" } : {}),
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  };
  const res = await fetch(url, init);
  if (res.status >= 300 && res.status < 400) {
    throw new Error(`GitHub API returned unexpected redirect (${res.status}).`);
  }
  if (!res.ok) {
    const detail = await readUpstreamErrorDetail(res, [token]);
    const err = new Error(`GitHub API (${res.status}): ${detail}`);
    err.httpStatus = res.status;
    throw err;
  }
  try {
    return await res.json();
  } catch {
    return {};
  }
}

async function deployToGithubPages({ files, config, token, siteSlug }) {
  const { owner, repo, branch } = config;
  const repoPath = `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

  let baseCommitSha = null;
  let baseTreeSha = null;
  let refExists = false;

  const refUrl = `${repoPath}/git/ref/heads/${branch.split("/").map(encodeURIComponent).join("/")}`;
  if (!assertAllowedUpstreamUrl(refUrl)) {
    throw new Error("Disallowed GitHub upstream host.");
  }
  const refRes = await fetch(refUrl, {
    method: "GET",
    redirect: "manual",
    ...(AbortSignal?.timeout ? { signal: AbortSignal.timeout(25_000) } : {}),
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "user-agent": "leisure-suit-laravel-edge",
      "x-github-api-version": "2022-11-28",
    },
  });
  if (refRes.status >= 300 && refRes.status < 400) {
    throw new Error(`GitHub ref lookup returned unexpected redirect (${refRes.status}).`);
  }
  if (refRes.ok) {
    const refData = await refRes.json().catch(() => ({}));
    baseCommitSha = refData?.object?.sha || null;
    refExists = Boolean(baseCommitSha);
    if (baseCommitSha) {
      const commitUrl = `${repoPath}/git/commits/${encodeURIComponent(baseCommitSha)}`;
      if (assertAllowedUpstreamUrl(commitUrl)) {
        const commitRes = await fetch(commitUrl, {
          method: "GET",
          redirect: "manual",
          ...(AbortSignal?.timeout ? { signal: AbortSignal.timeout(25_000) } : {}),
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/vnd.github+json",
            "user-agent": "leisure-suit-laravel-edge",
            "x-github-api-version": "2022-11-28",
          },
        }).catch(() => null);
        if (commitRes && commitRes.ok) {
          const commitData = await commitRes.json().catch(() => ({}));
          baseTreeSha = commitData?.tree?.sha || null;
        }
      }
    }
  } else if (refRes.status !== 404 && refRes.status !== 409) {
    const detail = await readUpstreamErrorDetail(refRes, [token]);
    throw new Error(`GitHub ref lookup failed (${refRes.status}): ${detail}`);
  }

  const treeEntries = [];
  for (const [relPath, content] of Object.entries(files)) {
    const b64 = bytesToBase64(toBytes(content));
    const blob = await githubFetchJson(`${repoPath}/git/blobs`, token, {
      method: "POST",
      body: { content: b64, encoding: "base64" },
    });
    if (!blob?.sha) {
      throw new Error(`GitHub blob creation failed for ${relPath}.`);
    }
    treeEntries.push({
      path: relPath,
      mode: "100644",
      type: "blob",
      sha: blob.sha,
    });
  }

  const treeRes = await githubFetchJson(`${repoPath}/git/trees`, token, {
    method: "POST",
    body: {
      ...(baseTreeSha ? { base_tree: baseTreeSha } : {}),
      tree: treeEntries,
    },
  });
  const newCommit = await githubFetchJson(`${repoPath}/git/commits`, token, {
    method: "POST",
    body: {
      message: `Deploy static LSL site (${siteSlug})`,
      tree: treeRes.sha,
      ...(baseCommitSha ? { parents: [baseCommitSha] } : {}),
    },
  });

  if (refExists) {
    await githubFetchJson(
      `${repoPath}/git/refs/heads/${branch.split("/").map(encodeURIComponent).join("/")}`,
      token,
      {
        method: "PATCH",
        body: { sha: newCommit.sha, force: false },
      },
    );
  } else {
    await githubFetchJson(`${repoPath}/git/refs`, token, {
      method: "POST",
      body: { ref: `refs/heads/${branch}`, sha: newCommit.sha },
    });
  }

  let destinationUrl = `https://${owner}.github.io/${repo}/`;
  const pagesUrl = `${repoPath}/pages`;
  if (!assertAllowedUpstreamUrl(pagesUrl)) {
    throw new Error("Disallowed GitHub upstream host.");
  }
  const pagesRes = await fetch(pagesUrl, {
    method: "POST",
    redirect: "manual",
    ...(AbortSignal?.timeout ? { signal: AbortSignal.timeout(25_000) } : {}),
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "user-agent": "leisure-suit-laravel-edge",
      "x-github-api-version": "2022-11-28",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      build_type: "workflow",
      source: { branch, path: "/" },
    }),
  });
  if (pagesRes.status >= 300 && pagesRes.status < 400) {
    throw new Error(`GitHub Pages enablement returned unexpected redirect (${pagesRes.status}).`);
  }
  if (pagesRes.ok) {
    const pagesData = await pagesRes.json().catch(() => ({}));
    if (typeof pagesData?.html_url === "string" && pagesData.html_url.startsWith("https://")) {
      destinationUrl = pagesData.html_url;
    }
  } else if (pagesRes.status !== 409 && pagesRes.status !== 422) {
    const detail = await readUpstreamErrorDetail(pagesRes, [token]);
    throw new Error(`GitHub Pages enablement failed (${pagesRes.status}): ${detail}`);
  }

  return {
    destinationUrl,
    externalRef: String(newCommit?.sha || ""),
    detail: `Committed ${Object.keys(files).length} files to ${owner}/${repo}@${branch}`,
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
  const dbTarget =
    target === "github-pages"
      ? "github_pages"
      : target === "cloudflare-pages"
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
  const publicRaw = await hydrateSiteState(env, owned.site, null);
  const publicHydrated = filterPublicSiteData(publicRaw);
  const generatedAssets = await loadGeneratedAssetsForSite(env, user.id, owned.site.slug);

  const siteState = publicHydrated.state || {};
  const explicitPresentation =
    typeof siteState.sitePresentation === "string" ? siteState.sitePresentation.trim().toLowerCase() : "";
  const resolvedPresentation =
    explicitPresentation || (owned.site.world_template === "client-homepage" ? "standard-web" : "");

  const bundle = buildStaticBundle({
    worldId: owned.site.world_template || owned.site.slug,
    title: publicHydrated.scene?.title || owned.site.title,
    subtitle: publicHydrated.scene?.subtitle || "",
    intro: publicHydrated.scene?.intro || "",
    slug: owned.site.slug,
    lslSource: publicHydrated.lslSource || "",
    blueprint: publicHydrated.blueprint || {},
    scene: publicHydrated.scene || {},
    snapshot: siteState,
    sitemap: publicHydrated.sitemap || null,
    publicOnly: true,
    sponsorUrl: siteState.sponsorUrl || "",
    markdownExcerpt,
    markdownToc,
    buildTalMetalContext,
    renderSiteWithTalMetal,
    ...(resolvedPresentation ? { sitePresentation: resolvedPresentation } : {}),
    ...(siteState.themePreset ? { themePreset: siteState.themePreset } : {}),
    ...(siteState.brandAccent ? { brandAccent: siteState.brandAccent } : {}),
    ...(siteState.contactEmail ? { contactEmail: siteState.contactEmail } : {}),
    ...(siteState.ctaLabel ? { ctaLabel: siteState.ctaLabel } : {}),
    ...(siteState.ctaUrl ? { ctaUrl: siteState.ctaUrl } : {}),
    ...(siteState.copyrightName ? { copyrightName: siteState.copyrightName } : {}),
    ...(siteState.heroImageUrl ? { heroImageUrl: siteState.heroImageUrl } : {}),
    ...(siteState.customDomain ? { customDomain: siteState.customDomain } : {}),
    generatedAssets,
    includeWorkflows: target === "github-pages" && resolved.config.includeWorkflows,
    includeCloudflareWorkflow:
      target === "github-pages" && resolved.config.includeCloudflareWorkflow,
    cloudflareProjectName: resolved.config.cloudflareProjectName || owned.site.slug,
    markdownExcerpt,
    markdownToc,
  });

  try {
    let outcome;
    if (target === "github-pages") {
      outcome = await deployToGithubPages({
        files: bundle.files,
        config: resolved.config,
        token: secret.apiKey,
        siteSlug: owned.site.slug,
      });
    } else if (target === "cloudflare-pages") {
      outcome = await deployToCloudflarePages({
        files: bundle.files,
        config: resolved.config,
        token: secret.apiKey,
      });
    } else {
      outcome = await deployToNeocities({
        files: bundle.files,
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
