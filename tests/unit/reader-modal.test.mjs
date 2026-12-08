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

test("readerModal preserves unsaved edits on 401, surfaces 1-tap unlockHint, and delegates redlinks without Wizard ejection", async () => {
  const doc = makeMiniDom();
  const dialogEl = doc.createElement("dialog");
  const titleEl = doc.createElement("h2");
  const bodyEl = doc.createElement("div");
  const closeBtnEl = doc.createElement("button");
  dialogEl.append(titleEl, bodyEl, closeBtnEl);

  let authenticated = false;
  const actionCalls = [];
  const missingCalls = [];
  const page1 = {
    id: "note-1",
    kind: "memo",
    name: "Note One",
    roomId: "study",
    isContent: true,
    properties: { title: "Note One", slug: "note-one", body: "See [[missing-glossary|Missing Glossary]]." },
  };
  const brassKey = {
    id: "brass-key",
    kind: "thing",
    name: "Brass Key",
    roomId: "study",
    isContent: false,
  };
  const makeScene = () => ({
    room: { id: "study", name: "Study", route: "/study" },
    things: [page1, brassKey],
    inventory: [],
    allThings: [page1, brassKey],
    flags: { authenticated },
    revisions: {},
    kinds: {
      memo: {
        name: "memo",
        properties: [
          { name: "title", type: "text" },
          { name: "body", type: "markdown" },
        ],
      },
    },
  });

  const ctrl = createReaderModalController({
    dialogEl,
    titleEl,
    bodyEl,
    closeBtnEl,
    onCreateMissing: (targetName, sourceThing) => {
      missingCalls.push({ targetName, sourceThingId: sourceThing?.id });
    },
    app: {
      getScene: makeScene,
      getBlueprint: () => ({
        rules: [
          {
            verb: "use",
            targetSpec: "brass-key",
            effect: ["seq", ["set-flag", "authenticated", true], ["say", "Unlocked."]],
          },
        ],
      }),
      runAction: async (verb, direct, indirect, payload) => {
        actionCalls.push({ verb, direct, indirect, payload });
        if (verb === "use" && direct === "brass-key") {
          authenticated = true;
          return { ok: true, status: 200, messages: ["Unlocked with Brass Key."], scene: makeScene() };
        }
        if (verb === "update" && !authenticated) {
          return {
            ok: false,
            status: 401,
            messages: ["Brass Key required."],
            unlockHint: { thingId: "brass-key", name: "Brass Key", verb: "use" },
            scene: makeScene(),
          };
        }
        if (verb === "update" && authenticated) {
          page1.properties = { ...page1.properties, ...payload };
          return { ok: true, status: 200, messages: ["Saved revision."], scene: makeScene() };
        }
        return { ok: true, status: 200, messages: [], scene: makeScene() };
      },
    },
  });

  // Missing wikilink delegates to onCreateMissing rather than Wizard ejection text
  ctrl.openThing(page1, makeScene());
  const missingLink = bodyEl.querySelector(".wikilink-missing");
  assert.ok(missingLink, "Expected missing wikilink in reader modal");
  await missingLink.dispatch("click");
  assert.deepEqual(missingCalls, [{ targetName: "missing-glossary", sourceThingId: "note-1" }]);
  assert.equal(bodyEl.textContent.includes("Switch to Wizard"), false);

  // Edit mode + 401 preserves unsaved title/body and renders 1-tap Brass Key unlock button
  ctrl.openThing(page1, makeScene(), { editMode: true });
  const titleInput = bodyEl.querySelector("#reader-edit-title");
  const bodyInput = bodyEl.querySelector("#reader-edit-body");
  titleInput.value = "Preserved Draft Title";
  bodyInput.value = "Preserved Draft Body";

  const editForm = bodyEl.querySelector("#reader-edit-form");
  await editForm.dispatch("submit");

  // Re-rendered form must preserve user edits!
  assert.equal(bodyEl.querySelector("#reader-edit-title").value, "Preserved Draft Title");
  assert.equal(bodyEl.querySelector("#reader-edit-body").value, "Preserved Draft Body");

  const unlockBtn = bodyEl
    .querySelectorAll("button")
    .find((b) => /brass key|unlock/i.test(b.textContent));
  assert.ok(unlockBtn, "Expected inline 1-tap unlock button inside #reader-dialog");
  await unlockBtn.dispatch("click");

  assert.equal(authenticated, true);
  assert.equal(
    actionCalls.some((c) => c.verb === "use" && c.direct === "brass-key"),
    true,
  );
  // Draft stays preserved until saved
  assert.equal(bodyEl.querySelector("#reader-edit-title").value, "Preserved Draft Title");

  await bodyEl.querySelector("#reader-edit-form").dispatch("submit");
  assert.equal(page1.properties.title, "Preserved Draft Title");
  assert.equal(page1.properties.body, "Preserved Draft Body");
});

