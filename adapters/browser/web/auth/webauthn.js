/**
 * Pure WebAuthn Level 3 shims, Base64URL codecs, AAGUID provider hints,
 * ceremony error formatting, and Edge fallback UI builders.
 */

export const HANDLE_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,48}$/;

const IN_APP_BROWSER_RE =
  /(?:\bwv\)|FBAN|FBAV|Instagram|Line\/|Discord|MicroMessenger|Telegram|GSA\/|LinkedInApp|Reddit|WhatsApp|Snapchat|TikTok|Slack)/i;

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

export async function getClientCapabilitiesFallback(pkc) {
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

export function parseCreationOptionsFromJSONFallback(json) {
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

export function parseRequestOptionsFromJSONFallback(json) {
  const src = json && typeof json === "object" ? json : {};
  const next = {
    ...src,
    challenge: base64UrlToUint8Array(src.challenge),
    ...(Array.isArray(src.allowCredentials)
      ? { allowCredentials: decodeDescriptorList(src.allowCredentials) }
      : {}),
  };
  if (src.extensions && typeof src.extensions === "object") {
    const ext = { ...src.extensions };
    if (ext.prf && typeof ext.prf === "object") {
      const prf = { ...ext.prf };
      if (prf.eval && typeof prf.eval === "object") {
        prf.eval = {
          ...prf.eval,
          ...(prf.eval.first !== undefined
            ? { first: base64UrlToUint8Array(prf.eval.first) }
            : {}),
          ...(prf.eval.second !== undefined
            ? { second: base64UrlToUint8Array(prf.eval.second) }
            : {}),
        };
      }
      ext.prf = prf;
    }
    next.extensions = ext;
  }
  return next;
}

export function parseRequestOptionsWithPrf(
  json,
  pkc = typeof PublicKeyCredential !== "undefined" ? PublicKeyCredential : null,
) {
  const src = json && typeof json === "object" ? json : {};
  let parsed = null;
  if (typeof pkc?.parseRequestOptionsFromJSON === "function") {
    try {
      parsed = pkc.parseRequestOptionsFromJSON(src);
    } catch {
      parsed = null;
    }
  }
  if (!parsed || typeof parsed !== "object") {
    parsed = parseRequestOptionsFromJSONFallback(src);
  }
  if (src.extensions?.prf || parsed.extensions?.prf) {
    const fallback = parseRequestOptionsFromJSONFallback({
      challenge: src.challenge || "",
      extensions: src.extensions,
    });
    const existingExt =
      parsed.extensions && typeof parsed.extensions === "object" ? { ...parsed.extensions } : {};
    const rawPrf = existingExt.prf;
    if (!rawPrf || typeof rawPrf !== "object") {
      if (fallback.extensions?.prf) {
        existingExt.prf = fallback.extensions.prf;
      }
    } else {
      const nextPrf = { ...rawPrf };
      const evalObj =
        nextPrf.eval && typeof nextPrf.eval === "object"
          ? { ...nextPrf.eval }
          : fallback.extensions?.prf?.eval
            ? { ...fallback.extensions.prf.eval }
            : null;
      if (evalObj) {
        if (typeof evalObj.first === "string") {
          evalObj.first = base64UrlToUint8Array(evalObj.first);
        } else if (evalObj.first === undefined && fallback.extensions?.prf?.eval?.first !== undefined) {
          evalObj.first = fallback.extensions.prf.eval.first;
        }
        if (typeof evalObj.second === "string") {
          evalObj.second = base64UrlToUint8Array(evalObj.second);
        } else if (evalObj.second === undefined && fallback.extensions?.prf?.eval?.second !== undefined) {
          evalObj.second = fallback.extensions.prf.eval.second;
        }
        nextPrf.eval = evalObj;
      }
      existingExt.prf = nextPrf;
    }
    parsed = {
      ...parsed,
      extensions: existingExt,
    };
  }
  return parsed;
}

export function extractPrfBytesFromCredential(credential) {
  if (!credential || typeof credential !== "object") return null;
  let ext = null;
  if (typeof credential.getClientExtensionResults === "function") {
    try {
      ext = credential.getClientExtensionResults();
    } catch {
      ext = null;
    }
  } else if (credential.clientExtensionResults && typeof credential.clientExtensionResults === "object") {
    ext = credential.clientExtensionResults;
  }
  const first = ext?.prf?.results?.first;
  if (!first) return null;
  if (first instanceof Uint8Array) return first;
  if (first instanceof ArrayBuffer) return new Uint8Array(first);
  if (ArrayBuffer.isView(first)) {
    return new Uint8Array(first.buffer, first.byteOffset, first.byteLength);
  }
  if (typeof first === "string" && first.trim()) {
    try {
      return base64UrlToUint8Array(first);
    } catch {
      return null;
    }
  }
  return null;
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

export function buildFallbackNoticeChildren(doc, edgeUrl, reason, onRetry = null) {
  const parts = [];
  const lead = doc.createElement("span");
  lead.textContent =
    reason === "github-pages" || reason === "file-protocol"
      ? "Passkey Edge Auth is disabled in this static sandbox. Hosting with passkeys and published /u/<handle>/<slug> sites runs on the Cloudflare Workers + D1 Edge deployment."
      : reason === "network-unavailable"
        ? "Offline mode: worlds, tutorials, and voiceovers save locally in IndexedDB. Reconnect to restore your passkey session and sync queued edits."
        : "Passkey Edge Auth is unavailable on this origin (requires the Cloudflare Workers + D1 Edge deployment in adapters/edge/cloudflare/).";
  parts.push(lead);

  if (edgeUrl && reason !== "network-unavailable") {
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

export function buildPublicSiteRelativeUrl(handle, slug) {
  if (!handle || !slug) {
    return "";
  }
  return `./u/${encodeURIComponent(handle)}/${encodeURIComponent(slug)}`;
}

export function formatCeremonyError(kind, err, inAppBrowser = false) {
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
