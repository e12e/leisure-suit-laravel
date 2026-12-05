import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";

import {
  MAX_MOD_BYTES,
  isGzipBuffer,
  decodeMaybeGzipModBuffer,
} from "../../adapters/browser/web/mod-parser.js";
import {
  MODLAND_PROTRACKER_ROOT,
  AMP_ARCHIVE_URL,
  normalizeArchiveSubpath,
  buildModlandUrl,
  parseModlandDirectoryHtml,
  createModBrowserController,
} from "../../adapters/browser/web/mod-browser.js";

function makeMinimalModBytes(title = "TEST TRACK") {
  // Valid 31-sample 1-pattern M.K. module = 1084 + 1024 = 2108 bytes
  const buf = new Uint8Array(2108);
  for (let i = 0; i < title.length && i < 20; i += 1) {
    buf[i] = title.charCodeAt(i);
  }
  buf[950] = 1; // songLength = 1
  buf[951] = 127;
  // M.K. at offset 1080
  buf[1080] = 0x4d;
  buf[1081] = 0x2e;
  buf[1082] = 0x4b;
  buf[1083] = 0x2e;
  return buf;
}

function makeMiniDom() {
  const doc = {
    createElement: (tag) => new El(tag),
  };
  class El {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.attributes = new Map();
      this.listeners = new Map();
      this._text = "";
      this.open = false;
      this.value = "";
      this.type = "";
      this.href = "";
      this.target = "";
      this.rel = "";
      this.className = "";
      this.id = "";
      this.disabled = false;
      this.hidden = false;
      this.dataset = {};
    }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map((c) => c.textContent).join("");
    }
    set textContent(v) {
      this.children = [];
      this._text = String(v ?? "");
    }
    append(...nodes) {
      for (const n of nodes) {
        if (n && typeof n === "object") this.children.push(n);
      }
    }
    replaceChildren(...nodes) {
      this.children = [];
      this._text = "";
      this.append(...nodes);
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
    }
    getAttribute(k) {
      return this.attributes.get(k) ?? null;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    async dispatch(type) {
      for (const fn of this.listeners.get(type) || []) {
        await fn({ type, target: this, preventDefault() {} });
      }
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children) {
          if (sel.startsWith("#") && c.id === sel.slice(1)) out.push(c);
          else if (sel.startsWith(".") && c.className.split(/\s+/).includes(sel.slice(1))) out.push(c);
          else if (c.tagName === sel.toUpperCase()) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    showModal() {
      this.open = true;
    }
    close() {
      this.open = false;
    }
  }
  return doc;
}

test("decodeMaybeGzipModBuffer passes raw .mod bytes and decompresses gzipped .mod.gz bytes", async () => {
  const raw = makeMinimalModBytes("RAW MODULE");
  assert.equal(isGzipBuffer(raw), false);
  const passThrough = await decodeMaybeGzipModBuffer(raw);
  assert.deepEqual(passThrough, raw);

  const gz = new Uint8Array(gzipSync(raw));
  assert.equal(isGzipBuffer(gz), true);
  const inflated = await decodeMaybeGzipModBuffer(gz);
  assert.deepEqual(inflated, raw);

  await assert.rejects(
    () => decodeMaybeGzipModBuffer(gz, { maxBytes: 1024 }),
    /limit|exceeds|large/i,
  );
});

