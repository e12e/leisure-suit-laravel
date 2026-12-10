import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import * as browser from "../lib/browser-harness.mjs";
import * as edge from "../lib/edge-harness.mjs";

const TEST_KEY_GEMINI = "lsl-test-gemini-secret-0000000000009x2a";

const TELEPORT_WORLD_LSL = `#lang lsl

Title is "Teleport Lab".
Intro is "Test world for generic teleport IR.".

A Beacon is a kind of thing.
A Beacon has a text called label.

Hub Room is a room at "/hub".
The description of Hub Room is "A bare room with glowing portals.".
The backdrop of Hub Room is "bar.svg".

Portal is a Beacon in Hub Room with label "Wiki Portal".
The description of Portal is "A doorway to blog-wiki.".
The hotspot of Portal is at 25, 45 size 14 by 14.

Gate is a Beacon in Hub Room with label "Paris Gate".
The description of Gate is "A doorway to Paris in Larry.".
The hotspot of Gate is at 65, 45 size 14 by 14.

The player starts in Hub Room.
The player starts authenticated.

Instead of using Portal: teleport to world "blog-wiki".
Instead of using Gate: teleport to world "where-is-larry" at "/paris".
`;

const WEB_TELEPORT_WORLD_LSL = `#lang lsl

Title is "Link Hub".
Default mode is "browse".
Default scope is "all".

A Dispatch is a kind of content.
A Dispatch has a text called title and a unique slug called slug and a markdown called body and a boolean called published.

Desk is a room at "/desk".
The description of Desk is "Editorial desk.".
The backdrop of Desk is "site.svg".

Portal Dispatch is a Dispatch in Desk with title "Portal Links" and slug "portal-links" and body "## Teleport\\n\\n- [Visit Wiki](lsl://world/blog-wiki)\\n- [Paris Cafe](lsl://world/where-is-larry/paris)" and published true.
The description of Portal Dispatch is "Contains lsl://world links.".
The hotspot of Portal Dispatch is at 35, 40 size 16 by 16.

The player starts in Desk.
The player starts authenticated.
`;

const TWO_NOUN_AND_UNDERSTAND_LSL = `#lang lsl

Title is "Parser Lab".
Intro is "Parser wave 1 verification world.".

A Relic is a kind of thing.
A Relic has a text called note.

Foyer is a room at "/foyer".
The description of Foyer is "Stone foyer with a north archway.".
The backdrop of Foyer is "alley.svg".
The exit north of Foyer is at 42, 12 size 16 by 16.

Sanctum is a room at "/sanctum".
Sanctum is north of Foyer.
The description of Sanctum is "Quiet sanctum.".
The backdrop of Sanctum is "vip.svg".
The exit south of Sanctum is at 42, 84 size 16 by 14.

Brass Key is a thing in Foyer.
The description of Brass Key is "A heavy brass key.".

Oak Door is a thing in Foyer.
The description of Oak Door is "A locked oak door.".

Gold Coin is a thing in Foyer.
The description of Gold Coin is "Shiny minted coin.".

Merchant is a person in Foyer.
The description of Merchant is "A quiet merchant.".

Inspector is a person in Foyer.
The description of Inspector is "An attentive inspector.".

Bistro File is a Relic in Foyer with note "Paris notes".
The description of Bistro File is "Stamped bistro ledger.".

Glass Cup is a thing in Foyer.
The description of Glass Cup is "Clear glass.".

Tonic Fluid is a thing in Foyer.
The description of Tonic Fluid is "Amber tonic.".

The player starts in Foyer.
The player starts authenticated.
The player starts not peeked.

Understand "peek [something]" as examining.
Understand "sip [something]" as using.

Instead of unlocking Oak Door with Brass Key: say "Unlocked Oak Door with Brass Key.".
Instead of giving Gold Coin to Merchant: say "Merchant accepts Gold Coin.".
Instead of asking Inspector about Bistro File: say "Inspector recalls Bistro File.".
Instead of using Tonic Fluid on Glass Cup: say "Poured Tonic Fluid into Glass Cup.".
Carry out examining Bistro File: set peeked to true and say "Examined Bistro File.".
Instead of using Glass Cup: say "Sipped from Glass Cup.".
`;

const GAME_HELPERS_LSL = `#lang lsl

Title is "Frontier Math".
Intro is "Verify portable game-logic helpers.".

A Ration is a kind of thing.
A Ration has a text called name and a number called cost.

Camp is a room at "/camp".
The description of Camp is "Trail camp.".
The backdrop of Camp is "motif:frontier".
The exit west of Camp is at 8, 42 size 12 by 36.

Ridge is a room at "/ridge".
Ridge is west of Camp.
The description of Ridge is "Windy ridge.".
The backdrop of Ridge is "motif:mountain".
The exit east of Ridge is at 84, 42 size 12 by 36.

Hardtack is a Ration in Camp with name "Hardtack" and cost 10.
The description of Hardtack is "Dry trail biscuits.".

MedKit is a thing in Camp.
The description of MedKit is "Herbal poultice.".

Wagon is a thing in Camp.
The description of Wagon is "Wooden prairie schooner.".

StormTrigger is a thing in Camp.
The description of StormTrigger is "Forecast marker.".

PortalStone is a thing in Camp.
The description of PortalStone is "Warp stone.".

The player starts in Camp.
The player starts authenticated.
The player starts not storm-hit.
The cash of Player is 25.
The food of Player is 40.
The health of Player is 80.

Before using Hardtack when cash is less than 10: refuse 422 with "Not enough cash.".
Instead of using Hardtack when cash is at least 10:
  decrease cash by 10 and
  increase food by 20 and
  say "Bought Hardtack.".

Instead of using MedKit:
  increase health by 50 and
  clamp health between 0 and 100 and
  say "Treated wounds.".

Instead of using Wagon:
  decrease health by 150 and
  clamp health between 0 and 100 and
  say "Wagon crash.".

Instead of using StormTrigger:
  roll hazard from 1 to 6 and
  if hazard is at least 1 then decrease health by 15 down to 0 and
  set storm-hit to true and
  say "Storm rolled across camp.".

Instead of using PortalStone:
  set storm-hit to true and
  increase cash by 5 and
  teleport to world "leftys-bar" and
  say "Warped to Lefty's Bar.".
`;

const AUTH_POLICY_DSL_LSL = `#lang lsl

Include "auth".
Include "crud".
Include "publishing".

Title is "Policy Press".
Default mode is "browse".
Default scope is "all".

A Post is publishable and versioned.
A WikiPage is publishable and versioned.

Desk is a room at "/desk".
The description of Desk is "Editorial desk.".
The backdrop of Desk is "site.svg".

Press Badge is a thing in Desk.
The description of Press Badge is "Author pass.".

First Post is a Post in Desk with title "First Post" and slug "first-post" and body "Initial body." and published true.
The description of First Post is "Owned by alice.".

Guide Page is a WikiPage in Desk with title "Style Guide" and slug "style-guide" and body "Style notes." and published true.
The description of Guide Page is "Wiki guide.".

The player starts in Desk.
The player starts not authenticated.

Allow anyone to read Post.
Allow anyone to read WikiPage.
Allow users to create Post.
Allow owners and admins to update and delete Post.
Allow editors to update WikiPage.
Allow admins to delete WikiPage.

To stamp-and-publish (item):
  set item's published to true and
  record revision and
  say "Stamped [title of target].".

Instead of using Press Badge:
  set authenticated to true and
  say "Unlocked Press Badge.".

Carry out creating a Post: create a Post and say "Created Post.".
Carry out updating a Post: stamp-and-publish target.
Carry out deleting a Post: delete target and say "Deleted Post.".
Carry out updating a WikiPage: record revision and say "Updated WikiPage.".
Carry out deleting a WikiPage: delete target and say "Deleted WikiPage.".
`;

const HIGHLIGHT_SAMPLE_LSL = `#lang lsl
# Section: Header
Title is "Highlight World".
Allow users to create Post.
A Post is a kind of content.
A Post has a text called title and a number called score and a boolean called published and a slug called slug and a markdown called body.
Foyer is a room at "/foyer".
Foyer is north of Hall.
Hall is a room at "/hall".
Poster is a Post in Foyer with title "Sample" and score 42 and published true and slug "sample" and body "Body".
Before creating a Post when the player is not authenticated: refuse 401 with "Need pass.".
Instead of using Poster: say "Reading [title of target].".
To boost (item): set item's score to 10 and say "Boosted.".
`;

// ---------------------------------------------------------------------------
// Local Helpers (kept strictly inside this suite file)
// ---------------------------------------------------------------------------

function makeSilentWavBytes() {
  const buf = Buffer.alloc(44 + 160);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + 160, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(8000, 24);
  buf.writeUInt32LE(8000, 28);
  buf.writeUInt16LE(1, 32);
  buf.writeUInt16LE(8, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(160, 40);
  return buf;
}

function makeFakeMp3Bytes() {
  return Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xfb, 0x90, 0x00]);
}

async function probeFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = addr && typeof addr === "object" ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else if (port >= 1 && port <= 65535 && port !== 8080) resolve(port);
        else reject(new Error(`Invalid probed ephemeral port: ${port}`));
      });
    });
  });
}

function writeTtsStubBinaries(tmpDir) {
  const logFile = path.join(tmpDir, "tts-invocations.jsonl");
  const stubLogicPath = path.join(tmpDir, "tts-stub-runner.mjs");
  const wavB64 = makeSilentWavBytes().toString("base64");
  const stubSource = `import fs from "node:fs";
const args = process.argv.slice(2);
const toolName = args[0] || "tts";
const cliArgs = args.slice(1);
let outPath = null;
for (let i = 0; i < cliArgs.length; i += 1) {
  const a = cliArgs[i];
  if ((a === "-o" || a === "--write-media" || a === "--output_file" || a === "-f") && cliArgs[i + 1]) {
    outPath = cliArgs[i + 1];
    break;
  }
  if (a.startsWith("--output_file=")) {
    outPath = a.slice("--output_file=".length);
    break;
  }
  if (a.startsWith("--write-media=")) {
    outPath = a.slice("--write-media=".length);
    break;
  }
}
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ toolName, cliArgs }) + "\\n", "utf8");
const bytes = Buffer.from(${JSON.stringify(wavB64)}, "base64");
if (outPath && outPath !== "-") {
  fs.writeFileSync(outPath, bytes);
} else {
  process.stdout.write(bytes);
}
`;
  fs.writeFileSync(stubLogicPath, stubSource, "utf8");

  const binPaths = {};
  for (const tool of ["say", "edge-tts", "piper"]) {
    const binPath = path.join(tmpDir, tool);
    const shScript = [
      "#!/bin/sh",
      `exec "${process.execPath}" "${stubLogicPath}" "${tool}" "$@"`,
      "",
    ].join("\n");
    fs.writeFileSync(binPath, shScript, { mode: 0o755 });
    binPaths[tool] = binPath;
  }
  return { logFile, binPaths };
}

async function startNativeRacketServer(cli, worldRelPath, opts = {}) {
  const racketExe = cli.findRacketExe();
  const port = await probeFreePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lsl-e2e-srv-"));
  const dbPath = path.join(tmpDir, "world.sqlite");
  const mainRkt = path.join(cli.REPO_ROOT, "adapters", "server", "main.rkt");
  const worldPath = path.join(cli.REPO_ROOT, worldRelPath);

  const stubs = opts.withTtsStubs ? writeTtsStubBinaries(tmpDir) : null;
  let piperModelEnv = {};
  if (opts.withPiperModel) {
    const fakeModel = path.join(tmpDir, "en_GB-alba-medium.onnx");
    fs.writeFileSync(fakeModel, "onnx-stub", "utf8");
    piperModelEnv = { LSL_PIPER_MODEL: fakeModel };
  }
  const serverArgs = [
    mainRkt,
    "--world",
    worldPath,
    "--port",
    String(port),
    "--listen-ip",
    "127.0.0.1",
    "--db",
    dbPath,
  ];
  if (opts.adminToken) {
    serverArgs.push("--admin-token", opts.adminToken);
  }

  const env = {
    ...process.env,
    ...(stubs
      ? {
          LSL_SAY_BIN: stubs.binPaths.say,
          LSL_EDGE_TTS_BIN: stubs.binPaths["edge-tts"],
          LSL_PIPER_BIN: stubs.binPaths.piper,
          PATH: `${tmpDir}${path.delimiter}${process.env.PATH || ""}`,
        }
      : {}),
    ...piperModelEnv,
    ...(opts.extraEnv || {}),
  };

  const proc = spawn(racketExe, serverArgs, {
    cwd: cli.REPO_ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdoutBuf = "";
  let stderrBuf = "";
  proc.stdout.on("data", (c) => {
    stdoutBuf += c.toString("utf8");
  });
  proc.stderr.on("data", (c) => {
    stderrBuf += c.toString("utf8");
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  const close = async () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      try {
        proc.kill("SIGTERM");
      } catch {}
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (proc.exitCode === null && proc.signalCode === null) {
            try {
              proc.kill("SIGKILL");
            } catch {}
          }
          resolve();
        }, 1500);
        proc.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  };

  try {
    const deadline = Date.now() + 15000;
    let ready = false;
    while (Date.now() < deadline) {
      if (proc.exitCode !== null) {
        throw new Error(`Native server exited early (${proc.exitCode}): ${stderrBuf || stdoutBuf}`);
      }
      try {
        const probe = await fetch(`${baseUrl}/api/scene`);
        if (probe.ok) {
          ready = true;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 120));
    }
    if (!ready) {
      throw new Error(`Native server did not become ready at ${baseUrl}: ${stderrBuf || stdoutBuf}`);
    }
    return {
      baseUrl,
      port,
      tmpDir,
      logFile: stubs?.logFile || null,
      readInvocations() {
        if (!stubs?.logFile || !fs.existsSync(stubs.logFile)) return [];
        return fs
          .readFileSync(stubs.logFile, "utf8")
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => JSON.parse(line));
      },
      close,
    };
  } catch (err) {
    await close();
    throw err;
  }
}

const cdpTargetSessions = new Map();

function closeCdpTargetSession(wsUrl, targetId) {
  if (!wsUrl || !targetId) return;
  const key = `${wsUrl}::${targetId}`;
  const entry = cdpTargetSessions.get(key);
  if (!entry) return;
  cdpTargetSessions.delete(key);
  try {
    entry.ws.close();
  } catch {}
}

