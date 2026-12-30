import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  enqueueOfflineEdit,
  listOfflineEdits,
  updateOfflineEdit,
  removeOfflineEdit,
  saveSiteSyncMeta,
  loadSiteSyncMeta,
} from "../../adapters/browser/web/storage.js";
import {
  mergeSiteStates,
  applyConflictResolutions,
  createSyncController,
} from "../../adapters/browser/web/sync.js";
import {
  deleteHumanVoiceover,
  readHumanVoiceover,
  saveHumanVoiceover,
  uploadMediaToEdge,
} from "../../adapters/browser/web/media-capture.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(__dirname, "../../adapters/browser/web");
const distDir = path.resolve(__dirname, "../../dist");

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
      this.returnValue = "";
      this.value = "";
      this.checked = false;
      this.type = "";
      this.name = "";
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
    close(val = "") {
      this.open = false;
      if (val !== undefined) this.returnValue = String(val);
    }
  }
  return doc;
}

test("storage outbox queues, coalesces by slug, updates, and removes offline edits", async () => {
  await saveSiteSyncMeta("blog-wiki", {
    slug: "blog-wiki",
    baseVersion: 3,
    baseState: { worldId: "blog-wiki", currentRoom: "site", entities: [], relations: [] },
  });
  const loadedMeta = await loadSiteSyncMeta("blog-wiki");
  assert.equal(loadedMeta.baseVersion, 3);

  const first = await enqueueOfflineEdit({
    slug: "blog-wiki",
    isExisting: true,
    expectedVersion: 3,
    baseState: loadedMeta.baseState,
    payload: { title: "Draft 1", world_template: "blog-wiki", state_json: { entities: [{ id: "p1", name: "P1" }] }, published: true },
  });
  assert.ok(first.id);

  // Coalescing a second offline edit for the same slug keeps initial expectedVersion/baseState
  const second = await enqueueOfflineEdit({
    slug: "blog-wiki",
    isExisting: true,
    expectedVersion: 99,
    baseState: { different: true },
    payload: { title: "Draft 2", world_template: "blog-wiki", state_json: { entities: [{ id: "p1", name: "P1b" }] }, published: true },
  });
  assert.equal(second.id, first.id);
  assert.equal(second.expectedVersion, 3);
  assert.equal(second.payload.title, "Draft 2");

  const list1 = await listOfflineEdits();
  assert.equal(list1.filter((e) => e.slug === "blog-wiki").length, 1);

  await updateOfflineEdit({ ...second, status: "conflict" });
  const list2 = await listOfflineEdits();
  assert.equal(list2.find((e) => e.slug === "blog-wiki")?.status, "conflict");

  await removeOfflineEdit(first.id);
  const list3 = await listOfflineEdits();
  assert.equal(list3.filter((e) => e.slug === "blog-wiki").length, 0);
});

test("mergeSiteStates auto-merges disjoint edits cleanly", () => {
  const base = {
    worldId: "blog-wiki",
    currentRoom: "wiki",
    flags: {},
    relations: [],
    entities: [
      { id: "doc-1", kind: "wikipage", name: "Home", room: "wiki", description: "Intro", properties: { title: "Home", body: "v1" } },
      { id: "doc-2", kind: "wikipage", name: "Guide", room: "wiki", description: "Docs", properties: { title: "Guide", body: "v1" } },
    ],
  };
  const local = {
    ...base,
    entities: [
      base.entities[0],
      base.entities[1],
      { id: "doc-3", kind: "wikipage", name: "Offline Note", room: "wiki", description: "Added offline", properties: { title: "Offline Note", body: "mobile" } },
    ],
  };
  const remote = {
    ...base,
    entities: [
      base.entities[0],
      { ...base.entities[1], properties: { title: "Guide", body: "v2 remote edit" } },
    ],
  };

  const merged = mergeSiteStates(base, local, remote);
  assert.equal(merged.conflicts.length, 0);
  assert.ok(merged.autoMergedCount >= 2);
  const names = merged.mergedState.entities.map((e) => e.id).sort();
  assert.deepEqual(names, ["doc-1", "doc-2", "doc-3"]);
  assert.equal(
    merged.mergedState.entities.find((e) => e.id === "doc-2")?.properties?.body,
    "v2 remote edit",
  );
});

