/**
 * Native Browser WebAuthn Passkey Client, Static Sandbox Fallback,
 * and Edge Site Publishing UI (PR 26).
 *
 * Uses native PublicKeyCredential APIs directly with a self-contained
 * offline polyfill/shim (`ensureWebAuthnSupport`), server-provided `rpId`,
 * Conditional UI `AbortController` coordination, segregated verification
 * error handling with feature-detected `signalUnknownCredential()`, and
 * relative `./api/...` / `./u/...` endpoints.
 */

import {
  sanitizeEdgeUrl,
  getConfiguredEdgeUrl,
  isStaticSandboxOrigin,
  fetchSameOriginJson,
} from "./transport.js";

export const HANDLE_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,48}$/;

const IN_APP_BROWSER_RE =
  /(?:\bwv\)|FBAN|FBAV|Instagram|Line\/|Discord|MicroMessenger|Telegram)/i;

/**
 * Detect embedded mobile WebViews / in-app browsers that commonly restrict WebAuthn or microphone APIs.
 */
export function isLikelyInAppBrowser(
  userAgent = typeof navigator !== "undefined" ? navigator.userAgent : "",
) {
  if (typeof userAgent !== "string" || !userAgent) {
    return false;
  }
  return IN_APP_BROWSER_RE.test(userAgent);
}

/**
 * AAGUID -> provider UX hint map.
 * Used exclusively for non-authoritative display labels; never for access control.
 */
export const PASSKEY_PROVIDER_HINTS = Object.freeze({
  "00000000-0000-0000-0000-000000000000": "Platform Passkey",
  "fbfc3007-154e-4ecc-8c0b-6e02055707bd": "iCloud Keychain",
  "dd4ec289-e01d-41c9-bb89-70fa845d4bf2": "iCloud Keychain (macOS)",
  "ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4": "Google Password Manager",
  "bada5566-a7aa-401f-bd96-45619a55120d": "1Password",
  "d548826e-79b4-db40-a3d8-11116f7e8349": "Bitwarden",
  "531126d6-e717-415c-9320-3d9aa6981239": "Dashlane",
  "08987058-cadc-4b81-b6e1-30de50dcbe96": "Windows Hello",
  "9ddd1817-af5a-4672-a2b9-3e3dd95000a9": "Windows Hello Hardware",
  "2fc0579f-8113-47ea-b116-bb5a8db9202a": "YubiKey 5 Series",
  "cb69481e-8ff7-4039-93ec-0a2729a154a8": "YubiKey 5 NFC",
  "ee882879-721c-4913-9775-3dfcce97072a": "YubiKey Bio",
  "adce0002-35bc-c60a-648b-0b25f1f05503": "Chrome on macOS",
});

const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const BASE64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE64URL_ALPHABET.length; i += 1) {
    table[BASE64URL_ALPHABET.charCodeAt(i)] = i;
  }
  table["+".charCodeAt(0)] = 62;
  table["/".charCodeAt(0)] = 63;
  return table;
})();

export function base64UrlToUint8Array(input) {
  if (input instanceof Uint8Array) {
    return input;
  }
  if (input instanceof ArrayBuffer) {
    return new Uint8Array(input);
  }
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  const clean = String(input || "")
    .trim()
    .replace(/=+$/g, "");
  if (!clean) {
    return new Uint8Array(0);
  }
  const outLen = Math.floor((clean.length * 3) / 4);
  const bytes = new Uint8Array(outLen);
  let outIdx = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = clean.charCodeAt(i);
    const c1 = clean.charCodeAt(i + 1);
    const c2 = i + 2 < clean.length ? clean.charCodeAt(i + 2) : -1;
    const c3 = i + 3 < clean.length ? clean.charCodeAt(i + 3) : -1;

    const v0 = c0 < 128 ? BASE64_LOOKUP[c0] : -1;
    const v1 = c1 < 128 ? BASE64_LOOKUP[c1] : -1;
    const v2 = c2 >= 0 && c2 < 128 ? BASE64_LOOKUP[c2] : 0;
    const v3 = c3 >= 0 && c3 < 128 ? BASE64_LOOKUP[c3] : 0;

    if (v0 < 0 || v1 < 0 || (c2 >= 0 && v2 < 0) || (c3 >= 0 && v3 < 0)) {
      throw new Error("Invalid Base64URL string.");
    }

    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    if (outIdx < outLen) {
      bytes[outIdx] = (triple >> 16) & 0xff;
      outIdx += 1;
    }
    if (c2 >= 0 && outIdx < outLen) {
      bytes[outIdx] = (triple >> 8) & 0xff;
      outIdx += 1;
    }
    if (c3 >= 0 && outIdx < outLen) {
      bytes[outIdx] = triple & 0xff;
      outIdx += 1;
    }
  }
  return bytes;
}

export function uint8ArrayToBase64Url(input) {
  if (!input) {
    return "";
  }
  let bytes;
  if (input instanceof Uint8Array) {
    bytes = input;
  } else if (input instanceof ArrayBuffer) {
    bytes = new Uint8Array(input);
  } else if (ArrayBuffer.isView(input)) {
    bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  } else if (typeof input === "string") {
    return input;
  } else {
    return "";
  }

  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const hasB1 = i + 1 < bytes.length;
    const hasB2 = i + 2 < bytes.length;
    const b1 = hasB1 ? bytes[i + 1] : 0;
    const b2 = hasB2 ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;

    out += BASE64URL_ALPHABET[(triple >> 18) & 0x3f];
    out += BASE64URL_ALPHABET[(triple >> 12) & 0x3f];
    if (hasB1) {
      out += BASE64URL_ALPHABET[(triple >> 6) & 0x3f];
    }
    if (hasB2) {
      out += BASE64URL_ALPHABET[triple & 0x3f];
    }
  }
  return out;
}

