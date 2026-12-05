import test from "node:test";
import assert from "node:assert/strict";
import { createReaderModalController } from "../../adapters/browser/web/reader-modal.js";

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
      this.checked = false;
      this.type = "";
      this.href = "";
      this.className = "";
      this.id = "";
      this.htmlFor = "";
      this.rows = 3;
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

test("readerModal opens content entity with Markdown wikilinks, backlinks, and inline revision edit", async () => {
  const doc = makeMiniDom();
  const dialogEl = doc.createElement("dialog");
  const titleEl = doc.createElement("h2");
  const bodyEl = doc.createElement("div");
  const closeBtnEl = doc.createElement("button");
  dialogEl.append(titleEl, bodyEl, closeBtnEl);

  const actionCalls = [];
  const page1 = {
    id: "page-1",
    kind: "wikipage",
    name: "Page One",
    isContent: true,
    properties: { title: "Page One", slug: "page-one", body: "## Overview\n\nSee [[page-two|Second Page]].", published: true },
  };
  const page2 = {
    id: "page-two",
    kind: "wikipage",
    name: "Second Page",
    isContent: true,
    properties: { title: "Second Page", slug: "page-two", body: "Linked from [[page-one|Page One]].", published: true },
  };
  const scene = {
    allThings: [page1, page2],
    revisions: { "page-1": [{ version: 1, properties: { title: "Page One v1", body: "Old body" } }] },
    kinds: {
      wikipage: {
        name: "wikipage",
        properties: [
          { name: "title", type: "text" },
          { name: "body", type: "markdown" },
        ],
      },
    },
  };

  const ctrl = createReaderModalController({
    dialogEl,
    titleEl,
    bodyEl,
    closeBtnEl,
    app: {
      getScene: () => scene,
      runAction: async (...args) => {
        actionCalls.push(args);
        return { ok: true, status: 200, messages: ["Saved revision."], scene };
      },
    },
  });

  ctrl.openThing(page1, scene);
  assert.equal(dialogEl.open, true);
  assert.equal(titleEl.textContent, "Page One");
  assert.ok(bodyEl.textContent.includes("Overview"));
  assert.ok(bodyEl.textContent.includes("Backlinks (1)"));
  assert.ok(bodyEl.textContent.includes("Revision History (1)"));

  const wikilink = bodyEl.querySelector(".wikilink");
  assert.ok(wikilink, "Expected resolved wikilink inside reader modal");
  await wikilink.dispatch("click");
  assert.equal(titleEl.textContent, "Second Page");

  // Open in edit mode and submit update action
  ctrl.openThing(page1, scene, { editMode: true });
  const editForm = bodyEl.querySelector("#reader-edit-form");
  assert.ok(editForm, "Expected inline edit form in reader modal");
  const bodyField = bodyEl.querySelector("#reader-edit-body");
  bodyField.value = "## Updated Body";
  await editForm.dispatch("submit");
  assert.equal(actionCalls[0][0], "update");
  assert.equal(actionCalls[0][1], "page-1");
  assert.equal(actionCalls[0][3].body, "## Updated Body");
});
