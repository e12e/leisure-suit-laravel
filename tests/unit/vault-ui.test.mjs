import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

test("F21-T2-06: auth/vault.js exists, contains zero browser storage writes, and never persists secrets at runtime", async () => {
  const vaultPath = path.join(repoRoot, "adapters/browser/web/auth/vault.js");
  assert.equal(fs.existsSync(vaultPath), true, "Expected adapters/browser/web/auth/vault.js");
  const src = fs.readFileSync(vaultPath, "utf8");

  assert.equal(/\blocalStorage\b/.test(src), false, "vault.js must not reference localStorage");
  assert.equal(/\bsessionStorage\b/.test(src), false, "vault.js must not reference sessionStorage");
  assert.equal(/\bindexedDB\b/.test(src), false, "vault.js must not reference indexedDB");
  assert.equal(/document\.cookie\s*=/.test(src), false, "vault.js must not write document.cookie");

  assert.ok(src.includes("step-up/options"), "Expected step-up/options call");
  assert.ok(src.includes("step-up/verify"), "Expected step-up/verify call");
  assert.ok(src.includes("api/vault/keys"), "Expected api/vault/keys call");

  const mod = await import("../../adapters/browser/web/auth/vault.js");
  for (const exp of [
    "performStepUp",
    "listVaultKeys",
    "saveVaultKey",
    "deleteVaultKey",
    "generateAiImage",
    "generateAiDraft",
    "deploySite",
    "listDeployments",
    "exportStaticArchive",
    "createVaultController",
  ]) {
    assert.equal(typeof mod[exp], "function", `Expected export ${exp} in auth/vault.js`);
  }

  const secretKey = "AIza" + "SyUnitSecretVaultTest1234567890123456789";
  const storageWrites = [];
  const cookieWrites = [];
  const savedLocal = globalThis.localStorage;
  const savedSession = globalThis.sessionStorage;
  const savedIdb = globalThis.indexedDB;
  const savedDoc = globalThis.document;
  try {
    const mkStore = (name) => ({
      getItem: () => null,
      setItem: (k, v) => storageWrites.push(`${name}:${k}=${v}`),
      removeItem: () => {},
    });
    globalThis.localStorage = mkStore("local");
    globalThis.sessionStorage = mkStore("session");
    globalThis.indexedDB = {
      open: (n) => {
        storageWrites.push(`idb:${n}`);
        return {};
      },
    };
    globalThis.document = {
      set cookie(v) {
        cookieWrites.push(String(v));
      },
      get cookie() {
        return "";
      },
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
    };

    const res = await mod.saveVaultKey({
      provider: "gemini",
      apiKey: secretKey,
      grantToken: "grant-123",
      fetchImpl: async (url, init) => {
        assert.equal(url, "./api/vault/keys/gemini");
        assert.equal(init.method, "PUT");
        assert.equal(init.headers["X-LSL-StepUp"], "grant-123");
        return new Response(
          JSON.stringify({ ok: true, key: { provider: "gemini", keyHint: "....6789" } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    assert.equal(res.ok, true);
    assert.equal(storageWrites.length, 0);
    assert.equal(cookieWrites.length, 0);
  } finally {
    globalThis.localStorage = savedLocal;
    globalThis.sessionStorage = savedSession;
    globalThis.indexedDB = savedIdb;
    globalThis.document = savedDoc;
  }
});

test("auth/webauthn.js preserves extensions.prf.eval.first and auth/vault.js clears password input immediately + wraps prfWrapped", async () => {
  const webauthn = await import("../../adapters/browser/web/auth/webauthn.js");
  const vault = await import("../../adapters/browser/web/auth/vault.js");

  const saltBytes = crypto.randomBytes(32);
  const saltB64Url = webauthn.uint8ArrayToBase64Url(saltBytes);
  const challengeB64Url = webauthn.uint8ArrayToBase64Url(crypto.randomBytes(16));

  // Verify fallback parser preserves extensions.prf.eval.first as Uint8Array
  const parsedFallback = webauthn.parseRequestOptionsFromJSONFallback({
    challenge: challengeB64Url,
    userVerification: "required",
    allowCredentials: [{ id: webauthn.uint8ArrayToBase64Url(Uint8Array.from([1, 2, 3])), type: "public-key" }],
    extensions: {
      prf: {
        eval: {
          first: saltB64Url,
        },
      },
    },
  });
  assert.ok(parsedFallback.extensions?.prf?.eval?.first instanceof Uint8Array);
  assert.equal(parsedFallback.extensions.prf.eval.first.byteLength, 32);

  // Verify parseRequestOptionsWithPrf preserves prf even when native parser drops extensions
  assert.equal(typeof webauthn.parseRequestOptionsWithPrf, "function");
  const nativeDroppingPkc = {
    parseRequestOptionsFromJSON: (json) => ({
      challenge: webauthn.base64UrlToUint8Array(json.challenge),
      userVerification: json.userVerification,
    }),
  };
  const preserved = webauthn.parseRequestOptionsWithPrf(
    {
      challenge: challengeB64Url,
      userVerification: "required",
      extensions: { prf: { eval: { first: saltB64Url } } },
    },
    nativeDroppingPkc,
  );
  assert.ok(preserved.extensions?.prf?.eval?.first instanceof Uint8Array);

  // Verify performStepUp + saveVaultKey sends X-LSL-StepUp + prfWrapped when prf.results.first is returned
  const prfSecret = crypto.randomBytes(32);
  const calls = [];
  let sawClearedInputBeforeFetch = false;
  const passwordInput = { value: "ghp_" + "MySecretInputValue123456" };

  const fakeFetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, method: init.method || "GET", headers: init.headers || {}, body });
    if (url === "./api/auth/step-up/options") {
      return new Response(
        JSON.stringify({
          ok: true,
          challengeId: "ch-1",
          options: {
            challenge: challengeB64Url,
            userVerification: "required",
            extensions: { prf: { eval: { first: saltB64Url } } },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url === "./api/auth/step-up/verify") {
      return new Response(
        JSON.stringify({ ok: true, verified: true, grantToken: "stepup-tok-1", scope: "vault_write" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url === "./api/vault/keys/github_pages") {
      sawClearedInputBeforeFetch = passwordInput.value === "";
      return new Response(
        JSON.stringify({ ok: true, key: { provider: "github_pages", keyHint: "....3456" } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ ok: false }), { status: 404 });
  };

  const fakeCreds = {
    async get({ publicKey }) {
      assert.equal(publicKey.userVerification, "required");
      assert.ok(publicKey.extensions?.prf?.eval?.first instanceof Uint8Array);
      return {
        id: "cred-1",
        rawId: Uint8Array.from([1, 2, 3]),
        type: "public-key",
        response: {
          clientDataJSON: Uint8Array.from([123, 125]),
          authenticatorData: Uint8Array.from([0, 0, 0, 0]),
          signature: Uint8Array.from([1, 2]),
        },
        getClientExtensionResults() {
          return { prf: { results: { first: prfSecret.buffer } } };
        },
      };
    },
  };

  // Simulate immediate input clear + step-up + save via vault helper
  const submittedSecret = vault.consumePasswordInputValue(passwordInput);
  assert.equal(passwordInput.value, "", "Password input must be cleared synchronously");
  const stepRes = await vault.performStepUp({
    scope: "vault_write",
    fetchImpl: fakeFetch,
    credentialsApi: fakeCreds,
    publicKeyCredential: nativeDroppingPkc,
  });
  assert.equal(stepRes.ok, true);
  assert.equal(stepRes.grantToken, "stepup-tok-1");
  assert.ok(stepRes.prfBytes instanceof Uint8Array);

  const saveRes = await vault.saveVaultKey({
    provider: "github_pages",
    apiKey: submittedSecret,
    metadata: { owner: "ada", repo: "gazette" },
    grantToken: stepRes.grantToken,
    prfBytes: stepRes.prfBytes,
    fetchImpl: fakeFetch,
  });
  assert.equal(saveRes.ok, true);
  assert.equal(sawClearedInputBeforeFetch, true);

  const putCall = calls.find((c) => c.url === "./api/vault/keys/github_pages");
  assert.ok(putCall);
  assert.equal(putCall.headers["X-LSL-StepUp"], "stepup-tok-1");
  assert.equal(putCall.body.prfWrapped?.scheme, "webauthn-prf-v1");
  assert.ok(typeof putCall.body.prfWrapped?.ivB64 === "string" && putCall.body.prfWrapped.ivB64.length > 0);
  assert.ok(typeof putCall.body.prfWrapped?.ciphertextB64 === "string" && putCall.body.prfWrapped.ciphertextB64.length > 0);
});

test("index.html and wizard.js satisfy #vault-dialog, single <h1>, single aria-live=polite, and AI/Deploy UI invariants", () => {
  const indexHtml = fs.readFileSync(path.join(repoRoot, "adapters/browser/web/index.html"), "utf8");
  const wizardSrc = fs.readFileSync(path.join(repoRoot, "adapters/browser/web/modes/wizard.js"), "utf8");
  const vaultSrc = fs.readFileSync(path.join(repoRoot, "adapters/browser/web/auth/vault.js"), "utf8");
  const publishSrc = fs.readFileSync(path.join(repoRoot, "adapters/browser/web/auth/publish.js"), "utf8");

  assert.match(indexHtml, /<dialog[^>]+id="vault-dialog"/i);
  assert.match(indexHtml, /id="vault-open-btn"/i);
  assert.equal((indexHtml.match(/<h1\b/gi) || []).length, 1, "Must keep strictly one <h1>");
  assert.equal((indexHtml.match(/aria-live="polite"/gi) || []).length, 1, "Must keep strictly one aria-live=polite");

  const topHeaderMatch = indexHtml.match(/<header[^>]*class="top-header"[^>]*>([\s\S]*?)<\/header>/i);
  assert.ok(topHeaderMatch);
  assert.equal(topHeaderMatch[1].includes("vault-open-btn"), false, "#vault-open-btn must live in #utility-dialog, not .top-header");

  const combined = `${wizardSrc}\n${vaultSrc}\n${publishSrc}`;
  assert.ok(combined.includes("visualPrompt"));
  assert.ok(combined.includes("generate-image"));
  assert.ok(combined.includes("generate-draft"));
  assert.ok(combined.includes("asset:"));
  assert.equal(combined.includes("lyria-3.5"), false, "lyria-3.5 must be omitted in this wave");
});

test("WEBAUTHN-02: parseRequestOptionsWithPrf decodes string prf.eval.{first,second} when partialPkc preserves prf and falls back on throw", async () => {
  const webauthn = await import("../../adapters/browser/web/auth/webauthn.js");
  const firstBytes = crypto.randomBytes(32);
  const secondBytes = crypto.randomBytes(32);
  const firstB64Url = webauthn.uint8ArrayToBase64Url(firstBytes);
  const secondB64Url = webauthn.uint8ArrayToBase64Url(secondBytes);
  const challengeB64Url = webauthn.uint8ArrayToBase64Url(crypto.randomBytes(16));

  const opts = {
    challenge: challengeB64Url,
    userVerification: "required",
    extensions: {
      prf: {
        eval: {
          first: firstB64Url,
          second: secondB64Url,
        },
      },
    },
  };

  // Partial PKC keeps extensions.prf as raw strings instead of Uint8Array
  const partialPkc = {
    parseRequestOptionsFromJSON: (json) => ({
      challenge: webauthn.base64UrlToUint8Array(json.challenge),
      userVerification: json.userVerification,
      extensions: {
        prf: {
          eval: {
            first: json.extensions.prf.eval.first,
            second: json.extensions.prf.eval.second,
          },
        },
      },
    }),
  };

  const parsedPartial = webauthn.parseRequestOptionsWithPrf(opts, partialPkc);
  assert.ok(
    parsedPartial.extensions?.prf?.eval?.first instanceof Uint8Array,
    "Expected extensions.prf.eval.first to be decoded to Uint8Array",
  );
  assert.deepEqual(Array.from(parsedPartial.extensions.prf.eval.first), Array.from(firstBytes));
  assert.ok(
    parsedPartial.extensions?.prf?.eval?.second instanceof Uint8Array,
    "Expected extensions.prf.eval.second to be decoded to Uint8Array",
  );
  assert.deepEqual(Array.from(parsedPartial.extensions.prf.eval.second), Array.from(secondBytes));

  // Throwing PKC must fall back cleanly to parseRequestOptionsFromJSONFallback
  const throwingPkc = {
    parseRequestOptionsFromJSON: () => {
      throw new TypeError("Unsupported extension in native parser");
    },
  };
  const parsedFallback = webauthn.parseRequestOptionsWithPrf(opts, throwingPkc);
  assert.ok(parsedFallback.challenge instanceof Uint8Array);
  assert.ok(parsedFallback.extensions?.prf?.eval?.first instanceof Uint8Array);
  assert.deepEqual(Array.from(parsedFallback.extensions.prf.eval.first), Array.from(firstBytes));
  assert.ok(parsedFallback.extensions?.prf?.eval?.second instanceof Uint8Array);
  assert.deepEqual(Array.from(parsedFallback.extensions.prf.eval.second), Array.from(secondBytes));
});
