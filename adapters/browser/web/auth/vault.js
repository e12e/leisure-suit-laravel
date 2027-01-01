/**
 * Passkey-Bound Step-Up BYOK Vault, Generative AI & Permanent Deployment Client.
 *
 * Security invariants:
 * - Zero writes to browser web storage or cookies.
 * - Password inputs are cleared synchronously via consumePasswordInputValue before awaits.
 * - All API paths are strictly ./-relative for subpath & Worker compatibility.
 */

import { compileStaticBundle, createStoredZipBytes } from "../static-bundle.js";
import {
  extractPrfBytesFromCredential,
  formatCeremonyError,
  parseRequestOptionsWithPrf,
  serializeCredentialResponse,
} from "./webauthn.js";

export const VAULT_PROVIDERS = Object.freeze([
  {
    id: "gemini",
    label: "Google AI Studio (Gemini API)",
    placeholder: "AIza...",
    scopes: "Google AI Studio / Gemini API key (generativelanguage.googleapis.com)",
    metaFields: [],
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    placeholder: "sk-or-...",
    scopes: "OpenRouter API key with spend limit",
    metaFields: [],
  },
  {
    id: "github_pages",
    label: "GitHub Pages",
    placeholder: "github_pat_...",
    scopes: "Fine-grained PAT: Contents (R/W), Pages (R/W), optional Workflows (R/W)",
    metaFields: [
      { key: "owner", label: "GitHub Owner / Org", placeholder: "ada" },
      { key: "repo", label: "Repository", placeholder: "my-lsl-site" },
      { key: "branch", label: "Branch", placeholder: "main" },
    ],
  },
  {
    id: "cloudflare_pages",
    label: "Cloudflare Pages",
    placeholder: "cf-api-token...",
    scopes: "Scoped API Token: Cloudflare Pages (Edit)",
    metaFields: [
      { key: "accountId", label: "Account ID", placeholder: "32-char hex account ID" },
      { key: "projectName", label: "Project Name", placeholder: "my-lsl-site" },
    ],
  },
  {
    id: "neocities",
    label: "Neocities",
    placeholder: "neocities-api-key...",
    scopes: "Neocities Site API key",
    metaFields: [{ key: "sitename", label: "Sitename", placeholder: "mysitename" }],
  },
]);

function bytesToBase64(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function consumePasswordInputValue(inputEl) {
  const val = typeof inputEl?.value === "string" ? inputEl.value.trim() : "";
  if (inputEl && "value" in inputEl) {
    inputEl.value = "";
  }
  return val;
}

async function wrapSecretWithPrf(prfBytes, plaintext) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || !(prfBytes instanceof Uint8Array) || prfBytes.byteLength < 16) {
    return null;
  }
  const keyMaterial =
    prfBytes.byteLength === 32
      ? prfBytes
      : new Uint8Array(await subtle.digest("SHA-256", prfBytes));
  const aesKey = await subtle.importKey("raw", keyMaterial, { name: "AES-GCM" }, false, ["encrypt"]);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const pt = new TextEncoder().encode(String(plaintext));
  const ct = await subtle.encrypt({ name: "AES-GCM", iv }, aesKey, pt);
  return {
    scheme: "webauthn-prf-v1",
    ivB64: bytesToBase64(iv),
    ciphertextB64: bytesToBase64(new Uint8Array(ct)),
  };
}

async function fetchJson(url, { method = "GET", body = null, headers = {}, fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== "function") {
    return { ok: false, status: 0, json: null, error: "Fetch API unavailable." };
  }
  const reqHeaders = {
    accept: "application/json",
    ...(body !== null ? { "content-type": "application/json" } : {}),
    ...headers,
  };
  let res;
  try {
    res = await fetchImpl(url, {
      method,
      credentials: "same-origin",
      headers: reqHeaders,
      ...(body !== null ? { body: JSON.stringify(body) } : {}),
    });
  } catch (err) {
    return { ok: false, status: 0, json: null, error: err?.message || "Network request failed." };
  }
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return {
    ok: Boolean(res.ok),
    status: Number(res.status || 0),
    json,
    error: json?.error || (res.ok ? "" : `HTTP ${res.status}`),
  };
}

