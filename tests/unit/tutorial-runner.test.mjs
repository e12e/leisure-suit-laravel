import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as jsEntry from "../../dist/js-entry.js";
import {
  LESSONS,
  TUTORIAL_STORAGE_KEY,
  buildStandaloneHtmlSnapshot,
  createTutorialRunner,
  loadTutorialProgress,
  resetTutorialProgress,
  saveTutorialProgress,
  renderTutorialSplitPane,
} from "../../adapters/browser/web/tutorial-runner.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
  };
}

function createMockDoc() {
  class El {
    constructor(tag, doc) {
      this.tagName = String(tag).toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.attributes = new Map();
      this.listeners = new Map();
      this.dataset = {};
      this.style = {};
      this.className = "";
      this.id = "";
      this.type = "";
      this.href = "";
      this._value = "";
      this._text = "";
      this.scrollTop = 0;
      this.scrollLeft = 0;
      this.selectionStart = 0;
      this.selectionEnd = 0;
    }
    get value() {
      return this._value;
    }
    set value(v) {
      this._value = String(v ?? "");
    }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map((c) => c.textContent ?? "").join("");
    }
    set textContent(v) {
      this.children = [];
      this._text = String(v ?? "");
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === "id") this.id = String(v);
    }
    getAttribute(k) {
      return this.attributes.get(k) ?? null;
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
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    click() {
      for (const fn of this.listeners.get("click") || []) {
        fn({ preventDefault() {} });
      }
    }
    focus() {}
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children || []) {
          if (!c || !c.tagName) continue;
          if (sel.startsWith("#") && c.id === sel.slice(1)) out.push(c);
          else if (sel.startsWith(".") && String(c.className || "").split(/\s+/).includes(sel.slice(1))) out.push(c);
          else if (c.tagName === sel.toUpperCase()) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
  }
  const doc = {
    createElement: (tag) => new El(tag, doc),
    createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt ?? "") }),
  };
  return doc;
}

test("LESSONS exposes 6 structured lessons with required fields", () => {
  assert.equal(LESSONS.length, 6);
  const expectedIds = [
    "rooms-are-routes",
    "add-model-and-page",
    "auth-guard-401",
    "tables-and-wikilinks",
    "designs-and-lenses",
    "splash-and-export",
  ];
  assert.deepEqual(
    LESSONS.map((l) => l.id),
    expectedIds,
  );
  for (const lesson of LESSONS) {
    assert.ok(typeof lesson.title === "string" && lesson.title.length > 0);
    assert.ok(typeof lesson.instructions === "string" && lesson.instructions.length > 0);
    assert.ok(typeof lesson.starterSource === "string" && lesson.starterSource.includes("#lang lsl"));
    assert.ok(typeof lesson.solutionSource === "string" && lesson.solutionSource.includes("#lang lsl"));
    assert.ok(typeof lesson.hint === "string" && lesson.hint.length > 0);
    assert.equal(typeof lesson.check, "function");
  }
});

test("Lessons 1-5 starters fail check() and solutions pass check() through real dist/js-entry.js", () => {
  for (const lesson of LESSONS.slice(0, 5)) {
    const starterRes = lesson.check(jsEntry, lesson.starterSource);
    assert.equal(
      starterRes.ok,
      false,
      `Lesson ${lesson.id} starterSource must fail check() before solving`,
    );

    const solutionRes = lesson.check(jsEntry, lesson.solutionSource);
    assert.equal(
      solutionRes.ok,
      true,
      `Lesson ${lesson.id} solutionSource must pass check(): ${solutionRes.message}`,
    );
  }
});

