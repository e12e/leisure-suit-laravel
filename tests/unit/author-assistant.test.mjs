import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildAuthorPatchPrompt,
  deterministicAuthorPatch,
  proposeAuthorPatch,
  auditDomAccessibility,
  renderAuthorAssistantPanel,
} from "../../adapters/browser/web/author-assistant.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const modulePath = path.join(repoRoot, "adapters/browser/web/author-assistant.js");

function makeFakeElement(tag, ownerDoc) {
  const listeners = new Map();
  const attrs = new Map();
  const el = {
    tagName: String(tag).toUpperCase(),
    ownerDocument: ownerDoc,
    className: "",
    id: "",
    textContent: "",
    value: "",
    type: "",
    href: "",
    htmlFor: "",
    disabled: false,
    children: [],
    parentNode: null,
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        const child = typeof n === "string" ? ownerDoc.createTextNode(n) : n;
        child.parentNode = el;
        el.children.push(child);
      }
    },
    replaceChildren(...nodes) {
      el.children = [];
      el.append(...nodes);
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === "id") el.id = String(v);
      if (k === "class") el.className = String(v);
      if (k === "for") el.htmlFor = String(v);
      if (k === "type") el.type = String(v);
      if (k === "href") el.href = String(v);
      if (k === "disabled") el.disabled = true;
    },
    removeAttribute(k) {
      attrs.delete(k);
      if (k === "disabled") el.disabled = false;
    },
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    async dispatchEvent(ev) {
      const list = listeners.get(ev.type) || [];
      for (const fn of list) {
        await fn(ev);
      }
    },
    click() {
      return el.dispatchEvent({ type: "click", target: el });
    },
    querySelectorAll(selector) {
      const parts = String(selector)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const hits = [];
      const matchesOne = (node, sel) => {
        if (!node || typeof node !== "object" || node.nodeType === 3) return false;
        if (sel === "[role]") return node.getAttribute("role") !== null;
        if (sel.startsWith("#")) return node.id === sel.slice(1);
        if (sel.startsWith(".")) {
          return String(node.className || "").split(/\s+/).includes(sel.slice(1));
        }
        return String(node.tagName || "").toLowerCase() === sel.toLowerCase();
      };
      const walk = (node) => {
        for (const ch of node.children || []) {
          if (parts.some((p) => matchesOne(ch, p))) hits.push(ch);
          walk(ch);
        }
      };
      walk(el);
      return hits;
    },
  };
  return el;
}

function makeFakeDocument() {
  const doc = {
    createElement(tag) {
      return makeFakeElement(tag, doc);
    },
    createTextNode(text) {
      return { nodeType: 3, textContent: String(text), parentNode: null };
    },
  };
  doc.body = makeFakeElement("body", doc);
  return doc;
}

function h(doc, tag, attrs = {}, children = []) {
  const node = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, v);
  }
  for (const ch of children) {
    if (typeof ch === "string") {
      node.textContent += ch;
    } else if (ch) {
      node.append(ch);
    }
  }
  return node;
}

