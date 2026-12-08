import { assert, assertCompileOk, assertCompileError, assertUnlockHint } from "../lib/assertions.mjs";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { withBrowserPage } from "../lib/browser-harness.mjs";
import * as edge from "../lib/edge-harness.mjs";

// ===========================================================================
// Local Helpers (Self-Contained — No Edits to tests/e2e/lib/*.mjs)
// ===========================================================================

const LEGACY_MODE_LABELS = [
  "Open Wiki / Web App",
  "Play Adventure",
  "Wizard / Build Site",
  "Open in Browse Site",
  "Open in Wiki",
  "Play in Adventure",
  "Return to Adventure Stage",
  "Inspect as Web App",
];

const NON_HUB_WORLDS = [
  { id: "oregon-trail", name: "Oregon Trail" },
  { id: "where-is-larry", name: "Where in the World Is Larry" },
  { id: "blog-wiki", name: "Blog & Wiki" },
  { id: "tiny-linkedin", name: "Tiny LinkedIn" },
  { id: "chirper", name: "Chirper" },
  { id: "rss-reader", name: "LSL Wire Reader" },
];

const TEST_KEY_GEMINI_MASKED = "lsl-test-gemini-secret-0000000000009x2a";

function makeSyntheticGoogleKey() {
  return "AI" + "zaSyTestFakeKey1234567890abcdef";
}

function makeMockGeminiAudioResponse(bytesText = "RIFF0000WAVEfmt ") {
  const b64 = Buffer.from(bytesText, "utf8").toString("base64");
  return {
    status: 200,
    json: {
      candidates: [
        {
          content: {
            parts: [
              {
                inlineData: {
                  mimeType: "audio/wav",
                  data: b64,
                },
              },
            ],
          },
        },
      ],
      outputs: [
        {
          type: "audio",
          mimeType: "audio/wav",
          data: b64,
        },
      ],
    },
  };
}

async function setupUserWithGeminiKey(h, { handle = "tts_user", apiKey = TEST_KEY_GEMINI_MASKED } = {}) {
  const user = await h.registerPasskeyUser({ handle, displayName: handle });
  const stepUp = await h.performStepUp({
    cookie: user.cookie,
    authenticator: user.authenticator,
    scope: "vault_write",
  });
  assert.equal(stepUp.status, 200, `Expected step-up 200, got ${stepUp.status}`);
  const putRes = await h.requestJson("/api/vault/keys/gemini", {
    method: "PUT",
    cookie: stepUp.combinedCookie,
    headers: stepUp.grantHeaders,
    body: { apiKey },
  });
  assert.ok(
    putRes.status === 200 || putRes.status === 201,
    `Expected PUT /api/vault/keys/gemini 200/201, got ${putRes.status}: ${putRes.text}`,
  );
  return { user, stepUp };
}

function getFreeTcpPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = addr && typeof addr === "object" ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else if (!port || port < 1 || port > 65535 || port === 8080) {
          reject(new Error(`Unexpected free TCP port probe result: ${port}`));
        } else {
          resolve(port);
        }
      });
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withNativeRacketServer(cli, opts, fn) {
  const {
    worldRelPath = "examples/leftys-crud-bar.lsl",
    adminToken = null,
    extraEnv = {},
    serveStatic = false,
  } = opts || {};

  const port = await getFreeTcpPort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lsl-e2e-srv-"));
  const dbPath = path.join(tmpDir, "world.sqlite");
  const racketExe = cli.findRacketExe();
  const mainRkt = path.join(cli.REPO_ROOT, "adapters", "server", "main.rkt");
  const worldFile = path.join(cli.REPO_ROOT, worldRelPath);
  const args = [
    mainRkt,
    "--world",
    worldFile,
    "--port",
    String(port),
    "--listen-ip",
    "127.0.0.1",
    "--db",
    dbPath,
  ];
  if (serveStatic) {
    args.push("--static-dir", path.join(cli.REPO_ROOT, "dist"));
  } else {
    args.push("--static-dir", "");
  }
  if (adminToken) {
    args.push("--admin-token", adminToken);
  }

  const proc = spawn(racketExe, args, {
    cwd: tmpDir,
    env: { ...process.env, ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdoutBuf = "";
  let stderrBuf = "";
  proc.stdout.on("data", (d) => {
    stdoutBuf += d.toString("utf8");
  });
  proc.stderr.on("data", (d) => {
    stderrBuf += d.toString("utf8");
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const deadline = Date.now() + 20000;
    let ready = false;
    while (Date.now() < deadline) {
      if (proc.exitCode !== null) {
        throw new Error(
          `Native Racket server exited early (code=${proc.exitCode}). stdout:\n${stdoutBuf}\nstderr:\n${stderrBuf}`,
        );
      }
      try {
        const res = await fetch(`${baseUrl}/api/scene`);
        if (res.ok) {
          ready = true;
          break;
        }
      } catch {
        // Server still starting
      }
      await sleep(100);
    }
    if (!ready) {
      throw new Error(
        `Timed out waiting for native Racket server on ${baseUrl}. stdout:\n${stdoutBuf}\nstderr:\n${stderrBuf}`,
      );
    }
    return await fn({ baseUrl, port, tmpDir, dbPath, proc });
  } finally {
    if (proc.exitCode === null) {
      try {
        proc.kill("SIGTERM");
      } catch {
        // Ignore
      }
      const exitDeadline = Date.now() + 2500;
      while (proc.exitCode === null && Date.now() < exitDeadline) {
        await sleep(50);
      }
      if (proc.exitCode === null) {
        try {
          proc.kill("SIGKILL");
        } catch {
          // Ignore
        }
      }
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function rectIntersectionArea(a, b) {
  if (!a || !b) return 0;
  const xOverlap = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const yOverlap = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return xOverlap * yOverlap;
}

function parseCssRgb(colorStr) {
  const m = String(colorStr || "").match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function relativeLuminance(rgb) {
  if (!rgb) return null;
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

async function openUtilityDialog(page) {
  const opened = await page.eval(() => {
    const dlg = document.querySelector("#utility-dialog");
    return Boolean(dlg && dlg.open);
  });
  if (!opened) {
    await page.click("#header-overflow-btn", { label: "Header overflow button" });
    await page.waitFor(
      () => Boolean(document.querySelector("#utility-dialog")?.open),
      { timeoutMs: 3000, label: "#utility-dialog open" },
    );
  }
}

async function findThemeSelectMeta(page) {
  return page.eval(() => {
    const dlg = document.querySelector("#utility-dialog");
    if (!dlg) return { found: false };
    const selects = Array.from(dlg.querySelectorAll("select"));
    for (const sel of selects) {
      const id = sel.id || "";
      const name = sel.name || "";
      const labelEl = id ? dlg.querySelector(`label[for="${CSS.escape(id)}"]`) : sel.closest("label");
      const labelText = (labelEl?.textContent || sel.getAttribute("aria-label") || "").trim();
      const options = Array.from(sel.options).map((o) => ({
        value: o.value,
        text: (o.textContent || "").trim(),
      }));
      const isTheme =
        /theme/i.test(id) ||
        /theme/i.test(name) ||
        /theme/i.test(labelText) ||
        options.some((o) => /auto/i.test(o.text) && options.some((x) => /light/i.test(x.text)));
      if (isTheme) {
        return {
          found: true,
          selector: id ? `#${id}` : `select[name="${name}"]`,
          value: sel.value,
          options,
        };
      }
    }
    return { found: false };
  });
}

async function selectThemeInSettings(page, targetMode) {
  await openUtilityDialog(page);
  const meta = await findThemeSelectMeta(page);
  assert.ok(meta.found, "Expected Theme <select> inside #utility-dialog");
  const matchOpt = meta.options.find(
    (o) =>
      o.value.toLowerCase() === targetMode.toLowerCase() ||
      o.text.toLowerCase().includes(targetMode.toLowerCase()),
  );
  assert.ok(matchOpt, `Expected theme option matching '${targetMode}' in ${JSON.stringify(meta.options)}`);
  await page.fill(meta.selector, matchOpt.value);
  await sleep(80);
  return meta;
}

async function compileAndRunInStudio(page, lslSource) {
  await page.eval(() => window.lslApp.setMode("wizard"));
  await page.waitFor(
    () => Boolean(document.querySelector("#lsl-spec-editor") && !document.querySelector("#wizard-view")?.inert),
    { timeoutMs: 4000, label: "Studio #lsl-spec-editor ready" },
  );
  await page.fill("#lsl-spec-editor", lslSource);
  await page.click("#wizard-compile-lsl-btn", { label: "Compile & Run Live" });
  await sleep(160);
}

async function loadJsEntryExports(cli) {
  return cli.loadRepoModule("dist/js-entry.js");
}

function getFormatLslFn(mod) {
  const fn = mod.formatLsl || mod.formatLslSource;
  assert.equal(typeof fn, "function", "Expected dist/js-entry.js to export formatLsl");
  return fn;
}

function findDrinkNameForTarget(allThings, worldIdPattern, routePattern = null) {
  const reWorld = worldIdPattern instanceof RegExp ? worldIdPattern : new RegExp(worldIdPattern, "i");
  for (const t of allThings || []) {
    const desc = `${t.name || ""} ${t.description || ""} ${JSON.stringify(t.properties || {})}`;
    if (
      (t.kind === "drink" || t.kind === "thing") &&
      reWorld.test(desc) &&
      (!routePattern || routePattern.test(desc))
    ) {
      return t.name;
    }
  }
  return null;
}

export function registerTests(suite) {
  // =========================================================================
  // F03 — Tier 2 BYOK Gemini Neural TTS (Boundary/Error)
  // =========================================================================

  suite.test({
    id: "LAUNCH-T2-F03-01",
    feature: 3,
    tier: 2,
    title: "POST /api/ai/tts without session cookie returns 401 and makes zero upstream calls",
    tags: ["edge", "tts", "auth", "boundary"],
    fn: async () => {
      const h = edge.createEdgeHarness();
      try {
        await edge.withMockedFetch(
          async () => makeMockGeminiAudioResponse(),
          async (mock) => {
            const res = await h.requestJson("/api/ai/tts", {
              method: "POST",
              reqOrigin: h.origin,
              body: { text: "Welcome to Lefty's Bar." },
            });
            assert.equal(res.status, 401, `Expected 401 unauthenticated, got ${res.status}: ${res.text}`);
            assert.equal(res.json?.ok, false);
            assert.equal(mock.calls.length, 0, "Unauthenticated TTS request must never call upstream");
          },
        );
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "LAUNCH-T2-F03-02",
    feature: 3,
    tier: 2,
    title: "POST /api/ai/tts rejects cross-origin Sec-Fetch-Site and mismatched Origin with 403",
    tags: ["edge", "tts", "csrf", "security"],
    fn: async () => {
      const h = edge.createEdgeHarness();
      try {
        const { user } = await setupUserWithGeminiKey(h, { handle: "tts_csrf" });
        await edge.withMockedFetch(
          async () => makeMockGeminiAudioResponse(),
          async (mock) => {
            const crossSiteRes = await h.requestJson("/api/ai/tts", {
              method: "POST",
              cookie: user.cookie,
              reqOrigin: h.origin,
              headers: { "sec-fetch-site": "cross-site" },
              body: { text: "Hello" },
            });
            assert.equal(
              crossSiteRes.status,
              403,
              `Expected 403 for Sec-Fetch-Site: cross-site, got ${crossSiteRes.status}`,
            );
            assert.equal(crossSiteRes.json?.ok, false);

            const badOriginRes = await h.requestJson("/api/ai/tts", {
              method: "POST",
              cookie: user.cookie,
              reqOrigin: "https://evil.example",
              body: { text: "Hello" },
            });
            assert.equal(
              badOriginRes.status,
              403,
              `Expected 403 for mismatched Origin, got ${badOriginRes.status}`,
            );
            assert.equal(badOriginRes.json?.ok, false);
            assert.equal(mock.calls.length, 0, "CSRF-blocked TTS must not invoke upstream");
          },
        );
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "LAUNCH-T2-F03-03",
    feature: 3,
    tier: 2,
    title: "POST /api/ai/tts rejects endpoint override fields with 400 SSRF_FORBIDDEN",
    tags: ["edge", "tts", "ssrf", "security"],
    fn: async () => {
      const h = edge.createEdgeHarness();
      try {
        const { user } = await setupUserWithGeminiKey(h, { handle: "tts_ssrf" });
        await edge.withMockedFetch(
          async () => makeMockGeminiAudioResponse(),
          async (mock) => {
            const baseUrlRes = await h.requestJson("/api/ai/tts", {
              method: "POST",
              cookie: user.cookie,
              reqOrigin: h.origin,
              body: { text: "Hello", baseUrl: "https://evil.example/v1" },
            });
            assert.equal(baseUrlRes.status, 400, `Expected 400 SSRF_FORBIDDEN, got ${baseUrlRes.status}`);
            assert.equal(baseUrlRes.json?.code, "SSRF_FORBIDDEN");

            const endpointRes = await h.requestJson("/api/ai/tts", {
              method: "POST",
              cookie: user.cookie,
              reqOrigin: h.origin,
              body: { text: "Hello", endpoint: "http://127.0.0.1:9999/tts" },
            });
            assert.equal(endpointRes.status, 400);
            assert.equal(endpointRes.json?.code, "SSRF_FORBIDDEN");
            assert.equal(mock.calls.length, 0, "SSRF override must never perform outbound fetch");
          },
        );
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "LAUNCH-T2-F03-04",
    feature: 3,
    tier: 2,
    title: "POST /api/ai/tts fails closed on missing BYOK_MASTER_KEY, missing gemini key, and scrubs upstream errors",
    tags: ["edge", "tts", "vault", "redaction"],
    fn: async () => {
      // 1) Missing BYOK_MASTER_KEY -> 503 MASTER_KEY_UNCONFIGURED
      const hNoMaster = edge.createEdgeHarness({ byokMasterKey: null });
      try {
        const u = await hNoMaster.registerPasskeyUser({ handle: "no_master_tts" });
        const noMasterRes = await hNoMaster.requestJson("/api/ai/tts", {
          method: "POST",
          cookie: u.cookie,
          reqOrigin: hNoMaster.origin,
          body: { text: "Hello world" },
        });
        assert.equal(noMasterRes.status, 503, `Expected 503 when master key missing, got ${noMasterRes.status}`);
        assert.equal(noMasterRes.json?.code, "MASTER_KEY_UNCONFIGURED");
      } finally {
        hNoMaster.close();
      }

      // 2) Missing vaulted gemini key -> 404/400 without leaking; 3) Upstream 500 with key -> 502 with [REDACTED]
      const h = edge.createEdgeHarness();
      try {
        const noKeyUser = await h.registerPasskeyUser({ handle: "no_gem_key" });
        const missingKeyRes = await h.requestJson("/api/ai/tts", {
          method: "POST",
          cookie: noKeyUser.cookie,
          reqOrigin: h.origin,
          body: { text: "Hello world" },
        });
        assert.ok(
          [400, 404, 412].includes(missingKeyRes.status),
          `Expected 400, 404, or 412 when gemini key is absent, got ${missingKeyRes.status}: ${missingKeyRes.text}`,
        );
        assert.equal(missingKeyRes.json?.ok, false);

        const syntheticSecret = makeSyntheticGoogleKey();
        const { user: keyUser } = await setupUserWithGeminiKey(h, {
          handle: "redact_tts",
          apiKey: syntheticSecret,
        });
        await edge.withMockedFetch(
          async () => ({
            status: 500,
            headers: { "content-type": "text/plain" },
            body: `Upstream error for key=${syntheticSecret} failed`,
          }),
          async () => {
            const errRes = await h.requestJson("/api/ai/tts", {
              method: "POST",
              cookie: keyUser.cookie,
              reqOrigin: h.origin,
              body: { text: "Hello world" },
            });
            assert.equal(errRes.status, 502, `Expected 502 on upstream failure, got ${errRes.status}`);
            assert.ok(!errRes.text.includes(syntheticSecret), "Upstream secret must never appear in response");
            assert.ok(errRes.text.includes("[REDACTED]"), "Scrubbed error must replace key with [REDACTED]");
          },
        );
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "LAUNCH-T2-F03-05",
    feature: 3,
    tier: 2,
    title: "POST /api/ai/tts validates empty/oversized text (400) and enforces rate limits (429 Retry-After)",
    tags: ["edge", "tts", "bounds", "rate-limit"],
    fn: async () => {
      const h = edge.createEdgeHarness();
      try {
        const { user } = await setupUserWithGeminiKey(h, { handle: "tts_bounds" });
        await edge.withMockedFetch(
          async () => makeMockGeminiAudioResponse(),
          async (mock) => {
            const emptyRes = await h.requestJson("/api/ai/tts", {
              method: "POST",
              cookie: user.cookie,
              reqOrigin: h.origin,
              body: { text: "   " },
            });
            assert.equal(emptyRes.status, 400, `Expected 400 for whitespace text, got ${emptyRes.status}`);
            assert.equal(emptyRes.json?.ok, false);

            const tooLongRes = await h.requestJson("/api/ai/tts", {
              method: "POST",
              cookie: user.cookie,
              reqOrigin: h.origin,
              body: { text: "a".repeat(4001) },
            });
            assert.equal(tooLongRes.status, 400, `Expected 400 for >4000 char text, got ${tooLongRes.status}`);
            assert.equal(tooLongRes.json?.ok, false);
            assert.equal(mock.calls.length, 0, "Invalid text bounds must fail before upstream fetch");

            // Exhaust per-user rate limit (30/min standard or stricter)
            let rateLimited = null;
            for (let i = 0; i < 65; i += 1) {
              const r = await h.requestRaw("/api/ai/tts", {
                method: "POST",
                cookie: user.cookie,
                reqOrigin: h.origin,
                body: { text: `Line ${i}` },
              });
              if (r.status === 429) {
                rateLimited = r;
                break;
              }
              assert.equal(r.status, 200, `Expected 200 before rate limit on call ${i}, got ${r.status}`);
            }
            assert.ok(rateLimited, "Expected 429 rate limit after repeated POST /api/ai/tts calls");
            const retryAfter = Number(rateLimited.headers.get("retry-after"));
            assert.ok(Number.isFinite(retryAfter) && retryAfter >= 1, "Expected positive Retry-After header on 429");
          },
        );
      } finally {
        h.close();
      }
    },
  });

  // =========================================================================
  // F04 — Tier 3 Local Server TTS & DB Search Parity (Boundary/Error)
  // =========================================================================

  suite.test({
    id: "LAUNCH-T2-F04-01",
    feature: 4,
    tier: 2,
    title: "Native server POST /api/tts rejects empty/whitespace text with 400 JSON error",
    tags: ["server", "tts", "boundary"],
    fn: async ({ cli }) => {
      await withNativeRacketServer(cli, { worldRelPath: "examples/leftys-crud-bar.lsl" }, async ({ baseUrl }) => {
        const res = await fetch(`${baseUrl}/api/tts`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text: "   \n\t  " }),
        });
        assert.equal(res.status, 400, `Expected 400 on whitespace text, got ${res.status}`);
        const json = await res.json();
        assert.equal(json.ok, false);

        const missingRes = await fetch(`${baseUrl}/api/tts`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        });
        assert.equal(missingRes.status, 400, `Expected 400 on missing text, got ${missingRes.status}`);
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F04-02",
    feature: 4,
    tier: 2,
    title: "Native server POST /api/tts blocks shell/flag injection without executing metacharacters",
    tags: ["server", "tts", "security"],
    fn: async ({ cli }) => {
      await withNativeRacketServer(
        cli,
        { worldRelPath: "examples/leftys-crud-bar.lsl" },
        async ({ baseUrl, tmpDir }) => {
          const marker = path.join(tmpDir, "shell-injected.marker");
          const payloads = [
            `--version; touch ${marker}`,
            `$(touch ${marker})`,
            `-o ${marker} hello`,
          ];
          for (const text of payloads) {
            const res = await fetch(`${baseUrl}/api/tts`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ text, backend: "say" }),
            });
            assert.notEqual(res.status, 404, "POST /api/tts route must be registered");
            assert.equal(fs.existsSync(marker), false, `Shell metacharacter created marker for payload: ${text}`);
          }
          // Server must still be alive and healthy
          const health = await fetch(`${baseUrl}/api/scene`);
          assert.equal(health.status, 200);
        },
      );
    },
  });

  suite.test({
    id: "LAUNCH-T2-F04-03",
    feature: 4,
    tier: 2,
    title: "Native server POST /api/tts returns structured 400 on unknown backend and structured error when binary missing",
    tags: ["server", "tts", "error"],
    fn: async ({ cli }) => {
      await withNativeRacketServer(
        cli,
        {
          worldRelPath: "examples/leftys-crud-bar.lsl",
          extraEnv: { PATH: "/nonexistent-bin-dir" },
        },
        async ({ baseUrl }) => {
          const unknownRes = await fetch(`${baseUrl}/api/tts`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ text: "Hello", backend: "unknown-engine" }),
          });
          assert.equal(unknownRes.status, 400, `Expected 400 for unknown backend, got ${unknownRes.status}`);
          const unknownJson = await unknownRes.json();
          assert.equal(unknownJson.ok, false);

          const missingBinRes = await fetch(`${baseUrl}/api/tts`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ text: "Hello", backend: "piper" }),
          });
          assert.ok(
            [422, 500, 501, 503].includes(missingBinRes.status),
            `Expected structured 422/500/501/503 error for missing piper binary, got ${missingBinRes.status}`,
          );
          const missingBinJson = await missingBinRes.json();
          assert.equal(missingBinJson.ok, false);
          assert.ok(typeof missingBinJson.error === "string" || Array.isArray(missingBinJson.messages));
        },
      );
    },
  });

  suite.test({
    id: "LAUNCH-T2-F04-04",
    feature: 4,
    tier: 2,
    title: "Native server with LSL_ADMIN_TOKEN enforces Bearer auth (401) on POST /api/tts",
    tags: ["server", "tts", "auth"],
    fn: async ({ cli }) => {
      const token = "lsl-test-admin-token-404";
      await withNativeRacketServer(
        cli,
        { worldRelPath: "examples/leftys-crud-bar.lsl", adminToken: token },
        async ({ baseUrl }) => {
          const noAuthRes = await fetch(`${baseUrl}/api/tts`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ text: "Restricted speech", backend: "say" }),
          });
          assert.equal(noAuthRes.status, 401, `Expected 401 without Bearer token, got ${noAuthRes.status}`);

          const wrongAuthRes = await fetch(`${baseUrl}/api/tts`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: "Bearer wrong-token",
            },
            body: JSON.stringify({ text: "Restricted speech", backend: "say" }),
          });
          assert.equal(wrongAuthRes.status, 401, `Expected 401 with wrong Bearer token, got ${wrongAuthRes.status}`);

          const validAuthRes = await fetch(`${baseUrl}/api/tts`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ text: "   " }),
          });
          assert.equal(
            validAuthRes.status,
            400,
            `Expected authorized request to pass auth and hit 400 validation, got ${validAuthRes.status}`,
          );
        },
      );
    },
  });

  suite.test({
    id: "LAUNCH-T2-F04-05",
    feature: 4,
    tier: 2,
    title: "Native server GET /api/search handles empty query and FTS5 special characters safely",
    tags: ["server", "search", "fts5", "boundary"],
    fn: async ({ cli }) => {
      await withNativeRacketServer(cli, { worldRelPath: "examples/tiny-linkedin.lsl" }, async ({ baseUrl }) => {
        const emptyRes = await fetch(`${baseUrl}/api/search?q=`);
        assert.equal(emptyRes.status, 200);
        const emptyJson = await emptyRes.json();
        assert.equal(emptyJson.count, 0);
        assert.deepEqual(emptyJson.hits, []);

        for (const badQ of ['"Compiler" OR (NOT)', "'", "***NEAR/2***", "AND OR ()"]) {
          const res = await fetch(`${baseUrl}/api/search?q=${encodeURIComponent(badQ)}`);
          assert.equal(res.status, 200, `FTS5 query '${badQ}' must not crash server, got ${res.status}`);
          const json = await res.json();
          assert.ok(Array.isArray(json.hits), `Expected hits array for '${badQ}'`);
        }
      });
    },
  });

  // =========================================================================
  // F05 — Core Phase 1 Bugfixes (Boundary/Error)
  // =========================================================================

  suite.test({
    id: "LAUNCH-T2-F05-01",
    feature: 5,
    tier: 2,
    title: "CREATE falls back across item/title/role/milestone/name and rejects missing required fields with 422",
    tags: ["core", "crud", "boundary"],
    fn: async ({ cli }) => {
      let st = await cli.initWorldJs("oregon-trail");
      st = (await cli.runActionJs(st, "use", "oxen-yoke")).state;
      const okRes = await cli.runActionJs(st, "create", "supply", null, {
        item: "Bacon",
        category: "Food",
        quantity: 25,
        cost: 8,
      });
      assert.equal(okRes.status, 201);
      const created = okRes.scene.allThings.find((t) => t.name === "Bacon");
      assert.ok(created, "Expected created supply to preserve 'Bacon' instead of 'supply-1'");
      assert.equal(
        okRes.scene.allThings.some((t) => /^supply-\d+$/i.test(t.name)),
        false,
        "Supply display name must never fall back to raw 'supply-1' slug",
      );

      // Missing required `item` field on Supply -> 422
      const badRes = await cli.runActionJs(st, "create", "supply", null, {
        category: "Food",
        quantity: 5,
      });
      assert.equal(badRes.status, 422, `Expected 422 on missing required 'item', got ${badRes.status}`);
    },
  });

  suite.test({
    id: "LAUNCH-T2-F05-02",
    feature: 5,
    tier: 2,
    title: "searchWorldJs multi-term and substring role search returns display title, never raw ID slug",
    tags: ["core", "search", "boundary"],
    fn: async ({ cli }) => {
      const st = await cli.initWorldJs("tiny-linkedin");
      const subHits = await cli.searchWorldJs(st, "Compiler");
      assert.ok(subHits.length >= 1, "Expected substring search 'Compiler' to match Experience");
      const expHit = subHits.find((h) => h.kind === "experience");
      assert.ok(expHit, "Expected an experience hit for 'Compiler'");
      assert.equal(expHit.title, "Staff Compiler Engineer");
      assert.notEqual(expHit.title, "compiler-lead");
      assert.notEqual(expHit.title, "Compiler Lead");

      const multiHits = await cli.searchWorldJs(st, "RacketScript Labs");
      assert.ok(multiHits.length >= 1, "Expected multi-term query 'RacketScript Labs' to match");
    },
  });

  suite.test({
    id: "LAUNCH-T2-F05-03",
    feature: 5,
    tier: 2,
    title: "Locked rooms in getSitemapJs set locked: true with lockReason and mask spoiler descriptions",
    tags: ["core", "sitemap", "spoilers"],
    fn: async ({ cli }) => {
      const oregon = await cli.initWorldJs("oregon-trail");
      const oregonMap = await cli.getSitemapJs(oregon);
      const startRoom = oregonMap.rooms.find((r) => r.id === "independence-outpost");
      const lockedRoom = oregonMap.rooms.find((r) => r.id === "willamette-valley");
      assert.equal(startRoom.locked, false, "Initial room must not be locked");
      assert.equal(lockedRoom.locked, true, "Future gated room must be locked before prerequisites");
      assert.ok(
        typeof lockedRoom.lockReason === "string" && lockedRoom.lockReason.length > 0,
        "Locked room must expose lockReason",
      );
      assert.ok(
        !String(lockedRoom.description || "").includes("homestead charter"),
        "Locked future stop must not leak full room description spoilers",
      );

      const larry = await cli.initWorldJs("where-is-larry");
      const larryMap = await cli.getSitemapJs(larry);
      const oslo = larryMap.rooms.find((r) => r.id === "oslo-fjord-lounge");
      assert.equal(oslo.locked, true, "Oslo Fjord Lounge must be locked at start of Larry pursuit");
      assert.ok(
        !String(oslo.description || "").includes("Opera House"),
        "Locked Larry destination must mask unvisited location spoilers",
      );
    },
  });

  suite.test({
    id: "LAUNCH-T2-F05-04",
    feature: 5,
    tier: 2,
    title: "Browser formatDiff renders structured diffs and unknown objects without leaking JSON.stringify",
    tags: ["browser", "transcript", "diffs"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/#world=leftys-bar&mode=adventure" }, async (page) => {
        await page.eval(() => {
          window.lslApp.appendTranscriptEntry("DIFF TEST", {
            ok: true,
            status: 200,
            messages: ["Testing diff formatting."],
            diffs: [
              { type: "teleport", worldId: "blog-wiki", roomRoute: "/wiki" },
              { type: "set-flag", key: "visited-bar", value: true },
              { type: "custom-unknown-event", detail: "signal" },
            ],
          });
        });
        const entries = await page.eval(() =>
          Array.from(document.querySelectorAll("#transcript .entry-diffs")).map((el) => el.textContent || ""),
        );
        assert.ok(entries.length >= 1, "Expected .entry-diffs to render");
        const lastDiffText = entries[entries.length - 1];
        assert.ok(!lastDiffText.includes('{"type":'), `formatDiff leaked raw JSON: ${lastDiffText}`);
        assert.ok(!lastDiffText.includes('"worldId":'), `formatDiff leaked raw JSON keys: ${lastDiffText}`);
        page.assertClean("LAUNCH-T2-F05-04");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F05-05",
    feature: 5,
    tier: 2,
    title: "Jumping directly to a locked room returns 401, preserves currentRoom, and attaches unlockHint",
    tags: ["core", "security", "locks"],
    fn: async ({ cli }) => {
      const st = await cli.initWorldJs("oregon-trail");
      const res = await cli.runActionJs(st, "go", "kansas-river-crossing");
      assert.equal(res.ok, false);
      assert.equal(res.status, 401);
      assert.equal(res.scene.room.id, "independence-outpost");
      assert.ok(res.unlockHint && res.unlockHint.name, "Expected unlockHint on 401 locked room jump");
    },
  });

  // =========================================================================
  // F06 — Bundle chirper.lsl (Boundary/Error)
  // =========================================================================

  suite.test({
    id: "LAUNCH-T2-F06-01",
    feature: 6,
    tier: 2,
    title: "Unknown worldId throws in initWorldJs and browser #world=chirper-typo falls back to leftys-bar",
    tags: ["registry", "chirper", "boundary"],
    fn: async ({ cli }) => {
      await assert.rejects(
        async () => cli.initWorldJs("chirper-typo"),
        /Unknown worldId/i,
      );
      await withBrowserPage({ viewport: "desktop", urlPath: "/#world=chirper-typo" }, async (page) => {
        const info = await page.eval(() => ({
          worldId: window.lslApp.getWorldId(),
          title: window.lslApp.getScene()?.title,
        }));
        assert.equal(info.worldId, "leftys-bar");
        assert.equal(info.title, "Lefty's CRUD Bar");
        page.assertClean("LAUNCH-T2-F06-01");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F06-02",
    feature: 6,
    tier: 2,
    title: "In chirper, unauthenticated create/update/delete Chirp returns 401 with Login Pass unlockHint",
    tags: ["chirper", "auth", "401"],
    fn: async ({ cli }) => {
      const st = await cli.initWorldJs("chirper");
      for (const act of [
        ["create", "chirp", null, { title: "Hi", slug: "hi", message: "Test" }],
        ["update", "hello-chirper", null, { title: "Edited" }],
        ["delete", "hello-chirper", null, {}],
      ]) {
        const res = await cli.runActionJs(st, ...act);
        assert.equal(res.status, 401, `Expected 401 for guest ${act[0]} Chirp, got ${res.status}`);
        assert.ok(
          res.messages.join(" ").includes("Login Pass") || res.unlockHint?.name?.includes("Login Pass"),
          `Expected Login Pass unlock guidance on ${act[0]}`,
        );
      }
    },
  });

  suite.test({
    id: "LAUNCH-T2-F06-03",
    feature: 6,
    tier: 2,
    title: "In chirper, non-owner authenticated user receives 403 on update/delete of another user's Chirp",
    tags: ["chirper", "auth", "403", "ownership"],
    fn: async ({ cli }) => {
      const entry = await loadJsEntryExports(cli);
      let st = entry.initWorld("chirper");
      st = entry.setSessionContext(st, "user-alice", "alice", true, "user", true);
      const createRes = entry.runAction(st, "create", "chirp", null, {
        title: "Alice Chirp",
        slug: "alice-chirp",
        message: "Hello from Alice.",
      });
      assert.equal(createRes.status, 201, `Expected owner create 201, got ${createRes.status}`);

      // Switch session to Bob (non-owner)
      const bobState = entry.setSessionContext(createRes.state, "user-bob", "bob", true, "user", true);
      const aliceThing = createRes.scene.allThings.find((t) => t.properties?.slug === "alice-chirp");
      assert.ok(aliceThing, "Expected created alice-chirp in scene");

      const updRes = entry.runAction(bobState, "update", aliceThing.id, null, { title: "Hacked" });
      assert.equal(updRes.status, 403, `Expected 403 for non-owner Chirp update, got ${updRes.status}`);

      const delRes = entry.runAction(bobState, "delete", aliceThing.id, null, {});
      assert.equal(delRes.status, 403, `Expected 403 for non-owner Chirp delete, got ${delRes.status}`);
    },
  });

  suite.test({
    id: "LAUNCH-T2-F06-04",
    feature: 6,
    tier: 2,
    title: "In chirper, missing required Author email or duplicate Chirp slug returns 422",
    tags: ["chirper", "validation", "422"],
    fn: async ({ cli }) => {
      let st = await cli.initWorldJs("chirper");
      const unlockRes = await cli.runActionJs(st, "use", "login-pass");
      assert.equal(unlockRes.ok, true, `Expected login-pass unlock ok, got ${JSON.stringify(unlockRes.messages)}`);
      assert.equal(unlockRes.status, 200);
      st = unlockRes.state;

      const missingEmail = await cli.runActionJs(st, "create", "author", null, {
        name: "Grace",
        handle: "grace",
      });
      assert.equal(missingEmail.status, 422, `Expected 422 for missing required Author email, got ${missingEmail.status}`);

      const dupSlug = await cli.runActionJs(st, "create", "chirp", null, {
        title: "Duplicate",
        slug: "hello-chirper",
        message: "Duplicate slug",
      });
      assert.equal(dupSlug.status, 422, `Expected 422 for duplicate Chirp slug, got ${dupSlug.status}`);
    },
  });

  suite.test({
    id: "LAUNCH-T2-F06-05",
    feature: 6,
    tier: 2,
    title: "Native server mode locks world switching in Build view (chirper switch button disabled)",
    tags: ["chirper", "server", "wizard"],
    fn: async ({ cli }) => {
      await withNativeRacketServer(
        cli,
        { worldRelPath: "examples/leftys-crud-bar.lsl", serveStatic: true },
        async ({ baseUrl }) => {
          await withBrowserPage({ viewport: "desktop" }, async (page) => {
            await page.goto(`${baseUrl}/#mode=wizard`);
            const chirperDisabled = await page.eval(() => {
              const btn = document.querySelector('#wizard-view button.template-btn[data-world-id="chirper"]');
              return btn ? btn.disabled : null;
            });
            assert.equal(
              chirperDisabled,
              true,
              "Expected chirper template switch button to be disabled when connected to single-world native server",
            );
            page.assertClean("LAUNCH-T2-F06-05");
          });
        },
      );
    },
  });

  // =========================================================================
  // F07 — Generic ADR-0017 Teleportation IR (Boundary/Error)
  // =========================================================================

  suite.test({
    id: "LAUNCH-T2-F07-01",
    feature: 7,
    tier: 2,
    title: "Teleporting to an unknown worldId fails cleanly and preserves active world state",
    tags: ["teleport", "error", "adr-0017"],
    fn: async () => {
      const badPortalLsl = `#lang lsl

Title is "Broken Portal".
Intro is "Testing unknown teleport target.".
Default mode is "adventure".

Deck is a room at "/deck".
The description of Deck is "Observation deck.".
The backdrop of Deck is "alley.svg".

Void Gate is a thing in Deck.
The description of Void Gate is "An uncalibrated portal.".
The hotspot of Void Gate is at 40, 50 size 14 by 14.

The player starts in Deck.
Instead of using Void Gate: teleport to world "missing-world-999".
`;
      await withBrowserPage({ viewport: "desktop", urlPath: "/#mode=wizard" }, async (page) => {
        await compileAndRunInStudio(page, badPortalLsl);
        await page.eval(() => window.lslApp.setMode("adventure"));
        await page.waitFor(() => window.lslApp.getMode() === "adventure");
        const beforeWorld = await page.eval(() => window.lslApp.getWorldId());
        const beforeRoom = await page.eval(() => window.lslApp.getScene()?.room?.id);

        await page.eval(() => window.lslApp.runAction("use", "void-gate"));
        await sleep(160);

        const after = await page.eval(() => ({
          worldId: window.lslApp.getWorldId(),
          roomId: window.lslApp.getScene()?.room?.id,
          transcript: Array.from(document.querySelectorAll("#transcript li")).map((el) => el.textContent || ""),
        }));
        assert.equal(after.worldId, beforeWorld, "Unknown teleport target must preserve active world");
        assert.equal(after.roomId, beforeRoom, "Unknown teleport target must preserve current room");
        assert.ok(
          after.transcript.some((line) => /unknown|missing|not found|failed|cannot/i.test(line)),
          `Expected clear error notice in transcript, got ${JSON.stringify(after.transcript)}`,
        );
        const diag = page.getDiagnostics();
        assert.deepEqual(diag.pageErrors, [], "Unknown teleport target must not throw uncaught pageErrors");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F07-02",
    feature: 7,
    tier: 2,
    title: "Teleporting to a valid world with an unknown roomRoute falls back safely without crashing",
    tags: ["teleport", "route", "boundary"],
    fn: async () => {
      const badRoutePortalLsl = `#lang lsl

Title is "Route Fallback Portal".
Intro is "Testing unknown route fallback.".
Default mode is "adventure".

Deck is a room at "/deck".
The description of Deck is "Deck.".
The backdrop of Deck is "alley.svg".

Wiki Gate is a thing in Deck.
The description of Wiki Gate is "Portal to wiki.".
The hotspot of Wiki Gate is at 40, 50 size 14 by 14.

The player starts in Deck.
Instead of using Wiki Gate: teleport to world "blog-wiki" at "/nonexistent-route".
`;
      await withBrowserPage({ viewport: "desktop", urlPath: "/#mode=wizard" }, async (page) => {
        await compileAndRunInStudio(page, badRoutePortalLsl);
        await page.eval(() => window.lslApp.setMode("adventure"));
        await page.waitFor(() => window.lslApp.getMode() === "adventure");
        await page.eval(() => window.lslApp.runAction("use", "wiki-gate"));
        await page.waitFor(() => window.lslApp.getWorldId() === "blog-wiki", { timeoutMs: 4000 });
        const scene = await page.eval(() => window.lslApp.getScene());
        assert.ok(scene && scene.room && scene.room.id, "Target world must remain in a valid room on unknown route");
        assert.equal(await page.isInert("#adventure-view"), false);
        page.assertClean("LAUNCH-T2-F07-02");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F07-03",
    feature: 7,
    tier: 2,
    title: "Unsafe javascript: and traversal lsl:// links in Markdown are neutralized in Web mode",
    tags: ["teleport", "xss", "markdown", "security"],
    fn: async () => {
      const xssLinkLsl = `#lang lsl

Title is "Link Safety".
Default mode is "browse".

A Note is a kind of content.
A Note has a text called title and a unique slug called slug and a markdown called body and a boolean called published.

Desk is a room at "/desk".
The description of Desk is "Desk.".
The backdrop of Desk is "site.svg".

Test Note is a Note in Desk with title "Unsafe Links" and slug "unsafe-links" and body "Try [XSS](javascript:window.__xss=1) and [Bad](lsl://evil/../../etc)." and published true.
The description of Test Note is "Link test.".
The player starts in Desk.
`;
      await withBrowserPage({ viewport: "desktop", urlPath: "/#mode=wizard" }, async (page) => {
        await compileAndRunInStudio(page, xssLinkLsl);
        await page.eval(() => window.lslApp.setMode("browse"));
        await page.waitFor(() => !document.querySelector("#browse-view")?.inert);
        await page.eval(() => {
          const link = document.querySelector("#browse-content .record-card-title-link");
          link?.click();
        });
        await page.waitFor(() => Boolean(document.querySelector("#browse-article-reader")));
        const check = await page.eval(() => {
          const reader = document.querySelector("#browse-article-reader");
          const anchors = Array.from(reader.querySelectorAll("a"));
          return {
            hasJavascriptHref: anchors.some((a) => /^javascript:/i.test(a.getAttribute("href") || "")),
            hasTraversalHref: anchors.some((a) => /\.\./.test(a.getAttribute("href") || "")),
            xssTriggered: Boolean(window.__xss),
          };
        });
        assert.equal(check.hasJavascriptHref, false, "javascript: href must be stripped");
        assert.equal(check.hasTraversalHref, false, "Path traversal lsl:// href must be neutralized");
        assert.equal(check.xssTriggered, false);
        page.assertClean("LAUNCH-T2-F07-03");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F07-04",
    feature: 7,
    tier: 2,
    title: "Teleporting from an authenticated source world keeps target world auth isolation intact",
    tags: ["teleport", "auth", "isolation"],
    fn: async () => {
      const authBridgeLsl = `#lang lsl

Title is "Auth Source".
Default mode is "adventure".

Hall is a room at "/hall".
The description of Hall is "Hall.".
The backdrop of Hall is "alley.svg".

Key is a thing in Hall.
The description of Key is "Key.".
The hotspot of Key is at 20, 60 size 12 by 12.

Portal is a thing in Hall.
The description of Portal is "Portal to blog-wiki.".
The hotspot of Portal is at 60, 60 size 12 by 12.

The player starts in Hall.
The player starts not authenticated.
Instead of using Key: set authenticated to true and say "Unlocked source.".
Instead of using Portal: teleport to world "blog-wiki".
`;
      await withBrowserPage({ viewport: "desktop", urlPath: "/#mode=wizard" }, async (page) => {
        await compileAndRunInStudio(page, authBridgeLsl);
        await page.eval(() => window.lslApp.setMode("adventure"));
        await page.waitFor(() => window.lslApp.getMode() === "adventure");
        await page.eval(() => window.lslApp.runAction("use", "key"));
        await page.waitFor(() => window.lslApp.getScene()?.flags?.authenticated === true);

        await page.eval(() => window.lslApp.runAction("use", "portal"));
        await page.waitFor(() => window.lslApp.getWorldId() === "blog-wiki", { timeoutMs: 4000 });
        const targetAuth = await page.eval(() => Boolean(window.lslApp.getScene()?.flags?.authenticated));
        assert.equal(
          targetAuth,
          false,
          "In-world authenticated flag from source world must not leak into target blog-wiki world",
        );
        page.assertClean("LAUNCH-T2-F07-04");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F07-05",
    feature: 7,
    tier: 2,
    title: "Chained back-to-back teleports update #world hash, clear stale targets, and preserve IndexedDB state",
    tags: ["teleport", "indexeddb", "state"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/#world=leftys-bar&mode=adventure" }, async (page) => {
        // Set a stale target in leftys-bar
        await page.clickByMatch("#room-objects-list button", /\bID Card\b/i);
        const beforePreview = await page.text("#sentence-preview");
        assert.ok(beforePreview.includes("ID Card"));

        const allThings = await page.eval(() => window.lslApp.getScene()?.allThings || []);
        const oregonDrink = findDrinkNameForTarget(allThings, /oregon/i);
        assert.ok(oregonDrink, "Expected a themed teleport drink to oregon-trail in leftys-bar");
        await page.eval((name) => window.lslApp.runCommand(`drink ${name}`), oregonDrink);
        await page.waitFor(() => window.lslApp.getWorldId() === "oregon-trail", { timeoutMs: 4000 });

        const hashA = await page.eval(() => window.location.hash);
        const previewA = await page.text("#sentence-preview");
        assert.ok(hashA.includes("world=oregon-trail"), `Expected #world=oregon-trail in ${hashA}`);
        assert.ok(!previewA.includes("ID Card"), "Teleport must clear stale SCUMM target");

        // Mutate state in oregon-trail (outfit wagon)
        await page.eval(() => window.lslApp.runAction("use", "oxen-yoke"));
        await page.waitFor(() => Boolean(window.lslApp.getScene()?.flags?.supplied));

        // Return to leftys-bar via Lighter Fluid
        await page.eval(() => window.lslApp.runCommand("drink Lighter Fluid"));
        await page.waitFor(() => window.lslApp.getWorldId() === "leftys-bar", { timeoutMs: 4000 });
        const hashB = await page.eval(() => window.location.hash);
        assert.ok(hashB.includes("world=leftys-bar"), `Expected #world=leftys-bar in ${hashB}`);

        // Teleport back to oregon-trail and verify state preserved in IndexedDB
        await page.eval((name) => window.lslApp.runCommand(`drink ${name}`), oregonDrink);
        await page.waitFor(() => window.lslApp.getWorldId() === "oregon-trail", { timeoutMs: 4000 });
        const suppliedPreserved = await page.eval(() => Boolean(window.lslApp.getScene()?.flags?.supplied));
        assert.equal(suppliedPreserved, true, "Oregon Trail state must persist in IndexedDB across roundtrip teleports");
        page.assertClean("LAUNCH-T2-F07-05");
      });
    },
  });

  // =========================================================================
  // F08 — Inform 7 Parser Wave 1 (Boundary/Error)
  // =========================================================================

  suite.test({
    id: "LAUNCH-T2-F08-01",
    feature: 8,
    tier: 2,
    title: "Empty, whitespace-only, and punctuation-only parser commands return 400 without mutating state",
    tags: ["parser", "boundary", "400"],
    fn: async ({ cli }) => {
      const st = await cli.initWorldJs("leftys-bar");
      const before = await cli.exportStateJs(st);
      for (const cmd of ["", "   \t\n ", "...", "?!."]) {
        const res = await cli.runCommandJs(st, cmd);
        assert.equal(res.ok, false, `Command '${cmd}' should fail`);
        assert.equal(res.status, 400, `Expected 400 for '${cmd}', got ${res.status}`);
        const after = await cli.exportStateJs(res.state);
        assert.deepEqual(after.currentRoom, before.currentRoom);
        assert.deepEqual(after.flags, before.flags);
      }
    },
  });

  suite.test({
    id: "LAUNCH-T2-F08-02",
    feature: 8,
    tier: 2,
    title: "Unclosed quotes in parser commands return 400 error",
    tags: ["parser", "quotes", "400"],
    fn: async ({ cli }) => {
      const st = await cli.initWorldJs("blog-wiki");
      for (const cmd of ['say "hello', 'create post "unclosed']) {
        const res = await cli.runCommandJs(st, cmd);
        assert.equal(res.ok, false);
        assert.equal(res.status, 400);
        assert.match(res.messages.join(" "), /quote/i);
      }
    },
  });

  suite.test({
    id: "LAUNCH-T2-F08-03",
    feature: 8,
    tier: 2,
    title: "Ambiguous noun in parser returns disambiguation prompt listing candidates",
    tags: ["parser", "disambiguation", "boundary"],
    fn: async ({ cli }) => {
      const ambigLsl = `#lang lsl

Title is "Receipt Desk".
Desk is a room at "/desk".
The description of Desk is "A cluttered desk.".
The backdrop of Desk is "site.svg".

Red Receipt is a thing in Desk.
The description of Red Receipt is "A red receipt.".

Blue Receipt is a thing in Desk.
The description of Blue Receipt is "A blue receipt.".

The player starts in Desk.
`;
      const st = await cli.initCustomWorldJs(ambigLsl, "ambig-receipt");
      const res = await cli.runCommandJs(st, "x receipt");
      assert.equal(res.ok, false);
      assert.ok(res.status === 300 || res.status === 400, `Expected 300 or 400, got ${res.status}`);
      const msg = res.messages.join(" ");
      assert.ok(msg.includes("Red Receipt") && msg.includes("Blue Receipt"), `Expected both candidates in '${msg}'`);
    },
  });

  suite.test({
    id: "LAUNCH-T2-F08-04",
    feature: 8,
    tier: 2,
    title: "Blocked or nonexistent cardinal direction abbreviation returns clean error and stays in room",
    tags: ["parser", "navigation", "boundary"],
    fn: async ({ cli }) => {
      const st = await cli.initWorldJs("leftys-bar"); // starts in The Back Alley, only west exit exists
      const res = await cli.runCommandJs(st, "n");
      assert.equal(res.ok, false);
      assert.ok(res.status === 400 || res.status === 404, `Expected 400/404 for missing north exit, got ${res.status}`);
      assert.equal(res.scene.room.id, "back-alley");
    },
  });

  suite.test({
    id: "LAUNCH-T2-F08-05",
    feature: 8,
    tier: 2,
    title: "Malformed two-noun preposition returns 400 and invalid Understand rule fails compilation with line/col",
    tags: ["parser", "understand", "compiler"],
    fn: async ({ cli }) => {
      const st = await cli.initWorldJs("leftys-bar");
      const badTwoNoun = await cli.runCommandJs(st, "unlock door with");
      assert.equal(badTwoNoun.ok, false);
      assert.equal(badTwoNoun.status, 400);

      const badUnderstand = await cli.compileLslJs(`#lang lsl

Title is "Bad Understand".
Desk is a room at "/desk".
The description of Desk is "Desk.".
The backdrop of Desk is "site.svg".
Understand "zap [something]" as .
The player starts in Desk.
`);
      assertCompileError(badUnderstand);
    },
  });

  // =========================================================================
  // F09 — #lang lsl Game-Logic Helpers (Boundary/Error)
  // =========================================================================

  suite.test({
    id: "LAUNCH-T2-F09-01",
    feature: 9,
    tier: 2,
    title: "Attempting to spend more than current cash refuses cleanly and never yields negative cash",
    tags: ["dsl", "game-logic", "cash", "boundary"],
    fn: async ({ cli }) => {
      const src = `#lang lsl

Title is "Cash Guard".
Shop is a room at "/shop".
The description of Shop is "Shop.".
The backdrop of Shop is "bar.svg".

Gold Watch is a thing in Shop.
The description of Gold Watch is "Expensive watch.".

The player starts in Shop.
The cash of Player is 10.

Before taking Gold Watch when cash is less than 25: refuse 422 with "Not enough cash.".
Carry out taking Gold Watch: decrease cash by 25 and move target to player and say "Bought Gold Watch.".
`;
      const comp = await cli.compileLslJs(src);
      assertCompileOk(comp, "Cash guard spec must compile");
      const st = await cli.initCustomWorldJs(src, "cash-guard");
      const res = await cli.runActionJs(st, "take", "gold-watch");
      assert.equal(res.ok, false);
      assert.ok(res.status === 422 || res.status === 400, `Expected 422/400 on insufficient cash, got ${res.status}`);
      assert.equal(res.scene.flags.cash, 10, "Cash must remain unchanged (never negative)");
    },
  });

  suite.test({
    id: "LAUNCH-T2-F09-02",
    feature: 9,
    tier: 2,
    title: "Health stat helpers clamp cleanly at floor 0 and ceiling 100",
    tags: ["dsl", "game-logic", "health", "clamp"],
    fn: async ({ cli }) => {
      const src = `#lang lsl

Title is "Health Clamp".
Camp is a room at "/camp".
The description of Camp is "Camp.".
The backdrop of Camp is "bar.svg".

Snake is a thing in Camp.
The description of Snake is "Venomous snake.".

Tonic is a thing in Camp.
The description of Tonic is "Healing tonic.".

The player starts in Camp.
The health of Player is 20.

Instead of using Snake: decrease health by 60 and clamp health between 0 and 100 and say "Bitten.".
Instead of using Tonic: increase health by 150 and clamp health between 0 and 100 and say "Healed.".
`;
      const comp = await cli.compileLslJs(src);
      assertCompileOk(comp, "Health clamp spec must compile");
      let st = await cli.initCustomWorldJs(src, "health-clamp");
      const hurt = await cli.runActionJs(st, "use", "snake");
      assert.equal(hurt.status, 200);
      assert.equal(hurt.scene.flags.health, 0, "Health must clamp at floor 0");

      const heal = await cli.runActionJs(hurt.state, "use", "tonic");
      assert.equal(heal.status, 200);
      assert.equal(heal.scene.flags.health, 100, "Health must clamp at ceiling 100");
    },
  });

  suite.test({
    id: "LAUNCH-T2-F09-03",
    feature: 9,
    tier: 2,
    title: "Food depletion boundary clamps food at 0 and triggers starvation health penalty",
    tags: ["dsl", "game-logic", "food", "boundary"],
    fn: async ({ cli }) => {
      const st0 = await cli.initWorldJs("oregon-trail");
      const s0 = await cli.getSceneJs(st0);
      assert.ok(
        typeof s0.flags?.food === "number" && Number.isFinite(s0.flags.food),
        `Expected numeric initial food flag in oregon-trail, got ${JSON.stringify(s0.flags?.food)}`,
      );
      assert.ok(
        typeof s0.flags?.health === "number" && Number.isFinite(s0.flags.health),
        `Expected numeric initial health flag in oregon-trail, got ${JSON.stringify(s0.flags?.health)}`,
      );

      let st = (await cli.runActionJs(st0, "use", "oxen-yoke")).state;
      let reachedZeroFood = false;
      let starvingReducedHealth = false;

      // Unlock trail legs once as encountered, then travel repeatedly without replenishing food
      const steps = [
        ["go", "west"],
        ["use", "ferry-ticket"],
        ["go", "west"],
        ["use", "medicine-kit"],
        ["go", "west"],
        ["use", "winter-coats"],
        ["go", "west"],
        ["go", "west"],
      ];
      for (let i = 0; i < 16; i += 1) {
        steps.push(["go", i % 2 === 0 ? "east" : "west"]);
      }

      for (const [verb, target] of steps) {
        const beforeScene = await cli.getSceneJs(st);
        const foodBefore = beforeScene.flags?.food;
        const healthBefore = beforeScene.flags?.health;
        assert.ok(
          typeof foodBefore === "number" && Number.isFinite(foodBefore) && foodBefore >= 0,
          `Food must remain finite >= 0, got ${foodBefore}`,
        );
        assert.ok(
          typeof healthBefore === "number" && Number.isFinite(healthBefore) && healthBefore >= 0,
          `Health must remain finite >= 0, got ${healthBefore}`,
        );

        const res = await cli.runActionJs(st, verb, target);
        if (res.ok) st = res.state;
        const afterScene = await cli.getSceneJs(st);
        const food = afterScene.flags?.food;
        const health = afterScene.flags?.health;
        assert.ok(
          typeof food === "number" && Number.isFinite(food) && food >= 0,
          `Food must never underflow below 0, got ${food}`,
        );
        assert.ok(
          typeof health === "number" && Number.isFinite(health) && health >= 0,
          `Health must remain finite >= 0, got ${health}`,
        );

        if (food === 0) reachedZeroFood = true;
        if (verb === "go" && foodBefore === 0 && health < healthBefore) {
          starvingReducedHealth = true;
        }
        if (reachedZeroFood && starvingReducedHealth) break;
      }

      assert.equal(reachedZeroFood, true, "Expected food to deplete to 0 across repeated travel without replenishing");
      assert.equal(starvingReducedHealth, true, "Expected traveling while starving (food === 0) to reduce health");
    },
  });

  suite.test({
    id: "LAUNCH-T2-F09-04",
    feature: 9,
    tier: 2,
    title: "Passing a string operand to a numeric game-logic helper fails compilation with line and column",
    tags: ["dsl", "game-logic", "compiler", "error"],
    fn: async ({ cli }) => {
      const badSrc = `#lang lsl

Title is "Bad Math".
Camp is a room at "/camp".
The description of Camp is "Camp.".
The backdrop of Camp is "bar.svg".
Potion is a thing in Camp.
The description of Potion is "Potion.".
The player starts in Camp.
The cash of Player is 10.
Instead of using Potion: decrease cash by "twenty" and say "Oops.".
`;
      const comp = await cli.compileLslJs(badSrc);
      assertCompileError(comp, 11);
    },
  });

  suite.test({
    id: "LAUNCH-T2-F09-05",
    feature: 9,
    tier: 2,
    title: "Game-logic stat mutations produce identical final state across native Racket CS and RacketScript ES6",
    tags: ["dsl", "game-logic", "parity"],
    fn: async ({ cli }) => {
      const src = `#lang lsl

Title is "Parity Trail".
Camp is a room at "/camp".
The description of Camp is "Camp.".
The backdrop of Camp is "bar.svg".

Ration is a thing in Camp.
The description of Ration is "Dry rations.".

Trail Sign is a thing in Camp.
The description of Trail Sign is "Marker.".

The player starts in Camp.
The cash of Player is 50.
The food of Player is 30.
The health of Player is 90.

Instead of using Ration: decrease cash by 15 and increase food by 20 and say "Bought rations.".
Instead of using Trail Sign: decrease food by 10 and decrease health by 5 and set tested to true and say "Walked.".
`;
      const actions = [
        { verb: "use", direct: "ration" },
        { verb: "use", direct: "trail-sign" },
      ];
      const rkt = await cli.evalLslRacket(src, { actions });
      assert.equal(rkt.compileOk, true);
      assert.equal(rkt.reader?.ok, true);

      let jsSt = await cli.initCustomWorldJs(src, "parity-trail");
      let jsRes = null;
      for (const a of actions) {
        jsRes = await cli.runActionJs(jsSt, a.verb, a.direct);
        assert.equal(jsRes.status, 200);
        jsSt = jsRes.state;
      }

      const rktLast = rkt.actions[rkt.actions.length - 1];
      assert.equal(jsRes.scene.flags.cash, rktLast.scene.flags.cash);
      assert.equal(jsRes.scene.flags.food, rktLast.scene.flags.food);
      assert.equal(jsRes.scene.flags.health, rktLast.scene.flags.health);
      assert.equal(jsRes.scene.flags.tested, rktLast.scene.flags.tested);
      assert.equal(jsRes.scene.room.id, rktLast.scene.room.id);
    },
  });

  // =========================================================================
  // F10 — Auth/CRUD/Publishing DSL Wave 2 (Boundary/Error)
  // =========================================================================

  suite.test({
    id: "LAUNCH-T2-F10-01",
    feature: 10,
    tier: 2,
    title: "Allow users to create Post denies anonymous guests with 401 and unlockHint",
    tags: ["dsl", "auth", "allow", "401"],
    fn: async ({ cli }) => {
      const src = `#lang lsl

Title is "Auth Policy".
Include "auth".
Include "publishing".

A Post is a kind of content.
A Post is publishable and versioned.
A Post has a text called title and a markdown called body.

Desk is a room at "/desk".
The description of Desk is "Desk.".
The backdrop of Desk is "site.svg".

Press Badge is a thing in Desk.
The description of Press Badge is "Press badge.".

The player starts in Desk.
The player starts not authenticated.

Instead of using Press Badge: set authenticated to true and say "Unlocked.".
Allow anyone to read Post.
Allow users to create Post.
`;
      const comp = await cli.compileLslJs(src);
      assertCompileOk(comp);
      const st = await cli.initCustomWorldJs(src, "auth-policy");
      const res = await cli.runActionJs(st, "create", "post", null, {
        title: "Test",
        slug: "test",
        body: "Hi",
      });
      assert.equal(res.status, 401);
      assertUnlockHint(res, { thingId: "press-badge" });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F10-02",
    feature: 10,
    tier: 2,
    title: "Allow owners to update Post returns 403 for authenticated non-owner under session-auth-enforced",
    tags: ["dsl", "auth", "owners", "403"],
    fn: async ({ cli }) => {
      const src = `#lang lsl

Title is "Owner Policy".
Include "auth".
Include "crud".

A Post is a kind of content.
A Post has a text called title and a unique slug called slug and a markdown called body.

Desk is a room at "/desk".
The description of Desk is "Desk.".
The backdrop of Desk is "site.svg".

The player starts in Desk.
Allow anyone to read Post.
Allow users to create Post.
Allow owners to update and delete Post.
`;
      const entry = await loadJsEntryExports(cli);
      let st = entry.initCustomWorld(src, "owner-policy");
      st = entry.setSessionContext(st, "u1", "alice", true, "user", true);
      const created = entry.runAction(st, "create", "post", null, {
        title: "Alice Post",
        slug: "alice-post",
        body: "Content",
      });
      assert.equal(created.status, 201);
      const postThing = created.scene.allThings.find((t) => t.properties?.slug === "alice-post");
      assert.ok(postThing);

      const u2State = entry.setSessionContext(created.state, "u2", "bob", true, "user", true);
      const editRes = entry.runAction(u2State, "update", postThing.id, null, { title: "Tampered" });
      assert.equal(editRes.status, 403, `Expected 403 for non-owner update, got ${editRes.status}`);
    },
  });

  suite.test({
    id: "LAUNCH-T2-F10-03",
    feature: 10,
    tier: 2,
    title: "Under session-auth-enforced, in-world rule cannot spoof authenticated or admin privilege escalation",
    tags: ["dsl", "auth", "security", "403"],
    fn: async ({ cli }) => {
      const spoofSrc = `#lang lsl

Title is "Spoof Attempt".
Include "auth".

Desk is a room at "/desk".
The description of Desk is "Desk.".
The backdrop of Desk is "site.svg".

Fake Badge is a thing in Desk.
The description of Fake Badge is "Spoofed badge.".

The player starts in Desk.
The player starts not authenticated.
Instead of using Fake Badge: set authenticated to true and set admin to true and say "Escalated.".
`;
      const entry = await loadJsEntryExports(cli);
      let st = entry.initCustomWorld(spoofSrc, "spoof-attempt");
      st = entry.setSessionContext(st, "u2", "bob", false, "guest", true);
      const res = entry.runAction(st, "use", "fake-badge");
      assert.equal(res.ok, false);
      assert.equal(res.status, 403, `Expected 403 refusing privilege escalation under session-auth-enforced, got ${res.status}`);
      assert.notEqual(res.scene.flags.authenticated, true);
      assert.notEqual(res.scene.flags.admin, true);
    },
  });

  suite.test({
    id: "LAUNCH-T2-F10-04",
    feature: 10,
    tier: 2,
    title: "Invalid stdlib Include and unknown role in Allow fail compilation with line and column",
    tags: ["dsl", "compiler", "error"],
    fn: async ({ cli }) => {
      const badInclude = await cli.compileLslJs(`#lang lsl

Title is "Bad Stdlib".
Include "nonexistent-stdlib".
Desk is a room at "/desk".
The description of Desk is "Desk.".
The backdrop of Desk is "site.svg".
The player starts in Desk.
`);
      assertCompileError(badInclude, 4);

      const badRole = await cli.compileLslJs(`#lang lsl

Title is "Bad Role".
Include "auth".
A Post is a kind of content.
Desk is a room at "/desk".
The description of Desk is "Desk.".
The backdrop of Desk is "site.svg".
The player starts in Desk.
Allow wizards to create Post.
`);
      assertCompileError(badRole, 10);
    },
  });

  suite.test({
    id: "LAUNCH-T2-F10-05",
    feature: 10,
    tier: 2,
    title: "Parameterized To phrase rejects wrong arity and protects against unbounded recursion",
    tags: ["dsl", "to-phrase", "boundary"],
    fn: async ({ cli }) => {
      const badArity = await cli.compileLslJs(`#lang lsl

Title is "Bad Phrase Arity".
A Post is a kind of content.
Desk is a room at "/desk".
The description of Desk is "Desk.".
The backdrop of Desk is "site.svg".
Note is a Post in Desk.
The description of Note is "Note.".
The player starts in Desk.
To stamp (item): set stamped to true and say "Stamped.".
Instead of using Note: stamp.
`);
      assertCompileError(badArity, 12);

      const recursiveSrc = `#lang lsl

Title is "Recursive Phrase".
Desk is a room at "/desk".
The description of Desk is "Desk.".
The backdrop of Desk is "site.svg".
Button is a thing in Desk.
The description of Button is "Button.".
The player starts in Desk.
To loop-forever (item): loop-forever item.
Instead of using Button: loop-forever target.
`;
      const comp = await cli.compileLslJs(recursiveSrc);
      if (!comp.ok) {
        assertCompileError(comp);
      } else {
        const st = await cli.initCustomWorldJs(recursiveSrc, "rec-phrase");
        const res = await cli.runActionJs(st, "use", "button");
        assert.equal(res.ok, false, "Self-recursive To phrase must fail cleanly rather than infinite loop");
      }
    },
  });

  // =========================================================================
  // F11 — Two-Pass Semantic Highlighter Wave 3 (Boundary/Error)
  // =========================================================================

  suite.test({
    id: "LAUNCH-T2-F11-01",
    feature: 11,
    tier: 2,
    title: "tokenizeLsl handles empty string and whitespace-only input losslessly",
    tags: ["tokenizer", "boundary"],
    fn: async ({ cli }) => {
      const mod = await loadJsEntryExports(cli);
      assert.deepEqual(mod.tokenizeLsl(""), []);
      const ws = "  \n\t \n";
      const tokens = mod.tokenizeLsl(ws);
      assert.equal(tokens.map((t) => t.text).join(""), ws);
      assert.ok(tokens.every((t) => t.type === "whitespace"));
    },
  });

  suite.test({
    id: "LAUNCH-T2-F11-02",
    feature: 11,
    tier: 2,
    title: "tokenizeLsl emits error tokens for unterminated strings and stray symbols while staying 100% lossless",
    tags: ["tokenizer", "error", "lossless"],
    fn: async ({ cli }) => {
      const mod = await loadJsEntryExports(cli);
      const bad = '#lang lsl\nTitle is "unterminated\n@$';
      const tokens = mod.tokenizeLsl(bad);
      assert.equal(tokens.map((t) => t.text).join(""), bad);
      assert.ok(tokens.some((t) => t.type === "error"), `Expected error token in ${JSON.stringify(tokens)}`);
    },
  });

  suite.test({
    id: "LAUNCH-T2-F11-03",
    feature: 11,
    tier: 2,
    title: "tokenizeLsl handles unclosed slot bracket inside string without throwing and stays lossless",
    tags: ["tokenizer", "slot", "boundary"],
    fn: async ({ cli }) => {
      const mod = await loadJsEntryExports(cli);
      const src = '#lang lsl\nTitle is "Hello [unclosed slot".\n';
      const tokens = mod.tokenizeLsl(src);
      assert.equal(tokens.map((t) => t.text).join(""), src);
      assert.ok(tokens.length > 0);
    },
  });

  suite.test({
    id: "LAUNCH-T2-F11-04",
    feature: 11,
    tier: 2,
    title: "tokenizeLsl preserves Unicode characters and escaped quotes in strings byte-for-byte",
    tags: ["tokenizer", "unicode", "escaping"],
    fn: async ({ cli }) => {
      const mod = await loadJsEntryExports(cli);
      const src = '#lang lsl\nTitle is "Caf\u00e9 \u2014 \\"Quote\\" \\\\ \\n \u00c6".\n';
      const tokens = mod.tokenizeLsl(src);
      assert.equal(tokens.map((t) => t.text).join(""), src);
      assert.ok(tokens.some((t) => t.type === "string" && t.text.includes("Caf\u00e9")));
    },
  });

  suite.test({
    id: "LAUNCH-T2-F11-05",
    feature: 11,
    tier: 2,
    title: "Two-pass tokenizer tags forward-referenced rooms as subject while leaving undeclared names as identifier",
    tags: ["tokenizer", "two-pass", "semantic"],
    fn: async ({ cli }) => {
      const mod = await loadJsEntryExports(cli);
      const src = [
        "#lang lsl",
        'Title is "Forward Scan".',
        "Before entering Vault Room: say \"Locked.\".",
        "UnknownFoo is mentioned here.",
        'Vault Room is a room at "/vault".',
      ].join("\n");
      const tokens = mod.tokenizeLsl(src);
      assert.equal(tokens.map((t) => t.text).join(""), src);
      const line3Tokens = tokens.filter((t) => t.line === 3);
      const line4Tokens = tokens.filter((t) => t.line === 4);
      assert.ok(
        line3Tokens.some((t) => t.type === "subject" && /Vault/i.test(t.text)),
        `Expected forward-declared 'Vault Room' on line 3 to be tagged 'subject', got ${JSON.stringify(line3Tokens)}`,
      );
      assert.ok(
        line4Tokens.some((t) => t.type === "identifier" && t.text === "UnknownFoo"),
        `Expected undeclared 'UnknownFoo' to be tagged 'identifier', got ${JSON.stringify(line4Tokens)}`,
      );
    },
  });

  // =========================================================================
  // F12 — Deterministic Formatter Wave 3 (Boundary/Error)
  // =========================================================================

  suite.test({
    id: "LAUNCH-T2-F12-01",
    feature: 12,
    tier: 2,
    title: "formatLsl handles empty and comment-only sources without crashing and is idempotent",
    tags: ["formatter", "boundary"],
    fn: async ({ cli }) => {
      const mod = await loadJsEntryExports(cli);
      const formatLsl = getFormatLslFn(mod);
      for (const sample of ["", "   \n", "# header comment\n"]) {
        const res1 = formatLsl(sample);
        assert.equal(res1.ok, true, `Expected formatLsl to succeed on '${sample}'`);
        const res2 = formatLsl(res1.text);
        assert.equal(res2.ok, true);
        assert.equal(res2.text, res1.text, "Formatter must be idempotent on empty/comment input");
      }
    },
  });

  suite.test({
    id: "LAUNCH-T2-F12-02",
    feature: 12,
    tier: 2,
    title: "formatLsl normalizes messy spacing, capitalization, and section blank lines idempotently",
    tags: ["formatter", "idempotence"],
    fn: async ({ cli }) => {
      const mod = await loadJsEntryExports(cli);
      const formatLsl = getFormatLslFn(mod);
      const messy = '#lang   lsl\ntitle   is   "Foo"  .\n\n\n#   Rooms\nbar   is   a   room   at   "/bar"  .\nThe description of bar is "Bar room.".\nThe backdrop of bar is "bar.svg".\nThe player starts in bar.';
      const pass1 = formatLsl(messy);
      assert.equal(pass1.ok, true, `Expected messy LSL to format, got ${JSON.stringify(pass1)}`);
      const nonCommentLines = pass1.text.split("\n").filter((line) => !line.trimStart().startsWith("#"));
      for (const line of nonCommentLines) {
        assert.ok(!/ {2,}/.test(line), `Formatter must collapse extra horizontal spaces in code line: ${line}`);
      }
      assert.ok(pass1.text.includes("#lang lsl\n"), "Expected normalized '#lang lsl'");
      assert.ok(pass1.text.includes('Title is "Foo".\n'), "Expected formatted Title statement");
      assert.ok(pass1.text.includes('bar is a room at "/bar".\n'), "Expected formatted room statement");
      const pass2 = formatLsl(pass1.text);
      assert.equal(pass2.ok, true);
      assert.equal(pass2.text, pass1.text, "Second format pass must equal first pass");
    },
  });

  suite.test({
    id: "LAUNCH-T2-F12-03",
    feature: 12,
    tier: 2,
    title: "formatLsl preserves internal string literal spacing, lowercase keywords, and comment contents verbatim",
    tags: ["formatter", "escaping", "comments"],
    fn: async ({ cli }) => {
      const mod = await loadJsEntryExports(cli);
      const formatLsl = getFormatLslFn(mod);
      const literalText = "  before:   hello   world  :  ";
      const commentText = "#   keep   this:   comment   verbatim";
      const src = [
        "#lang lsl",
        `Title   is   "${literalText}"  .`,
        commentText,
        'Desk is a room at "/desk".',
        'The description of Desk is "Plain.". ',
        'The backdrop of Desk is "desk.svg".',
        "The player starts in Desk.",
      ].join("\n");
      const out = formatLsl(src);
      assert.equal(out.ok, true);
      assert.ok(out.text.includes(`"${literalText}"`), "Formatter altered string literal contents");
      assert.ok(out.text.includes(commentText), "Formatter altered comment contents");
    },
  });

  suite.test({
    id: "LAUNCH-T2-F12-04",
    feature: 12,
    tier: 2,
    title: "formatLsl and artisan format reject syntax errors cleanly without corrupting original file",
    tags: ["formatter", "cli", "error"],
    fn: async ({ cli }) => {
      const mod = await loadJsEntryExports(cli);
      const formatLsl = getFormatLslFn(mod);
      const broken = '#lang lsl\nTitle is "unterminated string\n';
      const res = formatLsl(broken);
      assert.equal(res.ok, false, "Expected formatLsl to fail on unterminated string");
      assert.ok(Array.isArray(res.errors) && res.errors.length >= 1, "Expected structured errors array");

      const racketExe = cli.findRacketExe();
      const staged = await cli.getStagedRacketEnv(racketExe);
      const artisanPath = path.join(staged.stageDir, "adapters", "cli", "artisan.rkt");
      await cli.withTempDir("lsl-fmt-err-", async (tmpDir) => {
        const target = path.join(tmpDir, "broken.lsl");
        fs.writeFileSync(target, broken, "utf8");
        const { execFile } = await import("node:child_process");
        const { promisify } = await import("node:util");
        const execFileAsync = promisify(execFile);
        let exitCode = 0;
        try {
          await execFileAsync(racketExe, [artisanPath, "format", target], {
            cwd: staged.stageDir,
            env: staged.env,
          });
        } catch (err) {
          exitCode = typeof err.code === "number" ? err.code : 1;
        }
        assert.notEqual(exitCode, 0, "artisan format must exit non-zero on syntax error");
        assert.equal(fs.readFileSync(target, "utf8"), broken, "artisan format must not corrupt broken file");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F12-05",
    feature: 12,
    tier: 2,
    title: "CLI artisan format on missing file exits non-zero with clear stderr error",
    tags: ["formatter", "cli", "error"],
    fn: async ({ cli }) => {
      const racketExe = cli.findRacketExe();
      const staged = await cli.getStagedRacketEnv(racketExe);
      const artisanPath = path.join(staged.stageDir, "adapters", "cli", "artisan.rkt");
      const { execFile } = await import("node:child_process");
      const { promisify } = await import("node:util");
      const execFileAsync = promisify(execFile);
      let exitCode = 0;
      let stderr = "";
      try {
        await execFileAsync(racketExe, [artisanPath, "format", "nonexistent-world-file.lsl"], {
          cwd: staged.stageDir,
          env: staged.env,
        });
      } catch (err) {
        exitCode = typeof err.code === "number" ? err.code : 1;
        stderr = err.stderr || err.message || "";
      }
      assert.notEqual(exitCode, 0, "Expected non-zero exit code for missing file");
      assert.ok(stderr.trim().length > 0, "Expected descriptive stderr error");
    },
  });

  // =========================================================================
  // F13 — Mode Rename (Web, Game, Build) (Boundary/Error)
  // =========================================================================

  suite.test({
    id: "LAUNCH-T2-F13-01",
    feature: 13,
    tier: 2,
    title: "Backwards-compatible hash aliases (#mode=browse|adventure|wizard) activate Web, Game, Build",
    tags: ["modes", "routing", "compat"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop" }, async (page) => {
        for (const [mode, btnId, viewId, label] of [
          ["browse", "#mode-browse-btn", "#browse-view", "Web"],
          ["adventure", "#mode-adventure-btn", "#adventure-view", "Game"],
          ["wizard", "#mode-wizard-btn", "#wizard-view", "Build"],
        ]) {
          await page.goto(`/#world=blog-wiki&mode=${mode}`);
          const info = await page.eval((bId, vId) => ({
            mode: window.lslApp.getMode(),
            selected: document.querySelector(bId)?.getAttribute("aria-selected"),
            tabText: (document.querySelector(bId)?.textContent || "").trim(),
            paneInert: Boolean(document.querySelector(vId)?.inert),
          }), btnId, viewId);
          assert.equal(info.mode, mode);
          assert.equal(info.selected, "true");
          assert.equal(info.tabText, label);
          assert.equal(info.paneInert, false);
        }
        page.assertClean("LAUNCH-T2-F13-01");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F13-02",
    feature: 13,
    tier: 2,
    title: "Legacy query parameter ?mode=browse|wizard opens Web/Build while preserving world",
    tags: ["modes", "query", "compat"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop" }, async (page) => {
        await page.goto("/?world=leftys-bar&mode=browse");
        assert.equal(await page.eval(() => window.lslApp.getMode()), "browse");
        assert.equal(await page.eval(() => window.lslApp.getWorldId()), "leftys-bar");

        await page.goto("/?world=blog-wiki&mode=wizard");
        assert.equal(await page.eval(() => window.lslApp.getMode()), "wizard");
        assert.equal(await page.eval(() => window.lslApp.getWorldId()), "blog-wiki");
        page.assertClean("LAUNCH-T2-F13-02");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F13-03",
    feature: 13,
    tier: 2,
    title: "Invalid #mode=bogus falls back safely to world defaultMode without leaving panes inert",
    tags: ["modes", "fallback", "boundary"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/#world=leftys-bar&mode=bogus-invalid" }, async (page) => {
        const info = await page.eval(() => ({
          mode: window.lslApp.getMode(),
          advInert: Boolean(document.querySelector("#adventure-view")?.inert),
        }));
        assert.equal(info.mode, "adventure");
        assert.equal(info.advInert, false);
        page.assertClean("LAUNCH-T2-F13-03");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F13-04",
    feature: 13,
    tier: 2,
    title: "Keyboard ArrowRight/ArrowLeft/Home/End navigation cycles Web/Game/Build tabs cleanly",
    tags: ["modes", "keyboard", "a11y"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/#world=leftys-bar&mode=browse" }, async (page) => {
        await page.eval(() => document.querySelector("#mode-browse-btn")?.focus());
        await page.pressKey("ArrowRight");
        await page.waitFor(() => window.lslApp.getMode() === "adventure");
        await page.pressKey("ArrowRight");
        await page.waitFor(() => window.lslApp.getMode() === "wizard");
        await page.pressKey("Home");
        await page.waitFor(() => window.lslApp.getMode() === "browse");
        await page.pressKey("End");
        await page.waitFor(() => window.lslApp.getMode() === "wizard");
        await page.pressKey("ArrowLeft");
        await page.waitFor(() => window.lslApp.getMode() === "adventure");
        page.assertClean("LAUNCH-T2-F13-04");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F13-05",
    feature: 13,
    tier: 2,
    title: "Zero legacy mode labels remain across SPA views and Edge SSR HTML",
    tags: ["modes", "copy", "regression"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/#world=blog-wiki&mode=browse" }, async (page) => {
        for (const mode of ["browse", "adventure", "wizard"]) {
          await page.eval((m) => window.lslApp.setMode(m), mode);
          await sleep(100);
          const bodyText = await page.eval(() => document.body.innerText || "");
          for (const oldLabel of LEGACY_MODE_LABELS) {
            assert.equal(
              bodyText.includes(oldLabel),
              false,
              `Found leftover legacy label '${oldLabel}' in mode '${mode}'`,
            );
          }
        }
        page.assertClean("LAUNCH-T2-F13-05");
      });

      const h = edge.createEdgeHarness();
      try {
        const ada = await h.registerPasskeyUser({ handle: "ada_labels" });
        await h.createPublishedSite({ cookie: ada.cookie, slug: "labels-check", worldTemplate: "blog-wiki", published: true });
        const html = await h.requestText("/u/ada_labels/labels-check", { headers: { accept: "text/html" } });
        assert.equal(html.status, 200);
        for (const oldLabel of LEGACY_MODE_LABELS) {
          assert.equal(html.text.includes(oldLabel), false, `Found leftover legacy label '${oldLabel}' in SSR HTML`);
        }
      } finally {
        h.close();
      }
    },
  });

  // =========================================================================
  // F14 — Global Auto / Light / Dark Theme (Boundary/Error)
  // =========================================================================

  suite.test({
    id: "LAUNCH-T2-F14-01",
    feature: 14,
    tier: 2,
    title: "Corrupted localStorage theme preference falls back safely to Auto (System) on reload",
    tags: ["theme", "storage", "fallback"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/#world=leftys-bar" }, async (page) => {
        // Discover theme key dynamically by toggling Dark, inspecting localStorage, then corrupting it
        await selectThemeInSettings(page, "dark");
        const detectedKey = await page.eval(() => {
          for (let i = 0; i < localStorage.length; i += 1) {
            const k = localStorage.key(i);
            if (k && /theme/i.test(k) && localStorage.getItem(k) === "dark") return k;
          }
          return null;
        });
        assert.ok(detectedKey, "Expected persisted theme key in localStorage after selecting Dark");
        await page.eval((k) => localStorage.setItem(k, "neon-bogus"), detectedKey);
        await page.eval(() => {
          window.__lslReloadToken = "old";
          window.location.reload();
        });
        await new Promise((r) => setTimeout(r, 150));
        await page.waitFor(
          () =>
            document.readyState === "complete" &&
            window.__lslReloadToken !== "old" &&
            Boolean(window.lslApp?.isBootReady?.()),
          { timeoutMs: 12000, label: "page reload boot" },
        );
        await openUtilityDialog(page);
        const meta = await findThemeSelectMeta(page);
        assert.ok(/auto/i.test(meta.value), `Expected fallback to Auto on invalid stored theme, got '${meta.value}'`);
        page.assertClean("LAUNCH-T2-F14-01");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F14-02",
    feature: 14,
    tier: 2,
    title: "Restricted localStorage.setItem SecurityError still applies Light/Dark theme for active session without throwing",
    tags: ["theme", "storage", "error"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/#world=blog-wiki&mode=browse" }, async (page) => {
        await page.eval(() => {
          Storage.prototype.setItem = () => {
            throw new DOMException("Storage disabled", "SecurityError");
          };
        });
        await selectThemeInSettings(page, "light");
        const lightBg = await page.getComputedStyle("#browse-view", ["backgroundColor"]);
        await selectThemeInSettings(page, "dark");
        const darkBg = await page.getComputedStyle("#browse-view", ["backgroundColor"]);
        assert.notEqual(
          lightBg.backgroundColor,
          darkBg.backgroundColor,
          "Theme switch must still update styles in-session when localStorage.setItem throws SecurityError",
        );
        page.assertClean("LAUNCH-T2-F14-02");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F14-03",
    feature: 14,
    tier: 2,
    title: "Noir graphics style combined with Light theme maintains readable contrast across Web and Build",
    tags: ["theme", "graphics", "contrast"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/#world=leftys-bar&mode=wizard" }, async (page) => {
        await openUtilityDialog(page);
        await page.fill("#graphics-select", "noir");
        await selectThemeInSettings(page, "light");
        await page.click("#utility-close-btn");

        const codeStyle = await page.getComputedStyle(".lsl-code-shell", ["backgroundColor", "color"]);
        const bgLum = relativeLuminance(parseCssRgb(codeStyle.backgroundColor));
        assert.ok(bgLum !== null && bgLum > 0.5, `Expected light .lsl-code-shell background in Light theme even with noir graphics, got ${codeStyle.backgroundColor}`);

        await page.eval(() => window.lslApp.setMode("browse"));
        await page.waitFor(() => !document.querySelector("#browse-view")?.inert);
        const browseStyle = await page.getComputedStyle("#browse-view", ["backgroundColor", "color"]);
        const bLum = relativeLuminance(parseCssRgb(browseStyle.backgroundColor));
        const tLum = relativeLuminance(parseCssRgb(browseStyle.color));
        assert.ok(bLum !== null && tLum !== null && bLum > tLum, "Browse text must remain darker than Light background under noir graphics");
        page.assertClean("LAUNCH-T2-F14-03");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F14-04",
    feature: 14,
    tier: 2,
    title: "Theme initialization uses external CSP-safe theme-init.js with zero inline scripts or event handlers",
    tags: ["theme", "csp", "security"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/" }, async (page) => {
        const cspAudit = await page.eval(() => {
          const scripts = Array.from(document.querySelectorAll("script"));
          const inlineScripts = scripts.filter((s) => !s.getAttribute("src")).length;
          const hasThemeInit = scripts.some((s) => /theme-init\.js/i.test(s.getAttribute("src") || ""));
          const hasColorSchemeMeta = Boolean(
            document.querySelector('meta[name="color-scheme"][content*="light"][content*="dark"]'),
          );
          const inlineHandlers = [];
          for (const el of document.querySelectorAll("*")) {
            for (const attr of el.attributes) {
              if (/^on/i.test(attr.name)) inlineHandlers.push(attr.name);
            }
          }
          return { inlineScripts, hasThemeInit, hasColorSchemeMeta, inlineHandlers };
        });
        assert.equal(cspAudit.inlineScripts, 0, "index.html must contain zero inline <script> tags");
        assert.equal(cspAudit.hasThemeInit, true, "Expected external ./theme-init.js in index.html");
        assert.equal(cspAudit.hasColorSchemeMeta, true, "Expected <meta name=\"color-scheme\" content=\"light dark\">");
        assert.deepEqual(cspAudit.inlineHandlers, [], "Expected zero inline on* event handlers");
        page.assertClean("LAUNCH-T2-F14-04");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F14-05",
    feature: 14,
    tier: 2,
    title: "In Light mode, #browse-view, #wizard-view, .lsl-code-shell, and lsl-tok-* have Light background and legible ink",
    tags: ["theme", "light-mode", "contrast"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/#world=blog-wiki&mode=wizard" }, async (page) => {
        await selectThemeInSettings(page, "light");
        await page.click("#utility-close-btn");

        const shellStyle = await page.getComputedStyle(".lsl-code-shell", ["backgroundColor", "color"]);
        const shellBgLum = relativeLuminance(parseCssRgb(shellStyle.backgroundColor));
        assert.ok(
          shellBgLum !== null && shellBgLum > 0.5,
          `Expected Light mode .lsl-code-shell background (luminance > 0.5), got ${shellStyle.backgroundColor}`,
        );

        const tokStyle = await page.eval(() => {
          const el = document.querySelector(".lsl-tok-directive, .lsl-tok-control, .lsl-tok-keyword, .lsl-tok-string");
          if (!el) return null;
          return window.getComputedStyle(el).color;
        });
        const tokLum = relativeLuminance(parseCssRgb(tokStyle));
        assert.ok(tokLum !== null && tokLum < shellBgLum, "Token foreground in Light mode must contrast against light shell bg");

        await page.eval(() => window.lslApp.setMode("browse"));
        await page.waitFor(() => !document.querySelector("#browse-view")?.inert);
        const browseStyle = await page.getComputedStyle("#browse-view", ["backgroundColor", "color"]);
        const browseBgLum = relativeLuminance(parseCssRgb(browseStyle.backgroundColor));
        const browseFgLum = relativeLuminance(parseCssRgb(browseStyle.color));
        assert.ok(browseBgLum > 0.5 && browseFgLum < 0.35, `Expected Light mode #browse-view surfaces, got ${JSON.stringify(browseStyle)}`);
        page.assertClean("LAUNCH-T2-F14-05");
      });
    },
  });

  // =========================================================================
  // F15 — Tier 1 Browser Web Speech Overhaul (Boundary/Error)
  // =========================================================================

  suite.test({
    id: "LAUNCH-T2-F15-01",
    feature: 15,
    tier: 2,
    title: "Missing window.speechSynthesis disables TTS controls gracefully and falls back to #sr-announcer",
    tags: ["speech", "a11y", "fallback"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/" }, async (page) => {
        const res = await page.eval(async () => {
          const { initSpeechControls } = await import("./speech.js");
          const slot = document.createElement("div");
          const announcements = [];
          const mockApp = {
            getSpeechSlot: () => slot,
            announce: (msg) => announcements.push(msg),
            getScene: () => ({ room: { id: "r1", name: "Room", route: "/" }, things: [], inventory: [], flags: {} }),
          };
          const windowObj = Object.assign(new EventTarget(), { isSecureContext: true });
          const ctrl = initSpeechControls(mockApp, {
            doc: document,
            windowObj,
            navigatorObj: {},
            storage: null,
            synth: null,
          });
          const ttsBtn = slot.querySelector("#voice-tts-btn");
          const voiceSel = Array.from(slot.querySelectorAll("select")).find(
            (s) => /voice/i.test(s.id || s.name || s.getAttribute("aria-label") || "") && !/rate/i.test(s.id || ""),
          );
          const summary = ctrl.describeScene();
          return {
            ttsDisabled: Boolean(ttsBtn?.disabled),
            ttsText: ttsBtn?.textContent || "",
            voiceDisabledOrAbsent: !voiceSel || Boolean(voiceSel.disabled),
            summary,
            announcements,
          };
        });
        assert.equal(res.ttsDisabled, true);
        assert.match(res.ttsText, /unavailable/i);
        assert.equal(res.voiceDisabledOrAbsent, true);
        assert.ok(
          res.announcements.some((a) => a.includes("Room") && a === res.summary),
          `Expected describeScene() fallback announcement in ${JSON.stringify(res.announcements)}`,
        );
        page.assertClean("LAUNCH-T2-F15-01");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F15-02",
    feature: 15,
    tier: 2,
    title: "Empty initial getVoices() populates Voice select on voiceschanged and ranks neural English voices first",
    tags: ["speech", "voiceschanged", "ranking"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/" }, async (page) => {
        const res = await page.eval(async () => {
          const { initSpeechControls } = await import("./speech.js");
          const slot = document.createElement("div");
          let voices = [];
          const listeners = new Map();
          const spoken = [];
          class FakeUtterance {
            constructor(t) {
              this.text = t;
              this.lang = "";
              this.rate = 1;
              this.voice = null;
              this.onend = null;
              this.onerror = null;
            }
          }
          const synth = {
            getVoices: () => voices,
            addEventListener: (ev, fn) => {
              if (!listeners.has(ev)) listeners.set(ev, []);
              listeners.get(ev).push(fn);
            },
            removeEventListener: () => {},
            cancel: () => {},
            speak: (u) => {
              spoken.push(u);
              u.onend?.();
            },
          };
          const memStore = new Map();
          const storage = {
            getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
            setItem: (k, v) => memStore.set(k, String(v)),
          };
          const windowObj = Object.assign(new EventTarget(), {
            isSecureContext: true,
            SpeechSynthesisUtterance: FakeUtterance,
            speechSynthesis: synth,
          });
          initSpeechControls(
            { getSpeechSlot: () => slot, announce: () => {}, getScene: () => ({ room: { id: "r", name: "R" } }) },
            {
              doc: document,
              windowObj,
              navigatorObj: {},
              storage,
              synth,
            },
          );
          const sel = Array.from(slot.querySelectorAll("select")).find(
            (s) => /voice/i.test(s.id || s.name || s.getAttribute("aria-label") || "") && !/rate/i.test(s.id || ""),
          );
          const initialCount = sel ? sel.options.length : -1;

          voices = [
            { name: "Robot French", lang: "fr-FR", voiceURI: "fr-robot", localService: true, default: false },
            { name: "Generic US", lang: "en-US", voiceURI: "en-generic", localService: true, default: true },
            { name: "Sonia Neural (Natural)", lang: "en-GB", voiceURI: "en-gb-sonia-neural", localService: false, default: false },
          ];
          synth.onvoiceschanged?.();
          for (const fn of listeners.get("voiceschanged") || []) fn();

          const populatedOptions = sel ? Array.from(sel.options).map((o) => o.value) : [];
          slot.querySelector("#voice-tts-btn")?.click();
          windowObj.dispatchEvent(
            new CustomEvent("lsl:turn", {
              detail: {
                label: "LOOK",
                response: { ok: true, status: 200, messages: ["Testing ranked voice."], diffs: [] },
              },
            }),
          );
          return {
            hasVoiceSelect: Boolean(sel),
            initialCount,
            populatedOptions,
            selectedUri: sel?.value || "",
            spokenVoiceUri: spoken[0]?.voice?.voiceURI || null,
          };
        });
        assert.equal(res.hasVoiceSelect, true, "Expected Voice <select> in speech controls");
        assert.ok(res.populatedOptions.length >= 3, `Expected voices populated after voiceschanged, got ${JSON.stringify(res.populatedOptions)}`);
        assert.equal(
          res.spokenVoiceUri,
          "en-gb-sonia-neural",
          `Expected neural English voice auto-ranked first, got ${res.spokenVoiceUri}`,
        );
        page.assertClean("LAUNCH-T2-F15-02");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F15-03",
    feature: 15,
    tier: 2,
    title: "Stale saved voice URI absent from browser falls back cleanly to best available voice",
    tags: ["speech", "fallback", "storage"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/" }, async (page) => {
        const res = await page.eval(async () => {
          const { initSpeechControls } = await import("./speech.js");
          const slot = document.createElement("div");
          const spoken = [];
          class FakeUtterance {
            constructor(t) {
              this.text = t;
              this.voice = null;
              this.onend = null;
              this.onerror = null;
            }
          }
          const synth = {
            getVoices: () => [
              { name: "Alex Enhanced", lang: "en-US", voiceURI: "en-us-alex-enhanced", default: true },
            ],
            addEventListener: () => {},
            cancel: () => {},
            speak: (u) => {
              spoken.push(u);
              u.onend?.();
            },
          };
          const memStore = new Map([
            ["lsl_speech_voice", "missing-voice-uri-999"],
            ["lsl_voice_uri", "missing-voice-uri-999"],
          ]);
          const storage = {
            getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
            setItem: (k, v) => memStore.set(k, String(v)),
          };
          const windowObj = Object.assign(new EventTarget(), {
            isSecureContext: true,
            SpeechSynthesisUtterance: FakeUtterance,
            speechSynthesis: synth,
          });
          initSpeechControls(
            { getSpeechSlot: () => slot, announce: () => {}, getScene: () => ({ room: { id: "r", name: "R" } }) },
            {
              doc: document,
              windowObj,
              navigatorObj: {},
              storage,
              synth,
            },
          );
          slot.querySelector("#voice-tts-btn")?.click();
          windowObj.dispatchEvent(
            new CustomEvent("lsl:turn", {
              detail: {
                label: "LOOK",
                response: { ok: true, status: 200, messages: ["Fallback voice works."], diffs: [] },
              },
            }),
          );
          const turnUtterance = spoken[spoken.length - 1];
          return {
            spokenText: turnUtterance?.text || "",
            spokenVoiceUri: turnUtterance?.voice?.voiceURI || "",
          };
        });
        assert.ok(res.spokenText.includes("Fallback voice works"));
        assert.equal(res.spokenVoiceUri, "en-us-alex-enhanced");
        page.assertClean("LAUNCH-T2-F15-03");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F15-04",
    feature: 15,
    tier: 2,
    title: "Speech sanitizer strips nested Markdown links, code fences, raw JSON, and HTTP status prefixes",
    tags: ["speech", "sanitizer", "boundary"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/" }, async (page) => {
        const res = await page.eval(async () => {
          const { initSpeechControls } = await import("./speech.js");
          const slot = document.createElement("div");
          const spoken = [];
          class FakeUtterance {
            constructor(t) {
              this.text = t;
              this.onend = null;
              this.onerror = null;
            }
          }
          const synth = {
            getVoices: () => [],
            addEventListener: () => {},
            cancel: () => {},
            speak: (u) => {
              spoken.push(u.text);
              u.onend?.();
            },
          };
          const windowObj = Object.assign(new EventTarget(), {
            isSecureContext: true,
            SpeechSynthesisUtterance: FakeUtterance,
            speechSynthesis: synth,
          });
          initSpeechControls(
            { getSpeechSlot: () => slot, announce: () => {}, getScene: () => ({ room: { id: "r", name: "R" } }) },
            {
              doc: document,
              windowObj,
              navigatorObj: {},
              storage: null,
              synth,
            },
          );
          const messy =
            'HTTP 401: ## Heading\nSee **[[target-slug|Link Text]]**.\n```js\nconst secret = 1;\n```\n{"ok":false}';
          slot.querySelector("#voice-tts-btn")?.click();
          windowObj.dispatchEvent(
            new CustomEvent("lsl:turn", {
              detail: {
                label: "LOOK",
                response: { ok: true, status: 200, messages: [messy], diffs: [] },
              },
            }),
          );
          return spoken.join(" ");
        });
        assert.ok(res.includes("Link Text"), `Expected 'Link Text' preserved in '${res}'`);
        assert.ok(!res.includes("[["), `Sanitizer leaked wikilink brackets in '${res}'`);
        assert.ok(!res.includes("##"), `Sanitizer leaked Markdown hashes in '${res}'`);
        assert.ok(!res.includes("```"), `Sanitizer leaked code fence in '${res}'`);
        assert.ok(!res.includes('{"ok"'), `Sanitizer leaked raw JSON in '${res}'`);
        assert.ok(!/HTTP\s+\d{3}:/i.test(res), `Sanitizer leaked raw HTTP status prefix in '${res}'`);
        page.assertClean("LAUNCH-T2-F15-04");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F15-05",
    feature: 15,
    tier: 2,
    title: "Long run-on text chunks safely below Chrome 15s cutoff and Stop Speech cancels queue and clears ducking",
    tags: ["speech", "chunking", "ducking"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/" }, async (page) => {
        const res = await page.eval(async () => {
          const { initSpeechControls } = await import("./speech.js");
          const slot = document.createElement("div");
          const spokenChunks = [];
          const duckStates = [];
          let cancelCount = 0;
          class FakeUtterance {
            constructor(t) {
              this.text = t;
              this.onend = null;
              this.onerror = null;
            }
          }
          const synth = {
            getVoices: () => [],
            addEventListener: () => {},
            cancel: () => {
              cancelCount += 1;
            },
            speak: (u) => {
              spokenChunks.push(u);
              // Do not auto-finish immediately so Stop interrupts queue
            },
          };
          const windowObj = Object.assign(new EventTarget(), {
            isSecureContext: true,
            SpeechSynthesisUtterance: FakeUtterance,
            speechSynthesis: synth,
          });
          initSpeechControls(
            {
              getSpeechSlot: () => slot,
              announce: () => {},
              getTrackerController: () => ({ setDucking: (v) => duckStates.push(Boolean(v)) }),
              getScene: () => ({ room: { id: "r", name: "R" } }),
            },
            {
              doc: document,
              windowObj,
              navigatorObj: {},
              storage: null,
              synth,
            },
          );
          const longClause = Array.from({ length: 75 }, (_, i) => `word${i}`).join(" ");
          slot.querySelector("#voice-tts-btn")?.click();
          windowObj.dispatchEvent(
            new CustomEvent("lsl:turn", {
              detail: {
                label: "LOOK",
                response: { ok: true, status: 200, messages: [longClause], diffs: [] },
              },
            }),
          );
          // Finish first chunk if queue feeds one-at-a-time
          if (spokenChunks.length === 1) {
            spokenChunks[0].onend?.();
          }
          const maxChunkLen = Math.max(...spokenChunks.map((u) => u.text.length));
          const countBeforeStop = spokenChunks.length;
          slot.querySelector("#voice-stop-btn")?.click();
          return {
            countBeforeStop,
            maxChunkLen,
            cancelCount,
            lastDuckState: duckStates[duckStates.length - 1],
          };
        });
        assert.ok(res.countBeforeStop >= 2, `Expected 600-char run-on to produce >= 2 chunks, got ${JSON.stringify(res)}`);
        assert.ok(res.maxChunkLen <= 260, `Chunk length ${res.maxChunkLen} exceeds safe Chrome cutoff threshold`);
        assert.ok(res.cancelCount >= 1, "Expected Stop Speech to call synth.cancel()");
        assert.equal(res.lastDuckState, false, "Stop Speech must clear BGM ducking");
        page.assertClean("LAUNCH-T2-F15-05");
      });
    },
  });

  // =========================================================================
  // F16 — Browser / Web / Game / Studio Playtest Fixes (Boundary/Error)
  // =========================================================================

  suite.test({
    id: "LAUNCH-T2-F16-01",
    feature: 16,
    tier: 2,
    title: "Guest /drafts isolation in blog-wiki prevents leaking unpublished drafts across All/Current route/search",
    tags: ["web", "drafts", "security", "playtest"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/#world=blog-wiki&mode=browse" }, async (page) => {
        const guestText = await page.text("#browse-records-container");
        assert.equal(
          guestText.includes("WASM Bundle Roadmap"),
          false,
          "Guest All listing must hide unpublished /drafts record 'WASM Bundle Roadmap'",
        );

        await page.fill("#browse-search-input", "WASM");
        await page.click("#browse-search-btn");
        await sleep(120);
        const searchText = await page.text("#browse-records-container");
        assert.equal(
          searchText.includes("WASM Bundle Roadmap"),
          false,
          "Guest search for 'WASM' must not leak unpublished /drafts record",
        );

        await page.clickByMatch("#browse-sitemap-sidebar button", /\/wiki/i);
        await sleep(100);
        await page.clickByMatch("#browse-content button", /^All\b/i);
        await sleep(100);
        const afterToggle = await page.text("#browse-records-container");
        assert.equal(
          afterToggle.includes("WASM Bundle Roadmap"),
          false,
          "Toggling Current route -> All as guest must still hide unpublished /drafts",
        );
        page.assertClean("LAUNCH-T2-F16-01");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F16-02",
    feature: 16,
    tier: 2,
    title: "Web directory and map badges render singular '1 item' and plural '0 items'/'2 items'",
    tags: ["web", "pluralization", "playtest"],
    fn: async () => {
      const singularLsl = `#lang lsl

Title is "Count Check".
Default mode is "browse".
Default scope is "all".

A Note is a kind of content.
A Note has a text called title and a unique slug called slug and a markdown called body and a boolean called published.

Room One is a room at "/one".
The description of Room One is "One item room.".
The backdrop of Room One is "site.svg".

Room Two is a room at "/two".
Room Two is east of Room One.
The description of Room Two is "Two items room.".
The backdrop of Room Two is "wiki.svg".

Room Zero is a room at "/zero".
Room Zero is west of Room One.
The description of Room Zero is "Zero items room.".
The backdrop of Room Zero is "drafts.svg".

Single Note is a Note in Room One with title "Solo Note" and slug "solo" and body "One." and published true.
The description of Single Note is "One.".

Pair One is a Note in Room Two with title "Pair One" and slug "pair-one" and body "One." and published true.
The description of Pair One is "One.".

Pair Two is a Note in Room Two with title "Pair Two" and slug "pair-two" and body "Two." and published true.
The description of Pair Two is "Two.".

The player starts in Room One.
`;
      await withBrowserPage({ viewport: "desktop", urlPath: "/#mode=wizard" }, async (page) => {
        await compileAndRunInStudio(page, singularLsl);
        await page.eval(() => window.lslApp.setMode("browse"));
        await page.waitFor(() => !document.querySelector("#browse-view")?.inert);

        await page.clickByMatch("#browse-sitemap-sidebar button", /\/one/i);
        await sleep(120);
        const oneText = await page.eval(() => document.querySelector("#browse-view")?.innerText || "");
        assert.equal(/\b1 items\b/i.test(oneText), false, `Found ungrammatical '1 items' in: ${oneText}`);
        assert.match(oneText, /\b1 item\b/i);

        await page.clickByMatch("#browse-sitemap-sidebar button", /\/two/i);
        await sleep(120);
        const twoText = await page.eval(() => document.querySelector("#browse-view")?.innerText || "");
        assert.match(twoText, /\b2 items\b/i);

        await page.clickByMatch("#browse-sitemap-sidebar button", /\/zero/i);
        await sleep(120);
        const zeroText = await page.eval(() => document.querySelector("#browse-view")?.innerText || "");
        assert.match(zeroText, /\b0 items\b/i);
        page.assertClean("LAUNCH-T2-F16-02");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F16-03",
    feature: 16,
    tier: 2,
    title: "Invalid compile in Build Studio shows #wizard-compile-errors while preserving running world and #world-select",
    tags: ["studio", "compiler", "error", "playtest"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/#world=leftys-bar&mode=wizard" }, async (page) => {
        const beforeWorldsCount = await page.eval(() => document.querySelectorAll("#world-select option").length);
        const beforeRoom = await page.eval(() => window.lslApp.getScene()?.room?.id);

        await compileAndRunInStudio(page, '#lang lsl\nTitle is "Broken\n');
        const errText = await page.text("#wizard-compile-errors");
        assert.ok(errText.trim().length > 0, "Expected compile diagnostics in #wizard-compile-errors");
        const jumpBtnExists = await page.eval(
          () => document.querySelectorAll("#wizard-compile-errors button").length >= 1,
        );
        assert.equal(jumpBtnExists, true, "Expected line/col jump button inside #wizard-compile-errors");

        const afterWorldsCount = await page.eval(() => document.querySelectorAll("#world-select option").length);
        const afterRoom = await page.eval(() => window.lslApp.getScene()?.room?.id);
        assert.equal(afterWorldsCount, beforeWorldsCount, "Failed compile must not pollute #world-select");
        assert.equal(afterRoom, beforeRoom, "Failed compile must preserve active running room");
        page.assertClean("LAUNCH-T2-F16-03");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F16-04",
    feature: 16,
    tier: 2,
    title: "Rapid room change clears stale SCUMM target from #sentence-preview",
    tags: ["game", "scumm", "state", "playtest"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/#world=leftys-bar&mode=adventure" }, async (page) => {
        await page.clickByMatch("#room-objects-list button", /\bID Card\b/i);
        const before = await page.text("#sentence-preview");
        assert.ok(before.includes("ID Card"));

        await page.clickByMatch("#exits-list button", /west/i);
        await page.waitFor(() => window.lslApp.getScene()?.room?.id === "leftys-bar");
        const after = await page.text("#sentence-preview");
        assert.equal(after.includes("ID Card"), false, `Expected stale target cleared after room change, got '${after}'`);
        page.assertClean("LAUNCH-T2-F16-04");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F16-05",
    feature: 16,
    tier: 2,
    title: "Repeated Compile & Run Live avoids duplicate #world=custom options and preserves/falls back room cleanly",
    tags: ["studio", "recompile", "state", "playtest"],
    fn: async () => {
      const twoRoomLsl = `#lang lsl

Title is "Studio Recompile".
Default mode is "adventure".

Hall is a room at "/hall".
The description of Hall is "Main hall.".
The backdrop of Hall is "bar.svg".

Study is a room at "/study".
Study is north of Hall.
The description of Study is "Quiet study.".
The backdrop of Study is "vip.svg".

The player starts in Hall.
`;
      const renamedRoomLsl = `#lang lsl

Title is "Studio Recompile".
Default mode is "adventure".

Atrium is a room at "/atrium".
The description of Atrium is "Renamed room.".
The backdrop of Atrium is "bar.svg".

The player starts in Atrium.
`;
      await withBrowserPage({ viewport: "desktop", urlPath: "/#mode=wizard" }, async (page) => {
        await compileAndRunInStudio(page, twoRoomLsl);
        await page.eval(() => window.lslApp.runCommand("go north"));
        await page.waitFor(() => window.lslApp.getScene()?.room?.id === "study");

        // Recompile identical source 3 times consecutively
        for (let i = 0; i < 3; i += 1) {
          await compileAndRunInStudio(page, twoRoomLsl);
        }
        const check1 = await page.eval(() => ({
          roomId: window.lslApp.getScene()?.room?.id,
          customOptions: Array.from(document.querySelectorAll('#world-select option[value="custom"]')).length,
        }));
        assert.equal(check1.roomId, "study", "Live recompile must preserve active room 'study' when still present");
        assert.ok(check1.customOptions <= 1, `Expected at most 1 custom option in #world-select, got ${check1.customOptions}`);

        // Recompile with active room removed -> safe fallback to new initial room
        await compileAndRunInStudio(page, renamedRoomLsl);
        const room2 = await page.eval(() => window.lslApp.getScene()?.room?.id);
        assert.equal(room2, "atrium", "Must fall back to initial room when active room is removed in edited LSL");
        page.assertClean("LAUNCH-T2-F16-05");
      });
    },
  });

  // =========================================================================
  // F17 — Mobile Game Layout < 768px & Web Teleport Links (Boundary/Error)
  // =========================================================================

  suite.test({
    id: "LAUNCH-T2-F17-01",
    feature: 17,
    tier: 2,
    title: "At ultra-narrow 320x568 viewport, stage, prompt, and mode tabs fit with zero horizontal overflow",
    tags: ["mobile", "320px", "overflow", "layout"],
    fn: async () => {
      await withBrowserPage(
        {
          viewport: { width: 320, height: 568, mobile: true, deviceScaleFactor: 2 },
          urlPath: "/#world=leftys-bar&mode=adventure",
        },
        async (page) => {
          const metrics = await page.eval(() => ({
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            stageVisible: document.querySelector("#stage-frame")?.getBoundingClientRect().height > 0,
            promptVisible: document.querySelector("#parser-input")?.getBoundingClientRect().height > 0,
            tabsVisible: document.querySelector(".mode-tabs")?.getBoundingClientRect().height > 0,
          }));
          assert.ok(
            metrics.scrollWidth <= 320,
            `Horizontal overflow at 320px: scrollWidth=${metrics.scrollWidth}, innerWidth=${metrics.innerWidth}`,
          );
          assert.equal(metrics.stageVisible, true);
          assert.equal(metrics.promptVisible, true);
          assert.equal(metrics.tabsVisible, true);
          page.assertClean("LAUNCH-T2-F17-01");
        },
      );
    },
  });

  suite.test({
    id: "LAUNCH-T2-F17-02",
    feature: 17,
    tier: 2,
    title: "Long multi-line narrative response clamps latest reply strip so #parser-form stays visible on mobile",
    tags: ["mobile", "layout", "transcript", "boundary"],
    fn: async () => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/#world=leftys-bar&mode=adventure" }, async (page) => {
        const longReply = Array.from({ length: 12 }, (_, i) => `Line ${i + 1}: Long narrative sentence for testing clamp.`).join("\n");
        await page.eval((msg) => {
          window.lslApp.appendTranscriptEntry("LONG REPLY", {
            ok: true,
            status: 200,
            messages: [msg],
            diffs: [],
          });
        }, longReply);
        await sleep(100);
        const layout = await page.eval(() => {
          const form = document.querySelector("#parser-form");
          const stage = document.querySelector("#stage-frame");
          const historyDetails = Array.from(document.querySelectorAll("#adventure-view details")).find((d) =>
            /transcript/i.test(d.querySelector("summary")?.textContent || ""),
          );
          const formRect = form?.getBoundingClientRect();
          const stageRect = stage?.getBoundingClientRect();
          return {
            vh: window.innerHeight,
            stageTop: stageRect?.top ?? -1,
            formBottom: formRect?.bottom ?? 99999,
            hasHistoryDrawer: Boolean(historyDetails),
            historyText: historyDetails?.textContent || "",
          };
        });
        assert.equal(layout.hasHistoryDrawer, true, "Expected collapsible <details> Transcript History drawer on mobile");
        assert.ok(layout.historyText.includes("Line 12:"), "Full 12-line output must live inside Transcript History");
        assert.ok(
          layout.stageTop >= 0 && layout.formBottom <= layout.vh,
          `#parser-form bottom (${layout.formBottom}) pushed below mobile viewport (${layout.vh})`,
        );
        page.assertClean("LAUNCH-T2-F17-02");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F17-03",
    feature: 17,
    tier: 2,
    title: "Mobile autocomplete handles no-match gibberish safely and dismisses cleanly on Escape",
    tags: ["mobile", "autocomplete", "keyboard", "boundary"],
    fn: async () => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/#world=leftys-bar&mode=adventure" }, async (page) => {
        await page.fill("#parser-input", "l");
        await sleep(80);
        await page.pressKey("Escape");
        await sleep(80);

        await page.fill("#parser-input", "zzzzqqq999");
        await page.pressKey("Tab");
        await sleep(80);

        const state = await page.eval(() => {
          const val = document.querySelector("#parser-input")?.value || "";
          const visibleSug = Array.from(
            document.querySelectorAll("[role='listbox'] [role='option'], .parser-suggestions li, .autocomplete-list li"),
          ).filter((el) => getComputedStyle(el).display !== "none" && !el.hidden);
          return { val, suggestionCount: visibleSug.length };
        });
        assert.equal(state.val, "zzzzqqq999", "No-match gibberish must not corrupt input value");
        assert.equal(state.suggestionCount, 0, "No-match gibberish must show 0 autocomplete suggestions");
        page.assertClean("LAUNCH-T2-F17-03");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F17-04",
    feature: 17,
    tier: 2,
    title: "Resizing viewport between desktop (1280x800) and mobile (390x844) collapses/restores #mobile-verb-drawer cleanly",
    tags: ["mobile", "responsive", "resize"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/#world=leftys-bar&mode=adventure" }, async (page) => {
        const desktopOpen = await page.eval(() => Boolean(document.querySelector("#mobile-verb-drawer")?.open));
        assert.equal(desktopOpen, true, "SCUMM verb drawer should be open on desktop");

        await page.setViewport("mobile");
        await page.eval(() => window.dispatchEvent(new Event("resize")));
        await sleep(160);
        const mobileOpen = await page.eval(() => Boolean(document.querySelector("#mobile-verb-drawer")?.open));
        assert.equal(mobileOpen, false, "SCUMM verb drawer should collapse on < 768px mobile resize");

        await page.setViewport("desktop");
        await page.eval(() => window.dispatchEvent(new Event("resize")));
        await sleep(160);
        const restoredOpen = await page.eval(() => Boolean(document.querySelector("#mobile-verb-drawer")?.open));
        assert.equal(restoredOpen, true, "SCUMM verb drawer should restore open on desktop resize");
        page.assertClean("LAUNCH-T2-F17-04");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F17-05",
    feature: 17,
    tier: 2,
    title: "Clicking a broken lsl://world/unknown-world link in Web mode shows inline error without destroying view",
    tags: ["web", "teleport", "error"],
    fn: async () => {
      const brokenWebLinkLsl = `#lang lsl

Title is "Broken Web Teleport".
Default mode is "browse".

A Page is a kind of content.
A Page has a text called title and a unique slug called slug and a markdown called body and a boolean called published.

Desk is a room at "/desk".
The description of Desk is "Desk.".
The backdrop of Desk is "site.svg".

Bad Link Page is a Page in Desk with title "Bad Portal" and slug "bad-portal" and body "Jump to [Missing World](lsl://world/unknown-world-xyz)." and published true.
The description of Bad Link Page is "Broken link test.".
The player starts in Desk.
`;
      await withBrowserPage({ viewport: "desktop", urlPath: "/#mode=wizard" }, async (page) => {
        await compileAndRunInStudio(page, brokenWebLinkLsl);
        await page.eval(() => window.lslApp.setMode("browse"));
        await page.waitFor(() => !document.querySelector("#browse-view")?.inert);
        await page.eval(() => document.querySelector("#browse-content .record-card-title-link")?.click());
        await page.waitFor(() => Boolean(document.querySelector("#browse-article-reader")));

        const clicked = await page.eval(() => {
          const link = Array.from(document.querySelectorAll("#browse-article-reader a")).find((a) =>
            /lsl:\/\/world\/unknown-world-xyz/i.test(a.getAttribute("href") || ""),
          );
          if (!link) return false;
          link.click();
          return true;
        });
        assert.equal(clicked, true, "Expected lsl://world/unknown-world-xyz link to render in Web article");
        await sleep(140);
        const after = await page.eval(() => ({
          worldId: window.lslApp.getWorldId(),
          browseStillAlive: !document.querySelector("#browse-view")?.inert,
          text: document.querySelector("#browse-view")?.innerText || "",
        }));
        assert.equal(after.worldId, "custom", "Broken Web teleport link must keep active world intact");
        assert.equal(after.browseStillAlive, true);
        assert.match(after.text, /unknown|not found|failed|cannot|error/i);
        page.assertClean("LAUNCH-T2-F17-05");
      });
    },
  });

  // =========================================================================
  // F18 — Lefty's CRUD Bar Default Narnia Hub (Boundary/Error)
  // =========================================================================

  suite.test({
    id: "LAUNCH-T2-F18-01",
    feature: 18,
    tier: 2,
    title: "Booting / with no #world hash or ?world query starts in Lefty's CRUD Bar (leftys-bar)",
    tags: ["hub", "leftys-bar", "default"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/" }, async (page) => {
        const info = await page.eval(() => ({
          worldId: window.lslApp.getWorldId(),
          title: window.lslApp.getScene()?.title,
          selected: document.querySelector("#world-select")?.value,
        }));
        assert.equal(info.worldId, "leftys-bar");
        assert.equal(info.title, "Lefty's CRUD Bar");
        assert.equal(info.selected, "leftys-bar");
        page.assertClean("LAUNCH-T2-F18-01");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F18-02",
    feature: 18,
    tier: 2,
    title: "Unauthenticated bar tab guard refuses order/delete Drink with 401 and exposes 1-tap Unlock",
    tags: ["hub", "leftys-bar", "auth", "401"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/#world=leftys-bar&mode=adventure" }, async (page) => {
        // Walk into Leftys Bar without flashing The ID Card
        await page.eval(() => window.lslApp.runCommand("go west"));
        await page.waitFor(() => window.lslApp.getScene()?.room?.id === "leftys-bar");

        const orderRes = await page.eval(() =>
          window.lslApp.runAction("order", "drink", null, { name: "Gin Fizz", price: 9 }),
        );
        assert.equal(orderRes.status, 401);
        assert.match(orderRes.messages.join(" "), /ID/i);

        const unlockBtn = await page.eval(() => {
          const btn = document.querySelector("#adventure-unlock-btn");
          return btn && !btn.hidden ? (btn.textContent || "").trim() : null;
        });
        assert.ok(unlockBtn, "Expected 1-tap Unlock button in #adventure-unlock-banner on 401");
        page.assertClean("LAUNCH-T2-F18-02");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F18-03",
    feature: 18,
    tier: 2,
    title: "PowerBuilder 6.5 container-side cardboard sign preserves exact 3-line text and punctuation",
    tags: ["hub", "leftys-bar", "copy"],
    fn: async ({ cli }) => {
      const st = await cli.initWorldJs("leftys-bar");
      const scene = await cli.getSceneJs(st);
      const candidates = (scene.allThings || []).filter((t) =>
        /powerbuilder|sign|hawker|container/i.test(`${t.name} ${t.description} ${JSON.stringify(t.properties || {})}`),
      );
      assert.ok(candidates.length >= 1, "Expected PowerBuilder 6.5 hawker/sign in leftys-bar");

      let combinedOutput = candidates
        .map((c) => `${c.name}\n${c.description}\n${JSON.stringify(c.properties || {})}`)
        .join("\n");
      for (const c of candidates) {
        const ex = await cli.runActionJs(st, "examine", c.id);
        combinedOutput += "\n" + ex.messages.join("\n");
        const tk = await cli.runActionJs(st, "talk", c.id);
        combinedOutput += "\n" + tk.messages.join("\n");
      }

      assert.ok(
        combinedOutput.includes("WILL TRADE GENUINE SYBASE POWERBUILDER 6.5 LICENSES FOR A WARM MEAL"),
        "Missing exact line 1 of PowerBuilder 6.5 cardboard sign",
      );
      assert.ok(
        combinedOutput.includes("(No DataWindows were harmed in the making of this sign)"),
        "Missing exact line 2 of PowerBuilder 6.5 cardboard sign",
      );
      assert.ok(
        combinedOutput.includes("Please help: My legacy client-server app didn't survive Y2K, and SAP won't return my calls."),
        "Missing exact line 3 of PowerBuilder 6.5 cardboard sign",
      );
    },
  });

  suite.test({
    id: "LAUNCH-T2-F18-04",
    feature: 18,
    tier: 2,
    title: "Repeated Champagne teleport lands cleanly in Paris Cafe without duplicating world entries",
    tags: ["hub", "leftys-bar", "teleport", "idempotence"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/#world=leftys-bar&mode=adventure" }, async (page) => {
        const initialOptionCount = await page.eval(() => document.querySelectorAll("#world-select option").length);

        await page.eval(async () => {
          if (window.lslApp.getScene()?.room?.route === "/alley") {
            await window.lslApp.runCommand("use The ID Card");
            await window.lslApp.runCommand("go west");
          }
        });
        await page.waitFor(() => window.lslApp.getScene()?.room?.route === "/bar", { timeoutMs: 4000 });

        await page.eval(() => window.lslApp.runCommand("drink Champagne"));
        await page.waitFor(() => window.lslApp.getWorldId() === "where-is-larry", { timeoutMs: 4000 });
        assert.equal(await page.eval(() => window.lslApp.getScene()?.room?.route), "/paris");

        await page.eval(() => window.lslApp.selectWorld("leftys-bar"));
        await page.waitFor(() => window.lslApp.getWorldId() === "leftys-bar", { timeoutMs: 4000 });

        await page.eval(async () => {
          if (window.lslApp.getScene()?.room?.route === "/alley") {
            await window.lslApp.runCommand("go west");
          }
        });
        await page.waitFor(() => window.lslApp.getScene()?.room?.route === "/bar", { timeoutMs: 4000 });

        await page.eval(() => window.lslApp.runCommand("drink Champagne"));
        await page.waitFor(() => window.lslApp.getWorldId() === "where-is-larry", { timeoutMs: 4000 });
        assert.equal(await page.eval(() => window.lslApp.getScene()?.room?.route), "/paris");

        const finalOptionCount = await page.eval(() => document.querySelectorAll("#world-select option").length);
        assert.equal(finalOptionCount, initialOptionCount, "Repeated teleport must not duplicate #world-select options");
        page.assertClean("LAUNCH-T2-F18-04");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F18-05",
    feature: 18,
    tier: 2,
    title: "Unknown drink or talk target in leftys-bar returns clean 404/400 refusal without unintended teleport",
    tags: ["hub", "leftys-bar", "error"],
    fn: async ({ cli }) => {
      const st = await cli.initWorldJs("leftys-bar");
      const drinkRes = await cli.runCommandJs(st, "drink Tap Water");
      assert.equal(drinkRes.ok, false);
      assert.ok(drinkRes.status === 404 || drinkRes.status === 400);
      assert.equal(drinkRes.diffs.some((d) => d.type === "teleport"), false);

      const talkRes = await cli.runCommandJs(st, "talk to Phantom");
      assert.equal(talkRes.ok, false);
      assert.ok(talkRes.status === 404 || talkRes.status === 400);
      assert.equal(talkRes.diffs.some((d) => d.type === "teleport"), false);
    },
  });

  // =========================================================================
  // F19 — Return Lighter Fluid & Cross-World Links (Boundary/Error)
  // =========================================================================

  suite.test({
    id: "LAUNCH-T2-F19-01",
    feature: 19,
    tier: 2,
    title: "Drinking Lighter Fluid mid-quest in Oregon Trail returns to leftys-bar and preserves Oregon progress",
    tags: ["teleport", "lighter-fluid", "state"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/#world=oregon-trail&mode=adventure" }, async (page) => {
        await page.eval(() => window.lslApp.runAction("use", "oxen-yoke"));
        await page.eval(() => window.lslApp.runCommand("go west"));
        await page.waitFor(() => window.lslApp.getScene()?.room?.id === "kansas-river-crossing");

        await page.eval(() => window.lslApp.runCommand("drink Lighter Fluid"));
        await page.waitFor(() => window.lslApp.getWorldId() === "leftys-bar", { timeoutMs: 4000 });

        await page.eval(() => window.lslApp.selectWorld("oregon-trail"));
        await page.waitFor(() => window.lslApp.getWorldId() === "oregon-trail", { timeoutMs: 4000 });
        assert.equal(
          await page.eval(() => window.lslApp.getScene()?.room?.id),
          "kansas-river-crossing",
          "Oregon Trail mid-quest room must persist after Lighter Fluid return",
        );
        page.assertClean("LAUNCH-T2-F19-01");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F19-02",
    feature: 19,
    tier: 2,
    title: "Lighter Fluid returns to leftys-bar from all 6 non-hub worlds even when unauthenticated",
    tags: ["teleport", "lighter-fluid", "auth"],
    fn: async ({ cli }) => {
      for (const w of NON_HUB_WORLDS) {
        const st = await cli.initWorldJs(w.id);
        const scene = await cli.getSceneJs(st);
        const fluid = (scene.allThings || []).find((t) => /lighter\s*fluid/i.test(t.name));
        assert.ok(fluid, `Expected 'Lighter Fluid' in '${w.id}'`);

        const res = await cli.runActionJs(st, "use", fluid.id);
        assert.equal(res.status, 200, `Expected Lighter Fluid in '${w.id}' to succeed while guest, got ${res.status}`);
        assert.ok(
          res.diffs.some((d) => d.type === "teleport" && d.worldId === "leftys-bar"),
          `Expected Lighter Fluid in '${w.id}' to emit teleport diff to leftys-bar`,
        );
      }
    },
  });

  suite.test({
    id: "LAUNCH-T2-F19-03",
    feature: 19,
    tier: 2,
    title: "Hub leftys-bar does not trap player in a self-teleport loop",
    tags: ["teleport", "lighter-fluid", "boundary"],
    fn: async ({ cli }) => {
      const st = await cli.initWorldJs("leftys-bar");
      const scene = await cli.getSceneJs(st);
      const selfFluid = (scene.allThings || []).find((t) => /lighter\s*fluid/i.test(t.name));
      if (selfFluid) {
        const res = await cli.runActionJs(st, "use", selfFluid.id);
        assert.equal(
          res.diffs.some((d) => d.type === "teleport" && d.worldId === "leftys-bar"),
          false,
          "Hub Lighter Fluid should not emit a redundant self-teleport loop",
        );
      } else {
        // Not present in hub -> examining or using nonexistent Lighter Fluid gives clean 404/400
        const res = await cli.runCommandJs(st, "drink Lighter Fluid");
        assert.equal(res.ok, false);
      }
    },
  });

  suite.test({
    id: "LAUNCH-T2-F19-04",
    feature: 19,
    tier: 2,
    title: "Web inter-world hyperlink roundtrip leftys-bar -> tiny-linkedin -> leftys-bar works cleanly",
    tags: ["web", "teleport", "navigation"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/#world=leftys-bar&mode=browse" }, async (page) => {
        const clickedOut = await page.eval(() => {
          const link = Array.from(document.querySelectorAll("#browse-content a")).find((a) =>
            /lsl:\/\/world\/tiny-linkedin/i.test(a.getAttribute("href") || ""),
          );
          if (!link) return false;
          link.click();
          return true;
        });
        assert.equal(clickedOut, true, "Expected Web teleport hyperlink to tiny-linkedin in leftys-bar");
        await page.waitFor(() => window.lslApp.getWorldId() === "tiny-linkedin", { timeoutMs: 4000 });
        assert.equal(await page.eval(() => window.lslApp.getMode()), "browse");

        const clickedBack = await page.eval(() => {
          const link = Array.from(document.querySelectorAll("#browse-content a")).find((a) =>
            /lsl:\/\/world\/leftys-bar/i.test(a.getAttribute("href") || ""),
          );
          if (!link) return false;
          link.click();
          return true;
        });
        assert.equal(clickedBack, true, "Expected Web teleport hyperlink back to leftys-bar in tiny-linkedin");
        await page.waitFor(() => window.lslApp.getWorldId() === "leftys-bar", { timeoutMs: 4000 });
        page.assertClean("LAUNCH-T2-F19-04");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F19-05",
    feature: 19,
    tier: 2,
    title: "Using Lighter Fluid logs a human-readable return message and zero JSON.stringify(diff) in transcript",
    tags: ["teleport", "lighter-fluid", "transcript"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/#world=where-is-larry&mode=adventure" }, async (page) => {
        const fluidInfo = await page.eval(async () => {
          const sc = window.lslApp.getScene();
          const fluid = (sc?.allThings || []).find((t) => /lighter\s*fluid/i.test(t.name));
          if (!fluid) return { found: false, roomId: null, curRoomId: sc?.room?.id || null };
          if (fluid.roomId && fluid.roomId !== sc?.room?.id) {
            await window.lslApp.travelTo(fluid.roomId);
          }
          const after = window.lslApp.getScene();
          return {
            found: true,
            fluidId: fluid.id,
            fluidName: fluid.name,
            targetRoomId: fluid.roomId || null,
            curRoomId: after?.room?.id || null,
          };
        });
        assert.equal(fluidInfo.found, true, "Expected Lighter Fluid in where-is-larry");
        if (fluidInfo.targetRoomId) {
          assert.equal(
            fluidInfo.curRoomId,
            fluidInfo.targetRoomId,
            `Expected to reach Lighter Fluid room '${fluidInfo.targetRoomId}', got '${fluidInfo.curRoomId}'`,
          );
        }
        await page.eval((name) => window.lslApp.runCommand(`drink ${name}`), fluidInfo.fluidName);
        await page.waitFor(() => window.lslApp.getWorldId() === "leftys-bar", { timeoutMs: 4000 });

        const transcriptText = await page.text("#transcript");
        assert.equal(transcriptText.includes('{"type":'), false, `Transcript leaked JSON diff: ${transcriptText}`);
        assert.equal(transcriptText.includes('"worldId":'), false, `Transcript leaked raw worldId JSON: ${transcriptText}`);
        assert.match(transcriptText, /lefty|bar|teleport/i);
        page.assertClean("LAUNCH-T2-F19-05");
      });
    },
  });

  // =========================================================================
  // F20 — Oregon Trail Fixes & Simulation Expansion (Boundary/Error)
  // =========================================================================

  suite.test({
    id: "LAUNCH-T2-F20-01",
    feature: 20,
    tier: 2,
    title: "Heading west from Independence Outpost before use Oxen Yoke returns 401 and stays in Independence",
    tags: ["oregon-trail", "gates", "401"],
    fn: async ({ cli }) => {
      const st = await cli.initWorldJs("oregon-trail");
      const res = await cli.runCommandJs(st, "w");
      assert.equal(res.ok, false);
      assert.equal(res.status, 401);
      assert.equal(res.scene.room.id, "independence-outpost");
    },
  });

  suite.test({
    id: "LAUNCH-T2-F20-02",
    feature: 20,
    tier: 2,
    title: "take Oregon Charter in Willamette Valley is refused (non-portable) and remains in room",
    tags: ["oregon-trail", "portability", "boundary"],
    fn: async ({ cli }) => {
      let st = await cli.initWorldJs("oregon-trail");
      for (const act of [
        ["use", "oxen-yoke"],
        ["go", "west"],
        ["use", "ferry-ticket"],
        ["go", "west"],
        ["use", "medicine-kit"],
        ["go", "west"],
        ["use", "winter-coats"],
        ["go", "west"],
        ["go", "west"],
      ]) {
        const step = await cli.runActionJs(st, act[0], act[1]);
        assert.equal(step.status, 200, `Expected step ${act.join(" ")} to succeed, got ${step.status}: ${step.messages.join(" ")}`);
        st = step.state;
      }
      assert.equal((await cli.getSceneJs(st)).room.id, "willamette-valley");

      const takeRes = await cli.runCommandJs(st, "take Oregon Charter");
      assert.equal(takeRes.ok, false, "take Oregon Charter must be refused as non-portable");
      assert.ok([400, 403, 422].includes(takeRes.status), `Expected 400/403/422, got ${takeRes.status}`);
      assert.equal(
        takeRes.scene.inventory.some((t) => /oregon charter/i.test(t.name)),
        false,
        "Oregon Charter must not enter player inventory",
      );
    },
  });

  suite.test({
    id: "LAUNCH-T2-F20-03",
    feature: 20,
    tier: 2,
    title: "Oregon Trail refuses supply purchase or ferry toll when cash is insufficient and keeps cash >= 0",
    tags: ["oregon-trail", "cash", "boundary"],
    fn: async ({ cli }) => {
      const st0 = await cli.initWorldJs("oregon-trail");
      let st = (await cli.runActionJs(st0, "use", "oxen-yoke")).state;
      let refused = false;
      // Drain cash via repeated expensive purchases
      for (let i = 0; i < 30; i += 1) {
        const res = await cli.runActionJs(st, "create", "supply", null, {
          item: `Supply-${i}`,
          category: "Food",
          quantity: 50,
          cost: 100,
        });
        if (!res.ok) {
          refused = true;
          assert.ok([400, 401, 422].includes(res.status), `Expected clean refusal status, got ${res.status}`);
          assert.ok(typeof res.scene.flags.cash === "number" && res.scene.flags.cash >= 0, "Cash must never become negative");
          break;
        }
        st = res.state;
      }
      assert.ok(refused, "Expected supply purchase to refuse cleanly once cash is insufficient");
      const finalScene = await cli.getSceneJs(st);
      assert.ok(typeof finalScene.flags.cash === "number" && finalScene.flags.cash >= 0, "Cash must remain non-negative after repeated purchases");
    },
  });

  suite.test({
    id: "LAUNCH-T2-F20-04",
    feature: 20,
    tier: 2,
    title: "Oregon Trail starvation and hazard penalties clamp health >= 0 with no NaN or negative values",
    tags: ["oregon-trail", "health", "hazards", "boundary"],
    fn: async ({ cli }) => {
      const st0 = await cli.initWorldJs("oregon-trail");
      let st = (await cli.runActionJs(st0, "use", "oxen-yoke")).state;
      for (const act of [
        ["go", "west"],
        ["use", "ferry-ticket"],
        ["go", "west"],
        ["use", "medicine-kit"],
        ["go", "west"],
        ["use", "winter-coats"],
        ["go", "west"],
        ["go", "east"],
        ["go", "west"],
        ["go", "east"],
      ]) {
        const res = await cli.runActionJs(st, act[0], act[1]);
        if (res.ok) st = res.state;
        const sc = await cli.getSceneJs(st);
        const h = sc.flags?.health;
        const f = sc.flags?.food;
        const c = sc.flags?.cash;
        assert.ok(typeof h === "number" && Number.isFinite(h) && h >= 0 && h <= 100, `Invalid health: ${h}`);
        assert.ok(typeof f === "number" && Number.isFinite(f) && f >= 0, `Invalid food: ${f}`);
        assert.ok(typeof c === "number" && Number.isFinite(c) && c >= 0, `Invalid cash: ${c}`);
      }
    },
  });

  suite.test({
    id: "LAUNCH-T2-F20-05",
    feature: 20,
    tier: 2,
    title: "At 390x844 mobile viewport in Kansas River Crossing, Go west and Go east hotspots do not overlap",
    tags: ["oregon-trail", "hotspots", "mobile"],
    fn: async () => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/#world=oregon-trail&mode=adventure" }, async (page) => {
        await page.eval(() => window.lslApp.runAction("use", "oxen-yoke"));
        await page.eval(() => window.lslApp.runCommand("go west"));
        await page.waitFor(() => window.lslApp.getScene()?.room?.id === "kansas-river-crossing");

        const rects = await page.eval(() => {
          const btns = Array.from(document.querySelectorAll("#hotspot-layer button"));
          const findBox = (re) => {
            const b = btns.find((el) => re.test(el.textContent || el.getAttribute("aria-label") || ""));
            if (!b) return null;
            const r = b.getBoundingClientRect();
            return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
          };
          return { west: findBox(/go west/i), east: findBox(/go east/i) };
        });
        assert.ok(rects.west && rects.east, "Expected both Go west and Go east hotspots in Kansas River Crossing");
        assert.equal(
          rectIntersectionArea(rects.west, rects.east),
          0,
          `Go west and Go east hotspots overlapped: ${JSON.stringify(rects)}`,
        );
        page.assertClean("LAUNCH-T2-F20-05");
      });
    },
  });

  // =========================================================================
  // F21 — Larry Fixes & Multi-Stage Expansion (Boundary/Error)
  // =========================================================================

  suite.test({
    id: "LAUNCH-T2-F21-01",
    feature: 21,
    tier: 2,
    title: "Jumping directly from Detective HQ to Tokyo, Cairo, or Oslo without clues/warrant returns 401",
    tags: ["larry", "gates", "401"],
    fn: async ({ cli }) => {
      const st = await cli.initWorldJs("where-is-larry");
      for (const roomId of ["tokyo-neon-alley", "cairo-bazaar", "oslo-fjord-lounge"]) {
        const res = await cli.runActionJs(st, "go", roomId);
        assert.equal(res.ok, false);
        assert.equal(res.status, 401, `Expected 401 jumping directly to ${roomId}, got ${res.status}`);
        assert.equal(res.scene.room.id, "detective-hq");
      }
    },
  });

  suite.test({
    id: "LAUNCH-T2-F21-02",
    feature: 21,
    tier: 2,
    title: "Examining wrong item Seine Sighting in Paris Cafe does NOT prematurely unlock Tokyo",
    tags: ["larry", "clues", "boundary"],
    fn: async ({ cli }) => {
      const st0 = await cli.initWorldJs("where-is-larry");
      const parisRes = await cli.runActionJs(st0, "go", "paris-cafe");
      assert.equal(parisRes.status, 200);

      const sightRes = await cli.runCommandJs(parisRes.state, "x Seine Sighting");
      assert.equal(sightRes.status, 200);
      assert.notEqual(sightRes.scene.flags["paris-clue"], true, "Seine Sighting must not prematurely set paris-clue");

      const tokyoBlocked = await cli.runActionJs(sightRes.state, "go", "tokyo-neon-alley");
      assert.equal(tokyoBlocked.status, 401, "Tokyo must remain locked until Bistro Receipt is examined/used");
    },
  });

  suite.test({
    id: "LAUNCH-T2-F21-03",
    feature: 21,
    tier: 2,
    title: "All Larry clues, sightings, and dossiers contain zero 1991 Euro currency anachronisms",
    tags: ["larry", "chronology", "copy"],
    fn: async ({ cli }) => {
      const st = await cli.initWorldJs("where-is-larry");
      const scene = await cli.getSceneJs(st);
      const dump = JSON.stringify(scene.allThings || []);
      const has1991 = /\b1991\b/.test(dump);
      const hasEuro = /\bEuros?\b/i.test(dump);
      assert.equal(
        has1991 && hasEuro,
        false,
        "Found 1991 Euro currency anachronism in where-is-larry entities (Euro launched in 1999/2002)",
      );
    },
  });

  suite.test({
    id: "LAUNCH-T2-F21-04",
    feature: 21,
    tier: 2,
    title: "In Cairo Bazaar at 1280x720 and 390x844, Go north hotspot does not overlap title or room hotspots",
    tags: ["larry", "cairo", "hotspots", "layout"],
    fn: async () => {
      await withBrowserPage(
        { viewport: { width: 1280, height: 720, mobile: false }, urlPath: "/#world=where-is-larry&mode=adventure" },
        async (page) => {
          await page.eval(async () => {
            await window.lslApp.runAction("go", "paris-cafe");
            await window.lslApp.runCommand("x Bistro Receipt");
            await window.lslApp.runAction("go", "tokyo-neon-alley");
            await window.lslApp.runCommand("x Shinkansen Stub");
            await window.lslApp.runAction("go", "cairo-bazaar");
          });
          await page.waitFor(() => window.lslApp.getScene()?.room?.id === "cairo-bazaar");

          for (const vp of [{ width: 1280, height: 720, mobile: false }, "mobile"]) {
            await page.setViewport(vp);
            await sleep(120);
            const boxes = await page.eval(() => {
              const heading = document.querySelector("#stage-heading")?.getBoundingClientRect();
              const btns = Array.from(document.querySelectorAll("#hotspot-layer button")).map((b) => {
                const r = b.getBoundingClientRect();
                return {
                  label: (b.textContent || b.getAttribute("aria-label") || "").trim(),
                  rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
                };
              });
              return {
                heading: heading ? { left: heading.left, top: heading.top, right: heading.right, bottom: heading.bottom } : null,
                btns,
              };
            });
            const north = boxes.btns.find((b) => /go north/i.test(b.label));
            assert.ok(north, "Expected Go north hotspot in Cairo Bazaar");
            assert.equal(
              rectIntersectionArea(north.rect, boxes.heading),
              0,
              `Go north hotspot overlapped #stage-heading: ${JSON.stringify({ north, heading: boxes.heading })}`,
            );
            for (const other of boxes.btns) {
              if (other === north) continue;
              assert.equal(
                rectIntersectionArea(north.rect, other.rect),
                0,
                `Go north hotspot overlapped ${other.label}`,
              );
            }
          }
          page.assertClean("LAUNCH-T2-F21-04");
        },
      );
    },
  });

  suite.test({
    id: "LAUNCH-T2-F21-05",
    feature: 21,
    tier: 2,
    title: "Arrest Memo starts closed: false with a distinct sprite from Larry before finale apprehension",
    tags: ["larry", "arrest-memo", "sprite"],
    fn: async ({ cli }) => {
      const st = await cli.initWorldJs("where-is-larry");
      const scene = await cli.getSceneJs(st);
      const memo = scene.allThings.find((t) => t.id === "arrest-memo" || /arrest memo/i.test(t.name));
      const larry = scene.allThings.find((t) => t.id === "leisure-suit-larry" || /leisure suit larry/i.test(t.name));
      assert.ok(memo, "Expected Arrest Memo in where-is-larry");
      assert.ok(larry, "Expected Leisure Suit Larry in where-is-larry");
      assert.equal(memo.properties?.closed, false, "Arrest Memo must start with closed: false before Larry is apprehended");

      const memoSprite = memo.sprite || memo.properties?.sprite || memo.kind;
      const larrySprite = larry.sprite || larry.properties?.sprite || larry.kind;
      assert.notEqual(memoSprite, larrySprite, "Arrest Memo must not share Leisure Suit Larry's sprite");
    },
  });

  // =========================================================================
  // F22 — Showcase DSL Adoption (blog-wiki, tiny-linkedin) (Boundary/Error)
  // =========================================================================

  suite.test({
    id: "LAUNCH-T2-F22-01",
    feature: 22,
    tier: 2,
    title: "In blog-wiki, guest mutations on Post and WikiPage return 401 with The Author Badge unlockHint",
    tags: ["blog-wiki", "auth", "401"],
    fn: async ({ cli }) => {
      const st = await cli.initWorldJs("blog-wiki");
      for (const act of [
        ["create", "post", null, { title: "Guest", slug: "guest", body: "No", published: true }],
        ["update", "racket-dispatch", null, { title: "Tamper" }],
        ["delete", "racket-dispatch", null, {}],
        ["create", "wikipage", null, { title: "Guest Wiki", slug: "gwiki", body: "No", published: true }],
      ]) {
        const res = await cli.runActionJs(st, ...act);
        assert.equal(res.status, 401, `Expected 401 on guest ${act[0]} ${act[1]}, got ${res.status}`);
        assertUnlockHint(res, { thingId: "author-badge" });
      }
    },
  });

  suite.test({
    id: "LAUNCH-T2-F22-02",
    feature: 22,
    tier: 2,
    title: "In blog-wiki, authenticated non-owner receives 403 when updating/deleting another user's Post",
    tags: ["blog-wiki", "owners", "403"],
    fn: async ({ cli }) => {
      const entry = await loadJsEntryExports(cli);
      let st = entry.initWorld("blog-wiki");
      st = entry.setSessionContext(st, "alice-id", "alice", true, "user", true);
      const created = entry.runAction(st, "create", "post", null, {
        title: "Alice Post",
        slug: "alice-blog-post",
        body: "Written by Alice.",
        published: true,
      });
      assert.equal(created.status, 201);
      const post = created.scene.allThings.find((t) => t.properties?.slug === "alice-blog-post");
      assert.ok(post);

      const bobState = entry.setSessionContext(created.state, "bob-id", "bob", true, "user", true);
      const upd = entry.runAction(bobState, "update", post.id, null, { title: "Bob Edit" });
      assert.equal(upd.status, 403, `Expected 403 for non-owner update in blog-wiki, got ${upd.status}`);

      const del = entry.runAction(bobState, "delete", post.id, null, {});
      assert.equal(del.status, 403, `Expected 403 for non-owner delete in blog-wiki, got ${del.status}`);
    },
  });

  suite.test({
    id: "LAUNCH-T2-F22-03",
    feature: 22,
    tier: 2,
    title: "In blog-wiki, creating a Post with duplicate slug 'hello-racket-world' returns 422",
    tags: ["blog-wiki", "unique", "422"],
    fn: async ({ cli }) => {
      let st = await cli.initWorldJs("blog-wiki");
      const unlockRes = await cli.runActionJs(st, "use", "author-badge");
      assert.equal(unlockRes.ok, true, `Expected author-badge unlock ok, got ${JSON.stringify(unlockRes.messages)}`);
      assert.equal(unlockRes.status, 200);
      st = unlockRes.state;
      const res = await cli.runActionJs(st, "create", "post", null, {
        title: "Duplicate Slug",
        slug: "hello-racket-world",
        body: "Should collide.",
        published: true,
      });
      assert.equal(res.status, 422, `Expected 422 on duplicate slug, got ${res.status}`);
    },
  });

  suite.test({
    id: "LAUNCH-T2-F22-04",
    feature: 22,
    tier: 2,
    title: "In tiny-linkedin, + New Contact defaults Route to /rolodex and preserves inputs on validation error",
    tags: ["tiny-linkedin", "compose", "validation", "playtest"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/#world=tiny-linkedin&mode=browse" }, async (page) => {
        const initialCards = await page.eval(() =>
          Array.from(document.querySelectorAll("#browse-records-container .record-card")).map((c) => c.textContent || ""),
        );

        await page.clickByMatch("#browse-content button", /^\+\s*New\s+Contact/i);
        await page.waitFor(() => Boolean(document.querySelector("#compose-dialog[open]")));

        const formMeta = await page.eval(() => {
          const dlg = document.querySelector("#compose-dialog");
          const routeSel = dlg.querySelector("select[name='roomId'], select[id*='route' i], select[id*='room' i]");
          const descInput = dlg.querySelector("input[name='description'], textarea[name='description'], [id*='description' i]");
          const nameInput = dlg.querySelector("input[name='name']");
          const rawLabels = Array.from(dlg.querySelectorAll("label")).map((l) => l.textContent || "");
          return {
            routeValue: routeSel?.value || "",
            hasDesc: Boolean(descInput),
            nameRequired: Boolean(nameInput?.required),
            rawTypeLabels: rawLabels.filter((txt) => /\((text|markdown|number|boolean|slug|email|url)\)/i.test(txt)),
          };
        });
        assert.match(formMeta.routeValue, /rolodex/i, `Expected + New Contact route default /rolodex, got '${formMeta.routeValue}'`);
        assert.equal(formMeta.hasDesc, true, "Expected Description field on + New Contact form");
        assert.equal(formMeta.nameRequired, true, "Expected Contact name input to have required attribute");
        assert.deepEqual(formMeta.rawTypeLabels, [], `Found raw schema type labels: ${JSON.stringify(formMeta.rawTypeLabels)}`);

        // 1. Empty name -> HTML5 constraint validation blocks submission, preserves inputs, keeps dialog open and Route at /rolodex
        await page.fill("#compose-dialog input[name='headline']", "Preserved Headline");
        await page.fill("#compose-dialog input[name='name']", "");
        const preSubmitValidity = await page.eval(() => {
          const nameInput = document.querySelector("#compose-dialog input[name='name']");
          return nameInput ? nameInput.checkValidity() : null;
        });
        assert.equal(preSubmitValidity, false, "Empty Contact.name must fail HTML5 checkValidity()");

        await page.eval(() => {
          const form = document.querySelector("#compose-dialog form");
          const btn = form?.querySelector("button[type='submit']");
          btn?.click();
        });
        await sleep(350);
        const afterHtml5 = await page.eval(() => {
          const dlg = document.querySelector("#compose-dialog");
          const routeSel = dlg?.querySelector("select[name='roomId'], select[id*='route' i], select[id*='room' i]");
          const cards = Array.from(document.querySelectorAll("#browse-records-container .record-card")).map((c) => c.textContent || "");
          return {
            stillOpen: Boolean(dlg?.open),
            routeValue: routeSel?.value || "",
            headlineValue: dlg?.querySelector("input[name='headline']")?.value || "",
            cardCount: cards.length,
            hasNamelessContact: cards.some((txt) => /\bcontact-\d+\b/i.test(txt)),
          };
        });
        assert.equal(afterHtml5.stillOpen, true, "HTML5 validation failure must keep + New Contact dialog open");
        assert.match(afterHtml5.routeValue, /rolodex/i, `Expected Route to stay /rolodex, got '${afterHtml5.routeValue}'`);
        assert.equal(afterHtml5.headlineValue, "Preserved Headline", "Expected sibling input values preserved on HTML5 validation failure");
        assert.equal(afterHtml5.cardCount, initialCards.length, "HTML5 validation failure must not create any Contact record");
        assert.equal(afterHtml5.hasNamelessContact, false, "HTML5 validation failure must not create nameless contact-* record");

        // 2. Whitespace-only name -> bypasses HTML5 required, triggers core 422 validation, preserves inputs & keeps dialog open
        await page.fill("#compose-dialog input[name='name']", "   ");
        await page.eval(() => {
          const form = document.querySelector("#compose-dialog form");
          const btn = form?.querySelector("button[type='submit']");
          btn?.click();
        });
        await page.waitFor(
          () => (document.querySelector("#compose-dialog .dialog-error")?.textContent || "").includes("422"),
          { timeoutMs: 4000, label: "422 validation banner on whitespace Contact.name" },
        );
        const afterCore422 = await page.eval(() => {
          const dlg = document.querySelector("#compose-dialog");
          const routeSel = dlg?.querySelector("select[name='roomId'], select[id*='route' i], select[id*='room' i]");
          const cards = Array.from(document.querySelectorAll("#browse-records-container .record-card")).map((c) => c.textContent || "");
          return {
            stillOpen: Boolean(dlg?.open),
            routeValue: routeSel?.value || "",
            nameValue: dlg?.querySelector("input[name='name']")?.value || "",
            headlineValue: dlg?.querySelector("input[name='headline']")?.value || "",
            errorText: dlg?.querySelector(".dialog-error")?.textContent || "",
            cardCount: cards.length,
            hasNamelessContact: cards.some((txt) => /\bcontact-\d+\b/i.test(txt)),
          };
        });
        assert.equal(afterCore422.stillOpen, true, "Core 422 validation failure must keep + New Contact dialog open");
        assert.match(afterCore422.routeValue, /rolodex/i, `Expected Route to stay /rolodex after 422, got '${afterCore422.routeValue}'`);
        assert.equal(afterCore422.nameValue, "   ", "Expected name input preserved after 422");
        assert.equal(afterCore422.headlineValue, "Preserved Headline", "Expected headline input preserved after 422");
        assert.match(afterCore422.errorText, /required/i, `Expected required validation error, got '${afterCore422.errorText}'`);
        assert.equal(afterCore422.cardCount, initialCards.length, "422 validation failure must not create any Contact record");
        assert.equal(afterCore422.hasNamelessContact, false, "422 validation failure must not create nameless contact-* record");
        page.assertClean("LAUNCH-T2-F22-04");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T2-F22-05",
    feature: 22,
    tier: 2,
    title: "In tiny-linkedin, #header-overflow-btn opens #utility-dialog and created Contact persists Description",
    tags: ["tiny-linkedin", "overflow", "crud", "playtest"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/#world=tiny-linkedin&mode=browse" }, async (page) => {
        await page.click("#header-overflow-btn", { label: "Header overflow button in tiny-linkedin" });
        await page.waitFor(() => Boolean(document.querySelector("#utility-dialog")?.open));
        await page.click("#utility-close-btn");

        await page.clickByMatch("#browse-content button", /^\+\s*New\s+Contact/i);
        await page.waitFor(() => Boolean(document.querySelector("#compose-dialog[open]")));
        await page.fill("#compose-dialog input[name='name']", "Ada Byron");
        await page.fill("#compose-dialog input[name='headline']", "Analytical Engine");
        await page.fill("#compose-dialog input[name='company']", "Babbage Co");
        await page.fill("#compose-dialog input[name='email']", "ada@byron.example.org");
        await page.fill("#compose-dialog [name='description']", "Pioneered symbolic computation notes.");
        await page.click("#compose-dialog button[type='submit']");
        await page.waitFor(() => !document.querySelector("#compose-dialog")?.open, { timeoutMs: 4000 });

        const cardsText = await page.text("#browse-records-container");
        assert.ok(cardsText.includes("Ada Byron"), "Expected newly created Contact 'Ada Byron'");
        assert.ok(
          cardsText.includes("Pioneered symbolic computation notes."),
          "Expected persisted Contact description text on card",
        );
        page.assertClean("LAUNCH-T2-F22-05");
      });
    },
  });
}
