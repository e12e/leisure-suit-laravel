import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(THIS_DIR, "../../..");
export const WEB_DIR = path.join(REPO_ROOT, "adapters", "browser", "web");
export const DIST_DIR = path.join(REPO_ROOT, "dist");

export const MIME_TYPES = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".lsl": "text/plain; charset=utf-8",
  ".mod": "application/octet-stream",
  ".wasm": "application/wasm",
  ".pdn": "application/octet-stream",
  ".plx2": "application/octet-stream",
});

export const EXPECTED_STATIC_404_PROBES = new Set([
  "/api/scene",
  "/api/auth/me",
]);

const KEY_DEFS = {
  Tab: { key: "Tab", code: "Tab", keyCode: 9 },
  Enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  Escape: { key: "Escape", code: "Escape", keyCode: 27 },
  Backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  " ": { key: " ", code: "Space", keyCode: 32, text: " " },
};

function isExecutableFile(filePath) {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return false;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function listPlaywrightBrowserCandidates() {
  const candidates = [];
  const home = os.homedir();
  const cacheRoots = [];
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) {
    cacheRoots.push(process.env.PLAYWRIGHT_BROWSERS_PATH);
  }
  cacheRoots.push(
    path.join(home, "Library", "Caches", "ms-playwright"),
    path.join(home, ".cache", "ms-playwright"),
  );

  for (const root of cacheRoots) {
    if (!fs.existsSync(root)) continue;
    let entries;
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    const headlessDirs = entries
      .filter((d) => d.isDirectory() && d.name.startsWith("chromium_headless_shell-"))
      .map((d) => d.name)
      .sort()
      .reverse();
    for (const dirName of headlessDirs) {
      const base = path.join(root, dirName);
      candidates.push(
        path.join(base, "chrome-headless-shell-mac-arm64", "chrome-headless-shell"),
        path.join(base, "chrome-headless-shell-mac-x64", "chrome-headless-shell"),
        path.join(base, "chrome-headless-shell-linux", "chrome-headless-shell"),
        path.join(base, "chrome-headless-shell-linux64", "chrome-headless-shell"),
        path.join(base, "chrome-linux", "headless_shell"),
      );
    }

    const chromiumDirs = entries
      .filter((d) => d.isDirectory() && d.name.startsWith("chromium-"))
      .map((d) => d.name)
      .sort()
      .reverse();
    for (const dirName of chromiumDirs) {
      const base = path.join(root, dirName);
      candidates.push(
        path.join(base, "chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
        path.join(base, "chrome-mac-x64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
        path.join(base, "chrome-linux", "chrome"),
        path.join(base, "chrome-linux64", "chrome"),
      );
    }
  }
  return candidates;
}

export function findBrowserBinary(opts = {}) {
  const candidates = [];
  if (process.env.CHROME_PATH) {
    candidates.push(process.env.CHROME_PATH);
  }
  candidates.push(...listPlaywrightBrowserCandidates());
  const pathDirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const binName of ["chrome-headless-shell", "google-chrome", "chromium", "chromium-browser"]) {
    for (const dir of pathDirs) {
      candidates.push(path.join(dir, binName));
    }
  }
  candidates.push(
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  );

  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }
  if (opts.allowMissing) {
    return null;
  }
  throw new Error(
    "No headless Chrome/Chromium binary found (checked CHROME_PATH, PATH, /Applications, /usr/bin, and ms-playwright caches)",
  );
}

export async function detectPlaywright() {
  try {
    const mod = await import("playwright-core");
    return { available: true, pkg: "playwright-core", mod };
  } catch {
    try {
      const mod = await import("playwright");
      return { available: true, pkg: "playwright", mod };
    } catch {
      return { available: false, pkg: null, mod: null };
    }
  }
}

function safeResolveUnder(baseDir, urlPath) {
  const cleanRel = urlPath.replace(/^\/+/, "");
  const resolvedBase = path.resolve(baseDir);
  const target = path.resolve(resolvedBase, cleanRel);
  if (target !== resolvedBase && !target.startsWith(resolvedBase + path.sep)) {
    return { forbidden: true, filePath: null };
  }
  return { forbidden: false, filePath: target };
}

