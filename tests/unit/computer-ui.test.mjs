import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildFallbackDesignHtml,
  createComputerScreenController,
  escapeHtml,
  filterAndSortRecords,
  resolveComputerKinds,
  resolveKindRules,
  resolveRecordsForKind,
  validateRecordPayload,
} from "../../adapters/browser/web/computer-ui.js";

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
      this.style = {};
      this._text = "";
      this.id = "";
      this.name = "";
      this.className = "";
      this.type = "";
      this.value = "";
      this.checked = false;
      this.disabled = false;
      this.hidden = false;
      this.open = false;
      this.returnValue = "";
      this.colSpan = 1;
      this.rows = 2;
      this.required = false;
      this.placeholder = "";
      this.htmlFor = "";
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
        await fn({ type, target: this, preventDefault() {}, stopPropagation() {}, ...ev });
      }
    }
    focus() {
      this.ownerDocument.activeElement = this;
    }
    showModal() {
      this.open = true;
    }
    close(val = "") {
      this.open = false;
      this.returnValue = val;
      const list = this.listeners.get("close") || [];
      for (const fn of list) {
        fn({ type: "close", target: this });
      }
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
      const walk = (node) => {
        for (const child of node.children) {
          if (parts.some((p) => matchesSimple(child, p))) {
            out.push(child);
          }
          walk(child);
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

function makeHerbariumScene(authenticated = false) {
  const blueprint = {
    worldId: "herbarium-archive",
    title: "Alpine Herbarium",
    subtitle: "Botanical Field Registry",
    createKinds: [
      {
        kind: "specimen",
        label: "Specimen",
        primaryVerb: "create",
        defaultRoomId: "conservatory-hall",
        isContent: true,
        properties: [
          { name: "title", label: "Common Name", type: "text", required: true },
          { name: "code", label: "Catalog Code", type: "slug", required: true, unique: true },
          { name: "elevation", label: "Elevation (m)", type: "number", required: true },
          { name: "verified", label: "Verified", type: "boolean", default: false },
          { name: "notes", label: "Field Notes", type: "markdown" },
        ],
      },
      {
        kind: "collector",
        label: "Collector",
        primaryVerb: "create",
        defaultRoomId: "conservatory-hall",
        properties: [
          { name: "name", type: "text", required: true },
          { name: "email", type: "email" },
        ],
      },
    ],
    rules: [
      {
        id: "require-badge-create-specimen",
        phase: "before",
        verb: "create",
        targetSpec: ["kind", "specimen"],
        condition: ["not", ["flag", "authenticated"]],
        effect: ["refuse", 401, "Curator access required."],
      },
      {
        id: "use-curator-token",
        phase: "instead",
        verb: "use",
        targetSpec: ["id", "curator-token"],
        condition: null,
        effect: ["set-flag", "authenticated", true],
      },
    ],
    relations: [
      {
        name: "collected-by",
        fromKind: "specimen",
        toKind: "collector",
        cardinality: "many-to-one",
      },
    ],
  };

  return {
    title: "Alpine Herbarium",
    subtitle: "Botanical Field Registry",
    theme: "swiss-editorial",
    design: { preset: "Swiss Editorial", siteName: "Alpine Herbarium" },
    room: {
      id: "conservatory-hall",
      name: "Conservatory Hall",
      route: "/conservatory",
      description: "Oak specimen cabinets and a brass terminal.",
    },
    flags: { authenticated },
    blueprint,
    recordsByKind: {
      specimen: [
        {
          id: "spec-edelweiss",
          kind: "specimen",
          roomId: "conservatory-hall",
          isContent: true,
          properties: {
            title: "Edelweiss",
            code: "edelweiss-01",
            elevation: 2400,
            verified: true,
            notes: "Collected near limestone ridge.",
          },
        },
        {
          id: "spec-gentian",
          kind: "specimen",
          roomId: "conservatory-hall",
          isContent: true,
          properties: {
            title: "Alpine Gentian",
            code: "gentian-02",
            elevation: 1850,
            verified: false,
            notes: "Deep cobalt petals in damp meadow.",
          },
        },
        {
          id: "spec-saxifrage",
          kind: "specimen",
          roomId: "conservatory-hall",
          isContent: true,
          properties: {
            title: "Purple Saxifrage",
            code: "saxifrage-03",
            elevation: 3100,
            verified: true,
            notes: "Cushion plant on granite scree.",
          },
        },
      ],
      collector: [
        {
          id: "col-linnea",
          kind: "collector",
          name: "Linnea Berg",
          email: "linnea@example.org",
        },
      ],
    },
    allThings: [
      {
        id: "curator-token",
        kind: "keyitem",
        name: "Curator Brass Token",
        roomId: "conservatory-hall",
        description: "Stamped brass access token.",
      },
    ],
  };
}

test("Form View steps records (Record X of N), filters in Find mode, inspects Layout, and recovers 401 via unlockHint", async () => {
  const doc = makeMiniDom();
  const dialogEl = doc.createElement("dialog");
  let scene = makeHerbariumScene(false);
  const executedActions = [];

  const controller = createComputerScreenController({
    dialogEl,
    doc,
    onExecuteAction: async ({ verb, direct, indirect, payload }) => {
      executedActions.push({ verb, direct, indirect, payload });
      if (verb === "use" && direct === "curator-token") {
        scene = { ...scene, flags: { ...scene.flags, authenticated: true } };
        return { ok: true, status: 200, messages: ["Curator terminal unlocked."], scene };
      }
      if (!scene.flags.authenticated && (verb === "update" || verb === "create" || verb === "delete")) {
        return {
          ok: false,
          status: 401,
          messages: ["Curator access required."],
          unlockHint: { thingId: "curator-token", name: "Curator Brass Token", verb: "use" },
          scene,
        };
      }
      if (verb === "update" && direct === "spec-gentian") {
        const list = scene.recordsByKind.specimen.map((r) =>
          r.id === "spec-gentian" ? { ...r, properties: { ...r.properties, ...payload } } : r,
        );
        scene = { ...scene, recordsByKind: { ...scene.recordsByKind, specimen: list } };
        return { ok: true, status: 200, messages: ["Specimen updated."], scene };
      }
      if (verb === "create") {
        const created = {
          id: "spec-new-1",
          kind: "specimen",
          roomId: "conservatory-hall",
          isContent: true,
          properties: { ...payload },
        };
        scene = {
          ...scene,
          recordsByKind: {
            ...scene.recordsByKind,
            specimen: [...scene.recordsByKind.specimen, created],
          },
        };
        return {
          ok: true,
          status: 201,
          messages: ["Specimen created."],
          diffs: [{ type: "create", id: "spec-new-1", kind: "specimen" }],
          scene,
        };
      }
      if (verb === "delete") {
        scene = {
          ...scene,
          recordsByKind: {
            ...scene.recordsByKind,
            specimen: scene.recordsByKind.specimen.filter((r) => r.id !== direct),
          },
        };
        return { ok: true, status: 200, messages: ["Specimen deleted."], scene };
      }
      return { ok: true, status: 200, messages: ["Done"], scene };
    },
    onSearchWorld: async (query) => {
      const q = String(query || "").toLowerCase();
      return scene.recordsByKind.specimen
        .filter((r) => JSON.stringify(r).toLowerCase().includes(q))
        .map((r) => ({ id: r.id, kind: r.kind, title: r.properties.title }));
    },
  });

  controller.open(scene);
  assert.equal(dialogEl.open, true);

  const counter1 = dialogEl.querySelector('[data-computer-role="record-counter"]');
  assert.equal(counter1.textContent, "Record 1 of 3");

  // Step forward to Record 2 of 3 (Alpine Gentian)
  await dialogEl.querySelector('[data-computer-role="next-record"]').dispatch("click");
  assert.equal(
    dialogEl.querySelector('[data-computer-role="record-counter"]').textContent,
    "Record 2 of 3",
  );
  const titleInput = dialogEl.querySelector('input[data-prop-name="title"]');
  assert.equal(titleInput.value, "Alpine Gentian");

  // Edit title and attempt Save while unauthenticated -> 401 preserves draft & renders unlockHint
  titleInput.value = "Alpine Gentian (Revised)";
  await dialogEl.querySelector('[data-computer-role="save-record"]').dispatch("click");

  assert.equal(
    dialogEl.querySelector('input[data-prop-name="title"]').value,
    "Alpine Gentian (Revised)",
    "Unsaved draft must be preserved after 401",
  );
  const unlockBtn = dialogEl.querySelector('[data-computer-role="unlock-btn"]');
  assert.ok(unlockBtn, "Inline 401 unlock recovery button must appear");
  assert.ok(unlockBtn.textContent.includes("Curator Brass Token"));
  assert.ok(unlockBtn.textContent.includes("Use"));

  // Click 1-tap unlock button -> authenticates & keeps preserved draft ready to save
  await unlockBtn.dispatch("click");
  assert.equal(scene.flags.authenticated, true);
  assert.equal(
    dialogEl.querySelector('input[data-prop-name="title"]').value,
    "Alpine Gentian (Revised)",
  );

  // Save now succeeds
  await dialogEl.querySelector('[data-computer-role="save-record"]').dispatch("click");
  assert.equal(scene.recordsByKind.specimen[1].properties.title, "Alpine Gentian (Revised)");

  // Inline validation prevents duplicate unique code on + New Record
  await dialogEl.querySelector('[data-computer-role="new-record"]').dispatch("click");
  assert.equal(
    dialogEl.querySelector('[data-computer-role="record-counter"]').textContent,
    "New Record (Unsaved)",
  );
  dialogEl.querySelector('input[data-prop-name="title"]').value = "Glacier Lily";
  dialogEl.querySelector('input[data-prop-name="code"]').value = "edelweiss-01";
  dialogEl.querySelector('input[data-prop-name="elevation"]').value = "2200";
  await dialogEl.querySelector('[data-computer-role="save-record"]').dispatch("click");
  assert.ok(
    dialogEl.querySelector(".computer-field-error")?.textContent.includes("unique"),
    "Unique constraint violation must show inline field error",
  );

  // Fix unique code and save new record -> Record 4 of 4
  dialogEl.querySelector('input[data-prop-name="code"]').value = "glacier-lily-04";
  await dialogEl.querySelector('[data-computer-role="save-record"]').dispatch("click");
  assert.equal(
    dialogEl.querySelector('[data-computer-role="record-counter"]').textContent,
    "Record 4 of 4",
  );

  // Delete newly created record -> returns to 3 records
  await dialogEl.querySelector('[data-computer-role="delete-record"]').dispatch("click");
  assert.equal(scene.recordsByKind.specimen.length, 3);

  // Switch to Find mode and filter using onSearchWorld + field criteria
  await dialogEl.querySelector('[data-form-mode="find"]').dispatch("click");
  const findQueryInput = dialogEl.querySelector('[data-computer-role="find-query"]');
  findQueryInput.value = "granite";
  await dialogEl.querySelector('[data-computer-role="find-form"]').dispatch("submit");
  const findHits = dialogEl.querySelectorAll('[data-computer-role="find-hit"]');
  assert.equal(findHits.length, 1);
  assert.ok(findHits[0].textContent.includes("Purple Saxifrage"));

  // Click Find hit to open in Browse mode
  await findHits[0].dispatch("click");
  assert.equal(dialogEl.querySelector('input[data-prop-name="title"]').value, "Purple Saxifrage");

  // Switch to Layout mode and verify field constraints & Kind rules
  await dialogEl.querySelector('[data-form-mode="layout"]').dispatch("click");
  const layoutText = dialogEl.querySelector('[data-computer-role="layout-inspector"]').textContent;
  assert.ok(layoutText.includes("required, unique"));
  assert.ok(layoutText.includes("require-badge-create-specimen") || layoutText.includes("Curator access required"));
  assert.ok(layoutText.includes("collected-by"));
});

test("Datasheet View sorts columns asc/desc, filters rows, jumps to Form View on row click, and creates new record", async () => {
  const doc = makeMiniDom();
  const dialogEl = doc.createElement("dialog");
  const scene = makeHerbariumScene(true);

  const controller = createComputerScreenController({ dialogEl, doc });
  controller.open(scene, { tab: "datasheet" });

  const initialRows = dialogEl.querySelectorAll('[data-computer-role="datasheet-row"]');
  assert.equal(initialRows.length, 3);

  // Sort by elevation ascending -> 1850 (Gentian), 2400 (Edelweiss), 3100 (Saxifrage)
  const elevationSortBtn = dialogEl.querySelector('[data-sort-field="elevation"]');
  assert.ok(elevationSortBtn, "Expected sortable column header for elevation");
  await elevationSortBtn.dispatch("click");
  const ascRows = dialogEl.querySelectorAll('[data-computer-role="datasheet-row"]');
  assert.equal(ascRows[0].dataset.recordId, "spec-gentian");
  assert.equal(ascRows[2].dataset.recordId, "spec-saxifrage");

  // Click again for descending -> 3100 (Saxifrage) first
  await dialogEl.querySelector('[data-sort-field="elevation"]').dispatch("click");
  const descRows = dialogEl.querySelectorAll('[data-computer-role="datasheet-row"]');
  assert.equal(descRows[0].dataset.recordId, "spec-saxifrage");
  assert.equal(descRows[2].dataset.recordId, "spec-gentian");

  // Quick filter narrows rows
  const filterInput = dialogEl.querySelector('[data-computer-role="datasheet-filter"]');
  filterInput.value = "limestone";
  await filterInput.dispatch("input");
  const filteredRows = dialogEl.querySelectorAll('[data-computer-role="datasheet-row"]');
  assert.equal(filteredRows.length, 1);
  assert.equal(filteredRows[0].dataset.recordId, "spec-edelweiss");

  // Clicking row jumps directly to that record in Form View
  await filteredRows[0].dispatch("click");
  assert.equal(controller.getState().tab, "form");
  assert.equal(controller.getState().recordId, "spec-edelweiss");
  assert.equal(dialogEl.querySelector('input[data-prop-name="title"]').value, "Edelweiss");

  // Switching back to Datasheet and clicking + New Record opens unsaved draft in Form View
  controller.setTab("datasheet");
  await dialogEl.querySelector('[data-computer-role="datasheet-new-record"]').dispatch("click");
  assert.equal(controller.getState().tab, "form");
  assert.equal(controller.getState().isNewRecord, true);
});

test("Modern Web and Vintage CRT / 1996 views switch cleanly inside sandboxed <iframe srcdoc> with zero XSS", async () => {
  const doc = makeMiniDom();
  const dialogEl = doc.createElement("dialog");
  const scene = makeHerbariumScene(true);
  // Inject additional records so CRT pagination (+Page / -Page) exercises multiple pages
  for (let i = 4; i <= 8; i += 1) {
    scene.recordsByKind.specimen.push({
      id: `spec-extra-${i}`,
      kind: "specimen",
      roomId: "conservatory-hall",
      properties: {
        title: `<script>alert("xss-${i}")</script> Flora ${i}`,
        code: `flora-${i}`,
        elevation: 1500 + i * 100,
        verified: true,
        notes: `Notes for sample ${i}`,
      },
    });
  }

  const previewCalls = [];
  const controller = createComputerScreenController({
    dialogEl,
    doc,
    crtPageSize: 3,
    renderDesignPreviewHtml: (sc, opts) => {
      previewCalls.push(opts.mode);
      if (opts.mode === "modern") {
        return `<!DOCTYPE html><html><body><main><h1>Modern:${escapeHtml(sc.title)}</h1></main></body></html>`;
      }
      if (opts.mode === "vintage-web-1996") {
        return `<!DOCTYPE html><html><body bgcolor="#c0c0c0"><h1>1996:${escapeHtml(sc.title)}</h1></body></html>`;
      }
      return "";
    },
  });

  controller.open(scene, { tab: "modern" });
  const modernFrame = dialogEl.querySelector("iframe");
  assert.ok(modernFrame);
  assert.equal(modernFrame.getAttribute("sandbox"), "");
  assert.ok(modernFrame.getAttribute("srcdoc").includes("Modern:Alpine Herbarium"));

  // Switch to Tab 4 (Vintage CRT / 1996) -> defaults to Connection Machine CRT split-pane + CRT srcdoc
  await dialogEl.querySelector('[data-computer-tab="vintage"]').dispatch("click");
  const crtSurface = dialogEl.querySelector('[data-computer-role="crt-surface"]');
  assert.ok(crtSurface);
  assert.ok(
    dialogEl.querySelector('[data-computer-role="crt-page-info"]').textContent.includes("Page 1 of"),
  );
  const page1Items = dialogEl.querySelectorAll('[data-computer-role="crt-match-item"]');
  assert.equal(page1Items.length, 3);

  // Step +Page -> advances to Page 2 and updates match list & active record body
  await dialogEl.querySelector('[data-computer-role="crt-next-page"]').dispatch("click");
  assert.ok(
    dialogEl.querySelector('[data-computer-role="crt-page-info"]').textContent.includes("Page 2 of"),
  );
  const page2Items = dialogEl.querySelectorAll('[data-computer-role="crt-match-item"]');
  assert.equal(page2Items.length, 3);
  await page2Items[1].dispatch("click");
  const activeBody = dialogEl.querySelector('[data-computer-role="crt-record-body"]').textContent;
  assert.ok(activeBody.includes("Notes for sample 5"));

  // Verify CRT fallback HTML escaped <script> tags
  const crtIframe = dialogEl.querySelector("iframe");
  assert.equal(crtIframe.getAttribute("sandbox"), "");
  assert.equal(crtIframe.getAttribute("srcdoc").includes("<script>"), false);
  assert.ok(crtIframe.getAttribute("srcdoc").includes("&lt;script&gt;"));

  // Toggle inside Tab 4 to 1996 Web view -> renders 1996 Web inside <iframe sandbox="" srcdoc="...">
  await dialogEl.querySelector('[data-vintage-mode="web-1996"]').dispatch("click");
  const web1996Frame = dialogEl.querySelector("iframe");
  assert.equal(web1996Frame.getAttribute("sandbox"), "");
  assert.ok(web1996Frame.getAttribute("srcdoc").includes("1996:Alpine Herbarium"));
  assert.deepEqual(previewCalls, [
    "modern",
    "vintage-crt",
    "vintage-crt",
    "vintage-crt",
    "vintage-web-1996",
  ]);
});

test("Keyboard ArrowRight/ArrowLeft/Home/End navigation switches tabs and computer-ui.js has zero innerHTML", () => {
  const doc = makeMiniDom();
  const dialogEl = doc.createElement("dialog");
  const controller = createComputerScreenController({ dialogEl, doc });
  controller.open(makeHerbariumScene(true));

  const formTab = dialogEl.querySelector("#computer-tab-form");
  formTab.dispatch("keydown", { key: "ArrowRight" });
  assert.equal(controller.getState().tab, "datasheet");

  dialogEl.querySelector("#computer-tab-datasheet").dispatch("keydown", { key: "End" });
  assert.equal(controller.getState().tab, "vintage");

  dialogEl.querySelector("#computer-tab-vintage").dispatch("keydown", { key: "Home" });
  assert.equal(controller.getState().tab, "form");

  dialogEl.querySelector("#computer-tab-form").dispatch("keydown", { key: "ArrowLeft" });
  assert.equal(controller.getState().tab, "vintage");

  const src = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/computer-ui.js"),
    "utf8",
  );
  assert.equal(/\binnerHTML\b/.test(src), false, "computer-ui.js must never reference innerHTML");

  const css = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/styles/computer.css"),
    "utf8",
  );
  assert.ok(css.includes("min-block-size: 44px"), "computer.css must enforce >= 44px touch targets");
  assert.ok(css.includes(":focus-visible"), "computer.css must style visible focus rings");
});

test("Pure helpers handle fallback HTML escaping, validation, sorting, and kind resolution", () => {
  const scene = makeHerbariumScene(true);
  const kinds = resolveComputerKinds(scene, scene.blueprint);
  assert.deepEqual(
    kinds.map((k) => k.kind),
    ["specimen", "collector"],
  );

  const recs = resolveRecordsForKind(scene, "specimen");
  assert.equal(recs.length, 3);

  const sorted = filterAndSortRecords(recs, { query: "", sortField: "elevation", sortDir: "asc" });
  assert.equal(sorted[0].id, "spec-gentian");
  assert.equal(sorted[2].id, "spec-saxifrage");

  const validation = validateRecordPayload(
    kinds[0],
    { title: "", code: "edelweiss-01", elevation: "nan" },
    recs,
    "spec-gentian",
  );
  assert.equal(validation.valid, false);
  assert.ok(validation.fieldErrors.title);
  assert.ok(validation.fieldErrors.code);
  assert.ok(validation.fieldErrors.elevation);

  const rulesInfo = resolveKindRules(scene.blueprint, "specimen");
  assert.equal(rulesInfo.rules.length, 1);
  assert.equal(rulesInfo.relations.length, 1);

  const xssHtml = buildFallbackDesignHtml(
    { title: '<img src=x onerror="alert(1)">', room: { name: "Lab", route: "/lab" } },
    { mode: "modern" },
  );
  assert.equal(xssHtml.includes("<img"), false);
  assert.ok(xssHtml.includes("&lt;img"));
});

test("Five-tab Computer Screen preserves #computer-tab-modern, #computer-tab-spec, #computer-tab-vintage and aliases", () => {
  const doc = makeMiniDom();
  const dialogEl = doc.createElement("dialog");
  const scene = makeHerbariumScene(true);
  scene.lslSource = '#lang lsl\nTitle is "Herbarium".\nLab is a room at "/lab".';
  const controller = createComputerScreenController({ dialogEl, doc });
  controller.open(scene);

  const tabs = dialogEl.querySelectorAll("[role=\"tab\"]");
  assert.equal(tabs.length, 5);
  assert.ok(dialogEl.querySelector("#computer-tab-form"));
  assert.ok(dialogEl.querySelector("#computer-tab-datasheet"));
  assert.ok(dialogEl.querySelector("#computer-tab-modern"));
  assert.ok(dialogEl.querySelector("#computer-tab-spec"));
  assert.ok(dialogEl.querySelector("#computer-tab-vintage"));

  controller.switchTab("template");
  assert.equal(controller.getState().tab, "modern");

  controller.switchTab("spec");
  assert.equal(controller.getState().tab, "spec");
  const specEditor = dialogEl.querySelector('[data-computer-role="spec-editor"]');
  assert.ok(specEditor);
  assert.ok(specEditor.value.includes('Title is "Herbarium"'));

  controller.switchTab("shell");
  assert.equal(controller.getState().tab, "vintage");
});

test("CLI Shell REPL executes ls, status, cd /route, open, new, fork, return, exit and command history", async () => {
  const doc = makeMiniDom();
  const dialogEl = doc.createElement("dialog");
  const scene = makeHerbariumScene(true);
  const runCalls = [];
  let forkCalls = 0;
  let returnCalls = 0;
  let closeReason = null;

  const controller = createComputerScreenController({
    dialogEl,
    doc,
    onRunCommand: async (cmd) => {
      runCalls.push(cmd);
      return { ok: true, output: `Executed ${cmd}` };
    },
    onForkWorld: async () => {
      forkCalls += 1;
      return { ok: true, message: "Forked test world." };
    },
    onPortalReturn: async () => {
      returnCalls += 1;
      return { ok: true, message: "Returned to hub." };
    },
    onClose: (reason) => {
      closeReason = reason;
    },
  });

  controller.open(scene, { tab: "shell", vintageMode: "cli-shell" });
  assert.equal(controller.getState().tab, "vintage");
  assert.equal(controller.getState().vintageMode, "cli-shell");

  const runCli = async (commandText) => {
    const input = dialogEl.querySelector('[data-computer-role="cli-input"]');
    const form = dialogEl.querySelector("form");
    assert.ok(input && form, `Missing CLI input/form for command: ${commandText}`);
    input.value = commandText;
    await form.dispatch("submit");
  };

  await runCli("ls");
  await runCli("status");
  await runCli("cd /archive");
  assert.deepEqual(runCalls, ["go /archive"]);

  await runCli("fork");
  assert.equal(forkCalls, 1);

  await runCli("return");
  assert.equal(returnCalls, 1);

  // History navigation via ArrowUp / ArrowDown
  const histInput = dialogEl.querySelector('[data-computer-role="cli-input"]');
  histInput.dispatch("keydown", { key: "ArrowUp" });
  assert.equal(histInput.value, "return");
  histInput.dispatch("keydown", { key: "ArrowUp" });
  assert.equal(histInput.value, "fork");
  histInput.dispatch("keydown", { key: "ArrowDown" });
  assert.equal(histInput.value, "return");

  await runCli("open gentian");
  assert.equal(controller.getState().tab, "form");
  assert.equal(controller.getState().recordIndex, 1);

  controller.switchTab("shell");
  await runCli("new specimen");
  assert.equal(controller.getState().tab, "form");
  assert.equal(controller.getState().isNewRecord, true);

  controller.switchTab("shell");
  await runCli("exit");
  assert.equal(closeReason, "cli-exit");
  assert.equal(controller.getState().open, false);
});

test("Escape and Step Back restore previous focus and preserve active world route & edits without mutating world state", () => {
  const doc = makeMiniDom();
  const triggerBtn = doc.createElement("button");
  triggerBtn.focus();
  assert.equal(doc.activeElement, triggerBtn);

  const dialogEl = doc.createElement("dialog");
  const scene = makeHerbariumScene(true);
  const closedEvents = [];

  const controller = createComputerScreenController({
    dialogEl,
    doc,
    specSource: '#lang lsl\nTitle "Herbarium".',
    onClose: (reason, snap) => closedEvents.push({ reason, snap }),
  });

  controller.open(scene, { previousFocusElement: triggerBtn, tab: "spec" });
  assert.equal(controller.getState().open, true);
  assert.equal(scene.room.route, "/conservatory");

  dialogEl.dispatch("keydown", { key: "Escape" });
  assert.equal(controller.getState().open, false);
  assert.equal(closedEvents[0].reason, "escape");
  assert.equal(closedEvents[0].snap.activeRoomId, "conservatory-hall");
  assert.equal(doc.activeElement, triggerBtn);
  assert.equal(scene.room.route, "/conservatory");

  controller.open(scene, { previousFocusElement: triggerBtn, tab: "form" });
  const stepBackBtn = dialogEl.querySelector('[data-computer-action="step-back"]');
  assert.ok(stepBackBtn);
  stepBackBtn.dispatch("click");
  assert.equal(controller.getState().open, false);
  assert.equal(closedEvents[1].reason, "step-back");
  assert.equal(closedEvents[1].snap.activeRoomId, "conservatory-hall");
  assert.equal(doc.activeElement, triggerBtn);
  assert.equal(scene.room.route, "/conservatory");
});

test("Form edits sync immediately into Datasheet view and update scene records", async () => {
  const doc = makeMiniDom();
  const dialogEl = doc.createElement("dialog");
  let scene = makeHerbariumScene(true);

  const controller = createComputerScreenController({
    dialogEl,
    doc,
    onExecuteAction: async ({ verb, direct, payload }) => {
      if (verb === "update") {
        scene = {
          ...scene,
          recordsByKind: {
            ...scene.recordsByKind,
            specimen: scene.recordsByKind.specimen.map((t) =>
              t.id === direct ? { ...t, properties: { ...t.properties, ...payload } } : t,
            ),
          },
        };
        return { ok: true, status: 200, scene, messages: ["Saved."] };
      }
      return { ok: true, status: 200, scene };
    },
  });

  controller.open(scene, { tab: "form" });
  const formNotes = dialogEl.querySelector('[data-prop-name="notes"]');
  assert.ok(formNotes, "Expected notes input in Form View");
  formNotes.value = "coastal chalk marsh";
  await formNotes.dispatch("input");

  const saveBtn = dialogEl.querySelector('[data-computer-role="save-record"]');
  assert.ok(saveBtn, "Expected save-record button in Form View");
  await saveBtn.dispatch("click");
  await new Promise((r) => setTimeout(r, 0));

  controller.switchTab("datasheet");
  const tableText = dialogEl.querySelector("table")?.textContent || "";
  assert.ok(tableText.includes("coastal chalk marsh"), `Datasheet missing updated value: ${tableText}`);
});