export async function performStepUp({
  scope = "vault_write",
  fetchImpl = globalThis.fetch,
  credentialsApi = typeof navigator !== "undefined" ? navigator.credentials : null,
  publicKeyCredential = typeof PublicKeyCredential !== "undefined" ? PublicKeyCredential : null,
} = {}) {
  if (!credentialsApi?.get) {
    return { ok: false, status: 501, error: "WebAuthn step-up is unavailable in this browser." };
  }

  const optsRes = await fetchJson("./api/auth/step-up/options", {
    method: "POST",
    body: { scope },
    fetchImpl,
  });
  if (!optsRes.ok || !optsRes.json?.options) {
    return { ok: false, status: optsRes.status, error: optsRes.error || "Step-up options failed." };
  }

  const publicKey = parseRequestOptionsWithPrf(optsRes.json.options, publicKeyCredential);
  publicKey.userVerification = "required";

  let credential;
  try {
    credential = await credentialsApi.get({ publicKey });
  } catch (err) {
    return { ok: false, status: 400, cancelled: true, error: formatCeremonyError("step-up", err) };
  }
  if (!credential) {
    return { ok: false, status: 400, error: "No passkey assertion returned." };
  }

  const prfBytes = extractPrfBytesFromCredential(credential);
  const encoded = serializeCredentialResponse(credential);
  const verifyRes = await fetchJson("./api/auth/step-up/verify", {
    method: "POST",
    body: {
      challengeId: optsRes.json.challengeId,
      scope,
      response: encoded,
    },
    fetchImpl,
  });
  if (!verifyRes.ok || !verifyRes.json?.verified) {
    return {
      ok: false,
      status: verifyRes.status,
      error: verifyRes.error || "Passkey step-up verification failed.",
    };
  }

  return {
    ok: true,
    status: 200,
    scope,
    grantToken: verifyRes.json.grantToken || "",
    expiresAt: verifyRes.json.expiresAt || null,
    credentialId: verifyRes.json.credentialId || null,
    prfBytes,
  };
}

export async function listVaultKeys({ fetchImpl = globalThis.fetch } = {}) {
  return fetchJson("./api/vault/keys", { method: "GET", fetchImpl });
}

export async function saveVaultKey({
  provider,
  apiKey = "",
  metadata = {},
  grantToken = "",
  prfBytes = null,
  fetchImpl = globalThis.fetch,
} = {}) {
  const cleanProvider = String(provider || "").trim().toLowerCase();
  const cleanKey = String(apiKey || "").trim();
  let prfWrapped = null;
  if (cleanKey && prfBytes instanceof Uint8Array && prfBytes.byteLength >= 16) {
    prfWrapped = await wrapSecretWithPrf(prfBytes, cleanKey).catch(() => null);
  }
  const headers = grantToken ? { "X-LSL-StepUp": grantToken } : {};
  const payload = {
    ...(cleanKey ? { apiKey: cleanKey } : {}),
    ...(metadata && typeof metadata === "object" ? { metadata } : {}),
    ...(prfWrapped ? { prfWrapped } : {}),
  };
  return fetchJson(`./api/vault/keys/${encodeURIComponent(cleanProvider)}`, {
    method: "PUT",
    headers,
    body: payload,
    fetchImpl,
  });
}

export async function deleteVaultKey({
  provider,
  grantToken = "",
  fetchImpl = globalThis.fetch,
} = {}) {
  const cleanProvider = String(provider || "").trim().toLowerCase();
  const headers = grantToken ? { "X-LSL-StepUp": grantToken } : {};
  return fetchJson(`./api/vault/keys/${encodeURIComponent(cleanProvider)}`, {
    method: "DELETE",
    headers,
    fetchImpl,
  });
}

export async function generateAiImage({
  siteSlug = "",
  roomId = "",
  assetKind = "plate",
  model = "gemini-3.1-flash-image",
  prompt,
  fetchImpl = globalThis.fetch,
} = {}) {
  const cleanSlug = String(siteSlug || "").trim().toLowerCase();
  return fetchJson("./api/ai/generate-image", {
    method: "POST",
    body: {
      ...(cleanSlug ? { siteSlug: cleanSlug } : {}),
      roomId,
      assetKind,
      model,
      prompt,
    },
    fetchImpl,
  });
}