export async function startStaticServer(opts = {}) {
  const rootMode = opts.rootMode || "overlay";
  const extraRoutes = typeof opts.extraRoutes === "function" ? opts.extraRoutes : null;

  const entryPath = path.join(DIST_DIR, "js-entry.js");
  if (!fs.existsSync(entryPath)) {
    throw new Error("dist/js-entry.js is missing; run racket scripts/build-browser.rkt first");
  }
  if (rootMode !== "overlay" && rootMode !== "dist") {
    throw new Error(`Invalid rootMode '${rootMode}' (expected 'overlay' or 'dist')`);
  }

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    if (extraRoutes && extraRoutes(req, res, reqUrl) === true) {
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(reqUrl.pathname || "/");
    } catch {
      res.writeHead(400, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end("Bad Request");
      return;
    }
    if (pathname === "/") {
      pathname = "/index.html";
    }

    if (pathname.startsWith("/api/")) {
      res.writeHead(404, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify({ ok: false, error: "Static sandbox origin" }));
      return;
    }

    const searchBases = [];
    if (rootMode === "dist") {
      searchBases.push(DIST_DIR);
    } else if (pathname === "/js-entry.js" || pathname.startsWith("/js/")) {
      searchBases.push(DIST_DIR);
    } else {
      searchBases.push(WEB_DIR, DIST_DIR);
    }

    let chosenPath = null;
    for (const base of searchBases) {
      const { forbidden, filePath } = safeResolveUnder(base, pathname);
      if (forbidden) {
        res.writeHead(403, {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end("Forbidden");
        return;
      }
      if (filePath && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        chosenPath = filePath;
        break;
      }
    }

    if (!chosenPath) {
      res.writeHead(404, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end("Not found");
      return;
    }

    const ext = path.extname(chosenPath).toLowerCase();
    const mime = MIME_TYPES[ext] || "application/octet-stream";
    const data = fs.readFileSync(chosenPath);
    res.writeHead(200, {
      "Content-Type": mime,
      "Content-Length": String(data.length),
      "Cache-Control": "no-store",
    });
    res.end(data);
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    server,
    port: addr.port,
    baseUrl,
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitForProcessExit(proc, timeoutMs) {
  if (proc.exitCode !== null || proc.signalCode !== null) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = (exited) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      proc.off("exit", onExit);
      resolve(exited);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    proc.once("exit", onExit);
  });
}

function connectCdpSocket(wsUrl) {
  if (typeof globalThis.WebSocket !== "function") {
    throw new Error("Node 24 global WebSocket is required for CDP driver");
  }
  return new Promise((resolve, reject) => {
    const ws = new globalThis.WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map();
    const sessionListeners = new Map();
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          ws.close();
        } catch {}
        reject(new Error(`Timed out connecting to CDP WebSocket ${wsUrl}`));
      }
    }, 10000);

    ws.addEventListener("open", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        send(method, params = {}, sessionId = undefined, timeoutMs = 15000) {
          if (ws.readyState !== globalThis.WebSocket.OPEN) {
            return Promise.reject(new Error(`CDP socket not open for ${method}`));
          }
          const id = nextId++;
          const msg = { id, method, params };
          if (sessionId) {
            msg.sessionId = sessionId;
          }
          return new Promise((res, rej) => {
            const cmdTimer = setTimeout(() => {
              pending.delete(id);
              rej(new Error(`CDP command '${method}' timed out after ${timeoutMs}ms`));
            }, timeoutMs);
            pending.set(id, {
              resolve: (val) => {
                clearTimeout(cmdTimer);
                res(val);
              },
              reject: (err) => {
                clearTimeout(cmdTimer);
                rej(err);
              },
            });
            ws.send(JSON.stringify(msg));
          });
        },
        onSessionEvent(sessionId, handler) {
          let set = sessionListeners.get(sessionId);
          if (!set) {
            set = new Set();
            sessionListeners.set(sessionId, set);
          }
          set.add(handler);
          return () => {
            set.delete(handler);
            if (set.size === 0) sessionListeners.delete(sessionId);
          };
        },
        close() {
          for (const [, waiter] of pending) {
            waiter.reject(new Error("CDP WebSocket closed"));
          }
          pending.clear();
          sessionListeners.clear();
          try {
            ws.close();
          } catch {}
        },
      });
    });

    ws.addEventListener("message", (event) => {
      let data;
      try {
        data = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (typeof data.id === "number") {
        const waiter = pending.get(data.id);
        if (!waiter) return;
        pending.delete(data.id);
        if (data.error) {
          waiter.reject(new Error(`CDP error ${data.error.code}: ${data.error.message}`));
        } else {
          waiter.resolve(data.result || {});
        }
        return;
      }
      if (data.method && data.sessionId) {
        const handlers = sessionListeners.get(data.sessionId);
        if (handlers) {
          for (const h of handlers) {
            try {
              h(data.method, data.params || {});
            } catch {}
          }
        }
      }
    });

    ws.addEventListener("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`CDP WebSocket error: ${err?.message || "connection failed"}`));
      }
    });
  });
}

function normalizeViewportSpec(viewport) {
  if (!viewport || viewport === "mobile") {
    return { width: 390, height: 844, deviceScaleFactor: 2, mobile: true };
  }
  if (viewport === "desktop") {
    return { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false };
  }
  return {
    width: Number(viewport.width) || 390,
    height: Number(viewport.height) || 844,
    deviceScaleFactor: Number(viewport.deviceScaleFactor) || (viewport.mobile ? 2 : 1),
    mobile: Boolean(viewport.mobile),
  };
}

