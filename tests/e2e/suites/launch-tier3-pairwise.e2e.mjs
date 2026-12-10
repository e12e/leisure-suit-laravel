import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { withBrowserPage } from "../lib/browser-harness.mjs";
import * as edge from "../lib/edge-harness.mjs";

const MESSY_STUDIO_LSL = `#lang lsl

title   is   "Studio Pairwise Demo" .
subtitle   is   "Formatter and Highlighter Check" .
default mode   is   "adventure" .

# Rooms
Foyer   is   a   room   at   "/foyer" .
the description of Foyer is "Sunlit foyer with [status] plaque." .
The exit north of Foyer is at 42, 16 size 16 by 24.

Vault   is   a   room   at   "/vault" .
Vault is north of Foyer.
the description of Vault is "Vault room." .
The exit south of Vault is at 42, 80 size 16 by 14.

# Things
Brass Key is a thing in Foyer.
The description of Brass Key is "A brass key." .

# State
The player starts in Foyer.
The player starts not authenticated.

# Rules
before creating a thing when the player is not authenticated: refuse 401 with "Unlock with Brass Key.".
instead of using Brass Key: set authenticated to true and say "Unlocked [name of target].".
`;

const RICH_TOKENIZER_LSL = `#lang lsl

# Semantic tokenizer fixture
Title is "Tokenizer Fixture".
Default mode is "browse".

Include "auth".

A Post is a kind of content.
A Post is publishable and versioned.
A Post has a text called title and a number called views and a boolean called featured.

Lobby is a room at "/lobby".
The exit north of Lobby is at 40, 12 size 16 by 16.
North Hall is a room at "/north".
North Hall is north of Lobby.

Welcome Post is a Post in Lobby with title "Hello" and views 42 and featured true.

The player starts in Lobby.

To publish-note (item): set featured of target to true and say "Published [title of target].".

Allow anyone to read Post.
Allow owners and admins to update and delete Post.
Before creating a Post when the player is not authenticated: refuse 401 with "Sign in first.".
Carry out examining Welcome Post: say "Viewed 42 times.".
`;

const AUTH_DSL_FORMAT_LSL = `#lang lsl

title   is   "Auth Policy Gazette" .
default mode   is   "browse" .

include   "auth" .

a Post is a kind of content .
a Post is publishable and versioned .
a Post has a text called title and a markdown called body and a boolean called published .

Desk is a room at "/desk" .
The description of Desk is "Editorial desk." .

Lead Post is a Post in Desk with title "Lead" and slug "lead" and body "Hello." and published true .

the player starts in Desk .

to publish (item): set published of target to true and say "Published." .

allow anyone to read Post .
allow users to create Post .
allow owners and admins to update and delete Post .
`;

const TELEPORT_DSL_LSL = `#lang lsl

Title is "Teleport Token Check".
Default mode is "adventure".

Hall is a room at "/hall".
Portal is a thing in Hall.

The player starts in Hall.
The player starts authenticated.

Instead of using Portal: teleport to world "blog-wiki" at "/wiki".
`;

const TEST_GEMINI_KEY = "lsl-test-gemini-key-0000000000000001234";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRgbLuminance(cssColor) {
  const str = String(cssColor || "").trim().toLowerCase();
  let nums = null;
  const rgbMatch = str.match(/rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/);
  if (rgbMatch) {
    nums = [Number(rgbMatch[1]) / 255, Number(rgbMatch[2]) / 255, Number(rgbMatch[3]) / 255];
  } else {
    const srgbMatch = str.match(/color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/);
    if (srgbMatch) {
      nums = [Number(srgbMatch[1]), Number(srgbMatch[2]), Number(srgbMatch[3])];
    }
  }
  if (!nums || nums.some((n) => !Number.isFinite(n))) {
    return null;
  }
  const lin = nums.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function rectsOverlap(a, b, tolerancePx = 1) {
  if (!a || !b) return false;
  const xOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const yOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return xOverlap > tolerancePx && yOverlap > tolerancePx;
}

function percentBoxesOverlap(a, b, tolerance = 0.2) {
  if (!a || !b) return false;
  const aRight = a.x + a.w;
  const aBottom = a.y + a.h;
  const bRight = b.x + b.w;
  const bBottom = b.y + b.h;
  const xOverlap = Math.min(aRight, bRight) - Math.max(a.x, b.x);
  const yOverlap = Math.min(aBottom, bBottom) - Math.max(a.y, b.y);
  return xOverlap > tolerance && yOverlap > tolerance;
}

async function probeFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 8080) {
          reject(new Error(`Invalid probed ephemeral port: ${port}`));
        } else {
          resolve(port);
        }
      });
    });
  });
}

async function startNativeServer(cli, { worldRelPath, extraArgs = [], binShims = null, envExtra = {} } = {}) {
  const racketExe = cli.findRacketExe();
  const port = await probeFreePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lsl-e2e-srv-"));
  const dbPath = path.join(tmpDir, "world.sqlite");
  const serverMain = path.join(cli.REPO_ROOT, "adapters", "server", "main.rkt");
  const worldAbs = worldRelPath ? path.join(cli.REPO_ROOT, worldRelPath) : null;

  let binDir = null;
  const childEnv = { ...process.env, ...envExtra };
  if (binShims && typeof binShims === "object") {
    binDir = path.join(tmpDir, "bin");
    fs.mkdirSync(binDir, { recursive: true });
    for (const [name, scriptBody] of Object.entries(binShims)) {
      const shimPath = path.join(binDir, name);
      fs.writeFileSync(shimPath, scriptBody, { encoding: "utf8", mode: 0o755 });
    }
    const modelPath = path.join(tmpDir, "mock.onnx");
    fs.writeFileSync(modelPath, "mock-onnx", "utf8");
    childEnv.PATH = `${binDir}${path.delimiter}${process.env.PATH || ""}`;
    if (binShims["edge-tts"]) childEnv.LSL_EDGE_TTS_BIN = path.join(binDir, "edge-tts");
    if (binShims.piper) {
      childEnv.LSL_PIPER_BIN = path.join(binDir, "piper");
      childEnv.LSL_PIPER_MODEL = modelPath;
    }
    if (binShims.say) childEnv.LSL_SAY_BIN = path.join(binDir, "say");
  }

  const args = [
    serverMain,
    "--port",
    String(port),
    "--listen-ip",
    "127.0.0.1",
    "--db",
    dbPath,
    ...(worldAbs ? ["--world", worldAbs] : []),
    ...extraArgs,
  ];

  const proc = spawn(racketExe, args, {
    cwd: cli.REPO_ROOT,
    env: childEnv,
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
  const stop = async () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      try {
        proc.kill("SIGTERM");
      } catch {}
      const deadline = Date.now() + 2500;
      while (proc.exitCode === null && proc.signalCode === null && Date.now() < deadline) {
        await sleep(50);
      }
      if (proc.exitCode === null && proc.signalCode === null) {
        try {
          proc.kill("SIGKILL");
        } catch {}
        await sleep(100);
      }
    }
    proc.stdout?.destroy();
    proc.stderr?.destroy();
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  };

  try {
    const deadline = Date.now() + 20_000;
    let ready = false;
    while (Date.now() < deadline) {
      if (proc.exitCode !== null || proc.signalCode !== null) {
        throw new Error(
          `Native Racket server exited early (code=${proc.exitCode}, signal=${proc.signalCode}).\nstdout:\n${stdoutBuf}\nstderr:\n${stderrBuf}`,
        );
      }
      try {
        const res = await fetch(`${baseUrl}/api/scene`);
        if (res.status === 200) {
          ready = true;
          break;
        }
      } catch {
        // Retry until bound
      }
      await sleep(100);
    }
    if (!ready) {
      throw new Error(`Timed out waiting for native server at ${baseUrl}/api/scene.\nstderr:\n${stderrBuf}`);
    }
    return { baseUrl, port, tmpDir, binDir, stop };
  } catch (err) {
    await stop();
    throw err;
  }
}

async function ensureModeActive(page, targetMode) {
  const tabSel =
    targetMode === "browse"
      ? "#mode-browse-btn"
      : targetMode === "wizard"
        ? "#mode-wizard-btn"
        : "#mode-adventure-btn";
  const current = await page.eval(() => window.lslApp?.getMode?.());
  if (current !== targetMode) {
    await page.click(tabSel, { label: `mode tab ${targetMode}` });
  }
  await page.waitFor(
    (mode) => {
      if (window.lslApp?.getMode?.() !== mode) return false;
      const paneSel =
        mode === "browse" ? "#browse-view" : mode === "wizard" ? "#wizard-view" : "#adventure-view";
      const pane = document.querySelector(paneSel);
      if (pane && (pane.inert || pane.hasAttribute("inert"))) return false;
      const pager = document.querySelector("#mode-pager");
      if (pager && pager.clientWidth > 0 && pager.scrollWidth > pager.clientWidth + 4) {
        const idx = ["browse", "adventure", "wizard"].indexOf(mode);
        if (idx >= 0 && Math.abs(pager.scrollLeft - idx * pager.clientWidth) > 3) return false;
      }
      return true;
    },
    { args: [targetMode], timeoutMs: 3500, label: `mode=${targetMode}` },
  );
}

async function setGlobalTheme(page, themeValue) {
  await page.click("#header-overflow-btn", { label: "open utility dialog" });
  await page.waitFor(
    () => Boolean(document.querySelector("#utility-dialog[open]")),
    { timeoutMs: 2500, label: "#utility-dialog open" },
  );
  const foundSelect = await page.eval((targetVal) => {
    const dlg = document.querySelector("#utility-dialog");
    if (!dlg) return { ok: false, reason: "missing #utility-dialog" };
    const selects = Array.from(dlg.querySelectorAll("select"));
    const themeSelect =
      dlg.querySelector("#theme-select, select[name='theme']") ||
      selects.find((s) => {
        const lbl = dlg.querySelector(`label[for='${s.id}']`)?.textContent || "";
        const opts = Array.from(s.options).map((o) => `${o.value} ${o.textContent}`.toLowerCase());
        return /theme/i.test(lbl) || (opts.some((t) => /\blight\b/.test(t)) && opts.some((t) => /\bdark\b/.test(t)));
      });
    if (!themeSelect) {
      return { ok: false, reason: "theme <select> not found in #utility-dialog" };
    }
    const opt = Array.from(themeSelect.options).find(
      (o) =>
        o.value.toLowerCase() === targetVal.toLowerCase() ||
        o.textContent.toLowerCase().includes(targetVal.toLowerCase()),
    );
    if (!opt) {
      return {
        ok: false,
        reason: `option '${targetVal}' missing from theme select (${Array.from(themeSelect.options).map((o) => o.value).join(", ")})`,
      };
    }
    themeSelect.value = opt.value;
    themeSelect.dispatchEvent(new Event("input", { bubbles: true }));
    themeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true, value: themeSelect.value, id: themeSelect.id };
  }, themeValue);

  assert.equal(
    foundSelect?.ok,
    true,
    `Global theme selector missing or invalid in #utility-dialog: ${foundSelect?.reason}`,
  );
  await page.click("#utility-close-btn", { label: "close utility dialog" });
  await page.waitFor(
    () => !document.querySelector("#utility-dialog[open]"),
    { timeoutMs: 2500, label: "#utility-dialog closed" },
  );
  await sleep(100);
  return foundSelect;
}