test("mergeSiteStates detects overlapping field conflicts and applyConflictResolutions applies choices", () => {
  const base = {
    worldId: "blog-wiki",
    currentRoom: "wiki",
    flags: {},
    relations: [],
    entities: [
      { id: "doc-1", kind: "wikipage", name: "Home", room: "wiki", description: "Base", properties: { title: "Home", body: "orig" } },
    ],
  };
  const local = {
    ...base,
    entities: [
      { id: "doc-1", kind: "wikipage", name: "Home", room: "wiki", description: "Base", properties: { title: "Home", body: "mobile rewrite" } },
    ],
  };
  const remote = {
    ...base,
    entities: [
      { id: "doc-1", kind: "wikipage", name: "Home", room: "wiki", description: "Base", properties: { title: "Home", body: "desktop rewrite" } },
    ],
  };

  const merged = mergeSiteStates(base, local, remote);
  assert.equal(merged.conflicts.length, 1);
  assert.equal(merged.conflicts[0].entityId, "doc-1");
  assert.ok(merged.conflicts[0].fieldConflicts.some((fc) => fc.field === "properties.body"));

  const keepLocal = applyConflictResolutions(merged, { "doc-1": "local" });
  assert.equal(keepLocal.entities[0].properties.body, "mobile rewrite");

  const keepServer = applyConflictResolutions(merged, { "doc-1": "server" });
  assert.equal(keepServer.entities[0].properties.body, "desktop rewrite");
});