test("normalizeArchiveSubpath and buildModlandUrl block traversal and unsafe URLs", () => {
  assert.equal(normalizeArchiveSubpath(""), "");
  assert.equal(normalizeArchiveSubpath("4-Mat/"), "4-Mat");
  assert.equal(normalizeArchiveSubpath("A. J. Fox"), "A. J. Fox");

  for (const bad of [
    "..",
    "../secret",
    "4-Mat/../etc",
    "a\\b",
    "https://evil.com/x.mod",
    "//evil.com/x.mod",
    "javascript:alert(1)",
    "bad\u0000name",
  ]) {
    assert.throws(() => normalizeArchiveSubpath(bad), /Invalid|Unsafe/i);
  }

  assert.equal(buildModlandUrl("", true), MODLAND_PROTRACKER_ROOT);
  assert.equal(
    buildModlandUrl("A. J. Fox", true),
    `${MODLAND_PROTRACKER_ROOT}A.%20J.%20Fox/`,
  );
  assert.equal(
    buildModlandUrl("4-Mat/amiga memories.mod", false),
    `${MODLAND_PROTRACKER_ROOT}4-Mat/amiga%20memories.mod`,
  );
});

test("parseModlandDirectoryHtml parses nginx fancyindex folders and .mod/.mod.gz files safely", () => {
  const sampleHtml = `
    <table id="list"><tbody>
      <tr><td class="link"><a href="../">Parent directory/</a></td><td class="size">-</td></tr>
      <tr><td class="link"><a href="?C=N&amp;O=D">Sort</a></td><td class="size">-</td></tr>
      <tr><td class="link"><a href="https://evil.com/payload.mod">evil.mod</a></td><td class="size">999</td></tr>
      <tr><td class="link"><a href="4-Mat/" title="4-Mat">4-Mat/</a></td><td class="size">-</td></tr>
      <tr><td class="link"><a href="A.%20J.%20Fox/" title="A. J. Fox">A. J. Fox/</a></td><td class="size">-</td></tr>
      <tr><td class="link"><a href="amiga%20memories.mod">amiga memories.mod</a></td><td class="size">15046</td></tr>
      <tr><td class="link"><a href="classic.mod.gz">classic.mod.gz</a></td><td class="size">8100</td></tr>
      <tr><td class="link"><a href="readme.txt">readme.txt</a></td><td class="size">400</td></tr>
    </tbody></table>
  `;
  const parsed = parseModlandDirectoryHtml(sampleHtml, "");
  assert.deepEqual(
    parsed.dirs.map((d) => ({ name: d.name, subpath: d.subpath, url: d.url })),
    [
      { name: "4-Mat", subpath: "4-Mat", url: `${MODLAND_PROTRACKER_ROOT}4-Mat/` },
      { name: "A. J. Fox", subpath: "A. J. Fox", url: `${MODLAND_PROTRACKER_ROOT}A.%20J.%20Fox/` },
    ],
  );
  assert.deepEqual(
    parsed.files.map((f) => ({ name: f.name, subpath: f.subpath, sizeLabel: f.sizeLabel })),
    [
      { name: "amiga memories.mod", subpath: "amiga memories.mod", sizeLabel: "15 KB" },
      { name: "classic.mod.gz", subpath: "classic.mod.gz", sizeLabel: "8 KB" },
    ],
  );
});