function normalizeAaguid(aaguid) {
  if (typeof aaguid !== "string") {
    return "";
  }
  const hex = aaguid.trim().toLowerCase().replace(/[^0-9a-f]/g, "");
  if (hex.length !== 32) {
    return "";
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function resolveAuthenticatorProviderHint(aaguid) {
  const normalized = normalizeAaguid(aaguid);
  if (!normalized) {
    return "Passkey Authenticator";
  }
  return PASSKEY_PROVIDER_HINTS[normalized] || "Passkey Authenticator";
}

export function extractAaguidFromAuthData(authData) {
  if (!authData) {
    return null;
  }
  try {
    const bytes =
      typeof authData === "string"
        ? base64UrlToUint8Array(authData)
        : authData instanceof Uint8Array
          ? authData
          : authData instanceof ArrayBuffer
            ? new Uint8Array(authData)
            : ArrayBuffer.isView(authData)
              ? new Uint8Array(authData.buffer, authData.byteOffset, authData.byteLength)
              : null;

    if (!bytes || bytes.length < 53) {
      return null;
    }
    // Byte 32 flags: bit 6 (0x40) indicates attestedCredentialData is present.
    if ((bytes[32] & 0x40) === 0) {
      return null;
    }
    let hex = "";
    for (let i = 37; i < 53; i += 1) {
      hex += bytes[i].toString(16).padStart(2, "0");
    }
    return normalizeAaguid(hex) || null;
  } catch {
    return null;
  }
}

function serializeCredentialRaw(credential) {
  if (!credential || typeof credential !== "object") {
    return null;
  }
  const resp = credential.response || {};
  const outResp = {};

  if (resp.clientDataJSON !== undefined) {
    outResp.clientDataJSON = uint8ArrayToBase64Url(resp.clientDataJSON);
  }
  if (resp.attestationObject !== undefined) {
    outResp.attestationObject = uint8ArrayToBase64Url(resp.attestationObject);
    if (typeof resp.getTransports === "function") {
      try {
        outResp.transports = resp.getTransports();
      } catch {
        // Optional helper
      }
    } else if (Array.isArray(resp.transports)) {
      outResp.transports = [...resp.transports];
    }
    if (typeof resp.getAuthenticatorData === "function") {
      try {
        const authData = resp.getAuthenticatorData();
        if (authData) {
          outResp.authenticatorData = uint8ArrayToBase64Url(authData);
        }
      } catch {
        // Optional helper
      }
    }
    if (typeof resp.getPublicKeyAlgorithm === "function") {
      try {
        outResp.publicKeyAlgorithm = resp.getPublicKeyAlgorithm();
      } catch {
        // Optional helper
      }
    }
  } else {
    if (resp.authenticatorData !== undefined) {
      outResp.authenticatorData = uint8ArrayToBase64Url(resp.authenticatorData);
    }
    if (resp.signature !== undefined) {
      outResp.signature = uint8ArrayToBase64Url(resp.signature);
    }
    if (resp.userHandle !== undefined) {
      outResp.userHandle = resp.userHandle ? uint8ArrayToBase64Url(resp.userHandle) : null;
    }
  }

  let clientExtensionResults = {};
  if (typeof credential.getClientExtensionResults === "function") {
    try {
      clientExtensionResults = credential.getClientExtensionResults() || {};
    } catch {
      clientExtensionResults = {};
    }
  } else if (credential.clientExtensionResults && typeof credential.clientExtensionResults === "object") {
    clientExtensionResults = credential.clientExtensionResults;
  }

  const rawIdEncoded = credential.rawId !== undefined ? uint8ArrayToBase64Url(credential.rawId) : "";
  const id = typeof credential.id === "string" && credential.id ? credential.id : rawIdEncoded;

  return {
    id,
    rawId: rawIdEncoded || id,
    type: credential.type || "public-key",
    ...(credential.authenticatorAttachment
      ? { authenticatorAttachment: credential.authenticatorAttachment }
      : {}),
    response: outResp,
    clientExtensionResults,
  };
}

export function serializeCredentialResponse(credential) {
  if (!credential || typeof credential !== "object") {
    return null;
  }
  if (typeof credential.toJSON === "function" && !credential.toJSON.__lslShim) {
    return credential.toJSON();
  }
  return serializeCredentialRaw(credential);
}

function decodeDescriptorList(list) {
  if (!Array.isArray(list)) {
    return [];
  }
  return list.map((item) => ({
    ...item,
    id: base64UrlToUint8Array(item.id),
  }));
}

async function getClientCapabilitiesFallback(pkc) {
  let conditionalGet = false;
  let userVerifyingPlatformAuthenticator = false;
  if (typeof pkc?.isConditionalMediationAvailable === "function") {
    try {
      conditionalGet = Boolean(await pkc.isConditionalMediationAvailable());
    } catch {
      conditionalGet = false;
    }
  }
  if (typeof pkc?.isUserVerifyingPlatformAuthenticatorAvailable === "function") {
    try {
      userVerifyingPlatformAuthenticator = Boolean(
        await pkc.isUserVerifyingPlatformAuthenticatorAvailable(),
      );
    } catch {
      userVerifyingPlatformAuthenticator = false;
    }
  }
  return {
    conditionalGet,
    userVerifyingPlatformAuthenticator,
    passkeyPlatformAuthenticator: userVerifyingPlatformAuthenticator,
  };
}

function parseCreationOptionsFromJSONFallback(json) {
  const src = json && typeof json === "object" ? json : {};
  return {
    ...src,
    challenge: base64UrlToUint8Array(src.challenge),
    user: src.user
      ? {
          ...src.user,
          id: base64UrlToUint8Array(src.user.id),
        }
      : undefined,
    ...(Array.isArray(src.excludeCredentials)
      ? { excludeCredentials: decodeDescriptorList(src.excludeCredentials) }
      : {}),
  };
}

function parseRequestOptionsFromJSONFallback(json) {
  const src = json && typeof json === "object" ? json : {};
  return {
    ...src,
    challenge: base64UrlToUint8Array(src.challenge),
    ...(Array.isArray(src.allowCredentials)
      ? { allowCredentials: decodeDescriptorList(src.allowCredentials) }
      : {}),
  };
}

function tryInstallMethod(target, prop, fn) {
  if (!target || typeof target[prop] === "function") {
    return false;
  }
  const desc = Object.getOwnPropertyDescriptor(target, prop);
  if (desc && (desc.writable === false || desc.configurable === false)) {
    return false;
  }
  if (!desc && !Object.isExtensible(target)) {
    return false;
  }
  try {
    target[prop] = fn;
    return typeof target[prop] === "function";
  } catch {
    return false;
  }
}

/**
 * Installs self-contained offline shims for Baseline 2025 WebAuthn Level 3
 * methods (`getClientCapabilities`, `parseCreationOptionsFromJSON`,
 * `parseRequestOptionsFromJSON`, and `prototype.toJSON`) when missing on `pkc`
 * and `pkc` is extensible. Safe on frozen/read-only `PublicKeyCredential`.
 */
export function ensureWebAuthnSupport(pkc = globalThis.PublicKeyCredential) {
  if (!pkc || (typeof pkc !== "object" && typeof pkc !== "function")) {
    return {
      supported: false,
      polyfilled: false,
      hasSignalUnknownCredential: false,
    };
  }

  let polyfilled = false;

  if (tryInstallMethod(pkc, "getClientCapabilities", () => getClientCapabilitiesFallback(pkc))) {
    polyfilled = true;
  }

  if (tryInstallMethod(pkc, "parseCreationOptionsFromJSON", parseCreationOptionsFromJSONFallback)) {
    polyfilled = true;
  }

  if (tryInstallMethod(pkc, "parseRequestOptionsFromJSON", parseRequestOptionsFromJSONFallback)) {
    polyfilled = true;
  }

  if (pkc.prototype) {
    const toJsonShim = function toJSON() {
      return serializeCredentialRaw(this);
    };
    toJsonShim.__lslShim = true;
    if (tryInstallMethod(pkc.prototype, "toJSON", toJsonShim)) {
      polyfilled = true;
    }
  }

  return {
    supported: true,
    polyfilled,
    hasSignalUnknownCredential: typeof pkc.signalUnknownCredential === "function",
  };
}

function buildFallbackNoticeChildren(doc, edgeUrl, reason, onRetry = null) {
  const parts = [];
  const lead = doc.createElement("span");
  lead.textContent =
    reason === "github-pages" || reason === "file-protocol"
      ? "Passkey Edge Auth is disabled in this static sandbox. Hosting with passkeys and published /u/<handle>/<slug> sites runs on the Cloudflare Workers + D1 Edge deployment."
      : "Passkey Edge Auth is unavailable on this origin (requires the Cloudflare Workers + D1 Edge deployment in adapters/edge/cloudflare/).";
  parts.push(lead);

  if (edgeUrl) {
    const spacer = doc.createElement("span");
    spacer.textContent = " ";
    const link = doc.createElement("a");
    link.href = edgeUrl;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.className = "action-btn primary-btn auth-edge-link";
    link.textContent = "Open Edge Passkey App";
    parts.push(spacer, link);
  }

  if (reason !== "github-pages" && reason !== "file-protocol" && typeof onRetry === "function") {
    const retrySpacer = doc.createElement("span");
    retrySpacer.textContent = " ";
    const retryBtn = doc.createElement("button");
    retryBtn.type = "button";
    retryBtn.id = "auth-retry-btn";
    retryBtn.className = "action-btn auth-retry-btn";
    retryBtn.textContent = "Retry Edge Connection";
    retryBtn.addEventListener("click", () => {
      onRetry();
    });
    parts.push(retrySpacer, retryBtn);
  }
  return parts;
}

export function createAuthController(options = {}) {
  const {
    slotEl = null,
    dialogEl = null,
    doc = typeof document !== "undefined" ? document : null,
    app = null,
    fetchImpl = typeof fetch !== "undefined" ? fetch : null,
    publicKeyCredential = typeof PublicKeyCredential !== "undefined"
      ? PublicKeyCredential
      : null,
    credentialsApi = typeof navigator !== "undefined" ? navigator.credentials : null,
    locationObj = typeof window !== "undefined" ? window.location : globalThis.location ?? null,
    abortControllerCtor = typeof AbortController !== "undefined" ? AbortController : null,
    userAgent = typeof navigator !== "undefined" ? navigator.userAgent || "" : "",
    edgeUrl: explicitEdgeUrl = "",
    forceProbe = false,
  } = options;

  const inAppBrowser = isLikelyInAppBrowser(userAgent);

  const configuredEdgeUrl =
    typeof explicitEdgeUrl === "string" && explicitEdgeUrl.trim()
      ? sanitizeEdgeUrl(explicitEdgeUrl)
      : getConfiguredEdgeUrl(doc);

  let initialized = false;
  let edgeAvailable = false;
  let fallbackReason = "";
  let authenticated = false;
  let user = null;
  let sessionGeneration = 0;
  let conditionalEpoch = 0;
  let ceremonyToken = 0;
  let loadGeneration = 0;
  let activeCeremonyCount = 0;
  let capabilities = {
    available: false,
    conditionalGet: false,
    passkeyPlatformAuthenticator: false,
  };
  let autofillAbortController = null;
  let autofillPendingPromise = null;
  let activeCeremonyController = null;
  let currentWizardSlot = null;
  let currentWizardCtx = {};

  const publishState = {
    slug: "",
    slugDirty: false,
    lastWorldId: "",
    published: true,
    sites: [],
    statusText: "",
    statusOk: true,
    publishedUrl: "",
    busy: false,
  };

  const mcpState = {
    tokens: [],
    lastPlaintextToken: "",
    statusText: "",
    busy: false,
  };

  // Resolve dialog child controls once (works in both browser DOM and MockElement).
  const dialogCloseBtn = dialogEl?.querySelector?.("#auth-close-btn") || null;
  const dialogFallbackNotice = dialogEl?.querySelector?.("#auth-fallback-notice") || null;
  const dialogForm = dialogEl?.querySelector?.("#auth-form") || null;
  const dialogHandleInput = dialogEl?.querySelector?.("#auth-handle") || null;
  const dialogDisplayNameInput = dialogEl?.querySelector?.("#auth-display-name") || null;
  const dialogSignInBtn = dialogEl?.querySelector?.("#auth-signin-btn") || null;
  const dialogRegisterBtn = dialogEl?.querySelector?.("#auth-register-btn") || null;
  const dialogStatusEl = dialogEl?.querySelector?.("#auth-dialog-status") || null;

  function makeAbortController() {
    if (typeof abortControllerCtor === "function") {
      return new abortControllerCtor();
    }
    return {
      signal: { aborted: false },
      abort() {
        this.signal.aborted = true;
      },
    };
  }

  function setDialogStatus(message, ok = false) {
    if (!dialogStatusEl) {
      return;
    }
    dialogStatusEl.textContent = message ? String(message) : "";
    dialogStatusEl.className = ok ? "auth-status-ok" : "dialog-error";
  }

  function abortConditionalAutofill() {
    conditionalEpoch += 1;
    if (autofillAbortController) {
      try {
        autofillAbortController.abort();
      } catch {
        // Ignore abort errors on cleanup.
      }
      autofillAbortController = null;
    }
  }

  async function waitForConditionalAbort(timeoutMs = 120) {
    const pending = autofillPendingPromise;
    if (!pending) {
      return;
    }
    let timerId = null;
    try {
      await Promise.race([
        pending.catch(() => null),
        new Promise((resolve) => {
          timerId = setTimeout(resolve, timeoutMs);
        }),
      ]);
    } finally {
      if (timerId !== null) {
        clearTimeout(timerId);
      }
    }
  }

  function abortActiveCeremony() {
    ceremonyToken += 1;
    if (activeCeremonyController) {
      try {
        activeCeremonyController.abort();
      } catch {
        // Ignore abort errors on cleanup.
      }
      activeCeremonyController = null;
    }
  }

  function parseRequestOptions(json) {
    if (typeof publicKeyCredential?.parseRequestOptionsFromJSON === "function") {
      return publicKeyCredential.parseRequestOptionsFromJSON(json);
    }
    return parseRequestOptionsFromJSONFallback(json);
  }

  function parseCreationOptions(json) {
    if (typeof publicKeyCredential?.parseCreationOptionsFromJSON === "function") {
      return publicKeyCredential.parseCreationOptionsFromJSON(json);
    }
    return parseCreationOptionsFromJSONFallback(json);
  }

  async function checkCapabilities() {
    const support = ensureWebAuthnSupport(publicKeyCredential);
    if (!support.supported || !publicKeyCredential || !credentialsApi) {
      capabilities = {
        available: false,
        conditionalGet: false,
        passkeyPlatformAuthenticator: false,
      };
      return capabilities;
    }

    try {
      const caps =
        typeof publicKeyCredential.getClientCapabilities === "function"
          ? await publicKeyCredential.getClientCapabilities()
          : await getClientCapabilitiesFallback(publicKeyCredential);
      const conditionalGet = Boolean(caps?.conditionalGet);
      const passkeyPlatformAuthenticator = Boolean(
        caps?.passkeyPlatformAuthenticator ?? caps?.userVerifyingPlatformAuthenticator,
      );
      capabilities = {
        available: true,
        conditionalGet,
        passkeyPlatformAuthenticator,
      };
    } catch {
      capabilities = {
        available: true,
        conditionalGet: false,
        passkeyPlatformAuthenticator: false,
      };
    }
    return capabilities;
  }

  async function signalUnknownCredentialSafe(rpId, credentialId) {
    if (!rpId || !credentialId) {
      return false;
    }
    if (typeof publicKeyCredential?.signalUnknownCredential !== "function") {
      return false;
    }
    try {
      await publicKeyCredential.signalUnknownCredential({
        rpId,
        credentialId,
      });
      return true;
    } catch {
      return false;
    }
  }

  function buildPublicSiteRelativeUrl(handle, slug) {
    if (!handle || !slug) {
      return "";
    }
    return `./u/${encodeURIComponent(handle)}/${encodeURIComponent(slug)}`;
  }

  async function refreshSites(expectedSessionGen = sessionGeneration) {
    if (!edgeAvailable || !authenticated) {
      if (expectedSessionGen === sessionGeneration) {
        publishState.sites = [];
      }
      return [];
    }
    const res = await fetchSameOriginJson("./api/sites", {
      method: "GET",
      fetchImpl,
      timeoutMs: 4000,
    });
    if (expectedSessionGen !== sessionGeneration || !authenticated) {
      return publishState.sites;
    }
    if (res.ok && res.json && Array.isArray(res.json.sites)) {
      publishState.sites = res.json.sites;
      return publishState.sites;
    }
    return publishState.sites;
  }

  function renderAuthSlot() {
    if (!slotEl || !doc) {
      return;
    }
    const nodes = [];

    if (!edgeAvailable) {
      const badge = doc.createElement("span");
      badge.id = "auth-sandbox-badge";
      badge.className = "status-badge auth-status-pill";
      badge.dataset.auth = "false";
      badge.textContent = "Edge Auth: Offline (Sandbox)";

      const infoBtn = doc.createElement("button");
      infoBtn.type = "button";
      infoBtn.id = "auth-open-btn";
      infoBtn.className = "action-btn";
      infoBtn.textContent = "Passkey Info";
      infoBtn.addEventListener("click", () => {
        openDialog();
      });

      nodes.push(badge, infoBtn);
      slotEl.replaceChildren(...nodes);
      return;
    }

    if (authenticated && user) {
      const userBadge = doc.createElement("span");
      userBadge.id = "auth-user-badge";
      userBadge.className = "status-badge auth-status-pill";
      userBadge.dataset.auth = "true";
      userBadge.textContent = `@${user.handle}`;
      nodes.push(userBadge);

      if (publishState.publishedUrl) {
        const pubLink = doc.createElement("a");
        pubLink.id = "auth-published-link";
        pubLink.className = "auth-published-link";
        pubLink.href = publishState.publishedUrl;
        pubLink.target = "_blank";
        pubLink.rel = "noopener noreferrer";
        pubLink.textContent = `Published: ${publishState.publishedUrl.replace(/^\./, "")}`;
        nodes.push(pubLink);
      }

      const signOutBtn = doc.createElement("button");
      signOutBtn.type = "button";
      signOutBtn.id = "auth-signout-btn";
      signOutBtn.className = "action-btn";
      signOutBtn.textContent = "Sign Out";
      signOutBtn.addEventListener("click", () => {
        signOut();
      });
      nodes.push(signOutBtn);
      slotEl.replaceChildren(...nodes);
      return;
    }

    const openBtn = doc.createElement("button");
    openBtn.type = "button";
    openBtn.id = "auth-open-btn";
    openBtn.className = "action-btn";
    openBtn.textContent = "Passkey Sign In";
    openBtn.addEventListener("click", () => {
      openDialog();
    });
    nodes.push(openBtn);
    slotEl.replaceChildren(...nodes);
  }

  function renderAuthDialog() {
    if (!dialogEl || !doc) {
      return;
    }
    const webAuthnReady = Boolean(publicKeyCredential && credentialsApi?.create && credentialsApi?.get);
    const controlsDisabled = !edgeAvailable || !webAuthnReady;

    if (dialogFallbackNotice) {
      if (!edgeAvailable) {
        dialogFallbackNotice.hidden = false;
        dialogFallbackNotice.replaceChildren(
          ...buildFallbackNoticeChildren(doc, configuredEdgeUrl, fallbackReason, () => {
            setDialogStatus("Retrying Edge Passkey connection...", true);
            void probeSession().then((st) => {
              if (st.edgeAvailable) {
                setDialogStatus("Connected to Edge Passkey server.", true);
                if (!st.authenticated && st.capabilities.conditionalGet) {
                  void initializeConditionalAutofill();
                }
              } else {
                setDialogStatus("Edge server is still unreachable from this origin.", false);
              }
            });
          }),
        );
      } else if (!webAuthnReady) {
        dialogFallbackNotice.hidden = false;
        dialogFallbackNotice.textContent =
          "WebAuthn Passkeys are not supported in this browser or non-secure context (requires HTTPS or localhost).";
      } else if (inAppBrowser) {
        dialogFallbackNotice.hidden = false;
        dialogFallbackNotice.textContent =
          "Embedded in-app browsers often block Passkeys. If sign-in or registration fails, open this page in Chrome or Safari.";
      } else {
        dialogFallbackNotice.hidden = true;
        dialogFallbackNotice.replaceChildren();
      }
    }

    if (dialogSignInBtn) {
      dialogSignInBtn.disabled = controlsDisabled;
    }
    if (dialogRegisterBtn) {
      dialogRegisterBtn.disabled = controlsDisabled;
    }
    if (dialogHandleInput) {
      dialogHandleInput.disabled = !edgeAvailable;
    }
    if (dialogDisplayNameInput) {
      dialogDisplayNameInput.disabled = !edgeAvailable;
    }
  }

  function syncWorldContext(worldId) {
    const nextWorldId =
      (typeof worldId === "string" && worldId.trim()) ||
      currentWizardCtx?.worldId ||
      app?.getWorldId?.() ||
      "leftys-bar";
    let changed = false;
    if (!publishState.slugDirty) {
      if (publishState.lastWorldId && publishState.lastWorldId !== nextWorldId) {
        publishState.publishedUrl = "";
        publishState.statusText = "";
        changed = true;
      }
      publishState.slug = nextWorldId;
    }
    publishState.lastWorldId = nextWorldId;
    if (currentWizardCtx && typeof currentWizardCtx === "object") {
      currentWizardCtx.worldId = nextWorldId;
    }
    return { nextWorldId, changed };
  }

  function onWorldChange(worldId) {
    const { changed } = syncWorldContext(worldId);
    if (changed) {
      renderAuthSlot();
      renderWizardPublishSlot();
    }
  }

  function renderWizardPublishSlot() {
    if (!currentWizardSlot || !doc) {
      return;
    }

    if (!edgeAvailable) {
      const notice = doc.createElement("div");
      notice.id = "wizard-publish-fallback";
      notice.className = "auth-notice wizard-publish-notice";
      notice.append(...buildFallbackNoticeChildren(doc, configuredEdgeUrl, fallbackReason));
      currentWizardSlot.replaceChildren(notice);
      return;
    }

    if (!authenticated || !user) {
      const wrap = doc.createElement("div");
      wrap.className = "wizard-publish-unauth";

      const btn = doc.createElement("button");
      btn.type = "button";
      btn.id = "wizard-publish-signin-btn";
      btn.className = "action-btn";
      btn.textContent = "Sign in with Passkey to Publish";
      btn.addEventListener("click", () => {
        openDialog();
      });
      wrap.append(btn);
      currentWizardSlot.replaceChildren(wrap);
      return;
    }

    const activeWorldId =
      currentWizardCtx?.worldId || app?.getWorldId?.() || "leftys-bar";
    const { changed } = syncWorldContext(activeWorldId);
    if (changed) {
      renderAuthSlot();
    }

    const form = doc.createElement("form");
    form.id = "wizard-publish-form";
    form.className = "wizard-publish-form";

    const slugWrap = doc.createElement("div");
    slugWrap.className = "wizard-publish-field";
    const slugLabel = doc.createElement("label");
    slugLabel.htmlFor = "wizard-publish-slug";
    slugLabel.textContent = "Publish slug";
    const slugInput = doc.createElement("input");
    slugInput.id = "wizard-publish-slug";
    slugInput.name = "slug";
    slugInput.type = "text";
    slugInput.value = publishState.slug;
    slugInput.placeholder = activeWorldId;
    slugInput.maxLength = 49;
    slugInput.addEventListener("input", () => {
      publishState.slug = slugInput.value;
      publishState.slugDirty = true;
    });
    slugWrap.append(slugLabel, slugInput);
    form.append(slugWrap);

    const pubWrap = doc.createElement("div");
    pubWrap.className = "field-checkbox";
    const pubCheck = doc.createElement("input");
    pubCheck.id = "wizard-publish-public";
    pubCheck.type = "checkbox";
    pubCheck.checked = Boolean(publishState.published);
    pubCheck.addEventListener("change", () => {
      publishState.published = Boolean(pubCheck.checked);
    });
    const pubLabel = doc.createElement("label");
    pubLabel.htmlFor = "wizard-publish-public";
    pubLabel.textContent = "Published";
    pubWrap.append(pubCheck, pubLabel);
    form.append(pubWrap);

    const isExisting = publishState.sites.some(
      (s) => s.slug === publishState.slug.trim().toLowerCase(),
    );
    const submitBtn = doc.createElement("button");
    submitBtn.type = "submit";
    submitBtn.id = "wizard-publish-btn";
    submitBtn.className = "action-btn primary-btn";
    submitBtn.disabled = publishState.busy;
    submitBtn.textContent = publishState.busy
      ? "Publishing..."
      : isExisting
        ? "Update Published Site"
        : "Publish Site";
    form.append(submitBtn);

    if (publishState.sites.length > 0) {
      const loadWrap = doc.createElement("div");
      loadWrap.className = "wizard-publish-field";
      const loadLabel = doc.createElement("label");
      loadLabel.htmlFor = "wizard-publish-existing";
      loadLabel.textContent = "Saved sites";
      const loadSelect = doc.createElement("select");
      loadSelect.id = "wizard-publish-existing";
      for (const site of publishState.sites) {
        const opt = doc.createElement("option");
        opt.value = site.slug;
        opt.textContent = `${site.slug} (${site.published ? "public" : "draft"})`;
        if (site.slug === publishState.slug.trim().toLowerCase()) {
          opt.selected = true;
        }
        loadSelect.append(opt);
      }
      const loadBtn = doc.createElement("button");
      loadBtn.type = "button";
      loadBtn.id = "wizard-publish-load-btn";
      loadBtn.className = "action-btn";
      loadBtn.textContent = "Load";
      loadBtn.addEventListener("click", () => {
        loadPublishedSite(loadSelect.value);
      });
      loadWrap.append(loadLabel, loadSelect, loadBtn);
      form.append(loadWrap);
    }

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      await publishCurrentSite();
    });

    const parts = [form];

    if (publishState.statusText) {
      const statusEl = doc.createElement("span");
      statusEl.id = "wizard-publish-status";
      statusEl.className = publishState.statusOk
        ? "wizard-publish-status wizard-status-ok"
        : "wizard-publish-status dialog-error";
      statusEl.textContent = publishState.statusText;
      parts.push(statusEl);
    }

    if (publishState.publishedUrl) {
      const link = doc.createElement("a");
      link.id = "wizard-publish-link";
      link.className = "wizard-publish-link";
      link.href = publishState.publishedUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = `Open ${publishState.publishedUrl.replace(/^\./, "")}`;
      parts.push(link);
    }

    currentWizardSlot.replaceChildren(...parts);
    renderMcpTokenSlot();
  }

  function renderMcpTokenSlot() {
    const mcpSlot = currentWizardCtx?.mcpSlot || null;
    if (!mcpSlot || !doc) {
      return;
    }
    if (!edgeAvailable || !authenticated || !user) {
      const note = doc.createElement("p");
      note.className = "hint-text";
      note.textContent = edgeAvailable
        ? "Sign in with a Passkey to create or revoke scoped MCP Bearer tokens for write access."
        : "Passkey-scoped MCP tokens are available on the Cloudflare Workers Edge deployment.";
      mcpSlot.replaceChildren(note);
      return;
    }

    const wrap = doc.createElement("div");
    wrap.className = "mcp-token-manager";

    const row = doc.createElement("div");
    row.className = "source-actions";

    const labelInput = doc.createElement("input");
    labelInput.id = "wizard-mcp-token-label";
    labelInput.type = "text";
    labelInput.placeholder = "Agent token label (e.g. Claude / Antigravity)";

    const scopeSelect = doc.createElement("select");
    scopeSelect.id = "wizard-mcp-token-scope";
    const optRw = doc.createElement("option");
    optRw.value = "read-write";
    optRw.textContent = "read-write";
    const optRead = doc.createElement("option");
    optRead.value = "read";
    optRead.textContent = "read-only";
    scopeSelect.append(optRw, optRead);

    const createBtn = doc.createElement("button");
    createBtn.type = "button";
    createBtn.id = "wizard-mcp-create-token-btn";
    createBtn.className = "action-btn primary-btn";
    createBtn.disabled = mcpState.busy;
    createBtn.textContent = mcpState.busy ? "Working..." : "Create MCP Token";
    createBtn.addEventListener("click", async () => {
      mcpState.busy = true;
      renderMcpTokenSlot();
      try {
        const res = await fetchSameOriginJson("./api/mcp/tokens", {
          method: "POST",
          body: {
            label: labelInput.value.trim() || "MCP Client Token",
            scope: scopeSelect.value,
            ...(publishState.slug.trim() ? { site_slug: publishState.slug.trim().toLowerCase() } : {}),
          },
          fetchImpl,
        });
        if (res.ok && res.json?.token) {
          mcpState.lastPlaintextToken = res.json.token;
          mcpState.statusText = "Created MCP token (copied shown below once — store it securely).";
          const listRes = await fetchSameOriginJson("./api/mcp/tokens", { method: "GET", fetchImpl });
          if (listRes.ok && Array.isArray(listRes.json?.tokens)) {
            mcpState.tokens = listRes.json.tokens;
          }
        } else {
          mcpState.statusText = res.json?.error || "Failed to create MCP token.";
        }
      } finally {
        mcpState.busy = false;
        renderMcpTokenSlot();
      }
    });

    const loadTokensBtn = doc.createElement("button");
    loadTokensBtn.type = "button";
    loadTokensBtn.id = "wizard-mcp-refresh-tokens-btn";
    loadTokensBtn.className = "action-btn";
    loadTokensBtn.textContent = "Load My Tokens";
    loadTokensBtn.addEventListener("click", async () => {
      mcpState.busy = true;
      renderMcpTokenSlot();
      try {
        const listRes = await fetchSameOriginJson("./api/mcp/tokens", { method: "GET", fetchImpl });
        if (listRes.ok && Array.isArray(listRes.json?.tokens)) {
          mcpState.tokens = listRes.json.tokens;
          mcpState.statusText = `Loaded ${mcpState.tokens.length} token(s).`;
        } else {
          mcpState.statusText = listRes.json?.error || "Could not load tokens.";
        }
      } finally {
        mcpState.busy = false;
        renderMcpTokenSlot();
      }
    });

    row.append(labelInput, scopeSelect, createBtn, loadTokensBtn);
    wrap.append(row);

    if (mcpState.lastPlaintextToken) {
      const secretBox = doc.createElement("p");
      secretBox.className = "wizard-status-ok";
      secretBox.id = "wizard-mcp-secret-preview";
      secretBox.textContent = `Token (shown once): ${mcpState.lastPlaintextToken}`;
      wrap.append(secretBox);
    }
    if (mcpState.statusText) {
      const st = doc.createElement("p");
      st.className = "hint-text";
      st.textContent = mcpState.statusText;
      wrap.append(st);
    }

    if (mcpState.tokens.length > 0) {
      const ul = doc.createElement("ul");
      ul.className = "blueprint-list";
      for (const tok of mcpState.tokens) {
        const li = doc.createElement("li");
        li.textContent = `${tok.label} [${tok.scope}]${tok.siteSlug ? ` (${tok.siteSlug})` : ""}${tok.revoked ? " [REVOKED]" : ""} `;
        if (!tok.revoked) {
          const revBtn = doc.createElement("button");
          revBtn.type = "button";
          revBtn.className = "action-btn";
          revBtn.textContent = "Revoke";
          revBtn.addEventListener("click", async () => {
            await fetchSameOriginJson(`./api/mcp/tokens/${encodeURIComponent(tok.id)}`, {
              method: "DELETE",
              fetchImpl,
            });
            const listRes = await fetchSameOriginJson("./api/mcp/tokens", { method: "GET", fetchImpl });
            if (listRes.ok && Array.isArray(listRes.json?.tokens)) {
              mcpState.tokens = listRes.json.tokens;
            }
            renderMcpTokenSlot();
          });
          li.append(revBtn);
        }
        ul.append(li);
      }
      wrap.append(ul);
    }

    mcpSlot.replaceChildren(wrap);
  }

  function renderAll() {
    renderAuthSlot();
    renderAuthDialog();
    renderWizardPublishSlot();
  }

  async function syncSessionToApp() {
    if (typeof app?.syncSessionFlags !== "function") {
      return;
    }
    try {
      await app.syncSessionFlags({
        authenticated: Boolean(authenticated),
        userId: user?.id || null,
        handle: user?.handle || null,
      });
    } catch {
      // Non-fatal if transport is not initialized yet.
    }
  }

  async function verifyLoginResponse(encoded, rpId, challengeId, ceremonyCtx = null) {
    const startSessionGen = ceremonyCtx?.startSessionGen ?? sessionGeneration;
    const expectedCeremonyToken = ceremonyCtx?.ceremonyToken ?? null;
    const controller = ceremonyCtx?.controller ?? null;
    const expectedEpoch = ceremonyCtx?.expectedEpoch ?? null;

    const isStaleOrCancelled = () =>
      Boolean(
        controller?.signal?.aborted ||
          (expectedCeremonyToken !== null && expectedCeremonyToken !== ceremonyToken) ||
          (expectedEpoch !== null && expectedEpoch !== conditionalEpoch) ||
          sessionGeneration !== startSessionGen,
      );

    try {
      const verifyRes = await fetchSameOriginJson("./api/auth/login/verify", {
        method: "POST",
        body: {
          challengeId,
          response: encoded,
        },
        fetchImpl,
        ...(controller ? { signal: controller.signal } : {}),
      });

      if (isStaleOrCancelled()) {
        return {
          ok: false,
          status: 401,
          cancelled: true,
          error: "Session changed during passkey verification.",
        };
      }

      if (!verifyRes.ok && (verifyRes.status === 404 || verifyRes.json?.code === "UNKNOWN_CREDENTIAL")) {
        await signalUnknownCredentialSafe(rpId, encoded?.id);
        if (isStaleOrCancelled()) {
          return {
            ok: false,
            status: 401,
            cancelled: true,
            error: "Session changed during passkey verification.",
          };
        }
        const msg =
          verifyRes.json?.error || "Passkey credential was not found on this server.";
        setDialogStatus(msg, false);
        return { ok: false, status: 404, unknownCredential: true, message: msg };
      }

      if (!verifyRes.ok || !verifyRes.json?.verified) {
        const msg = verifyRes.json?.error || "Passkey verification failed.";
        setDialogStatus(msg, false);
        return { ok: false, status: verifyRes.status, message: msg };
      }

      authenticated = true;
      user = verifyRes.json.user || null;
      const postAuthGen = ++sessionGeneration;
      if (!publishState.lastWorldId && app?.getWorldId) {
        publishState.lastWorldId = app.getWorldId();
      }
      abortConditionalAutofill();
      if (controller && activeCeremonyController === controller) {
        activeCeremonyController = null;
      }
      const msg = `Signed in as @${user?.handle || "user"}.`;
      setDialogStatus(msg, true);
      await refreshSites(postAuthGen);
      if (postAuthGen !== sessionGeneration || !authenticated) {
        return {
          ok: false,
          status: 401,
          cancelled: true,
          error: "Session changed during passkey verification.",
        };
      }
      renderAll();
      await syncSessionToApp();
      dialogEl?.close?.("authenticated");
      app?.announce?.(msg);
      return { ok: true, status: 200, user };
    } catch (err) {
      if (isStaleOrCancelled()) {
        return {
          ok: false,
          status: 401,
          cancelled: true,
          error: "Session changed during passkey verification.",
        };
      }
      const msg = err?.message || "Verification request failed.";
      setDialogStatus(msg, false);
      return { ok: false, status: 0, error: err, message: msg };
    }
  }

  async function initializeConditionalAutofill() {
    if (!edgeAvailable || authenticated || activeCeremonyCount > 0 || !credentialsApi?.get) {
      return false;
    }
    const myEpoch = ++conditionalEpoch;

    const caps = await checkCapabilities();
    if (
      myEpoch !== conditionalEpoch ||
      !edgeAvailable ||
      authenticated ||
      activeCeremonyCount > 0 ||
      !caps.conditionalGet
    ) {
      return false;
    }

    if (autofillAbortController) {
      try {
        autofillAbortController.abort();
      } catch {
        // Ignore abort errors on cleanup.
      }
      autofillAbortController = null;
    }
    const controller = makeAbortController();
    autofillAbortController = controller;

    const optRes = await fetchSameOriginJson("./api/auth/login/options", {
      method: "POST",
      body: {},
      fetchImpl,
      signal: controller.signal,
    });
    if (
      controller.signal.aborted ||
      myEpoch !== conditionalEpoch ||
      !edgeAvailable ||
      authenticated ||
      activeCeremonyCount > 0
    ) {
      if (autofillAbortController === controller) {
        autofillAbortController = null;
      }
      return false;
    }
    if (!optRes.ok || !optRes.json?.options) {
      if (autofillAbortController === controller) {
        autofillAbortController = null;
      }
      return false;
    }

    let publicKey;
    try {
      publicKey = parseRequestOptions(optRes.json.options);
    } catch {
      if (autofillAbortController === controller) {
        autofillAbortController = null;
      }
      return false;
    }

    if (
      controller.signal.aborted ||
      myEpoch !== conditionalEpoch ||
      !edgeAvailable ||
      authenticated ||
      activeCeremonyCount > 0
    ) {
      if (autofillAbortController === controller) {
        autofillAbortController = null;
      }
      return false;
    }

    const rpId = publicKey?.rpId || optRes.json.rpId || "";
    const challengeId = optRes.json.challengeId;

    let credPromise;
    try {
      credPromise = credentialsApi.get({
        publicKey,
        signal: controller.signal,
        mediation: "conditional",
      });
    } catch (err) {
      if (autofillAbortController === controller) {
        autofillAbortController = null;
      }
      if (err?.name === "NotAllowedError" || err?.name === "AbortError") {
        return false;
      }
      return false;
    }

    const pending = (async () => {
      let credential;
      try {
        credential = await credPromise;
      } catch (err) {
        if (autofillAbortController === controller) {
          autofillAbortController = null;
        }
        if (err?.name === "NotAllowedError" || err?.name === "AbortError") {
          return;
        }
        setDialogStatus(err?.message || "Conditional passkey sign-in failed.", false);
        return;
      } finally {
        if (autofillAbortController === controller) {
          autofillAbortController = null;
        }
      }

      if (!credential || myEpoch !== conditionalEpoch || authenticated || activeCeremonyCount > 0) {
        return;
      }
      const encoded = serializeCredentialResponse(credential);
      await verifyLoginResponse(encoded, rpId, challengeId, {
        expectedEpoch: myEpoch,
        startSessionGen: sessionGeneration,
      });
    })();

    autofillPendingPromise = pending;
    void pending.finally(() => {
      if (autofillPendingPromise === pending) {
        autofillPendingPromise = null;
      }
    });

    return true;
  }

  function formatCeremonyError(kind, err) {
    const errName = err?.name ? String(err.name) : "";
    if (errName === "InvalidStateError") {
      return "A passkey already exists on this device for this account.";
    }
    if (errName === "SecurityError") {
      return "WebAuthn RP ID or Secure Context mismatch (requires matching HTTPS origin).";
    }
    if (errName === "NotAllowedError" || errName === "AbortError") {
      if (inAppBrowser) {
        return `Passkey ${kind} cancelled or blocked (${errName}). Open this page in Chrome or Safari, or unlock device biometrics.`;
      }
      return `Passkey ${kind} cancelled.`;
    }
    if (errName === "OperationError" || errName === "NotSupportedError") {
      const hint = inAppBrowser
        ? "Open this page in Chrome or Safari."
        : "Check that device screen lock and a Passkey provider are enabled.";
      return `${errName}: ${err?.message || `Passkey ${kind} failed.`} ${hint}`;
    }
    if (errName && err?.message) {
      return `${errName}: ${err.message}`;
    }
    return err?.message || `Passkey ${kind} failed.`;
  }

  async function signInWithPasskey() {
    if (!edgeAvailable) {
      setDialogStatus("Passkey Edge Auth is disabled in this static sandbox.", false);
      return { ok: false, status: 501 };
    }

    abortConditionalAutofill();
    abortActiveCeremony();
    const myCeremonyToken = ++ceremonyToken;
    const controller = makeAbortController();
    activeCeremonyController = controller;
    activeCeremonyCount += 1;
    let rearmConditional = false;

    const isCancelled = () =>
      controller.signal.aborted || myCeremonyToken !== ceremonyToken;

    try {
      const caps = await checkCapabilities();
      if (isCancelled()) {
        return { ok: false, cancelled: true };
      }
      if (!caps.available || !credentialsApi?.get) {
        setDialogStatus("WebAuthn sign-in is not supported in this browser.", false);
        return { ok: false, status: 501 };
      }

      await waitForConditionalAbort();
      if (isCancelled()) {
        return { ok: false, cancelled: true };
      }

      const optRes = await fetchSameOriginJson("./api/auth/login/options", {
        method: "POST",
        body: {},
        fetchImpl,
        signal: controller.signal,
      });
      if (isCancelled()) {
        return { ok: false, cancelled: true };
      }
      if (!optRes.ok || !optRes.json?.options) {
        const msg = optRes.json?.error || "Could not fetch passkey login options.";
        setDialogStatus(msg, false);
        return { ok: false, status: optRes.status, message: msg };
      }

      let publicKey;
      try {
        publicKey = parseRequestOptions(optRes.json.options);
      } catch (err) {
        if (isCancelled()) {
          return { ok: false, cancelled: true };
        }
        const msg = err?.message || "Invalid passkey login options from server.";
        setDialogStatus(msg, false);
        return { ok: false, error: err, message: msg };
      }
      if (isCancelled()) {
        return { ok: false, cancelled: true };
      }

      const rpId = publicKey?.rpId || optRes.json.rpId || "";
      const challengeId = optRes.json.challengeId;

      // Ceremony try/catch: MUST NOT invoke signalUnknownCredential on WebAuthn exceptions.
      let credential;
      try {
        credential = await credentialsApi.get({
          publicKey,
          signal: controller.signal,
        });
      } catch (err) {
        if (isCancelled()) {
          return { ok: false, cancelled: true, error: err };
        }
        setDialogStatus(formatCeremonyError("sign-in", err), false);
        if (err?.name === "NotAllowedError" || err?.name === "AbortError") {
          rearmConditional = true;
          return { ok: false, cancelled: true, error: err };
        }
        return { ok: false, error: err };
      }

      if (isCancelled()) {
        return { ok: false, cancelled: true };
      }
      if (!credential) {
        setDialogStatus("No passkey credential returned.", false);
        return { ok: false };
      }

      const encoded = serializeCredentialResponse(credential);
      return await verifyLoginResponse(encoded, rpId, challengeId, {
        controller,
        ceremonyToken: myCeremonyToken,
        startSessionGen: sessionGeneration,
      });
    } finally {
      if (activeCeremonyController === controller) {
        activeCeremonyController = null;
      }
      activeCeremonyCount = Math.max(0, activeCeremonyCount - 1);
      if (
        rearmConditional &&
        myCeremonyToken === ceremonyToken &&
        activeCeremonyCount === 0 &&
        dialogEl?.open &&
        edgeAvailable &&
        !authenticated
      ) {
        void initializeConditionalAutofill();
      }
    }
  }

  async function registerPasskey(params = {}) {
    if (!edgeAvailable) {
      setDialogStatus("Passkey Edge Auth is disabled in this static sandbox.", false);
      return { ok: false, status: 501 };
    }

    const handleRaw = params.handle ?? dialogHandleInput?.value ?? "";
    const handle = String(handleRaw).trim().toLowerCase();
    const displayNameRaw = params.displayName ?? dialogDisplayNameInput?.value ?? "";
    const displayName = String(displayNameRaw).trim() || handle;

    if (!HANDLE_RE.test(handle)) {
      const msg = "Handle must be 2–32 lowercase characters (a-z, 0-9, _, -).";
      setDialogStatus(msg, false);
      return { ok: false, status: 400, message: msg };
    }

    abortConditionalAutofill();
    abortActiveCeremony();
    const myCeremonyToken = ++ceremonyToken;
    const controller = makeAbortController();
    activeCeremonyController = controller;
    activeCeremonyCount += 1;
    let rearmConditional = false;

    const isCancelled = () =>
      controller.signal.aborted || myCeremonyToken !== ceremonyToken;

    try {
      const caps = await checkCapabilities();
      if (isCancelled()) {
        return { ok: false, cancelled: true };
      }
      if (!caps.available || !credentialsApi?.create) {
        setDialogStatus("WebAuthn registration is not supported in this browser.", false);
        return { ok: false, status: 501 };
      }

      await waitForConditionalAbort();
      if (isCancelled()) {
        return { ok: false, cancelled: true };
      }

      const optRes = await fetchSameOriginJson("./api/auth/register/options", {
        method: "POST",
        body: { handle, displayName },
        fetchImpl,
        signal: controller.signal,
      });
      if (isCancelled()) {
        return { ok: false, cancelled: true };
      }
      if (!optRes.ok || !optRes.json?.options) {
        const msg = optRes.json?.error || "Could not start passkey registration.";
        setDialogStatus(msg, false);
        return { ok: false, status: optRes.status, message: msg };
      }

      let publicKey;
      try {
        publicKey = parseCreationOptions(optRes.json.options);
      } catch (err) {
        if (isCancelled()) {
          return { ok: false, cancelled: true };
        }
        const msg = err?.message || "Invalid passkey registration options from server.";
        setDialogStatus(msg, false);
        return { ok: false, error: err, message: msg };
      }
      if (isCancelled()) {
        return { ok: false, cancelled: true };
      }

      const rpId = publicKey?.rp?.id || optRes.json.rpId || "";
      const challengeId = optRes.json.challengeId;

      // Ceremony try/catch: MUST NOT call signalUnknownCredential on WebAuthn exceptions.
      let credential;
      try {
        credential = await credentialsApi.create({
          publicKey,
          signal: controller.signal,
        });
      } catch (err) {
        if (isCancelled()) {
          return { ok: false, cancelled: true, error: err };
        }
        setDialogStatus(formatCeremonyError("registration", err), false);
        if (err?.name === "NotAllowedError" || err?.name === "AbortError") {
          rearmConditional = true;
        }
        return { ok: false, error: err };
      }

      if (isCancelled()) {
        return { ok: false, cancelled: true };
      }
      if (!credential) {
        setDialogStatus("No passkey credential created.", false);
        return { ok: false };
      }

      let rawAuthData = null;
      if (typeof credential.response?.getAuthenticatorData === "function") {
        try {
          rawAuthData = credential.response.getAuthenticatorData();
        } catch {
          rawAuthData = null;
        }
      } else {
        rawAuthData = credential.response?.authenticatorData ?? null;
      }
      const aaguid = extractAaguidFromAuthData(rawAuthData);
      const providerHint = aaguid ? resolveAuthenticatorProviderHint(aaguid) : "";

      const encoded = serializeCredentialResponse(credential);
      const startSessionGen = sessionGeneration;

      // Segregated verification try/catch: signalUnknownCredential on orphaned verify failure.
      try {
        const verifyRes = await fetchSameOriginJson("./api/auth/register/verify", {
          method: "POST",
          body: { challengeId, response: encoded },
          fetchImpl,
          signal: controller.signal,
        });

        if (isCancelled() || sessionGeneration !== startSessionGen) {
          return {
            ok: false,
            status: 401,
            cancelled: true,
            error: "Session changed during passkey verification.",
          };
        }

        if (!verifyRes.ok || !verifyRes.json?.verified) {
          await signalUnknownCredentialSafe(rpId, encoded?.id);
          if (isCancelled() || sessionGeneration !== startSessionGen) {
            return {
              ok: false,
              status: 401,
              cancelled: true,
              error: "Session changed during passkey verification.",
            };
          }
          const msg = verifyRes.json?.error || "Passkey registration verification failed.";
          setDialogStatus(msg, false);
          return {
            ok: false,
            status: verifyRes.status,
            orphanedSignaled: true,
            message: msg,
          };
        }

        authenticated = true;
        user = verifyRes.json.user || { handle, displayName };
        const postAuthGen = ++sessionGeneration;
        if (!publishState.lastWorldId && app?.getWorldId) {
          publishState.lastWorldId = app.getWorldId();
        }
        if (activeCeremonyController === controller) {
          activeCeremonyController = null;
        }
        const hintSuffix = providerHint ? ` (${providerHint})` : "";
        const msg = `Registered passkey${hintSuffix} as @${user.handle}.`;
        setDialogStatus(msg, true);
        await refreshSites(postAuthGen);
        if (postAuthGen !== sessionGeneration || !authenticated) {
          return {
            ok: false,
            status: 401,
            cancelled: true,
            error: "Session changed during passkey verification.",
          };
        }
        renderAll();
        await syncSessionToApp();
        dialogEl?.close?.("registered");
        app?.announce?.(msg);
        return { ok: true, status: 200, user, aaguid, providerHint };
      } catch (err) {
        if (isCancelled() || sessionGeneration !== startSessionGen) {
          return {
            ok: false,
            status: 401,
            cancelled: true,
            error: "Session changed during passkey verification.",
          };
        }
        await signalUnknownCredentialSafe(rpId, encoded?.id);
        const msg = err?.message || "Registration verification network failure.";
        setDialogStatus(msg, false);
        return { ok: false, status: 0, error: err, orphanedSignaled: true, message: msg };
      }
    } finally {
      if (activeCeremonyController === controller) {
        activeCeremonyController = null;
      }
      activeCeremonyCount = Math.max(0, activeCeremonyCount - 1);
      if (
        rearmConditional &&
        myCeremonyToken === ceremonyToken &&
        activeCeremonyCount === 0 &&
        dialogEl?.open &&
        edgeAvailable &&
        !authenticated
      ) {
        void initializeConditionalAutofill();
      }
    }
  }

  async function signOut() {
    const signOutGen = ++sessionGeneration;
    abortConditionalAutofill();
    abortActiveCeremony();
    authenticated = false;
    user = null;
    publishState.sites = [];
    publishState.publishedUrl = "";
    publishState.statusText = "";
    await fetchSameOriginJson("./api/auth/logout", {
      method: "POST",
      body: {},
      fetchImpl,
    });
    if (signOutGen !== sessionGeneration) {
      return { ok: true };
    }
    renderAll();
    await syncSessionToApp();
    app?.announce?.("Signed out of Edge Passkey session.");
    if (edgeAvailable && !authenticated) {
      void initializeConditionalAutofill();
    }
    return { ok: true };
  }

  async function publishCurrentSite() {
    if (publishState.busy) {
      return { ok: false, status: 409, error: "Publish already in progress." };
    }
    if (!edgeAvailable || !authenticated || !user) {
      publishState.statusText = "Sign in with a passkey on the Edge Worker first.";
      publishState.statusOk = false;
      renderWizardPublishSlot();
      return { ok: false, status: 401, error: publishState.statusText };
    }

    const slug = String(publishState.slug || "").trim().toLowerCase();
    if (!SLUG_RE.test(slug)) {
      publishState.statusText = "Slug must be 2–49 lowercase letters, digits, or hyphens.";
      publishState.statusOk = false;
      renderWizardPublishSlot();
      return { ok: false, status: 400, error: publishState.statusText };
    }
    publishState.slug = slug;

    const authGen = sessionGeneration;
    const activeHandle = user?.handle;
    publishState.busy = true;
    renderWizardPublishSlot();

    try {
      const transport = app?.getTransport?.();
      let stateJson = null;
      if (transport && typeof transport.exportState === "function") {
        try {
          stateJson = await transport.exportState();
        } catch {
          stateJson = null;
        }
      }

      if (authGen !== sessionGeneration || !authenticated || !user) {
        if (!authenticated || !user) {
          publishState.publishedUrl = "";
        }
        return { ok: false, status: 401, error: "Signed out while publishing." };
      }

      if (!stateJson || typeof stateJson.currentRoom !== "string" || !stateJson.currentRoom) {
        publishState.statusText = "Publishing requires a local world snapshot with currentRoom.";
        publishState.statusOk = false;
        return { ok: false, status: 400, error: publishState.statusText };
      }

      const worldTemplate =
        (typeof stateJson.worldId === "string" && stateJson.worldId) ||
        app?.getWorldId?.() ||
        "leftys-bar";
      const lslSource =
        (typeof stateJson.lslSource === "string" && stateJson.lslSource.trim()) ||
        (typeof app?.getBlueprint?.()?.lslSource === "string" &&
          app.getBlueprint().lslSource.trim()) ||
        "";
      const title = app?.getScene?.()?.title || worldTemplate;
      const isPublished = Boolean(publishState.published);

      const sitePayload = {
        title,
        world_template: worldTemplate,
        state_json: stateJson,
        published: isPublished,
        ...(worldTemplate === "custom" && lslSource ? { lsl_source: lslSource } : {}),
      };

      const slugExists = publishState.sites.some((s) => s.slug === slug);
      let res;
      if (slugExists) {
        res = await fetchSameOriginJson(
          `./api/sites/${encodeURIComponent(slug)}/action`,
          {
            method: "PUT",
            body: sitePayload,
            fetchImpl,
          },
        );
        if (authGen !== sessionGeneration || !authenticated || !user) {
          if (!authenticated || !user) {
            publishState.publishedUrl = "";
          }
          return { ok: false, status: 401, error: "Signed out while publishing." };
        }
        if (!res.ok && res.status === 404) {
          res = await fetchSameOriginJson("./api/sites", {
            method: "POST",
            body: {
              slug,
              ...sitePayload,
            },
            fetchImpl,
          });
        }
      } else {
        res = await fetchSameOriginJson("./api/sites", {
          method: "POST",
          body: {
            slug,
            ...sitePayload,
          },
          fetchImpl,
        });
        if (authGen !== sessionGeneration || !authenticated || !user) {
          if (!authenticated || !user) {
            publishState.publishedUrl = "";
          }
          return { ok: false, status: 401, error: "Signed out while publishing." };
        }
        if (!res.ok && res.status === 409) {
          res = await fetchSameOriginJson(
            `./api/sites/${encodeURIComponent(slug)}/action`,
            {
              method: "PUT",
              body: sitePayload,
              fetchImpl,
            },
          );
        }
      }

      if (authGen !== sessionGeneration || !authenticated || !user) {
        if (!authenticated || !user) {
          publishState.publishedUrl = "";
        }
        return { ok: false, status: 401, error: "Signed out while publishing." };
      }

      if (!res.ok || !res.json?.ok) {
        publishState.statusText = res.json?.error || `Publish failed (${res.status || "network"}).`;
        publishState.statusOk = false;
        return { ok: false, status: res.status, message: publishState.statusText };
      }

      const savedSite = res.json.site || {
        slug,
        title,
        worldTemplate,
        published: isPublished,
      };
      const otherSites = publishState.sites.filter((s) => s.slug !== savedSite.slug);
      publishState.sites = [savedSite, ...otherSites];
      if (!publishState.lastWorldId) {
        publishState.lastWorldId = worldTemplate;
      }
      publishState.publishedUrl = savedSite.published
        ? buildPublicSiteRelativeUrl(activeHandle || user.handle, savedSite.slug)
        : "";
      publishState.statusOk = true;
      publishState.statusText = savedSite.published
        ? `Published to ${publishState.publishedUrl}`
        : `Saved draft "${savedSite.slug}".`;
      app?.announce?.(publishState.statusText);
      return { ok: true, status: res.status, site: savedSite, url: publishState.publishedUrl };
    } finally {
      publishState.busy = false;
      renderAll();
    }
  }

  async function loadPublishedSite(slug) {
    const clean = String(slug || "").trim().toLowerCase();
    if (!edgeAvailable || !authenticated || !user || !clean) {
      return { ok: false };
    }
    const myLoadGen = ++loadGeneration;
    const authGen = sessionGeneration;
    const expectedUserId = user?.id;
    const activeHandle = user?.handle;

    const getInvalidation = () => {
      if (
        authGen !== sessionGeneration ||
        !authenticated ||
        !user ||
        user.id !== expectedUserId
      ) {
        return { ok: false, status: 401, cancelled: true, error: "Session changed while loading site." };
      }
      if (myLoadGen !== loadGeneration) {
        return { ok: false, status: 409, cancelled: true, error: "Superseded by newer site load." };
      }
      return null;
    };

    const res = await fetchSameOriginJson(
      `./api/sites/${encodeURIComponent(clean)}`,
      { method: "GET", fetchImpl },
    );
    const afterFetchInvalid = getInvalidation();
    if (afterFetchInvalid) {
      return afterFetchInvalid;
    }
    if (!res.ok || !res.json?.site?.state) {
      publishState.statusText = res.json?.error || "Could not load saved site.";
      publishState.statusOk = false;
      renderWizardPublishSlot();
      return { ok: false, status: res.status };
    }

    const site = res.json.site;
    let importRes;
    try {
      if (typeof app?.importPublishedState === "function") {
        importRes = await app.importPublishedState(site.state);
      } else if (typeof app?.getTransport === "function") {
        importRes = await app.getTransport()?.importState?.(site.state);
      }
    } catch (err) {
      const afterImportErrInvalid = getInvalidation();
      if (afterImportErrInvalid) {
        return afterImportErrInvalid;
      }
      publishState.statusText = err?.message || "Could not import saved site.";
      publishState.statusOk = false;
      renderWizardPublishSlot();
      return { ok: false, status: 500 };
    }

    const afterImportInvalid = getInvalidation();
    if (afterImportInvalid) {
      return afterImportInvalid;
    }
    if (importRes === null || (importRes && importRes.ok === false)) {
      publishState.statusText = importRes?.messages?.[0] || "Could not import saved site.";
      publishState.statusOk = false;
      renderWizardPublishSlot();
      return { ok: false, status: importRes?.status || 400 };
    }

    publishState.slug = site.slug;
    publishState.slugDirty = true;
    publishState.published = Boolean(site.published);
    publishState.publishedUrl = site.published
      ? buildPublicSiteRelativeUrl(activeHandle || user?.handle, site.slug)
      : "";
    publishState.statusOk = true;
    publishState.statusText = `Loaded "${site.slug}".`;
    renderAll();
    return { ok: true, site };
  }

  function ensureDialogWired() {
    if (!initialized) {
      initialized = true;
      wireDialogEvents();
    }
  }

  function openDialog() {
    if (!dialogEl) {
      return;
    }
    ensureDialogWired();
    setDialogStatus("", true);
    renderAuthDialog();
    dialogEl.showModal?.();
    if (!edgeAvailable && !isStaticSandboxOrigin(locationObj)) {
      void probeSession().then((st) => {
        if (st.edgeAvailable && !st.authenticated && st.capabilities.conditionalGet && !autofillAbortController && activeCeremonyCount === 0) {
          void initializeConditionalAutofill();
        }
      });
      return;
    }
    if (edgeAvailable && !authenticated && !autofillAbortController && activeCeremonyCount === 0) {
      void initializeConditionalAutofill();
    }
  }

  function wireDialogEvents() {
    if (!dialogEl) {
      return;
    }
    dialogCloseBtn?.addEventListener("click", () => {
      abortConditionalAutofill();
      abortActiveCeremony();
      dialogEl.close?.("cancel");
    });
    dialogEl.addEventListener("close", () => {
      abortConditionalAutofill();
      abortActiveCeremony();
      if ("returnValue" in dialogEl) {
        dialogEl.returnValue = "";
      }
    });
    dialogSignInBtn?.addEventListener("click", () => {
      void signInWithPasskey();
    });
    dialogForm?.addEventListener("submit", async (event) => {
      event.preventDefault();
      await registerPasskey({
        handle: dialogHandleInput?.value,
        displayName: dialogDisplayNameInput?.value,
      });
    });
  }

  async function probeSession() {
    const myProbeGen = ++sessionGeneration;
    if (!forceProbe && isStaticSandboxOrigin(locationObj)) {
      edgeAvailable = false;
      authenticated = false;
      user = null;
      fallbackReason =
        locationObj?.protocol === "file:" ? "file-protocol" : "github-pages";
      renderAll();
      return getState();
    }

    const res = await fetchSameOriginJson("./api/auth/me", {
      method: "GET",
      fetchImpl,
      timeoutMs: 6000,
    });

    if (myProbeGen !== sessionGeneration || activeCeremonyCount > 0) {
      return getState();
    }

    if (
      res.ok &&
      res.json &&
      res.json.ok === true &&
      typeof res.json.authenticated === "boolean"
    ) {
      edgeAvailable = true;
      fallbackReason = "";
      authenticated = res.json.authenticated;
      user = res.json.user || null;
      const postProbeGen = ++sessionGeneration;
      if (!publishState.lastWorldId && app?.getWorldId) {
        publishState.lastWorldId = app.getWorldId();
      }
      if (authenticated) {
        await refreshSites(postProbeGen);
        if (postProbeGen !== sessionGeneration || !authenticated) {
          return getState();
        }
        const matchingSite = publishState.sites.find((s) => s.published);
        if (matchingSite && user?.handle) {
          publishState.publishedUrl = buildPublicSiteRelativeUrl(
            user.handle,
            matchingSite.slug,
          );
        }
      }
    } else {
      edgeAvailable = false;
      authenticated = false;
      user = null;
      sessionGeneration += 1;
      fallbackReason = res.status ? `http-${res.status}` : "network-unavailable";
    }

    renderAll();
    if (authenticated) {
      await syncSessionToApp();
    }
    return getState();
  }

  async function init() {
    ensureDialogWired();
    await checkCapabilities();
    await probeSession();
    if (edgeAvailable && !authenticated && capabilities.conditionalGet) {
      await initializeConditionalAutofill();
    }
    return getState();
  }

  function mountWizardPublish(slot, ctx = {}) {
    currentWizardSlot = slot || null;
    currentWizardCtx = ctx || {};
    renderWizardPublishSlot();
  }

  function refreshWizardPublish() {
    renderWizardPublishSlot();
  }

  function getState() {
    return {
      edgeAvailable,
      fallbackReason,
      authenticated,
      user,
      capabilities: { ...capabilities },
      edgeUrl: configuredEdgeUrl,
      publish: { ...publishState, sites: [...publishState.sites] },
    };
  }

  return {
    init,
    probeSession,
    checkCapabilities,
    initializeConditionalAutofill,
    abortConditionalAutofill,
    openDialog,
    signInWithPasskey,
    registerPasskey,
    signOut,
    publishCurrentSite,
    loadPublishedSite,
    mountWizardPublish,
    refreshWizardPublish,
    onWorldChange,
    getState,
  };
}

export function initAuthControls(app, options = {}) {
  const doc = options.doc || (typeof document !== "undefined" ? document : null);
  const slotEl =
    options.slotEl ||
    app?.getAuthSlot?.() ||
    doc?.getElementById?.("auth-slot") ||
    null;
  const dialogEl =
    options.dialogEl ||
    doc?.getElementById?.("auth-dialog") ||
    null;

  const controller = createAuthController({
    ...options,
    app,
    doc,
    slotEl,
    dialogEl,
  });
  return controller;
}
