import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import * as browser from "../lib/browser-harness.mjs";
import * as edge from "../lib/edge-harness.mjs";

const STUDIO_WORKLOAD_LSL = `#lang lsl

title   is   "Tiny LinkedIn Studio Clone" .
subtitle   is   "Contacts, WebPages & CV Directory" .
default mode   is   "browse" .
default scope   is   "all" .

include   "auth" .

a Contact is a kind of person .
a Contact has a text called name and a text called headline .

a Post is a kind of content .
a Post is publishable and versioned .
a Post has a text called title and a markdown called body .

Networking Lobby is a room at "/lobby" .
the description of Networking Lobby is "Atrium hub with [title of target] plaque." .
The exit north of Networking Lobby is at 42, 14 size 16 by 20.

CV Studio is a room at "/cv" .
CV Studio is north of Networking Lobby .
the description of CV Studio is "Portfolio studio." .
The exit south of CV Studio is at 42, 82 size 16 by 14.

Grace is a Contact in Networking Lobby with name "Grace" and headline "Compiler Pioneer" .

the player starts in Networking Lobby .

allow anyone to read Post .
allow users to create Post .
allow owners and admins to update and delete Post .
`;

const CLI_ROUNDTRIP_LSL = `#lang lsl

title   is   "CLI Roundtrip Gazette" .
default mode   is   "browse" .

include   "auth" .

a Post is a kind of content .
a Post is publishable and versioned .
a Post has a text called title and a markdown called body and a boolean called published .

Desk is a room at "/desk" .
the description of Desk is "Editorial desk." .

HubPortal is a thing in Desk .
LeadNote is a Post in Desk with title "Lead Note" and slug "lead-note" and body "Hello." and published true .

the player starts in Desk .

to publish (item): set published of target to true and say "Published." .

allow anyone to read Post .
allow users to create Post .
allow owners and admins to update and delete Post .
instead of using HubPortal: teleport to world "blog-wiki" at "/wiki" .
`;

const TEST_GEMINI_KEY = "lsl-test-gemini-workload-00000000001234";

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

async function startNativeServer(cli, { worldRelPath, extraArgs = [], binShims = null } = {}) {
  const racketExe = cli.findRacketExe();
  const port = await probeFreePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lsl-e2e-t4srv-"));
  const dbPath = path.join(tmpDir, "world.sqlite");
  const serverMain = path.join(cli.REPO_ROOT, "adapters", "server", "main.rkt");
  const worldAbs = worldRelPath ? path.join(cli.REPO_ROOT, worldRelPath) : null;

  const childEnv = { ...process.env };
  if (binShims && typeof binShims === "object") {
    const binDir = path.join(tmpDir, "bin");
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
          `Native server exited early (code=${proc.exitCode}, signal=${proc.signalCode}).\nstdout:\n${stdoutBuf}\nstderr:\n${stderrBuf}`,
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
    return { baseUrl, port, tmpDir, stop };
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
      return true;
    },
    { args: [targetMode], timeoutMs: 3500, label: `mode=${targetMode}` },
  );
}

async function setGlobalTheme(page, themeValue) {
  await page.click("#header-overflow-btn", { label: "open utility dialog" });
  await page.waitFor(() => Boolean(document.querySelector("#utility-dialog[open]")), { timeoutMs: 2500 });
  const res = await page.eval((val) => {
    const dlg = document.querySelector("#utility-dialog");
    const selects = Array.from(dlg?.querySelectorAll("select") || []);
    const themeSel =
      dlg?.querySelector("#theme-select, select[name='theme']") ||
      selects.find((s) => {
        const lbl = dlg.querySelector(`label[for='${s.id}']`)?.textContent || "";
        const opts = Array.from(s.options).map((o) => `${o.value} ${o.textContent}`.toLowerCase());
        return /theme/i.test(lbl) || (opts.some((t) => /\blight\b/.test(t)) && opts.some((t) => /\bdark\b/.test(t)));
      });
    if (!themeSel) return { ok: false, reason: "theme select missing" };
    const opt = Array.from(themeSel.options).find(
      (o) => o.value.toLowerCase() === val.toLowerCase() || o.textContent.toLowerCase().includes(val.toLowerCase()),
    );
    if (!opt) return { ok: false, reason: `option '${val}' missing` };
    themeSel.value = opt.value;
    themeSel.dispatchEvent(new Event("input", { bubbles: true }));
    themeSel.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true, value: themeSel.value };
  }, themeValue);
  assert.equal(res?.ok, true, `Theme selector missing or missing option '${themeValue}': ${res?.reason}`);
  await page.click("#utility-close-btn", { label: "close utility dialog" });
  await page.waitFor(() => !document.querySelector("#utility-dialog[open]"), { timeoutMs: 2500 });
  await sleep(80);
}