test("GAP-10 & GAP-12: readerModal hides published:false drafts from guest backlinks/wikilinks and respects form.checkValidity()", async () => {
  const doc = makeMiniDom();
  const dialogEl = doc.createElement("dialog");
  const titleEl = doc.createElement("h2");
  const bodyEl = doc.createElement("div");
  const closeBtnEl = doc.createElement("button");
  dialogEl.append(titleEl, bodyEl, closeBtnEl);

  const actionCalls = [];
  const pubPage = {
    id: "pub-1",
    kind: "wikipage",
    name: "Public Page",
    roomId: "editorial-desk",
    isContent: true,
    properties: {
      title: "Public Page",
      slug: "public-page",
      body: "See [[secret-draft|Alias Label]].",
      published: true,
    },
  };
  const draftPage = {
    id: "secret-draft",
    kind: "wikipage",
    name: "Hidden Draft Title",
    roomId: "drafts-archive",
    isContent: true,
    properties: {
      title: "Hidden Draft Title",
      slug: "secret-draft",
      body: "Backlink to [[pub-1|Public Page]].",
      published: false,
    },
  };
  const guestScene = {
    flags: { authenticated: false },
    allThings: [pubPage, draftPage],
    revisions: {},
    kinds: {
      wikipage: {
        name: "wikipage",
        properties: [
          { name: "title", type: "text", required: true },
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
      getScene: () => guestScene,
      getSitemap: () => ({ rooms: [{ id: "editorial-desk", locked: false }, { id: "drafts-archive", locked: true }] }),
      runAction: async (...args) => {
        actionCalls.push(args);
        return { ok: true, status: 200, messages: ["Saved."], scene: guestScene };
      },
    },
  });

  // GAP-10: guest must not see Hidden Draft Title in backlinks or navigate to it via wikilink
  ctrl.openThing(pubPage, guestScene);
  assert.ok(bodyEl.textContent.includes("Backlinks (0)"), `Expected 0 guest backlinks, got: ${bodyEl.textContent}`);
  assert.equal(bodyEl.textContent.includes("Hidden Draft Title"), false);
  const resolvedLink = bodyEl
    .querySelectorAll(".wikilink")
    .find((a) => !a.className.includes("wikilink-missing"));
  assert.equal(resolvedLink, undefined, "Guest wikilink to published:false draft must render as missing, not navigable");
  assert.ok(bodyEl.querySelector(".wikilink-missing"), "Expected missing wikilink placeholder");

  // GAP-12: inline edit form calls form.checkValidity() and aborts before runAction when invalid
  ctrl.openThing(pubPage, guestScene, { editMode: true });
  const editForm = bodyEl.querySelector("#reader-edit-form");
  let reported = false;
  editForm.checkValidity = () => false;
  editForm.reportValidity = () => {
    reported = true;
  };
  await editForm.dispatch("submit");
  assert.equal(reported, true);
  assert.equal(actionCalls.length, 0);
});