function isExpected404Url(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl));
    return EXPECTED_STATIC_404_PROBES.has(parsed.pathname);
  } catch {
    return false;
  }
}

function createCdpPage(cdp, { baseUrl, browserContextId, targetId, sessionId, initialViewport, reducedMotion }) {
  const diagnostics = {
    consoleEvents: [],
    consoleErrors: [],
    pageErrors: [],
    logErrors: [],
    expectedProbe404s: [],
    unexpectedHttpErrors: [],
  };
  let currentViewport = normalizeViewportSpec(initialViewport);
  let closed = false;

  const unsubscribe = cdp.onSessionEvent(sessionId, (method, params) => {
    if (method === "Runtime.consoleAPICalled") {
      const text = (params.args || [])
        .map((a) => (a.value !== undefined ? String(a.value) : a.description || a.type || ""))
        .join(" ");
      const item = { type: params.type || "log", text };
      diagnostics.consoleEvents.push(item);
      if (params.type === "error") {
        diagnostics.consoleErrors.push(item);
      }
    } else if (method === "Runtime.exceptionThrown") {
      const det = params.exceptionDetails || {};
      const item = {
        text: det.text || "Uncaught exception",
        description: det.exception?.description || det.exception?.value || det.text || "",
      };
      diagnostics.pageErrors.push(item);
    } else if (method === "Log.entryAdded") {
      const entry = params.entry || {};
      if (entry.level === "error") {
        if (entry.url && isExpected404Url(entry.url) && /404/.test(String(entry.text || ""))) {
          return;
        }
        diagnostics.logErrors.push({
          level: entry.level,
          text: entry.text || "",
          source: entry.source || "",
          url: entry.url || "",
        });
      }
    } else if (method === "Network.responseReceived") {
      const resp = params.response || {};
      if (typeof resp.status === "number" && resp.status >= 400) {
        const record = {
          url: resp.url || "",
          status: resp.status,
          resourceType: params.type || "",
        };
        if (resp.status === 404 && isExpected404Url(resp.url)) {
          diagnostics.expectedProbe404s.push(record);
        } else {
          diagnostics.unexpectedHttpErrors.push(record);
        }
      }
    }
  });

  async function send(method, params = {}) {
    return cdp.send(method, params, sessionId);
  }

  async function evalFn(fnOrExpr, ...args) {
    const expression =
      typeof fnOrExpr === "function"
        ? `(${fnOrExpr.toString()})(...${JSON.stringify(args)})`
        : String(fnOrExpr);
    const res = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const det = res.exceptionDetails;
      const msg = det.exception?.description || det.text || "Runtime evaluation failed";
      throw new Error(msg);
    }
    return res.result?.value;
  }

  async function waitFor(predicateFn, opts = {}) {
    const timeoutMs = opts.timeoutMs ?? 8000;
    const intervalMs = opts.intervalMs ?? 50;
    const label = opts.label || "condition";
    const args = Array.isArray(opts.args) ? opts.args : [];
    const deadline = Date.now() + timeoutMs;
    let lastError = null;

    while (Date.now() <= deadline) {
      try {
        const val = await evalFn(predicateFn, ...args);
        if (val) return val;
      } catch (err) {
        lastError = err;
      }
      await sleep(intervalMs);
    }
    throw new assert.AssertionError({
      message: `Timed out waiting for ${label} after ${timeoutMs}ms${lastError ? ` (last error: ${lastError.message})` : ""}`,
    });
  }

  async function setViewport(viewport) {
    const vp = normalizeViewportSpec(viewport);
    currentViewport = vp;
    await send("Emulation.setDeviceMetricsOverride", {
      width: vp.width,
      height: vp.height,
      deviceScaleFactor: vp.deviceScaleFactor,
      mobile: vp.mobile,
      screenWidth: vp.width,
      screenHeight: vp.height,
      dontSetVisibleSize: false,
    });
    await send("Emulation.setTouchEmulationEnabled", {
      enabled: vp.mobile,
      maxTouchPoints: vp.mobile ? 5 : 1,
    });
    return vp;
  }

  async function setReducedMotion(reduced) {
    await send("Emulation.setEmulatedMedia", {
      features: [
        {
          name: "prefers-reduced-motion",
          value: reduced ? "reduce" : "no-preference",
        },
      ],
    });
  }

  let splashDisableScriptId = null;

  async function goto(urlPath = "/", opts = {}) {
    const targetUrl = /^https?:\/\//i.test(urlPath)
      ? urlPath
      : new URL(urlPath, baseUrl).href;
    const waitForApp = opts.waitForApp ?? true;
    const timeoutMs = opts.timeoutMs ?? 12000;
    const explicitSplash = /[?#&]splash=/i.test(String(urlPath));

    if (opts.allowSplash === true || explicitSplash) {
      if (splashDisableScriptId) {
        await send("Page.removeScriptToEvaluateOnNewDocument", {
          identifier: splashDisableScriptId,
        }).catch(() => {});
        splashDisableScriptId = null;
      }
    } else if (!splashDisableScriptId) {
      const added = await send("Page.addScriptToEvaluateOnNewDocument", {
        source: "globalThis.__LSL_DISABLE_SPLASH__ = true;",
      }).catch(() => null);
      splashDisableScriptId = added?.identifier || null;
    }

    await send("Page.navigate", { url: targetUrl });
    await waitFor(
      () => typeof document !== "undefined" && document.readyState === "complete",
      { timeoutMs, label: `document.readyState === complete (${urlPath})` },
    );
    if (waitForApp) {
      await waitFor(
        () => {
          const app = window.lslApp;
          if (!app?.getScene?.()?.room?.id) return false;
          if (typeof app.isBootReady === "function" && !app.isBootReady()) return false;
          const mode = app.getMode?.();
          if (mode !== "browse" && mode !== "adventure" && mode !== "wizard") return false;
          const paneSel =
            mode === "browse"
              ? "#browse-view"
              : mode === "wizard"
                ? "#wizard-view"
                : "#adventure-view";
          const pane = document.querySelector(paneSel);
          if (pane && (pane.inert || pane.hasAttribute("inert"))) return false;
          const pager = document.querySelector("#mode-pager");
          if (pager && pager.clientWidth > 0 && pager.scrollWidth > pager.clientWidth + 4) {
            const idx = ["browse", "adventure", "wizard"].indexOf(mode);
            if (idx >= 0 && Math.abs(pager.scrollLeft - idx * pager.clientWidth) > 2) {
              return false;
            }
          }
          return true;
        },
        { timeoutMs, label: `lslApp boot (${urlPath})` },
      );
      await evalFn(
        () =>
          new Promise((resolve) => {
            if (typeof requestAnimationFrame === "function") {
              requestAnimationFrame(() => requestAnimationFrame(resolve));
            } else {
              resolve();
            }
          }),
      );
    }
    if (opts.waitForSelector) {
      await waitFor(
        (sel) => Boolean(document.querySelector(sel)),
        { timeoutMs, args: [opts.waitForSelector], label: `selector ${opts.waitForSelector}` },
      );
    }
    await sleep(waitForApp ? 160 : 40);
  }

  async function resolveElementCenter(selector, label = null) {
    const res = await evalFn(async (sel) => {
      const el = document.querySelector(sel);
      if (!el) return { ok: false, reason: "element not found in DOM" };
      if (el.inert || el.closest("[inert]")) {
        return { ok: false, reason: "element is inside an inert container" };
      }
      const st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden") {
        return { ok: false, reason: `element is hidden (${st.display}/${st.visibility})` };
      }
      let r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) {
        return { ok: false, reason: `element has zero dimensions (${r.width}x${r.height})` };
      }
      const inViewport =
        r.top >= 0 &&
        r.left >= 0 &&
        r.bottom <= window.innerHeight &&
        r.right <= window.innerWidth;
      const hitAtCenter = inViewport
        ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        : null;
      const hittable = Boolean(hitAtCenter && (el === hitAtCenter || el.contains(hitAtCenter)));
      if (!inViewport || !hittable) {
        el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
        if (typeof requestAnimationFrame === "function") {
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) {
          return { ok: false, reason: `element has zero dimensions (${r.width}x${r.height})` };
        }
      }
      const vv = window.visualViewport;
      const scale = vv?.scale || 1;
      return {
        ok: true,
        x: (r.left + r.width / 2 - (vv?.offsetLeft || 0)) * scale,
        y: (r.top + r.height / 2 - (vv?.offsetTop || 0)) * scale,
        rect: {
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
          width: r.width,
          height: r.height,
        },
      };
    }, selector);

    if (!res?.ok) {
      throw new assert.AssertionError({
        message: `Element '${label || selector}' is not actionable: ${res?.reason || "unknown"}`,
      });
    }
    return res;
  }

  async function dispatchMouseClick(x, y) {
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
    await send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
    await sleep(40);
  }

  async function click(selector, opts = {}) {
    const info = await resolveElementCenter(selector, opts.label);
    await dispatchMouseClick(info.x, info.y);
    return info.rect;
  }

  async function tap(selector, opts = {}) {
    const info = await resolveElementCenter(selector, opts.label);
    if (currentViewport.mobile) {
      await send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: info.x, y: info.y, id: 1 }],
      });
      await send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await sleep(40);
    } else {
      await dispatchMouseClick(info.x, info.y);
    }
    return info.rect;
  }

  async function clickByMatch(selector, regexOrText, opts = {}) {
    const patternStr = regexOrText instanceof RegExp ? regexOrText.source : null;
    const patternFlags = regexOrText instanceof RegExp ? regexOrText.flags : null;
    const literalText = regexOrText instanceof RegExp ? null : String(regexOrText).toLowerCase();

    const info = await evalFn(
      async (sel, pStr, pFlags, lit) => {
        const re = pStr ? new RegExp(pStr, pFlags || "") : null;
        const openDialogs = Array.from(document.querySelectorAll("dialog[open]"));
        const modalDialog =
          openDialogs.reverse().find((d) => {
            try {
              return d.matches(":modal");
            } catch {
              return false;
            }
          }) || null;
        const nodes = Array.from(document.querySelectorAll(sel));
        for (const el of nodes) {
          if (el.inert || el.closest("[inert]")) continue;
          if (modalDialog && !modalDialog.contains(el)) continue;
          const st = getComputedStyle(el);
          if (st.display === "none" || st.visibility === "hidden") continue;
          const label = [
            el.textContent || "",
            el.getAttribute("aria-label") || "",
            el.getAttribute("title") || "",
          ].join(" ").trim();
          const matched = re ? re.test(label) : label.toLowerCase().includes(lit);
          if (!matched) continue;
          let r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          const inViewport =
            r.top >= 0 &&
            r.left >= 0 &&
            r.bottom <= window.innerHeight &&
            r.right <= window.innerWidth;
          const hitAtCenter = inViewport
            ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
            : null;
          const hittable = Boolean(
            hitAtCenter && (el === hitAtCenter || el.contains(hitAtCenter)),
          );
          if (!inViewport || !hittable) {
            el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
            if (typeof requestAnimationFrame === "function") {
              await new Promise((resolve) => requestAnimationFrame(resolve));
            }
            r = el.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) continue;
          }
          const vv = window.visualViewport;
          const scale = vv?.scale || 1;
          return {
            ok: true,
            x: (r.left + r.width / 2 - (vv?.offsetLeft || 0)) * scale,
            y: (r.top + r.height / 2 - (vv?.offsetTop || 0)) * scale,
            text: (el.textContent || "").trim(),
            rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
          };
        }
        return { ok: false, count: nodes.length };
      },
      selector,
      patternStr,
      patternFlags,
      literalText,
    );

    if (!info?.ok) {
      throw new assert.AssertionError({
        message: `Expected visible clickable element matching ${String(regexOrText)} under '${selector}' (${opts.label || "clickByMatch"}; scanned ${info?.count ?? 0} nodes)`,
      });
    }
    if ((opts.touch ?? currentViewport.mobile) && currentViewport.mobile) {
      await send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: info.x, y: info.y, id: 1 }],
      });
      await send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await sleep(40);
    } else {
      await dispatchMouseClick(info.x, info.y);
    }
    return info;
  }

  async function fill(selector, value, opts = {}) {
    const res = await evalFn((sel, val) => {
      const el = document.querySelector(sel);
      if (!el) return { ok: false, reason: "element not found" };
      if (el.inert || el.closest("[inert]")) return { ok: false, reason: "element is inert" };
      const st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden") {
        return { ok: false, reason: "element is hidden" };
      }
      el.focus();
      const strVal = String(val);
      if (el.tagName === "SELECT") {
        el.value = strVal;
      } else if (el.tagName === "TEXTAREA") {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
        if (setter) setter.call(el, strVal);
        else el.value = strVal;
      } else if (el.tagName === "INPUT") {
        if (el.type === "checkbox") {
          el.checked = Boolean(val);
        } else {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
          if (setter) setter.call(el, strVal);
          else el.value = strVal;
        }
      } else {
        el.value = strVal;
      }
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true, value: el.type === "checkbox" ? el.checked : el.value };
    }, selector, value);

    if (!res?.ok) {
      throw new assert.AssertionError({
        message: `Cannot fill '${opts.label || selector}': ${res?.reason || "unknown"}`,
      });
    }
    await sleep(30);
    return res.value;
  }

  async function type(selector, text, opts = {}) {
    await resolveElementCenter(selector, opts.label);
    await evalFn((sel) => {
      const el = document.querySelector(sel);
      el?.focus();
    }, selector);
    await send("Input.insertText", { text: String(text) });
    await evalFn((sel) => {
      const el = document.querySelector(sel);
      if (el) {
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }, selector);
    await sleep(30);
  }

  async function pressKey(keyName, opts = {}) {
    const def = KEY_DEFS[keyName] || {
      key: keyName,
      code: opts.code || keyName,
      keyCode: opts.keyCode || 0,
    };
    const modifiers = opts.shiftKey ? 8 : 0;
    await send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: def.key,
      code: def.code,
      windowsVirtualKeyCode: def.keyCode,
      nativeVirtualKeyCode: def.keyCode,
      modifiers,
      ...(def.text ? { text: def.text } : {}),
    });
    await send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: def.key,
      code: def.code,
      windowsVirtualKeyCode: def.keyCode,
      nativeVirtualKeyCode: def.keyCode,
      modifiers,
    });
    await sleep(50);
  }

  async function swipeTrack(selector, targetLeftPx, opts = {}) {
    const info = await evalFn((sel, leftPx, behavior) => {
      const el = document.querySelector(sel);
      if (!el) return { ok: false, reason: "track element not found" };
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return { ok: false, reason: "track has zero size" };
      const curLeft = el.scrollLeft;
      if (!behavior || behavior !== "touch-only") {
        el.scrollTo({ left: leftPx, behavior: "instant" });
      }
      return {
        ok: true,
        curLeft,
        scrollLeft: el.scrollLeft,
        rect: { left: r.left, top: r.top, width: r.width, height: r.height },
      };
    }, selector, targetLeftPx, opts.touch ? "touch-only" : "scroll");

    if (!info?.ok) {
      throw new assert.AssertionError({
        message: `swipeTrack('${selector}') failed: ${info?.reason || "unknown"}`,
      });
    }

    if (opts.touch) {
      const delta = targetLeftPx - info.curLeft;
      const startX = info.rect.left + info.rect.width * (delta > 0 ? 0.82 : 0.18);
      const endX = info.rect.left + info.rect.width * (delta > 0 ? 0.18 : 0.82);
      const y = info.rect.top + info.rect.height * 0.5;
      await send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: startX, y, id: 1 }],
      });
      const steps = 6;
      for (let i = 1; i <= steps; i += 1) {
        const x = startX + ((endX - startX) * i) / steps;
        await send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x, y, id: 1 }],
        });
        await sleep(16);
      }
      await send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
    }
    await sleep(opts.settleMs ?? 260);
  }

  async function scrollTo(selector, opts = {}) {
    const res = await evalFn((sel, left, top) => {
      const el = document.querySelector(sel);
      if (!el) return { ok: false, reason: "element not found" };
      el.scrollTo({
        ...(left !== null ? { left } : {}),
        ...(top !== null ? { top } : {}),
        behavior: "instant",
      });
      return { ok: true, scrollLeft: el.scrollLeft, scrollTop: el.scrollTop };
    }, selector, opts.left ?? null, opts.top ?? null);
    if (!res?.ok) {
      throw new assert.AssertionError({
        message: `scrollTo('${selector}') failed: ${res?.reason || "unknown"}`,
      });
    }
    await sleep(opts.settleMs ?? 150);
    return res;
  }

  async function goBack(settleMs = 150) {
    await evalFn(() => window.history.back());
    await sleep(settleMs);
  }

  async function getRect(selector, label = null) {
    const r = await evalFn((sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const box = el.getBoundingClientRect();
      return {
        left: box.left,
        top: box.top,
        right: box.right,
        bottom: box.bottom,
        width: box.width,
        height: box.height,
        x: box.x,
        y: box.y,
      };
    }, selector);
    if (!r) {
      throw new assert.AssertionError({
        message: `Expected element '${label || selector}' to exist for getRect`,
      });
    }
    return r;
  }

  async function getComputedStyle(selector, props = [], label = null) {
    const res = await evalFn((sel, propList) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const st = window.getComputedStyle(el);
      const out = {};
      for (const p of propList) {
        out[p] = p.includes("-") ? st.getPropertyValue(p) : st[p];
      }
      return out;
    }, selector, props);
    if (!res) {
      throw new assert.AssertionError({
        message: `Expected element '${label || selector}' to exist for getComputedStyle`,
      });
    }
    return res;
  }

  async function isInert(selector, label = null) {
    const res = await evalFn((sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      return Boolean(el.inert || el.hasAttribute("inert") || el.closest("[inert]"));
    }, selector);
    if (res === null) {
      throw new assert.AssertionError({
        message: `Expected element '${label || selector}' to exist for isInert`,
      });
    }
    return res;
  }

  async function exists(selector) {
    return Boolean(await evalFn((sel) => Boolean(document.querySelector(sel)), selector));
  }

  async function text(selector, label = null) {
    const res = await evalFn((sel) => {
      const el = document.querySelector(sel);
      if (!el) return { ok: false };
      return { ok: true, text: el.textContent ?? "" };
    }, selector);
    if (!res?.ok) {
      throw new assert.AssertionError({
        message: `Expected element '${label || selector}' to exist for text()`,
      });
    }
    return res.text;
  }

  async function captureScreenshot(opts = {}) {
    const res = await send("Page.captureScreenshot", {
      format: opts.format || "png",
      fromSurface: opts.fromSurface !== false,
    });
    return Buffer.from(String(res?.data || ""), "base64");
  }

  function getDiagnostics() {
    return {
      consoleEvents: [...diagnostics.consoleEvents],
      consoleErrors: [...diagnostics.consoleErrors],
      pageErrors: [...diagnostics.pageErrors],
      logErrors: [...diagnostics.logErrors],
      expectedProbe404s: [...diagnostics.expectedProbe404s],
      unexpectedHttpErrors: [...diagnostics.unexpectedHttpErrors],
    };
  }

  function assertClean(contextLabel = "browser page") {
    assert.deepEqual(
      diagnostics.pageErrors,
      [],
      `${contextLabel}: unexpected uncaught page errors: ${JSON.stringify(diagnostics.pageErrors)}`,
    );
    assert.deepEqual(
      diagnostics.consoleErrors,
      [],
      `${contextLabel}: unexpected console.error messages: ${JSON.stringify(diagnostics.consoleErrors)}`,
    );
    assert.deepEqual(
      diagnostics.unexpectedHttpErrors,
      [],
      `${contextLabel}: unexpected HTTP >= 400 responses: ${JSON.stringify(diagnostics.unexpectedHttpErrors)}`,
    );
  }

  async function close() {
    if (closed) return;
    closed = true;
    unsubscribe();
    try {
      await cdp.send("Target.disposeBrowserContext", { browserContextId }, undefined, 3000);
    } catch {
      try {
        await cdp.send("Target.closeTarget", { targetId }, undefined, 2000);
      } catch {}
    }
  }

  return {
    baseUrl,
    browserContextId,
    targetId,
    sessionId,
    setViewport,
    setReducedMotion,
    goto,
    eval: evalFn,
    waitFor,
    click,
    tap,
    clickByMatch,
    fill,
    type,
    pressKey,
    swipeTrack,
    scrollTo,
    goBack,
    getRect,
    getComputedStyle,
    isInert,
    exists,
    text,
    captureScreenshot,
    getDiagnostics,
    assertClean,
    close,
    async _init() {
      await send("Page.enable");
      await send("Runtime.enable");
      await send("Network.enable");
      await send("Log.enable");
      await send("DOM.enable");
      await setViewport(initialViewport);
      if (reducedMotion !== undefined) {
        await setReducedMotion(Boolean(reducedMotion));
      }
    },
  };
}