test("createSyncController queues offline edits, auto-merges disjoint 409s, and prompts dialog on true 409 conflicts", async () => {
  const doc = makeMiniDom();
  const statusSlotEl = doc.createElement("div");
  statusSlotEl.id = "pwa-status-slot";
  const dialogEl = doc.createElement("dialog");
  dialogEl.id = "conflict-dialog";
  const headerEl = doc.createElement("div");
  const titleEl = doc.createElement("h2");
  titleEl.id = "conflict-dialog-title";
  const closeBtnEl = doc.createElement("button");
  closeBtnEl.id = "conflict-close-btn";
  headerEl.append(titleEl, closeBtnEl);
  const bodyEl = doc.createElement("div");
  bodyEl.id = "conflict-dialog-body";
  dialogEl.append(headerEl, bodyEl);

  let online = false;
  let importedSnapshots = [];
  const calls = [];
  const base = {
    worldId: "blog-wiki",
    currentRoom: "wiki",
    flags: {},
    relations: [],
    entities: [
      { id: "a", kind: "wikipage", name: "A", room: "wiki", description: "d", properties: { title: "A", body: "v1" } },
    ],
  };

  // Disjoint server state: added B on server while local added C offline
  const serverV2Disjoint = {
    ...base,
    entities: [
      ...base.entities,
      { id: "b", kind: "wikipage", name: "B", room: "wiki", description: "d", properties: { title: "B", body: "srv" } },
    ],
  };

  let attempt = 0;
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    attempt += 1;
    if (attempt === 1) {
      return {
        ok: false,
        status: 409,
        json: async () => ({
          ok: false,
          status: 409,
          code: "VERSION_CONFLICT",
          version: 2,
          site: { slug: "sync-disjoint", title: "Sync Test", version: 2, published: true, state: serverV2Disjoint },
        }),
      };
    }
    const parsed = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        status: 200,
        site: { slug: "sync-disjoint", title: "Sync Test", version: 3, published: true, state: parsed.state_json },
      }),
    };
  };

  const sync = createSyncController({
    doc,
    dialogEl,
    statusSlotEl,
    fetchImpl,
    isOnline: () => online,
    app: {
      announce: () => {},
      importPublishedState: async (st) => {
        importedSnapshots.push(st);
        return { ok: true };
      },
    },
  });

  // Clean any prior state for sync-disjoint
  for (const item of await listOfflineEdits()) {
    await removeOfflineEdit(item.id);
  }

  const localC = {
    ...base,
    entities: [
      ...base.entities,
      { id: "c", kind: "wikipage", name: "C", room: "wiki", description: "d", properties: { title: "C", body: "loc" } },
    ],
  };

  const queued = await sync.syncSiteSave({
    slug: "sync-disjoint",
    title: "Sync Test",
    worldTemplate: "blog-wiki",
    stateJson: localC,
    published: true,
    expectedVersion: 1,
    baseState: base,
    isExisting: true,
  });
  assert.equal(queued.queued, true);
  assert.ok(statusSlotEl.textContent.includes("Offline"));

  // Come online and flush -> hits 409 v2 disjoint, auto-merges B+C, retries PUT with expectedVersion 2 -> succeeds
  online = true;
  const flushed = await sync.flushOutbox();
  assert.equal(flushed.syncedCount, 1);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.expectedVersion, 2);
  assert.deepEqual(
    calls[1].body.state_json.entities.map((e) => e.id).sort(),
    ["a", "b", "c"],
  );
  assert.ok(importedSnapshots.length >= 1);

  // Now test overlapping conflict opens dialog and Keep Server resolves it
  const overlapFetch = async () => ({
    ok: false,
    status: 409,
    json: async () => ({
      ok: false,
      status: 409,
      code: "VERSION_CONFLICT",
      version: 5,
      site: {
        slug: "sync-overlap",
        title: "Overlap",
        version: 5,
        published: true,
        state: {
          ...base,
          entities: [{ id: "a", kind: "wikipage", name: "A", room: "wiki", description: "d", properties: { title: "A", body: "SERVER EDIT" } }],
        },
      },
    }),
  });

  const sync2 = createSyncController({
    doc,
    dialogEl,
    statusSlotEl,
    fetchImpl: overlapFetch,
    isOnline: () => true,
    app: {
      announce: () => {},
      importPublishedState: async (st) => {
        importedSnapshots.push(st);
        return { ok: true };
      },
    },
  });

  const conflictRes = await sync2.syncSiteSave({
    slug: "sync-overlap",
    title: "Overlap",
    worldTemplate: "blog-wiki",
    stateJson: {
      ...base,
      entities: [{ id: "a", kind: "wikipage", name: "A", room: "wiki", description: "d", properties: { title: "A", body: "LOCAL EDIT" } }],
    },
    published: true,
    expectedVersion: 1,
    baseState: base,
    isExisting: true,
  });
  assert.equal(conflictRes.conflict, true);
  assert.equal(dialogEl.open, true);
  assert.ok(bodyEl.textContent.includes("LOCAL EDIT") || bodyEl.textContent.includes("A"));

  const keepServerBtn = bodyEl.querySelector("#conflict-keep-server-btn");
  assert.ok(keepServerBtn);
  await keepServerBtn.dispatch("click");
  assert.equal(dialogEl.open, false);
  const remainingOverlap = (await listOfflineEdits()).filter((e) => e.slug === "sync-overlap");
  assert.equal(remainingOverlap.length, 0);
});

