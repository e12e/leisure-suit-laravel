/**
 * Native Browser WebAuthn Passkey Client, Static Sandbox Fallback,
 * and Edge Site Publishing UI (PR 26 / Wave 6 modular barrel).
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
import {
  HANDLE_RE,
  SLUG_RE,
  isLikelyInAppBrowser,
  PASSKEY_PROVIDER_HINTS,
  base64UrlToUint8Array,
  uint8ArrayToBase64Url,
  resolveAuthenticatorProviderHint,
  extractAaguidFromAuthData,
  serializeCredentialResponse,
  getClientCapabilitiesFallback,
  parseCreationOptionsFromJSONFallback,
  parseRequestOptionsFromJSONFallback,
  ensureWebAuthnSupport,
  buildFallbackNoticeChildren,
  buildPublicSiteRelativeUrl,
  formatCeremonyError,
} from "./auth/webauthn.js";
import { renderMcpTokenSlotView } from "./auth/mcp-tokens.js";
import { performStepUp } from "./auth/vault.js";
import {
  renderWizardPublishSlotView,
  publishSiteAction,
  loadPublishedSiteAction,
} from "./auth/publish.js";

export {
  HANDLE_RE,
  SLUG_RE,
  isLikelyInAppBrowser,
  PASSKEY_PROVIDER_HINTS,
  base64UrlToUint8Array,
  uint8ArrayToBase64Url,
  resolveAuthenticatorProviderHint,
  extractAaguidFromAuthData,
  serializeCredentialResponse,
  ensureWebAuthnSupport,
};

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
  let passkeyListState = [];
  let remainingRecoveryCodesCount = null;
  let lastRecoveryCodes = null;

  const publishState = {
    slug: "",
    slugDirty: false,
    lastWorldId: "",
    published: true,
    sponsorUrl: "",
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

  const dialogCloseBtn = dialogEl?.querySelector?.("#auth-close-btn") || null;
  const dialogFallbackNotice = dialogEl?.querySelector?.("#auth-fallback-notice") || null;
  const dialogForm = dialogEl?.querySelector?.("#auth-form") || null;
  const dialogHandleInput = dialogEl?.querySelector?.("#auth-handle") || null;
  const dialogDisplayNameInput = dialogEl?.querySelector?.("#auth-display-name") || null;
  const dialogSignInBtn = dialogEl?.querySelector?.("#auth-signin-btn") || null;
  const dialogRegisterBtn = dialogEl?.querySelector?.("#auth-register-btn") || null;
  const dialogStatusEl = dialogEl?.querySelector?.("#auth-dialog-status") || null;
  const dialogRecoverySection = dialogEl?.querySelector?.("#auth-recovery-section") || null;
  const dialogRecoveryHandleInput = dialogEl?.querySelector?.("#auth-recovery-handle") || null;
  const dialogRecoveryCodeInput = dialogEl?.querySelector?.("#auth-recovery-code") || null;
  const dialogRecoverySubmitBtn = dialogEl?.querySelector?.("#auth-recovery-submit-btn") || null;
  const dialogAccountPanel = dialogEl?.querySelector?.("#auth-account-panel") || null;
  const dialogAccountSummary = dialogEl?.querySelector?.("#auth-account-summary") || null;
  const dialogRecoveryCodesBox = dialogEl?.querySelector?.("#auth-recovery-codes-box") || null;
  const dialogRecoveryCodesList = dialogEl?.querySelector?.("#auth-recovery-codes-list") || null;
  const dialogCopyCodesBtn = dialogEl?.querySelector?.("#auth-copy-codes-btn") || null;
  const dialogPasskeyList = dialogEl?.querySelector?.("#auth-passkey-list") || null;
  const dialogAddPasskeyBtn = dialogEl?.querySelector?.("#auth-add-passkey-btn") || null;
  const dialogRegenCodesBtn = dialogEl?.querySelector?.("#auth-regen-codes-btn") || null;
  const dialogLogoutAllBtn = dialogEl?.querySelector?.("#auth-logout-all-btn") || null;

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

      const accountBtn = doc.createElement("button");
      accountBtn.type = "button";
      accountBtn.id = "auth-account-btn";
      accountBtn.className = "action-btn";
      accountBtn.textContent = "Account";
      accountBtn.addEventListener("click", () => {
        openDialog();
      });
      nodes.push(accountBtn);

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

    const showAccount = Boolean(edgeAvailable && authenticated && user);
    if (dialogForm) {
      dialogForm.hidden = showAccount;
    }
    if (dialogRecoverySection) {
      dialogRecoverySection.hidden = !edgeAvailable || showAccount;
    }
    if (dialogAccountPanel) {
      dialogAccountPanel.hidden = !showAccount;
    }
    if (showAccount && dialogAccountSummary) {
      const roleLabel = user.role || "user";
      const codesNote =
        remainingRecoveryCodesCount === null
          ? ""
          : ` | Recovery codes remaining: ${remainingRecoveryCodesCount}`;
      dialogAccountSummary.textContent = `Signed in as @${user.handle} (${roleLabel})${codesNote}.`;
    }
    if (dialogRecoveryCodesBox && dialogRecoveryCodesList) {
      if (showAccount && Array.isArray(lastRecoveryCodes) && lastRecoveryCodes.length > 0) {
        dialogRecoveryCodesBox.hidden = false;
        dialogRecoveryCodesList.textContent = lastRecoveryCodes.join("\n");
      } else {
        dialogRecoveryCodesBox.hidden = true;
        dialogRecoveryCodesList.textContent = "";
      }
    }
    renderPasskeyList();
  }

  function renderPasskeyList() {
    if (!dialogPasskeyList || !doc) {
      return;
    }
    if (!edgeAvailable || !authenticated || !user) {
      dialogPasskeyList.replaceChildren();
      return;
    }
    if (!Array.isArray(passkeyListState) || passkeyListState.length === 0) {
      const emptyEl = doc.createElement("p");
      emptyEl.className = "dialog-copy";
      emptyEl.textContent = "No registered passkeys found. Add a backup passkey below.";
      dialogPasskeyList.replaceChildren(emptyEl);
      return;
    }
    const items = [];
    for (const pk of passkeyListState) {
      const row = doc.createElement("div");
      row.className = "auth-passkey-item";

      const meta = doc.createElement("div");
      meta.className = "auth-passkey-meta";
      const title = doc.createElement("strong");
      const hint = resolveAuthenticatorProviderHint(pk.aaguid) || "Passkey";
      title.textContent = pk.label ? `${pk.label} (${hint})` : hint;
      const details = doc.createElement("span");
      const rpNote = pk.rpId ? `RP: ${pk.rpId}${pk.rpMismatch ? " (mismatch)" : ""}` : "RP: legacy";
      const secretsNote = pk.boundSecretsCount > 0 ? ` | Bound secrets: ${pk.boundSecretsCount}` : "";
      details.textContent = `${rpNote} | ${pk.deviceType}${pk.backedUp ? " (synced)" : ""}${secretsNote}`;
      meta.appendChild(title);
      meta.appendChild(details);
      row.appendChild(meta);

      const revokeBtn = doc.createElement("button");
      revokeBtn.type = "button";
      revokeBtn.className = "action-btn";
      revokeBtn.textContent = "Revoke";
      revokeBtn.disabled = passkeyListState.length <= 1;
      revokeBtn.addEventListener("click", () => {
        void revokePasskeyById(pk.id);
      });
      row.appendChild(revokeBtn);
      items.push(row);
    }
    dialogPasskeyList.replaceChildren(...items);
  }

  async function refreshPasskeys(expectedSessionGen = sessionGeneration) {
    if (!edgeAvailable || !authenticated) {
      if (expectedSessionGen === sessionGeneration) {
        passkeyListState = [];
        remainingRecoveryCodesCount = null;
      }
      return [];
    }
    const res = await fetchSameOriginJson("./api/auth/passkeys", {
      method: "GET",
      fetchImpl,
      timeoutMs: 4000,
    });
    if (expectedSessionGen !== sessionGeneration || !authenticated) {
      return passkeyListState;
    }
    if (res.ok && res.json && Array.isArray(res.json.passkeys)) {
      passkeyListState = res.json.passkeys;
      remainingRecoveryCodesCount =
        typeof res.json.remainingRecoveryCodes === "number" ? res.json.remainingRecoveryCodes : null;
      renderAuthDialog();
    }
    return passkeyListState;
  }

  async function revokePasskeyById(credentialId, confirmBound = false) {
    if (!edgeAvailable || !authenticated || !credentialId) {
      return { ok: false, status: 401 };
    }
    const stepUp = await performStepUp({
      scope: "account_security",
      fetchImpl,
      credentialsApi,
      publicKeyCredential,
    });
    if (!stepUp.ok) {
      setDialogStatus(stepUp.error || "Passkey step-up required.", false);
      return stepUp;
    }
    const qs = confirmBound ? "?confirm=true" : "";
    const res = await fetchSameOriginJson(
      `./api/auth/passkeys/${encodeURIComponent(credentialId)}${qs}`,
      {
        method: "DELETE",
        headers: stepUp.grantToken ? { "X-LSL-StepUp": stepUp.grantToken } : {},
        fetchImpl,
      },
    );
    if (!res.ok && res.json?.code === "BOUND_SECRETS_EXIST" && !confirmBound) {
      const canConfirm =
        typeof globalThis.confirm === "function"
          ? globalThis.confirm(res.json.error || "Revoke passkey and delete bound vault secrets?")
          : false;
      if (canConfirm) {
        return revokePasskeyById(credentialId, true);
      }
      setDialogStatus(res.json.error || "Passkey revocation cancelled.", false);
      return { ok: false, status: res.status };
    }
    if (!res.ok) {
      setDialogStatus(res.json?.error || "Could not revoke passkey.", false);
      return { ok: false, status: res.status };
    }
    setDialogStatus("Passkey revoked.", true);
    await refreshPasskeys(sessionGeneration);
    return { ok: true, status: 200 };
  }

  async function regenerateRecoveryCodes() {
    if (!edgeAvailable || !authenticated) {
      return { ok: false, status: 401 };
    }
    const stepUp = await performStepUp({
      scope: "account_security",
      fetchImpl,
      credentialsApi,
      publicKeyCredential,
    });
    if (!stepUp.ok) {
      setDialogStatus(stepUp.error || "Passkey step-up required.", false);
      return stepUp;
    }
    const res = await fetchSameOriginJson("./api/auth/recovery-codes/regenerate", {
      method: "POST",
      headers: stepUp.grantToken ? { "X-LSL-StepUp": stepUp.grantToken } : {},
      body: {},
      fetchImpl,
    });
    if (!res.ok || !Array.isArray(res.json?.recoveryCodes)) {
      const msg = res.json?.error || "Failed to regenerate recovery codes.";
      setDialogStatus(msg, false);
      return { ok: false, status: res.status, message: msg };
    }
    lastRecoveryCodes = res.json.recoveryCodes;
    remainingRecoveryCodesCount = res.json.recoveryCodes.length;
    setDialogStatus("Generated 8 new single-use recovery codes.", true);
    renderAuthDialog();
    return { ok: true, status: 200, recoveryCodes: res.json.recoveryCodes };
  }

  async function recoverWithCode(params = {}) {
    if (!edgeAvailable) {
      return { ok: false, status: 501 };
    }
    const handle = String(params.handle ?? dialogRecoveryHandleInput?.value ?? "").trim().toLowerCase();
    const code = String(params.code ?? dialogRecoveryCodeInput?.value ?? "").trim();
    if (!HANDLE_RE.test(handle) || !code) {
      const msg = "Enter a valid handle and recovery code.";
      setDialogStatus(msg, false);
      return { ok: false, status: 400, message: msg };
    }
    const res = await fetchSameOriginJson("./api/auth/recovery/verify", {
      method: "POST",
      body: { handle, code },
      fetchImpl,
    });
    if (dialogRecoveryCodeInput && "value" in dialogRecoveryCodeInput) {
      dialogRecoveryCodeInput.value = "";
    }
    if (!res.ok || !res.json?.recovered) {
      const msg = res.json?.error || "Invalid handle or recovery code.";
      setDialogStatus(msg, false);
      return { ok: false, status: res.status, message: msg };
    }
    abortConditionalAutofill();
    authenticated = true;
    user = res.json.user || { handle };
    lastRecoveryCodes = null;
    remainingRecoveryCodesCount =
      typeof res.json.remainingRecoveryCodes === "number" ? res.json.remainingRecoveryCodes : null;
    const postGen = ++sessionGeneration;
    await refreshSites(postGen);
    await refreshPasskeys(postGen);
    renderAll();
    await syncSessionToApp();
    setDialogStatus("Account recovered. Add a backup passkey now.", true);
    app?.announce?.(`Recovered account @${user.handle}.`);
    return { ok: true, status: 200, user, remainingRecoveryCodes: remainingRecoveryCodesCount };
  }

  async function signOutAll() {
    const signOutGen = ++sessionGeneration;
    abortConditionalAutofill();
    abortActiveCeremony();
    authenticated = false;
    user = null;
    passkeyListState = [];
    lastRecoveryCodes = null;
    remainingRecoveryCodesCount = null;
    publishState.sites = [];
    publishState.publishedUrl = "";
    publishState.statusText = "";
    await fetchSameOriginJson("./api/auth/logout-all", {
      method: "POST",
      body: {},
      fetchImpl,
    });
    if (signOutGen !== sessionGeneration) {
      return { ok: true };
    }
    renderAll();
    await syncSessionToApp();
    setDialogStatus("Signed out from all sessions.", true);
    app?.announce?.("Signed out from all Edge Passkey sessions.");
    return { ok: true };
  }

  function syncWorldContext(worldId) {
    const nextWorldId =
      (typeof worldId === "string" && worldId.trim()) ||
      currentWizardCtx?.worldId ||
      app?.getWorldId?.() ||
      app?.getWorlds?.()?.[0]?.id ||
      "custom";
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

  function renderMcpTokenSlot() {
    renderMcpTokenSlotView({
      mcpSlot: currentWizardCtx?.mcpSlot || null,
      doc,
      edgeAvailable,
      authenticated,
      user,
      mcpState,
      publishState,
      fetchImpl,
      fetchSameOriginJson,
      rerender: renderMcpTokenSlot,
    });
  }

  function getSessionState() {
    return {
      edgeAvailable,
      authenticated,
      user,
      sessionGeneration,
    };
  }

  function buildPublishActionContext() {
    return {
      currentWizardSlot,
      doc,
      edgeAvailable,
      configuredEdgeUrl,
      fallbackReason,
      authenticated,
      user,
      currentWizardCtx,
      app,
      publishState,
      fetchImpl,
      fetchSameOriginJson,
      openDialog,
      syncWorldContext,
      renderAuthSlot,
      renderWizardPublishSlot,
      renderMcpTokenSlot,
      renderAll,
      publishCurrentSite,
      loadPublishedSite,
      getSessionState,
      nextLoadGeneration: () => {
        loadGeneration += 1;
        return loadGeneration;
      },
      getLoadGeneration: () => loadGeneration,
    };
  }

  function renderWizardPublishSlot() {
    renderWizardPublishSlotView(buildPublishActionContext());
  }

  function renderAll() {
    renderAuthSlot();
    renderAuthDialog();
    renderWizardPublishSlot();
  }

  async function syncSessionToApp() {
    if (typeof app?.syncSessionFlags === "function") {
      try {
        await app.syncSessionFlags({
          authenticated: Boolean(authenticated),
          userId: user?.id || null,
          handle: user?.handle || null,
          role: user?.role || null,
        });
      } catch {
        // Non-fatal if transport is not initialized yet.
      }
    }
    if (authenticated && typeof app?.getSyncController === "function") {
      void app.getSyncController()?.flushOutbox?.();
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
        setDialogStatus(formatCeremonyError("sign-in", err, inAppBrowser), false);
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
        setDialogStatus(formatCeremonyError("registration", err, inAppBrowser), false);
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
        const recCodes = Array.isArray(verifyRes.json.recoveryCodes)
          ? verifyRes.json.recoveryCodes
          : null;
        if (recCodes) {
          lastRecoveryCodes = recCodes;
          remainingRecoveryCodesCount = recCodes.length;
        }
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
        if (recCodes && dialogRecoveryCodesBox && dialogAccountPanel) {
          void refreshPasskeys(postAuthGen);
        } else {
          dialogEl?.close?.("registered");
        }
        app?.announce?.(msg);
        return {
          ok: true,
          status: 200,
          user,
          aaguid,
          providerHint,
          ...(recCodes ? { recoveryCodes: recCodes } : {}),
        };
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
    passkeyListState = [];
    lastRecoveryCodes = null;
    remainingRecoveryCodesCount = null;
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
    return publishSiteAction(buildPublishActionContext());
  }

  async function loadPublishedSite(slug) {
    return loadPublishedSiteAction(buildPublishActionContext(), slug);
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
        if (st.edgeAvailable && st.authenticated) {
          void refreshPasskeys(sessionGeneration);
        } else if (st.edgeAvailable && !st.authenticated && st.capabilities.conditionalGet && !autofillAbortController && activeCeremonyCount === 0) {
          void initializeConditionalAutofill();
        }
      });
      return;
    }
    if (edgeAvailable && authenticated) {
      void refreshPasskeys(sessionGeneration);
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
      lastRecoveryCodes = null;
      dialogEl.close?.("cancel");
    });
    dialogEl.addEventListener("close", () => {
      abortConditionalAutofill();
      abortActiveCeremony();
      lastRecoveryCodes = null;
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
    dialogRecoverySubmitBtn?.addEventListener("click", () => {
      void recoverWithCode();
    });
    dialogAddPasskeyBtn?.addEventListener("click", () => {
      if (user?.handle) {
        void registerPasskey({
          handle: user.handle,
          displayName: user.displayName || user.handle,
        }).then((res) => {
          if (res?.ok) {
            void refreshPasskeys(sessionGeneration);
          }
        });
      }
    });
    dialogRegenCodesBtn?.addEventListener("click", () => {
      void regenerateRecoveryCodes();
    });
    dialogLogoutAllBtn?.addEventListener("click", () => {
      void signOutAll();
    });
    dialogCopyCodesBtn?.addEventListener("click", () => {
      if (Array.isArray(lastRecoveryCodes) && lastRecoveryCodes.length > 0) {
        const text = lastRecoveryCodes.join("\n");
        const clip = typeof navigator !== "undefined" ? navigator.clipboard : null;
        if (clip && typeof clip.writeText === "function") {
          void clip.writeText(text).then(
            () => setDialogStatus("Recovery codes copied to clipboard.", true),
            () => setDialogStatus("Select and copy the recovery codes above manually.", false),
          );
        } else {
          setDialogStatus("Select and copy the recovery codes above manually.", false);
        }
      }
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
    recoverWithCode,
    regenerateRecoveryCodes,
    refreshPasskeys,
    signOut,
    signOutAll,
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

  return createAuthController({
    ...options,
    app,
    doc,
    slotEl,
    dialogEl,
  });
}