test("createModBrowserController filters, navigates into composer folder, and loads .mod into tracker", async () => {
  const doc = makeMiniDom();
  const dialogEl = doc.createElement("dialog");
  dialogEl.id = "mod-browser-dialog";
  const headerEl = doc.createElement("div");
  const titleEl = doc.createElement("h2");
  titleEl.id = "mod-browser-dialog-title";
  const closeBtnEl = doc.createElement("button");
  closeBtnEl.id = "mod-browser-close-btn";
  headerEl.append(titleEl, closeBtnEl);
  const bodyEl = doc.createElement("div");
  bodyEl.id = "mod-browser-body";
  dialogEl.append(headerEl, bodyEl);

  const modBytes = makeMinimalModBytes("AMIGA MEMORIES");
  const loaded = [];
  const announced = [];
  const fakeTracker = {
    loadModArrayBuffer: async (bytes, name, opts) => {
      loaded.push({ bytes: new Uint8Array(bytes), name, opts });
    },
  };
  const fakeApp = {
    announce: (msg) => announced.push(msg),
  };

  const rootHtml = `
    <table id="list"><tbody>
      <tr><td class="link"><a href="4-Mat/">4-Mat/</a></td><td class="size">-</td></tr>
      <tr><td class="link"><a href="Jester/">Jester/</a></td><td class="size">-</td></tr>
    </tbody></table>
  `;
  const authorHtml = `
    <table id="list"><tbody>
      <tr><td class="link"><a href="amiga%20memories.mod">amiga memories.mod</a></td><td class="size">2108</td></tr>
    </tbody></table>
  `;

  const fetchImpl = async (url) => {
    if (url === MODLAND_PROTRACKER_ROOT) {
      return { ok: true, status: 200, text: async () => rootHtml };
    }
    if (url === `${MODLAND_PROTRACKER_ROOT}4-Mat/`) {
      return { ok: true, status: 200, text: async () => authorHtml };
    }
    if (url === `${MODLAND_PROTRACKER_ROOT}4-Mat/amiga%20memories.mod`) {
      return {
        ok: true,
        status: 200,
        headers: { get: () => String(modBytes.length) },
        arrayBuffer: async () => modBytes.buffer.slice(modBytes.byteOffset, modBytes.byteOffset + modBytes.byteLength),
      };
    }
    return { ok: false, status: 404, text: async () => "" };
  };

  const ctrl = createModBrowserController({
    dialogEl,
    tracker: fakeTracker,
    app: fakeApp,
    fetchImpl,
    doc,
  });

  await ctrl.open();
  assert.equal(dialogEl.open, true);

  // Verify external AMP notice link is present
  const links = bodyEl.querySelectorAll("a");
  assert.ok(links.some((a) => a.href === AMP_ARCHIVE_URL));

  // Filter by letter J -> only Jester
  const letterBtns = bodyEl.querySelectorAll("button").filter((b) => b.dataset.letter === "J");
  assert.equal(letterBtns.length, 1);
  await letterBtns[0].dispatch("click");
  let dirBtns = bodyEl.querySelectorAll("button").filter((b) => b.dataset.dirSubpath);
  assert.deepEqual(dirBtns.map((b) => b.dataset.dirSubpath), ["Jester"]);

  // Reset to All and click into 4-Mat
  const allBtn = bodyEl.querySelectorAll("button").find((b) => b.dataset.letter === "ALL");
  await allBtn.dispatch("click");
  dirBtns = bodyEl.querySelectorAll("button").filter((b) => b.dataset.dirSubpath);
  assert.equal(dirBtns.length, 2);
  await dirBtns[0].dispatch("click");

  // Track button inside 4-Mat should download and pass to tracker.loadModArrayBuffer
  const fileBtns = bodyEl.querySelectorAll("button").filter((b) => b.dataset.fileSubpath);
  assert.equal(fileBtns.length, 1);
  assert.equal(fileBtns[0].dataset.fileSubpath, "4-Mat/amiga memories.mod");
  await fileBtns[0].dispatch("click");

  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].name, "amiga memories.mod");
  assert.equal(loaded[0].opts.autoplay, true);
  assert.deepEqual(loaded[0].bytes, modBytes);
  assert.ok(MAX_MOD_BYTES >= 4 * 1024 * 1024);
  assert.ok(announced.length >= 1);
});

test("createModBrowserController surfaces HTTP errors cleanly", async () => {
  const doc = makeMiniDom();
  const dialogEl = doc.createElement("dialog");
  const bodyEl = doc.createElement("div");
  bodyEl.id = "mod-browser-body";
  dialogEl.append(bodyEl);

  const ctrl = createModBrowserController({
    dialogEl,
    tracker: { loadModArrayBuffer: async () => {} },
    fetchImpl: async () => ({ ok: false, status: 503, text: async () => "" }),
    doc,
  });
  await ctrl.open();
  const statusEl = bodyEl.querySelector("#mod-browser-status");
  assert.ok(statusEl.textContent.includes("503"));
});