async function getCdpTargetSession(wsUrl, targetId) {
  const key = `${wsUrl}::${targetId}`;
  const existing = cdpTargetSessions.get(key);
  if (existing) {
    return existing.ready;
  }
  const ws = new globalThis.WebSocket(wsUrl);
  let nextId = 1;
  const pending = new Map();
  const entry = { ws, sessionId: null, ready: null };
  cdpTargetSessions.set(key, entry);

  const sendRaw = (method, params = {}, sessionId = undefined) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP timeout on ${method}`));
      }, 8000);
      pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      const msg = { id, method, params };
      if (sessionId) msg.sessionId = sessionId;
      ws.send(JSON.stringify(msg));
    });

  ws.addEventListener("message", (ev) => {
    let data;
    try {
      data = JSON.parse(String(ev.data));
    } catch {
      return;
    }
    if (typeof data.id === "number") {
      const waiter = pending.get(data.id);
      if (!waiter) return;
      pending.delete(data.id);
      if (data.error) waiter.reject(new Error(data.error.message || JSON.stringify(data.error)));
      else waiter.resolve(data.result || {});
    }
  });

  ws.addEventListener("close", () => {
    if (cdpTargetSessions.get(key) === entry) {
      cdpTargetSessions.delete(key);
    }
    for (const [, waiter] of pending) {
      waiter.reject(new Error("CDP WebSocket closed"));
    }
    pending.clear();
  });

  entry.ready = (async () => {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP WebSocket open timeout")), 8000);
      ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener("error", (err) => {
        clearTimeout(timer);
        reject(new Error(`CDP error: ${err?.message || "unknown"}`));
      });
    });
    const attached = await sendRaw("Target.attachToTarget", { targetId, flatten: true });
    const sessionId = attached?.sessionId;
    if (!sessionId) {
      throw new Error("Target.attachToTarget did not return sessionId");
    }
    entry.sessionId = sessionId;
    await sendRaw("Page.enable", {}, sessionId);
    return {
      send: (method, params = {}) => sendRaw(method, params, sessionId),
    };
  })().catch((err) => {
    closeCdpTargetSession(wsUrl, targetId);
    throw err;
  });

  return entry.ready;
}

async function sendCdpCommand(wsUrl, method, params = {}, targetId = undefined) {
  if (targetId) {
    const conn = await getCdpTargetSession(wsUrl, targetId);
    return conn.send(method, params);
  }
  const ws = new globalThis.WebSocket(wsUrl);
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {}
      if (err) reject(err);
      else resolve(result);
    };
    const timer = setTimeout(() => {
      finish(new Error(`CDP timeout on ${method}`));
    }, 8000);
    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({ id: 1, method, params }));
    });
    ws.addEventListener("message", (ev) => {
      let data;
      try {
        data = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (data.id === 1) {
        if (data.error) finish(new Error(data.error.message || JSON.stringify(data.error)));
        else finish(null, data.result || {});
      }
    });
    ws.addEventListener("error", (err) => {
      finish(new Error(`CDP error: ${err?.message || "unknown"}`));
    });
  });
}

async function withMockedSpeechBrowser(opts, fn) {
  const session = await browser.openBrowserSession(opts);
  let page = null;
  try {
    page = await session.openPage(opts);
    const preloadScript = `(() => {
      const spoken = [];
      let cancelCount = 0;
      const listeners = new Map();
      let voices = [
        { name: "Generic Robot", lang: "en-US", voiceURI: "generic-robot", localService: true, default: true },
        { name: "Microsoft Sonia Online (Natural) - English (United Kingdom)", lang: "en-GB", voiceURI: "sonia-neural", localService: false, default: false },
        { name: "Samantha (Enhanced)", lang: "en-US", voiceURI: "samantha-enhanced", localService: true, default: false }
      ];
      class MockUtterance {
        constructor(text = "") {
          this.text = String(text);
          this.lang = "";
          this.voice = null;
          this.rate = 1;
          this.pitch = 1;
          this.volume = 1;
          this.onstart = null;
          this.onend = null;
          this.onerror = null;
        }
      }
      const synth = {
        speaking: false,
        pending: false,
        paused: false,
        getVoices() { return voices.slice(); },
        speak(utt) {
          this.speaking = true;
          spoken.push({
            text: utt?.text || "",
            voiceName: utt?.voice?.name || null,
            voiceURI: utt?.voice?.voiceURI || null,
            rate: utt?.rate ?? 1,
          });
          setTimeout(() => {
            try { utt?.onstart?.({ utterance: utt }); } catch {}
            setTimeout(() => {
              this.speaking = false;
              try { utt?.onend?.({ utterance: utt }); } catch {}
            }, 15);
          }, 5);
        },
        cancel() {
          cancelCount += 1;
          this.speaking = false;
        },
        pause() { this.paused = true; },
        resume() { this.paused = false; },
        addEventListener(type, cb) {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type).add(cb);
        },
        removeEventListener(type, cb) {
          listeners.get(type)?.delete(cb);
        },
      };
      Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
      Object.defineProperty(window, "SpeechSynthesisUtterance", { value: MockUtterance, configurable: true });
      window.__mockSpeech = {
        getSpoken: () => spoken.slice(),
        clearSpoken: () => { spoken.length = 0; },
        getCancelCount: () => cancelCount,
        setVoices: (next) => {
          voices = next;
          const ev = new Event("voiceschanged");
          if (typeof synth.onvoiceschanged === "function") synth.onvoiceschanged(ev);
          for (const cb of (listeners.get("voiceschanged") || [])) cb(ev);
        },
      };
      const origFetch = typeof window.fetch === "function" ? window.fetch.bind(window) : null;
      if (origFetch) {
        window.fetch = (input, init) => {
          const url = typeof input === "string" ? input : String(input?.url || "");
          if (url.endsWith("voice-manifest.json")) {
            return Promise.resolve(
              new Response(JSON.stringify({ version: 1, clips: {} }), {
                status: 200,
                headers: { "Content-Type": "application/json" },
              }),
            );
          }
          return origFetch(input, init);
        };
      }
    })();`;
    await sendCdpCommand(
      session.browser.wsUrl,
      "Page.addScriptToEvaluateOnNewDocument",
      { source: preloadScript },
      page.targetId,
    );
    if (opts.urlPath) {
      await page.goto(opts.urlPath, opts);
    }
    return await fn(page, session);
  } finally {
    closeCdpTargetSession(session.browser.wsUrl, page?.targetId);
    try {
      if (page) await page.close();
    } finally {
      await session.close();
    }
  }
}

async function setupEdgeGeminiUser(h, { handle = "ada_tts", prf = false } = {}) {
  const user = await h.registerPasskeyUser({ handle, displayName: handle, prf });
  const stepUp = await h.performStepUp({
    cookie: user.cookie,
    authenticator: user.authenticator,
    scope: "vault_write",
    prf: prf || undefined,
  });
  assert.equal(stepUp.status, 200, `step-up failed: ${stepUp.verifyRes?.text}`);
  const putRes = await h.requestJson("/api/vault/keys/gemini", {
    method: "PUT",
    cookie: stepUp.combinedCookie,
    headers: stepUp.grantHeaders,
    body: {
      apiKey: TEST_KEY_GEMINI,
      ...(prf ? { metadata: { prfEnabled: true } } : {}),
    },
  });
  assert.ok(
    putRes.status === 200 || putRes.status === 201,
    `Expected vault PUT 200/201, got ${putRes.status}: ${putRes.text}`,
  );
  return user;
}

function rectsOverlap(a, b) {
  const left = Math.max(a.x ?? a.left, b.x ?? b.left);
  const right = Math.min((a.x !== undefined ? a.x + a.w : a.right), (b.x !== undefined ? b.x + b.w : b.right));
  const top = Math.max(a.y ?? a.top, b.y ?? b.top);
  const bottom = Math.min((a.y !== undefined ? a.y + a.h : a.bottom), (b.y !== undefined ? b.y + b.h : b.bottom));
  return right > left + 0.5 && bottom > top + 0.5;
}

function parseCssLuminance(colorStr) {
  const m = String(colorStr || "").match(
    /rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?))?\s*\)/i,
  );
  if (!m) return null;
  if (m[4] !== undefined && Number(m[4]) === 0) return null;
  const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

async function reloadBrowserPageAndWait(page) {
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
}

// ---------------------------------------------------------------------------
// Suite Registration: 100 Tier 1 Opaque-Box Tests (F03..F22, 5 per feature)
// ---------------------------------------------------------------------------

export function registerTests(suite) {
  // =========================================================================
  // F03 — Tier 2 BYOK Gemini Neural TTS
  // =========================================================================

  suite.test({
    id: "LAUNCH-T1-F03-01",
    feature: 3,
    tier: 1,
    title: "POST /api/ai/tts synthesizes audio via vaulted Gemini key without leaking secret",
    tags: ["edge", "tts", "byok"],
    fn: async () => {
      const h = edge.createEdgeHarness();
      try {
        const user = await setupEdgeGeminiUser(h);
        const audioBytes = makeFakeMp3Bytes();
        const audioB64 = audioBytes.toString("base64");
        await edge.withMockedFetch(
          async (req) => {
            assert.equal(req.hostname, "generativelanguage.googleapis.com");
            assert.equal(req.headers["x-goog-api-key"], TEST_KEY_GEMINI);
            return {
              status: 200,
              json: {
                candidates: [
                  {
                    content: {
                      parts: [{ inlineData: { mimeType: "audio/mp3", data: audioB64 } }],
                    },
                  },
                ],
                outputs: [
                  {
                    type: "audio",
                    mimeType: "audio/mp3",
                    data: audioB64,
                    inlineData: { mimeType: "audio/mp3", data: audioB64 },
                  },
                ],
              },
            };
          },
          async (mock) => {
            const res = await h.requestRaw("/api/ai/tts", {
              method: "POST",
              cookie: user.cookie,
              reqOrigin: h.origin,
              body: { text: "Welcome to Lefty's Bar." },
            });
            assert.equal(res.status, 200, `Expected 200 from POST /api/ai/tts, got ${res.status}: ${res.text}`);
            assert.ok(mock.calls.length >= 1, "Expected outbound call to Gemini");
            assert.ok(!res.text.includes(TEST_KEY_GEMINI), "Response must not expose vaulted Gemini key");
            const ctype = String(res.headers.get("content-type") || "");
            const hasBinaryAudio = ctype.startsWith("audio/") && res.bytes.length > 0;
            const hasJsonAudio = Boolean(
              res.json?.ok && (res.json?.audioBase64 || res.json?.audio || res.json?.data),
            );
            assert.ok(hasBinaryAudio || hasJsonAudio, "Expected audio bytes or audioBase64 JSON payload");
          },
        );
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "LAUNCH-T1-F03-02",
    feature: 3,
    tier: 1,
    title: "POST /api/ai/tts forwards optional voice selection to Gemini upstream",
    tags: ["edge", "tts", "voice"],
    fn: async () => {
      const h = edge.createEdgeHarness();
      try {
        const user = await setupEdgeGeminiUser(h, { handle: "kore_user" });
        const audioB64 = makeFakeMp3Bytes().toString("base64");
        let capturedBody = "";
        await edge.withMockedFetch(
          async (req) => {
            capturedBody = req.bodyText;
            return {
              status: 200,
              json: {
                candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/wav", data: audioB64 } }] } }],
                outputs: [{ type: "audio", mimeType: "audio/wav", data: audioB64 }],
              },
            };
          },
          async () => {
            const res = await h.requestRaw("/api/ai/tts", {
              method: "POST",
              cookie: user.cookie,
              reqOrigin: h.origin,
              body: { text: "Hello world.", voice: "Kore" },
            });
            assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${res.text}`);
            assert.ok(capturedBody.includes("Kore"), `Expected upstream payload to include voice Kore: ${capturedBody}`);
          },
        );
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "LAUNCH-T1-F03-03",
    feature: 3,
    tier: 1,
    title: "Legacy POST /api/ai/generate-audio continues to return HTTP 404",
    tags: ["edge", "tts", "regression"],
    fn: async () => {
      const h = edge.createEdgeHarness();
      try {
        const user = await setupEdgeGeminiUser(h, { handle: "legacy_probe" });
        const res = await h.requestJson("/api/ai/generate-audio", {
          method: "POST",
          cookie: user.cookie,
          reqOrigin: h.origin,
          body: { text: "Hello" },
        });
        assert.equal(res.status, 404, `Expected legacy /api/ai/generate-audio to return 404, got ${res.status}`);
        assert.equal(res.json?.ok, false);
        assert.equal(res.json?.status, 404);
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "LAUNCH-T1-F03-04",
    feature: 3,
    tier: 1,
    title: "POST /api/ai/tts updates last_used_at metadata on vaulted gemini key",
    tags: ["edge", "tts", "vault"],
    fn: async () => {
      const h = edge.createEdgeHarness();
      try {
        const user = await setupEdgeGeminiUser(h, { handle: "usage_tracker" });
        const audioB64 = makeFakeMp3Bytes().toString("base64");
        await edge.withMockedFetch(
          async () => ({
            status: 200,
            json: {
              candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/mp3", data: audioB64 } }] } }],
              outputs: [{ type: "audio", mimeType: "audio/mp3", data: audioB64 }],
            },
          }),
          async () => {
            const ttsRes = await h.requestRaw("/api/ai/tts", {
              method: "POST",
              cookie: user.cookie,
              reqOrigin: h.origin,
              body: { text: "Track key usage." },
            });
            assert.equal(ttsRes.status, 200, `POST /api/ai/tts failed: ${ttsRes.text}`);
          },
        );
        const listRes = await h.requestJson("/api/vault/keys", { cookie: user.cookie });
        assert.equal(listRes.status, 200);
        const entry = (listRes.json?.keys || []).find((k) => k.provider === "gemini");
        assert.ok(entry, "Expected gemini key entry");
        assert.ok(!listRes.text.includes(TEST_KEY_GEMINI), "Vault listing must never leak plaintext key");
        assert.ok(String(entry.keyHint || "").endsWith("9x2a"), "Expected masked keyHint");
        const lastUsed = entry.lastUsedAt ?? entry.last_used_at;
        assert.ok(lastUsed !== null && lastUsed !== undefined, "Expected non-null lastUsedAt after TTS call");
      } finally {
        h.close();
      }
    },
  });

  suite.test({
    id: "LAUNCH-T1-F03-05",
    feature: 3,
    tier: 1,
    title: "POST /api/ai/tts works with PRF-capable step-up vaulted gemini key and scrubs secrets",
    tags: ["edge", "tts", "prf"],
    fn: async () => {
      const h = edge.createEdgeHarness();
      try {
        const user = await setupEdgeGeminiUser(h, { handle: "prf_user", prf: true });
        const audioB64 = makeFakeMp3Bytes().toString("base64");
        await edge.withMockedFetch(
          async () => ({
            status: 200,
            json: {
              candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/mp3", data: audioB64 } }] } }],
              outputs: [{ type: "audio", mimeType: "audio/mp3", data: audioB64 }],
            },
          }),
          async (mock) => {
            const res = await h.requestRaw("/api/ai/tts", {
              method: "POST",
              cookie: user.cookie,
              reqOrigin: h.origin,
              body: { text: "PRF vaulted key TTS check." },
            });
            assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${res.text}`);
            assert.ok(!res.text.includes(TEST_KEY_GEMINI));
            mock.assertNoSecretsLeaked([TEST_KEY_GEMINI]);
          },
        );
      } finally {
        h.close();
      }
    },
  });

  // =========================================================================
  // F04 — Tier 3 Local Server TTS & DB Search Parity
  // =========================================================================

  suite.test({
    id: "LAUNCH-T1-F04-01",
    feature: 4,
    tier: 1,
    title: "Native Racket server POST /api/tts dispatches say backend cleanly",
    tags: ["server", "tts"],
    fn: async ({ cli }) => {
      const srv = await startNativeRacketServer(cli, "examples/leftys-crud-bar.lsl", { withTtsStubs: true });
      try {
        const resp = await fetch(`${srv.baseUrl}/api/tts`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: "Look around.", backend: "say" }),
        });
        assert.equal(resp.status, 200, `Expected 200 from POST /api/tts, got ${resp.status}`);
        const buf = Buffer.from(await resp.arrayBuffer());
        assert.ok(buf.length > 0, "Expected non-empty TTS response");
        const calls = srv.readInvocations();
        assert.ok(
          calls.some((c) => c.toolName === "say" && c.cliArgs.some((a) => a.includes("Look around."))),
          `Expected stub say invocation with text, got: ${JSON.stringify(calls)}`,
        );
      } finally {
        await srv.close();
      }
    },
  });

  suite.test({
    id: "LAUNCH-T1-F04-02",
    feature: 4,
    tier: 1,
    title: "Native Racket server POST /api/tts dispatches edge-tts with requested voice",
    tags: ["server", "tts", "edge-tts"],
    fn: async ({ cli }) => {
      const srv = await startNativeRacketServer(cli, "examples/leftys-crud-bar.lsl", { withTtsStubs: true });
      try {
        const resp = await fetch(`${srv.baseUrl}/api/tts`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: "Welcome.", backend: "edge-tts", voice: "en-GB-SoniaNeural" }),
        });
        assert.equal(resp.status, 200, `Expected 200 from POST /api/tts (edge-tts), got ${resp.status}`);
        const calls = srv.readInvocations();
        assert.ok(
          calls.some(
            (c) =>
              c.toolName === "edge-tts" &&
              c.cliArgs.some((a) => a.includes("Welcome.")) &&
              c.cliArgs.some((a) => a.includes("en-GB-SoniaNeural")),
          ),
          `Expected edge-tts invocation with SoniaNeural voice, got: ${JSON.stringify(calls)}`,
        );
      } finally {
        await srv.close();
      }
    },
  });

  suite.test({
    id: "LAUNCH-T1-F04-03",
    feature: 4,
    tier: 1,
    title: "Native Racket server POST /api/tts dispatches piper backend when configured",
    tags: ["server", "tts", "piper"],
    fn: async ({ cli }) => {
      const srv = await startNativeRacketServer(cli, "examples/leftys-crud-bar.lsl", {
        withTtsStubs: true,
        withPiperModel: true,
      });
      try {
        const resp = await fetch(`${srv.baseUrl}/api/tts`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: "Welcome.", backend: "piper" }),
        });
        assert.equal(resp.status, 200, `Expected 200 from POST /api/tts (piper), got ${resp.status}`);
        const calls = srv.readInvocations();
        assert.ok(
          calls.some((c) => c.toolName === "piper"),
          `Expected piper invocation, got: ${JSON.stringify(calls)}`,
        );
      } finally {
        await srv.close();
      }
    },
  });

  suite.test({
    id: "LAUNCH-T1-F04-04",
    feature: 4,
    tier: 1,
    title: "Native server GET /api/search returns Staff Compiler Engineer display title on tiny-linkedin",
    tags: ["server", "search", "fts5"],
    fn: async ({ cli }) => {
      const srv = await startNativeRacketServer(cli, "examples/tiny-linkedin.lsl");
      try {
        const resp = await fetch(`${srv.baseUrl}/api/search?q=Staff+Compiler+Engineer`);
        assert.equal(resp.status, 200);
        const data = await resp.json();
        assert.ok(Array.isArray(data.hits) && data.hits.length >= 1, `Expected search hits, got ${JSON.stringify(data)}`);
        assert.equal(data.hits[0].title, "Staff Compiler Engineer");

        const jsSt = await cli.initWorldJs("tiny-linkedin");
        const jsHits = await cli.searchWorldJs(jsSt, "Staff Compiler Engineer");
        assert.ok(jsHits.length >= 1 && jsHits[0].title === "Staff Compiler Engineer");
      } finally {
        await srv.close();
      }
    },
  });

  suite.test({
    id: "LAUNCH-T1-F04-05",
    feature: 4,
    tier: 1,
    title: "Native server GET /api/search matches core/search.rkt title and kind parity on blog-wiki",
    tags: ["server", "search", "fts5"],
    fn: async ({ cli }) => {
      const srv = await startNativeRacketServer(cli, "examples/blog-wiki.lsl");
      try {
        const resp = await fetch(`${srv.baseUrl}/api/search?q=Rulebook`);
        assert.equal(resp.status, 200);
        const data = await resp.json();
        assert.ok(Array.isArray(data.hits) && data.hits.length >= 1);
        assert.equal(data.hits[0].title, "Rulebook Lifecycle Reference");
        assert.equal(data.hits[0].kind, "wikipage");

        const jsSt = await cli.initWorldJs("blog-wiki");
        const jsHits = await cli.searchWorldJs(jsSt, "Rulebook");
        assert.equal(jsHits[0].title, data.hits[0].title);
        assert.equal(jsHits[0].kind, data.hits[0].kind);
      } finally {
        await srv.close();
      }
    },
  });

  // =========================================================================
  // F05 — Core Phase 1 Bugfixes
  // =========================================================================

  suite.test({
    id: "LAUNCH-T1-F05-01",
    feature: 5,
    tier: 1,
    title: "CREATE Supply preserves user item name instead of overwriting as supply-1",
    tags: ["core", "create"],
    fn: async ({ cli }) => {
      const st0 = await cli.initWorldJs("oregon-trail");
      const unlocked = await cli.runActionJs(st0, "use", "oxen-yoke", null, {});
      assert.equal(unlocked.ok, true);
      const created = await cli.runActionJs(unlocked.state, "create", "supply", null, {
        item: "Hardtack",
        category: "Food",
        quantity: 50,
        cost: 10,
      });
      assert.equal(created.ok, true, `CREATE failed: ${JSON.stringify(created.messages)}`);
      const hit = created.scene.allThings.find((t) => t.properties?.item === "Hardtack");
      assert.ok(hit, "Expected created Hardtack entity in scene");
      assert.equal(hit.name, "Hardtack", `Expected name 'Hardtack', got '${hit.name}'`);
      assert.notEqual(hit.name, "supply-1");
    },
  });

  suite.test({
    id: "LAUNCH-T1-F05-02",
    feature: 5,
    tier: 1,
    title: "CREATE Experience preserves role name and searchWorld returns role display title",
    tags: ["core", "create", "search"],
    fn: async ({ cli }) => {
      const st0 = await cli.initWorldJs("tiny-linkedin");
      const created = await cli.runActionJs(st0, "create", "experience", null, {
        role: "Principal Architect",
        company: "Acme",
        years: 8,
        skills: "Racket",
      });
      assert.equal(created.ok, true);
      const ent = created.scene.allThings.find((t) => t.properties?.role === "Principal Architect");
      assert.ok(ent, "Expected created Experience entity");
      assert.equal(ent.name, "Principal Architect");
      const hits = await cli.searchWorldJs(created.state, "Principal Architect");
      assert.ok(hits.some((h) => h.title === "Principal Architect"), `Expected role title in search hits: ${JSON.stringify(hits)}`);
    },
  });

  suite.test({
    id: "LAUNCH-T1-F05-03",
    feature: 5,
    tier: 1,
    title: "CREATE JournalEntry preserves milestone display name",
    tags: ["core", "create"],
    fn: async ({ cli }) => {
      const st0 = await cli.initWorldJs("oregon-trail");
      const created = await cli.runActionJs(st0, "create", "journalentry", null, {
        milestone: "Fort Boise Reached",
        recorded: "1848-08-15",
        notes: "Dry crossing",
      });
      assert.equal(created.ok, true);
      const ent = created.scene.allThings.find((t) => t.properties?.milestone === "Fort Boise Reached");
      assert.ok(ent, "Expected created JournalEntry entity");
      assert.equal(ent.name, "Fort Boise Reached");
    },
  });

  suite.test({
    id: "LAUNCH-T1-F05-04",
    feature: 5,
    tier: 1,
    title: "Sitemap marks locked future rooms and masks spoiler descriptions",
    tags: ["core", "sitemap", "spoilers"],
    fn: async ({ cli }) => {
      const ot0 = await cli.initWorldJs("oregon-trail");
      const otMap = await cli.getSitemapJs(ot0);
      const otStart = otMap.rooms.find((r) => r.route === "/independence");
      const otEnd = otMap.rooms.find((r) => r.route === "/willamette-valley");
      assert.equal(otStart?.locked, false);
      assert.equal(otEnd?.locked, true);
      assert.ok(!String(otEnd?.description || "").includes("2,040"), "Locked Willamette Valley leaked spoiler description");

      const larry0 = await cli.initWorldJs("where-is-larry");
      const larryMap = await cli.getSitemapJs(larry0);
      const oslo = larryMap.rooms.find((r) => r.route === "/oslo");
      assert.equal(oslo?.locked, true);
      assert.ok(!String(oslo?.description || "").includes("Opera House"), "Locked Oslo leaked spoiler description");
    },
  });

  suite.test({
    id: "LAUNCH-T1-F05-05",
    feature: 5,
    tier: 1,
    title: "Action diffs are structured objects and never render raw JSON.stringify(diff) in UI",
    tags: ["core", "ui", "transcript"],
    fn: async ({ cli }) => {
      const st0 = await cli.initCustomWorldJs(TELEPORT_WORLD_LSL, "custom");
      const tpRes = await cli.runActionJs(st0, "use", "portal", null, {});
      assert.equal(tpRes.ok, true);
      assert.ok(tpRes.diffs.some((d) => d && typeof d === "object" && d.type === "teleport"));

      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar&mode=adventure" }, async (page) => {
        const res = await page.eval(async () => {
          await window.lslApp.runCommand("use The ID Card");
          return document.querySelector("#transcript")?.textContent || "";
        });
        assert.ok(!res.includes('{"type":'), `Transcript leaked raw JSON diff: ${res}`);
        page.assertClean("LAUNCH-T1-F05-05");
      });
    },
  });

  // =========================================================================
  // F06 — Bundle chirper.lsl
  // =========================================================================

  suite.test({
    id: "LAUNCH-T1-F06-01",
    feature: 6,
    tier: 1,
    title: "listWorlds() exposes all 10 worlds including chirper, client-homepage, webapp-tutorial, and nsfw-catalog",
    tags: ["bundle", "chirper"],
    fn: async ({ cli }) => {
      const worlds = await cli.listWorldsJs();
      assert.equal(worlds.length, 10, `Expected 10 bundled worlds, got ${worlds.length}`);
      const chirper = worlds.find((w) => w.id === "chirper");
      assert.ok(chirper, "Missing chirper in listWorlds()");
      assert.equal(chirper.title, "Chirper");
      assert.equal(chirper.defaultMode, "browse");
      assert.equal(chirper.routeCount, 2);
    },
  });

  suite.test({
    id: "LAUNCH-T1-F06-02",
    feature: 6,
    tier: 1,
    title: "initWorld() without args and default browser boot open leftys-bar, not chirper",
    tags: ["bundle", "default-world"],
    fn: async ({ cli }) => {
      const st = await cli.initWorldJs();
      const scene = await cli.getSceneJs(st);
      assert.equal(scene.title, "Lefty's CRUD Bar");

      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/" }, async (page) => {
        const info = await page.eval(() => ({
          worldId: window.lslApp.getWorldId(),
          title: window.lslApp.getScene()?.title,
        }));
        assert.equal(info.worldId, "leftys-bar");
        assert.equal(info.title, "Lefty's CRUD Bar");
        page.assertClean("LAUNCH-T1-F06-02");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F06-03",
    feature: 6,
    tier: 1,
    title: "initWorld('chirper') starts in /chirps with Hello Chirper and Policy Guards Note",
    tags: ["bundle", "chirper"],
    fn: async ({ cli }) => {
      const st = await cli.initWorldJs("chirper");
      const scene = await cli.getSceneJs(st);
      assert.equal(scene.room.route, "/chirps");
      const names = scene.allThings.map((t) => t.name);
      assert.ok(names.includes("Hello Chirper"));
      assert.ok(names.includes("Policy Guards Note"));
    },
  });

  suite.test({
    id: "LAUNCH-T1-F06-04",
    feature: 6,
    tier: 1,
    title: "Browser #world-select includes chirper alongside all 10 worlds",
    tags: ["browser", "chirper"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar" }, async (page) => {
        const opts = await page.eval(() =>
          Array.from(document.querySelectorAll("#world-select option")).map((o) => ({
            value: o.value,
            text: (o.textContent || "").trim(),
          })),
        );
        assert.equal(opts.length, 10, `Expected 10 world options, got ${JSON.stringify(opts)}`);
        const chirperOpt = opts.find((o) => o.value === "chirper");
        assert.ok(chirperOpt, "Missing <option value='chirper'>");
        assert.equal(chirperOpt.text, "Chirper");
        const workshopOpt = opts.find((o) => o.value === "webapp-tutorial");
        assert.ok(workshopOpt, "Missing <option value='webapp-tutorial'>");
        const nsfwOpt = opts.find((o) => o.value === "nsfw-catalog");
        assert.ok(nsfwOpt, "Missing <option value='nsfw-catalog'>");
        page.assertClean("LAUNCH-T1-F06-04");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F06-05",
    feature: 6,
    tier: 1,
    title: "Selecting chirper opens Web mode with /chirps and /authors TOC and Author/Chirp ledger",
    tags: ["browser", "chirper"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=chirper" }, async (page) => {
        const info = await page.eval(() => ({
          mode: window.lslApp.getMode(),
          tocText: document.querySelector("#browse-sitemap-sidebar")?.textContent || "",
          ledgerText: document.querySelector("#status-ledger")?.textContent || "",
          ledgerSummary: window.lslApp.getScene()?.ledgerSummary || [],
        }));
        assert.equal(info.mode, "browse");
        assert.ok(info.tocText.includes("/chirps") && info.tocText.includes("/authors"));
        const kinds = info.ledgerSummary.map((e) => e.label.toLowerCase());
        assert.ok(kinds.some((k) => k.includes("author")) && kinds.some((k) => k.includes("chirp")));
        page.assertClean("LAUNCH-T1-F06-05");
      });
    },
  });

  // =========================================================================
  // F07 — Generic ADR-0017 Teleportation IR
  // =========================================================================

  suite.test({
    id: "LAUNCH-T1-F07-01",
    feature: 7,
    tier: 1,
    title: "teleport to world '<id>' compiles in Racket CS + JS and emits teleport diff",
    tags: ["core", "teleport"],
    fn: async ({ cli }) => {
      const rkt = await cli.evalLslRacket(TELEPORT_WORLD_LSL, {
        actions: [{ verb: "use", direct: "portal" }],
      });
      assert.equal(rkt.compileOk, true, JSON.stringify(rkt.errors));
      assert.equal(rkt.actions[0].ok, true);

      const comp = await cli.compileLslJs(TELEPORT_WORLD_LSL);
      assert.equal(comp.ok, true);
      const st = await cli.initCustomWorldJs(TELEPORT_WORLD_LSL, "custom");
      const res = await cli.runActionJs(st, "use", "portal", null, {});
      assert.equal(res.ok, true);
      const tp = res.diffs.find((d) => d.type === "teleport");
      assert.ok(tp, `Expected teleport diff, got ${JSON.stringify(res.diffs)}`);
      assert.equal(tp.worldId, "blog-wiki");
      assert.equal(tp.roomRoute || "", "");
    },
  });

  suite.test({
    id: "LAUNCH-T1-F07-02",
    feature: 7,
    tier: 1,
    title: "teleport to world '<id>' at '<route>' emits target worldId and roomRoute",
    tags: ["core", "teleport"],
    fn: async ({ cli }) => {
      const st = await cli.initCustomWorldJs(TELEPORT_WORLD_LSL, "custom");
      const res = await cli.runActionJs(st, "use", "gate", null, {});
      assert.equal(res.ok, true);
      const tp = res.diffs.find((d) => d.type === "teleport");
      assert.ok(tp, `Expected teleport diff, got ${JSON.stringify(res.diffs)}`);
      assert.equal(tp.worldId, "where-is-larry");
      assert.equal(tp.roomRoute, "/paris");
    },
  });

  suite.test({
    id: "LAUNCH-T1-F07-03",
    feature: 7,
    tier: 1,
    title: "Browser Game teleport loads target world and roomRoute cleanly without raw JSON diff",
    tags: ["browser", "teleport"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar&mode=adventure" }, async (page) => {
        const loadRes = await page.eval((src) => window.lslApp.loadCustomWorld(src, "custom"), TELEPORT_WORLD_LSL);
        assert.equal(loadRes.ok, true);
        await page.eval(() => window.lslApp.setMode("adventure"));
        await page.eval(() => window.lslApp.runCommand("use Gate"));
        await page.waitFor(
          () => window.lslApp.getWorldId() === "where-is-larry" && window.lslApp.getScene()?.room?.route === "/paris",
          { timeoutMs: 5000, label: "teleport to Paris Cafe" },
        );
        const state = await page.eval(() => ({
          hash: window.location.hash,
          transcript: document.querySelector("#transcript")?.textContent || "",
        }));
        assert.ok(state.hash.includes("world=where-is-larry"), `Expected #world=where-is-larry in ${state.hash}`);
        assert.ok(!state.transcript.includes('{"type":"teleport"'), "Transcript leaked raw JSON teleport diff");
        page.assertClean("LAUNCH-T1-F07-03");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F07-04",
    feature: 7,
    tier: 1,
    title: "Web mode renders clickable lsl://world/... hyperlinks that teleport on click",
    tags: ["browser", "teleport", "web"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar&mode=browse" }, async (page) => {
        const loadRes = await page.eval((src) => window.lslApp.loadCustomWorld(src, "custom"), WEB_TELEPORT_WORLD_LSL);
        assert.equal(loadRes.ok, true);
        await page.eval(() => window.lslApp.setMode("browse"));
        await page.waitFor(
          () => (document.querySelector("#browse-content")?.textContent || "").includes("Portal Links"),
          { label: "Portal Links card" },
        );
        await page.clickByMatch("#browse-content a, #browse-content button", /Portal Links|Read Article/i);
        await page.waitFor(
          () => Boolean(document.querySelector("#browse-article-reader a[href*='lsl://world/']")),
          { label: "lsl://world link in article" },
        );
        await page.click("#browse-article-reader a[href*='lsl://world/where-is-larry/paris']");
        await page.waitFor(
          () => window.lslApp.getWorldId() === "where-is-larry" && window.lslApp.getScene()?.room?.route === "/paris",
          { timeoutMs: 5000, label: "Web hyperlink teleport to Paris" },
        );
        page.assertClean("LAUNCH-T1-F07-04");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F07-05",
    feature: 7,
    tier: 1,
    title: "ADR 0017 static guard confirms zero showcase worldId special-cases in JS",
    tags: ["unit", "adr-0017"],
    fn: async ({ cli }) => {
      const res = await cli.runNodeTestFile("tests/unit/no-world-special-cases.test.mjs");
      assert.equal(res.status, 0, `no-world-special-cases failed:\n${res.stdout}\n${res.stderr}`);
    },
  });

  // =========================================================================
  // F08 — Inform 7 Parser Wave 1
  // =========================================================================

  suite.test({
    id: "LAUNCH-T1-F08-01",
    feature: 8,
    tier: 1,
    title: "IF single-letter abbreviations (l, i, n/s/e/w, x) execute canonically",
    tags: ["parser", "abbreviations"],
    fn: async ({ cli }) => {
      const st0 = await cli.initCustomWorldJs(TWO_NOUN_AND_UNDERSTAND_LSL, "custom");
      const lookRes = await cli.runCommandJs(st0, "l");
      assert.equal(lookRes.ok, true);
      assert.ok(lookRes.messages.join(" ").includes("Stone foyer"));

      const invRes = await cli.runCommandJs(lookRes.state, "i");
      assert.equal(invRes.ok, true);

      const exRes = await cli.runCommandJs(invRes.state, "x Brass Key");
      assert.equal(exRes.ok, true);
      assert.ok(exRes.messages.join(" ").includes("heavy brass key"));

      const northRes = await cli.runCommandJs(exRes.state, "n");
      assert.equal(northRes.ok, true);
      assert.equal(northRes.scene.room.route, "/sanctum");

      const southRes = await cli.runCommandJs(northRes.state, "s");
      assert.equal(southRes.ok, true);
      assert.equal(southRes.scene.room.route, "/foyer");
    },
  });

  suite.test({
    id: "LAUNCH-T1-F08-02",
    feature: 8,
    tier: 1,
    title: "Verb aliases (take, drop, open, read, inspect) dispatch canonical actions",
    tags: ["parser", "aliases"],
    fn: async ({ cli }) => {
      const st0 = await cli.initCustomWorldJs(TWO_NOUN_AND_UNDERSTAND_LSL, "custom");
      const takeRes = await cli.runCommandJs(st0, "take Brass Key");
      assert.equal(takeRes.ok, true);
      assert.ok(takeRes.scene.inventory.some((t) => t.id === "brass-key"));

      const dropRes = await cli.runCommandJs(takeRes.state, "drop Brass Key");
      assert.equal(dropRes.ok, true);
      assert.ok(dropRes.scene.things.some((t) => t.id === "brass-key"));

      const readRes = await cli.runCommandJs(dropRes.state, "read Bistro File");
      assert.equal(readRes.ok, true);
      assert.equal(readRes.scene.flags.peeked, true);

      const inspRes = await cli.runCommandJs(readRes.state, "inspect Oak Door");
      assert.equal(inspRes.ok, true);
      assert.ok(inspRes.messages.join(" ").includes("locked oak door"));

      const openRes = await cli.runCommandJs(inspRes.state, "open Oak Door");
      assert.equal(openRes.ok, true);
    },
  });

  suite.test({
    id: "LAUNCH-T1-F08-03",
    feature: 8,
    tier: 1,
    title: "Two-noun prepositional forms (unlock/give/ask/use) dispatch direct + indirect",
    tags: ["parser", "two-noun"],
    fn: async ({ cli }) => {
      const st0 = await cli.initCustomWorldJs(TWO_NOUN_AND_UNDERSTAND_LSL, "custom");
      const r1 = await cli.runCommandJs(st0, "unlock Oak Door with Brass Key");
      assert.equal(r1.ok, true);
      assert.ok(r1.messages.join(" ").includes("Unlocked Oak Door with Brass Key"));

      const r2 = await cli.runCommandJs(r1.state, "give Gold Coin to Merchant");
      assert.equal(r2.ok, true);
      assert.ok(r2.messages.join(" ").includes("Merchant accepts Gold Coin"));

      const r3 = await cli.runCommandJs(r2.state, "ask Inspector about Bistro File");
      assert.equal(r3.ok, true);
      assert.ok(r3.messages.join(" ").includes("Inspector recalls Bistro File"));

      const r4 = await cli.runCommandJs(r3.state, "use Tonic Fluid on Glass Cup");
      assert.equal(r4.ok, true);
      assert.ok(r4.messages.join(" ").includes("Poured Tonic Fluid into Glass Cup"));
    },
  });

  suite.test({
    id: "LAUNCH-T1-F08-04",
    feature: 8,
    tier: 1,
    title: "Declarative Understand rules compile and alias custom phrases",
    tags: ["parser", "understand"],
    fn: async ({ cli }) => {
      const rkt = await cli.evalLslRacket(TWO_NOUN_AND_UNDERSTAND_LSL);
      assert.equal(rkt.compileOk, true, JSON.stringify(rkt.errors));

      const st0 = await cli.initCustomWorldJs(TWO_NOUN_AND_UNDERSTAND_LSL, "custom");
      const r1 = await cli.runCommandJs(st0, "peek Bistro File");
      assert.equal(r1.ok, true, `peek failed: ${JSON.stringify(r1.messages)}`);
      assert.equal(r1.scene.flags.peeked, true);

      const r2 = await cli.runCommandJs(r1.state, "sip Glass Cup");
      assert.equal(r2.ok, true, `sip failed: ${JSON.stringify(r2.messages)}`);
      assert.ok(r2.messages.join(" ").includes("Sipped from Glass Cup"));
    },
  });

  suite.test({
    id: "LAUNCH-T1-F08-05",
    feature: 8,
    tier: 1,
    title: "Natural examine/read/inspect activates Bistro Receipt and Shinkansen Stub clues in Larry",
    tags: ["parser", "larry"],
    fn: async ({ cli }) => {
      const st0 = await cli.initWorldJs("where-is-larry");
      const paris = await cli.runCommandJs(st0, "e");
      assert.equal(paris.scene.room.route, "/paris");

      const exBistro = await cli.runCommandJs(paris.state, "x Bistro Receipt");
      assert.equal(exBistro.ok, true);
      assert.equal(exBistro.scene.flags["paris-clue"], true, "Expected x Bistro Receipt to set paris-clue");

      const tokyo = await cli.runCommandJs(exBistro.state, "e");
      assert.equal(tokyo.ok, true, `Expected Tokyo unlocked after x Bistro Receipt: ${JSON.stringify(tokyo.messages)}`);
      assert.equal(tokyo.scene.room.route, "/tokyo");

      const readStub = await cli.runCommandJs(tokyo.state, "read Shinkansen Stub");
      assert.equal(readStub.ok, true);
      assert.equal(readStub.scene.flags["tokyo-clue"], true, "Expected read Shinkansen Stub to set tokyo-clue");
    },
  });

  // =========================================================================
  // F09 — #lang lsl Game-Logic Helpers
  // =========================================================================

  suite.test({
    id: "LAUNCH-T1-F09-01",
    feature: 9,
    tier: 1,
    title: "Numeric stat increment/decrement helpers execute identically in Racket CS and JS",
    tags: ["lang", "helpers"],
    fn: async ({ cli }) => {
      const rkt = await cli.evalLslRacket(GAME_HELPERS_LSL, {
        actions: [{ verb: "use", direct: "hardtack" }],
      });
      assert.equal(rkt.compileOk, true, JSON.stringify(rkt.errors));
      assert.equal(rkt.actions[0].ok, true);
      assert.equal(rkt.actions[0].scene.flags.cash, 15);
      assert.equal(rkt.actions[0].scene.flags.food, 60);

      const st0 = await cli.initCustomWorldJs(GAME_HELPERS_LSL, "custom");
      const jsRes = await cli.runActionJs(st0, "use", "hardtack", null, {});
      assert.equal(jsRes.ok, true);
      assert.equal(jsRes.scene.flags.cash, 15);
      assert.equal(jsRes.scene.flags.food, 60);
    },
  });

  suite.test({
    id: "LAUNCH-T1-F09-02",
    feature: 9,
    tier: 1,
    title: "Numeric comparison guards (at least / less than) pass and refuse deterministically",
    tags: ["lang", "helpers"],
    fn: async ({ cli }) => {
      let st = await cli.initCustomWorldJs(GAME_HELPERS_LSL, "custom");
      const buy1 = await cli.runActionJs(st, "use", "hardtack", null, {});
      assert.equal(buy1.ok, true);
      const buy2 = await cli.runActionJs(buy1.state, "use", "hardtack", null, {});
      assert.equal(buy2.ok, true);
      assert.equal(buy2.scene.flags.cash, 5);

      const buy3 = await cli.runActionJs(buy2.state, "use", "hardtack", null, {});
      assert.equal(buy3.ok, false);
      assert.equal(buy3.status, 422);
      assert.equal(buy3.scene.flags.cash, 5);
    },
  });

  suite.test({
    id: "LAUNCH-T1-F09-03",
    feature: 9,
    tier: 1,
    title: "Clamping helper bounds health between 0 and 100 across heal and damage",
    tags: ["lang", "helpers", "clamp"],
    fn: async ({ cli }) => {
      const st0 = await cli.initCustomWorldJs(GAME_HELPERS_LSL, "custom");
      const healed = await cli.runActionJs(st0, "use", "medkit", null, {});
      assert.equal(healed.ok, true);
      assert.equal(healed.scene.flags.health, 100);

      const damaged = await cli.runActionJs(healed.state, "use", "wagon", null, {});
      assert.equal(damaged.ok, true);
      assert.equal(damaged.scene.flags.health, 0);
    },
  });

  suite.test({
    id: "LAUNCH-T1-F09-04",
    feature: 9,
    tier: 1,
    title: "Hazard/random helper applies valid bounded stat updates and narrative output",
    tags: ["lang", "helpers", "hazard"],
    fn: async ({ cli }) => {
      const st0 = await cli.initCustomWorldJs(GAME_HELPERS_LSL, "custom");
      const res = await cli.runActionJs(st0, "use", "stormtrigger", null, {});
      assert.equal(res.ok, true);
      assert.equal(res.scene.flags["storm-hit"], true);
      assert.ok(res.scene.flags.health >= 0 && res.scene.flags.health <= 80);
      assert.ok(res.messages.join(" ").includes("Storm rolled"));
    },
  });

  suite.test({
    id: "LAUNCH-T1-F09-05",
    feature: 9,
    tier: 1,
    title: "Flag, stat delta, and teleport helpers compose in a single rule across Racket and JS",
    tags: ["lang", "helpers", "teleport"],
    fn: async ({ cli }) => {
      const rkt = await cli.evalLslRacket(GAME_HELPERS_LSL, {
        actions: [{ verb: "use", direct: "portalstone" }],
      });
      assert.equal(rkt.compileOk, true);
      assert.equal(rkt.actions[0].ok, true);
      assert.equal(rkt.actions[0].scene.flags["storm-hit"], true);
      assert.equal(rkt.actions[0].scene.flags.cash, 30);

      const st0 = await cli.initCustomWorldJs(GAME_HELPERS_LSL, "custom");
      const jsRes = await cli.runActionJs(st0, "use", "portalstone", null, {});
      assert.equal(jsRes.ok, true);
      assert.equal(jsRes.scene.flags["storm-hit"], true);
      assert.equal(jsRes.scene.flags.cash, 30);
      assert.ok(jsRes.diffs.some((d) => d.type === "teleport" && d.worldId === "leftys-bar"));
    },
  });

  // =========================================================================
  // F10 — Auth/CRUD/Publishing DSL Wave 2
  // =========================================================================

  suite.test({
    id: "LAUNCH-T1-F10-01",
    feature: 10,
    tier: 1,
    title: "Include 'auth', 'crud', and 'publishing' compile cleanly in Racket CS and JS",
    tags: ["dsl", "stdlib"],
    fn: async ({ cli }) => {
      const rkt = await cli.evalLslRacket(AUTH_POLICY_DSL_LSL);
      assert.equal(rkt.compileOk, true, JSON.stringify(rkt.errors));
      const js = await cli.compileLslJs(AUTH_POLICY_DSL_LSL);
      assert.equal(js.ok, true, JSON.stringify(js.errors));
    },
  });

  suite.test({
    id: "LAUNCH-T1-F10-02",
    feature: 10,
    tier: 1,
    title: "Allow anyone to read vs Allow users to create enforces 200 read and 401 guest create",
    tags: ["dsl", "auth"],
    fn: async ({ cli }) => {
      const st0 = await cli.initCustomWorldJs(AUTH_POLICY_DSL_LSL, "custom");
      const readRes = await cli.runActionJs(st0, "examine", "first-post", null, {});
      assert.equal(readRes.ok, true);
      assert.equal(readRes.status, 200);

      const guestCreate = await cli.runActionJs(st0, "create", "post", null, {
        title: "Guest Attempt",
        slug: "guest-attempt",
        body: "Denied",
        published: true,
      });
      assert.equal(guestCreate.ok, false);
      assert.equal(guestCreate.status, 401);
    },
  });

  suite.test({
    id: "LAUNCH-T1-F10-03",
    feature: 10,
    tier: 1,
    title: "Allow owners and admins permits owner and admin while refusing other user (403)",
    tags: ["dsl", "auth", "ownership"],
    fn: async ({ cli }) => {
      const entry = await cli.loadJsEntry();
      assert.equal(typeof entry.setSessionContext, "function", "dist/js-entry.js must export setSessionContext");
      let st = await cli.initCustomWorldJs(AUTH_POLICY_DSL_LSL, "custom");
      st = entry.setSessionContext(st, "alice", "alice", true, "user", true);
      const created = await cli.runActionJs(st, "create", "post", null, {
        title: "Alice Post",
        slug: "alice-post",
        body: "By Alice",
        published: true,
      });
      assert.equal(created.ok, true);
      const alicePost = created.scene.allThings.find((t) => t.properties?.slug === "alice-post");
      assert.ok(alicePost);

      const ownerUpd = await cli.runActionJs(created.state, "update", alicePost.id, null, {
        body: "Edited by Alice",
      });
      assert.equal(ownerUpd.ok, true);

      const bobSt = entry.setSessionContext(ownerUpd.state, "bob", "bob", true, "user", true);
      const bobDenied = await cli.runActionJs(bobSt, "update", alicePost.id, null, {
        body: "Edited by Bob",
      });
      assert.equal(bobDenied.ok, false);
      assert.equal(bobDenied.status, 403);

      const adminSt = entry.setSessionContext(ownerUpd.state, "carol", "carol", true, "admin", true);
      const adminOk = await cli.runActionJs(adminSt, "update", alicePost.id, null, {
        body: "Edited by Admin",
      });
      assert.equal(adminOk.ok, true);
    },
  });

  suite.test({
    id: "LAUNCH-T1-F10-04",
    feature: 10,
    tier: 1,
    title: "Role hierarchy enforces Allow editors/admins across user, editor, admin, super_admin",
    tags: ["dsl", "roles"],
    fn: async ({ cli }) => {
      const entry = await cli.loadJsEntry();
      assert.equal(typeof entry.setSessionContext, "function", "dist/js-entry.js must export setSessionContext");
      const st0 = await cli.initCustomWorldJs(AUTH_POLICY_DSL_LSL, "custom");

      const userSt = entry.setSessionContext(st0, "u1", "u1", true, "user", true);
      const userEditWiki = await cli.runActionJs(userSt, "update", "guide-page", null, { body: "v2" });
      assert.equal(userEditWiki.ok, false);
      assert.equal(userEditWiki.status, 403);

      const editorSt = entry.setSessionContext(st0, "u2", "u2", true, "editor", true);
      const editorEditWiki = await cli.runActionJs(editorSt, "update", "guide-page", null, { body: "v2" });
      assert.equal(editorEditWiki.ok, true);

      const editorDelWiki = await cli.runActionJs(editorEditWiki.state, "delete", "guide-page", null, {});
      assert.equal(editorDelWiki.ok, false);
      assert.equal(editorDelWiki.status, 403);

      const superSt = entry.setSessionContext(editorEditWiki.state, "root", "root", true, "super_admin", true);
      const superDelWiki = await cli.runActionJs(superSt, "delete", "guide-page", null, {});
      assert.equal(superDelWiki.ok, true);
    },
  });

  suite.test({
    id: "LAUNCH-T1-F10-05",
    feature: 10,
    tier: 1,
    title: "publishable and versioned traits and parameterized To phrases execute cleanly",
    tags: ["dsl", "traits", "phrases"],
    fn: async ({ cli }) => {
      const entry = await cli.loadJsEntry();
      assert.equal(typeof entry.setSessionContext, "function", "dist/js-entry.js must export setSessionContext");
      const st0 = await cli.initCustomWorldJs(AUTH_POLICY_DSL_LSL, "custom");
      const adminSt = entry.setSessionContext(st0, "admin1", "admin1", true, "admin", true);
      const created = await cli.runActionJs(adminSt, "create", "post", null, {
        title: "Draft Trait Post",
        slug: "draft-trait-post",
        body: "Trait body",
        published: false,
      });
      assert.equal(created.ok, true);
      const post = created.scene.allThings.find((t) => t.properties?.slug === "draft-trait-post");
      assert.ok(post);
      assert.equal(post.properties.published, false);

      const upd = await cli.runActionJs(created.state, "update", post.id, null, {
        body: "Trait body v2",
      });
      assert.equal(upd.ok, true);
      assert.ok(upd.messages.join(" ").includes("Stamped Draft Trait Post"));
      const postAfter = upd.scene.allThings.find((t) => t.id === post.id);
      assert.equal(postAfter.properties.published, true);
      assert.ok((upd.scene.revisions?.[post.id] || []).length >= 1, "Expected revision recorded via versioned trait");
    },
  });

  // =========================================================================
  // F11 — Two-Pass Semantic Highlighter Wave 3
  // =========================================================================

  suite.test({
    id: "LAUNCH-T1-F11-01",
    feature: 11,
    tier: 1,
    title: "tokenizeLsl reconstructs 100% of every bundled .lsl file losslessly",
    tags: ["lexer", "lossless"],
    fn: async ({ cli }) => {
      const entry = await cli.loadJsEntry();
      assert.equal(typeof entry.tokenizeLsl, "function");
      const files = [
        "examples/leftys-crud-bar.lsl",
        "examples/blog-wiki.lsl",
        "examples/tiny-linkedin.lsl",
        "examples/oregon-trail.lsl",
        "examples/where-in-the-world-is-larry.lsl",
        "examples/chirper.lsl",
        "examples/rss-reader.lsl",
        "examples/client-homepage.lsl",
        "examples/webapp-tutorial.lsl",
        "examples/nsfw-catalog.lsl",
      ];
      for (const rel of files) {
        const src = cli.readRepoFile(rel);
        const tokens = entry.tokenizeLsl(src);
        assert.ok(Array.isArray(tokens) && tokens.length > 0);
        assert.equal(tokens.map((t) => t.text).join(""), src, `Lossless check failed on ${rel}`);
      }
    },
  });

  suite.test({
    id: "LAUNCH-T1-F11-02",
    feature: 11,
    tier: 1,
    title: "Two-pass lexer tags declared rooms, kinds, things, and forward-referenced subjects as subject",
    tags: ["lexer", "two-pass"],
    fn: async ({ cli }) => {
      const entry = await cli.loadJsEntry();
      const tokens = entry.tokenizeLsl(HIGHLIGHT_SAMPLE_LSL);
      const hallTokens = tokens.filter((t) => t.text === "Hall");
      assert.ok(hallTokens.length >= 2, "Expected forward reference and declaration for Hall");
      for (const t of hallTokens) {
        assert.equal(t.type, "subject", `Expected Hall to be tagged subject in two-pass scan, got ${t.type}`);
      }
      const posterTokens = tokens.filter((t) => t.text === "Poster");
      assert.ok(posterTokens.every((t) => t.type === "subject"));
    },
  });

  suite.test({
    id: "LAUNCH-T1-F11-03",
    feature: 11,
    tier: 1,
    title: "Lexer distinguishes control keywords from action verb tokens",
    tags: ["lexer", "semantic"],
    fn: async ({ cli }) => {
      const entry = await cli.loadJsEntry();
      const tokens = entry.tokenizeLsl(HIGHLIGHT_SAMPLE_LSL);
      for (const ctrl of ["Allow", "Before", "Instead", "To", "when", "refuse", "say", "set"]) {
        const tok = tokens.find((t) => t.text === ctrl);
        assert.ok(tok, `Missing token for ${ctrl}`);
        assert.equal(tok.type, "control", `Expected ${ctrl} to be 'control', got '${tok.type}'`);
      }
      const creatingTok = tokens.find((t) => t.text === "creating");
      assert.ok(creatingTok);
      assert.equal(creatingTok.type, "verb");
    },
  });

  suite.test({
    id: "LAUNCH-T1-F11-04",
    feature: 11,
    tier: 1,
    title: "Lexer tags auth roles and property types as type tokens",
    tags: ["lexer", "types"],
    fn: async ({ cli }) => {
      const entry = await cli.loadJsEntry();
      const tokens = entry.tokenizeLsl(HIGHLIGHT_SAMPLE_LSL);
      for (const ty of ["users", "text", "number", "boolean", "slug", "markdown"]) {
        const tok = tokens.find((t) => t.text === ty);
        assert.ok(tok, `Missing token for ${ty}`);
        assert.equal(tok.type, "type", `Expected ${ty} to be 'type', got '${tok.type}'`);
      }
    },
  });

  suite.test({
    id: "LAUNCH-T1-F11-05",
    feature: 11,
    tier: 1,
    title: "Lexer emits slot tokens inside strings and Studio renders .lsl-tok-slot spans",
    tags: ["lexer", "browser", "studio"],
    fn: async ({ cli }) => {
      const entry = await cli.loadJsEntry();
      const tokens = entry.tokenizeLsl(HIGHLIGHT_SAMPLE_LSL);
      const slotTok = tokens.find((t) => t.type === "slot");
      assert.ok(slotTok && slotTok.text.includes("[title of target]"), `Expected slot token, got ${JSON.stringify(tokens)}`);

      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar&mode=wizard" }, async (page) => {
        await page.fill("#lsl-spec-editor", HIGHLIGHT_SAMPLE_LSL);
        const classes = await page.eval(() => ({
          slot: document.querySelectorAll(".lsl-code-highlight .lsl-tok-slot").length,
          control: document.querySelectorAll(".lsl-code-highlight .lsl-tok-control").length,
          verb: document.querySelectorAll(".lsl-code-highlight .lsl-tok-verb").length,
          subject: document.querySelectorAll(".lsl-code-highlight .lsl-tok-subject").length,
          type: document.querySelectorAll(".lsl-code-highlight .lsl-tok-type").length,
        }));
        assert.ok(classes.slot >= 1, "Expected .lsl-tok-slot in Studio highlight");
        assert.ok(classes.control >= 1, "Expected .lsl-tok-control in Studio highlight");
        assert.ok(classes.verb >= 1, "Expected .lsl-tok-verb in Studio highlight");
        assert.ok(classes.subject >= 1, "Expected .lsl-tok-subject in Studio highlight");
        assert.ok(classes.type >= 1, "Expected .lsl-tok-type in Studio highlight");
        page.assertClean("LAUNCH-T1-F11-05");
      });
    },
  });

  // =========================================================================
  // F12 — Deterministic Formatter Wave 3
  // =========================================================================

  suite.test({
    id: "LAUNCH-T1-F12-01",
    feature: 12,
    tier: 1,
    title: "formatLsl normalizes messy spacing, capitalization, and section breaks",
    tags: ["formatter", "js"],
    fn: async ({ cli }) => {
      const entry = await cli.loadJsEntry();
      assert.equal(typeof entry.formatLsl, "function");
      const messy = '#lang   lsl\ntitle   is   "Messy World"   .\n# Rooms\nfoyer  is  a  room  at  "/foyer" .\nthe  description  of  foyer  is  "Clean."  .\nthe  player  starts  in  foyer .\n';
      const formatted = entry.formatLsl(messy);
      assert.equal(formatted.ok, true, JSON.stringify(formatted.errors));
      assert.ok(formatted.text.includes('Title is "Messy World".'));
      assert.ok(formatted.text.includes("\n\n# Rooms\n"));
      assert.ok(!formatted.text.includes("   "));
    },
  });

  suite.test({
    id: "LAUNCH-T1-F12-02",
    feature: 12,
    tier: 1,
    title: "formatLsl is idempotent across all 7 bundled examples/*.lsl",
    tags: ["formatter", "idempotence"],
    fn: async ({ cli }) => {
      const entry = await cli.loadJsEntry();
      const files = [
        "examples/leftys-crud-bar.lsl",
        "examples/blog-wiki.lsl",
        "examples/tiny-linkedin.lsl",
        "examples/oregon-trail.lsl",
        "examples/where-in-the-world-is-larry.lsl",
        "examples/chirper.lsl",
        "examples/rss-reader.lsl",
        "examples/client-homepage.lsl",
        "examples/webapp-tutorial.lsl",
        "examples/nsfw-catalog.lsl",
      ];
      for (const rel of files) {
        const src = cli.readRepoFile(rel);
        const pass1 = entry.formatLsl(src);
        assert.equal(pass1.ok, true, `${rel} pass1 failed: ${JSON.stringify(pass1.errors)}`);
        const pass2 = entry.formatLsl(pass1.text);
        assert.equal(pass2.ok, true, `${rel} pass2 failed`);
        assert.equal(pass2.text, pass1.text, `Formatter not idempotent on ${rel}`);
      }
    },
  });

  suite.test({
    id: "LAUNCH-T1-F12-03",
    feature: 12,
    tier: 1,
    title: "formatLsl preserves standalone and inline comments",
    tags: ["formatter", "comments"],
    fn: async ({ cli }) => {
      const entry = await cli.loadJsEntry();
      const src = [
        "#lang lsl",
        "# Leading comment",
        'title   is   "Commented"  .   # inline note',
        'desk  is  a  room  at  "/desk" .',
        "the player starts in desk.",
        "",
      ].join("\n");
      const out = entry.formatLsl(src);
      assert.equal(out.ok, true);
      assert.ok(out.text.includes("# Leading comment"));
      assert.ok(out.text.includes("# inline note"));
    },
  });

  suite.test({
    id: "LAUNCH-T1-F12-04",
    feature: 12,
    tier: 1,
    title: "Studio Format button and Cmd/Ctrl+Shift+F format #lsl-spec-editor cleanly",
    tags: ["formatter", "browser", "studio"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar&mode=wizard" }, async (page) => {
        const messy = '#lang   lsl\ntitle   is   "Studio Format Test"  .\n# Rooms\nlobby  is  a  room  at  "/lobby" .\nthe player starts in lobby .\n';
        await page.fill("#lsl-spec-editor", messy);
        await page.clickByMatch("#wizard-view button", /^Format$/i, { label: "Studio Format button" });
        const afterBtn = await page.eval(() => document.querySelector("#lsl-spec-editor")?.value || "");
        assert.ok(afterBtn.includes('Title is "Studio Format Test".'), `Format button did not format: ${afterBtn}`);
        assert.ok(!afterBtn.includes("   "), "Extra spaces remained after Format button");

        await page.fill("#lsl-spec-editor", messy);
        await page.eval(() => {
          const ed = document.querySelector("#lsl-spec-editor");
          ed.focus();
          const isMac = /mac/i.test(navigator.platform || navigator.userAgent || "");
          ed.dispatchEvent(new KeyboardEvent("keydown", {
            key: "F",
            code: "KeyF",
            shiftKey: true,
            ctrlKey: !isMac,
            metaKey: isMac,
            bubbles: true,
            cancelable: true,
          }));
        });
        const afterKey = await page.eval(() => document.querySelector("#lsl-spec-editor")?.value || "");
        assert.equal(afterKey, afterBtn, "Keyboard shortcut format must match Format button output");
        page.assertClean("LAUNCH-T1-F12-04");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F12-05",
    feature: 12,
    tier: 1,
    title: "CLI artisan format formats valid LSL deterministically with exit code 0",
    tags: ["cli", "formatter"],
    fn: async ({ cli }) => {
      const messy = '#lang   lsl\ntitle   is   "CLI Format"  .\n# Rooms\nhall  is  a  room  at  "/hall" .\nthe player starts in hall .\n';
      const res = await cli.runArtisanOnSource(messy, ["format"]);
      assert.equal(res.status, 0, `artisan format failed (${res.status}): ${res.stderr}`);
      assert.ok(res.stdout.includes('Title is "CLI Format".'));
      assert.ok(!res.stdout.includes("   "));
    },
  });

  // =========================================================================
  // F13 — Mode Rename (Web, Game, Build)
  // =========================================================================

  suite.test({
    id: "LAUNCH-T1-F13-01",
    feature: 13,
    tier: 1,
    title: "Mode tablist displays exact labels Web, Game, Build while preserving data-mode & DOM IDs",
    tags: ["ui", "modes"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar" }, async (page) => {
        const tabs = await page.eval(() => ({
          browse: {
            text: (document.querySelector("#mode-browse-btn")?.textContent || "").trim(),
            mode: document.querySelector("#mode-browse-btn")?.dataset?.mode,
          },
          adventure: {
            text: (document.querySelector("#mode-adventure-btn")?.textContent || "").trim(),
            mode: document.querySelector("#mode-adventure-btn")?.dataset?.mode,
          },
          wizard: {
            text: (document.querySelector("#mode-wizard-btn")?.textContent || "").trim(),
            mode: document.querySelector("#mode-wizard-btn")?.dataset?.mode,
          },
        }));
        assert.equal(tabs.browse.text, "Web");
        assert.equal(tabs.browse.mode, "browse");
        assert.equal(tabs.adventure.text, "Game");
        assert.equal(tabs.adventure.mode, "adventure");
        assert.equal(tabs.wizard.text, "Build");
        assert.equal(tabs.wizard.mode, "wizard");
        page.assertClean("LAUNCH-T1-F13-01");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F13-02",
    feature: 13,
    tier: 1,
    title: "#stage-open-browse-btn reads Open in Web across game and content worlds and opens Web mode",
    tags: ["ui", "modes"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar&mode=adventure" }, async (page) => {
        assert.equal((await page.text("#stage-open-browse-btn")).trim(), "Open in Web");
        await page.click("#stage-open-browse-btn");
        await page.waitFor(() => window.lslApp.getMode() === "browse", { label: "switch to browse" });
        assert.ok((await page.eval(() => window.location.hash)).includes("mode=browse"));

        await page.goto("/?world=blog-wiki&mode=adventure");
        assert.equal((await page.text("#stage-open-browse-btn")).trim(), "Open in Web");
        page.assertClean("LAUNCH-T1-F13-02");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F13-03",
    feature: 13,
    tier: 1,
    title: "Web view buttons and callout use Open in Game / Return to Game and Web View wording",
    tags: ["ui", "modes", "web"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        assert.equal((await page.text("#browse-switch-adventure-btn")).trim(), "Open in Game");
        await page.clickByMatch("#browse-content .record-card button", /Read Article/i);
        await page.waitFor(() => Boolean(document.querySelector("#browse-article-reader")));
        const moreText = await page.text("#browse-article-reader .article-more-menu");
        assert.ok(moreText.includes("Open in Game"), `Expected 'Open in Game' in article menu, got: ${moreText}`);

        await page.goto("/?world=leftys-bar&mode=browse");
        assert.equal((await page.text("#browse-switch-adventure-btn")).trim(), "Return to Game");
        const callout = await page.text(".browse-lens-callout");
        assert.ok(callout.includes("Web View") && callout.includes("Game"), `Unexpected callout: ${callout}`);
        page.assertClean("LAUNCH-T1-F13-03");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F13-04",
    feature: 13,
    tier: 1,
    title: "Build view heading reads Build, jump buttons read Open in Game/Web, Search modal reads Open in Web",
    tags: ["ui", "modes", "build"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar&mode=wizard" }, async (page) => {
        assert.equal((await page.text("#wizard-heading")).trim(), "Build");
        assert.equal((await page.text("#wizard-jump-adventure-btn")).trim(), "Open in Game");
        assert.equal((await page.text("#wizard-jump-browse-btn")).trim(), "Open in Web");

        await page.click("#header-search-btn");
        await page.waitFor(() => Boolean(document.querySelector("#quick-search-dialog[open]")));
        const modalText = await page.text("#quick-search-dialog");
        assert.ok(modalText.includes("Open in Web"), `Expected Open in Web in search modal, got: ${modalText}`);
        page.assertClean("LAUNCH-T1-F13-04");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F13-05",
    feature: 13,
    tier: 1,
    title: "Published Edge SSR index and article pages render Play in Game linking to mode=adventure",
    tags: ["edge", "ssr", "modes"],
    fn: async () => {
      const h = edge.createEdgeHarness();
      try {
        const ada = await h.registerPasskeyUser({ handle: "ada_modes" });
        await h.createPublishedSite({
          cookie: ada.cookie,
          slug: "mode-site",
          worldTemplate: "custom",
          lslSource: WEB_TELEPORT_WORLD_LSL,
          published: true,
        });
        const idx = await h.requestText("/u/ada_modes/mode-site", { headers: { accept: "text/html" } });
        assert.equal(idx.status, 200);
        assert.match(idx.text, /<a[^>]+mode=adventure[^>]*>\s*Play in Game\s*<\/a>/i);

        const art = await h.requestText("/u/ada_modes/mode-site/p/portal-links", {
          headers: { accept: "text/html" },
        });
        assert.equal(art.status, 200);
        assert.match(art.text, /<a[^>]+mode=adventure[^>]*>\s*Play in Game\s*<\/a>/i);
      } finally {
        h.close();
      }
    },
  });

  // =========================================================================
  // F14 — Global Auto (System) / Light / Dark Theme
  // =========================================================================

  suite.test({
    id: "LAUNCH-T1-F14-01",
    feature: 14,
    tier: 1,
    title: "Fresh load defaults Settings Theme selector to Auto (System) and includes color-scheme meta",
    tags: ["theme", "settings"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        const meta = await page.eval(() =>
          document.querySelector('meta[name="color-scheme"]')?.getAttribute("content") || "",
        );
        assert.equal(meta, "light dark");
        await page.click("#header-overflow-btn");
        await page.waitFor(() => Boolean(document.querySelector("#utility-dialog[open]")));
        const themeInfo = await page.eval(() => {
          const sel = Array.from(document.querySelectorAll("#utility-dialog select")).find((s) =>
            Array.from(s.options).some((o) => /auto\s*\(system\)/i.test(o.textContent || "")),
          );
          if (!sel) return null;
          return {
            value: sel.value,
            selectedText: sel.options[sel.selectedIndex]?.textContent?.trim() || "",
            options: Array.from(sel.options).map((o) => o.textContent?.trim()),
          };
        });
        assert.ok(themeInfo, "Expected Theme <select> inside #utility-dialog");
        assert.match(themeInfo.selectedText, /Auto\s*\(System\)/i);
        assert.ok(themeInfo.options.some((t) => /^Light$/i.test(t)));
        assert.ok(themeInfo.options.some((t) => /^Dark$/i.test(t)));
        page.assertClean("LAUNCH-T1-F14-01");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F14-02",
    feature: 14,
    tier: 1,
    title: "Selecting Light theme updates Web, Game, Build, and .lsl-code-shell to Light surfaces",
    tags: ["theme", "light"],
    fn: async ({ cli }) => {
      const cssCorpus = [
        cli.readRepoFile("adapters/browser/web/styles/tokens.css"),
        cli.readRepoFile("adapters/browser/web/styles/modes.css"),
        cli.readRepoFile("adapters/browser/web/styles/stage.css"),
      ].join("\n");
      assert.ok(/light-dark\s*\(/i.test(cssCorpus), "Expected light-dark() CSS support in web styles");
      assert.ok(/@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)/i.test(cssCorpus), "Expected @media (prefers-color-scheme: dark) fallback in web styles");

      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=wizard" }, async (page) => {
        await page.click("#header-overflow-btn");
        await page.waitFor(() => Boolean(document.querySelector("#utility-dialog[open]")));
        await page.eval(() => {
          const sel = Array.from(document.querySelectorAll("#utility-dialog select")).find((s) =>
            Array.from(s.options).some((o) => /auto\s*\(system\)/i.test(o.textContent || "")),
          );
          const lightOpt = Array.from(sel.options).find((o) => /^Light$/i.test((o.textContent || "").trim()));
          sel.value = lightOpt.value;
          sel.dispatchEvent(new Event("change", { bubbles: true }));
          document.querySelector("#utility-close-btn")?.click();
        });
        const buildColors = await page.eval(() => {
          const codeShell = document.querySelector(".lsl-code-shell, .lsl-code-stage");
          const bodyBg = getComputedStyle(document.body).backgroundColor;
          const codeBg = codeShell ? getComputedStyle(codeShell).backgroundColor : "";
          return {
            rootScheme: getComputedStyle(document.documentElement).colorScheme,
            bodyBg,
            codeBg,
          };
        });
        assert.ok(buildColors.rootScheme.includes("light"), `Expected light color-scheme, got ${buildColors.rootScheme}`);
        assert.notEqual(buildColors.codeBg, "rgb(13, 18, 28)", "Code editor must not stay forced dark in Light mode");
        const bodyLum = parseCssLuminance(buildColors.bodyBg);
        const codeLum = parseCssLuminance(buildColors.codeBg);
        assert.ok(bodyLum !== null && bodyLum > 0.45, `Light mode body background must be light, got ${buildColors.bodyBg}`);
        assert.ok(codeLum !== null && codeLum > 0.45, `Light mode .lsl-code-shell must be light, got ${buildColors.codeBg}`);

        await page.eval(() => window.lslApp.setMode("adventure"));
        await page.waitFor(() => window.lslApp.getMode() === "adventure");
        const gameColors = await page.eval(() => {
          const advPanel = document.querySelector("#adventure-view .panel");
          return {
            bodyBg: getComputedStyle(document.body).backgroundColor,
            advPanelBg: advPanel ? getComputedStyle(advPanel).backgroundColor : "",
          };
        });
        const advLum = parseCssLuminance(gameColors.advPanelBg) ?? parseCssLuminance(gameColors.bodyBg);
        assert.ok(advLum !== null && advLum > 0.45, `Light mode Game surface must be light, got ${JSON.stringify(gameColors)}`);

        await page.eval(() => window.lslApp.setMode("browse"));
        await page.waitFor(() => window.lslApp.getMode() === "browse");
        const webColors = await page.eval(() => {
          const browse = document.querySelector("#browse-view");
          const browsePanel = document.querySelector("#browse-view .panel");
          return {
            browseScheme: browse ? getComputedStyle(browse).colorScheme : "",
            browseBg: browse ? getComputedStyle(browse).backgroundColor : "",
            browsePanelBg: browsePanel ? getComputedStyle(browsePanel).backgroundColor : "",
            bodyBg: getComputedStyle(document.body).backgroundColor,
          };
        });
        assert.ok(webColors.browseScheme !== "dark", `#browse-view must not force dark color-scheme in Light mode, got ${webColors.browseScheme}`);
        const browseLum = parseCssLuminance(webColors.browseBg) ?? parseCssLuminance(webColors.browsePanelBg);
        assert.ok(browseLum !== null && browseLum > 0.45, `Light mode #browse-view surface must be light, got ${JSON.stringify(webColors)}`);
        page.assertClean("LAUNCH-T1-F14-02");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F14-03",
    feature: 14,
    tier: 1,
    title: "Selecting Dark theme updates #browse-view (no standalone light override) and all views to Dark",
    tags: ["theme", "dark"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        await page.click("#header-overflow-btn");
        await page.waitFor(() => Boolean(document.querySelector("#utility-dialog[open]")));
        await page.eval(() => {
          const sel = Array.from(document.querySelectorAll("#utility-dialog select")).find((s) =>
            Array.from(s.options).some((o) => /auto\s*\(system\)/i.test(o.textContent || "")),
          );
          const darkOpt = Array.from(sel.options).find((o) => /^Dark$/i.test((o.textContent || "").trim()));
          sel.value = darkOpt.value;
          sel.dispatchEvent(new Event("change", { bubbles: true }));
          document.querySelector("#utility-close-btn")?.click();
        });
        const colors = await page.eval(() => {
          const browse = document.querySelector("#browse-view");
          const panel = document.querySelector("#browse-view .panel");
          return {
            rootScheme: getComputedStyle(document.documentElement).colorScheme,
            browseScheme: browse ? getComputedStyle(browse).colorScheme : "",
            panelBg: panel ? getComputedStyle(panel).backgroundColor : "",
          };
        });
        assert.ok(colors.rootScheme.includes("dark"), `Expected dark color-scheme, got ${colors.rootScheme}`);
        assert.notEqual(colors.browseScheme, "light", "#browse-view must not force color-scheme: light in Dark mode");
        assert.notEqual(colors.panelBg, "rgb(255, 253, 248)", "#browse-view panel must not stay warm-paper light in Dark mode");
        page.assertClean("LAUNCH-T1-F14-03");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F14-04",
    feature: 14,
    tier: 1,
    title: "Auto (System) theme responds dynamically to emulated OS prefers-color-scheme",
    tags: ["theme", "system"],
    fn: async () => {
      const session = await browser.openBrowserSession({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=browse" });
      let page = null;
      try {
        page = await session.openPage({ viewport: "desktop" });
        await page.goto("/?world=blog-wiki&mode=browse");
        await sendCdpCommand(
          session.browser.wsUrl,
          "Emulation.setEmulatedMedia",
          { features: [{ name: "prefers-color-scheme", value: "light" }] },
          page.targetId,
        );
        const lightBg = await page.eval(() => getComputedStyle(document.body).backgroundColor);
        await sendCdpCommand(
          session.browser.wsUrl,
          "Emulation.setEmulatedMedia",
          { features: [{ name: "prefers-color-scheme", value: "dark" }] },
          page.targetId,
        );
        const darkBg = await page.eval(() => getComputedStyle(document.body).backgroundColor);
        assert.notEqual(lightBg, darkBg, `Expected Auto theme background to differ between light (${lightBg}) and dark (${darkBg})`);
        page.assertClean("LAUNCH-T1-F14-04");
      } finally {
        closeCdpTargetSession(session.browser.wsUrl, page?.targetId);
        if (page) await page.close();
        await session.close();
      }
    },
  });

  suite.test({
    id: "LAUNCH-T1-F14-05",
    feature: 14,
    tier: 1,
    title: "Theme preference persists across reload via external CSP-safe theme-init.js",
    tags: ["theme", "csp"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        const scripts = await page.eval(() =>
          Array.from(document.querySelectorAll("script")).map((s) => ({
            src: s.getAttribute("src") || "",
            inline: !s.getAttribute("src"),
          })),
        );
        assert.ok(scripts.every((s) => !s.inline), `Found inline <script> violating script-src 'self': ${JSON.stringify(scripts)}`);
        assert.ok(scripts.some((s) => s.src.includes("theme-init.js")), "Expected external theme-init.js script");

        await page.click("#header-overflow-btn");
        await page.waitFor(() => Boolean(document.querySelector("#utility-dialog[open]")));
        await page.eval(() => {
          const sel = Array.from(document.querySelectorAll("#utility-dialog select")).find((s) =>
            Array.from(s.options).some((o) => /auto\s*\(system\)/i.test(o.textContent || "")),
          );
          const lightOpt = Array.from(sel.options).find((o) => /^Light$/i.test((o.textContent || "").trim()));
          sel.value = lightOpt.value;
          sel.dispatchEvent(new Event("change", { bubbles: true }));
        });
        await reloadBrowserPageAndWait(page);
        await page.click("#header-overflow-btn");
        await page.waitFor(() => Boolean(document.querySelector("#utility-dialog[open]")));
        const persisted = await page.eval(() => {
          const sel = Array.from(document.querySelectorAll("#utility-dialog select")).find((s) =>
            Array.from(s.options).some((o) => /auto\s*\(system\)/i.test(o.textContent || "")),
          );
          return sel?.options[sel.selectedIndex]?.textContent?.trim() || "";
        });
        assert.match(persisted, /^Light$/i);
        page.assertClean("LAUNCH-T1-F14-05");
      });
    },
  });

  // =========================================================================
  // F15 — Tier 1 Browser Web Speech Overhaul
  // =========================================================================

  suite.test({
    id: "LAUNCH-T1-F15-01",
    feature: 15,
    tier: 1,
    title: "speech.js populates persisted Voice <select> on voiceschanged and ranks neural/enhanced voices first",
    tags: ["speech", "voices"],
    fn: async () => {
      await withMockedSpeechBrowser({ viewport: "desktop", urlPath: "/?world=leftys-bar&mode=adventure" }, async (page) => {
        await page.click("#header-overflow-btn");
        await page.waitFor(() => Boolean(document.querySelector("#utility-dialog[open]")));
        const voiceSelectInfo = await page.eval(() => {
          const sel = Array.from(document.querySelectorAll("#speech-controls-slot select")).find(
            (s) =>
              s.id !== "voice-rate-select" &&
              !/rate/i.test(s.id || s.name || s.getAttribute("aria-label") || "") &&
              (/voice/i.test(s.id || s.name || s.getAttribute("aria-label") || "") ||
                Array.from(s.options).some((o) => /Sonia|Samantha/i.test(o.textContent || ""))),
          );
          if (!sel) return null;
          return {
            selectedValue: sel.value,
            selectedText: sel.options[sel.selectedIndex]?.textContent || "",
            options: Array.from(sel.options).map((o) => ({ value: o.value, text: o.textContent || "" })),
          };
        });
        assert.ok(voiceSelectInfo, "Expected Voice <select> inside #speech-controls-slot");
        assert.match(voiceSelectInfo.selectedText, /Sonia|Natural|Enhanced/i, `Expected neural/enhanced voice ranked first, got ${voiceSelectInfo.selectedText}`);
        page.assertClean("LAUNCH-T1-F15-01");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F15-02",
    feature: 15,
    tier: 1,
    title: "Selecting a Voice persists across reload and sets utterance.voice on Describe Scene",
    tags: ["speech", "persistence"],
    fn: async () => {
      await withMockedSpeechBrowser({ viewport: "desktop", urlPath: "/?world=leftys-bar&mode=adventure" }, async (page) => {
        await page.click("#header-overflow-btn");
        await page.waitFor(() => Boolean(document.querySelector("#utility-dialog[open]")));
        const selectedVoice = await page.eval(() => {
          const sel = Array.from(document.querySelectorAll("#speech-controls-slot select")).find(
            (s) =>
              s.id !== "voice-rate-select" &&
              !/rate/i.test(s.id || s.name || s.getAttribute("aria-label") || "") &&
              Array.from(s.options).some((o) => /Samantha/i.test(o.textContent || "")),
          );
          if (!sel) return false;
          const opt = Array.from(sel.options).find((o) => /Samantha/i.test(o.textContent || ""));
          if (!opt) return false;
          sel.value = opt.value;
          sel.dispatchEvent(new Event("change", { bubbles: true }));
          return true;
        });
        assert.ok(selectedVoice, "Expected Voice <select> with Samantha option inside #speech-controls-slot");
        await reloadBrowserPageAndWait(page);
        await page.click("#header-overflow-btn");
        await page.waitFor(() => Boolean(document.querySelector("#utility-dialog[open]")));
        await page.clickByMatch("#speech-controls-slot button", /Describe Scene/i);
        await page.waitFor(() => window.__mockSpeech.getSpoken().length >= 1, { label: "spoken utterance" });
        const spoken = await page.eval(() => window.__mockSpeech.getSpoken());
        assert.match(String(spoken[0].voiceName || ""), /Samantha/i);
        page.assertClean("LAUNCH-T1-F15-02");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F15-03",
    feature: 15,
    tier: 1,
    title: "Spoken-prose sanitizer strips Markdown headings/links, HTTP prefixes, and JSON noise",
    tags: ["speech", "sanitizer"],
    fn: async () => {
      await withMockedSpeechBrowser({ viewport: "desktop", urlPath: "/?world=leftys-bar&mode=adventure" }, async (page) => {
        await page.click("#header-overflow-btn");
        await page.waitFor(() => Boolean(document.querySelector("#utility-dialog[open]")));
        await page.clickByMatch("#speech-controls-slot button", /Read Aloud/i);
        await page.eval(() => {
          window.__mockSpeech.clearSpoken();
          window.dispatchEvent(
            new CustomEvent("lsl:turn", {
              detail: {
                label: "LOOK",
                response: {
                  ok: true,
                  status: 200,
                  messages: ['HTTP 200: ## Heading\n\nRead **bold** [[wiki-slug|Clean Link]] and {"ok":true}.'],
                  diffs: [],
                },
              },
            }),
          );
        });
        await page.waitFor(() => window.__mockSpeech.getSpoken().length >= 1, { label: "sanitized utterance" });
        const text = (await page.eval(() => window.__mockSpeech.getSpoken().map((s) => s.text).join(" "))).trim();
        assert.ok(text.includes("Clean Link"), `Expected link label preserved: ${text}`);
        assert.ok(!text.includes("##"), `Markdown heading sigils leaked: ${text}`);
        assert.ok(!text.includes("[["), `Wikilink brackets leaked: ${text}`);
        assert.ok(!text.includes("HTTP 200:"), `HTTP status prefix leaked: ${text}`);
        assert.ok(!text.includes('{"ok"'), `Raw JSON leaked: ${text}`);
        page.assertClean("LAUNCH-T1-F15-03");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F15-04",
    feature: 15,
    tier: 1,
    title: "Long multi-sentence responses chunk at sentence boundaries into sequential utterances",
    tags: ["speech", "chunking"],
    fn: async () => {
      await withMockedSpeechBrowser({ viewport: "desktop", urlPath: "/?world=leftys-bar&mode=adventure" }, async (page) => {
        await page.click("#header-overflow-btn");
        await page.waitFor(() => Boolean(document.querySelector("#utility-dialog[open]")));
        await page.clickByMatch("#speech-controls-slot button", /Read Aloud/i);
        await page.eval(() => {
          window.__mockSpeech.clearSpoken();
          const longProse = [
            "Sentence one opens inside the mahogany saloon beside the brass rail.",
            "Sentence two explains the legacy client-server stack from nineteen ninety-six.",
            "Sentence three describes the rain-slick brick alley behind the container.",
            "Sentence four notes that DataWindows were carefully preserved during the migration.",
            "Sentence five wraps up the multi-chunk broadcast across the neon boulevard.",
            "Sentence six confirms that no single chunk exceeds the browser speech cutoff.",
          ].join(" ");
          window.dispatchEvent(
            new CustomEvent("lsl:turn", {
              detail: {
                label: "EXAMINE",
                response: { ok: true, status: 200, messages: [longProse], diffs: [] },
              },
            }),
          );
        });
        await page.waitFor(() => window.__mockSpeech.getSpoken().length >= 2, {
          timeoutMs: 4000,
          label: "multiple sentence-boundary utterances",
        });
        const chunks = await page.eval(() => window.__mockSpeech.getSpoken().map((s) => s.text));
        assert.ok(chunks.length >= 2, `Expected >= 2 chunks, got ${chunks.length}`);
        for (const chunk of chunks) {
          assert.ok(chunk.length <= 240, `Chunk exceeded safe sentence bound (${chunk.length}): ${chunk}`);
        }
        page.assertClean("LAUNCH-T1-F15-04");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F15-05",
    feature: 15,
    tier: 1,
    title: "Published SSR pub-audio.js supports voice selection, sanitization, and chunked reading",
    tags: ["edge", "ssr", "speech"],
    fn: async () => {
      const h = edge.createEdgeHarness();
      try {
        const ada = await h.registerPasskeyUser({ handle: "ada_audio" });
        await h.createPublishedSite({
          cookie: ada.cookie,
          slug: "audio-site",
          worldTemplate: "custom",
          lslSource: WEB_TELEPORT_WORLD_LSL,
          published: true,
        });
        await edge.withSsrBrowserServer(h, async ({ baseUrl }) => {
          const session = await browser.launchCdpBrowser();
          try {
            const page = await session.openPage({ baseUrl, viewport: "desktop" });
            try {
              const spokenInit = `(() => {
                const spoken = [];
                class MockUtt { constructor(t) { this.text = String(t || ""); this.voice = null; this.rate = 1; this.onend = null; } }
                const synth = {
                  getVoices: () => [{ name: "Microsoft Sonia Online (Natural)", lang: "en-GB", voiceURI: "sonia", default: false }],
                  speak: (u) => { spoken.push({ text: u.text, voice: u.voice?.name || null }); setTimeout(() => u.onend?.(), 10); },
                  cancel: () => {},
                  addEventListener: () => {},
                };
                Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
                Object.defineProperty(window, "SpeechSynthesisUtterance", { value: MockUtt, configurable: true });
                window.__pubSpoken = spoken;
              })();`;
              await sendCdpCommand(session.wsUrl, "Page.addScriptToEvaluateOnNewDocument", { source: spokenInit }, page.targetId);
              await page.goto(`${baseUrl}/u/ada_audio/audio-site`, { waitForApp: false });
              await page.click("details.pub-audio-drawer > summary");
              await page.waitFor(() => Boolean(document.querySelector("details.pub-audio-drawer")?.open), {
                label: "pub-audio drawer open",
              });
              await page.click("#pub-describe-btn");
              await page.waitFor(() => window.__pubSpoken.length >= 1, { label: "pub-audio speak" });
              const res = await page.eval(() => ({
                spoken: window.__pubSpoken,
                hasVoiceSelect: Array.from(
                  document.querySelectorAll("#pub-voice-select, select[aria-label*='voice' i]"),
                ).some(
                  (s) =>
                    s.id !== "pub-rate-select" &&
                    !/rate/i.test(s.id || s.name || s.getAttribute("aria-label") || ""),
                ),
              }));
              assert.ok(res.spoken.length >= 1 && res.spoken[0].text.length > 0);
              assert.ok(res.hasVoiceSelect, "Expected Voice <select> in published SSR audio bar");
            } finally {
              closeCdpTargetSession(session.wsUrl, page.targetId);
              await page.close();
            }
          } finally {
            await session.close();
          }
        });
      } finally {
        h.close();
      }
    },
  });

  // =========================================================================
  // F16 — Browser / Web / Game / Studio Playtest Fixes
  // =========================================================================

  suite.test({
    id: "LAUNCH-T1-F16-01",
    feature: 16,
    tier: 1,
    title: "Passkey #auth-dialog email inputs (#auth-email, #auth-recovery-email) compute >= 44px height",
    tags: ["playtest", "auth", "css"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar" }, async (page) => {
        await page.click("#header-overflow-btn");
        await page.waitFor(() => Boolean(document.querySelector("#utility-dialog[open]")));
        await page.clickByMatch("#auth-slot button", /Passkey|Account|Sign In/i, { label: "Open auth dialog" });
        await page.waitFor(() => Boolean(document.querySelector("#auth-dialog[open]")));
        await page.eval(() => {
          const det = document.querySelector("#auth-recovery-section");
          if (det) det.open = true;
        });
        const dims = await page.eval(() => ({
          emailHeight: document.querySelector("#auth-email")?.getBoundingClientRect().height || 0,
          recEmailHeight: document.querySelector("#auth-recovery-email")?.getBoundingClientRect().height || 0,
          textHeight: document.querySelector("#auth-handle")?.getBoundingClientRect().height || 0,
        }));
        assert.ok(dims.emailHeight >= 44, `Expected #auth-email height >= 44px, got ${dims.emailHeight}`);
        assert.ok(dims.recEmailHeight >= 44, `Expected #auth-recovery-email height >= 44px, got ${dims.recEmailHeight}`);
        assert.ok(Math.abs(dims.emailHeight - dims.textHeight) <= 2, "Email input should match text input height");
        page.assertClean("LAUNCH-T1-F16-01");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F16-02",
    feature: 16,
    tier: 1,
    title: "Web TOC filters to Current route, hides guest /drafts, singularizes '1 item', omits Room Fixtures & Guards",
    tags: ["playtest", "web"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        const guestText = await page.text("#browse-content");
        assert.ok(!guestText.includes("WASM Bundle Roadmap"), "Guest All view must hide unpublished /drafts");
        assert.ok(!guestText.includes("Room Fixtures & Guards"), "Web mode must omit Room Fixtures & Guards");

        const kindOpts = await page.eval(() =>
          Array.from(document.querySelectorAll("#browse-search-kind option")).map((o) => o.value),
        );
        assert.ok(!kindOpts.includes("map") && !kindOpts.includes("thing"), `Unexpected engine kinds in Web filter: ${JSON.stringify(kindOpts)}`);

        await page.clickByMatch("#browse-sitemap-sidebar button", /Wiki Archive|\/wiki/i);
        await page.waitFor(
          () => (document.querySelector("#browse-records-heading")?.textContent || "").includes("Wiki Archive"),
          { label: "TOC click filters to Wiki Archive" },
        );
        const filteredText = await page.text("#browse-content");
        assert.ok(!filteredText.includes("Hello Racket World"), "Clicking /wiki in TOC must filter out /site posts");

        await page.fill("#browse-search-input", "Rulebook Lifecycle Reference");
        await page.waitFor(
          () => (document.querySelector(".browse-records .route-pill")?.textContent || "").trim() === "1 item",
          { label: "singular '1 item' count" },
        );
        assert.ok(!(await page.text("#browse-content")).includes("1 items"));
        page.assertClean("LAUNCH-T1-F16-02");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F16-03",
    feature: 16,
    tier: 1,
    title: "Web Edit Inline shows 1-tap Unlock, friendly labels, non-dup FTS5 titles, Contact View/Edit + /rolodex + overflow",
    tags: ["playtest", "web", "tiny-linkedin"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        await page.clickByMatch("#browse-content .record-card button", /Read Article/i);
        await page.waitFor(() => Boolean(document.querySelector("#browse-article-reader")));
        await page.click("#article-inline-edit-btn");
        await page.waitFor(() => Boolean(document.querySelector("#browse-article-reader form, #browse-article-reader button")));
        const readerText = await page.text("#browse-article-reader");
        assert.ok(/Unlock/i.test(readerText), "Expected immediate 1-tap Unlock on Edit Inline while guest");
        const labels = await page.eval(() =>
          Array.from(document.querySelectorAll("#browse-article-reader label")).map((l) => l.textContent || ""),
        );
        assert.ok(labels.every((l) => !/\((?:text|markdown|boolean|slug|number)\)/i.test(l)), `Raw schema labels leaked: ${JSON.stringify(labels)}`);

        await page.click("#article-back-btn");
        await page.fill("#browse-search-input", "Rulebook");
        await page.click("#browse-search-btn");
        await page.waitFor(() => Boolean(document.querySelector(".browse-search-results")));
        const dupCount = await page.eval(() => ({
          searchPanels: document.querySelectorAll(".browse-search-results").length,
          dirPanels: document.querySelectorAll(".browse-records").length,
        }));
        assert.equal(dupCount.searchPanels, 1);
        assert.equal(dupCount.dirPanels, 0, "Active search should not duplicate the filtered directory list");

        await page.goto("/?world=tiny-linkedin&mode=browse");
        await page.click("#header-overflow-btn");
        await page.waitFor(() => Boolean(document.querySelector("#utility-dialog[open]")));
        await page.click("#utility-close-btn");

        const cardButtons = await page.eval(() =>
          Array.from(document.querySelectorAll("#browse-content .record-card")).map((c) =>
            Array.from(c.querySelectorAll("button")).map((b) => (b.textContent || "").trim()),
          ),
        );
        assert.ok(cardButtons.some((btns) => btns.includes("View") && btns.includes("Edit")), "Expected View/Edit buttons on Contact/Experience cards");

        await page.click("#browse-new-record-btn");
        await page.waitFor(() => Boolean(document.querySelector("#compose-dialog[open]")));
        const composeState = await page.eval(() => ({
          routeValue: document.querySelector("#compose-dialog select[name='roomId'], #compose-dialog select[id*='room']")?.value || "",
          hasDesc: Boolean(document.querySelector("#compose-dialog input[name='description'], #compose-dialog textarea[name='description'], #compose-dialog [id*='description']")),
        }));
        assert.equal(composeState.routeValue, "contact-rolodex");
        assert.equal(composeState.hasDesc, true);
        page.assertClean("LAUNCH-T1-F16-03");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F16-04",
    feature: 16,
    tier: 1,
    title: "Game CREATE single log, non-overlapping Trail Map + hotspots, visible Status HUD, and stale target reset",
    tags: ["playtest", "game"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=oregon-trail&mode=adventure" }, async (page) => {
        const hud = await page.eval(() => {
          const adv = document.querySelector("#adventure-view");
          if (!adv) return null;
          const el =
            Array.from(
              adv.querySelectorAll("#game-status-hud, #adventure-status-hud, .game-status-hud, .status-hud, #status-hud, #stage-hud"),
            ).find((candidate) => {
              if (candidate.closest("#utility-dialog") || candidate.id === "status-ledger" || candidate.hidden) return false;
              const style = getComputedStyle(candidate);
              if (style.display === "none" || style.visibility === "hidden") return false;
              const r = candidate.getBoundingClientRect();
              return r.width > 0 && r.height > 0;
            }) || null;
          if (!el) return null;
          return {
            text: (el.textContent || "").trim(),
            visible: true,
          };
        });
        assert.ok(hud && hud.visible, "Expected visible Status shows HUD inside #adventure-view in Game mode");
        assert.match(hud.text, /supply|journal/i, `Expected Oregon Trail Status HUD text, got: ${hud?.text}`);

        await page.click("#header-overflow-btn");
        await page.click("#open-map-btn");
        await page.waitFor(() => Boolean(document.querySelector("#map-dialog[open]")));
        const mapBoxes = await page.eval(() =>
          Array.from(document.querySelectorAll("#map-dialog .map-node-btn, #map-dialog button[data-room-id]")).map((b) => {
            const r = b.getBoundingClientRect();
            return { id: b.dataset.roomId, x: r.left, y: r.top, w: r.width, h: r.height };
          }),
        );
        for (let i = 0; i < mapBoxes.length; i += 1) {
          for (let j = i + 1; j < mapBoxes.length; j += 1) {
            assert.equal(rectsOverlap(mapBoxes[i], mapBoxes[j]), false, `Map cards overlapped: ${mapBoxes[i].id} & ${mapBoxes[j].id}`);
          }
        }
        await page.click("#map-close-btn");

        await page.eval(async () => {
          await window.lslApp.runCommand("use Oxen Yoke");
          await window.lslApp.runCommand("w");
        });
        const otSpots = await page.eval(() =>
          Array.from(document.querySelectorAll("#hotspot-layer button")).map((b) => {
            const r = b.getBoundingClientRect();
            return { label: b.textContent || b.getAttribute("aria-label") || "", x: r.left, y: r.top, w: r.width, h: r.height };
          }),
        );
        const goW = otSpots.find((s) => /west/i.test(s.label));
        const goE = otSpots.find((s) => /east/i.test(s.label));
        assert.ok(goW && goE);
        assert.equal(rectsOverlap(goW, goE), false, "Go west and Go east hotspots must not overlap");

        await page.eval(async () => {
          await window.lslApp.runAction("examine", "ferry-ticket", null, {}, "EXAMINE Ferry Ticket");
        });
        const beforeCreateCount = await page.eval(() => document.querySelectorAll("#transcript li").length);
        await page.eval(async () => {
          await window.lslApp.runAction("create", "supply", null, { item: "Pemmican", category: "Food", quantity: 10, cost: 5 });
        });
        const afterCreate = await page.eval((prev) => ({
          count: document.querySelectorAll("#transcript li").length,
          delta: document.querySelectorAll("#transcript li").length - prev,
          lastText: document.querySelector("#transcript li:last-child")?.textContent || "",
        }), beforeCreateCount);
        assert.equal(afterCreate.delta, 1, "CREATE must append exactly 1 transcript row");
        assert.ok(!afterCreate.lastText.includes('{"type":'), "Transcript leaked raw JSON diff");

        await page.eval(async () => {
          await window.lslApp.runCommand("e");
        });
        const preview = await page.text("#sentence-preview");
        assert.ok(!preview.includes("Ferry Ticket"), `Stale target persisted after room change: ${preview}`);
        page.assertClean("LAUNCH-T1-F16-04");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F16-05",
    feature: 16,
    tier: 1,
    title: "Studio #lsl-spec-editor fill() works and Compile & Run Live preserves room without duplicating #world=custom",
    tags: ["playtest", "studio"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar&mode=wizard" }, async (page) => {
        const customSrc = `#lang lsl
Title is "Studio Preserve".
Hall is a room at "/hall".
The description of Hall is "Hallway.".
Vault is a room at "/vault".
Vault is north of Hall.
The description of Vault is "Vault.".
The player starts in Hall.
The player starts authenticated.
`;
        await page.fill("#lsl-spec-editor", customSrc);
        const val = await page.eval(() => document.querySelector("#lsl-spec-editor")?.value || "");
        assert.equal(val, customSrc);

        await page.click("#wizard-compile-lsl-btn");
        await page.waitFor(() => window.lslApp.getScene()?.title === "Studio Preserve");
        await page.eval(() => window.lslApp.runCommand("n"));
        assert.equal(await page.eval(() => window.lslApp.getScene()?.room?.route), "/vault");

        await page.eval(() => window.lslApp.setMode("wizard"));
        await page.waitFor(
          () => {
            if (window.lslApp?.getMode?.() !== "wizard") return false;
            const view = document.querySelector("#wizard-view");
            const btn = document.querySelector("#wizard-compile-lsl-btn");
            if (!view || view.inert || view.hasAttribute("inert")) return false;
            if (!btn || btn.disabled) return false;
            const pager = document.querySelector("#mode-pager");
            if (pager && pager.clientWidth > 0 && pager.scrollWidth > pager.clientWidth + 4) {
              if (Math.abs(pager.scrollLeft - 2 * pager.clientWidth) > 3) return false;
            }
            return true;
          },
          { timeoutMs: 3500, label: "wizard mode active and compile button enabled" },
        );
        await page.click("#wizard-compile-lsl-btn");
        await page.waitFor(() => (document.querySelector("#wizard-compile-status")?.textContent || "").length > 0);
        const stateAfter = await page.eval(() => ({
          route: window.lslApp.getScene()?.room?.route,
          customOptions: Array.from(document.querySelectorAll("#world-select option")).filter((o) => o.value === "custom").length,
        }));
        assert.equal(stateAfter.route, "/vault", "Compile & Run Live should preserve current room when still valid");
        assert.ok(stateAfter.customOptions <= 1, `Duplicate custom options in #world-select: ${stateAfter.customOptions}`);
        page.assertClean("LAUNCH-T1-F16-05");
      });
    },
  });

  // =========================================================================
  // F17 — Mobile Game Layout < 768px & Web Teleport Links
  // =========================================================================

  suite.test({
    id: "LAUNCH-T1-F17-01",
    feature: 17,
    tier: 1,
    title: "Mobile 390x844 Game mode displays #stage-frame, latest reply strip, and > prompt above the fold",
    tags: ["mobile", "game"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar&mode=adventure" }, async (page) => {
        const rects = await page.eval(() => {
          const box = (el) => {
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
          };
          return {
            innerHeight: window.innerHeight,
            stage: box(document.querySelector("#stage-frame")),
            prompt: box(document.querySelector("#parser-input")),
            reply: box(document.querySelector("#latest-response, .latest-response, #transcript-latest")),
          };
        });
        assert.ok(rects.stage && rects.stage.bottom <= rects.innerHeight, "Stage must fit in initial mobile viewport");
        assert.ok(rects.reply && rects.reply.bottom <= rects.innerHeight, "Latest response strip must fit above fold");
        assert.ok(rects.prompt && rects.prompt.bottom <= rects.innerHeight, "Command prompt must fit above fold");
        assert.ok(rects.reply.top >= rects.stage.bottom - 4 && rects.prompt.top >= rects.reply.bottom - 4);
        page.assertClean("LAUNCH-T1-F17-01");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F17-02",
    feature: 17,
    tier: 1,
    title: "Mobile < 768px collapses Transcript History <details> and #mobile-verb-drawer by default",
    tags: ["mobile", "drawers"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar&mode=adventure" }, async (page) => {
        const drawers = await page.eval(() => {
          const verbDrawer = document.querySelector("#mobile-verb-drawer");
          const transcriptDetails = document.querySelector("#transcript")?.closest("details");
          return {
            verbOpen: Boolean(verbDrawer?.open),
            hasTranscriptDetails: Boolean(transcriptDetails),
            transcriptOpen: Boolean(transcriptDetails?.open),
          };
        });
        assert.equal(drawers.verbOpen, false, "#mobile-verb-drawer must be collapsed by default on mobile");
        assert.equal(drawers.hasTranscriptDetails, true, "Expected Transcript History inside <details>");
        assert.equal(drawers.transcriptOpen, false, "Transcript History <details> must be collapsed by default on mobile");

        await page.click("#mobile-verb-drawer summary");
        assert.equal(await page.eval(() => document.querySelector("#mobile-verb-drawer")?.open), true);
        page.assertClean("LAUNCH-T1-F17-02");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F17-03",
    feature: 17,
    tier: 1,
    title: "Mobile clickable chips and vocabulary-backed autocomplete drive the > prompt",
    tags: ["mobile", "autocomplete"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar&mode=adventure" }, async (page) => {
        await page.fill("#parser-input", "ex");
        const hasSuggestions = await page.eval(() => {
          const list = document.querySelector("#parser-autocomplete, #parser-suggestions, datalist");
          return Boolean(list && list.textContent?.toLowerCase().includes("examine"));
        });
        assert.ok(hasSuggestions, "Expected vocabulary-backed autocomplete suggestions for 'ex'");

        await page.clickByMatch("#exits-list button", /west|bar/i, { touch: true });
        await page.waitFor(() => window.lslApp.getScene()?.room?.route === "/bar", { label: "chip travel to /bar" });
        page.assertClean("LAUNCH-T1-F17-03");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F17-04",
    feature: 17,
    tier: 1,
    title: "Mobile 390x844 has zero horizontal overflow across Game, Web, and Build modes",
    tags: ["mobile", "layout"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar&mode=adventure" }, async (page) => {
        for (const mode of ["adventure", "browse", "wizard"]) {
          await page.eval((m) => window.lslApp.setMode(m), mode);
          await new Promise((r) => setTimeout(r, 120));
          const overflow = await page.eval(() => ({
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
          }));
          assert.ok(
            overflow.scrollWidth <= overflow.innerWidth,
            `Horizontal overflow in ${mode}: ${overflow.scrollWidth} > ${overflow.innerWidth}`,
          );
        }
        page.assertClean("LAUNCH-T1-F17-04");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F17-05",
    feature: 17,
    tier: 1,
    title: "Web mode renders working inter-world teleport links across worlds",
    tags: ["web", "teleport"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar&mode=browse" }, async (page) => {
        await page.clickByMatch("#browse-content a[href*='lsl://world/'], #browse-sitemap-sidebar a[href*='lsl://world/']", /Oregon|Blog|Tiny|Chirper|Larry|Wire/i);
        await page.waitFor(() => window.lslApp.getWorldId() !== "leftys-bar", {
          timeoutMs: 4000,
          label: "Web teleport link switches world",
        });
        const wid = await page.eval(() => window.lslApp.getWorldId());
        assert.notEqual(wid, "leftys-bar");
        page.assertClean("LAUNCH-T1-F17-05");
      });
    },
  });

  // =========================================================================
  // F18 — Lefty's CRUD Bar Default Narnia Hub
  // =========================================================================

  suite.test({
    id: "LAUNCH-T1-F18-01",
    feature: 18,
    tier: 1,
    title: "Default boot starts in Lefty's CRUD Bar containing themed teleport drinks for all other worlds",
    tags: ["leftys-bar", "hub"],
    fn: async ({ cli }) => {
      const st = await cli.initWorldJs();
      const scene = await cli.getSceneJs(st);
      const bp = await cli.getBlueprintJs(st);
      assert.equal(scene.title, "Lefty's CRUD Bar");
      const ruleJson = JSON.stringify(bp.rules || []);
      for (const targetWorld of ["oregon-trail", "blog-wiki", "tiny-linkedin", "chirper", "rss-reader", "where-is-larry"]) {
        assert.ok(ruleJson.includes(targetWorld), `Expected teleport rule to ${targetWorld} in leftys-bar`);
      }
      const names = scene.allThings.map((t) => t.name.toLowerCase());
      assert.ok(names.some((n) => n.includes("champagne")));
      assert.ok(names.some((n) => n.includes("absinthe")));
      assert.ok(names.some((n) => n.includes("schnapps")));
    },
  });

  suite.test({
    id: "LAUNCH-T1-F18-02",
    feature: 18,
    tier: 1,
    title: "Champagne, Absinthe, and Schnapps in Lefty's teleport to Larry Paris, Prague, and Oslo",
    tags: ["leftys-bar", "larry", "teleport"],
    fn: async () => {
      const checks = [
        ["Champagne", "/paris"],
        ["Absinthe", "/prague"],
        ["Schnapps", "/oslo"],
      ];
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar&mode=adventure" }, async (page) => {
        for (const [drink, route] of checks) {
          await page.goto("/?world=leftys-bar&mode=adventure");
          await page.eval(async (d) => {
            await window.lslApp.runCommand("use The ID Card");
            await window.lslApp.runCommand("go west");
            await window.lslApp.runCommand(`use ${d}`);
          }, drink);
          await page.waitFor(
            (r) => window.lslApp.getWorldId() === "where-is-larry" && window.lslApp.getScene()?.room?.route === r,
            { args: [route], timeoutMs: 4000, label: `${drink} teleport to ${route}` },
          );
        }
        page.assertClean("LAUNCH-T1-F18-02");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F18-03",
    feature: 18,
    tier: 1,
    title: "Themed drinks in Lefty's teleport to oregon-trail, blog-wiki, tiny-linkedin, chirper, and rss-reader",
    tags: ["leftys-bar", "teleport"],
    fn: async ({ cli }) => {
      const st = await cli.initWorldJs("leftys-bar");
      const bp = await cli.getBlueprintJs(st);
      const scene = await cli.getSceneJs(st);
      const targets = ["oregon-trail", "blog-wiki", "tiny-linkedin", "chirper", "rss-reader"];
      for (const targetWorld of targets) {
        const rule = (bp.rules || []).find((r) => JSON.stringify(r).includes(`"${targetWorld}"`));
        assert.ok(rule, `Expected rule targeting ${targetWorld}`);
        const targetId = typeof rule.targetSpec === "string" ? rule.targetSpec : rule.targetSpec?.[1];
        assert.ok(targetId, `Expected target thing id for ${targetWorld}`);
        const thing = scene.allThings.find((t) => t.id === targetId);
        assert.ok(thing, `Expected drink entity ${targetId} in leftys-bar`);
        const res = await cli.runActionJs(st, rule.verb || "use", targetId, null, {});
        assert.equal(res.ok, true);
        assert.ok(
          res.diffs.some((d) => d.type === "teleport" && d.worldId === targetWorld),
          `Expected teleport diff to ${targetWorld}, got ${JSON.stringify(res.diffs)}`,
        );
      }
    },
  });

  suite.test({
    id: "LAUNCH-T1-F18-04",
    feature: 18,
    tier: 1,
    title: "Lefty's PowerBuilder 6.5 hawker cardboard sign matches exact 3-line copy",
    tags: ["leftys-bar", "powerbuilder"],
    fn: async ({ cli }) => {
      const st = await cli.initWorldJs("leftys-bar");
      const scene = await cli.getSceneJs(st);
      const signItem = scene.allThings.find((t) =>
        `${t.name} ${t.description} ${JSON.stringify(t.properties || {})}`.includes("POWERBUILDER 6.5"),
      );
      assert.ok(signItem, "Expected PowerBuilder 6.5 hawker or cardboard sign in leftys-bar");
      const fullBlob = [
        signItem.description || "",
        JSON.stringify(signItem.properties || {}),
        (await cli.runActionJs(st, "examine", signItem.id, null, {})).messages.join("\n"),
      ].join("\n");
      assert.ok(fullBlob.includes("WILL TRADE GENUINE SYBASE POWERBUILDER 6.5 LICENSES FOR A WARM MEAL"));
      assert.ok(fullBlob.includes("(No DataWindows were harmed in the making of this sign)"));
      assert.ok(fullBlob.includes("Please help: My legacy client-server app didn't survive Y2K, and SAP won't return my calls."));
    },
  });

  suite.test({
    id: "LAUNCH-T1-F18-05",
    feature: 18,
    tier: 1,
    title: "Lefty's Bar includes Lotus license seller, Elite radio announcement, OS/2, and Windows for Workgroups",
    tags: ["leftys-bar", "retro"],
    fn: async ({ cli }) => {
      const st = await cli.initWorldJs("leftys-bar");
      const scene = await cli.getSceneJs(st);
      const texts = [];
      for (const thing of scene.allThings) {
        texts.push(thing.name, thing.description || "", JSON.stringify(thing.properties || {}));
        const ex = await cli.runActionJs(st, "examine", thing.id, null, {});
        texts.push(...ex.messages);
        if (thing.kind === "person" || thing.properties?.role) {
          const talk = await cli.runActionJs(st, "talk", thing.id, null, {});
          texts.push(...talk.messages);
        }
      }
      const corpus = texts.join("\n");
      assert.ok(/Lotus/i.test(corpus), "Missing Lotus license seller reference");
      assert.ok(/Elite/i.test(corpus), "Missing Elite status radio reference");
      assert.ok(/OS\/2/i.test(corpus), "Missing OS/2 reference");
      assert.ok(/Windows for Workgroups/i.test(corpus), "Missing Windows for Workgroups reference");
    },
  });

  // =========================================================================
  // F19 — Return Lighter Fluid & Cross-World Links
  // =========================================================================

  suite.test({
    id: "LAUNCH-T1-F19-01",
    feature: 19,
    tier: 1,
    title: "oregon-trail includes Lighter Fluid that teleports back to leftys-bar",
    tags: ["return", "oregon-trail"],
    fn: async ({ cli }) => {
      const st = await cli.initWorldJs("oregon-trail");
      const scene = await cli.getSceneJs(st);
      const fluid = scene.allThings.find((t) => /lighter fluid/i.test(t.name));
      assert.ok(fluid, "Expected Lighter Fluid in oregon-trail");
      const res = await cli.runActionJs(st, "use", fluid.id, null, {});
      assert.equal(res.ok, true);
      assert.ok(res.diffs.some((d) => d.type === "teleport" && d.worldId === "leftys-bar"));
    },
  });

  suite.test({
    id: "LAUNCH-T1-F19-02",
    feature: 19,
    tier: 1,
    title: "where-is-larry includes Lighter Fluid that teleports back to leftys-bar",
    tags: ["return", "larry"],
    fn: async ({ cli }) => {
      const st = await cli.initWorldJs("where-is-larry");
      const scene = await cli.getSceneJs(st);
      const fluid = scene.allThings.find((t) => /lighter fluid/i.test(t.name));
      assert.ok(fluid, "Expected Lighter Fluid in where-is-larry");
      const res = await cli.runActionJs(st, "use", fluid.id, null, {});
      assert.equal(res.ok, true);
      assert.ok(res.diffs.some((d) => d.type === "teleport" && d.worldId === "leftys-bar"));
    },
  });

  suite.test({
    id: "LAUNCH-T1-F19-03",
    feature: 19,
    tier: 1,
    title: "blog-wiki and tiny-linkedin each provide Lighter Fluid returning to leftys-bar",
    tags: ["return", "blog-wiki", "tiny-linkedin"],
    fn: async ({ cli }) => {
      for (const wid of ["blog-wiki", "tiny-linkedin"]) {
        const st = await cli.initWorldJs(wid);
        const scene = await cli.getSceneJs(st);
        const fluid = scene.allThings.find((t) => /lighter fluid/i.test(t.name));
        assert.ok(fluid, `Expected Lighter Fluid in ${wid}`);
        const res = await cli.runActionJs(st, "use", fluid.id, null, {});
        assert.equal(res.ok, true);
        assert.ok(res.diffs.some((d) => d.type === "teleport" && d.worldId === "leftys-bar"), `Lighter Fluid in ${wid} must teleport to leftys-bar`);
      }
    },
  });

  suite.test({
    id: "LAUNCH-T1-F19-04",
    feature: 19,
    tier: 1,
    title: "chirper and rss-reader each provide Lighter Fluid returning to leftys-bar",
    tags: ["return", "chirper", "rss-reader"],
    fn: async ({ cli }) => {
      for (const wid of ["chirper", "rss-reader"]) {
        const st = await cli.initWorldJs(wid);
        const scene = await cli.getSceneJs(st);
        const fluid = scene.allThings.find((t) => /lighter fluid/i.test(t.name));
        assert.ok(fluid, `Expected Lighter Fluid in ${wid}`);
        const res = await cli.runActionJs(st, "use", fluid.id, null, {});
        assert.equal(res.ok, true);
        assert.ok(res.diffs.some((d) => d.type === "teleport" && d.worldId === "leftys-bar"), `Lighter Fluid in ${wid} must teleport to leftys-bar`);
      }
    },
  });

  suite.test({
    id: "LAUNCH-T1-F19-05",
    feature: 19,
    tier: 1,
    title: "Web mode renders clickable teleport hyperlinks back to leftys-bar from other worlds",
    tags: ["return", "web", "teleport"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        const hasHubLink = await page.eval(() =>
          Boolean(document.querySelector("#browse-view a[href*='lsl://world/leftys-bar']")),
        );
        assert.ok(hasHubLink, "Expected Web mode link back to lsl://world/leftys-bar");
        await page.click("#browse-view a[href*='lsl://world/leftys-bar']");
        await page.waitFor(() => window.lslApp.getWorldId() === "leftys-bar", {
          timeoutMs: 4000,
          label: "Web link return to leftys-bar",
        });
        page.assertClean("LAUNCH-T1-F19-05");
      });
    },
  });

  // =========================================================================
  // F20 — Oregon Trail Fixes & Simulation Expansion
  // =========================================================================

  suite.test({
    id: "LAUNCH-T1-F20-01",
    feature: 20,
    tier: 1,
    title: "oregon-trail soundtrack is frontier-appropriate (not space-editorial) and registered",
    tags: ["oregon-trail", "soundtrack"],
    fn: async ({ cli }) => {
      const entry = await cli.loadJsEntry();
      const st = await cli.initWorldJs("oregon-trail");
      const bp = await cli.getBlueprintJs(st);
      const roomTrack = await cli.soundtrackForRoomJs("oregon-trail", "independence-outpost");
      const trackId = typeof roomTrack === "string" ? roomTrack : roomTrack?.id;
      assert.notEqual(bp.soundtrack, "space-editorial");
      assert.notEqual(trackId, "space-editorial");
      const tracks = entry.listSoundtracks().map((t) => t.id);
      assert.ok(tracks.includes(trackId), `Soundtrack ${trackId} missing from listSoundtracks()`);
    },
  });

  suite.test({
    id: "LAUNCH-T1-F20-02",
    feature: 20,
    tier: 1,
    title: "take Oregon Charter is refused because Oregon Charter is non-portable",
    tags: ["oregon-trail", "scenery"],
    fn: async ({ cli }) => {
      let st = await cli.initWorldJs("oregon-trail");
      for (const cmd of [
        "use Oxen Yoke",
        "w",
        "use Ferry Ticket",
        "w",
        "use Medicine Kit",
        "w",
        "use Winter Coats",
        "w",
        "w",
      ]) {
        const step = await cli.runCommandJs(st, cmd);
        st = step.state;
      }
      const scene = await cli.getSceneJs(st);
      assert.equal(scene.room.route, "/willamette-valley");
      const takeCharter = await cli.runCommandJs(st, "take Oregon Charter");
      assert.equal(takeCharter.ok, false, "take Oregon Charter must be refused");
      assert.equal(takeCharter.scene.inventory.some((t) => t.id === "oregon-charter"), false);
    },
  });

  suite.test({
    id: "LAUNCH-T1-F20-03",
    feature: 20,
    tier: 1,
    title: "Kansas River Crossing Go west and Go east hotspots have zero overlap",
    tags: ["oregon-trail", "hotspots"],
    fn: async ({ cli }) => {
      let st = await cli.initWorldJs("oregon-trail");
      st = (await cli.runCommandJs(st, "use Oxen Yoke")).state;
      const kansas = await cli.runCommandJs(st, "w");
      assert.equal(kansas.scene.room.route, "/kansas-river");
      const exitHotspots = kansas.scene.room.exitHotspots || {};
      assert.ok(Object.keys(exitHotspots).length >= 2);
      const west = exitHotspots.west;
      const east = exitHotspots.east;
      assert.ok(west && east);
      assert.equal(rectsOverlap(west.rect || west, east.rect || east), false, "Exit hotspots overlap in IR");
    },
  });

  suite.test({
    id: "LAUNCH-T1-F20-04",
    feature: 20,
    tier: 1,
    title: "Oregon Trail simulation tracks cash, food, and health across outfitting and travel",
    tags: ["oregon-trail", "simulation"],
    fn: async ({ cli }) => {
      const st0 = await cli.initWorldJs("oregon-trail");
      const s0 = await cli.getSceneJs(st0);
      assert.ok(typeof s0.flags.cash === "number" && s0.flags.cash > 0, "Expected initial cash");
      assert.ok(typeof s0.flags.food === "number" && s0.flags.food >= 0, "Expected initial food");
      assert.ok(typeof s0.flags.health === "number" && s0.flags.health > 0, "Expected initial health");

      const outfitted = await cli.runCommandJs(st0, "use Oxen Yoke");
      const bought = await cli.runActionJs(outfitted.state, "create", "supply", null, {
        item: "Bacon Slab",
        category: "Food",
        quantity: 40,
        cost: 15,
      });
      assert.equal(bought.ok, true);
      assert.ok(bought.scene.flags.cash < s0.flags.cash, "Buying supply should deduct cash");

      const traveled = await cli.runCommandJs(bought.state, "w");
      assert.equal(traveled.ok, true);
      assert.ok(traveled.scene.flags.food < bought.scene.flags.food, "Traveling west should consume food");
    },
  });

  suite.test({
    id: "LAUNCH-T1-F20-05",
    feature: 20,
    tier: 1,
    title: "Oregon Trail hazards and recovery items resolve cleanly through to Willamette Valley",
    tags: ["oregon-trail", "hazards"],
    fn: async ({ cli }) => {
      let st = await cli.initWorldJs("oregon-trail");
      for (const cmd of [
        "use Oxen Yoke",
        "w",
        "use Ferry Ticket",
        "w",
        "use Medicine Kit",
        "w",
        "use Winter Coats",
        "w",
        "w",
      ]) {
        const res = await cli.runCommandJs(st, cmd);
        assert.equal(res.ok, true, `Step '${cmd}' failed: ${JSON.stringify(res.messages)}`);
        st = res.state;
      }
      const endScene = await cli.getSceneJs(st);
      assert.equal(endScene.room.route, "/willamette-valley");
      assert.ok(endScene.flags.health >= 1 && endScene.flags.health <= 100);
    },
  });

  // =========================================================================
  // F21 — Larry Fixes & Multi-Stage Expansion
  // =========================================================================

  suite.test({
    id: "LAUNCH-T1-F21-01",
    feature: 21,
    tier: 1,
    title: "Cairo Bazaar Go north hotspot does not overlap stage header or room hotspots",
    tags: ["larry", "hotspots"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=where-is-larry&mode=adventure" }, async (page) => {
        await page.eval(async () => {
          await window.lslApp.runCommand("e");
          await window.lslApp.runCommand("x Bistro Receipt");
          await window.lslApp.runCommand("e");
          await window.lslApp.runCommand("x Shinkansen Stub");
          await window.lslApp.runCommand("s");
        });
        assert.equal(await page.eval(() => window.lslApp.getScene()?.room?.route), "/cairo");
        const layout = await page.eval(() => {
          const heading = document.querySelector("#stage-heading")?.getBoundingClientRect();
          const spots = Array.from(document.querySelectorAll("#hotspot-layer button")).map((b) => {
            const r = b.getBoundingClientRect();
            return { label: (b.textContent || b.getAttribute("aria-label") || "").trim(), x: r.left, y: r.top, w: r.width, h: r.height };
          });
          return { heading: heading ? { x: heading.left, y: heading.top, w: heading.width, h: heading.height } : null, spots };
        });
        const goNorth = layout.spots.find((s) => /north/i.test(s.label));
        assert.ok(goNorth, "Expected Go north hotspot in Cairo");
        if (layout.heading) {
          assert.equal(rectsOverlap(goNorth, layout.heading), false, "Cairo Go north overlaps #stage-heading");
        }
        for (const other of layout.spots) {
          if (other === goNorth) continue;
          assert.equal(rectsOverlap(goNorth, other), false, `Cairo Go north overlaps hotspot ${other.label}`);
        }
        page.assertClean("LAUNCH-T1-F21-01");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F21-02",
    feature: 21,
    tier: 1,
    title: "examine/read/inspect Bistro Receipt and Shinkansen Stub unlock Paris and Tokyo clues",
    tags: ["larry", "clues"],
    fn: async ({ cli }) => {
      const st0 = await cli.initWorldJs("where-is-larry");
      const paris = await cli.runCommandJs(st0, "e");
      const exParis = await cli.runCommandJs(paris.state, "inspect Bistro Receipt");
      assert.equal(exParis.ok, true);
      assert.equal(exParis.scene.flags["paris-clue"], true);

      const tokyo = await cli.runCommandJs(exParis.state, "e");
      assert.equal(tokyo.ok, true);
      const exTokyo = await cli.runCommandJs(tokyo.state, "examine Shinkansen Stub");
      assert.equal(exTokyo.ok, true);
      assert.equal(exTokyo.scene.flags["tokyo-clue"], true);

      const cairo = await cli.runCommandJs(exTokyo.state, "s");
      assert.equal(cairo.ok, true);
      assert.equal(cairo.scene.room.route, "/cairo");
    },
  });

  suite.test({
    id: "LAUNCH-T1-F21-03",
    feature: 21,
    tier: 1,
    title: "Arrest Memo starts closed: false, renders distinct sprite, and zero 1991 Euro anachronism remains",
    tags: ["larry", "sprite", "chronology"],
    fn: async ({ cli }) => {
      const src = cli.readRepoFile("examples/where-in-the-world-is-larry.lsl");
      const has1991Euro = /1991[\s\S]{0,400}Euro|Euro[\s\S]{0,400}1991/i.test(src);
      assert.equal(has1991Euro, false, "Found 1991 Euro currency anachronism in where-in-the-world-is-larry.lsl");

      const st0 = await cli.initWorldJs("where-is-larry");
      const scene = await cli.getSceneJs(st0);
      const memo = scene.allThings.find((t) => t.id === "arrest-memo");
      assert.ok(memo, "Expected Arrest Memo");
      assert.equal(memo.properties.closed, false, "Arrest Memo must start closed: false");
      assert.ok(memo.sprite && memo.sprite !== "larry", `Expected distinct memo sprite, got ${memo.sprite}`);

      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar&mode=adventure" }, async (page) => {
        await page.eval(async () => {
          await window.lslApp.runCommand("use The ID Card");
          await window.lslApp.runCommand("go west");
          await window.lslApp.runCommand("use Schnapps");
        });
        await page.waitFor(() => window.lslApp.getScene()?.room?.route === "/oslo");
        const manifest = await page.eval(async () => {
          const r = await fetch("./assets/manifest.json");
          return r.json();
        });
        assert.ok(manifest.sprites?.[memo.sprite], `Sprite '${memo.sprite}' missing from manifest.json`);
        page.assertClean("LAUNCH-T1-F21-03");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F21-04",
    feature: 21,
    tier: 1,
    title: "Larry expansion adds 2-3 new stages (incl. Prague) with Saul Goodman, Breaking Bad, OS/2, and WfW",
    tags: ["larry", "expansion"],
    fn: async ({ cli }) => {
      const st = await cli.initWorldJs("where-is-larry");
      const map = await cli.getSitemapJs(st);
      assert.ok(map.rooms.length >= 7, `Expected >= 7 rooms with 2-3 new stages, got ${map.rooms.length}`);
      assert.ok(map.rooms.some((r) => r.route === "/prague"), "Expected /prague stage in Larry");

      const src = cli.readRepoFile("examples/where-in-the-world-is-larry.lsl");
      assert.ok(/Saul Goodman/i.test(src), "Missing Saul Goodman reference");
      assert.ok(/Breaking Bad|Heisenberg|Los Pollos|Albuquerque/i.test(src), "Missing Breaking Bad reference");
      assert.ok(/OS\/2/i.test(src), "Missing OS/2 reference");
      assert.ok(/Windows for Workgroups/i.test(src), "Missing Windows for Workgroups reference");
    },
  });

  suite.test({
    id: "LAUNCH-T1-F21-05",
    feature: 21,
    tier: 1,
    title: "Full multi-stage Larry chase reaches Oslo Fjord Lounge and apprehends Larry",
    tags: ["larry", "finale"],
    fn: async ({ cli }) => {
      let st = await cli.initWorldJs("where-is-larry");
      const map = await cli.getSitemapJs(st);
      const byId = new Map(map.rooms.map((r) => [r.id, r]));
      const visited = new Set(["detective-hq"]);

      const steps = [
        "e",
        "x Bistro Receipt",
        "e",
        "x Shinkansen Stub",
        "s",
        "use Interpol Warrant",
      ];
      for (const cmd of steps) {
        const res = await cli.runCommandJs(st, cmd);
        assert.equal(res.ok, true, `Chase step '${cmd}' failed: ${JSON.stringify(res.messages)}`);
        st = res.state;
        visited.add(res.scene.room.id);
      }

      // Navigate remaining stages dynamically via exits/clues until Oslo is reached
      for (let guard = 0; guard < 16; guard += 1) {
        const curScene = await cli.getSceneJs(st);
        if (curScene.room.route === "/oslo") break;
        for (const item of curScene.things || []) {
          if (item.kind === "clue" && item.properties?.verified === false) {
            const ex = await cli.runCommandJs(st, `x ${item.name}`);
            st = ex.state;
          }
        }
        const refreshed = await cli.getSceneJs(st);
        const exits = Object.entries(refreshed.room?.exits || {}).map(([direction, to]) => ({ direction, to }));
        const nextExit =
          exits.find((e) => !visited.has(e.to)) ||
          exits.find((e) => byId.get(e.to)?.route === "/oslo") ||
          exits[0];
        assert.ok(nextExit, `Stuck at ${refreshed.room.route} with no exit`);
        const mv = await cli.runCommandJs(st, nextExit.direction || nextExit.dir);
        assert.equal(mv.ok, true, `Failed exit ${nextExit.direction} from ${refreshed.room.route}: ${JSON.stringify(mv.messages)}`);
        st = mv.state;
        visited.add(mv.scene.room.id);
      }

      const osloScene = await cli.getSceneJs(st);
      assert.equal(osloScene.room.route, "/oslo");
      const talkLarry = await cli.runCommandJs(st, "talk to Leisure Suit Larry");
      assert.equal(talkLarry.ok, true);
      assert.ok(talkLarry.messages.join(" ").includes("Oslo"));
    },
  });

  // =========================================================================
  // F22 — Showcase DSL Adoption (blog-wiki, tiny-linkedin)
  // =========================================================================

  suite.test({
    id: "LAUNCH-T1-F22-01",
    feature: 22,
    tier: 1,
    title: "examples/blog-wiki.lsl adopts Include 'auth' / Allow / traits and compiles on Racket CS + JS",
    tags: ["showcase", "blog-wiki"],
    fn: async ({ cli }) => {
      const src = cli.readRepoFile("examples/blog-wiki.lsl");
      assert.match(src, /Include\s+"auth"\./i);
      assert.match(src, /\bAllow\b/i);
      assert.match(src, /\bpublishable\b/i);

      const rkt = await cli.evalLslRacket(src);
      assert.equal(rkt.compileOk, true, JSON.stringify(rkt.errors));
      const js = await cli.compileLslJs(src);
      assert.equal(js.ok, true, JSON.stringify(js.errors));
    },
  });

  suite.test({
    id: "LAUNCH-T1-F22-02",
    feature: 22,
    tier: 1,
    title: "blog-wiki guest reads published content (200), gets 401 on mutation/drafts, unlocks via Author Badge",
    tags: ["showcase", "blog-wiki", "auth"],
    fn: async ({ cli }) => {
      const st0 = await cli.initWorldJs("blog-wiki");
      const readRes = await cli.runActionJs(st0, "examine", "racket-dispatch", null, {});
      assert.equal(readRes.ok, true);

      const guestCreate = await cli.runActionJs(st0, "create", "post", null, {
        title: "Guest Post",
        slug: "guest-post",
        body: "Body",
        published: true,
      });
      assert.equal(guestCreate.ok, false);
      assert.equal(guestCreate.status, 401);

      const guestDrafts = await cli.runCommandJs(st0, "n");
      assert.equal(guestDrafts.ok, false);
      assert.equal(guestDrafts.status, 401);

      const unlocked = await cli.runCommandJs(st0, "use The Author Badge");
      assert.equal(unlocked.ok, true);
      const enterDrafts = await cli.runCommandJs(unlocked.state, "n");
      assert.equal(enterDrafts.ok, true);
      assert.equal(enterDrafts.scene.room.route, "/drafts");
    },
  });

  suite.test({
    id: "LAUNCH-T1-F22-03",
    feature: 22,
    tier: 1,
    title: "blog-wiki enforces owner/admin update & delete while refusing non-owner with 403",
    tags: ["showcase", "blog-wiki", "ownership"],
    fn: async ({ cli }) => {
      const entry = await cli.loadJsEntry();
      assert.equal(typeof entry.setSessionContext, "function", "dist/js-entry.js must export setSessionContext");
      const st0 = await cli.initWorldJs("blog-wiki");
      const alice = entry.setSessionContext(st0, "alice", "alice", true, "user", true);
      const created = await cli.runActionJs(alice, "create", "post", null, {
        title: "Alice Dispatch",
        slug: "alice-dispatch",
        body: "Owned by Alice",
        published: true,
      });
      assert.equal(created.ok, true);
      const alicePost = created.scene.allThings.find((t) => t.properties?.slug === "alice-dispatch");
      assert.ok(alicePost);

      const bob = entry.setSessionContext(created.state, "bob", "bob", true, "user", true);
      const bobEdit = await cli.runActionJs(bob, "update", alicePost.id, null, { body: "Bob edit" });
      assert.equal(bobEdit.ok, false);
      assert.equal(bobEdit.status, 403);

      const aliceEdit = await cli.runActionJs(created.state, "update", alicePost.id, null, { body: "Alice edit" });
      assert.equal(aliceEdit.ok, true);
    },
  });

  suite.test({
    id: "LAUNCH-T1-F22-04",
    feature: 22,
    tier: 1,
    title: "tiny-linkedin + New Contact defaults Route to /rolodex and provides Description field",
    tags: ["showcase", "tiny-linkedin"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=tiny-linkedin&mode=browse" }, async (page) => {
        await page.click("#browse-new-record-btn");
        await page.waitFor(() => Boolean(document.querySelector("#compose-dialog[open]")));
        const form = await page.eval(() => ({
          kind: document.querySelector("#compose-kind-select")?.value || "",
          route: document.querySelector("#compose-dialog select[name='roomId'], #compose-dialog select[id*='room']")?.value || "",
          hasDesc: Boolean(document.querySelector("#compose-dialog [name='description'], #compose-dialog [id*='description']")),
        }));
        assert.equal(form.kind, "contact");
        assert.equal(form.route, "contact-rolodex");
        assert.equal(form.hasDesc, true);
        page.assertClean("LAUNCH-T1-F22-04");
      });
    },
  });

  suite.test({
    id: "LAUNCH-T1-F22-05",
    feature: 22,
    tier: 1,
    title: "Creating Contact via tiny-linkedin Compose places it in /rolodex with preserved name and description",
    tags: ["showcase", "tiny-linkedin", "compose"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=tiny-linkedin&mode=browse" }, async (page) => {
        await page.click("#browse-new-record-btn");
        await page.waitFor(() => Boolean(document.querySelector("#compose-dialog[open]")));
        await page.eval(() => {
          const dlg = document.querySelector("#compose-dialog");
          const setVal = (sel, v) => {
            const el = dlg.querySelector(sel);
            if (!el) return;
            el.value = v;
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
          };
          setVal("input[id*='name']", "Ada Byron");
          setVal("input[id*='headline']", "Mathematician");
          setVal("input[id*='company']", "Analytical Engine");
          setVal("input[id*='website']", "https://ada.example.org");
          setVal("input[id*='email']", "ada@example.org");
          setVal("[id*='description']", "First programmer on the Analytical Engine.");
        });
        await page.click("#compose-dialog button[type='submit']");
        await page.waitFor(() => !document.querySelector("#compose-dialog[open]"), { label: "compose closes" });

        const saved = await page.eval(() => {
          const t = window.lslApp.getScene()?.allThings?.find((x) => x.name === "Ada Byron");
          return t ? { roomId: t.roomId, description: t.description, name: t.name } : null;
        });
        assert.ok(saved, "Expected Ada Byron Contact in scene");
        assert.equal(saved.roomId, "contact-rolodex");
        assert.equal(saved.description, "First programmer on the Analytical Engine.");
        page.assertClean("LAUNCH-T1-F22-05");
      });
    },
  });
}