test("Lesson 6 starter fails check(), HTML snapshot is zero-JS, and solution passes with Splash support", () => {
  const lesson6 = LESSONS[5];
  assert.equal(lesson6.id, "splash-and-export");

  const starterRes = lesson6.check(jsEntry, lesson6.starterSource);
  assert.equal(starterRes.ok, false, "Lesson 6 starterSource must fail check()");
  assert.equal(starterRes.compiled?.ok, true, "Lesson 6 starterSource must compile cleanly");

  const snap = buildStandaloneHtmlSnapshot({
    blueprint: {
      title: "Launch Portal",
      subtitle: "Zero-JS Static Export & Splash",
      design: "corporate-wiki",
      splash: { target: "welcome", mode: "once" },
      routes: [{ id: "lobby", name: "Lobby", route: "/", description: "Landing route." }],
    },
    scene: {
      title: "Launch Portal",
      room: { id: "lobby", name: "Lobby", route: "/" },
      allThings: [
        {
          id: "welcome-page",
          name: "Welcome Page",
          roomId: "lobby",
          isContent: true,
          properties: {
            title: "Welcome",
            slug: "welcome",
            body: "## Launch Portal\n\nZero-JS standalone HTML.",
            published: true,
          },
        },
      ],
    },
    markdownToHtml: jsEntry.markdownToHtml,
  });
  assert.ok(snap.startsWith("<!DOCTYPE html>"));
  assert.equal(/<script\b/i.test(snap), false, "Standalone snapshot must contain zero <script> tags");
  assert.ok(snap.includes("Launch Portal"));
  assert.ok(snap.includes("welcome"));

  // Exercise Lesson 6 check() against real dist/js-entry.js when Splash syntax is built into dist/,
  // or via a Splash-preserving wrapper around real jsEntry during parallel Wave 1.
  const probe = jsEntry.compileLsl('#lang lsl\nTitle is "Probe".\nSplash is "welcome" showing once.\nLobby is a room.\n');
  if (probe.ok && probe.blueprint?.splash?.target === "welcome") {
    const liveRes = lesson6.check(jsEntry, lesson6.solutionSource);
    assert.equal(liveRes.ok, true, `Lesson 6 live check failed: ${liveRes.message}`);
    assert.ok(liveRes.htmlSnapshot.includes("<!DOCTYPE html>"));
    assert.equal(/<script\b/i.test(liveRes.htmlSnapshot), false);
  } else {
    const splashMockApi = {
      ...jsEntry,
      compileLsl(src) {
        const cleaned = src.replace(/^\s*Splash\s+is\s+"([^"]+)"\s+showing\s+(once|always|guest)\.\s*$/gm, "");
        const compiled = jsEntry.compileLsl(cleaned);
        const m = /^\s*Splash\s+is\s+"([^"]+)"\s+showing\s+(once|always|guest)\.\s*$/m.exec(src);
        if (compiled.ok && m) {
          compiled.blueprint = { ...compiled.blueprint, splash: { target: m[1], mode: m[2] } };
        }
        return compiled;
      },
      initCustomWorld(src, wid) {
        const cleaned = src.replace(/^\s*Splash\s+is\s+"([^"]+)"\s+showing\s+(once|always|guest)\.\s*$/gm, "");
        const st = jsEntry.initCustomWorld(cleaned, wid);
        const m = /^\s*Splash\s+is\s+"([^"]+)"\s+showing\s+(once|always|guest)\.\s*$/m.exec(src);
        return { _inner: st, _splash: m ? { target: m[1], mode: m[2] } : null };
      },
      getScene(st) {
        const sc = jsEntry.getScene(st._inner || st);
        return { ...sc, splash: st._splash || null };
      },
      getBlueprint(st) {
        const bp = jsEntry.getBlueprint(st._inner || st);
        return { ...bp, splash: st._splash || null };
      },
      getSitemap(st) {
        return jsEntry.getSitemap(st._inner || st);
      },
    };
    const mockRes = lesson6.check(splashMockApi, lesson6.solutionSource);
    assert.equal(mockRes.ok, true, `Lesson 6 contract check failed: ${mockRes.message}`);
    assert.ok(mockRes.htmlSnapshot.includes("<!DOCTYPE html>"));
    assert.equal(/<script\b/i.test(mockRes.htmlSnapshot), false);
  }
});

