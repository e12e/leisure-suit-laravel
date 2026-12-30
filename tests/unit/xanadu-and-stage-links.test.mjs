import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  extractXanaduNodes,
  parseXanaduWikilink,
  renderMarkdown,
  renderMarkdownDom,
} from "../../adapters/browser/web/modes/markdown.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

function makeMiniDom() {
  class El {
    constructor(tag, doc) {
      this.tagName = tag.toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.attributes = new Map();
      this.listeners = new Map();
      this.dataset = {};
      this.className = "";
      this.href = "";
      this.src = "";
      this.alt = "";
      this.type = "";
      this._text = "";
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
        if (n && typeof n === "object") {
          this.children.push(n);
        } else if (n !== undefined && n !== null) {
          this.children.push({ tagName: "#TEXT", textContent: String(n), children: [] });
        }
      }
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
    dispatch(type, ev = {}) {
      for (const fn of this.listeners.get(type) || []) {
        fn({ type, target: this, preventDefault() {}, ...ev });
      }
    }
    findAll(pred) {
      const out = [];
      const walk = (node) => {
        if (pred(node)) out.push(node);
        for (const ch of node.children || []) {
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
  }
  const doc = {
    createElement: (tag) => new El(tag, doc),
    createTextNode: (txt) => ({ tagName: "#TEXT", textContent: String(txt ?? ""), children: [] }),
  };
  return doc;
}

test("parseXanaduWikilink and extractXanaduNodes parse transclude & stage links strictly", () => {
  const tr = parseXanaduWikilink(
    "transclude:@ada_lovelace/botanical-lab/p/fern-notes@v2#sha256=" + "a".repeat(64),
  );
  assert.ok(tr);
  assert.equal(tr.kind, "xanadu-transclude");
  assert.equal(tr.handle, "ada_lovelace");
  assert.equal(tr.siteSlug, "botanical-lab");
  assert.equal(tr.recordSlug, "fern-notes");
  assert.equal(tr.version, 2);
  assert.equal(tr.sha256, "a".repeat(64));

  const st = parseXanaduWikilink("world:@ada_lovelace/botanical-lab/greenhouse|Enter Greenhouse");
  assert.ok(st);
  assert.equal(st.kind, "stage-link");
  assert.equal(st.handle, "ada_lovelace");
  assert.equal(st.siteSlug, "botanical-lab");
  assert.equal(st.roomSlug, "greenhouse");
  assert.equal(st.label, "Enter Greenhouse");

  assert.equal(parseXanaduWikilink("transclude:@ada/slug/p/rec@v1|pipe-not-allowed"), null);
  assert.equal(parseXanaduWikilink("transclude:@bad handle/slug/p/rec@v1"), null);
  assert.equal(parseXanaduWikilink("world:@ada/slug/bad/nested"), null);

  const md = [
    "Lead [[transclude:@ada_lovelace/botanical-lab/p/fern-notes@v1]]",
    "Portal [[world:@ada_lovelace/botanical-lab/greenhouse]]",
    "Normal [[wiki-page]]",
  ].join("\n");
  const nodes = extractXanaduNodes(md);
  assert.equal(nodes.length, 2);
  assert.equal(nodes[0].kind, "xanadu-transclude");
  assert.equal(nodes[1].kind, "stage-link");
});

test("renderMarkdown and renderMarkdownDom render attribution, update button, mismatch, tombstone, and stage portal", () => {
  const md = [
    "[[transclude:@grace/garden/p/guide@v1]]",
    "",
    "[[transclude:@grace/garden/p/quarantined-note@v1]]",
    "",
    "[[transclude:@grace/garden/p/hashed-note@v1#sha256=" + "b".repeat(64) + "]]",
    "",
    "[[world:@grace/garden/conservatory|Conservatory Stage]]",
  ].join("\n");

  const pageIndex = [
    {
      xanaduSource: "@grace/garden/p/guide@v1",
      latestVersion: 3,
      properties: { body: "Pinning v1 content.<script>alert(1)</script>" },
    },
    {
      xanaduSource: "@grace/garden/p/quarantined-note@v1",
      status: "quarantined",
      properties: { body: "Blocked payload" },
    },
    {
      xanaduSource: "@grace/garden/p/hashed-note@v1",
      sha256: "c".repeat(64),
      properties: { body: "Mismatched body" },
    },
  ];

  const html = renderMarkdown(md, pageIndex);
  assert.equal(html.includes("<script"), false);
  assert.ok(html.includes("xanadu-origin-badge"));
  assert.ok(html.includes("Update to v3"));
  assert.ok(html.includes("xanadu-tombstone"));
  assert.equal(html.includes("Blocked payload"), false);
  assert.ok(html.includes("xanadu-hash-mismatch"));
  assert.ok(html.includes("stage-portal-link"));
  assert.ok(html.includes("Conservatory Stage"));

  const doc = makeMiniDom();
  const originClicks = [];
  const updateClicks = [];
  const stageClicks = [];

  const domRoot = renderMarkdownDom(doc, md, pageIndex, {
    onXanaduOrigin: (tok, st) => originClicks.push({ tok, st }),
    onXanaduUpdate: (tok, latestVer) => updateClicks.push({ tok, latestVer }),
    onStageLink: (tok) => stageClicks.push(tok),
  });

  const updateBtns = domRoot.findAll((el) => el.className === "xanadu-update-btn");
  assert.equal(updateBtns.length, 1);
  updateBtns[0].dispatch("click");
  assert.equal(updateClicks.length, 1);
  assert.equal(updateClicks[0].latestVer, 3);

  const originLinks = domRoot.findAll((el) => el.className === "xanadu-origin-badge");
  assert.equal(originLinks.length, 3);
  originLinks[0].dispatch("click");
  assert.equal(originClicks.length, 1);

  const stageBtns = domRoot.findAll((el) => el.className === "stage-portal-link");
  assert.equal(stageBtns.length, 1);
  stageBtns[0].dispatch("click");
  assert.equal(stageClicks.length, 1);
  assert.equal(stageClicks[0].roomSlug, "conservatory");
});

test("Browser adapters maintain zero innerHTML, zero remote script execution, and Portal Return stack support", () => {
  for (const rel of [
    "adapters/browser/web/modes/markdown.js",
    "adapters/browser/web/computer-ui.js",
    "adapters/browser/web/app.js",
    "adapters/browser/web/audio-quick.js",
  ]) {
    const raw = fs.readFileSync(path.join(repoRoot, rel), "utf8");
    const codeOnly = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    assert.equal(/\binnerHTML\b/.test(codeOnly), false, `${rel} must not use innerHTML`);
    assert.equal(/\binsertAdjacentHTML\b/.test(codeOnly), false, `${rel} must not use insertAdjacentHTML`);
    assert.equal(/\bdocument\.write\b/.test(codeOnly), false, `${rel} must not use document.write`);
    assert.equal(/\beval\s*\(/.test(codeOnly), false, `${rel} must not call eval(`);
  }

  const appSrc = fs.readFileSync(path.join(repoRoot, "adapters/browser/web/app.js"), "utf8");
  assert.ok(appSrc.includes("enterStagePortal"), "app.js missing enterStagePortal");
  assert.ok(appSrc.includes("returnFromStagePortal"), "app.js missing returnFromStagePortal");
  assert.ok(appSrc.includes("stage-portal-return-btn"), "app.js missing stage-portal-return-btn wiring");
});
