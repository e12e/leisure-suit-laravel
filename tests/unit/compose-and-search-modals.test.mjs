import test from "node:test";
import assert from "node:assert/strict";
import { createComposeModalController } from "../../adapters/browser/web/compose-modal.js";
import { createSearchModalController } from "../../adapters/browser/web/search-modal.js";
import { initWorld, getScene, getBlueprint, getSitemap, isThingReadable, runAction, searchWorld } from "../../dist/js-entry.js";

function makeMiniDom() {
  class El {
    constructor(tag, doc) {
      this.tagName = tag.toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.attributes = new Map();
      this.listeners = new Map();
      this.dataset = {};
      this.style = {};
      this._text = "";
      this.id = "";
      this.name = "";
      this.className = "";
      this.type = "";
      this.value = "";
      this.checked = false;
      this.hidden = false;
      this.open = false;
      this.returnValue = "";
      this.selectionStart = 0;
      this.selectionEnd = 0;
    }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map((c) => c.textContent).join("");
    }
    set textContent(v) {
      this.children = [];
      this._text = String(v ?? "");
    }
    get options() {
      return this.children.filter((c) => c.tagName === "OPTION");
    }
    append(...nodes) {
      for (const n of nodes) {
        if (n && typeof n === "object") {
          n.parentElement = this;
          this.children.push(n);
        }
      }
    }
    replaceChildren(...nodes) {
      this.children = [];
      this._text = "";
      this.append(...nodes);
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === "id") this.id = String(v);
    }
    getAttribute(k) {
      return this.attributes.get(k) ?? null;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    async dispatch(type, ev = {}) {
      for (const fn of this.listeners.get(type) || []) {
        await fn({ type, target: this, preventDefault() {}, ...ev });
      }
    }
    focus() {
      this.ownerDocument.activeElement = this;
    }
    setSelectionRange(start, end) {
      this.selectionStart = start;
      this.selectionEnd = end;
    }
    showModal() {
      this.open = true;
    }
    close(val = "") {
      this.open = false;
      this.returnValue = val;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
    querySelectorAll(sel) {
      const parts = sel.split(",").map((s) => s.trim()).filter(Boolean);
      const out = [];
      const matchesSimple = (el, s) => {
        if (s.startsWith("#")) return el.id === s.slice(1);
        if (s.startsWith(".")) return el.className.split(/\s+/).includes(s.slice(1));
        const attrMatch = s.match(/^([a-z0-9*]+)?\[([^=\]]+)(?:=["']?([^"'\]]+)["']?)?\]$/i);
        if (attrMatch) {
          const [, tag, attr, val] = attrMatch;
          if (tag && tag !== "*" && el.tagName !== tag.toUpperCase()) return false;
          if (attr.startsWith("data-")) {
            const key = attr.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
            return val !== undefined ? el.dataset[key] === val : el.dataset[key] !== undefined;
          }
          const got =
            attr === "name" && el.name ? el.name :
            attr === "type" && el.type ? el.type :
            el.getAttribute(attr);
          return val !== undefined ? got === val : got !== null;
        }
        return el.tagName === s.toUpperCase();
      };
      const matchesChain = (el, chain) => {
        const tokens = chain.trim().split(/\s+/);
        if (!matchesSimple(el, tokens[tokens.length - 1])) return false;
        let cur = el.parentElement;
        for (let i = tokens.length - 2; i >= 0; i -= 1) {
          while (cur && !matchesSimple(cur, tokens[i])) {
            cur = cur.parentElement;
          }
          if (!cur) return false;
          cur = cur.parentElement;
        }
        return true;
      };
      const walk = (n) => {
        for (const c of n.children || []) {
          if (parts.some((p) => matchesChain(c, p))) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
  }
  const doc = {
    activeElement: null,
    createElement: (tag) => new El(tag, doc),
  };
  return doc;
}

test("composeModal renders createKinds, auto-slugs title, suggests [[wikilinks]], preserves 401 draft, and unlocks with 1 tap", async () => {
  const doc = makeMiniDom();
  const dialogEl = doc.createElement("dialog");
  const titleEl = doc.createElement("h2");
  const bodyEl = doc.createElement("div");
  const closeBtnEl = doc.createElement("button");
  dialogEl.append(titleEl, bodyEl, closeBtnEl);

  let authenticated = false;
  let currentRoomId = "study";
  const actionCalls = [];
  const allThings = [
    { id: "note-one", kind: "memo", name: "Note One", roomId: "study", isContent: true, properties: { title: "Note One", slug: "note-one", body: "Alpha" } },
    { id: "brass-key", kind: "thing", name: "Brass Key", roomId: "study", isContent: false },
  ];
  const makeScene = () => ({
    room: { id: currentRoomId, name: currentRoomId === "study" ? "Study" : "Vault", route: `/${currentRoomId}` },
    things: allThings.filter((t) => t.roomId === currentRoomId),
    inventory: [],
    allThings,
    flags: { authenticated },
    kinds: {
      memo: {
        name: "memo",
        properties: [
          { name: "title", type: "text", required: true },
          { name: "slug", type: "slug", required: true },
          { name: "body", type: "markdown" },
          { name: "published", type: "boolean" },
        ],
      },
    },
  });
  const blueprint = {
    createKinds: [
      {
        kind: "memo",
        label: "Memo",
        primaryVerb: "create",
        defaultRoomId: "study",
        isContent: true,
        properties: [
          { name: "title", type: "text", required: true },
          { name: "slug", type: "slug", required: true },
          { name: "body", type: "markdown" },
          { name: "published", type: "boolean" },
        ],
      },
    ],
    rules: [
      {
        verb: "use",
        targetSpec: "brass-key",
        effect: ["seq", ["set-flag", "authenticated", true], ["say", "Unlocked."]],
      },
    ],
  };

  const ctrl = createComposeModalController({
    dialogEl,
    titleEl,
    bodyEl,
    closeBtnEl,
    app: {
      getScene: makeScene,
      getBlueprint: () => blueprint,
      getSitemap: () => ({
        rooms: [
          { id: "study", name: "Study", route: "/study" },
          { id: "vault", name: "Vault", route: "/vault" },
        ],
      }),
      travelTo: async (roomId) => {
        currentRoomId = roomId;
        return { ok: true, status: 200, scene: makeScene() };
      },
      runAction: async (verb, direct, indirect, payload) => {
        actionCalls.push({ verb, direct, indirect, payload });
        if (verb === "use" && direct === "brass-key") {
          authenticated = true;
          return { ok: true, status: 200, messages: ["Unlocked."], scene: makeScene() };
        }
        if (verb === "create" && !authenticated) {
          return {
            ok: false,
            status: 401,
            messages: ["Brass Key required."],
            unlockHint: { thingId: "brass-key", name: "Brass Key", verb: "use" },
            scene: makeScene(),
          };
        }
        if (verb === "create" && authenticated) {
          const created = {
            id: payload.slug || "new-memo",
            kind: "memo",
            name: payload.title,
            roomId: currentRoomId,
            isContent: true,
            properties: payload,
          };
          allThings.push(created);
          return { ok: true, status: 201, messages: ["Created Memo."], scene: makeScene() };
        }
        return { ok: true, status: 200, scene: makeScene() };
      },
    },
  });

  ctrl.open();
  assert.equal(dialogEl.open, true);

  const titleInput = bodyEl.querySelector("input[name='title']");
  const slugInput = bodyEl.querySelector("input[name='slug']");
  const bodyInput = bodyEl.querySelector("textarea[name='body']");
  assert.ok(titleInput && slugInput && bodyInput);

  titleInput.value = "Field Notes 2026";
  await titleInput.dispatch("input");
  assert.equal(slugInput.value, "field-notes-2026");

  // [[wikilink]] autocomplete
  bodyInput.value = "See [[note";
  bodyInput.selectionStart = bodyInput.value.length;
  bodyInput.selectionEnd = bodyInput.value.length;
  await bodyInput.dispatch("input");
  const suggestionBtn = bodyEl
    .querySelectorAll(".wikilink-suggestions button")
    .find((b) => b.textContent.includes("Note One"));
  assert.ok(suggestionBtn, "Expected [[wikilink]] suggestion for Note One");
  await suggestionBtn.dispatch("click");
  assert.equal(bodyInput.value, "See [[note-one|Note One]]");

  // Submit unauthenticated -> 401 preserves inputs & surfaces 1-tap unlockHint
  const form = bodyEl.querySelector("form");
  await form.dispatch("submit");
  assert.equal(dialogEl.open, true);
  assert.equal(bodyEl.querySelector("input[name='title']").value, "Field Notes 2026");
  assert.equal(bodyEl.querySelector("textarea[name='body']").value, "See [[note-one|Note One]]");

  const unlockBtn = bodyEl
    .querySelectorAll("button")
    .find((b) => /brass key|unlock/i.test(b.textContent));
  assert.ok(unlockBtn, "Expected 1-tap unlock button in Compose dialog");
  await unlockBtn.dispatch("click");
  assert.equal(authenticated, true);

  // Submit again -> creates memo and closes dialog
  await bodyEl.querySelector("form").dispatch("submit");
  assert.equal(dialogEl.open, false);
  assert.ok(allThings.some((t) => t.properties?.slug === "field-notes-2026"));
});

test("searchModal executes search, renders clean results, dispatches Read/Edit/Open in Web, and surfaces 401 unlockHint on locked Go to room", async () => {
  const doc = makeMiniDom();
  const dialogEl = doc.createElement("dialog");
  const titleEl = doc.createElement("h2");
  const bodyEl = doc.createElement("div");
  const closeBtnEl = doc.createElement("button");
  dialogEl.append(titleEl, bodyEl, closeBtnEl);

  let authenticated = false;
  const readCalls = [];
  const wikiCalls = [];
  const travelCalls = [];
  const noteTwo = {
    id: "note-two",
    kind: "memo",
    name: "Note Two",
    roomId: "vault",
    isContent: true,
    properties: { title: "Note Two", slug: "note-two", body: "## Vault\n\nSecret note." },
  };
  const makeScene = () => ({
    room: { id: "study", name: "Study", route: "/study" },
    allThings: [noteTwo, { id: "brass-key", kind: "thing", name: "Brass Key", roomId: "study" }],
    kinds: { memo: { name: "memo" } },
    flags: { authenticated },
  });

  const ctrl = createSearchModalController({
    dialogEl,
    titleEl,
    bodyEl,
    closeBtnEl,
    onOpenReader: (thing, opts) => readCalls.push({ id: thing.id, editMode: Boolean(opts?.editMode) }),
    onOpenInWiki: (thing) => wikiCalls.push(thing.id),
    app: {
      getScene: makeScene,
      getBlueprint: () => ({ rules: [] }),
      getSitemap: () => ({ rooms: [{ id: "study", route: "/study" }, { id: "vault", route: "/vault" }] }),
      markdownExcerpt: (s) => String(s || "").replace(/[#*`]/g, "").trim(),
      travelTo: async (roomId) => {
        travelCalls.push(roomId);
        if (!authenticated) {
          return {
            ok: false,
            status: 401,
            messages: ["Brass Key required."],
            unlockHint: { thingId: "brass-key", name: "Brass Key", verb: "use" },
            scene: makeScene(),
          };
        }
        return { ok: true, status: 200, scene: makeScene() };
      },
      runAction: async (verb, direct) => {
        if (verb === "search") {
          return {
            ok: true,
            status: 200,
            results: [
              { id: "note-two", kind: "memo", title: "Note Two", slug: "note-two", roomId: "vault", snippet: "## Vault Secret note.", isContent: true },
            ],
            scene: makeScene(),
          };
        }
        if (verb === "use" && direct === "brass-key") {
          authenticated = true;
          return { ok: true, status: 200, messages: ["Unlocked."], scene: makeScene() };
        }
        return { ok: true, status: 200, scene: makeScene() };
      },
    },
  });

  await ctrl.open();
  const input = bodyEl.querySelector("input[type='search']");
  assert.ok(input);
  input.value = "Vault";
  await input.dispatch("input");

  assert.ok(bodyEl.textContent.includes("Note Two"));
  assert.equal(bodyEl.textContent.includes("##"), false, "Search modal should strip markdown syntax");

  const goBtn = bodyEl.querySelectorAll("button").find((b) => /^go\b/i.test(b.textContent));
  assert.ok(goBtn, "Expected Go to room button");
  await goBtn.dispatch("click");
  assert.equal(dialogEl.open, true, "401 travel refusal must keep search modal open");
  const unlockBtn = bodyEl.querySelectorAll("button").find((b) => /brass key|unlock/i.test(b.textContent));
  assert.ok(unlockBtn, "Expected inline 1-tap unlock button on locked room travel");
  await unlockBtn.dispatch("click");
  assert.equal(authenticated, true);

  const readBtn = bodyEl.querySelectorAll("button").find((b) => /^read$/i.test(b.textContent));
  assert.ok(readBtn);
  await readBtn.dispatch("click");
  assert.deepEqual(readCalls, [{ id: "note-two", editMode: false }]);
  assert.equal(dialogEl.open, false);

  await ctrl.open();
  const wikiBtn = bodyEl.querySelectorAll("button").find((b) => /open in web/i.test(b.textContent));
  assert.ok(wikiBtn);
  await wikiBtn.dispatch("click");
  assert.deepEqual(wikiCalls, ["note-two"]);
});

test("composeModal travels to selected targetRoomId for order-verb kinds before submitting", async () => {
  const doc = makeMiniDom();
  const dialogEl = doc.createElement("dialog");
  const titleEl = doc.createElement("h2");
  const bodyEl = doc.createElement("div");
  const closeBtnEl = doc.createElement("button");
  dialogEl.append(titleEl, bodyEl, closeBtnEl);

  let currentRoomId = "lobby";
  const travelCalls = [];
  const actionCalls = [];
  const makeScene = () => ({
    room: { id: currentRoomId, name: currentRoomId === "lobby" ? "Lobby" : "Cafe", route: `/${currentRoomId}` },
    things: [],
    inventory: [],
    allThings: [],
    flags: { authenticated: true },
    kinds: {
      snack: {
        name: "snack",
        properties: [{ name: "name", type: "text", required: true }],
      },
    },
  });
  const blueprint = {
    createKinds: [
      {
        kind: "snack",
        label: "Snack",
        primaryVerb: "order",
        defaultRoomId: "cafe",
        isContent: false,
        properties: [{ name: "name", type: "text", required: true }],
      },
    ],
    rules: [],
  };

  const ctrl = createComposeModalController({
    dialogEl,
    titleEl,
    bodyEl,
    closeBtnEl,
    app: {
      getScene: makeScene,
      getBlueprint: () => blueprint,
      getSitemap: () => ({
        rooms: [
          { id: "lobby", name: "Lobby", route: "/lobby" },
          { id: "cafe", name: "Cafe", route: "/cafe" },
        ],
      }),
      travelTo: async (roomId) => {
        travelCalls.push(roomId);
        currentRoomId = roomId;
        return { ok: true, status: 200, scene: makeScene() };
      },
      runAction: async (verb, direct, indirect, payload) => {
        actionCalls.push({ verb, direct, indirect, payload, roomId: currentRoomId });
        if (currentRoomId !== "cafe") {
          return { ok: false, status: 400, messages: ["Walk to Cafe to order a Snack."], scene: makeScene() };
        }
        return { ok: true, status: 201, messages: ["Ordered Snack."], scene: makeScene() };
      },
    },
  });

  ctrl.open({ kind: "snack" });
  const roomSelect = bodyEl.querySelector("#compose-room-select");
  assert.ok(roomSelect);
  roomSelect.value = "cafe";
  await roomSelect.dispatch("change");

  const nameInput = bodyEl.querySelector("input[name='name']");
  nameInput.value = "Brioche";
  await nameInput.dispatch("input");

  await bodyEl.querySelector("form").dispatch("submit");
  assert.deepEqual(travelCalls, ["cafe"], "order-verb compose must travel to selected targetRoomId");
  assert.equal(actionCalls[0]?.verb, "order");
  assert.equal(actionCalls[0]?.roomId, "cafe");
  assert.equal(dialogEl.open, false);
});

test("GAP-07: composeModal guards against concurrent double-submit and disables submit button mid-flight", async () => {
  const doc = makeMiniDom();
  const dialogEl = doc.createElement("dialog");
  const titleEl = doc.createElement("h2");
  const bodyEl = doc.createElement("div");
  const closeBtnEl = doc.createElement("button");
  dialogEl.append(titleEl, bodyEl, closeBtnEl);

  let releaseAction;
  let actionCalls = 0;
  const ctrl = createComposeModalController({
    dialogEl,
    titleEl,
    bodyEl,
    closeBtnEl,
    app: {
      getScene: () => ({
        room: { id: "study", name: "Study", route: "/study" },
        allThings: [],
        flags: { authenticated: true },
        kinds: { memo: { name: "memo", properties: [{ name: "title", type: "text", required: true }] } },
      }),
      getBlueprint: () => ({
        createKinds: [
          {
            kind: "memo",
            label: "Memo",
            primaryVerb: "create",
            defaultRoomId: "study",
            properties: [{ name: "title", type: "text", required: true }],
          },
        ],
        rules: [],
      }),
      getSitemap: () => ({ rooms: [{ id: "study", name: "Study", route: "/study" }] }),
      runAction: async () => {
        actionCalls += 1;
        await new Promise((resolve) => {
          releaseAction = resolve;
        });
        return { ok: true, status: 201, messages: ["Created."], scene: { room: { id: "study" } } };
      },
    },
  });

  ctrl.open({ kind: "memo" });
  const titleInput = bodyEl.querySelector("input[name='title']");
  titleInput.value = "Race Guard";
  await titleInput.dispatch("input");

  const form = bodyEl.querySelector("form");
  const submitBtn = bodyEl.querySelector("#compose-submit-btn");
  const firstSubmit = form.dispatch("submit");
  assert.equal(submitBtn.disabled, true, "Submit button must be disabled mid-flight");

  const secondSubmit = form.dispatch("submit");
  releaseAction();
  await Promise.all([firstSubmit, secondSubmit]);

  assert.equal(actionCalls, 1, "Double-submit while in flight must invoke runAction only once");
  assert.equal(submitBtn.disabled, false);
  assert.equal(dialogEl.open, false);
});

test("GAP-07: searchModal discards stale out-of-order async search responses", async () => {
  const doc = makeMiniDom();
  const dialogEl = doc.createElement("dialog");
  const titleEl = doc.createElement("h2");
  const bodyEl = doc.createElement("div");
  const closeBtnEl = doc.createElement("button");
  dialogEl.append(titleEl, bodyEl, closeBtnEl);

  const resolvers = new Map();
  const ctrl = createSearchModalController({
    dialogEl,
    titleEl,
    bodyEl,
    closeBtnEl,
    app: {
      getScene: () => ({ room: { id: "study", name: "Study", route: "/study" }, allThings: [], kinds: {} }),
      getBlueprint: () => ({ rules: [] }),
      getSitemap: () => ({ rooms: [{ id: "study", route: "/study" }] }),
      runAction: async (verb, query) => {
        if (verb !== "search") return { ok: true, status: 200 };
        return new Promise((resolve) => {
          resolvers.set(query, resolve);
        });
      },
    },
  });

  await ctrl.open();
  const input = bodyEl.querySelector("input[type='search']");

  input.value = "old-slow";
  await input.dispatch("input");

  input.value = "new-fast";
  await input.dispatch("input");

  resolvers.get("new-fast")({
    ok: true,
    status: 200,
    results: [{ id: "fast-hit", kind: "memo", title: "Fast Fresh Result", slug: "fast", roomId: "study", snippet: "Fresh", isContent: true }],
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(bodyEl.textContent.includes("Fast Fresh Result"));

  resolvers.get("old-slow")({
    ok: true,
    status: 200,
    results: [{ id: "slow-hit", kind: "memo", title: "Stale Old Result", slug: "slow", roomId: "study", snippet: "Stale", isContent: true }],
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(bodyEl.textContent.includes("Stale Old Result"), false, "Stale out-of-order response must not overwrite newer results");
  assert.ok(bodyEl.textContent.includes("Fast Fresh Result"));
});

test("GAP-15: searchModal hides locked-room records without published:true while guest (rss-reader Saved Vault)", async () => {
  const doc = makeMiniDom();
  const dialogEl = doc.createElement("dialog");
  const titleEl = doc.createElement("h2");
  const bodyEl = doc.createElement("div");
  const closeBtnEl = doc.createElement("button");
  dialogEl.append(titleEl, bodyEl, closeBtnEl);

  let state = initWorld("rss-reader");
  const ctrl = createSearchModalController({
    dialogEl,
    titleEl,
    bodyEl,
    closeBtnEl,
    app: {
      getScene: () => getScene(state),
      getBlueprint: () => getBlueprint(state),
      getSitemap: () => getSitemap(state),
      isThingReadable: (id) => isThingReadable(state, id),
      getTransport: () => ({
        mode: "local",
        search: async (q, k) => searchWorld(state, q, k || null),
      }),
    },
  });

  await ctrl.open({ modeContext: "header" });
  const guestCatalogTitles = bodyEl.querySelectorAll(".record-card-title").map((el) => el.textContent);
  assert.equal(
    guestCatalogTitles.includes("Feed Architecture Notes"),
    false,
    "Guest Quick Search catalog must hide Feed Architecture Notes in locked Saved Vault",
  );

  const input = bodyEl.querySelector("input[type='search']");
  input.value = "Saved Clipping";
  await input.dispatch("input");
  await new Promise((resolve) => setTimeout(resolve, 0));
  const guestQueryTitles = bodyEl.querySelectorAll(".record-card-title").map((el) => el.textContent);
  assert.equal(
    guestQueryTitles.includes("Feed Architecture Notes"),
    false,
    "Guest Quick Search query must hide Feed Architecture Notes",
  );

  // Authenticate with Reader Pass -> becomes visible
  state = runAction(state, "use", "reader-pass", false, {}).state;
  await ctrl.open({ modeContext: "header" });
  const authedCatalogTitles = bodyEl.querySelectorAll(".record-card-title").map((el) => el.textContent);
  assert.equal(
    authedCatalogTitles.includes("Feed Architecture Notes"),
    true,
    "Authenticated Quick Search must display Feed Architecture Notes",
  );
});

test("GAP-16: composeModal [[wikilink]] autocomplete hides unpublished drafts and locked-room records while guest", async () => {
  const doc = makeMiniDom();
  const dialogEl = doc.createElement("dialog");
  const titleEl = doc.createElement("h2");
  const bodyEl = doc.createElement("div");
  const closeBtnEl = doc.createElement("button");
  dialogEl.append(titleEl, bodyEl, closeBtnEl);

  let state = initWorld("blog-wiki");
  const ctrl = createComposeModalController({
    dialogEl,
    titleEl,
    bodyEl,
    closeBtnEl,
    app: {
      getScene: () => getScene(state),
      getBlueprint: () => getBlueprint(state),
      getSitemap: () => getSitemap(state),
      isThingReadable: (id) => isThingReadable(state, id),
    },
  });

  ctrl.open();
  const bodyInput = bodyEl.querySelector("textarea[name='body']");
  assert.ok(bodyInput);
  bodyInput.value = "Check [[";
  bodyInput.selectionStart = bodyInput.value.length;
  bodyInput.selectionEnd = bodyInput.value.length;
  await bodyInput.dispatch("input");

  const guestSuggestionText = bodyEl
    .querySelectorAll(".wikilink-suggestions button")
    .map((b) => b.textContent)
    .join(" ");
  assert.equal(
    guestSuggestionText.includes("WASM Bundle Roadmap"),
    false,
    "Guest [[ autocomplete must hide unpublished WASM Bundle Roadmap draft",
  );
  assert.equal(
    guestSuggestionText.includes("Hello Racket World"),
    true,
    "Guest [[ autocomplete should still suggest published posts",
  );

  // Authenticate with Author Badge -> draft suggestion appears
  state = runAction(state, "use", "author-badge", false, {}).state;
  ctrl.open();
  const authedBodyInput = bodyEl.querySelector("textarea[name='body']");
  authedBodyInput.value = "Check [[WASM";
  authedBodyInput.selectionStart = authedBodyInput.value.length;
  authedBodyInput.selectionEnd = authedBodyInput.value.length;
  await authedBodyInput.dispatch("input");
  const authedSuggestionText = bodyEl
    .querySelectorAll(".wikilink-suggestions button")
    .map((b) => b.textContent)
    .join(" ");
  assert.equal(
    authedSuggestionText.includes("WASM Bundle Roadmap"),
    true,
    "Authenticated [[ autocomplete should include WASM Bundle Roadmap",
  );
});