async function assertCleanTranscript(page, contextLabel = "transcript") {
  const txt = await page.text("#transcript", "#transcript");
  assert.equal(
    /\{"type"\s*:|\\"type\\":/.test(txt),
    false,
    `${contextLabel}: raw JSON.stringify(diff) leaked into #transcript:\n${txt.slice(0, 400)}`,
  );
}

async function triggerFormatShortcut(page) {
  await page.eval(() => {
    const ed = document.querySelector("#lsl-spec-editor");
    if (!ed) return false;
    ed.focus();
    const isMac = /mac/i.test(navigator.platform || navigator.userAgent || "");
    const ev = new KeyboardEvent("keydown", {
      key: "F",
      code: "KeyF",
      shiftKey: true,
      ctrlKey: !isMac,
      metaKey: isMac,
      bubbles: true,
      cancelable: true,
    });
    ed.dispatchEvent(ev);
    return true;
  });
  await sleep(120);
}

async function findTeleportDrink(page, targetWorldId) {
  return page.eval((wid) => {
    const sc = window.lslApp?.getScene?.();
    const bp = window.lslApp?.getBlueprint?.();
    const candidates = new Set();
    for (const rule of bp?.rules || []) {
      const serialized = JSON.stringify(rule?.effect || "");
      if (serialized.includes(wid) && serialized.includes("teleport")) {
        if (typeof rule.targetSpec === "string") {
          candidates.add(rule.targetSpec);
        }
      }
    }
    const items = [...(sc?.things || []), ...(sc?.inventory || []), ...(sc?.allThings || [])];
    for (const item of items) {
      if (candidates.has(item.id)) return { id: item.id, name: item.name };
    }
    const keyword = wid.replace(/-/g, " ");
    const byText = items.find((item) => {
      const hay = `${item.name || ""} ${item.description || ""}`.toLowerCase();
      return hay.includes(wid.toLowerCase()) || hay.includes(keyword.toLowerCase());
    });
    return byText ? { id: byText.id, name: byText.name } : null;
  }, targetWorldId);
}

export function registerTests(suite) {
  // 1. T3-01: F13 + F14
  suite.test({
    id: "LAUNCH-T3-01",
    features: [13, 14],
    tier: 3,
    title: "Mode Rename (Web/Game/Build) x Theme (Light/Dark) keeps all panes themed with preserved hashes",
    tags: ["launch", "pairwise", "modes", "theme"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        const labels = await page.eval(() => ({
          browse: (document.querySelector("#mode-browse-btn")?.textContent || "").trim(),
          adventure: (document.querySelector("#mode-adventure-btn")?.textContent || "").trim(),
          wizard: (document.querySelector("#mode-wizard-btn")?.textContent || "").trim(),
        }));
        assert.equal(labels.browse, "Web", `Expected #mode-browse-btn text 'Web', got '${labels.browse}'`);
        assert.equal(labels.adventure, "Game", `Expected #mode-adventure-btn text 'Game', got '${labels.adventure}'`);
        assert.equal(labels.wizard, "Build", `Expected #mode-wizard-btn text 'Build', got '${labels.wizard}'`);

        await setGlobalTheme(page, "light");

        for (const mode of ["browse", "adventure", "wizard"]) {
          await ensureModeActive(page, mode);
          const hash = await page.eval(() => window.location.hash);
          assert.ok(hash.includes(`mode=${mode}`), `Expected URL hash to preserve mode=${mode}, got '${hash}'`);
        }

        const lightInspect = await page.eval(() => {
          const browseBg = getComputedStyle(document.querySelector("#browse-view")).backgroundColor;
          const browsePanel = document.querySelector("#browse-content .panel");
          const panelBg = browsePanel ? getComputedStyle(browsePanel).backgroundColor : browseBg;
          const codeShell = document.querySelector(".lsl-code-shell");
          const codeBg = codeShell ? getComputedStyle(codeShell).backgroundColor : "";
          const rootBg = getComputedStyle(document.body).backgroundColor;
          return { browseBg, panelBg, codeBg, rootBg };
        });

        const lightShellLum = parseRgbLuminance(lightInspect.codeBg);
        const lightRootLum = parseRgbLuminance(lightInspect.rootBg);
        assert.ok(lightRootLum !== null && lightRootLum > 0.45, `Light mode body luminance should be light, got ${lightInspect.rootBg}`);
        assert.ok(lightShellLum !== null && lightShellLum > 0.45, `Light mode .lsl-code-shell should be light, got ${lightInspect.codeBg}`);

        await setGlobalTheme(page, "dark");
        await ensureModeActive(page, "browse");

        const darkInspect = await page.eval(() => {
          const rootBg = getComputedStyle(document.body).backgroundColor;
          const browsePanel = document.querySelector("#browse-content .panel");
          const panelBg = browsePanel ? getComputedStyle(browsePanel).backgroundColor : rootBg;
          const browseScheme = getComputedStyle(document.querySelector("#browse-view")).colorScheme;
          return { rootBg, panelBg, browseScheme };
        });

        const darkRootLum = parseRgbLuminance(darkInspect.rootBg);
        const darkPanelLum = parseRgbLuminance(darkInspect.panelBg);
        assert.ok(darkRootLum !== null && darkRootLum < 0.3, `Dark mode body luminance should be dark, got ${darkInspect.rootBg}`);
        assert.ok(darkPanelLum !== null && darkPanelLum < 0.35, `Dark mode #browse-view panel must not stay hardcoded light, got ${darkInspect.panelBg}`);
        page.assertClean("LAUNCH-T3-01");
      });
    },
  });

  // 2. T3-02: F14 + F11
  suite.test({
    id: "LAUNCH-T3-02",
    features: [14, 11],
    tier: 3,
    title: "Theme (Light/Dark) x Two-Pass Semantic Highlighter (tokenize-lsl-source) renders readable 15-category tokens",
    tags: ["launch", "pairwise", "theme", "highlighter"],
    fn: async ({ cli }) => {
      const entry = await cli.loadJsEntry();
      assert.equal(typeof entry.tokenizeLsl, "function", "dist/js-entry.js must export tokenizeLsl");
      const tokens = entry.tokenizeLsl(RICH_TOKENIZER_LSL);
      assert.equal(tokens.map((t) => t.text).join(""), RICH_TOKENIZER_LSL, "tokenizeLsl must be 100% lossless");

      const seenCategories = new Set(tokens.map((t) => t.type));
      for (const expected of ["directive", "comment", "control", "verb", "subject", "type", "slot", "direction", "string", "number", "boolean", "punctuation"]) {
        assert.ok(
          seenCategories.has(expected),
          `Expected semantic token category '${expected}' in tokenizeLsl output; saw: ${[...seenCategories].join(", ")}`,
        );
      }

      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=wizard" }, async (page) => {
        await page.waitFor(() => Boolean(document.querySelector("#lsl-spec-editor")), {
          timeoutMs: 3000,
          label: "#lsl-spec-editor mounted",
        });
        await page.fill("#lsl-spec-editor", RICH_TOKENIZER_LSL);

        const preCheck = await page.eval((src) => {
          const pre = document.querySelector(".lsl-code-highlight");
          const preText = pre ? pre.textContent || "" : "";
          const hasSlot = Boolean(pre?.querySelector(".lsl-tok-slot"));
          const hasControl = Boolean(pre?.querySelector(".lsl-tok-control"));
          const hasSubject = Boolean(pre?.querySelector(".lsl-tok-subject"));
          return { matchesExact: preText === src || preText.trimEnd() === src.trimEnd(), hasSlot, hasControl, hasSubject };
        }, RICH_TOKENIZER_LSL);
        assert.equal(preCheck.matchesExact, true, "Highlight overlay text must reconstruct editor source");
        assert.equal(preCheck.hasSlot, true, "Expected .lsl-tok-slot in Studio highlight overlay");
        assert.equal(preCheck.hasControl, true, "Expected .lsl-tok-control in Studio highlight overlay");
        assert.equal(preCheck.hasSubject, true, "Expected .lsl-tok-subject in Studio highlight overlay");

        await setGlobalTheme(page, "light");
        const lightColors = await page.eval(() => {
          const shell = document.querySelector(".lsl-code-shell");
          const ctrl = document.querySelector(".lsl-code-highlight .lsl-tok-control");
          const subj = document.querySelector(".lsl-code-highlight .lsl-tok-subject");
          return {
            shellBg: shell ? getComputedStyle(shell).backgroundColor : "",
            ctrlFg: ctrl ? getComputedStyle(ctrl).color : "",
            subjFg: subj ? getComputedStyle(subj).color : "",
          };
        });
        const lightBgLum = parseRgbLuminance(lightColors.shellBg);
        const lightCtrlLum = parseRgbLuminance(lightColors.ctrlFg);
        assert.ok(lightBgLum !== null && lightBgLum > 0.5, `Light theme .lsl-code-shell bg must be light, got ${lightColors.shellBg}`);
        assert.ok(lightCtrlLum !== null && lightCtrlLum < 0.5, `Light theme .lsl-tok-control fg must be dark-legible, got ${lightColors.ctrlFg}`);

        await setGlobalTheme(page, "dark");
        const darkColors = await page.eval(() => {
          const shell = document.querySelector(".lsl-code-shell");
          const ctrl = document.querySelector(".lsl-code-highlight .lsl-tok-control");
          return {
            shellBg: shell ? getComputedStyle(shell).backgroundColor : "",
            ctrlFg: ctrl ? getComputedStyle(ctrl).color : "",
          };
        });
        const darkBgLum = parseRgbLuminance(darkColors.shellBg);
        const darkCtrlLum = parseRgbLuminance(darkColors.ctrlFg);
        assert.ok(darkBgLum !== null && darkBgLum < 0.3, `Dark theme .lsl-code-shell bg must be dark, got ${darkColors.shellBg}`);
        assert.ok(darkCtrlLum !== null && darkCtrlLum > 0.25, `Dark theme .lsl-tok-control fg must be legible, got ${darkColors.ctrlFg}`);
        page.assertClean("LAUNCH-T3-02");
      });
    },
  });

  // 3. T3-03: F11 + F12
  suite.test({
    id: "LAUNCH-T3-03",
    features: [11, 12],
    tier: 3,
    title: "Semantic Highlighter x Deterministic Formatter produces idempotent lossless highlighted output",
    tags: ["launch", "pairwise", "formatter", "highlighter"],
    fn: async ({ cli }) => {
      const entry = await cli.loadJsEntry();
      assert.equal(typeof entry.formatLsl, "function", "dist/js-entry.js must export formatLsl");
      const firstFmt = entry.formatLsl(MESSY_STUDIO_LSL);
      assert.equal(firstFmt?.ok, true, `Expected formatLsl ok, got ${JSON.stringify(firstFmt)}`);
      const secondFmt = entry.formatLsl(firstFmt.text);
      assert.equal(secondFmt?.ok, true);
      assert.equal(secondFmt.text, firstFmt.text, "formatLsl must be idempotent");
      assert.ok(firstFmt.text.includes("# Rooms") && firstFmt.text.includes("# Rules"), "Formatter must preserve comments");

      const toks = entry.tokenizeLsl(firstFmt.text);
      assert.equal(toks.map((t) => t.text).join(""), firstFmt.text);

      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar&mode=wizard" }, async (page) => {
        await page.waitFor(() => Boolean(document.querySelector("#lsl-spec-editor")), {
          timeoutMs: 3000,
          label: "#lsl-spec-editor",
        });
        await page.fill("#lsl-spec-editor", MESSY_STUDIO_LSL);
        await page.clickByMatch("#wizard-view button", /^format$/i, { label: "Studio Format button" });

        const afterFirst = await page.eval(() => ({
          value: document.querySelector("#lsl-spec-editor")?.value || "",
          preText: document.querySelector(".lsl-code-highlight")?.textContent || "",
          tokCount: document.querySelectorAll(".lsl-code-highlight span[class*='lsl-tok-']").length,
        }));
        assert.equal(afterFirst.value, firstFmt.text, "Studio Format button must apply deterministic formatLsl output");
        assert.equal(afterFirst.preText.trimEnd(), afterFirst.value.trimEnd(), "Highlight overlay must stay lossless after Format");
        assert.ok(afterFirst.tokCount >= 10, "Expected semantic tokens re-rendered after Format");

        await page.clickByMatch("#wizard-view button", /^format$/i, { label: "Studio Format button (second pass)" });
        const afterSecond = await page.eval(() => document.querySelector("#lsl-spec-editor")?.value || "");
        assert.equal(afterSecond, afterFirst.value, "Second Studio Format click must be idempotent");
        page.assertClean("LAUNCH-T3-03");
      });
    },
  });

  // 4. T3-04: F12 + F16
  suite.test({
    id: "LAUNCH-T3-04",
    features: [12, 16],
    tier: 3,
    title: "Deterministic Formatter (Cmd/Ctrl+Shift+F) x Studio fill()/inputValue() and state-preserving live recompile",
    tags: ["launch", "pairwise", "formatter", "studio"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar&mode=wizard" }, async (page) => {
        await page.waitFor(() => Boolean(document.querySelector("#lsl-spec-editor")), {
          timeoutMs: 3000,
          label: "#lsl-spec-editor",
        });

        await page.fill("#lsl-spec-editor", MESSY_STUDIO_LSL);
        const readBackBefore = await page.eval(() => document.querySelector("#lsl-spec-editor")?.value || "");
        assert.equal(readBackBefore, MESSY_STUDIO_LSL, "Programmatic fill/inputValue must work on #lsl-spec-editor");

        await triggerFormatShortcut(page);
        const formattedVal = await page.eval(() => document.querySelector("#lsl-spec-editor")?.value || "");
        assert.notEqual(formattedVal, MESSY_STUDIO_LSL, "Cmd/Ctrl+Shift+F must format #lsl-spec-editor");
        assert.ok(formattedVal.includes('Title is "Studio Pairwise Demo".'), "Formatted source must normalize sentence casing");

        await page.click("#wizard-compile-lsl-btn", { label: "Compile & Run Live (1st)" });
        await page.waitFor(
          () => window.lslApp?.getWorldId?.() === "custom" && window.lslApp?.getScene?.()?.room?.id === "foyer",
          { timeoutMs: 3500, label: "custom world compiled in foyer" },
        );

        await page.eval(async () => window.lslApp.runCommand("go north"));
        await page.waitFor(
          () => window.lslApp?.getScene?.()?.room?.id === "vault",
          { timeoutMs: 2500, label: "moved to vault before recompile" },
        );

        await ensureModeActive(page, "wizard");
        await page.click("#wizard-compile-lsl-btn", { label: "Compile & Run Live (2nd)" });
        await sleep(250);

        const afterSecondCompile = await page.eval(() => ({
          worldId: window.lslApp?.getWorldId?.(),
          roomId: window.lslApp?.getScene?.()?.room?.id,
          customOptionCount: Array.from(document.querySelectorAll("#world-select option")).filter(
            (o) => o.value === "custom",
          ).length,
        }));
        assert.equal(afterSecondCompile.worldId, "custom");
        assert.equal(afterSecondCompile.roomId, "vault", "Live recompile must preserve active room when still present");
        assert.equal(afterSecondCompile.customOptionCount, 1, "Live recompile must not duplicate #world=custom option");
        page.assertClean("LAUNCH-T3-04");
      });
    },
  });

  // 5. T3-05: F07 + F18
  suite.test({
    id: "LAUNCH-T3-05",
    features: [7, 18],
    tier: 3,
    title: "Teleportation IR x Lefty's Hub drinks (Champagne/Absinthe/Schnapps) open Larry cities cleanly",
    tags: ["launch", "pairwise", "teleport", "leftys-bar"],
    fn: async ({ cli }) => {
      const st0 = await cli.initWorldJs("leftys-bar");
      const inBar = await cli.runCommandJs(st0, "go west");
      assert.equal(inBar.scene.room.id, "leftys-bar");
      const unlocked = await cli.runCommandJs(
        await cli.runCommandJs(st0, "use id card").then((r) => r.state),
        "go west",
      );

      for (const [drink, route] of [
        ["champagne", "/paris"],
        ["absinthe", "/prague"],
        ["schnapps", "/oslo"],
      ]) {
        const res = await cli.runCommandJs(unlocked.state, `drink ${drink}`);
        const useRes = res.ok ? res : await cli.runCommandJs(unlocked.state, `use ${drink}`);
        assert.equal(useRes.ok, true, `Expected drinking/using ${drink} in leftys-bar to succeed: ${JSON.stringify(useRes.messages)}`);
        const tp = (useRes.diffs || []).find((d) => d?.type === "teleport");
        assert.ok(tp, `Expected teleport diff when consuming ${drink}, got diffs: ${JSON.stringify(useRes.diffs)}`);
        assert.equal(tp.worldId, "where-is-larry", `${drink} must teleport to where-is-larry`);
        assert.equal(tp.roomRoute, route, `${drink} must teleport to ${route}`);
      }

      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar&mode=adventure" }, async (page) => {
        await page.eval(async () => {
          await window.lslApp.runAction("use", "id-card");
          await window.lslApp.runCommand("go west");
        });
        await page.fill("#parser-input", "drink Champagne");
        await page.click("#parser-submit-btn", { label: "submit drink Champagne" });

        await page.waitFor(
          () =>
            window.lslApp?.getWorldId?.() === "where-is-larry" &&
            window.lslApp?.getScene?.()?.room?.route === "/paris",
          { timeoutMs: 4000, label: "teleported to where-is-larry /paris" },
        );
        const hash = await page.eval(() => window.location.hash);
        assert.ok(hash.includes("world=where-is-larry"), `Expected hash to update to where-is-larry, got '${hash}'`);
        await assertCleanTranscript(page, "LAUNCH-T3-05");
        page.assertClean("LAUNCH-T3-05");
      });
    },
  });

  // 6. T3-06: F18 + F19
  suite.test({
    id: "LAUNCH-T3-06",
    features: [18, 19],
    tier: 3,
    title: "Lefty's Hub -> Oregon Trail drink teleport x Lighter Fluid return to leftys-bar",
    tags: ["launch", "pairwise", "teleport", "lighter-fluid"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/" }, async (page) => {
        const bootWorld = await page.eval(() => window.lslApp?.getWorldId?.());
        assert.equal(bootWorld, "leftys-bar", "Default world on / must be leftys-bar");

        await page.eval(async () => {
          await window.lslApp.runAction("use", "id-card");
          await window.lslApp.runCommand("go west");
        });
        const oregonDrink = await findTeleportDrink(page, "oregon-trail");
        assert.ok(oregonDrink, "Expected a themed teleport drink to oregon-trail in leftys-bar");

        await page.fill("#parser-input", `use ${oregonDrink.name}`);
        await page.click("#parser-submit-btn", { label: "consume oregon-trail drink" });
        await page.waitFor(
          () => window.lslApp?.getWorldId?.() === "oregon-trail",
          { timeoutMs: 4000, label: "teleported to oregon-trail" },
        );

        const fluid = await page.eval(() => {
          const sc = window.lslApp?.getScene?.();
          return (sc?.things || []).find((t) => /lighter\s+fluid/i.test(t.name || "")) ||
            (sc?.allThings || []).find((t) => /lighter\s+fluid/i.test(t.name || ""));
        });
        assert.ok(fluid, "oregon-trail must provide Lighter Fluid to return to leftys-bar");

        await page.fill("#parser-input", `use ${fluid.name}`);
        await page.click("#parser-submit-btn", { label: "use Lighter Fluid" });
        await page.waitFor(
          () => window.lslApp?.getWorldId?.() === "leftys-bar",
          { timeoutMs: 4000, label: "returned to leftys-bar via Lighter Fluid" },
        );
        const hash = await page.eval(() => window.location.hash);
        assert.ok(hash.includes("world=leftys-bar"), `Expected #world=leftys-bar, got '${hash}'`);
        await assertCleanTranscript(page, "LAUNCH-T3-06");
        page.assertClean("LAUNCH-T3-06");
      });
    },
  });

  // 7. T3-07: F17 + F19
  suite.test({
    id: "LAUNCH-T3-07",
    features: [17, 19],
    tier: 3,
    title: "Web inter-world teleport hyperlinks (leftys-bar -> blog-wiki -> leftys-bar) stay in Web mode",
    tags: ["launch", "pairwise", "web-links", "teleport"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar&mode=browse" }, async (page) => {
        const clickedToBlog = await page.eval(() => {
          const links = Array.from(
            document.querySelectorAll(
              "#browse-view a[href*='lsl://world/'], #browse-view a[data-teleport-world], #browse-view button[data-teleport-world]",
            ),
          );
          const target = links.find((el) => {
            const href = el.getAttribute("href") || "";
            const ds = el.dataset?.teleportWorld || "";
            return href.includes("blog-wiki") || ds === "blog-wiki";
          });
          if (!target) return false;
          target.click();
          return true;
        });
        assert.equal(clickedToBlog, true, "Expected clickable Web teleport link to blog-wiki in leftys-bar Web view");

        await page.waitFor(
          () =>
            window.lslApp?.getWorldId?.() === "blog-wiki" &&
            window.lslApp?.getMode?.() === "browse" &&
            Array.from(
              document.querySelectorAll(
                "#browse-view a[href*='lsl://world/'], #browse-view a[data-teleport-world], #browse-view button[data-teleport-world]",
              ),
            ).some(
              (el) =>
                (el.getAttribute("href") || "").includes("leftys-bar") ||
                el.dataset?.teleportWorld === "leftys-bar",
            ),
          { timeoutMs: 4000, label: "teleported to blog-wiki in Web mode" },
        );

        const clickedBack = await page.eval(() => {
          const links = Array.from(
            document.querySelectorAll(
              "#browse-view a[href*='lsl://world/'], #browse-view a[data-teleport-world], #browse-view button[data-teleport-world]",
            ),
          );
          const target = links.find((el) => {
            const href = el.getAttribute("href") || "";
            const ds = el.dataset?.teleportWorld || "";
            return href.includes("leftys-bar") || ds === "leftys-bar";
          });
          if (!target) return false;
          target.click();
          return true;
        });
        assert.equal(clickedBack, true, "Expected clickable Web teleport link back to leftys-bar in blog-wiki");

        await page.waitFor(
          () => window.lslApp?.getWorldId?.() === "leftys-bar" && window.lslApp?.getMode?.() === "browse",
          { timeoutMs: 4000, label: "returned to leftys-bar in Web mode" },
        );
        page.assertClean("LAUNCH-T3-07");
      });
    },
  });

  // 8. T3-08: F08 + F21
  suite.test({
    id: "LAUNCH-T3-08",
    features: [8, 21],
    tier: 3,
    title: "Inform 7 Parser Wave 1 (x/read/n/s/e/w) x Larry Multi-Stage Clue Activation & Pursuit",
    tags: ["launch", "pairwise", "parser", "larry"],
    fn: async ({ cli }) => {
      const larrySrc = cli.readRepoFile("examples/where-in-the-world-is-larry.lsl");
      const rkt = await cli.evalLslRacket(larrySrc);
      assert.equal(rkt.compileOk, true, "Larry world must compile cleanly in Racket");

      const st0 = await cli.initWorldJs("where-is-larry");
      const r1 = await cli.runCommandJs(st0, "e");
      assert.equal(r1.ok, true);
      assert.equal(r1.scene.room.id, "paris-cafe");

      const r2 = await cli.runCommandJs(r1.state, "x Bistro Receipt");
      assert.equal(r2.ok, true, "IF abbreviation 'x Bistro Receipt' must succeed");
      assert.equal(r2.scene.flags?.["paris-clue"], true, "Examining Bistro Receipt must set paris-clue without requiring use");

      const r3 = await cli.runCommandJs(r2.state, "e");
      assert.equal(r3.ok, true);
      assert.equal(r3.scene.room.id, "tokyo-neon-alley");

      const r4 = await cli.runCommandJs(r3.state, "read Shinkansen Stub");
      assert.equal(r4.ok, true, "'read Shinkansen Stub' must succeed");
      assert.equal(r4.scene.flags?.["tokyo-clue"], true, "Reading Shinkansen Stub must set tokyo-clue without requiring use");

      const r5 = await cli.runCommandJs(r4.state, "s");
      assert.equal(r5.ok, true);
      assert.equal(r5.scene.room.id, "cairo-bazaar");

      const bp = await cli.getBlueprintJs(r5.state);
      assert.ok(
        (bp.routes || []).length >= 7,
        `Expected >= 7 stages in expanded Larry world (original 5 + 2-3 new stages), got ${(bp.routes || []).length}`,
      );
    },
  });

  // 9. T3-09: F08 + F17
  suite.test({
    id: "LAUNCH-T3-09",
    features: [8, 17],
    tier: 3,
    title: "Inform 7 Parser (x <object>, autocomplete) x Mobile < 768px Game Layout above the fold",
    tags: ["launch", "pairwise", "parser", "mobile"],
    fn: async () => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=where-is-larry&mode=adventure" }, async (page) => {
        const layout = await page.eval(() => {
          const stage = document.querySelector("#stage-frame")?.getBoundingClientRect();
          const parser = document.querySelector("#parser-input")?.getBoundingClientRect();
          const verbDrawer = document.querySelector("#mobile-verb-drawer");
          const overflow = document.documentElement.scrollWidth > window.innerWidth;
          return {
            vh: window.innerHeight,
            stageBottom: stage?.bottom ?? 9999,
            parserBottom: parser?.bottom ?? 9999,
            verbDrawerOpen: Boolean(verbDrawer?.open),
            overflow,
          };
        });
        assert.equal(layout.overflow, false, "Mobile Game layout must not overflow horizontally");
        assert.equal(layout.verbDrawerOpen, false, "#mobile-verb-drawer must be collapsed by default on < 768px");
        assert.ok(layout.stageBottom <= layout.vh, `Stage bottom (${layout.stageBottom}) must fit in mobile viewport (${layout.vh})`);
        assert.ok(layout.parserBottom <= layout.vh, `Parser input bottom (${layout.parserBottom}) must fit above fold (${layout.vh})`);

        await page.fill("#parser-input", "ex");
        const hasAutocomplete = await page.eval(() => {
          const opts = document.querySelectorAll(
            "#parser-autocomplete option, #parser-suggestions button, #parser-suggestions li, [data-autocomplete] button, datalist option",
          );
          return opts.length >= 1;
        });
        assert.equal(hasAutocomplete, true, "Expected vocabulary-backed autocomplete suggestions for partial input 'ex'");

        await page.fill("#parser-input", "x Departure Teletype");
        await page.click("#parser-submit-btn", { label: "submit x Departure Teletype" });
        await page.waitFor(
          () => {
            const latest = document.querySelector("#latest-response, .latest-response, [data-latest-response], #transcript");
            return Boolean(latest && /seine|teletype|evidence|airport stub/i.test(latest.textContent || ""));
          },
          { timeoutMs: 2500, label: "latest response updated for x Departure Teletype" },
        );
        const drawerStillClosed = await page.eval(() => Boolean(document.querySelector("#mobile-verb-drawer")?.open));
        assert.equal(drawerStillClosed, false, "Submitting parser command must keep SCUMM drawer collapsed");
        page.assertClean("LAUNCH-T3-09");
      });
    },
  });

  // 10. T3-10: F09 + F20
  suite.test({
    id: "LAUNCH-T3-10",
    features: [9, 20],
    tier: 3,
    title: "#lang lsl Game-Logic Helpers x Oregon Trail cash/food/health/hazard simulation parity across Racket CS and JS",
    tags: ["launch", "pairwise", "game-helpers", "oregon-trail"],
    fn: async ({ cli }) => {
      const oregonSrc = cli.readRepoFile("examples/oregon-trail.lsl");
      const actions = [
        { verb: "use", direct: "oxen-yoke" },
        { verb: "create", direct: "supply", payload: { item: "Hardtack", category: "Food", quantity: 40, cost: 10 } },
        { verb: "go", direct: "west" },
        { verb: "use", direct: "ferry-ticket" },
        { verb: "go", direct: "west" },
        { verb: "use", direct: "medicine-kit" },
      ];

      const rktOre = await cli.evalLslRacket(oregonSrc, { actions });
      assert.equal(rktOre.compileOk, true, `Oregon Trail Racket compile failed: ${JSON.stringify(rktOre.errors)}`);
      assert.equal(rktOre.reader?.ok, true, "Oregon Trail #lang lsl reader must succeed");

      let st = await cli.initWorldJs("oregon-trail");
      const initFlags = (await cli.getSceneJs(st)).flags || {};
      assert.equal(typeof initFlags.cash, "number", "Oregon Trail must track numeric cash");
      assert.equal(typeof initFlags.food, "number", "Oregon Trail must track numeric food");
      assert.equal(typeof initFlags.health, "number", "Oregon Trail must track numeric health");

      const jsResults = [];
      for (const act of actions) {
        const res = await cli.runActionJs(st, act.verb, act.direct, null, act.payload || {});
        assert.equal(res.ok, true, `Oregon Trail JS action ${act.verb} ${act.direct} failed: ${JSON.stringify(res.messages)}`);
        jsResults.push(res);
        st = res.state;
      }

      const rktLast = rktOre.actions[rktOre.actions.length - 1];
      const jsLast = jsResults[jsResults.length - 1];
      assert.equal(jsLast.scene.room.id, rktLast.scene.room.id, "Final room must match between Racket CS and JS");
      assert.equal(jsLast.scene.room.id, "chimney-rock");

      const rktFlags = rktLast.scene.flags || {};
      const jsFlags = jsLast.scene.flags || {};
      assert.equal(jsFlags.cash, rktFlags.cash, "Cash simulation must match between Racket CS and JS");
      assert.equal(jsFlags.food, rktFlags.food, "Food simulation must match between Racket CS and JS");
      assert.equal(jsFlags.health, rktFlags.health, "Health simulation must match between Racket CS and JS");
      assert.ok(jsFlags.cash < initFlags.cash, "Purchasing supplies/ferry must deduct cash");
      assert.ok(jsFlags.cash >= 0 && jsFlags.food >= 0, "Cash and food must never underflow below 0");
      assert.ok(jsFlags.health >= 0 && jsFlags.health <= 100, "Health must stay clamped within 0..100");
    },
  });

  // 11. T3-11: F10 + F22
  suite.test({
    id: "LAUNCH-T3-11",
    features: [10, 22],
    tier: 3,
    title: "Auth/CRUD/Publishing DSL Wave 2 x blog-wiki (1-tap Unlock, owner 200, non-owner 403)",
    tags: ["launch", "pairwise", "dsl-auth", "blog-wiki"],
    fn: async ({ cli }) => {
      const entry = await cli.loadJsEntry();
      const blogSrc = cli.readRepoFile("examples/blog-wiki.lsl");
      assert.match(blogSrc, /Include\s+"auth"/i, "blog-wiki.lsl must adopt Include \"auth\".");

      const st0 = await cli.initWorldJs("blog-wiki");
      const stAlice = entry.setSessionContext(st0, "u-alice", "alice", true, "user", true);
      const created = await cli.runActionJs(stAlice, "create", "post", null, {
        title: "Alice Policy Post",
        slug: "alice-policy-post",
        body: "Owned by Alice.",
        published: true,
      });
      assert.ok(created.ok && [200, 201].includes(created.status));
      const createdThing = created.scene.allThings.find((t) => t.properties?.slug === "alice-policy-post");
      assert.ok(createdThing, "Expected created Alice Policy Post");

      const stBob = entry.setSessionContext(created.state, "u-bob", "bob", true, "user", true);
      const bobDenied = await cli.runActionJs(stBob, "update", createdThing.id, null, {
        title: "Hijacked",
      });
      assert.equal(bobDenied.status, 403, `Expected 403 for non-owner bob updating Alice's post, got ${bobDenied.status}`);

      const stAliceAgain = entry.setSessionContext(created.state, "u-alice", "alice", true, "user", true);
      const aliceOk = await cli.runActionJs(stAliceAgain, "update", createdThing.id, null, {
        title: "Alice Edited Post",
      });
      assert.equal(aliceOk.status, 200, "Owner alice must be allowed to update own Post");

      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        await page.clickByMatch("#browse-content .record-card button", /read/i, { label: "Read first article" });
        await page.waitFor(() => Boolean(document.querySelector("#browse-article-reader")), {
          timeoutMs: 2500,
          label: "article reader open",
        });
        await page.clickByMatch("#browse-article-reader button", /edit inline/i, { label: "Edit Inline while guest" });
        await page.waitFor(
          () => Boolean(document.querySelector("#browse-article-reader button")),
          { timeoutMs: 2500, label: "inline edit view" },
        );
        const hasImmediateUnlock = await page.eval(() =>
          Array.from(document.querySelectorAll("#browse-article-reader button")).some((b) =>
            /unlock|author badge/i.test(b.textContent || ""),
          ),
        );
        assert.equal(hasImmediateUnlock, true, "Guest clicking Edit Inline must see immediate 1-tap Unlock without waiting for Save Revision");
        page.assertClean("LAUNCH-T3-11");
      });
    },
  });

  // 12. T3-12: F10 + F06
  suite.test({
    id: "LAUNCH-T3-12",
    features: [10, 6],
    tier: 3,
    title: "Auth/CRUD/Publishing DSL Wave 2 x bundled chirper.lsl (401 guest, 403 non-owner, 8 worlds)",
    tags: ["launch", "pairwise", "chirper", "dsl-auth"],
    fn: async ({ cli }) => {
      const entry = await cli.loadJsEntry();
      const worlds = await cli.listWorldsJs();
      assert.equal(worlds.length, 10, `Expected 10 bundled worlds, got ${worlds.length}`);
      assert.ok(worlds.some((w) => w.id === "chirper"), "chirper must be in listWorlds()");

      const st0 = await cli.initWorldJs("chirper");
      const guestDeny = await cli.runActionJs(st0, "create", "chirp", null, {
        title: "Guest Chirp",
        slug: "guest-chirp",
        message: "Should fail 401.",
        "posted-on": "2026-12-07",
      });
      assert.equal(guestDeny.status, 401, "Guest creating Chirp must return 401");

      const stBob = entry.setSessionContext(st0, "u-bob", "bob", true, "user", true);
      const bobEditPinned = await cli.runActionJs(stBob, "update", "hello-chirper", null, {
        title: "Tampered",
      });
      assert.equal(bobEditPinned.status, 403, "Non-owner bob editing Hello Chirper must return 403");

      const bobCreate = await cli.runActionJs(stBob, "create", "chirp", null, {
        title: "Bob First Chirp",
        slug: "bob-first-chirp",
        message: "Hello from Bob.",
        "posted-on": "2026-12-07",
      });
      assert.ok(bobCreate.ok && [200, 201].includes(bobCreate.status));
    },
  });

  // 13. T3-13: F05 + F16
  suite.test({
    id: "LAUNCH-T3-13",
    features: [5, 16],
    tier: 3,
    title: "Core CREATE display-name fix x tiny-linkedin single transcript row & FTS5 non-duplicate display titles",
    tags: ["launch", "pairwise", "create", "search"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=tiny-linkedin&mode=adventure" }, async (page) => {
        const countBefore = await page.eval(() => document.querySelectorAll("#transcript li").length);
        await page.eval(async () =>
          window.lslApp.runAction("create", "experience", null, {
            role: "Principal Compiler Engineer",
            company: "LSL Labs",
            years: 7,
            skills: "Racket",
          }),
        );
        await sleep(150);
        const afterCreate = await page.eval((prev) => {
          const items = Array.from(document.querySelectorAll("#transcript li"));
          const sc = window.lslApp.getScene();
          const created = sc?.allThings?.find((t) => t.properties?.role === "Principal Compiler Engineer");
          return {
            deltaRows: items.length - prev,
            createdName: created?.name || "",
          };
        }, countBefore);
        assert.equal(afterCreate.createdName, "Principal Compiler Engineer", "CREATE must preserve role display name");
        assert.equal(afterCreate.deltaRows, 1, "CREATE must append exactly 1 transcript row");

        await ensureModeActive(page, "browse");
        await page.fill("#browse-search-input", "Staff Compiler Engineer");
        await page.click("#browse-search-btn", { label: "submit search" });
        await page.waitFor(
          () => Boolean(document.querySelector(".browse-search-results .search-hit-card")),
          { timeoutMs: 2500, label: "search hit cards rendered" },
        );
        const searchDom = await page.eval(() => {
          const hitTitles = Array.from(document.querySelectorAll(".browse-search-results .record-card-title")).map((e) =>
            (e.textContent || "").trim(),
          );
          const dupHeading = document.querySelector("#browse-records-heading");
          const nonSearchCards = Array.from(
            document.querySelectorAll("#browse-records-container .record-card:not(.search-hit-card)"),
          ).length;
          return { hitTitles, hasDupHeading: Boolean(dupHeading), nonSearchCards };
        });
        assert.ok(
          searchDom.hitTitles.includes("Staff Compiler Engineer"),
          `Search hit must show 'Staff Compiler Engineer', got ${JSON.stringify(searchDom.hitTitles)}`,
        );
        assert.equal(searchDom.hitTitles.includes("Compiler Lead"), false, "Search must not show raw slug 'Compiler Lead'");
        assert.equal(searchDom.nonSearchCards, 0, "Search results view must not duplicate unfiltered directory cards beneath results");
        page.assertClean("LAUNCH-T3-13");
      });
    },
  });

  // 14. T3-14: F04 + F16
  suite.test({
    id: "LAUNCH-T3-14",
    features: [4, 16],
    tier: 3,
    title: "Native Racket Server FTS5 search parity x tiny-linkedin role display titles",
    tags: ["launch", "pairwise", "server", "fts5"],
    fn: async ({ cli }) => {
      const st = await cli.initWorldJs("tiny-linkedin");
      const jsHits = await cli.searchWorldJs(st, "Staff Compiler Engineer");
      assert.ok(jsHits.some((h) => h.title === "Staff Compiler Engineer"), "JS search must return Staff Compiler Engineer");

      const srv = await startNativeServer(cli, { worldRelPath: "examples/tiny-linkedin.lsl" });
      try {
        const res = await fetch(`${srv.baseUrl}/api/search?q=Staff+Compiler+Engineer`);
        assert.equal(res.status, 200);
        const json = await res.json();
        assert.ok(Array.isArray(json.hits) && json.hits.length >= 1, "Expected FTS5 search hits");
        assert.equal(
          json.hits[0].title,
          "Staff Compiler Engineer",
          `Native FTS5 hit title must be 'Staff Compiler Engineer' (not 'Compiler Lead'), got ${JSON.stringify(json.hits[0])}`,
        );
      } finally {
        await srv.stop();
      }
    },
  });

  // 15. T3-15: F03 + F15
  suite.test({
    id: "LAUNCH-T3-15",
    features: [3, 15],
    tier: 3,
    title: "Tier 2 BYOK Gemini TTS (POST /api/ai/tts, 404 legacy) x Tier 1 Web Speech sanitizer & sentence chunker",
    tags: ["launch", "pairwise", "tts", "edge", "speech"],
    fn: async () => {
      let sanitizedPrompt = "";
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        const speechOut = await page.eval(async () => {
          const { initSpeechControls } = await import("/speech.js");
          const spoken = [];
          const voices = [
            { name: "Generic Voice", lang: "en-US", voiceURI: "generic-1", localService: true },
            { name: "Neural Sonia (Natural)", lang: "en-GB", voiceURI: "neural-sonia", localService: false },
          ];
          const fakeSynth = {
            getVoices: () => voices,
            cancel: () => {},
            speak: (u) => {
              spoken.push({ text: u.text, voiceUri: u.voice?.voiceURI || null });
              u.onend?.();
            },
            addEventListener: () => {},
            removeEventListener: () => {},
          };
          class FakeUtterance {
            constructor(t) {
              this.text = t;
              this.lang = "en-US";
              this.rate = 1;
              this.voice = null;
            }
          }
          const slot = document.createElement("div");
          const store = new Map();
          const mockStorage = {
            getItem: (k) => (store.has(k) ? store.get(k) : null),
            setItem: (k, v) => store.set(k, String(v)),
          };
          const windowObj = Object.assign(new EventTarget(), {
            SpeechSynthesisUtterance: FakeUtterance,
            speechSynthesis: fakeSynth,
            isSecureContext: true,
          });
          initSpeechControls(
            { getScene: () => ({ room: { id: "r", name: "Room", route: "/" } }) },
            {
              doc: document,
              windowObj,
              navigatorObj: { userAgent: "Chrome" },
              storage: mockStorage,
              slotEl: slot,
            },
          );
          const voiceSelect = Array.from(slot.querySelectorAll("select")).find(
            (s) =>
              s.id !== "voice-rate-select" &&
              (/voice/i.test(s.id || s.name || s.getAttribute("aria-label") || "") ||
                Array.from(s.options).some((o) => /Sonia|Neural/i.test(o.textContent || ""))),
          );
          const hasVoiceSelect = Boolean(voiceSelect);
          slot.querySelector("#voice-tts-btn")?.click();
          const text =
            'HTTP 200: ## Heading One\n\nSee [[rulebook-lifecycle|Rulebook Lifecycle]] and {"ok": true}. ' +
            "First long sentence describes portable interactive rules across Racket and browser JS cleanly. " +
            "Second long sentence verifies Chrome speech chunking does not truncate after fifteen seconds. " +
            "Third long sentence confirms neural voice auto-ranking selects the enhanced voice.";
          windowObj.dispatchEvent(
            new CustomEvent("lsl:turn", {
              detail: {
                label: "LOOK",
                response: { ok: true, status: 200, messages: [text], diffs: [] },
              },
            }),
          );
          await new Promise((r) => setTimeout(r, 50));
          return {
            hasVoiceSelect,
            chunks: spoken.map((s) => s.text),
            voiceUris: spoken.map((s) => s.voiceUri),
          };
        });

        assert.equal(speechOut.hasVoiceSelect, true, "speech.js must render a Voice <select>");
        assert.ok(speechOut.chunks.length >= 2, `Expected sentence-boundary chunking (>= 2 utterances), got ${speechOut.chunks.length}`);
        const joined = speechOut.chunks.join(" ");
        assert.equal(/HTTP\s+200:|##|\[\[|\{"ok"/.test(joined), false, `Sanitizer leaked raw syntax: ${joined}`);
        assert.ok(joined.includes("Rulebook Lifecycle"), "Sanitizer must preserve human-readable link label");
        assert.equal(speechOut.voiceUris[0], "neural-sonia", "Auto-ranker must prefer neural voice");
        sanitizedPrompt = joined;
      });

      const h = edge.createEdgeHarness();
      try {
        const reg = await h.registerPasskeyUser({ handle: "ada_tts", displayName: "Ada" });
        const vGrant = await h.performStepUp({ cookie: reg.cookie, authenticator: reg.authenticator, scope: "vault_write" });
        await h.requestJson("/api/vault/keys/gemini", {
          method: "PUT",
          cookie: vGrant.combinedCookie,
          headers: vGrant.grantHeaders,
          body: { apiKey: TEST_GEMINI_KEY },
        });

        await edge.withMockedFetch(
          async (req) => {
            assert.equal(req.hostname, "generativelanguage.googleapis.com");
            assert.equal(req.headers["x-goog-api-key"], TEST_GEMINI_KEY);
            return {
              status: 200,
              json: {
                candidates: [
                  {
                    content: {
                      parts: [{ inlineData: { mimeType: "audio/mp3", data: Buffer.from("ID3-MOCK-MP3").toString("base64") } }],
                    },
                  },
                ],
              },
            };
          },
          async (ctrl) => {
            const ttsRes = await h.requestRaw("/api/ai/tts", {
              method: "POST",
              cookie: reg.cookie,
              reqOrigin: h.origin,
              body: { text: sanitizedPrompt, voice: "Kore" },
            });
            assert.equal(ttsRes.status, 200, `Expected POST /api/ai/tts 200, got ${ttsRes.status}: ${ttsRes.text}`);
            ctrl.assertNoSecretsLeaked([TEST_GEMINI_KEY]);

            const legacyRes = await h.requestJson("/api/ai/generate-audio", {
              method: "POST",
              cookie: reg.cookie,
              reqOrigin: h.origin,
              body: { text: "legacy check" },
            });
            assert.equal(legacyRes.status, 404, "Legacy POST /api/ai/generate-audio must remain 404");
          },
        );
      } finally {
        h.close();
      }
    },
  });

  // 16. T3-16: F04 + F15
  suite.test({
    id: "LAUNCH-T3-16",
    features: [4, 15],
    tier: 3,
    title: "Tier 3 Local Server TTS (POST /api/tts across edge-tts/piper/say) x sanitized voice prose",
    tags: ["launch", "pairwise", "server", "tts"],
    fn: async ({ cli }) => {
      const shims = {
        "edge-tts": `#!/bin/sh
out=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --write-media) out="$2"; shift 2;;
    *) shift;;
  esac
done
if [ -n "$out" ]; then
  printf "ID3MOCKEDGE" > "$out"
else
  printf "ID3MOCKEDGE"
fi
`,
        piper: `#!/bin/sh
out=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --output_file|-f) out="$2"; shift 2;;
    *) shift;;
  esac
done
cat >/dev/null
if [ -n "$out" ]; then
  printf "RIFFMOCKPIPER" > "$out"
else
  printf "RIFFMOCKPIPER"
fi
`,
        say: `#!/bin/sh
out=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2;;
    *) shift;;
  esac
done
if [ -n "$out" ]; then
  printf "FORM_MOCK_SAY" > "$out"
else
  printf "FORM_MOCK_SAY"
fi
`,
      };

      const srv = await startNativeServer(cli, {
        worldRelPath: "examples/leftys-crud-bar.lsl",
        binShims: shims,
      });
      try {
        for (const payload of [
          { text: "Welcome to Lefty's Bar.", backend: "edge-tts", voice: "en-GB-SoniaNeural" },
          { text: "Welcome to Lefty's Bar.", backend: "piper" },
          { text: "Welcome to Lefty's Bar.", backend: "say" },
        ]) {
          const res = await fetch(`${srv.baseUrl}/api/tts`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(payload),
          });
          assert.equal(
            res.status,
            200,
            `Expected POST /api/tts (${payload.backend}) to return 200, got ${res.status}`,
          );
          const bytes = new Uint8Array(await res.arrayBuffer());
          assert.ok(bytes.byteLength > 0, `Expected non-empty TTS audio/response for ${payload.backend}`);
        }
      } finally {
        await srv.stop();
      }
    },
  });

  // 17. T3-17: F15 + F13
  suite.test({
    id: "LAUNCH-T3-17",
    features: [15, 13],
    tier: 3,
    title: "Published Edge SSR /u/:handle/:slug Play in Game links x pub-audio.js voice selection & chunking",
    tags: ["launch", "pairwise", "ssr", "speech"],
    fn: async ({ cli }) => {
      const h = edge.createEdgeHarness();
      try {
        const reg = await h.registerPasskeyUser({ handle: "ada_pubtts", displayName: "Ada" });
        await h.createPublishedSite({
          cookie: reg.cookie,
          slug: "pub-tts-wiki",
          worldTemplate: "blog-wiki",
          lslSource: cli.readRepoFile("examples/blog-wiki.lsl"),
          published: true,
        });

        const ssrRes = await h.requestText("/u/ada_pubtts/pub-tts-wiki", { headers: { accept: "text/html" } });
        assert.equal(ssrRes.status, 200);
        assert.ok(ssrRes.text.includes("Play in Game"), "Published SSR page must read 'Play in Game'");
        assert.equal(ssrRes.text.includes("Play in Adventure"), false, "Legacy 'Play in Adventure' must be removed");

        await edge.withSsrBrowserPage(h, { width: 1280, height: 800 }, async (page) => {
          await page.goto("/u/ada_pubtts/pub-tts-wiki");
          const ssrChecks = await page.evaluate(() => {
            const gameLink = document.querySelector("a[href*='mode=adventure']");
            const voiceSelect = document.querySelector("#pub-voice-select, select[id*='voice' i]");
            const audioScript = Array.from(document.querySelectorAll("script")).map((s) => s.getAttribute("src") || "");
            return {
              gameLabel: (gameLink?.textContent || "").trim(),
              gameHref: gameLink?.getAttribute("href") || "",
              hasVoiceSelect: Boolean(voiceSelect),
              audioScript,
            };
          });
          assert.equal(ssrChecks.gameLabel, "Play in Game");
          assert.ok(ssrChecks.gameHref.includes("mode=adventure"));
          assert.equal(ssrChecks.hasVoiceSelect, true, "Published SSR audio bar must render a Voice <select>");
          assert.equal(page.pageErrors.length, 0);
        });
      } finally {
        h.close();
      }
    },
  });

  // 18. T3-18: F16 + F20
  suite.test({
    id: "LAUNCH-T3-18",
    features: [16, 20],
    tier: 3,
    title: "Oregon Trail Map non-overlapping spoiler-free cards x Kansas River non-overlapping Go west/east hotspots",
    tags: ["launch", "pairwise", "oregon-trail", "hotspots", "map"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=oregon-trail&mode=adventure" }, async (page) => {
        await page.click("#header-overflow-btn", { label: "open utility dialog" });
        await page.waitFor(() => Boolean(document.querySelector("#utility-dialog[open]")), { timeoutMs: 2500 });
        await page.click("#open-map-btn", { label: "open Trail Map" });
        await page.waitFor(() => Boolean(document.querySelector("#map-dialog[open]")), { timeoutMs: 2500 });

        const mapAudit = await page.eval(() => {
          const cards = Array.from(
            document.querySelectorAll("#map-dialog-body .map-room-card, #map-dialog-body .map-node, #map-dialog-body article"),
          ).map((el) => {
            const r = el.getBoundingClientRect();
            return {
              text: el.textContent || "",
              rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
            };
          });
          const rawText = document.querySelector("#map-dialog-body")?.textContent || "";
          return { cards, rawText };
        });
        assert.ok(mapAudit.cards.length >= 2, "Expected rendered route cards inside Trail Map");
        for (let i = 0; i < mapAudit.cards.length; i += 1) {
          for (let j = i + 1; j < mapAudit.cards.length; j += 1) {
            assert.equal(
              rectsOverlap(mapAudit.cards[i].rect, mapAudit.cards[j].rect),
              false,
              `Trail Map cards ${i} and ${j} overlap horizontally/vertically`,
            );
          }
        }
        assert.equal(
          /640-acre Donation Land Claim|Dysentery strikes near Chimney Rock/i.test(mapAudit.rawText),
          false,
          "Locked future stops in Trail Map must mask spoilers",
        );

        await page.click("#map-close-btn", { label: "close Trail Map" });
        if (await page.eval(() => Boolean(document.querySelector("#utility-dialog[open]")))) {
          await page.click("#utility-close-btn", { label: "close utility dialog" });
        }

        await page.eval(async () => {
          await window.lslApp.runCommand("use Oxen Yoke");
          await window.lslApp.runCommand("w");
        });
        await page.waitFor(
          () => window.lslApp?.getScene?.()?.room?.id === "kansas-river-crossing",
          { timeoutMs: 2500, label: "arrived at kansas-river-crossing" },
        );

        const exitRects = await page.eval(() => {
          const btns = Array.from(document.querySelectorAll("#hotspot-layer .hotspot-btn"));
          const west = btns.find((b) => /west/i.test(b.textContent || b.getAttribute("aria-label") || ""));
          const east = btns.find((b) => /east/i.test(b.textContent || b.getAttribute("aria-label") || ""));
          const toRect = (el) => {
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
          };
          return { west: toRect(west), east: toRect(east) };
        });
        assert.ok(exitRects.west && exitRects.east, "Expected both Go west and Go east hotspots in Kansas River Crossing");
        assert.equal(rectsOverlap(exitRects.west, exitRects.east), false, "Go west and Go east hotspots must not overlap");
        page.assertClean("LAUNCH-T3-18");
      });
    },
  });

  // 19. T3-19: F16 + F21
  suite.test({
    id: "LAUNCH-T3-19",
    features: [16, 21],
    tier: 3,
    title: "Larry Status HUD, non-overlapping Cairo Go north hotspot & Arrest Memo distinct sprite + closed:false",
    tags: ["launch", "pairwise", "larry", "hud", "sprite"],
    fn: async ({ cli }) => {
      const st0 = await cli.initWorldJs("where-is-larry");
      const sc0 = await cli.getSceneJs(st0);
      const arrestMemo = sc0.allThings.find((t) => t.id === "arrest-memo");
      assert.ok(arrestMemo, "Expected arrest-memo in where-is-larry");
      assert.equal(arrestMemo.properties?.closed, false, "Arrest Memo must start with closed: false");

      const cairoRoom = (await cli.getBlueprintJs(st0)).routes.find((r) => r.id === "cairo-bazaar");
      assert.ok(cairoRoom?.exitHotspots?.north, "Expected north exit hotspot in Cairo Bazaar");

      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=where-is-larry&mode=adventure" }, async (page) => {
        const hudVisible = await page.eval(() => {
          const hud = document.querySelector("#game-status-hud, #adventure-status-hud, .game-status-hud");
          return hud && /clue|sighting/i.test(hud.textContent || "");
        });
        assert.equal(hudVisible, true, "Status shows HUD (Clue / Sighting) must render visibly in Game mode");

        await page.eval(async () => {
          await window.lslApp.runCommand("e");
          await window.lslApp.runCommand("x Bistro Receipt");
          await window.lslApp.runCommand("e");
          await window.lslApp.runCommand("x Shinkansen Stub");
          await window.lslApp.runCommand("s");
        });
        await page.waitFor(
          () => window.lslApp?.getScene?.()?.room?.id === "cairo-bazaar",
          { timeoutMs: 3000, label: "arrived at cairo-bazaar" },
        );

        const cairoOverlap = await page.eval(() => {
          const toRect = (el) => {
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
          };
          const headingEl = document.querySelector("#stage-heading");
          const roomTitleEl = document.querySelector(".stage-title, .room-title");
          const btns = Array.from(document.querySelectorAll("#hotspot-layer .hotspot-btn"));
          const northBtn = btns.find((b) => /north/i.test(b.textContent || b.getAttribute("aria-label") || ""));
          const otherBtns = btns
            .filter((b) => b !== northBtn)
            .map((b) => ({
              label: (b.textContent || b.getAttribute("aria-label") || "").trim(),
              rect: toRect(b),
            }));
          return {
            heading: toRect(headingEl),
            roomTitle: toRect(roomTitleEl),
            north: toRect(northBtn),
            otherBtns,
          };
        });
        assert.ok(cairoOverlap.heading && cairoOverlap.north, "Expected #stage-heading and Go north hotspot in Cairo Bazaar");
        assert.equal(
          rectsOverlap(cairoOverlap.heading, cairoOverlap.north),
          false,
          "Cairo Go north hotspot must not overlap #stage-heading",
        );
        if (cairoOverlap.roomTitle) {
          assert.equal(
            rectsOverlap(cairoOverlap.roomTitle, cairoOverlap.north),
            false,
            "Cairo Go north hotspot must not overlap room title",
          );
        }
        for (const other of cairoOverlap.otherBtns) {
          assert.equal(
            rectsOverlap(other.rect, cairoOverlap.north),
            false,
            `Cairo Go north hotspot must not overlap hotspot '${other.label}'`,
          );
        }

        await page.eval(async () => {
          await window.lslApp.runCommand("use Interpol Warrant");
          const bp = window.lslApp.getBlueprint();
          const osloRoute = (bp?.routes || []).find((r) => r.id === "oslo-fjord-lounge");
          if (osloRoute) {
            await window.lslApp.travelTo("oslo-fjord-lounge");
          }
        });
        const memoSpriteCheck = await page.eval(async () => {
          const sc = window.lslApp?.getScene?.();
          const allThings = sc?.allThings || [];
          const memo = allThings.find((t) => t.id === "arrest-memo" || /arrest memo/i.test(t.name || ""));
          const larry = allThings.find((t) => t.id === "leisure-suit-larry" || /leisure suit larry/i.test(t.name || ""));
          const btns = Array.from(document.querySelectorAll("#hotspot-layer .hotspot-btn"));
          const memoBtn = btns.find((b) => /arrest memo/i.test(b.textContent || b.getAttribute("aria-label") || ""));
          const resp = await fetch("./assets/manifest.json");
          const manifest = resp.ok ? await resp.json() : null;
          const memoSprite = typeof memo?.sprite === "string" ? memo.sprite.trim() : "";
          const larrySprite = typeof larry?.sprite === "string" ? larry.sprite.trim() : "";
          return {
            memoFound: Boolean(memoBtn),
            memoSprite,
            larrySprite,
            manifestOk: Boolean(resp.ok && manifest),
            manifestHasMemoSprite: Boolean(memoSprite && manifest?.sprites?.[memoSprite]),
          };
        });
        assert.equal(memoSpriteCheck.memoFound, true, "Arrest Memo hotspot must render in Oslo Fjord Lounge");
        assert.ok(
          memoSpriteCheck.memoSprite.length > 0,
          "Arrest Memo must define a non-empty sprite property in scene.allThings",
        );
        assert.notEqual(
          memoSpriteCheck.memoSprite,
          memoSpriteCheck.larrySprite,
          `Arrest Memo sprite '${memoSpriteCheck.memoSprite}' must differ from Leisure Suit Larry sprite '${memoSpriteCheck.larrySprite}'`,
        );
        assert.notEqual(
          memoSpriteCheck.memoSprite,
          "larry",
          "Arrest Memo must not use the default 'larry' sprite",
        );
        assert.equal(memoSpriteCheck.manifestOk, true, "Expected ./assets/manifest.json to load");
        assert.equal(
          memoSpriteCheck.manifestHasMemoSprite,
          true,
          `Arrest Memo sprite '${memoSpriteCheck.memoSprite}' must exist in manifest.sprites`,
        );
        page.assertClean("LAUNCH-T3-19");
      });
    },
  });

  // 20. T3-20: F16 + F22
  suite.test({
    id: "LAUNCH-T3-20",
    features: [16, 22],
    tier: 3,
    title: "tiny-linkedin #header-overflow-btn + + New Contact defaults to /rolodex with Description & View/Edit",
    tags: ["launch", "pairwise", "tiny-linkedin", "playtest"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=tiny-linkedin&mode=browse" }, async (page) => {
        await page.click("#header-overflow-btn", { label: "#header-overflow-btn in tiny-linkedin" });
        await page.waitFor(() => Boolean(document.querySelector("#utility-dialog[open]")), {
          timeoutMs: 2500,
          label: "#utility-dialog opened in tiny-linkedin",
        });
        await page.click("#utility-close-btn", { label: "close #utility-dialog" });

        await page.click("#browse-new-record-btn", { label: "+ New Contact" });
        await page.waitFor(
          () => Boolean(document.querySelector("#compose-dialog[open] form")),
          { timeoutMs: 2500, label: "compose dialog opened" },
        );

        const formAudit = await page.eval(() => {
          const dlg = document.querySelector("#compose-dialog[open]");
          const routeSel = dlg?.querySelector("select[name='roomId'], select[id*='room'], select[name='route']");
          const descField = dlg?.querySelector("textarea[name='description'], input[name='description'], [id*='description']");
          const labels = Array.from(dlg?.querySelectorAll("label") || []).map((l) => (l.textContent || "").trim());
          return {
            routeVal: routeSel?.value || "",
            hasDesc: Boolean(descField),
            rawTypeLabels: labels.filter((l) => /\((?:text|markdown|boolean|slug|number)\)/i.test(l)),
          };
        });
        assert.ok(
          /rolodex/i.test(formAudit.routeVal),
          `+ New Contact must default Route to /rolodex (contact-rolodex), got '${formAudit.routeVal}'`,
        );
        assert.equal(formAudit.hasDesc, true, "+ New Contact must include a Description field");
        assert.deepEqual(formAudit.rawTypeLabels, [], "Compose labels must not expose raw schema '(text)' suffixes");

        await page.eval(() => {
          const dlg = document.querySelector("#compose-dialog[open]");
          const setVal = (sel, v) => {
            const el = dlg.querySelector(sel);
            if (!el) return;
            el.value = v;
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
          };
          setVal("input[name='name'], input[id*='name']", "Ada Contact");
          setVal("input[name='headline'], input[id*='headline']", "DSL Architect");
          setVal("textarea[name='description'], input[name='description'], [id*='description']", "Builds portable specs.");
          dlg.querySelector("button[type='submit'], button.primary-btn")?.click();
        });

        await page.waitFor(
          () => (document.querySelector("#browse-content")?.textContent || "").includes("Ada Contact"),
          { timeoutMs: 2500, label: "Ada Contact card rendered" },
        );
        const cardActions = await page.eval(() => {
          const card = Array.from(document.querySelectorAll("#browse-content .record-card")).find((c) =>
            (c.textContent || "").includes("Ada Contact"),
          );
          const btns = Array.from(card?.querySelectorAll("button") || []).map((b) => (b.textContent || "").trim());
          return { btns, text: card?.textContent || "" };
        });
        assert.ok(cardActions.btns.some((b) => /view/i.test(b)), `Contact card missing View button: ${JSON.stringify(cardActions.btns)}`);
        assert.ok(cardActions.btns.some((b) => /edit/i.test(b)), `Contact card missing Edit button: ${JSON.stringify(cardActions.btns)}`);
        assert.ok(cardActions.text.includes("Builds portable specs."), "Contact card must display saved Description");
        page.assertClean("LAUNCH-T3-20");
      });
    },
  });

  // 21. T3-21: F13 + F17
  suite.test({
    id: "LAUNCH-T3-21",
    features: [13, 17],
    tier: 3,
    title: "Mode Rename (Web/Game/Build, Open in Web/Game) x Mobile < 768px Game Viewport",
    tags: ["launch", "pairwise", "modes", "mobile"],
    fn: async () => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar" }, async (page) => {
        const tabs = await page.eval(() => ({
          web: (document.querySelector("#mode-browse-btn")?.textContent || "").trim(),
          game: (document.querySelector("#mode-adventure-btn")?.textContent || "").trim(),
          build: (document.querySelector("#mode-wizard-btn")?.textContent || "").trim(),
          lens: (document.querySelector("#stage-open-browse-btn")?.textContent || "").trim(),
        }));
        assert.equal(tabs.web, "Web");
        assert.equal(tabs.game, "Game");
        assert.equal(tabs.build, "Build");
        assert.equal(tabs.lens, "Open in Web");

        const foldCheck = await page.eval(() => {
          const stage = document.querySelector("#stage-frame")?.getBoundingClientRect();
          const prompt = document.querySelector("#parser-input")?.getBoundingClientRect();
          return {
            vh: window.innerHeight,
            stageBottom: stage?.bottom ?? 9999,
            promptBottom: prompt?.bottom ?? 9999,
            overflow: document.documentElement.scrollWidth > window.innerWidth,
          };
        });
        assert.equal(foldCheck.overflow, false);
        assert.ok(foldCheck.stageBottom <= foldCheck.vh);
        assert.ok(foldCheck.promptBottom <= foldCheck.vh);

        await page.tap("#mode-browse-btn", { label: "tap Web tab" });
        await page.waitFor(() => window.lslApp?.getMode?.() === "browse", { timeoutMs: 2500 });
        const returnLabel = await page.text("#browse-switch-adventure-btn", "#browse-switch-adventure-btn");
        assert.match(returnLabel, /^(Return to Game|Open in Game)$/i);
        page.assertClean("LAUNCH-T3-21");
      });
    },
  });

  // 22. T3-22: F14 + F16
  suite.test({
    id: "LAUNCH-T3-22",
    features: [14, 16],
    tier: 3,
    title: "Global Light/Dark Theme x #auth-dialog input[type=email] 44px height & contrast",
    tags: ["launch", "pairwise", "theme", "auth-css"],
    fn: async () => {
      await withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar" }, async (page) => {
        for (const theme of ["light", "dark"]) {
          await setGlobalTheme(page, theme);
          await page.click("#header-overflow-btn", { label: "open utility dialog" });
          await page.waitFor(() => Boolean(document.querySelector("#utility-dialog[open]")), { timeoutMs: 2500 });
          await page.clickByMatch("#auth-slot button", /sign in|passkey|account/i, { label: "open auth dialog" });
          await page.waitFor(() => Boolean(document.querySelector("#auth-dialog[open]")), { timeoutMs: 2500 });

          const emailMetrics = await page.eval(() => {
            const recDet = document.querySelector("#auth-recovery-section");
            if (recDet) recDet.open = true;
            const e1 = document.querySelector("#auth-email");
            const e2 = document.querySelector("#auth-recovery-email");
            const r1 = e1?.getBoundingClientRect();
            const r2 = e2?.getBoundingClientRect();
            const s1 = e1 ? getComputedStyle(e1) : null;
            return {
              h1: r1?.height || 0,
              h2: r2?.height || 0,
              bg1: s1?.backgroundColor || "",
              fg1: s1?.color || "",
            };
          });
          assert.ok(emailMetrics.h1 >= 44, `${theme} mode: #auth-email height ${emailMetrics.h1}px < 44px`);
          assert.ok(emailMetrics.h2 >= 44, `${theme} mode: #auth-recovery-email height ${emailMetrics.h2}px < 44px`);
          const bgLum = parseRgbLuminance(emailMetrics.bg1);
          const fgLum = parseRgbLuminance(emailMetrics.fg1);
          assert.ok(bgLum !== null && fgLum !== null && Math.abs(bgLum - fgLum) > 0.25, `${theme} mode #auth-email contrast too low`);

          await page.click("#auth-close-btn", { label: "close auth dialog" });
          if (await page.eval(() => Boolean(document.querySelector("#utility-dialog[open]")))) {
            await page.click("#utility-close-btn", { label: "close utility dialog" });
          }
        }
        page.assertClean("LAUNCH-T3-22");
      });
    },
  });

  // 23. T3-23: F11 + F07
  suite.test({
    id: "LAUNCH-T3-23",
    features: [11, 7],
    tier: 3,
    title: "Two-Pass Semantic Highlighter x Teleportation DSL tags teleport/world/at & target strings losslessly",
    tags: ["launch", "pairwise", "highlighter", "teleport"],
    fn: async ({ cli }) => {
      const entry = await cli.loadJsEntry();
      assert.equal(typeof entry.tokenizeLsl, "function");
      const tokens = entry.tokenizeLsl(TELEPORT_DSL_LSL);
      assert.equal(tokens.map((t) => t.text).join(""), TELEPORT_DSL_LSL);

      const nonWs = tokens.filter((t) => t.type !== "whitespace");
      const findTok = (text) => nonWs.find((t) => t.text === text);
      assert.equal(findTok("teleport")?.type, "control", "teleport must be tokenized as control");
      assert.equal(findTok("world")?.type, "control", "world in teleport clause must be tokenized as control");
      assert.equal(findTok("at")?.type, "control", "at in teleport clause must be tokenized as control");
      assert.equal(findTok('"blog-wiki"')?.type, "string");
      assert.equal(findTok('"/wiki"')?.type, "string");
      assert.equal(findTok("Portal")?.type, "subject");

      const comp = await cli.compileLslJs(TELEPORT_DSL_LSL);
      assert.equal(comp.ok, true);
      const st = await cli.initCustomWorldJs(TELEPORT_DSL_LSL, "tp-token");
      const res = await cli.runActionJs(st, "use", "portal");
      assert.ok((res.diffs || []).some((d) => d.type === "teleport" && d.worldId === "blog-wiki" && d.roomRoute === "/wiki"));
    },
  });

  // 24. T3-24: F12 + F10
  suite.test({
    id: "LAUNCH-T3-24",
    features: [12, 10],
    tier: 3,
    title: "Deterministic Formatter (JS & artisan format) x Auth/CRUD/Publishing DSL Wave 2 roundtrip compilation",
    tags: ["launch", "pairwise", "formatter", "dsl-auth"],
    fn: async ({ cli }) => {
      const entry = await cli.loadJsEntry();
      assert.equal(typeof entry.formatLsl, "function");
      const formatted = entry.formatLsl(AUTH_DSL_FORMAT_LSL);
      assert.equal(formatted?.ok, true);
      const formattedTwice = entry.formatLsl(formatted.text);
      assert.equal(formattedTwice.text, formatted.text);

      const artFmt = await cli.runArtisanOnSource(AUTH_DSL_FORMAT_LSL, ["format"]);
      assert.equal(artFmt.status, 0, `artisan format failed:\n${artFmt.stderr}`);
      assert.equal(artFmt.stdout.trimEnd(), formatted.text.trimEnd(), "artisan format stdout must match formatLsl");

      const compJs = await cli.compileLslJs(formatted.text);
      assert.equal(compJs.ok, true, "Formatted Wave 2 Auth DSL must compile in JS");
      const rkt = await cli.evalLslRacket(formatted.text);
      assert.equal(rkt.compileOk, true, "Formatted Wave 2 Auth DSL must compile in native Racket");

      const st0 = await cli.initCustomWorldJs(formatted.text, "fmt-auth-dsl");
      const guestDeny = await cli.runActionJs(st0, "create", "post", null, { title: "X", slug: "x", body: "Y", published: true });
      assert.equal(guestDeny.status, 401);
    },
  });

  // 25. T3-25: F07 + F17
  suite.test({
    id: "LAUNCH-T3-25",
    features: [7, 17],
    tier: 3,
    title: "Teleportation IR x Mobile < 768px Game Layout preserves above-the-fold stage & prompt after world switch",
    tags: ["launch", "pairwise", "teleport", "mobile"],
    fn: async () => {
      await withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar&mode=adventure" }, async (page) => {
        await page.eval(async () => {
          await window.lslApp.runAction("use", "id-card");
          await window.lslApp.runCommand("go west");
        });
        const drink = await findTeleportDrink(page, "oregon-trail");
        assert.ok(drink, "Expected Oregon Trail drink in leftys-bar");

        await page.fill("#parser-input", `use ${drink.name}`);
        await page.click("#parser-submit-btn", { label: "submit teleport drink on mobile" });

        await page.waitFor(
          () => window.lslApp?.getWorldId?.() === "oregon-trail",
          { timeoutMs: 4000, label: "mobile teleport to oregon-trail" },
        );

        const mobileCheck = await page.eval(() => {
          const stage = document.querySelector("#stage-frame")?.getBoundingClientRect();
          const prompt = document.querySelector("#parser-input")?.getBoundingClientRect();
          return {
            vh: window.innerHeight,
            stageBottom: stage?.bottom ?? 9999,
            promptBottom: prompt?.bottom ?? 9999,
            overflow: document.documentElement.scrollWidth > window.innerWidth,
          };
        });
        assert.equal(mobileCheck.overflow, false, "Mobile viewport must not overflow after teleport");
        assert.ok(mobileCheck.stageBottom <= mobileCheck.vh);
        assert.ok(mobileCheck.promptBottom <= mobileCheck.vh);
        await assertCleanTranscript(page, "LAUNCH-T3-25");
        page.assertClean("LAUNCH-T3-25");
      });
    },
  });

  // 26. T3-26: F02 + F16
  suite.test({
    id: "LAUNCH-T3-26",
    features: [2, 16],
    tier: 3,
    title: "Live Email Auth UI (super_admin e12e registration + /api/admin/*) x 44px #auth-email height",
    tags: ["launch", "pairwise", "email-auth", "admin", "auth-css"],
    fn: async () => {
      const h = edge.createEdgeHarness({
        extraEnv: {
          SUPER_ADMIN_HANDLES: "e12e",
          EMAIL_PROVIDER: "console",
          ALLOW_CONSOLE_EMAIL: "true",
          EMAIL_VERIFICATION_REQUIRED: "true",
        },
      });
      try {
        const me = await h.requestJson("/api/auth/me");
        assert.equal(me.status, 200);
        assert.equal(me.json?.emailProviderConfigured, true);

        const emailStart = await h.requestJson("/api/auth/email/register/start", {
          method: "POST",
          reqOrigin: h.origin,
          body: { handle: "e12e", email: "e12e@example.com" },
        });
        assert.equal(emailStart.status, 200, `email/register/start failed: ${emailStart.text}`);
        assert.ok(emailStart.json?.devCode, "Expected devCode in local harness email start");

        const emailVerify = await h.requestJson("/api/auth/email/register/verify", {
          method: "POST",
          reqOrigin: h.origin,
          body: { handle: "e12e", email: "e12e@example.com", code: emailStart.json.devCode },
        });
        assert.equal(emailVerify.status, 200);
        const evToken = emailVerify.json?.emailVerificationToken;
        assert.ok(evToken && evToken.startsWith("ev1."));

        const auth = edge.createVirtualAuthenticator();
        const optRes = await h.requestJson("/api/auth/register/options", {
          method: "POST",
          reqOrigin: h.origin,
          body: { handle: "e12e", displayName: "e12e", emailVerificationToken: evToken },
        });
        assert.equal(optRes.status, 200);
        const regResp = auth.createRegistrationResponse(optRes.json.options, { origin: h.origin, rpId: h.rpId });
        const verRes = await h.requestJson("/api/auth/register/verify", {
          method: "POST",
          reqOrigin: h.origin,
          body: { challengeId: optRes.json.challengeId, response: regResp },
        });
        assert.equal(verRes.status, 200);
        assert.equal(verRes.json?.user?.role, "super_admin");
        assert.equal(verRes.json?.user?.emailVerified, true);
        assert.equal((verRes.json?.recoveryCodes || []).length, 8);

        for (const adminPath of ["/api/admin/overview", "/api/admin/users", "/api/admin/sites"]) {
          const adminRes = await h.requestJson(adminPath, { cookie: verRes.cookieHeader });
          assert.equal(adminRes.status, 200, `super_admin ${adminPath} must return 200`);
        }

        await edge.withSsrBrowserPage(h, { width: 390, height: 844 }, async (page) => {
          await page.goto("/");
          await page.evaluate(() => {
            document.querySelector("#header-overflow-btn")?.click();
            const authBtn = Array.from(document.querySelectorAll("#auth-slot button")).find((b) =>
              /sign in|passkey|account/i.test(b.textContent || ""),
            );
            authBtn?.click();
          });
          await page.waitFor(() => Boolean(document.querySelector("#auth-dialog[open]")), {
            timeoutMs: 2500,
            label: "#auth-dialog open on mobile SSR",
          });
          const mobileHeight = await page.evaluate(() => document.querySelector("#auth-email")?.getBoundingClientRect().height || 0);
          assert.ok(mobileHeight >= 44, `Mobile #auth-email height ${mobileHeight}px < 44px`);

          await page.setViewport(1280, 800);
          const desktopHeight = await page.evaluate(() => document.querySelector("#auth-email")?.getBoundingClientRect().height || 0);
          assert.ok(desktopHeight >= 44, `Desktop #auth-email height ${desktopHeight}px < 44px`);
          assert.deepEqual(page.pageErrors, []);
        });
      } finally {
        h.close();
      }
    },
  });
}