export async function launchCdpBrowser(opts = {}) {
  const binaryPath = opts.binaryPath || findBrowserBinary();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lsl-e2e-chrome-"));
  const args = [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    "--disable-background-networking",
    "--disable-extensions",
    "--mute-audio",
    "about:blank",
  ];

  const proc = spawn(binaryPath, args, {
    stdio: ["ignore", "pipe", "pipe"],
  });

  const emergencyKill = () => {
    try {
      proc.kill("SIGKILL");
    } catch {}
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  };
  process.once("exit", emergencyKill);

  let wsUrl = null;
  let cdp = null;
  const openPages = new Set();
  let closed = false;

  async function cleanup() {
    if (closed) return;
    closed = true;
    process.off("exit", emergencyKill);
    for (const p of [...openPages]) {
      try {
        await p.close();
      } catch {}
    }
    openPages.clear();
    if (cdp) {
      try {
        await cdp.send("Browser.close", {}, undefined, 1500);
      } catch {}
      cdp.close();
    }
    let exited = await waitForProcessExit(proc, 1200);
    if (!exited) {
      try {
        proc.kill("SIGTERM");
      } catch {}
      exited = await waitForProcessExit(proc, 1500);
    }
    if (!exited) {
      try {
        proc.kill("SIGKILL");
      } catch {}
      await waitForProcessExit(proc, 1500);
    }
    fs.rmSync(userDataDir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 50,
    });
  }

  try {
    wsUrl = await new Promise((resolve, reject) => {
      let stderrText = "";
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        reject(new Error(`Timed out waiting for DevTools WebSocket URL from ${binaryPath}. stderr:\n${stderrText}`));
      }, 12000);

      const onData = (chunk) => {
        stderrText += chunk.toString("utf8");
        const m = stderrText.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m && !done) {
          done = true;
          clearTimeout(timer);
          proc.stderr.off("data", onData);
          proc.off("exit", onExitEarly);
          resolve(m[1]);
        }
      };
      const onExitEarly = (code, signal) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(new Error(`Browser exited early (code=${code}, signal=${signal}). stderr:\n${stderrText}`));
      };
      proc.stderr.on("data", onData);
      proc.once("exit", onExitEarly);
      proc.once("error", (err) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(err);
      });
    });

    cdp = await connectCdpSocket(wsUrl);
  } catch (err) {
    await cleanup();
    throw err;
  }

  return {
    binaryPath,
    wsUrl,
    isAlive() {
      return !closed && proc.exitCode === null && !proc.killed;
    },
    async openPage(pageOpts = {}) {
      const { browserContextId } = await cdp.send("Target.createBrowserContext", {});
      const { targetId } = await cdp.send("Target.createTarget", {
        url: "about:blank",
        browserContextId,
      });
      const { sessionId } = await cdp.send("Target.attachToTarget", {
        targetId,
        flatten: true,
      });
      const page = createCdpPage(cdp, {
        baseUrl: pageOpts.baseUrl,
        browserContextId,
        targetId,
        sessionId,
        initialViewport: pageOpts.viewport || "mobile",
        reducedMotion: pageOpts.reducedMotion,
      });
      openPages.add(page);
      const origClose = page.close;
      page.close = async () => {
        openPages.delete(page);
        await origClose();
      };
      await page._init();
      return page;
    },
    close: cleanup,
  };
}

