import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as entry from "../../dist/js-entry.js";
import {
  SANDBOX_STORAGE_KEY,
  buildStandaloneHtmlSnapshot,
  createSandboxRunner,
  extractLessonSpecFromThing,
  loadSandboxProgress,
  renderLslSandbox,
  resetSandboxProgress,
  runSandboxCheck,
  saveSandboxProgress,
} from "../../adapters/browser/web/lsl-sandbox.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    _map: map,
  };
}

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
    download: "",
    placeholder: "",
    rows: 0,
    disabled: false,
    dataset: {},
    style: {},
    children: [],
    parentNode: null,
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        const child =
          typeof n === "string" ? ownerDoc.createTextNode(n) : n;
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
    querySelector(sel) {
      return el.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      const hits = [];
      const match = (node) => {
        if (!node || typeof node !== "object" || node.nodeType === 3) return false;
        if (sel.startsWith("#")) return node.id === sel.slice(1);
        if (sel.startsWith(".")) {
          const classes = String(node.className || "").split(/\s+/);
          return classes.includes(sel.slice(1));
        }
        return String(node.tagName || "").toLowerCase() === sel.toLowerCase();
      };
      const walk = (node) => {
        for (const ch of node.children || []) {
          if (match(ch)) hits.push(ch);
          walk(ch);
        }
      };
      walk(el);
      return hits;
    },
    click() {
      return el.dispatchEvent({ type: "click", target: el });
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
      return { nodeType: 3, textContent: String(text), children: [] };
    },
  };
  return doc;
}

function getWorkshopLessons() {
  const st = entry.initWorld("webapp-tutorial");
  const scene = entry.getScene(st);
  const lessons = (scene.allThings || [])
    .filter((t) => String(t?.kind || "").toLowerCase() === "lesson")
    .map((t) => extractLessonSpecFromThing(t))
    .filter(Boolean)
    .sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
  return lessons;
}

test("all 6 Lesson records live inside webapp-tutorial.lsl and fail starter / pass solution", () => {
  const lessons = getWorkshopLessons();
  assert.equal(lessons.length, 6, "Expected 6 Lesson records in webapp-tutorial world");

  for (const lesson of lessons) {
    assert.ok(lesson.starterSource.trim(), `${lesson.id} missing starter-lsl`);
    assert.ok(lesson.solutionSource.trim(), `${lesson.id} missing solution-lsl`);
    const starterRes = runSandboxCheck(lesson.checkKind, entry, lesson.starterSource);
    assert.equal(starterRes.ok, false, `Expected starter to fail for ${lesson.id}`);
    const solRes = runSandboxCheck(lesson.checkKind, entry, lesson.solutionSource);
    assert.equal(solRes.ok, true, `Expected solution to pass for ${lesson.id}: ${solRes.message}`);
  }
});

test("generic custom record with check-kind 'compile' works without hardcoded lessons", () => {
  const customThing = {
    id: "custom-demo",
    name: "Custom Demo",
    properties: {
      slug: "custom-demo",
      title: "Custom Demo",
      "starter-lsl": '#lang lsl\n\nTitle is "Custom".\nHome is a room at "/".\nThe player starts in Home.\n',
    },
  };
  const spec = extractLessonSpecFromThing(customThing);
  assert.equal(spec.checkKind, "compile");
  const res = runSandboxCheck(spec.checkKind, entry, spec.starterSource);
  assert.equal(res.ok, true);
});

test("sandbox progress persists in localStorage and resets cleanly", () => {
  const storage = makeMemoryStorage();
  const initial = loadSandboxProgress(storage);
  assert.deepEqual(initial.completed, []);
  saveSandboxProgress(
    { completed: ["rooms-are-routes"], drafts: { "rooms-are-routes": "#lang lsl\n" }, activeLessonId: "rooms-are-routes" },
    storage,
  );
  assert.ok(storage._map.has(SANDBOX_STORAGE_KEY));
  const reloaded = loadSandboxProgress(storage);
  assert.deepEqual(reloaded.completed, ["rooms-are-routes"]);
  assert.equal(reloaded.drafts["rooms-are-routes"], "#lang lsl\n");
  const cleared = resetSandboxProgress(storage);
  assert.deepEqual(cleared.completed, []);
  assert.equal(storage._map.has(SANDBOX_STORAGE_KEY), false);
});

test("renderLslSandbox renders split-pane controls, zero-JS HTML snapshot, and avoids innerHTML", async () => {
  const lessons = getWorkshopLessons();
  const storage = makeMemoryStorage();
  const doc = makeFakeDocument();
  const host = doc.createElement("div");
  const runner = createSandboxRunner(lessons[0], { storage, runtimeApi: entry });
  const handle = renderLslSandbox(host, { doc, lessonSpec: lessons[0], runner });
  assert.ok(handle);
  assert.ok(host.querySelector("#sandbox-compile-check-btn"));
  assert.ok(host.querySelector("#sandbox-solution-btn"));
  assert.ok(host.querySelector("#sandbox-reset-btn"));

  const solRes = await runner.compileAndCheck(lessons[0].solutionSource);
  assert.equal(solRes.ok, true);
  assert.equal(runner.isCompleted(), true);

  const html = buildStandaloneHtmlSnapshot({
    blueprint: solRes.blueprint,
    scene: solRes.scene,
    markdownToHtml: entry.markdownToHtml,
    buildTalMetalContext: entry.buildTalMetalContext,
    renderSiteWithTalMetal: entry.renderSiteWithTalMetal,
  });
  assert.match(html, /^<!doctype html>/i);
  assert.equal(/<script\b/i.test(html), false);

  // Verify targeted DOM patching preserves editor DOM identity across Hint/Compile/lens toggles.
  const editorBefore = host.querySelector("#sandbox-lsl-editor");
  const hintBtn = host.querySelector("#sandbox-hint-btn");
  if (hintBtn) await hintBtn.click();
  await host.querySelector("#sandbox-compile-check-btn").click();
  handle.redraw();
  const editorAfter = host.querySelector("#sandbox-lsl-editor");
  assert.ok(editorBefore && editorAfter);
  assert.equal(editorBefore, editorAfter, "draw() must preserve editor DOM element identity");

  const src = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/lsl-sandbox.js"),
    "utf8",
  );
  assert.equal(/innerHTML|outerHTML/.test(src), false, "lsl-sandbox.js must not use innerHTML/outerHTML");
});

test("sandbox.css stacks cleanly on mobile and webapp-tutorial.lsl defines all 6 lessons", () => {
  const css = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/styles/sandbox.css"),
    "utf8",
  );
  assert.match(css, /@media\s*\(max-width:\s*900px\)/);
  assert.match(css, /grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  const lsl = fs.readFileSync(path.join(repoRoot, "examples/webapp-tutorial.lsl"), "utf8");
  assert.ok(lsl.includes('slug "rooms-are-routes"'));
  assert.ok(lsl.includes('slug "splash-and-export"'));
});