async function assertCleanTranscript(page, label) {
  const txt = await page.text("#transcript", "#transcript");
  assert.equal(
    /\{"type"\s*:|\\"type\\":/.test(txt),
    false,
    `${label}: raw JSON diff leaked into #transcript`,
  );
}

async function findTeleportDrink(page, targetWorldId) {
  return page.eval((wid) => {
    const sc = window.lslApp?.getScene?.();
    const bp = window.lslApp?.getBlueprint?.();
    const candidates = new Set();
    for (const rule of bp?.rules || []) {
      const ser = JSON.stringify(rule?.effect || "");
      if (ser.includes(wid) && ser.includes("teleport") && typeof rule.targetSpec === "string") {
        candidates.add(rule.targetSpec);
      }
    }
    const items = [...(sc?.things || []), ...(sc?.inventory || []), ...(sc?.allThings || [])];
    for (const item of items) {
      if (candidates.has(item.id)) return { id: item.id, name: item.name };
    }
    const kw = wid.replace(/-/g, " ").toLowerCase();
    const byText = items.find((item) => `${item.name || ""} ${item.description || ""}`.toLowerCase().includes(kw));
    return byText ? { id: byText.id, name: byText.name } : null;
  }, targetWorldId);
}

export function registerTests(suite) {
  // =========================================================================
  // WORKLOAD 1: Default Narnia Hub Exploration & Multi-World Drink Tour
  // =========================================================================
  suite.test({
    id: "LAUNCH-T4-01",
    features: [18, 19, 7, 13, 16],
    tier: 4,
    title: "Default Narnia Hub Exploration & Multi-World Drink Tour (PowerBuilder sign, Lotus, Elite, Oregon Trail, Lighter Fluid, Web links)",
    tags: ["launch", "workload", "leftys-bar", "teleport", "modes"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/" }, async (page) => {
        const bootInfo = await page.eval(() => ({
          worldId: window.lslApp?.getWorldId?.(),
          mode: window.lslApp?.getMode?.(),
          title: window.lslApp?.getScene?.()?.title,
          webTab: (document.querySelector("#mode-browse-btn")?.textContent || "").trim(),
          gameTab: (document.querySelector("#mode-adventure-btn")?.textContent || "").trim(),
          buildTab: (document.querySelector("#mode-wizard-btn")?.textContent || "").trim(),
          lensBtn: (document.querySelector("#stage-open-browse-btn")?.textContent || "").trim(),
        }));
        assert.equal(bootInfo.worldId, "leftys-bar", "App must boot into leftys-bar by default");
        assert.equal(bootInfo.mode, "adventure", "leftys-bar must default to Game mode");
        assert.equal(bootInfo.webTab, "Web");
        assert.equal(bootInfo.gameTab, "Game");
        assert.equal(bootInfo.buildTab, "Build");
        assert.equal(bootInfo.lensBtn, "Open in Web");

        // Verify PowerBuilder 6.5 hawker cardboard sign exact 3-line text, Lotus seller, Elite radio, OS/2 & WfW refs
        const worldNarrative = await page.eval(async () => {
          const sc0 = window.lslApp.getScene();
          const alleyTexts = [];
          for (const t of sc0.things || []) {
            const res = await window.lslApp.runAction("examine", t.id);
            alleyTexts.push(...(res?.messages || []));
            if (/person/i.test(t.kind || "") || /hawker|seller|vendor|pb|powerbuilder/i.test(`${t.name} ${t.description}`)) {
              const talk = await window.lslApp.runAction("talk", t.id);
              alleyTexts.push(...(talk?.messages || []));
            }
          }
          await window.lslApp.runAction("use", "id-card");
          await window.lslApp.runCommand("go west");
          const scBar = window.lslApp.getScene();
          const barTexts = [];
          for (const t of scBar.things || []) {
            const res = await window.lslApp.runAction("examine", t.id);
            barTexts.push(...(res?.messages || []));
            if (/person|guest/i.test(t.kind || "") || /lotus|radio|lefty/i.test(`${t.name} ${t.description}`)) {
              const talk = await window.lslApp.runAction("talk", t.id);
              barTexts.push(...(talk?.messages || []));
            }
          }
          const allPropsText = (scBar.allThings || [])
            .map((t) => `${t.name} ${t.description} ${JSON.stringify(t.properties || {})}`)
            .join("\n");
          return [...alleyTexts, ...barTexts, allPropsText].join("\n");
        });

        assert.ok(
          worldNarrative.includes("WILL TRADE GENUINE SYBASE POWERBUILDER 6.5 LICENSES FOR A WARM MEAL"),
          "Missing PowerBuilder 6.5 sign line 1",
        );
        assert.ok(
          worldNarrative.includes("(No DataWindows were harmed in the making of this sign)"),
          "Missing PowerBuilder 6.5 sign line 2",
        );
        assert.ok(
          worldNarrative.includes("Please help: My legacy client-server app didn't survive Y2K, and SAP won't return my calls."),
          "Missing PowerBuilder 6.5 sign line 3",
        );
        assert.match(worldNarrative, /Lotus/i, "Missing Lotus license seller reference");
        assert.match(worldNarrative, /Elite/i, "Missing Elite status radio announcement");
        assert.match(worldNarrative, /OS\/2/i, "Missing OS/2 reference");
        assert.match(worldNarrative, /Windows for Workgroups/i, "Missing Windows for Workgroups reference");

        // Order a named drink and verify single clean transcript row + preserved name
        const beforeOrderRows = await page.eval(() => document.querySelectorAll("#transcript li").length);
        await page.eval(async () =>
          window.lslApp.runAction("order", "drink", null, { name: "Velvet Nightcap", price: 9 }),
        );
        await sleep(100);
        const afterOrder = await page.eval((prev) => ({
          deltaRows: document.querySelectorAll("#transcript li").length - prev,
          hasDrink: (window.lslApp.getScene()?.allThings || []).some((t) => t.name === "Velvet Nightcap"),
        }), beforeOrderRows);
        assert.equal(afterOrder.hasDrink, true, "Ordered Drink must preserve user-supplied name");
        assert.equal(afterOrder.deltaRows, 1, "Ordering Drink must append exactly 1 transcript row");

        // Drink themed teleport drink to Oregon Trail
        const oregonDrink = await findTeleportDrink(page, "oregon-trail");
        assert.ok(oregonDrink, "Expected themed teleport drink for oregon-trail");
        await page.fill("#parser-input", `use ${oregonDrink.name}`);
        await page.click("#parser-submit-btn", { label: "teleport to Oregon Trail" });
        await page.waitFor(() => window.lslApp?.getWorldId?.() === "oregon-trail", {
          timeoutMs: 4000,
          label: "teleported to oregon-trail",
        });

        const oregonCheck = await page.eval(() => {
          const sc = window.lslApp.getScene();
          const hudCandidates = Array.from(
            document.querySelectorAll(
              "#adventure-view #game-status-hud, #adventure-view #adventure-status-hud, #adventure-view .game-status-hud, #adventure-view .status-hud, #adventure-view #status-hud, #adventure-view #stage-hud",
            ),
          ).filter((el) => {
            if (el.closest("#utility-dialog") || el.hidden) return false;
            const style = window.getComputedStyle(el);
            if (style.display === "none" || style.visibility === "hidden") return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          });
          const hud = hudCandidates[0] || null;
          return {
            soundtrack: sc?.soundtrack || "",
            hudText: (hud?.textContent || "").trim(),
          };
        });
        assert.ok(
          typeof oregonCheck.soundtrack === "string" &&
            oregonCheck.soundtrack.length > 0 &&
            oregonCheck.soundtrack !== "space-editorial",
          `Oregon Trail must define a non-empty frontier soundtrack (got '${oregonCheck.soundtrack}')`,
        );
        assert.ok(oregonCheck.hudText.length > 0, "Visible Game-mode Status shows HUD must be populated in Oregon Trail");

        // Drink Lighter Fluid back to leftys-bar
        const fluid = await page.eval(() => {
          const sc = window.lslApp.getScene();
          return (sc?.things || []).find((t) => /lighter\s+fluid/i.test(t.name || "")) ||
            (sc?.allThings || []).find((t) => /lighter\s+fluid/i.test(t.name || ""));
        });
        assert.ok(fluid, "Oregon Trail must provide Lighter Fluid to return to Lefty's");
        await page.fill("#parser-input", `use ${fluid.name}`);
        await page.click("#parser-submit-btn", { label: "drink Lighter Fluid" });
        await page.waitFor(() => window.lslApp?.getWorldId?.() === "leftys-bar", {
          timeoutMs: 4000,
          label: "returned to leftys-bar",
        });
        await assertCleanTranscript(page, "LAUNCH-T4-01");

        // Switch to Web mode via Open in Web and follow teleport link to Chirper and back
        await page.click("#stage-open-browse-btn", { label: "Open in Web" });
        await page.waitFor(() => window.lslApp?.getMode?.() === "browse", { timeoutMs: 2500 });
        const clickedChirper = await page.eval(() => {
          const links = Array.from(
            document.querySelectorAll(
              "#browse-view a[href*='lsl://world/'], #browse-view a[data-teleport-world], #browse-view button[data-teleport-world]",
            ),
          );
          const hit = links.find((el) => {
            const href = el.getAttribute("href") || "";
            const ds = el.dataset?.teleportWorld || "";
            return href.includes("chirper") || ds === "chirper";
          });
          if (!hit) return false;
          hit.click();
          return true;
        });
        assert.equal(clickedChirper, true, "Expected Web teleport link to chirper in leftys-bar");
        await page.waitFor(() => window.lslApp?.getWorldId?.() === "chirper", { timeoutMs: 4000 });
        page.assertClean("LAUNCH-T4-01");
      });
    },
  });

  // =========================================================================
  // WORKLOAD 2: Full Oregon Trail Expedition (Cash/Food/Health/Hazards)
  // =========================================================================
  suite.test({
    id: "LAUNCH-T4-02",
    features: [20, 9, 8, 16, 19],
    tier: 4,
    title: "Full Oregon Trail Expedition (frontier soundtrack, non-overlapping map/hotspots, cash/food/health/hazards, Lighter Fluid return)",
    tags: ["launch", "workload", "oregon-trail", "simulation"],
    fn: async ({ cli }) => {
      const entry = await cli.loadJsEntry();
      assert.equal(typeof entry.listSoundtracks, "function", "Expected entry.listSoundtracks export");
      const soundtracks = entry.listSoundtracks();

      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=oregon-trail&mode=adventure" }, async (page) => {
        const initInfo = await page.eval(() => ({
          worldId: window.lslApp?.getWorldId?.(),
          soundtrack: window.lslApp?.getScene?.()?.soundtrack || "",
          flags: window.lslApp?.getScene?.()?.flags || {},
        }));
        assert.equal(initInfo.worldId, "oregon-trail");
        assert.ok(
          typeof initInfo.soundtrack === "string" &&
            initInfo.soundtrack.length > 0 &&
            initInfo.soundtrack !== "space-editorial",
          `Oregon Trail must define a non-empty frontier soundtrack (got '${initInfo.soundtrack}')`,
        );
        assert.ok(
          Array.isArray(soundtracks) && soundtracks.length > 0,
          "Expected entry.listSoundtracks() to return a non-empty soundtrack catalog",
        );
        const soundtrackIds = soundtracks.map((s) => (typeof s === "string" ? s : s?.id)).filter(Boolean);
        assert.ok(
          soundtrackIds.includes(initInfo.soundtrack),
          `Oregon soundtrack '${initInfo.soundtrack}' must exist in listSoundtracks() (${soundtrackIds.join(", ")})`,
        );
        assert.equal(typeof initInfo.flags.cash, "number");
        assert.equal(typeof initInfo.flags.food, "number");
        assert.equal(typeof initInfo.flags.health, "number");

        // Open Trail Map and verify non-overlapping cards + masked future spoilers
        await page.click("#header-overflow-btn", { label: "open utility dialog" });
        await page.waitFor(() => Boolean(document.querySelector("#utility-dialog[open]")), { timeoutMs: 2500 });
        await page.click("#open-map-btn", { label: "open Trail Map" });
        await page.waitFor(() => Boolean(document.querySelector("#map-dialog[open]")), { timeoutMs: 2500 });

        const mapAudit = await page.eval(() => {
          const cards = Array.from(
            document.querySelectorAll("#map-dialog-body .map-room-card, #map-dialog-body .map-node, #map-dialog-body article"),
          ).map((el) => {
            const r = el.getBoundingClientRect();
            return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
          });
          return { cards, text: document.querySelector("#map-dialog-body")?.textContent || "" };
        });
        assert.ok(mapAudit.cards.length >= 2);
        for (let i = 0; i < mapAudit.cards.length; i += 1) {
          for (let j = i + 1; j < mapAudit.cards.length; j += 1) {
            assert.equal(rectsOverlap(mapAudit.cards[i], mapAudit.cards[j]), false, "Trail Map cards must not overlap");
          }
        }
        assert.equal(/640-acre Donation Land Claim/i.test(mapAudit.text), false, "Locked future stops must hide spoilers");
        await page.click("#map-close-btn", { label: "close Trail Map" });
        if (await page.eval(() => Boolean(document.querySelector("#utility-dialog[open]")))) {
          await page.click("#utility-close-btn", { label: "close utility dialog" });
        }

        // Heading west before outfitting returns 401
        const blockedWest = await page.eval(async () => window.lslApp.runCommand("w"));
        assert.equal(blockedWest.status, 401);
        assert.equal(blockedWest.scene?.room?.id, "independence-outpost");

        // Outfit wagon & create named Supply
        const outfitRes = await page.eval(async () => window.lslApp.runCommand("use Oxen Yoke"));
        assert.equal(outfitRes.ok, true);

        const prevRows = await page.eval(() => document.querySelectorAll("#transcript li").length);
        await page.eval(async () =>
          window.lslApp.runAction("create", "supply", null, {
            item: "Salted Venison",
            category: "Food",
            quantity: 80,
            cost: 15,
          }),
        );
        await sleep(100);
        const afterSupply = await page.eval((prev) => {
          const sc = window.lslApp.getScene();
          return {
            deltaRows: document.querySelectorAll("#transcript li").length - prev,
            venison: (sc?.allThings || []).find((t) => t.name === "Salted Venison"),
            cash: sc?.flags?.cash,
          };
        }, prevRows);
        assert.ok(afterSupply.venison, "Created Supply must preserve 'Salted Venison' (not 'supply-1')");
        assert.equal(afterSupply.deltaRows, 1, "CREATE Supply must append 1 transcript row");
        assert.ok(afterSupply.cash < initInfo.flags.cash, "Buying supply must deduct cash");

        // Kansas River Crossing: verify hotspots & use Ferry Ticket
        await page.eval(async () => window.lslApp.runCommand("w"));
        await page.waitFor(() => window.lslApp?.getScene?.()?.room?.id === "kansas-river-crossing", { timeoutMs: 2500 });
        const kansasHotspots = await page.eval(() => {
          const btns = Array.from(document.querySelectorAll("#hotspot-layer .hotspot-btn"));
          const west = btns.find((b) => /west/i.test(b.textContent || b.getAttribute("aria-label") || ""));
          const east = btns.find((b) => /east/i.test(b.textContent || b.getAttribute("aria-label") || ""));
          const box = (el) => (el ? el.getBoundingClientRect() : null);
          return { west: box(west), east: box(east) };
        });
        assert.ok(kansasHotspots.west && kansasHotspots.east);
        assert.equal(rectsOverlap(kansasHotspots.west, kansasHotspots.east), false);

        const leg1 = await page.eval(async () => {
          await window.lslApp.runCommand("use Ferry Ticket");
          await window.lslApp.runCommand("w");
          await window.lslApp.runCommand("use Medicine Kit");
          await window.lslApp.runCommand("w");
          await window.lslApp.runCommand("use Winter Coats");
          await window.lslApp.runCommand("w");
          return window.lslApp.runCommand("w");
        });
        assert.equal(leg1.ok, true);
        assert.equal(leg1.scene?.room?.id, "willamette-valley", "Expedition must reach Willamette Valley");
        assert.ok(
          Number.isFinite(leg1.scene?.flags?.food) && leg1.scene.flags.food >= 0,
          "Food must stay finite and non-negative",
        );
        assert.ok(
          Number.isFinite(leg1.scene?.flags?.health) && leg1.scene.flags.health >= 0 && leg1.scene.flags.health <= 100,
          "Health must stay within 0..100",
        );

        // Oregon Charter is non-portable
        const charterTake = await page.eval(async () => window.lslApp.runCommand("take Oregon Charter"));
        assert.equal(charterTake.ok, false, "take Oregon Charter must be refused (non-portable)");
        assert.equal(
          (charterTake.scene?.inventory || []).some((t) => t.id === "oregon-charter"),
          false,
          "Oregon Charter must not enter inventory",
        );

        // Return to Lefty's via Lighter Fluid
        const fluid = await page.eval(() => {
          const sc = window.lslApp.getScene();
          return (sc?.things || []).find((t) => /lighter\s+fluid/i.test(t.name || "")) ||
            (sc?.allThings || []).find((t) => /lighter\s+fluid/i.test(t.name || ""));
        });
        assert.ok(fluid, "Lighter Fluid must be available to return to leftys-bar");
        await page.fill("#parser-input", `use ${fluid.name}`);
        await page.click("#parser-submit-btn", { label: "use Lighter Fluid" });
        await page.waitFor(() => window.lslApp?.getWorldId?.() === "leftys-bar", { timeoutMs: 4000 });
        await assertCleanTranscript(page, "LAUNCH-T4-02");
        page.assertClean("LAUNCH-T4-02");
      });
    },
  });

  // =========================================================================
  // WORKLOAD 3: Complete Larry Geography Pursuit Through New Stages to Oslo Finale
  // =========================================================================
  suite.test({
    id: "LAUNCH-T4-03",
    features: [21, 8, 16, 18],
    tier: 4,
    title: "Complete Larry Geography Pursuit Through New Stages (Prague, 80s/90s/Saul/BB/OS2/WfW) to Oslo Arrest Finale",
    tags: ["launch", "workload", "larry", "parser"],
    fn: async ({ cli }) => {
      const larrySrc = cli.readRepoFile("examples/where-in-the-world-is-larry.lsl");
      assert.match(larrySrc, /Prague/i, "Larry world must include Prague stage");
      assert.match(larrySrc, /Saul Goodman/i, "Larry world must include Saul Goodman reference");
      assert.match(larrySrc, /Breaking Bad|Heisenberg|Albuquerque|Los Pollos/i, "Larry world must include Breaking Bad reference");
      assert.match(larrySrc, /OS\/2/i, "Larry world must include OS/2 reference");
      assert.match(larrySrc, /Windows for Workgroups/i, "Larry world must include Windows for Workgroups reference");

      // Verify Absinthe drink in leftys-bar teleports straight to /prague
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=leftys-bar&mode=adventure" }, async (page) => {
        await page.eval(async () => {
          await window.lslApp.runAction("use", "id-card");
          await window.lslApp.runCommand("go west");
        });
        await page.fill("#parser-input", "drink Absinthe");
        await page.click("#parser-submit-btn", { label: "drink Absinthe" });
        await page.waitFor(
          () =>
            window.lslApp?.getWorldId?.() === "where-is-larry" &&
            window.lslApp?.getScene?.()?.room?.route === "/prague",
          { timeoutMs: 4000, label: "Absinthe teleported to Prague" },
        );
        page.assertClean("LAUNCH-T4-03-absinthe");
      });

      // Full pursuit from Detective HQ through all stages to Oslo Arrest Finale
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=where-is-larry&mode=adventure" }, async (page) => {
        const auditAll = await page.eval(() => {
          const sc = window.lslApp.getScene();
          const bp = window.lslApp.getBlueprint();
          const thingsText = (sc.allThings || [])
            .map((t) => `${t.name} ${t.description} ${JSON.stringify(t.properties || {})}`)
            .join("\n");
          const anachronism = /1991[^.\n]*\bEuros?\b|\bEuros?\b[^.\n]*1991/i.test(thingsText) ||
            ((sc.allThings || []).some((t) => /1991/.test(String(t.properties?.recorded || ""))) && /\bEuros?\b/i.test(thingsText));
          const memo = (sc.allThings || []).find((t) => t.id === "arrest-memo");
          return {
            routeCount: (bp.routes || []).length,
            memoClosed: memo?.properties?.closed,
            anachronism,
          };
        });
        assert.ok(auditAll.routeCount >= 7, `Expected >= 7 stages in Larry pursuit, got ${auditAll.routeCount}`);
        assert.equal(auditAll.memoClosed, false, "Arrest Memo must start with closed: false");
        assert.equal(auditAll.anachronism, false, "1991 Euro currency anachronism must be fixed");

        // HQ -> Paris: natural x Bistro Receipt
        const parisRes = await page.eval(async () => {
          await window.lslApp.runCommand("e");
          return window.lslApp.runCommand("x Bistro Receipt");
        });
        assert.equal(parisRes.scene?.room?.id, "paris-cafe");
        assert.equal(parisRes.scene?.flags?.["paris-clue"], true, "x Bistro Receipt must activate paris-clue");

        // Paris -> Tokyo: natural inspect Shinkansen Stub
        const tokyoRes = await page.eval(async () => {
          await window.lslApp.runCommand("e");
          return window.lslApp.runCommand("inspect Shinkansen Stub");
        });
        assert.equal(tokyoRes.scene?.room?.id, "tokyo-neon-alley");
        assert.equal(tokyoRes.scene?.flags?.["tokyo-clue"], true, "inspect Shinkansen Stub must activate tokyo-clue");

        // Tokyo -> Cairo: check Go north hotspot non-overlap & stamp Interpol Warrant
        await page.eval(async () => window.lslApp.runCommand("s"));
        await page.waitFor(() => window.lslApp?.getScene?.()?.room?.id === "cairo-bazaar", { timeoutMs: 2500 });
        const cairoOverlap = await page.eval(() => {
          const title = document.querySelector("#stage-heading")?.getBoundingClientRect();
          const north = Array.from(document.querySelectorAll("#hotspot-layer .hotspot-btn")).find((b) =>
            /north/i.test(b.textContent || b.getAttribute("aria-label") || ""),
          )?.getBoundingClientRect();
          return { title, north };
        });
        assert.ok(cairoOverlap.title && cairoOverlap.north);
        assert.equal(rectsOverlap(cairoOverlap.title, cairoOverlap.north), false, "Cairo Go north must not overlap title");

        await page.eval(async () => window.lslApp.runCommand("use Interpol Warrant"));

        // Traverse remaining stages via actual player commands through Prague (and new stages) to Oslo Fjord Lounge
        const finalState = await page.eval(async () => {
          const visitedRooms = new Set();
          const visitedRoutes = new Set();
          const triedExitsFromRoom = new Map();
          const recordRoom = (sc) => {
            if (sc?.room?.id) visitedRooms.add(sc.room.id);
            if (sc?.room?.route) visitedRoutes.add(sc.room.route);
          };
          for (const id of ["detective-hq", "paris-cafe", "tokyo-neon-alley", "cairo-bazaar"]) {
            visitedRooms.add(id);
          }
          for (const route of ["/hq", "/paris", "/tokyo", "/cairo"]) {
            visitedRoutes.add(route);
          }
          recordRoom(window.lslApp.getScene());

          for (let step = 0; step < 24; step += 1) {
            const sc = window.lslApp.getScene();
            recordRoom(sc);
            if (sc?.room?.id === "oslo-fjord-lounge") break;
            for (const item of sc?.things || []) {
              if (!/map|atlas|lighter/i.test(item.name || "") && !/person/i.test(item.kind || "")) {
                await window.lslApp.runAction("examine", item.id);
                await window.lslApp.runAction("use", item.id);
              }
            }
            for (const person of sc?.things || []) {
              if (/person/i.test(person.kind || "") && person.id !== "leisure-suit-larry") {
                await window.lslApp.runAction("talk", person.id);
              }
            }
            const roomId = sc?.room?.id || "";
            const tried = triedExitsFromRoom.get(roomId) || new Set();
            triedExitsFromRoom.set(roomId, tried);
            const exits = Object.entries(sc?.room?.exits || {});
            const nextExit =
              exits.find(([, dest]) => !visitedRooms.has(dest) && dest !== "oslo-fjord-lounge") ||
              exits.find(([, dest]) => !visitedRooms.has(dest)) ||
              exits.find(([dir]) => !tried.has(dir)) ||
              exits[0];
            if (!nextExit) break;
            tried.add(nextExit[0]);
            await window.lslApp.runCommand(`go ${nextExit[0]}`);
            recordRoom(window.lslApp.getScene());
          }

          const scOslo = window.lslApp.getScene();
          const allThings = scOslo?.allThings || [];
          const memo = allThings.find((t) => t.id === "arrest-memo" || /arrest memo/i.test(t.name || ""));
          const larry = allThings.find((t) => t.id === "leisure-suit-larry" || /leisure suit larry/i.test(t.name || ""));
          const btns = Array.from(document.querySelectorAll("#hotspot-layer .hotspot-btn"));
          const memoBtn = btns.find((b) => /arrest memo/i.test(b.textContent || b.getAttribute("aria-label") || ""));
          const resp = await fetch("./assets/manifest.json");
          const manifest = resp.ok ? await resp.json() : null;
          const memoSprite = typeof memo?.sprite === "string" ? memo.sprite.trim() : "";
          const larrySprite = typeof larry?.sprite === "string" ? larry.sprite.trim() : "";
          const talkLarry = await window.lslApp.runAction("talk", "leisure-suit-larry");
          return {
            roomId: scOslo?.room?.id,
            visitedRooms: Array.from(visitedRooms),
            visitedRoutes: Array.from(visitedRoutes),
            memoFound: Boolean(memoBtn),
            memoSprite,
            larrySprite,
            manifestOk: Boolean(resp.ok && manifest),
            manifestHasMemoSprite: Boolean(memoSprite && manifest?.sprites?.[memoSprite]),
            larryMsg: (talkLarry?.messages || []).join(" "),
          };
        });
        assert.equal(finalState.roomId, "oslo-fjord-lounge");
        assert.ok(
          finalState.visitedRooms.length >= 6,
          `Expected >= 6 visited Larry stages via player commands, got ${finalState.visitedRooms.length}: ${finalState.visitedRooms.join(", ")}`,
        );
        assert.ok(
          finalState.visitedRoutes.includes("/prague") ||
            finalState.visitedRooms.some((id) => /prague/i.test(id)),
          `Expected Prague to be visited during pursuit (${finalState.visitedRooms.join(", ")})`,
        );
        assert.ok(
          finalState.visitedRoutes.includes("/oslo") ||
            finalState.visitedRooms.includes("oslo-fjord-lounge"),
          `Expected Oslo to be visited during pursuit (${finalState.visitedRooms.join(", ")})`,
        );
        assert.equal(finalState.memoFound, true, "Arrest Memo hotspot must render in Oslo Fjord Lounge");
        assert.ok(
          finalState.memoSprite.length > 0,
          "Arrest Memo must define a non-empty sprite property in scene.allThings",
        );
        assert.notEqual(
          finalState.memoSprite,
          finalState.larrySprite,
          `Arrest Memo sprite '${finalState.memoSprite}' must differ from Leisure Suit Larry sprite '${finalState.larrySprite}'`,
        );
        assert.notEqual(
          finalState.memoSprite,
          "larry",
          "Arrest Memo must not use the default 'larry' sprite",
        );
        assert.equal(finalState.manifestOk, true, "Expected ./assets/manifest.json to load");
        assert.equal(
          finalState.manifestHasMemoSprite,
          true,
          `Arrest Memo sprite '${finalState.memoSprite}' must exist in manifest.sprites`,
        );
        assert.match(finalState.larryMsg, /oslo|found|voucher|arrest/i);
        page.assertClean("LAUNCH-T4-03");
      });
    },
  });

  // =========================================================================
  // WORKLOAD 4: Editorial Wiki Authoring, Redlinks, Role Enforcement & Directory Playtest
  // =========================================================================
  suite.test({
    id: "LAUNCH-T4-04",
    features: [22, 10, 16, 13, 5],
    tier: 4,
    title: "Editorial Wiki Authoring, Redlinks, Role Enforcement (Include auth + Allow) & Directory Playtest",
    tags: ["launch", "workload", "blog-wiki", "dsl-auth", "playtest"],
    fn: async ({ cli }) => {
      const entry = await cli.loadJsEntry();
      const blogSrc = cli.readRepoFile("examples/blog-wiki.lsl");
      const rkt = await cli.evalLslRacket(blogSrc);
      assert.equal(rkt.compileOk, true, "blog-wiki.lsl must compile cleanly in Racket");

      // Policy enforcement checks across guest / owner / non-owner
      const st0 = await cli.initWorldJs("blog-wiki");
      const guestCreate = await cli.runActionJs(st0, "create", "post", null, {
        title: "Guest Attempt",
        slug: "guest-attempt",
        body: "Denied",
        published: true,
      });
      assert.equal(guestCreate.status, 401);

      const stAlice = entry.setSessionContext(st0, "u-alice", "alice", true, "user", true);
      const alicePost = await cli.runActionJs(stAlice, "create", "post", null, {
        title: "Alice Editorial",
        slug: "alice-editorial",
        body: "Owned prose",
        published: true,
      });
      assert.ok(alicePost.ok && [200, 201].includes(alicePost.status));
      const aliceId = alicePost.scene.allThings.find((t) => t.properties?.slug === "alice-editorial")?.id;
      assert.ok(aliceId);

      const stBob = entry.setSessionContext(alicePost.state, "u-bob", "bob", true, "user", true);
      const bobUpdate = await cli.runActionJs(stBob, "update", aliceId, null, { title: "Bob Edit" });
      assert.equal(bobUpdate.status, 403, "Non-owner bob must get 403 updating Alice's Post");

      // Browser Web playtest flow
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=blog-wiki&mode=browse" }, async (page) => {
        const guestAudit = await page.eval(() => {
          const txt = document.querySelector("#browse-content")?.textContent || "";
          const hasFixtures = /Room Fixtures & Guards/i.test(txt);
          const hasDraftLeak = txt.includes("WASM Bundle Roadmap");
          const hasPluralBug = /\b1 items\b/i.test(txt);
          return { hasFixtures, hasDraftLeak, hasPluralBug };
        });
        assert.equal(guestAudit.hasFixtures, false, "Room Fixtures & Guards must be removed from Web mode");
        assert.equal(guestAudit.hasDraftLeak, false, "Guest All view must hide unpublished /drafts records");
        assert.equal(guestAudit.hasPluralBug, false, "Single item counts must not read '1 items'");

        // Click /wiki in TOC sidebar -> auto-filters to Current route
        await page.clickByMatch("#browse-sitemap-sidebar button, #browse-sitemap-sidebar a", /\/wiki|wiki archive/i, {
          label: "click /wiki in TOC",
        });
        await page.waitFor(
          () => {
            const pressed = Array.from(document.querySelectorAll("#browse-content button[aria-pressed='true']")).some(
              (b) => /current route|\/wiki|wiki archive/i.test(b.textContent || ""),
            );
            const txt = document.querySelector("#browse-records-container")?.textContent || "";
            return pressed && txt.includes("Rulebook Lifecycle Reference") && !txt.includes("Hello Racket World");
          },
          { timeoutMs: 2500, label: "TOC click auto-filtered to Current route (/wiki)" },
        );

        // Switch back to All, open article, click Edit Inline -> immediate 1-tap Unlock
        await page.clickByMatch("#browse-content button", /^all\b/i, { label: "All filter pill" });
        await page.waitFor(
          () => (document.querySelector("#browse-content")?.textContent || "").includes("Hello Racket World"),
          { timeoutMs: 2500 },
        );
        await page.clickByMatch("#browse-content .record-card button", /read/i, { label: "Read Hello Racket World" });
        await page.waitFor(() => Boolean(document.querySelector("#browse-article-reader")), { timeoutMs: 2500 });
        await page.clickByMatch("#browse-article-reader button", /edit inline/i, { label: "Edit Inline as guest" });

        await page.waitFor(
          () =>
            Array.from(document.querySelectorAll("#browse-article-reader button")).some((b) =>
              /unlock|author badge/i.test(b.textContent || ""),
            ),
          { timeoutMs: 2500, label: "1-tap Unlock appeared on Edit Inline" },
        );
        await page.clickByMatch("#browse-article-reader button", /unlock|author badge/i, { label: "1-tap Unlock" });
        await page.waitFor(() => Boolean(window.lslApp?.getScene?.()?.flags?.authenticated), { timeoutMs: 2500 });

        await page.eval(() => {
          const form = document.querySelector("#article-inline-edit-form, #browse-article-reader form");
          const bodyEl = form?.querySelector("textarea[name='body'], textarea[id*='body']");
          if (bodyEl) {
            bodyEl.value = `${bodyEl.value}\n\nSee [[WASM Target Notes]].`;
            bodyEl.dispatchEvent(new Event("input", { bubbles: true }));
          }
          form?.querySelector("button[type='submit'], #article-inline-save-btn")?.click();
        });
        await page.waitFor(
          () => /Revision History\s*\(\s*[1-9]/i.test(document.querySelector("#browse-article-reader")?.textContent || ""),
          { timeoutMs: 2500, label: "Revision History incremented" },
        );
        page.assertClean("LAUNCH-T4-04");
      });
    },
  });

  // =========================================================================
  // WORKLOAD 5: Tiny LinkedIn Directory Workflow & Live Studio DSL Authoring
  // =========================================================================
  suite.test({
    id: "LAUNCH-T4-05",
    features: [22, 16, 11, 12, 14, 5],
    tier: 4,
    title: "Tiny LinkedIn Directory Workflow (overflow, theme, + New Contact /rolodex + View/Edit, FTS5) & Live Studio Format/Highlight/Compile",
    tags: ["launch", "workload", "tiny-linkedin", "studio", "theme"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "desktop", urlPath: "/?world=tiny-linkedin&mode=browse" }, async (page) => {
        const metaCheck = await page.eval(() => ({
          colorSchemeMeta: document.querySelector("meta[name='color-scheme']")?.getAttribute("content") || "",
          inlineScripts: Array.from(document.querySelectorAll("script")).filter((s) => !s.getAttribute("src")).length,
        }));
        assert.ok(metaCheck.colorSchemeMeta.includes("light") && metaCheck.colorSchemeMeta.includes("dark"));
        assert.equal(metaCheck.inlineScripts, 0, "CSP script-src 'self' forbids inline <script> tags");

        // Theme cycle Auto -> Light -> Dark -> Light
        await setGlobalTheme(page, "light");
        await setGlobalTheme(page, "dark");
        const darkBrowseBg = await page.eval(() => {
          const panel = document.querySelector("#browse-content .panel") || document.querySelector("#browse-view");
          return getComputedStyle(panel).backgroundColor;
        });
        const darkLum = parseRgbLuminance(darkBrowseBg);
        assert.ok(darkLum !== null && darkLum < 0.35, `tiny-linkedin Dark theme panel must be dark, got ${darkBrowseBg}`);
        await setGlobalTheme(page, "light");

        // + New Contact defaults to /rolodex with Description & friendly labels
        await page.click("#browse-new-record-btn", { label: "+ New Contact" });
        await page.waitFor(() => Boolean(document.querySelector("#compose-dialog[open] form")), { timeoutMs: 2500 });
        const contactForm = await page.eval(() => {
          const dlg = document.querySelector("#compose-dialog[open]");
          const routeSel = dlg?.querySelector("select[name='roomId'], select[id*='room'], select[name='route']");
          const desc = dlg?.querySelector("textarea[name='description'], input[name='description'], [id*='description']");
          const rawLabels = Array.from(dlg?.querySelectorAll("label") || [])
            .map((l) => l.textContent || "")
            .filter((t) => /\((?:text|markdown|boolean|slug|number)\)/i.test(t));
          return { routeVal: routeSel?.value || "", hasDesc: Boolean(desc), rawLabels };
        });
        assert.ok(/rolodex/i.test(contactForm.routeVal), `+ New Contact must default to /rolodex, got '${contactForm.routeVal}'`);
        assert.equal(contactForm.hasDesc, true);
        assert.deepEqual(contactForm.rawLabels, []);

        await page.eval(() => {
          const dlg = document.querySelector("#compose-dialog[open]");
          const setVal = (sel, v) => {
            const el = dlg.querySelector(sel);
            if (!el) return;
            el.value = v;
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
          };
          setVal("input[name='name'], input[id*='name']", "Ada Workload");
          setVal("input[name='headline'], input[id*='headline']", "Systems Engineer");
          setVal("textarea[name='description'], input[name='description'], [id*='description']", "Portable #lang lsl engineer.");
          dlg.querySelector("button[type='submit'], button.primary-btn")?.click();
        });
        await page.waitFor(
          () => (document.querySelector("#browse-content")?.textContent || "").includes("Ada Workload"),
          { timeoutMs: 2500 },
        );
        const cardButtons = await page.eval(() => {
          const card = Array.from(document.querySelectorAll("#browse-content .record-card")).find((c) =>
            (c.textContent || "").includes("Ada Workload"),
          );
          return Array.from(card?.querySelectorAll("button") || []).map((b) => (b.textContent || "").trim());
        });
        assert.ok(cardButtons.some((b) => /view/i.test(b)) && cardButtons.some((b) => /edit/i.test(b)));

        // FTS5 search shows Staff Compiler Engineer without duplicating directory list
        await page.fill("#browse-search-input", "Compiler");
        await page.click("#browse-search-btn", { label: "search Compiler" });
        await page.waitFor(() => Boolean(document.querySelector(".browse-search-results .search-hit-card")), { timeoutMs: 2500 });
        const searchAudit = await page.eval(() => ({
          titles: Array.from(document.querySelectorAll(".browse-search-results .record-card-title")).map((e) =>
            (e.textContent || "").trim(),
          ),
          dupCards: document.querySelectorAll("#browse-records-container .record-card:not(.search-hit-card)").length,
        }));
        assert.ok(searchAudit.titles.includes("Staff Compiler Engineer"));
        assert.equal(searchAudit.titles.includes("Compiler Lead"), false);
        assert.equal(searchAudit.dupCards, 0);

        // Switch to Build, fill, Format twice (idempotent), verify Light-themed semantic tokens, Compile twice
        await ensureModeActive(page, "wizard");
        await page.waitFor(() => Boolean(document.querySelector("#lsl-spec-editor")), { timeoutMs: 2500 });
        await page.fill("#lsl-spec-editor", STUDIO_WORKLOAD_LSL);
        assert.equal(await page.eval(() => document.querySelector("#lsl-spec-editor")?.value), STUDIO_WORKLOAD_LSL);

        await page.clickByMatch("#wizard-view button", /^format$/i, { label: "Format Studio" });
        const fmt1 = await page.eval(() => document.querySelector("#lsl-spec-editor")?.value || "");
        await page.clickByMatch("#wizard-view button", /^format$/i, { label: "Format Studio 2nd" });
        const fmt2 = await page.eval(() => document.querySelector("#lsl-spec-editor")?.value || "");
        assert.equal(fmt2, fmt1, "Studio Format must be idempotent");

        const lightShellLum = parseRgbLuminance(
          await page.eval(() => getComputedStyle(document.querySelector(".lsl-code-shell")).backgroundColor),
        );
        assert.ok(lightShellLum !== null && lightShellLum > 0.45, "Light theme Studio .lsl-code-shell must be light");

        await page.click("#wizard-compile-lsl-btn", { label: "Compile & Run Live 1" });
        await page.waitFor(() => window.lslApp?.getWorldId?.() === "custom", { timeoutMs: 3500 });
        await page.eval(async () => window.lslApp.runCommand("go north"));
        await page.waitFor(() => window.lslApp?.getScene?.()?.room?.id === "cv-studio", { timeoutMs: 2500 });

        await page.eval(() => window.lslApp.setMode("wizard"));
        await page.waitFor(
          () =>
            window.lslApp?.getMode?.() === "wizard" &&
            Boolean(document.querySelector("#wizard-view")) &&
            !document.querySelector("#wizard-view")?.inert &&
            !document.querySelector("#wizard-view")?.hasAttribute("inert") &&
            Boolean(document.querySelector("#wizard-compile-lsl-btn")) &&
            !document.querySelector("#wizard-compile-lsl-btn")?.disabled,
          { timeoutMs: 3500, label: "wizard mode active for 2nd compile" },
        );
        await page.click("#wizard-compile-lsl-btn", { label: "Compile & Run Live 2" });
        await sleep(200);
        const compileAudit = await page.eval(() => ({
          roomId: window.lslApp?.getScene?.()?.room?.id,
          customCount: Array.from(document.querySelectorAll("#world-select option")).filter((o) => o.value === "custom").length,
        }));
        assert.equal(compileAudit.roomId, "cv-studio", "Live recompile must preserve room");
        assert.equal(compileAudit.customCount, 1, "Live recompile must not duplicate #world=custom");
        page.assertClean("LAUNCH-T4-05");
      });
    },
  });

  // =========================================================================
  // WORKLOAD 6: Mobile < 768px Voice, Accessibility & Cross-Mode Journey
  // =========================================================================
  suite.test({
    id: "LAUNCH-T4-06",
    features: [17, 15, 14, 13, 3, 4],
    tier: 4,
    title: "Mobile < 768px Game Layout, Stale Target Clear, Autocomplete, Sanitized Chunked Voice & Edge TTS Contract",
    tags: ["launch", "workload", "mobile", "voice", "a11y"],
    fn: async () => {
      await browser.withBrowserPage({ viewport: "mobile", urlPath: "/?world=leftys-bar&mode=adventure" }, async (page) => {
        const fold = await page.eval(() => {
          const stage = document.querySelector("#stage-frame")?.getBoundingClientRect();
          const prompt = document.querySelector("#parser-input")?.getBoundingClientRect();
          const verbDrawer = document.querySelector("#mobile-verb-drawer");
          const histDetails = Array.from(document.querySelectorAll("details")).find((d) =>
            /transcript/i.test(d.textContent || ""),
          );
          return {
            vh: window.innerHeight,
            stageBottom: stage?.bottom ?? 9999,
            promptBottom: prompt?.bottom ?? 9999,
            verbOpen: Boolean(verbDrawer?.open),
            histOpen: histDetails ? Boolean(histDetails.open) : null,
            overflow: document.documentElement.scrollWidth > window.innerWidth,
            tabs: [
              (document.querySelector("#mode-browse-btn")?.textContent || "").trim(),
              (document.querySelector("#mode-adventure-btn")?.textContent || "").trim(),
              (document.querySelector("#mode-wizard-btn")?.textContent || "").trim(),
            ],
          };
        });
        assert.equal(fold.overflow, false);
        assert.equal(fold.verbOpen, false, "#mobile-verb-drawer must start collapsed on < 768px");
        assert.equal(fold.histOpen, false, "Transcript History <details> must start collapsed on mobile");
        assert.ok(fold.stageBottom <= fold.vh && fold.promptBottom <= fold.vh);
        assert.deepEqual(fold.tabs, ["Web", "Game", "Build"]);

        // Select SCUMM verb + object chip, then change room -> stale target must clear
        await page.eval(() => {
          document.querySelector("#mobile-verb-drawer").open = true;
          document.querySelector("#verb-grid button[data-verb='examine']")?.click();
          document.querySelector("#room-objects-list button")?.click();
        });
        const previewBefore = await page.text("#sentence-preview", "#sentence-preview");
        assert.equal(previewBefore.endsWith("..."), false, "Expected selected target in sentence preview");

        await page.eval(async () => window.lslApp.runCommand("w"));
        await page.waitFor(() => window.lslApp?.getScene?.()?.room?.id === "leftys-bar", { timeoutMs: 2500 });
        const previewAfter = await page.text("#sentence-preview", "#sentence-preview");
        assert.match(previewAfter, /\.\.\.$/, "Changing rooms must clear stale SCUMM target");

        // Autocomplete on partial parser input + chip click
        await page.fill("#parser-input", "ex");
        const hasSuggestions = await page.eval(
          () =>
            document.querySelectorAll(
              "#parser-autocomplete option, #parser-suggestions button, #parser-suggestions li, [data-autocomplete] button, datalist option",
            ).length >= 1,
        );
        assert.equal(hasSuggestions, true, "Vocabulary autocomplete must appear for partial input");

        // Verify speech.js Voice select + ranking + persistence + sanitizer + chunking in browser context
        const voiceAudit = await page.eval(async () => {
          const { initSpeechControls } = await import("/speech.js");
          const spoken = [];
          const voices = [
            { name: "Standard Voice", lang: "en-US", voiceURI: "std-us", localService: true },
            { name: "Sonia Online (Natural)", lang: "en-GB", voiceURI: "sonia-natural", localService: false },
          ];
          const fakeSynth = {
            getVoices: () => voices,
            cancel: () => {},
            speak: (u) => {
              spoken.push({ text: u.text, voiceURI: u.voice?.voiceURI || null });
              u.onend?.();
            },
            addEventListener: () => {},
            removeEventListener: () => {},
          };
          class FakeUtt {
            constructor(t) {
              this.text = t;
              this.lang = "en-US";
              this.rate = 1;
              this.voice = null;
            }
          }
          const slot = document.createElement("div");
          const storageMap = new Map();
          const store = {
            getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
            setItem: (k, v) => storageMap.set(k, String(v)),
          };
          const windowObj = Object.assign(new EventTarget(), {
            SpeechSynthesisUtterance: FakeUtt,
            speechSynthesis: fakeSynth,
            isSecureContext: true,
          });
          initSpeechControls(
            { getScene: () => window.lslApp.getScene() },
            {
              doc: document,
              windowObj,
              navigatorObj: { userAgent: "Chrome" },
              storage: store,
              slotEl: slot,
            },
          );
          const sel = Array.from(slot.querySelectorAll("select")).find(
            (s) =>
              s.id !== "voice-rate-select" &&
              (/voice/i.test(s.id || s.name || s.getAttribute("aria-label") || "") ||
                Array.from(s.options).some((o) => /Sonia|Standard/i.test(o.textContent || ""))),
          );
          if (sel) {
            const opt = Array.from(sel.options).find((o) =>
              /sonia-natural|Sonia/i.test(`${o.value} ${o.textContent || ""}`),
            );
            sel.value = opt ? opt.value : "sonia-natural";
            sel.dispatchEvent(new Event("change", { bubbles: true }));
          }
          slot.querySelector("#voice-tts-btn")?.click();
          const text =
            "HTTP 200: ## Lefty's Lounge\n\nWelcome to [[vip-lounge|VIP Lounge]]. " +
            "Sentence one introduces the bar schema clearly and concisely. " +
            "Sentence two ensures sentence-boundary chunking avoids Chrome's cutoff limit. " +
            "Sentence three finishes the spoken accessibility narration cleanly.";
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
            hasVoiceSelect: Boolean(sel),
            persisted: Array.from(storageMap.values()),
            chunks: spoken,
          };
        });
        assert.equal(voiceAudit.hasVoiceSelect, true);
        assert.ok(voiceAudit.chunks.length >= 2);
        assert.equal(voiceAudit.chunks[0].voiceURI, "sonia-natural");
        assert.equal(/HTTP\s+200:|##|\[\[/.test(voiceAudit.chunks.map((c) => c.text).join(" ")), false);
        page.assertClean("LAUNCH-T4-06");
      });

      // Verify Edge /api/ai/tts vs 404 /api/ai/generate-audio
      const h = edge.createEdgeHarness();
      try {
        const reg = await h.registerPasskeyUser({ handle: "ada_m6", displayName: "Ada" });
        const grant = await h.performStepUp({ cookie: reg.cookie, authenticator: reg.authenticator, scope: "vault_write" });
        await h.requestJson("/api/vault/keys/gemini", {
          method: "PUT",
          cookie: grant.combinedCookie,
          headers: grant.grantHeaders,
          body: { apiKey: TEST_GEMINI_KEY },
        });
        await edge.withMockedFetch(
          async () => ({
            status: 200,
            json: {
              candidates: [
                { content: { parts: [{ inlineData: { mimeType: "audio/mp3", data: Buffer.from("ID3M6").toString("base64") } }] } },
              ],
            },
          }),
          async () => {
            const okTts = await h.requestRaw("/api/ai/tts", {
              method: "POST",
              cookie: reg.cookie,
              reqOrigin: h.origin,
              body: { text: "Welcome to Lefty's Bar." },
            });
            assert.equal(okTts.status, 200);
            const gone = await h.requestJson("/api/ai/generate-audio", {
              method: "POST",
              cookie: reg.cookie,
              reqOrigin: h.origin,
              body: { text: "legacy" },
            });
            assert.equal(gone.status, 404);
          },
        );
      } finally {
        h.close();
      }
    },
  });

  // =========================================================================
  // WORKLOAD 7: CLI, Native Server & Edge Auth/Deploy Roundtrip
  // =========================================================================
  suite.test({
    id: "LAUNCH-T4-07",
    features: [2, 4, 12, 10, 13],
    tier: 4,
    title: "CLI (artisan format/route:list), Native Server (FTS5 + Bearer-gated POST /api/tts) & Edge super_admin + SSR Roundtrip",
    tags: ["launch", "workload", "cli", "server", "edge", "admin"],
    fn: async ({ cli }) => {
      // 1. CLI format idempotence & route:list
      const fmt1 = await cli.runArtisanOnSource(CLI_ROUNDTRIP_LSL, ["format"]);
      assert.equal(fmt1.status, 0, `artisan format failed:\n${fmt1.stderr}`);
      const fmt2 = await cli.runArtisanOnSource(fmt1.stdout, ["format"]);
      assert.equal(fmt2.status, 0);
      assert.equal(fmt2.stdout, fmt1.stdout, "artisan format must be idempotent");

      const routes = await cli.runArtisanOnSource(fmt1.stdout, ["route:list"]);
      assert.equal(routes.status, 0, `artisan route:list failed:\n${routes.stderr}`);
      assert.ok(routes.stdout.includes("/desk"));

      // 2. Native Racket Server: FTS5 parity + Bearer-protected POST /api/tts
      const st = await cli.initWorldJs("tiny-linkedin");
      const jsHits = await cli.searchWorldJs(st, "Compiler");
      assert.ok(jsHits.some((h) => h.title === "Staff Compiler Engineer"));

      const shims = {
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
        worldRelPath: "examples/tiny-linkedin.lsl",
        extraArgs: ["--admin-token", "t4-secret-token"],
        binShims: shims,
      });
      try {
        const searchRes = await fetch(`${srv.baseUrl}/api/search?q=Compiler`);
        assert.equal(searchRes.status, 200);
        const searchJson = await searchRes.json();
        assert.ok(
          (searchJson.hits || []).some((h) => h.title === "Staff Compiler Engineer"),
          `Native server FTS5 search must return 'Staff Compiler Engineer', got ${JSON.stringify(searchJson)}`,
        );

        const unauthTts = await fetch(`${srv.baseUrl}/api/tts`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text: "Unauthorized test", backend: "say" }),
        });
        assert.equal(unauthTts.status, 401, "POST /api/tts must require Bearer token when --admin-token is active");

        const authTts = await fetch(`${srv.baseUrl}/api/tts`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer t4-secret-token",
          },
          body: JSON.stringify({ text: "Authorized roundtrip.", backend: "say" }),
        });
        assert.equal(authTts.status, 200, `Authorized POST /api/tts must return 200, got ${authTts.status}`);
      } finally {
        await srv.stop();
      }

      // 3. Edge Harness: email register/verify, super_admin e12e, admin APIs, SSR Play in Game & 44px #auth-email
      const h = edge.createEdgeHarness({
        extraEnv: {
          SUPER_ADMIN_HANDLES: "e12e",
          EMAIL_PROVIDER: "console",
          ALLOW_CONSOLE_EMAIL: "true",
          EMAIL_VERIFICATION_REQUIRED: "true",
        },
      });
      try {
        const meRes = await h.requestJson("/api/auth/me");
        assert.equal(meRes.status, 200);
        assert.equal(meRes.json?.emailProviderConfigured, true);

        const emStart = await h.requestJson("/api/auth/email/register/start", {
          method: "POST",
          reqOrigin: h.origin,
          body: { handle: "e12e", email: "e12e@example.com" },
        });
        assert.equal(emStart.status, 200);
        const emVer = await h.requestJson("/api/auth/email/register/verify", {
          method: "POST",
          reqOrigin: h.origin,
          body: { handle: "e12e", email: "e12e@example.com", code: emStart.json.devCode },
        });
        assert.equal(emVer.status, 200);

        const auth = edge.createVirtualAuthenticator();
        const opt = await h.requestJson("/api/auth/register/options", {
          method: "POST",
          reqOrigin: h.origin,
          body: { handle: "e12e", displayName: "e12e", emailVerificationToken: emVer.json.emailVerificationToken },
        });
        assert.equal(opt.status, 200);
        const ver = await h.requestJson("/api/auth/register/verify", {
          method: "POST",
          reqOrigin: h.origin,
          body: {
            challengeId: opt.json.challengeId,
            response: auth.createRegistrationResponse(opt.json.options, { origin: h.origin, rpId: h.rpId }),
          },
        });
        assert.equal(ver.status, 200);
        assert.equal(ver.json?.user?.role, "super_admin");
        assert.equal(ver.json?.user?.emailVerified, true);

        await h.createPublishedSite({
          cookie: ver.cookieHeader,
          slug: "launch-roundtrip",
          worldTemplate: "blog-wiki",
          lslSource: cli.readRepoFile("examples/blog-wiki.lsl"),
          published: true,
        });

        for (const ep of ["/api/admin/overview", "/api/admin/users", "/api/admin/sites"]) {
          const r = await h.requestJson(ep, { cookie: ver.cookieHeader });
          assert.equal(r.status, 200, `${ep} must return 200 for super_admin`);
        }

        // Non-admin user must be denied 403 on /api/admin/overview
        const bob = await h.registerPasskeyUser({
          handle: "bob_regular",
          displayName: "Bob",
          email: "bob@example.com",
        });
        const bobAdmin = await h.requestJson("/api/admin/overview", { cookie: bob.cookie });
        assert.equal(bobAdmin.status, 403);

        await edge.withSsrBrowserPage(h, { width: 1280, height: 800 }, async (page) => {
          await page.goto("/u/e12e/launch-roundtrip");
          const ssrPlay = await page.evaluate(() => {
            const link = document.querySelector("a[href*='mode=adventure']");
            return { text: (link?.textContent || "").trim(), href: link?.getAttribute("href") || "" };
          });
          assert.equal(ssrPlay.text, "Play in Game");
          assert.ok(ssrPlay.href.includes("mode=adventure"));

          await page.goto("/?mode=browse");
          await page.evaluate(() => {
            document.querySelector("#header-overflow-btn")?.click();
            const authBtn = Array.from(document.querySelectorAll("#auth-slot button")).find((b) =>
              /sign in|passkey|account/i.test(b.textContent || ""),
            );
            authBtn?.click();
          });
          await page.waitFor(() => Boolean(document.querySelector("#auth-dialog[open]")), { timeoutMs: 2500 });
          const emailHeight = await page.evaluate(() => document.querySelector("#auth-email")?.getBoundingClientRect().height || 0);
          assert.ok(emailHeight >= 44, `#auth-email height ${emailHeight}px < 44px`);
          assert.deepEqual(page.pageErrors, []);
        });
      } finally {
        h.close();
      }
    },
  });
}