test("author-assistant.js contains zero unsafe DOM/code-execution primitives", () => {
  const src = fs.readFileSync(modulePath, "utf8");
  assert.doesNotMatch(src, /\binnerHTML\b/);
  assert.doesNotMatch(src, /\bouterHTML\b/);
  assert.doesNotMatch(src, /\binsertAdjacentHTML\b/);
  assert.doesNotMatch(src, /\beval\s*\(/);
  assert.doesNotMatch(src, /\bnew\s+Function\b/);
});

test("deterministicAuthorPatch handles talk page, locks, design switch, add room, and title/subtitle", () => {
  const base = [
    "#lang lsl",
    'Title is "Old Wiki".',
    'Design is "wikipedia".',
    "A WikiPage is a kind of thing.",
    'Home is a room at "/".',
  ].join("\n");

  const talk = deterministicAuthorPatch(base, "add talk page to WikiPage");
  assert.equal(talk.ok, true);
  assert.equal(talk.usedLlm, false);
  assert.ok(talk.source.includes("A WikiPage is talkable."));
  const talkAgain = deterministicAuthorPatch(talk.source, "add talk page to WikiPage");
  assert.equal(
    talkAgain.source.split("A WikiPage is talkable.").length - 1,
    1,
    "should not duplicate talkable declaration"
  );

  const lockRoute = deterministicAuthorPatch(base, 'lock editing on "/runbooks/*" to editors');
  assert.equal(lockRoute.ok, true);
  assert.ok(lockRoute.source.includes('Allow editors to update on "/runbooks/*".'));

  const lockRoom = deterministicAuthorPatch(base, "lock Runbooks to editors");
  assert.equal(lockRoom.ok, true);
  assert.ok(lockRoom.source.includes("Allow editors to update in Runbooks."));

  const zen = deterministicAuthorPatch(base, "use zen garden theme");
  assert.equal(zen.ok, true);
  assert.ok(zen.source.includes('Design is "zengarden".'));
  assert.ok(!zen.source.includes('Design is "wikipedia".'));

  const otherDesign = deterministicAuthorPatch(base, "switch design to corporate-wiki");
  assert.equal(otherDesign.ok, true);
  assert.ok(otherDesign.source.includes('Design is "corporate-wiki".'));

  const room = deterministicAuthorPatch(base, "add room Library at /library");
  assert.equal(room.ok, true);
  assert.ok(room.source.includes('Library is a room at "/library".'));

  const title = deterministicAuthorPatch(base, "set title to Field Notes");
  assert.equal(title.ok, true);
  assert.ok(title.source.includes('Title is "Field Notes".'));
  assert.ok(!title.source.includes('Title is "Old Wiki".'));

  const subtitle = deterministicAuthorPatch(base, 'set subtitle to "Daily Dispatch"');
  assert.equal(subtitle.ok, true);
  assert.ok(subtitle.source.includes('Subtitle is "Daily Dispatch".'));

  const miss = deterministicAuthorPatch(base, "do something totally custom");
  assert.equal(miss.ok, false);
});

test("buildAuthorPatchPrompt instructs translator-only #lang lsl output", () => {
  const prompt = buildAuthorPatchPrompt('#lang lsl\nTitle is "Demo".\n', "add room Yard at /yard");
  assert.ok(prompt.includes("#lang lsl"));
  assert.ok(prompt.includes("add room Yard at /yard"));
  assert.ok(prompt.toLowerCase().includes("do not include markdown fences"));
});

test("proposeAuthorPatch rejects compile failures and unsafe JS/SQL payloads, and formats valid patches", async () => {
  const base = '#lang lsl\nTitle is "Start".\nHome is a room at "/".\n';
  const okCompile = () => ({ ok: true, errors: [] });
  const okFormat = (src) => ({ ok: true, text: `/*fmt*/\n${src.trim()}\n`.replace("/*fmt*/\n", "") + "" });
  const canonicalFormat = (src) => ({ ok: true, text: src.trim().replace(/\n+/g, "\n\n") + "\n" });

  // Deterministic valid patch gets formatted
  const detRes = proposeAuthorPatch({
    currentSource: base,
    instruction: "set title to Formatted Title",
    compileLsl: okCompile,
    formatLsl: canonicalFormat,
  });
  assert.equal(detRes.ok, true);
  assert.equal(detRes.usedLlm, false);
  assert.equal(detRes.source, '#lang lsl\n\nTitle is "Formatted Title".\n\nHome is a room at "/".\n');

  // Compile failure rejected
  const failCompile = proposeAuthorPatch({
    currentSource: base,
    instruction: "set title to Broken",
    compileLsl: () => ({ ok: false, errors: [{ line: 2, column: 1, message: "Syntax error." }] }),
    formatLsl: okFormat,
  });
  assert.equal(failCompile.ok, false);
  assert.match(failCompile.errors[0], /Line 2:1 Syntax error\./);

  // Format failure rejected
  const failFormat = proposeAuthorPatch({
    currentSource: base,
    instruction: "set title to Unformattable",
    compileLsl: okCompile,
    formatLsl: () => ({ ok: false, error: "Formatter failed." }),
  });
  assert.equal(failFormat.ok, false);
  assert.equal(failFormat.errors[0], "Formatter failed.");

  // LLM <script> rejected even if compiler were permissive
  const scriptReject = proposeAuthorPatch({
    currentSource: base,
    instruction: "add fancy widget",
    compileLsl: okCompile,
    formatLsl: okFormat,
    llmTranslate: () => '#lang lsl\n<script>alert(1)</script>\n',
  });
  assert.equal(scriptReject.ok, false);
  assert.equal(scriptReject.usedLlm, true);
  assert.ok(scriptReject.errors.some((e) => /script/i.test(e)));

  // LLM DROP TABLE rejected
  const sqlReject = proposeAuthorPatch({
    currentSource: base,
    instruction: "purge everything",
    compileLsl: okCompile,
    formatLsl: okFormat,
    llmTranslate: () => '#lang lsl\nDROP TABLE users;\n',
  });
  assert.equal(sqlReject.ok, false);
  assert.equal(sqlReject.usedLlm, true);
  assert.ok(sqlReject.errors.some((e) => /DROP TABLE/i.test(e)));

  // Async LLM valid patch passes compileLsl + formatLsl
  const asyncOk = await proposeAuthorPatch({
    currentSource: base,
    instruction: "invent a conservatory",
    compileLsl: okCompile,
    formatLsl: canonicalFormat,
    llmTranslate: async () => `${base}Conservatory is a room at "/conservatory".\n`,
  });
  assert.equal(asyncOk.ok, true);
  assert.equal(asyncOk.usedLlm, true);
  assert.ok(asyncOk.source.includes('Conservatory is a room at "/conservatory".'));
});

test("auditDomAccessibility reports clean tree and catches broken landmarks/headings/alt/labels/buttons/lightbox", () => {
  const doc = makeFakeDocument();

  const clean = h(doc, "div", {}, [
    h(doc, "nav", {}, [h(doc, "a", { href: "/" }, ["Home"])]),
    h(doc, "main", {}, [
      h(doc, "h1", {}, ["Main Title"]),
      h(doc, "h2", {}, ["Section"]),
      h(doc, "img", { src: "hero.png", alt: "Hero photograph" }),
      h(doc, "img", { src: "spacer.png", alt: "", role: "presentation" }),
      h(doc, "label", { for: "email-field" }, ["Email"]),
      h(doc, "input", { id: "email-field", type: "email" }),
      h(doc, "button", { type: "button" }, ["Save"]),
      h(doc, "div", { class: "lightbox" }, [
        h(doc, "a", { href: "#", class: "lightbox-close", "aria-label": "Close lightbox" }, ["×"]),
      ]),
    ]),
    h(doc, "footer", {}, ["Footer text"]),
  ]);

  const cleanReport = auditDomAccessibility(clean);
  assert.equal(cleanReport.ok, true);
  assert.equal(cleanReport.errorCount, 0);
  assert.equal(cleanReport.warningCount, 0);
  assert.match(cleanReport.summary, /passed with 0 errors and 0 warnings/i);

  const broken = h(doc, "div", {}, [
    h(doc, "h1", {}, ["Title"]),
    h(doc, "h3", {}, ["Skipped h2"]),
    h(doc, "img", { src: "no-alt.png" }),
    h(doc, "img", { src: "empty-alt.png", alt: "" }),
    h(doc, "input", { id: "unlabeled", type: "text" }),
    h(doc, "button", { type: "button" }, []),
    h(doc, "a", { href: "/empty" }, []),
    h(doc, "div", { class: "lightbox" }, [
      h(doc, "a", { href: "#", class: "lightbox-close" }, []),
    ]),
  ]);

  const brokenReport = auditDomAccessibility(broken);
  assert.equal(brokenReport.ok, false);
  const codes = new Set(brokenReport.findings.map((f) => f.code));
  assert.ok(codes.has("missing-main-landmark"));
  assert.ok(codes.has("missing-nav-landmark"));
  assert.ok(codes.has("missing-contentinfo-landmark"));
  assert.ok(codes.has("heading-skip"));
  assert.ok(codes.has("img-missing-alt"));
  assert.ok(codes.has("img-empty-alt"));
  assert.ok(codes.has("control-missing-label"));
  assert.ok(codes.has("button-missing-name"));
  assert.ok(codes.has("link-missing-name"));
  assert.ok(codes.has("lightbox-close-missing-label"));

  // Minimal querySelectorAll-only mock (no children array)
  const qsaOnlyRoot = {
    querySelectorAll(sel) {
      if (sel === "main") return [{ tagName: "MAIN", getAttribute: () => null }];
      if (sel === "nav") return [{ tagName: "NAV", getAttribute: () => null }];
      if (sel === "footer") return [{ tagName: "FOOTER", getAttribute: () => null }];
      if (sel.includes("h1")) {
        return [
          { tagName: "H1", getAttribute: () => null, textContent: "A" },
          { tagName: "H3", getAttribute: () => null, textContent: "B" },
        ];
      }
      return [];
    },
  };
  const qsaReport = auditDomAccessibility(qsaOnlyRoot);
  assert.equal(qsaReport.ok, false);
  assert.ok(qsaReport.findings.some((f) => f.code === "heading-skip"));
});

test("renderAuthorAssistantPanel enforces validation gate before apply and speaks ARIA summary", async () => {
  const doc = makeFakeDocument();
  const container = doc.createElement("div");
  let currentSource = '#lang lsl\nTitle is "Initial".\nHome is a room at "/".\n';
  const applied = [];
  const spoken = [];

  const auditRoot = h(doc, "div", {}, [
    h(doc, "nav", {}, [h(doc, "a", { href: "/" }, ["Home"])]),
    h(doc, "main", {}, [h(doc, "h1", {}, ["Heading"])]),
    h(doc, "footer", {}, ["Foot"]),
  ]);

  const panel = renderAuthorAssistantPanel(container, {
    doc,
    getSource: () => currentSource,
    onApplySource: (nextSrc) => {
      currentSource = nextSrc;
      applied.push(nextSrc);
    },
    compileLsl: (src) =>
      src.includes("BADSYNTAX")
        ? { ok: false, errors: [{ line: 1, column: 1, message: "Bad syntax." }] }
        : { ok: true, errors: [] },
    formatLsl: (src) => ({ ok: true, text: src.trim() + "\n" }),
    getAuditRoot: () => auditRoot,
    speakText: (text) => spoken.push(text),
  });

  const status = container.querySelectorAll(".author-assistant-status")[0];
  assert.equal(status.getAttribute("role"), "status");
  assert.equal(status.getAttribute("aria-live"), "polite");

  const applyBtn = container.querySelectorAll(".author-assistant-apply-btn")[0];
  const input = container.querySelectorAll("#author-assistant-instruction")[0];
  assert.equal(applyBtn.disabled, true);

  // Rejected proposal keeps apply disabled
  input.value = "set title to BADSYNTAX";
  panel.propose();
  assert.equal(applyBtn.disabled, true);
  assert.equal(panel.apply(), false);
  assert.equal(applied.length, 0);

  // Valid proposal enables apply
  input.value = "set title to Revised";
  panel.propose();
  assert.equal(applyBtn.disabled, false);
  await applyBtn.click();
  assert.equal(applied.length, 1);
  assert.ok(currentSource.includes('Title is "Revised".'));
  assert.equal(applyBtn.disabled, true);

  // ARIA audit + Speak Summary
  const report = panel.audit();
  assert.equal(report.ok, true);
  assert.equal(panel.speakSummary(), true);
  assert.equal(spoken.length, 1);
  assert.equal(spoken[0], report.summary);
});