export async function generateAiDraft({
  siteSlug = "",
  provider = "gemini",
  model = provider === "openrouter" ? "anthropic/claude-3.5-sonnet" : "gemini-4-hydrogen",
  mode = "lsl",
  prompt,
  fetchImpl = globalThis.fetch,
} = {}) {
  return fetchJson("./api/ai/generate-draft", {
    method: "POST",
    body: {
      ...(siteSlug ? { siteSlug } : {}),
      provider,
      model,
      mode,
      prompt,
    },
    fetchImpl,
  });
}

function mimeTypeForStaticPath(relPath) {
  const lower = String(relPath || "").toLowerCase();
  if (lower.endsWith(".html")) return "text/html";
  if (lower.endsWith(".css")) return "text/css";
  if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".json")) return "application/json";
  if (lower.endsWith(".xml")) return "application/xml";
  if (lower.endsWith(".txt")) return "text/plain";
  if (lower.endsWith(".webmanifest")) return "application/manifest+json";
  return "";
}

export async function uploadSiteStaticBundle({
  slug,
  files,
  fetchImpl = globalThis.fetch,
} = {}) {
  const cleanSlug = encodeURIComponent(String(slug || "").trim().toLowerCase());
  if (!cleanSlug) {
    return { ok: false, status: 400, error: "Site slug is required." };
  }
  const entries = files instanceof Map ? Array.from(files.entries()) : Object.entries(files || {});
  const payloadFiles = {};
  for (const [rawPath, content] of entries) {
    const relPath = String(rawPath || "").replace(/^\/+/, "");
    if (!relPath || relPath.includes("..") || relPath.startsWith(".github/") || relPath.startsWith(".git/")) {
      continue;
    }
    const contentType = mimeTypeForStaticPath(relPath);
    if (!contentType) continue;
    if (content instanceof Uint8Array || ArrayBuffer.isView(content)) {
      const bytes =
        content instanceof Uint8Array
          ? content
          : new Uint8Array(content.buffer, content.byteOffset, content.byteLength);
      payloadFiles[relPath] = {
        content: bytesToBase64(bytes),
        contentType,
        encoding: "base64",
      };
    } else {
      payloadFiles[relPath] = {
        content: String(content ?? ""),
        contentType,
        encoding: "utf8",
      };
    }
  }
  if (Object.keys(payloadFiles).length === 0) {
    return { ok: false, status: 400, error: "No uploadable static files in bundle." };
  }
  return fetchJson(`./api/sites/${cleanSlug}/static`, {
    method: "PUT",
    body: { files: payloadFiles },
    fetchImpl,
  });
}

const GH_SEGMENT_RE = /^[A-Za-z0-9._-]{1,100}$/;
const GH_BRANCH_RE = /^[A-Za-z0-9._/-]{1,80}$/;

function scrubTokenText(text, token) {
  let out = String(text ?? "");
  if (typeof token === "string" && token.trim()) {
    const trimmed = token.trim();
    out = out.split(trimmed).join("[REDACTED]");
  }
  return out.replace(/\b(?:gh[pous]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)\b/g, "[REDACTED]");
}