export async function openBrowserSession(opts = {}) {
  const server = await startStaticServer(opts);
  let browser;
  try {
    browser = await launchCdpBrowser(opts);
  } catch (err) {
    await server.close();
    throw err;
  }

  return {
    server,
    baseUrl: server.baseUrl,
    browser,
    async openPage(pageOpts = {}) {
      return browser.openPage({ baseUrl: server.baseUrl, ...pageOpts });
    },
    async close() {
      try {
        await browser.close();
      } finally {
        await server.close();
      }
    },
  };
}

const pooledSessions = new Map();
let poolEnabled = process.env.LSL_E2E_POOL === "1";

export function setBrowserPoolEnabled(enabled = true) {
  poolEnabled = Boolean(enabled);
}

export async function closePooledBrowserSessions() {
  const entries = [...pooledSessions.entries()];
  pooledSessions.clear();
  for (const [, session] of entries) {
    try {
      await session.close();
    } catch {}
  }
}

async function getOrCreatePooledSession(rootMode) {
  const key = rootMode || "overlay";
  const existing = pooledSessions.get(key);
  if (existing && existing.browser?.isAlive?.()) {
    return existing;
  }
  if (existing) {
    pooledSessions.delete(key);
    try {
      await existing.close();
    } catch {}
  }
  const created = await openBrowserSession({ rootMode: key });
  pooledSessions.set(key, created);
  return created;
}