test("localStorage progress persistence saves, loads, and resets cleanly", async () => {
  const storage = createMemoryStorage();
  const initial = loadTutorialProgress(storage);
  assert.deepEqual(initial.completed, []);
  assert.equal(initial.activeLessonId, "rooms-are-routes");

  const runner = createTutorialRunner({ runtimeApi: jsEntry, storage });
  const failRes = await runner.compileAndCheck("rooms-are-routes");
  assert.equal(failRes.ok, false);
  assert.deepEqual(runner.getProgress().completed, []);

  runner.applySolution("rooms-are-routes");
  const passRes = await runner.compileAndCheck("rooms-are-routes");
  assert.equal(passRes.ok, true);
  assert.deepEqual(runner.getProgress().completed, ["rooms-are-routes"]);

  const reloaded = loadTutorialProgress(storage);
  assert.deepEqual(reloaded.completed, ["rooms-are-routes"]);
  assert.ok(typeof reloaded.drafts["rooms-are-routes"] === "string");
  assert.ok(storage.getItem(TUTORIAL_STORAGE_KEY).includes("rooms-are-routes"));

  saveTutorialProgress({ completed: ["invalid-id", "auth-guard-401"], drafts: {}, activeLessonId: "auth-guard-401" }, storage);
  const filtered = loadTutorialProgress(storage);
  assert.deepEqual(filtered.completed, ["auth-guard-401"]);
  assert.equal(filtered.activeLessonId, "auth-guard-401");

  storage.setItem(TUTORIAL_STORAGE_KEY, "{broken json");
  assert.deepEqual(loadTutorialProgress(storage).completed, []);

  resetTutorialProgress(storage);
  assert.equal(storage.getItem(TUTORIAL_STORAGE_KEY), null);
});

test("renderTutorialSplitPane renders controls, compiles, switches lessons/lenses, and avoids innerHTML", async () => {
  const doc = createMockDoc();
  const host = doc.createElement("div");
  const storage = createMemoryStorage();

  const view = renderTutorialSplitPane(host, {
    doc,
    runtimeApi: jsEntry,
    storage,
  });

  await new Promise((r) => setTimeout(r, 10));

  const titleEl = host.querySelector("#tutorial-runner-title");
  assert.ok(titleEl, "Expected #tutorial-runner-title heading for dialog aria-labelledby");
  assert.equal(titleEl.id, "tutorial-runner-title");

  const checkBtn = host.querySelector("#tutorial-compile-check-btn");
  assert.ok(checkBtn, "Expected Compile & Check button");
  const solBtn = host.querySelector("#tutorial-solution-btn");
  assert.ok(solBtn, "Expected Show Solution button");
  const hintBtn = host.querySelector("#tutorial-hint-btn");
  assert.ok(hintBtn, "Expected Hint button");

  hintBtn.click();
  assert.ok(host.querySelector(".tutorial-hint-box"), "Hint click should reveal hint box");

  solBtn.click();
  await new Promise((r) => setTimeout(r, 10));
  const checkRes = await view.runner.compileAndCheck();
  assert.equal(checkRes.ok, true);

  view.runner.setLens("game");
  view.redraw();
  assert.ok(host.querySelector(".tutorial-game-preview"), "Game preview should render on game lens");

  view.runner.setShowExport(true);
  view.redraw();
  assert.ok(host.querySelector(".tutorial-export-code"), "Export code view should render");

  const runnerSrc = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/tutorial-runner.js"),
    "utf8",
  );
  assert.equal(/innerHTML|outerHTML/.test(runnerSrc), false, "tutorial-runner.js must not use innerHTML/outerHTML");
});

test("tutorial.css provides responsive mobile stacking and examples/webapp-tutorial.lsl links Start Interactive Tutorial", () => {
  const css = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/styles/tutorial.css"),
    "utf8",
  );
  assert.match(css, /@media\s*\(max-width:\s*900px\),\s*\(max-width:\s*768px\)/);
  assert.match(css, /\.tutorial-split-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/s);
  assert.match(css, /min-inline-size:\s*0/);
  assert.match(css, /min-block-size:\s*44px/);

  const lsl = fs.readFileSync(path.join(repoRoot, "examples/webapp-tutorial.lsl"), "utf8");
  assert.ok(lsl.includes("Start Interactive Tutorial"));
  assert.ok(lsl.includes("?mode=tutorial"));
  assert.ok(lsl.includes('title "Building a Blog, Wiki & RSS Feed"'));
});