async function githubApiJson(url, { method = "GET", token, body = null, fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== "function") {
    return { ok: false, status: 0, json: null, error: "Fetch API unavailable." };
  }
  const headers = {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${token}`,
    "x-github-api-version": "2022-11-28",
    ...(body !== null ? { "content-type": "application/json" } : {}),
  };
  let res;
  try {
    res = await fetchImpl(url, {
      method,
      headers,
      ...(body !== null ? { body: JSON.stringify(body) } : {}),
    });
  } catch (err) {
    return {
      ok: false,
      status: 0,
      json: null,
      error: scrubTokenText(err?.message || "GitHub API request failed.", token),
    };
  }
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  const rawErr = json?.message || (res.ok ? "" : `GitHub HTTP ${res.status}`);
  return {
    ok: Boolean(res.ok),
    status: Number(res.status || 0),
    json,
    error: scrubTokenText(rawErr, token),
  };
}

export async function commitSourcePackToGithub({
  owner,
  repo,
  branch = "main",
  token,
  files,
  message = "Publish LSL source pack",
  fetchImpl = globalThis.fetch,
} = {}) {
  const cleanOwner = String(owner || "").trim();
  const cleanRepo = String(repo || "").trim();
  const cleanBranch = String(branch || "main").trim() || "main";
  const cleanToken = String(token || "").trim();

  if (!GH_SEGMENT_RE.test(cleanOwner) || cleanOwner.includes("..")) {
    return { ok: false, status: 400, error: "Invalid GitHub owner or organization name." };
  }
  if (!GH_SEGMENT_RE.test(cleanRepo) || cleanRepo.includes("..")) {
    return { ok: false, status: 400, error: "Invalid GitHub repository name." };
  }
  if (
    !GH_BRANCH_RE.test(cleanBranch) ||
    cleanBranch.includes("..") ||
    cleanBranch.startsWith("/") ||
    cleanBranch.endsWith("/")
  ) {
    return { ok: false, status: 400, error: "Invalid GitHub branch name." };
  }
  if (!cleanToken) {
    return { ok: false, status: 400, error: "In-memory GitHub personal access token is required." };
  }

  const rawEntries = files instanceof Map ? Array.from(files.entries()) : Object.entries(files || {});
  const validEntries = [];
  for (const [rawPath, rawContent] of rawEntries) {
    const relPath = String(rawPath || "").replace(/^\/+/, "");
    if (
      !relPath ||
      relPath.includes("..") ||
      relPath.includes("\\") ||
      relPath.startsWith(".git/") ||
      relPath === ".git"
    ) {
      return { ok: false, status: 400, error: `Invalid file path in Source-Pack: ${rawPath}` };
    }
    validEntries.push([relPath, rawContent]);
  }
  if (validEntries.length === 0) {
    return { ok: false, status: 400, error: "Source-Pack contains no files to commit." };
  }

  const apiBase = `https://api.github.com/repos/${encodeURIComponent(cleanOwner)}/${encodeURIComponent(cleanRepo)}`;
  const encodedRef = cleanBranch.split("/").map(encodeURIComponent).join("/");

  const refRes = await githubApiJson(`${apiBase}/git/ref/heads/${encodedRef}`, {
    method: "GET",
    token: cleanToken,
    fetchImpl,
  });

  let headSha = null;
  let baseTreeSha = null;
  if (refRes.ok && refRes.json?.object?.sha) {
    headSha = String(refRes.json.object.sha);
    const commitLookup = await githubApiJson(`${apiBase}/git/commits/${encodeURIComponent(headSha)}`, {
      method: "GET",
      token: cleanToken,
      fetchImpl,
    });
    if (commitLookup.ok && commitLookup.json?.tree?.sha) {
      baseTreeSha = String(commitLookup.json.tree.sha);
    }
  } else if (refRes.status && refRes.status !== 404 && refRes.status !== 409) {
    return { ok: false, status: refRes.status, error: refRes.error || "Could not inspect GitHub branch." };
  }

  const treeEntries = [];
  for (const [relPath, content] of validEntries) {
    const isBinary = content instanceof Uint8Array || ArrayBuffer.isView(content);
    let blobBody;
    if (isBinary) {
      const bytes =
        content instanceof Uint8Array
          ? content
          : new Uint8Array(content.buffer, content.byteOffset, content.byteLength);
      blobBody = { content: bytesToBase64(bytes), encoding: "base64" };
    } else {
      blobBody = { content: String(content ?? ""), encoding: "utf-8" };
    }
    const blobRes = await githubApiJson(`${apiBase}/git/blobs`, {
      method: "POST",
      token: cleanToken,
      body: blobBody,
      fetchImpl,
    });
    if (!blobRes.ok || !blobRes.json?.sha) {
      return {
        ok: false,
        status: blobRes.status || 502,
        error: blobRes.error || `Failed to create GitHub blob for ${relPath}.`,
      };
    }
    treeEntries.push({
      path: relPath,
      mode: "100644",
      type: "blob",
      sha: blobRes.json.sha,
    });
  }

  const treeRes = await githubApiJson(`${apiBase}/git/trees`, {
    method: "POST",
    token: cleanToken,
    body: {
      ...(baseTreeSha ? { base_tree: baseTreeSha } : {}),
      tree: treeEntries,
    },
    fetchImpl,
  });
  if (!treeRes.ok || !treeRes.json?.sha) {
    return {
      ok: false,
      status: treeRes.status || 502,
      error: treeRes.error || "Failed to create GitHub tree.",
    };
  }

  const commitRes = await githubApiJson(`${apiBase}/git/commits`, {
    method: "POST",
    token: cleanToken,
    body: {
      message: String(message || "Publish LSL source pack"),
      tree: treeRes.json.sha,
      ...(headSha ? { parents: [headSha] } : {}),
    },
    fetchImpl,
  });
  if (!commitRes.ok || !commitRes.json?.sha) {
    return {
      ok: false,
      status: commitRes.status || 502,
      error: commitRes.error || "Failed to create GitHub commit.",
    };
  }
  const newCommitSha = String(commitRes.json.sha);

  const updateRefRes = headSha
    ? await githubApiJson(`${apiBase}/git/refs/heads/${encodedRef}`, {
        method: "PATCH",
        token: cleanToken,
        body: { sha: newCommitSha, force: false },
        fetchImpl,
      })
    : await githubApiJson(`${apiBase}/git/refs`, {
        method: "POST",
        token: cleanToken,
        body: { ref: `refs/heads/${cleanBranch}`, sha: newCommitSha },
        fetchImpl,
      });
  if (!updateRefRes.ok) {
    return {
      ok: false,
      status: updateRefRes.status || 502,
      error: updateRefRes.error || "Failed to update GitHub branch ref.",
    };
  }

  let destinationUrl = `https://${cleanOwner}.github.io/${cleanRepo}`;
  const pagesCreateRes = await githubApiJson(`${apiBase}/pages`, {
    method: "POST",
    token: cleanToken,
    body: { build_type: "workflow" },
    fetchImpl,
  });
  if (pagesCreateRes.ok && typeof pagesCreateRes.json?.html_url === "string" && pagesCreateRes.json.html_url) {
    destinationUrl = pagesCreateRes.json.html_url;
  } else {
    const pagesGetRes = await githubApiJson(`${apiBase}/pages`, {
      method: "GET",
      token: cleanToken,
      fetchImpl,
    });
    if (pagesGetRes.ok && typeof pagesGetRes.json?.html_url === "string" && pagesGetRes.json.html_url) {
      destinationUrl = pagesGetRes.json.html_url;
    }
  }

  return {
    ok: true,
    status: 200,
    commitSha: newCommitSha,
    treeSha: String(treeRes.json.sha),
    destinationUrl,
    fileCount: treeEntries.length,
    branch: cleanBranch,
  };
}

export async function deploySite({
  slug,
  target,
  config = {},
  grantToken = "",
  fetchImpl = globalThis.fetch,
} = {}) {
  const cleanSlug = encodeURIComponent(String(slug || "").trim().toLowerCase());
  const cleanTarget = encodeURIComponent(String(target || "").trim().toLowerCase());
  const headers = grantToken ? { "X-LSL-StepUp": grantToken } : {};
  return fetchJson(`./api/sites/${cleanSlug}/deploy/${cleanTarget}`, {
    method: "POST",
    headers,
    body: config || {},
    fetchImpl,
  });
}

export async function listDeployments({ slug, fetchImpl = globalThis.fetch } = {}) {
  const cleanSlug = encodeURIComponent(String(slug || "").trim().toLowerCase());
  return fetchJson(`./api/sites/${cleanSlug}/deployments`, {
    method: "GET",
    fetchImpl,
  });
}

export function exportStaticArchive(bundleOptions = {}) {
  const bundle = compileStaticBundle(bundleOptions);
  const zipBytes = createStoredZipBytes(bundle.files);
  const slug = String(bundleOptions.slug || bundleOptions.worldId || "lsl-site")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "lsl-site";
  return {
    filename: `${slug}-static-bundle.zip`,
    zipBytes,
    bundle,
  };
}

export function createVaultController(options = {}) {
  const {
    dialogEl = null,
    bodyEl = null,
    statusEl = null,
    closeBtnEl = null,
    doc = typeof document !== "undefined" ? document : null,
    app = null,
    fetchImpl = typeof fetch !== "undefined" ? fetch : null,
    credentialsApi = typeof navigator !== "undefined" ? navigator.credentials : null,
    publicKeyCredential = typeof PublicKeyCredential !== "undefined" ? PublicKeyCredential : null,
  } = options;

  let keys = [];
  let masterConfigured = false;
  let busy = false;
  let initialized = false;
  let statusText = "";
  let statusOk = true;
  let pendingFocusProvider = "";

  function setStatus(msg, ok = true) {
    statusText = msg ? String(msg) : "";
    statusOk = Boolean(ok);
    if (statusEl) {
      statusEl.textContent = statusText;
      statusEl.className = statusOk ? "wizard-status-ok" : "dialog-error";
    }
  }

  async function refreshKeys() {
    const authState = app?.getAuthController?.()?.getState?.();
    if (!authState?.edgeAvailable || !authState?.authenticated) {
      keys = [];
      masterConfigured = false;
      render();
      return { ok: false, keys: [] };
    }
    const res = await listVaultKeys({ fetchImpl });
    if (res.ok && res.json) {
      masterConfigured = Boolean(res.json.masterConfigured);
      keys = Array.isArray(res.json.keys) ? res.json.keys : [];
    }
    render();
    return res;
  }

  function render() {
    if (!bodyEl || !doc) return;
    const authState = app?.getAuthController?.()?.getState?.();
    const nodes = [];

    if (!authState?.edgeAvailable) {
      const p = doc.createElement("p");
      p.className = "dialog-copy";
      p.textContent =
        "Passkey BYOK Vault requires the Cloudflare Workers Edge origin. Zero-key Static Archive export remains available in Build mode.";
      nodes.push(p);
      bodyEl.replaceChildren(...nodes);
      return;
    }

    if (!authState?.authenticated) {
      const p = doc.createElement("p");
      p.className = "dialog-copy";
      p.textContent = "Sign in with a Passkey first to bind API keys and deploy targets.";
      const signInBtn = doc.createElement("button");
      signInBtn.type = "button";
      signInBtn.className = "action-btn primary-btn";
      signInBtn.textContent = "Open Passkey Sign In";
      signInBtn.addEventListener("click", () => {
        dialogEl?.close?.("auth");
        app?.getAuthController?.()?.openDialog?.();
      });
      nodes.push(p, signInBtn);
      bodyEl.replaceChildren(...nodes);
      return;
    }

    if (!masterConfigured) {
      const warn = doc.createElement("p");
      warn.className = "dialog-error";
      warn.textContent =
        "Server BYOK_MASTER_KEY is unconfigured (503 fail-closed). Vault writes are disabled until configured.";
      nodes.push(warn);
    }

    const keyMap = new Map(keys.map((k) => [k.provider, k]));
    const listWrap = doc.createElement("div");
    listWrap.className = "vault-providers-list";

    for (const prov of VAULT_PROVIDERS) {
      const existing = keyMap.get(prov.id) || null;
      const card = doc.createElement("form");
      card.className = "vault-provider-card";
      card.dataset.provider = prov.id;
      card.dataset.vaultProvider = prov.id;

      const head = doc.createElement("div");
      head.className = "vault-provider-head";
      const h3 = doc.createElement("h3");
      h3.textContent = prov.label;
      const badge = doc.createElement("span");
      badge.className = "status-badge";
      badge.textContent = existing
        ? `Bound to passkey ${existing.keyHint || "...."} (${existing.scheme})`
        : "Not connected";
      head.append(h3, badge);

      const scopeHint = doc.createElement("p");
      scopeHint.className = "hint-text";
      scopeHint.textContent = prov.scopes;

      const keyWrap = doc.createElement("div");
      keyWrap.className = "dialog-field";
      const keyLabel = doc.createElement("label");
      keyLabel.htmlFor = `vault-key-${prov.id}`;
      keyLabel.textContent = existing ? "Replace token / API key (write-only)" : "Token / API key";
      const keyInput = doc.createElement("input");
      keyInput.id = `vault-key-${prov.id}`;
      keyInput.type = "password";
      keyInput.autocomplete = "off";
      keyInput.spellcheck = false;
      keyInput.placeholder = prov.placeholder;
      keyInput.dataset.vaultKeyInput = prov.id;
      keyWrap.append(keyLabel, keyInput);

      const metaInputs = [];
      for (const mf of prov.metaFields) {
        const mWrap = doc.createElement("div");
        mWrap.className = "dialog-field";
        const mLabel = doc.createElement("label");
        mLabel.htmlFor = `vault-meta-${prov.id}-${mf.key}`;
        mLabel.textContent = mf.label;
        const mInput = doc.createElement("input");
        mInput.id = `vault-meta-${prov.id}-${mf.key}`;
        mInput.type = "text";
        mInput.placeholder = mf.placeholder;
        mInput.value = existing?.metadata?.[mf.key] || "";
        mWrap.append(mLabel, mInput);
        metaInputs.push({ key: mf.key, input: mInput });
        card.append(mWrap);
      }

      const actions = doc.createElement("div");
      actions.className = "dialog-actions";
      const saveBtn = doc.createElement("button");
      saveBtn.type = "submit";
      saveBtn.className = "action-btn primary-btn";
      saveBtn.disabled = busy;
      saveBtn.textContent = "Touch Passkey & Encrypt";
      actions.append(saveBtn);

      if (existing) {
        const delBtn = doc.createElement("button");
        delBtn.type = "button";
        delBtn.className = "action-btn danger-btn";
        delBtn.disabled = busy;
        delBtn.textContent = "Remove";
        delBtn.addEventListener("click", async () => {
          busy = true;
          setStatus(`Verifying passkey to remove ${prov.label}...`, true);
          render();
          try {
            const step = await performStepUp({
              scope: "vault_write",
              fetchImpl,
              credentialsApi,
              publicKeyCredential,
            });
            if (!step.ok) {
              setStatus(step.error, false);
              return;
            }
            const delRes = await deleteVaultKey({
              provider: prov.id,
              grantToken: step.grantToken,
              fetchImpl,
            });
            if (!delRes.ok) {
              setStatus(delRes.error || "Failed to remove key.", false);
              return;
            }
            setStatus(`Removed ${prov.label} key.`, true);
            await refreshKeys();
          } finally {
            busy = false;
            render();
          }
        });
        actions.append(delBtn);
      }

      card.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const secretValue = consumePasswordInputValue(keyInput);
        if (!secretValue) {
          setStatus(`Enter a ${prov.label} key before encrypting.`, false);
          return;
        }
        const metadata = {};
        for (const mi of metaInputs) {
          const val = mi.input.value.trim();
          if (val) metadata[mi.key] = val;
        }
        busy = true;
        setStatus(`Waiting for passkey step-up (${prov.label})...`, true);
        render();
        try {
          const step = await performStepUp({
            scope: "vault_write",
            fetchImpl,
            credentialsApi,
            publicKeyCredential,
          });
          if (!step.ok) {
            setStatus(step.error, false);
            return;
          }
          const putRes = await saveVaultKey({
            provider: prov.id,
            apiKey: secretValue,
            metadata,
            grantToken: step.grantToken,
            prfBytes: step.prfBytes,
            fetchImpl,
          });
          if (!putRes.ok) {
            setStatus(putRes.error || "Failed to store encrypted key.", false);
            return;
          }
          setStatus(`Encrypted ${prov.label} key (${putRes.json?.key?.keyHint || "saved"}).`, true);
          await refreshKeys();
          app?.getAuthController?.()?.refreshWizardPublish?.();
        } finally {
          busy = false;
          render();
        }
      });

      const children = [head, scopeHint, keyWrap];
      for (const mi of metaInputs) {
        children.push(mi.input.parentElement);
      }
      children.push(actions);
      card.replaceChildren(...children);
      listWrap.append(card);
    }

    nodes.push(listWrap);
    bodyEl.replaceChildren(...nodes);
  }

  function wireEvents() {
    if (initialized) return;
    initialized = true;
    closeBtnEl?.addEventListener("click", () => {
      dialogEl?.close?.("close");
    });
    dialogEl?.addEventListener("close", () => {
      if ("returnValue" in dialogEl) {
        dialogEl.returnValue = "";
      }
    });
  }

  function focusPendingProvider() {
    if (!pendingFocusProvider || !bodyEl) return;
    const providerKey = pendingFocusProvider;
    pendingFocusProvider = "";
    const cards = Array.from(bodyEl.querySelectorAll?.("[data-vault-provider]") || []);
    const targetCard = cards.find(
      (el) => String(el?.dataset?.vaultProvider || "").toLowerCase() === providerKey,
    );
    if (!targetCard) return;
    targetCard.scrollIntoView?.({ block: "nearest" });
    const input = targetCard.querySelector?.("[data-vault-key-input]");
    input?.focus?.();
  }

  async function openDialog(opts = {}) {
    wireEvents();
    pendingFocusProvider = String(opts?.provider || "").trim().toLowerCase();
    setStatus("", true);
    render();
    dialogEl?.showModal?.();
    await refreshKeys();
    focusPendingProvider();
  }

  return {
    openDialog,
    refreshKeys,
    getKeys: () => [...keys],
    isMasterConfigured: () => masterConfigured,
  };
}