test("manifest.webmanifest and sw.js satisfy relative asset path invariants and precache completeness", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(webDir, "manifest.webmanifest"), "utf8"));
  assert.equal(manifest.start_url, "./");
  assert.equal(manifest.scope, "./");
  assert.equal(manifest.display, "standalone");
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);
  for (const icon of manifest.icons) {
    assert.ok(icon.src.startsWith("./assets/pwa-icon"));
  }

  const swSource = fs.readFileSync(path.join(webDir, "sw.js"), "utf8");
  const absAssetRe = /["']\/(?:assets|js|css|style\.css|app\.js|index\.html|manifest\.json)/;
  assert.equal(absAssetRe.test(swSource), false, "sw.js must use relative paths for GitHub Pages subpath hosting");

  for (const requiredRel of [
    "./",
    "./index.html",
    "./manifest.webmanifest",
    "./app.js",
    "./js-entry.js",
    "./theme-init.js",
    "./sw-precache-manifest.json",
  ]) {
    assert.ok(swSource.includes(requiredRel), `sw.js must include bootstrap entry ${requiredRel}`);
  }
  assert.ok(swSource.includes("resp.status !== 200"));
  assert.equal(swSource.includes("./voice.js"), false);
  assert.equal(swSource.includes("./earcons.js"), false);

  const swPrecachePath = path.join(distDir, "sw-precache-manifest.json");
  if (fs.existsSync(swPrecachePath)) {
    const swPrecache = JSON.parse(fs.readFileSync(swPrecachePath, "utf8"));
    assert.ok(Array.isArray(swPrecache.files));
    assert.ok(swPrecache.files.includes("./js/modules/adapters/browser/entry.rkt.js"));
    for (const requiredRel of [
      "./auth/vault.js",
      "./compose-modal.js",
      "./search-modal.js",
      "./static-bundle.js",
      "./modes/lsl-editor.js",
      "./pub-wiki.js",
      "./assets/alley-plate.webp",
      "./assets/bar-plate.webp",
      "./assets/vip-plate.webp",
      "./assets/flopperus-plate.webp",
      "./assets/blog-plate.webp",
      "./assets/linkedin-plate.webp",
      "./assets/larry-sheet.png",
      "./assets/larry-noir-sheet.png",
      "./assets/nsfw/catalog-pack.json",
    ]) {
      assert.ok(swPrecache.files.includes(requiredRel), `sw-precache-manifest.json must include ${requiredRel}`);
    }
    for (const rel of swPrecache.files) {
      assert.ok(rel.startsWith("./"), `Precache path must be relative: ${rel}`);
      assert.equal(rel.includes(".."), false);
      assert.equal(rel.endsWith(".ogg"), false);
      assert.equal(rel.endsWith(".zo"), false);
      assert.equal(rel.startsWith("./assets/nsfw/img/"), false, `Lazy catalog image must not be precached: ${rel}`);
    }
  }
});

test("offline voiceovers queue in IndexedDB/fallback and auto-flush on reconnect after auth re-probe", async () => {
  const sampleText = "Offline travel tutorial narration check.";
  const netFail = await uploadMediaToEdge({
    siteSlug: "travel-blog",
    kind: "voiceover",
    blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/ogg" }),
    mimeType: "audio/ogg",
    fetchImpl: async () => {
      throw new Error("Offline");
    },
  });
  assert.equal(netFail.ok, false);
  assert.equal(netFail.networkError, true);
  assert.equal(netFail.status, 0);

  await saveHumanVoiceover({
    text: sampleText,
    speaker: "narrator",
    bytes: new Uint8Array([1, 2, 3, 4]),
    mimeType: "audio/ogg",
    pendingSync: true,
    syncSiteSlug: "travel-blog",
    syncApiBase: "./",
  });

  const doc = makeMiniDom();
  const statusSlotEl = doc.createElement("div");
  let online = false;
  let probed = false;
  let edgeSignedIn = false;
  const uploadCalls = [];

  const sync = createSyncController({
    doc,
    statusSlotEl,
    isOnline: () => online,
    uploadMediaImpl: async (args) => {
      uploadCalls.push(args);
      return { ok: true, media: { url: "./u/larry/travel-blog/voiceovers/clip.ogg" } };
    },
    app: {
      announce: () => {},
      getAuthController: () => ({
        getState: () => ({
          edgeAvailable: edgeSignedIn,
          authenticated: edgeSignedIn,
          user: edgeSignedIn ? { handle: "larry" } : null,
          edgeUrl: "./",
          publish: { slug: "travel-blog" },
        }),
        probeSession: async () => {
          probed = true;
          edgeSignedIn = true;
          return { edgeAvailable: true, authenticated: true };
        },
      }),
    },
  });

  const offlineStatus = await sync.refreshStatus();
  assert.ok(offlineStatus.pending >= 1);
  assert.equal(offlineStatus.pendingMedia, 1);

  online = true;
  const flushed = await sync.flushOutbox();
  assert.equal(probed, true);
  assert.equal(flushed.syncedMediaCount, 1);
  assert.equal(uploadCalls.length, 1);
  assert.equal(uploadCalls[0].siteSlug, "travel-blog");

  const updated = await readHumanVoiceover(sampleText, "narrator");
  assert.equal(updated.pendingSync, false);
  assert.equal(updated.remoteUrl, "./u/larry/travel-blog/voiceovers/clip.ogg");

  const afterStatus = await sync.refreshStatus();
  assert.equal(afterStatus.pendingMedia, 0);

  await deleteHumanVoiceover(sampleText, "narrator");
});