export async function withBrowserPage(optsOrFn, maybeFn) {
  const opts = typeof optsOrFn === "function" ? {} : optsOrFn || {};
  const fn = typeof optsOrFn === "function" ? optsOrFn : maybeFn;
  if (typeof fn !== "function") {
    throw new Error("withBrowserPage requires a callback function");
  }
  const canPool = poolEnabled && typeof opts.extraRoutes !== "function" && opts.noPool !== true;
  if (!canPool) {
    const session = await openBrowserSession(opts);
    let page = null;
    try {
      page = await session.openPage(opts);
      if (opts.urlPath) {
        await page.goto(opts.urlPath, opts);
      }
      return await fn(page, session);
    } finally {
      try {
        if (page) await page.close();
      } finally {
        await session.close();
      }
    }
  }

  const rootMode = opts.rootMode || "overlay";
  let session = await getOrCreatePooledSession(rootMode);
  let page = null;
  try {
    try {
      page = await session.openPage(opts);
    } catch {
      pooledSessions.delete(rootMode);
      try {
        await session.close();
      } catch {}
      session = await getOrCreatePooledSession(rootMode);
      page = await session.openPage(opts);
    }
    if (opts.urlPath) {
      await page.goto(opts.urlPath, opts);
    }
    return await fn(page, session);
  } finally {
    if (page) {
      try {
        await page.close();
      } catch {}
    }
  }
}

export async function dryRunSmoke() {
  const webIndex = path.join(WEB_DIR, "index.html");
  if (!fs.existsSync(webIndex)) {
    throw new Error(`Expected browser index at ${webIndex}`);
  }
  const requiredMimes = [".html", ".js", ".mjs", ".css", ".json", ".webmanifest", ".svg", ".png", ".webp", ".woff2", ".lsl", ".mod"];
  for (const ext of requiredMimes) {
    if (!MIME_TYPES[ext]) {
      throw new Error(`Missing MIME type mapping for ${ext}`);
    }
  }
  const browserBinary = findBrowserBinary({ allowMissing: true });
  return {
    webIndexPresent: true,
    distBundlePresent: fs.existsSync(path.join(DIST_DIR, "js-entry.js")),
    mimeCount: Object.keys(MIME_TYPES).length,
    browserDetected: Boolean(browserBinary),
  };
}
