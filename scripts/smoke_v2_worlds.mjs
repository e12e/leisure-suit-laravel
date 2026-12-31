import assert from "node:assert/strict";
import {
  listWorlds,
  initWorld,
  compileLsl,
  initCustomWorld,
  getScene,
  getVocabulary,
  getSitemap,
  searchWorld,
  runCommand,
  runAction,
  getBlueprint,
  exportState,
  importState,
  markdownExcerpt,
  markdownToc,
} from "../dist/js-entry.js";
import {
  DB_NAME,
  DB_VERSION,
  STORE_NAME,
  RECORD_KEY,
  DEFAULT_WORLD_ID,
  normalizeWorldId,
  recordKeyForWorld,
  saveState,
  loadState,
  clearState,
} from "../dist/storage.js";
import {
  readWorldIdFromLocation,
  writeWorldIdToLocation,
  LocalRacketScriptTransport,
  ServerApiTransport,
  createTransport,
} from "../dist/transport.js";

function assertPlainJsValue(val, path = "root") {
  if (val === null || typeof val === "boolean" || typeof val === "number" || typeof val === "string") {
    return;
  }
  if (Array.isArray(val)) {
    for (let i = 0; i < val.length; i += 1) {
      assertPlainJsValue(val[i], `${path}[${i}]`);
    }
    return;
  }
  assert.equal(typeof val, "object", `Expected plain object at ${path}, got ${typeof val}`);
  const proto = Object.getPrototypeOf(val);
  assert.ok(
    proto === Object.prototype || proto === null,
    `Expected plain JS object at ${path}, got prototype ${proto?.constructor?.name}`
  );
  for (const [k, v] of Object.entries(val)) {
    assert.equal(typeof k, "string", `Expected string key at ${path}.${k}`);
    assertPlainJsValue(v, `${path}.${k}`);
  }
}

// ===========================================================================
// Part A: dist/js-entry.js Multi-World, Sitemap, Travel, Update & Search
// ===========================================================================

// A1. listWorlds & default/invalid world handling
const worlds = listWorlds();
assertPlainJsValue(worlds, "worlds");
assert.equal(worlds.length, 11);
assert.deepEqual(
  worlds.map((w) => w.id),
  ["leftys-bar", "blog-wiki", "tiny-linkedin", "oregon-trail", "where-is-larry", "chirper", "rss-reader", "client-homepage", "webapp-tutorial", "nsfw-catalog", "corporate-wiki"]
);
for (const w of worlds) {
  assert.equal(typeof w.title, "string");
  assert.equal(typeof w.intro, "string");
  const minCount = w.id === "chirper" ? 2 : 3;
  assert.ok(w.routeCount >= minCount);
  assert.ok(Array.isArray(w.kinds) && w.kinds.length >= minCount);
}

// Omitted, null, undefined, and blank worldId default to "leftys-bar"
for (const arg of [undefined, null, "", "   "]) {
  const stDefault = arg === undefined ? initWorld() : initWorld(arg);
  assert.equal(getScene(stDefault).room.id, "back-alley");
}
assert.throws(() => initWorld("unknown-world"), /Unknown worldId/i);
assert.throws(() => getBlueprint("unknown-world"), /Unknown worldId/i);

// A2. getBlueprint across all 11 worlds
for (const wid of ["leftys-bar", "blog-wiki", "tiny-linkedin", "oregon-trail", "where-is-larry", "rss-reader", "chirper", "client-homepage", "webapp-tutorial", "nsfw-catalog", "corporate-wiki"]) {
  const bp = getBlueprint(wid);
  assertPlainJsValue(bp, `blueprint.${wid}`);
  assert.equal(bp.worldId, wid);
  assert.equal(typeof bp.title, "string");
  assert.equal(typeof bp.intro, "string");
  assert.equal(typeof bp.initialRoom, "string");
  const minCount = wid === "chirper" ? 2 : 3;
  assert.ok(bp.routes.length >= minCount);
  assert.ok(Array.isArray(bp.models) && bp.models.length >= minCount);
  assert.ok(Array.isArray(bp.relations));
  const minRules = wid === "corporate-wiki" ? 3 : 8;
  assert.ok(Array.isArray(bp.rules) && bp.rules.length >= minRules);
  assert.ok(bp.lslSource.startsWith("#lang lsl"));
}
assert.equal(getBlueprint().worldId, "leftys-bar");

// A3. leftys-bar: sitemap, travel 401 guard -> auth -> travel 200, searchWorld (incl. inventory roomId === null)
{
  let s = initWorld("leftys-bar");
  const sm0 = getSitemap(s);
  assertPlainJsValue(sm0, "leftys.sitemap0");
  assert.equal(sm0.currentRoom, "back-alley");
  const vipNode0 = sm0.rooms.find((r) => r.id === "vip-lounge");
  assert.equal(vipNode0.locked, true);
  assert.ok(typeof vipNode0.lockReason === "string" && vipNode0.lockReason.includes("VIP"));

  const deniedTravel = runAction(s, "travel", "vip-lounge");
  assert.equal(deniedTravel.ok, false);
  assert.equal(deniedTravel.status, 401);
  assert.equal(deniedTravel.scene.room.id, "back-alley");

  // Search room item and then inventory item (roomId === null)
  const mapHitsRoom = searchWorld(s, "bar map");
  assertPlainJsValue(mapHitsRoom, "mapHitsRoom");
  assert.equal(mapHitsRoom[0].id, "bar-map");
  assert.equal(mapHitsRoom[0].roomId, "back-alley");

  s = runCommand(s, "take bar map").state;
  const mapHitsInv = searchWorld(s, "bar map");
  assertPlainJsValue(mapHitsInv, "mapHitsInv");
  assert.equal(mapHitsInv[0].id, "bar-map");
  assert.equal(mapHitsInv[0].roomId, null);

  s = runCommand(s, "take id card").state;
  s = runCommand(s, "use id card").state;

  const sm1 = getSitemap(s);
  const vipNode1 = sm1.rooms.find((r) => r.id === "vip-lounge");
  assert.equal(vipNode1.locked, false);

  const allowedTravel = runAction(s, "travel", "vip-lounge");
  assert.equal(allowedTravel.ok, true);
  assert.equal(allowedTravel.status, 200);
  assert.equal(allowedTravel.scene.room.route, "/vip");

  const bourbonHits = searchWorld(allowedTravel.state, "Bourbon", "drink");
  assert.equal(bourbonHits.length, 1);
  assert.equal(bourbonHits[0].id, "reserve-bourbon");
  assert.equal(bourbonHits[0].roomId, "vip-lounge");
}

// A4. blog-wiki: /site, travel 401 on drafts-archive, auth, travel 200, update, search, export/import
{
  let s = initWorld("blog-wiki");
  const sc0 = getScene(s);
  assertPlainJsValue(sc0, "blog.sc0");
  assert.equal(sc0.title, "LSL Blog & Wiki");
  assert.equal(sc0.room.id, "editorial-desk");
  assert.equal(sc0.room.route, "/site");
  assert.equal(sc0.flags.authenticated, false);

  const sm0 = getSitemap(s);
  assertPlainJsValue(sm0, "blog.sitemap0");
  const drafts0 = sm0.rooms.find((r) => r.id === "drafts-archive");
  assert.equal(drafts0.locked, true);

  const denied = runAction(s, "travel", "drafts-archive");
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 401);
  assert.ok(
    denied.messages.some((m) => /401|auth|drafts|lock|enter|requires/i.test(m)),
    `Unexpected 401 messages: ${JSON.stringify(denied.messages)}`,
  );

  s = runCommand(s, "take author badge").state;
  const rAuth = runCommand(s, "use author badge");
  assert.equal(rAuth.ok, true);
  assert.equal(rAuth.scene.flags.authenticated, true);
  s = rAuth.state;

  const rUpdate = runAction(s, "update", "racket-dispatch", null, {
    title: "Hello Racket v2",
    body: "Updated telemetry guide for portable #lang lsl apps.",
  });
  assert.equal(rUpdate.ok, true);
  assert.equal(rUpdate.status, 200);
  s = rUpdate.state;

  const rTravel = runAction(s, "travel", "drafts-archive");
  assert.equal(rTravel.ok, true);
  assert.equal(rTravel.status, 200);
  assert.equal(rTravel.scene.room.id, "drafts-archive");
  assert.equal(rTravel.scene.room.route, "/drafts");
  s = rTravel.state;

  const postHits = searchWorld(s, "telemetry", "post");
  assertPlainJsValue(postHits, "blog.postHits");
  assert.equal(postHits.length, 1);
  assert.equal(postHits[0].id, "racket-dispatch");
  assert.equal(postHits[0].title, "Hello Racket v2");

  const wikiHits = searchWorld(s, "routing", "wikipage");
  assert.equal(wikiHits.length, 1);
  assert.equal(wikiHits[0].id, "routing-guide");
  assert.equal(searchWorld(s, "routing", "post").length, 0);

  // Export & import (1-arg auto-detect via worldId AND 2-arg explicit)
  const exported = exportState(s);
  assertPlainJsValue(exported, "blog.exported");
  assert.equal(exported.worldId, "blog-wiki");
  const parsed = JSON.parse(JSON.stringify(exported));

  const restoredAuto = importState(parsed);
  assert.equal(getScene(restoredAuto).room.route, "/drafts");
  assert.equal(getScene(restoredAuto).flags.authenticated, true);
  assert.equal(searchWorld(restoredAuto, "telemetry", "post")[0].title, "Hello Racket v2");

  const restoredExplicit = importState(parsed, "blog-wiki");
  assert.equal(getScene(restoredExplicit).room.id, "drafts-archive");
}

// A5. tiny-linkedin: /lobby, travel /rolodex, update Contact, search Experience, export/import
{
  let s = initWorld("tiny-linkedin");
  const sc0 = getScene(s);
  assertPlainJsValue(sc0, "linkedin.sc0");
  assert.equal(sc0.title, "Tiny LinkedIn");
  assert.equal(sc0.room.id, "networking-lobby");
  assert.equal(sc0.room.route, "/lobby");
  assert.equal(sc0.flags.authenticated, true);

  const vocab = getVocabulary(s);
  assertPlainJsValue(vocab, "linkedin.vocab");
  assert.ok(vocab.kinds.includes("contact"));
  assert.ok(vocab.kinds.includes("experience"));

  const sm = getSitemap(s);
  assertPlainJsValue(sm, "linkedin.sitemap");
  assert.equal(sm.rooms.length, 3);
  assert.ok(sm.rooms.every((r) => r.locked === false));

  const rTravel = runAction(s, "travel", "contact-rolodex");
  assert.equal(rTravel.ok, true);
  assert.equal(rTravel.status, 200);
  assert.equal(rTravel.scene.room.route, "/rolodex");
  s = rTravel.state;

  const rUpdate = runAction(s, "update", "elena-vance", null, {
    headline: "Principal FTS5 & D1 Engineer",
  });
  assert.equal(rUpdate.ok, true);
  assert.equal(rUpdate.status, 200);
  s = rUpdate.state;

  const contactHits = searchWorld(s, "Principal", "contact");
  assertPlainJsValue(contactHits, "linkedin.contactHits");
  assert.equal(contactHits.length, 1);
  assert.equal(contactHits[0].id, "elena-vance");

  const expHits = searchWorld(s, "FTS5", "experience");
  assert.equal(expHits.length, 1);
  assert.equal(expHits[0].id, "database-maintainer");

  const parsed = JSON.parse(JSON.stringify(exportState(s)));
  const restored = importState(parsed, "tiny-linkedin");
  assert.equal(getScene(restored).room.route, "/rolodex");
}

// A5b. rss-reader: /inbox, travel 401 on saved-vault, auth via reader pass, travel 200, search, export/import
{
  let s = initWorld("rss-reader");
  const sc0 = getScene(s);
  assertPlainJsValue(sc0, "rss.sc0");
  assert.equal(sc0.title, "LSL Wire Reader");
  assert.equal(sc0.defaultMode, "browse");
  assert.equal(sc0.room.id, "inbox-desk");
  assert.equal(sc0.room.route, "/inbox");
  assert.equal(sc0.flags.authenticated, false);

  const denied = runAction(s, "travel", "saved-vault");
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 401);

  s = runCommand(s, "take reader pass").state;
  const rAuth = runCommand(s, "use reader pass");
  assert.equal(rAuth.ok, true);
  assert.equal(rAuth.scene.flags.authenticated, true);
  s = rAuth.state;

  const rSaved = runAction(s, "travel", "saved-vault");
  assert.equal(rSaved.ok, true);
  assert.equal(rSaved.status, 200);
  assert.equal(rSaved.scene.room.route, "/saved");
  s = rSaved.state;

  const feedHits = searchWorld(s, "Lobsters", "feed");
  assert.equal(feedHits.length, 1);
  assert.equal(feedHits[0].id, "lobsters-feed");

  const parsed = JSON.parse(JSON.stringify(exportState(s)));
  const restored = importState(parsed, "rss-reader");
  assert.equal(getScene(restored).room.route, "/saved");
}

// A6. Iteration 2 regressions: importState validation & searchWorld edge inputs
{
  const barState = initWorld("leftys-bar");
  const barExport = JSON.parse(JSON.stringify(exportState(barState)));
  const blogState = initWorld("blog-wiki");
  const blogExport = JSON.parse(JSON.stringify(exportState(blogState)));

  assert.throws(
    () => importState(blogExport, "leftys-bar"),
    /Cross-world import mismatch/i
  );
  assert.throws(
    () => importState({ worldId: "blog-wiki", currentRoom: "nonexistent-room" }),
    /Invalid currentRoom/i
  );

  // Legacy v1 snapshot without worldId cannot load back-alley into blog-wiki
  const v1BarSnap = { ...barExport };
  delete v1BarSnap.worldId;
  assert.throws(
    () => importState(v1BarSnap, "blog-wiki"),
    /Invalid currentRoom/i
  );

  // searchWorld 1-arg and null-prototype query safety
  assert.deepEqual(searchWorld(barState), []);
  assert.deepEqual(searchWorld(barState, Object.create(null)), []);
}

// A7. M1 Iteration 2 regressions: compileLsl on all 11 examples + 25KB LSL, markdownExcerpt/markdownToc on 25KB MD & edge inputs
{
  for (const wid of ["leftys-bar", "blog-wiki", "tiny-linkedin", "oregon-trail", "where-is-larry", "rss-reader", "chirper", "client-homepage", "webapp-tutorial", "nsfw-catalog", "corporate-wiki"]) {
    const bp = getBlueprint(wid);
    const compiled = compileLsl(bp.lslSource);
    assert.equal(compiled.ok, true, `compileLsl failed for ${wid}`);
    assertPlainJsValue(compiled.blueprint, `compiled.${wid}`);
    const customState = initCustomWorld(bp.lslSource, wid);
    assert.equal(getScene(customState).title, bp.title);
    const exported = JSON.parse(JSON.stringify(exportState(customState)));
    const reimported = importState(exported, wid);
    assert.equal(getScene(reimported).title, bp.title);
  }

  // Synthetic 25KB+ LSL source (320 items)
  const items = [];
  for (let i = 1; i <= 320; i += 1) {
    items.push(`Item_${i} is a thing in Lobby.\nThe description of Item_${i} is "Description for item ${i}.".\n`);
  }
  const largeLsl = `Title is "Large World".\nLobby is a room at "/lobby".\nThe player starts in Lobby.\n${items.join("")}`;
  assert.ok(largeLsl.length > 25000);
  const largeCompiled = compileLsl(largeLsl);
  assert.equal(largeCompiled.ok, true);
  const largeState = initCustomWorld(largeLsl, "large-world");
  assert.equal(getScene(largeState).allThings.length, 320);

  // Markdown edge cases & 25KB stress
  assert.equal(
    markdownExcerpt("See [first] and then [second](https://example.com).", 160),
    "See [first] and then second."
  );
  assert.equal(markdownExcerpt(123), "");
  assert.equal(markdownExcerpt({}), "");
  assert.equal(markdownExcerpt(null), "");
  assert.equal(markdownExcerpt(undefined), "");
  assert.deepEqual(markdownToc(123), []);
  assert.deepEqual(markdownToc({}), []);
  assert.deepEqual(markdownToc(null), []);
  assert.deepEqual(markdownToc(undefined), []);
  assert.equal(markdownExcerpt("Hello world", Infinity), "Hello world");
  assert.equal(markdownExcerpt("Hello world", NaN), "Hello world");

  const largeMd = "## Section Heading\n\nPortable **compiler** notes with [ref] and [link](https://example.com) plus [[wiki|Wiki]].\n\n".repeat(250);
  assert.ok(largeMd.length > 24000);
  const largeEx = markdownExcerpt(largeMd, 160);
  assert.ok(largeEx.length <= 160 && largeEx.includes("Section Heading"));
  const largeToc = markdownToc(largeMd);
  assert.equal(largeToc.length, 250);
  assert.equal(largeToc[0].anchor, "section-heading");
  assert.equal(largeToc[1].anchor, "section-heading-2");
}

// A8. M1 Iteration 3 regressions: 5,000-thing scale, 1,500-room sitemap, rule override, O(N) markdown sigils
{
  const lines5k = ['Title is "Five Thousand Things".', 'Lobby is a room at "/lobby".', "The player starts in Lobby."];
  for (let i = 1; i <= 5000; i += 1) {
    lines5k.push(`T${i} is a thing in Lobby.`);
  }
  const src5k = `${lines5k.join("\n")}\n`;
  const st5k = initCustomWorld(src5k, "smoke-5000");
  assert.equal(getScene(st5k).allThings.length, 5000);
  assert.equal(getVocabulary(st5k)["visible-things"].length, 5000);
  assert.equal(runAction(st5k, "look").ok, true);
  assert.equal(runCommand(st5k, "look").ok, true);
  assert.equal(searchWorld(st5k, "T5000").length, 1);
  assert.equal(searchWorld(st5k, "T").length, 5000);

  const lines1500 = ['Title is "Fifteen Hundred Rooms".'];
  for (let i = 1; i <= 1500; i += 1) {
    lines1500.push(`R${i} is a room at "/r-${i}".`);
  }
  const st1500 = initCustomWorld(`${lines1500.join("\n")}\n`, "smoke-1500-rooms");
  assert.equal(getSitemap(st1500).rooms.length, 1500);

  const overrideBefore = initCustomWorld(
    `Title is "Override Before".
Lobby is a room.
Key1 is a KeyItem in Lobby.
Instead of using a KeyItem: say "Custom key handler.".
Include "adventure".
The player starts in Lobby.
`,
    "override-before"
  );
  const resBefore = runAction(overrideBefore, "use", "key1");
  assert.equal(resBefore.ok, true);
  assert.deepEqual(resBefore.messages, ["Custom key handler."]);
  assert.equal(resBefore.scene.flags.authenticated, undefined);

  const overrideAfter = initCustomWorld(
    `Title is "Override After".
Include "adventure".
Lobby is a room.
Key1 is a KeyItem in Lobby.
Instead of using a KeyItem: say "Custom key handler after.".
The player starts in Lobby.
`,
    "override-after"
  );
  const resAfter = runAction(overrideAfter, "use", "key1");
  assert.equal(resAfter.ok, true);
  assert.deepEqual(resAfter.messages, ["Custom key handler after."]);
  assert.equal(resAfter.scene.flags.authenticated, undefined);

  for (const [input, expected] of [
    ["[".repeat(50000), `${"[".repeat(157)}...`],
    ["*".repeat(50000), ""],
    ["`".repeat(50000), ""],
    ["~".repeat(50000), ""],
  ]) {
    const t0 = performance.now();
    const out = markdownExcerpt(input, 160);
    const dt = performance.now() - t0;
    assert.equal(out, expected);
    assert.ok(dt < 200, `markdownExcerpt sigil stress took ${dt.toFixed(1)} ms`);
  }
}

// ===========================================================================
// Part B: dist/storage.js Per-World Persistence (Memory, localStorage, IndexedDB)
// ===========================================================================

assert.equal(DB_NAME, "lsl-leftys-db");
assert.equal(DB_VERSION, 3);
assert.equal(STORE_NAME, "saves");
assert.equal(RECORD_KEY, "current");
assert.equal(DEFAULT_WORLD_ID, "default");
assert.equal(normalizeWorldId(null), "default");
assert.equal(normalizeWorldId("  "), "default");
assert.equal(normalizeWorldId(" blog-wiki "), "blog-wiki");
assert.equal(recordKeyForWorld(), "current:default");
assert.equal(recordKeyForWorld("tiny-linkedin"), "current:tiny-linkedin");

// B1. In-memory fallback isolation
await clearState();
await clearState("blog-wiki");
await clearState("tiny-linkedin");

await saveState({ currentRoom: "back-alley", marker: "bar" }); // 1-arg default -> leftys-bar
await saveState({ currentRoom: "drafts-archive", marker: "blog" }, "blog-wiki");
await saveState({ currentRoom: "cv-studio", marker: "li" }, "tiny-linkedin");

assert.equal((await loadState()).marker, "bar");
assert.equal((await loadState("blog-wiki")).marker, "blog");
assert.equal((await loadState("tiny-linkedin")).marker, "li");

await clearState("blog-wiki");
assert.equal(await loadState("blog-wiki"), null);
assert.equal((await loadState()).marker, "bar");
assert.equal((await loadState("tiny-linkedin")).marker, "li");

await clearState();
await clearState("tiny-linkedin");

// B2. Mocked localStorage verification
{
  const lsStore = new Map();
  const prevLocalStorage = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (lsStore.has(k) ? lsStore.get(k) : null),
    setItem: (k, v) => lsStore.set(k, String(v)),
    removeItem: (k) => lsStore.delete(k),
  };

  try {
    await saveState({ currentRoom: "leftys-bar", tag: "ls-bar" });
    await saveState({ currentRoom: "wiki-archive", tag: "ls-wiki" }, "blog-wiki");
    assert.ok(lsStore.has(`${DB_NAME}:${STORE_NAME}:current:default`));
    assert.ok(lsStore.has(`${DB_NAME}:${STORE_NAME}:current:blog-wiki`));
    assert.equal((await loadState()).tag, "ls-bar");
    assert.equal((await loadState("blog-wiki")).tag, "ls-wiki");
    await clearState("blog-wiki");
    assert.equal(lsStore.has(`${DB_NAME}:${STORE_NAME}:current:blog-wiki`), false);
    assert.equal(lsStore.has(`${DB_NAME}:${STORE_NAME}:current:default`), true);
    await clearState();
  } finally {
    if (prevLocalStorage === undefined) {
      delete globalThis.localStorage;
    } else {
      globalThis.localStorage = prevLocalStorage;
    }
  }
}

// B3. Mocked IndexedDB verification
{
  const idbData = new Map();
  const prevIndexedDb = globalThis.indexedDB;

  function makeReq(executor) {
    const req = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
    queueMicrotask(() => executor(req));
    return req;
  }

  globalThis.indexedDB = {
    open(name, version) {
      assert.equal(name, DB_NAME);
      assert.equal(version, DB_VERSION);
      return makeReq((req) => {
        const db = {
          objectStoreNames: { contains: () => true },
          createObjectStore: () => {},
          close: () => {},
          transaction(storeName) {
            assert.equal(storeName, STORE_NAME);
            const tx = { oncomplete: null, onerror: null, onabort: null };
            return {
              ...tx,
              set oncomplete(fn) {
                tx.oncomplete = fn;
              },
              get oncomplete() {
                return tx.oncomplete;
              },
              objectStore() {
                return {
                  put(val, key) {
                    idbData.set(key, structuredClone(val));
                    const r = { onerror: null };
                    queueMicrotask(() => tx.oncomplete?.());
                    return r;
                  },
                  get(key) {
                    const r = { result: undefined, onsuccess: null, onerror: null };
                    queueMicrotask(() => {
                      r.result = idbData.has(key) ? structuredClone(idbData.get(key)) : undefined;
                      r.onsuccess?.();
                    });
                    return r;
                  },
                  delete(key) {
                    idbData.delete(key);
                    const r = { onerror: null };
                    queueMicrotask(() => tx.oncomplete?.());
                    return r;
                  },
                };
              },
            };
          },
        };
        req.result = db;
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
    },
  };

  try {
    await saveState({ currentRoom: "vip-lounge", tag: "idb-bar" });
    await saveState({ currentRoom: "cv-studio", tag: "idb-li" }, "tiny-linkedin");
    assert.equal(idbData.get("current:default").tag, "idb-bar");
    assert.equal(idbData.get("current:tiny-linkedin").tag, "idb-li");
    assert.equal((await loadState()).tag, "idb-bar");
    assert.equal((await loadState("tiny-linkedin")).tag, "idb-li");
    await clearState("tiny-linkedin");
    assert.equal(idbData.has("current:tiny-linkedin"), false);
    assert.equal(idbData.has("current:default"), true);
    await clearState();

    // Iteration 2 regression: saveState(null) under IndexedDB must clear stale localStorage too
    const lsStore = new Map();
    const prevLocalStorage = globalThis.localStorage;
    globalThis.localStorage = {
      getItem: (k) => (lsStore.has(k) ? lsStore.get(k) : null),
      setItem: (k, v) => lsStore.set(k, String(v)),
      removeItem: (k) => lsStore.delete(k),
    };
    try {
      const blogLsKey = `${DB_NAME}:${STORE_NAME}:current:blog-wiki`;
      lsStore.set(blogLsKey, JSON.stringify({ stale: true }));
      await saveState(null, "blog-wiki");
      assert.equal(await loadState("blog-wiki"), null);
      assert.equal(lsStore.has(blogLsKey), false);

      lsStore.set(blogLsKey, JSON.stringify({ stale: true }));
      await saveState({ currentRoom: "wiki-archive", tag: "fresh" }, "blog-wiki");
      assert.equal(lsStore.has(blogLsKey), false);
      assert.equal((await loadState("blog-wiki")).tag, "fresh");
      await clearState("blog-wiki");
    } finally {
      if (prevLocalStorage === undefined) {
        delete globalThis.localStorage;
      } else {
        globalThis.localStorage = prevLocalStorage;
      }
    }
  } finally {
    if (prevIndexedDb === undefined) {
      delete globalThis.indexedDB;
    } else {
      globalThis.indexedDB = prevIndexedDb;
    }
  }
}

// ===========================================================================
// Part C: dist/transport.js Multi-World, Deep-Linking, Persistence & Server API
// ===========================================================================

// C1. Node-safe URL helpers & mocked window deep-linking
assert.equal(readWorldIdFromLocation(), null);
assert.equal(writeWorldIdToLocation("blog-wiki"), false);

{
  const prevWindow = globalThis.window;
  const mockLocation = {
    pathname: "/leisure-suit-laravel/",
    search: "?world=tiny-linkedin",
    hash: "#world=blog-wiki",
  };
  let lastReplacedUrl = null;
  globalThis.window = {
    location: mockLocation,
    history: {
      replaceState(_state, _title, url) {
        lastReplacedUrl = url;
        const hashIdx = url.indexOf("#");
        mockLocation.hash = hashIdx >= 0 ? url.slice(hashIdx) : "";
      },
    },
  };

  try {
    // Hash takes priority over query string
    assert.equal(readWorldIdFromLocation(), "blog-wiki");
    mockLocation.hash = "";
    assert.equal(readWorldIdFromLocation(), "tiny-linkedin");

    assert.equal(writeWorldIdToLocation("leftys-bar"), true);
    assert.equal(lastReplacedUrl, "/leisure-suit-laravel/?world=tiny-linkedin#world=leftys-bar");
    assert.equal(readWorldIdFromLocation(), "leftys-bar");

    // LocalRacketScriptTransport multi-world switching + per-world persistence
    await clearState("leftys-bar");
    await clearState("blog-wiki");
    await clearState("tiny-linkedin");

    const transport = await createTransport({ worldId: "tiny-linkedin" });
    assert.ok(transport instanceof LocalRacketScriptTransport);
    const initLi = await transport.init();
    assert.equal(initLi.ok, true);
    assert.equal(initLi.scene.room.route, "/lobby");
    assert.equal(transport.getWorldId(), "tiny-linkedin");

    const available = await transport.listWorlds();
    assert.equal(available.length, 11);

    const smLi = await transport.getSitemap();
    assert.equal(smLi.currentRoom, "networking-lobby");

    const rLiTravel = await transport.travelTo("contact-rolodex");
    assert.equal(rLiTravel.ok, true);
    assert.equal(rLiTravel.scene.room.route, "/rolodex");

    const rLiEdit = await transport.runAction("update", "elena-vance", null, {
      headline: "Distributed SQLite Lead",
    });
    assert.equal(rLiEdit.ok, true);

    const liHits = await transport.search("Distributed");
    assert.equal(liHits.length, 1);
    assert.equal(liHits[0].id, "elena-vance");

    const bpLi = await transport.getBlueprint();
    assert.equal(bpLi.worldId, "tiny-linkedin");
    assert.ok(bpLi.lslSource.startsWith("#lang lsl"));

    // Switch to leftys-bar and verify travel 401 guard
    const switchBar = await transport.selectWorld("leftys-bar");
    assert.equal(switchBar.ok, true);
    assert.equal(switchBar.scene.room.route, "/alley");
    assert.equal(transport.getWorldId(), "leftys-bar");
    assert.equal(mockLocation.hash, "#world=leftys-bar");

    const barDenied = await transport.travelTo("vip-lounge");
    assert.equal(barDenied.ok, false);
    assert.equal(barDenied.status, 401);

    // Switch back to tiny-linkedin and verify persisted room + updated headline!
    const switchBackLi = await transport.selectWorld("tiny-linkedin");
    assert.equal(switchBackLi.ok, true);
    assert.equal(switchBackLi.scene.room.route, "/rolodex");
    assert.equal(mockLocation.hash, "#world=tiny-linkedin");
    const restoredHits = await transport.search("Distributed");
    assert.equal(restoredHits.length, 1);
    assert.equal(restoredHits[0].id, "elena-vance");

    // Unknown world returns 404 without dropping current world
    const badSwitch = await transport.selectWorld("no-such-world");
    assert.equal(badSwitch.ok, false);
    assert.equal(badSwitch.status, 404);
    assert.equal(transport.getWorldId(), "tiny-linkedin");

    // Iteration 2 regression: bogus hash + getBlueprint() before init() falls back to leftys-bar
    mockLocation.hash = "#world=bogus";
    const bogusTransport = new LocalRacketScriptTransport();
    const bogusBp = await bogusTransport.getBlueprint();
    assert.equal(bogusBp.worldId, "leftys-bar");
    assert.equal(bogusTransport.getWorldId(), "leftys-bar");

    // Iteration 2 regression: corrupt currentRoom in localStorage falls back cleanly on init()
    const lsStore = new Map();
    const prevLocalStorage = globalThis.localStorage;
    globalThis.localStorage = {
      getItem: (k) => (lsStore.has(k) ? lsStore.get(k) : null),
      setItem: (k, v) => lsStore.set(k, String(v)),
      removeItem: (k) => lsStore.delete(k),
    };
    try {
      await clearState("leftys-bar");
      lsStore.set(
        `${DB_NAME}:${STORE_NAME}:current:leftys-bar`,
        JSON.stringify({ worldId: "leftys-bar", currentRoom: "nonexistent-room" })
      );
      const corruptTransport = new LocalRacketScriptTransport({ worldId: "leftys-bar" });
      const recovered = await corruptTransport.init();
      assert.equal(recovered.ok, true);
      assert.equal(recovered.scene.room.id, "back-alley");
      assert.equal(recovered.scene.room.route, "/alley");
    } finally {
      if (prevLocalStorage === undefined) {
        delete globalThis.localStorage;
      } else {
        globalThis.localStorage = prevLocalStorage;
      }
    }

    // Iteration 2 regression: importState rejects invalid/v1-cross-world snapshots and syncs hash on switch
    await transport.selectWorld("blog-wiki");
    const v1BarSnap = JSON.parse(JSON.stringify(exportState(initWorld("leftys-bar"))));
    delete v1BarSnap.worldId;
    const rejectedV1 = await transport.importState(v1BarSnap);
    assert.equal(rejectedV1.ok, false);
    assert.equal(rejectedV1.status, 400);
    assert.equal(transport.getWorldId(), "blog-wiki");
    assert.equal((await transport.getScene()).scene.room.id, "editorial-desk");

    const liExport = JSON.parse(JSON.stringify(exportState(initWorld("tiny-linkedin"))));
    const importedLi = await transport.importState(liExport);
    assert.equal(importedLi.ok, true);
    assert.equal(importedLi.status, 200);
    assert.equal(transport.getWorldId(), "tiny-linkedin");
    assert.equal(mockLocation.hash, "#world=tiny-linkedin");

    await clearState("leftys-bar");
    await clearState("blog-wiki");
    await clearState("tiny-linkedin");
  } finally {
    if (prevWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  }
}

// C2. Mocked fetch ServerApiTransport verification
{
  const prevFetch = globalThis.fetch;
  const calls = [];
  const fakeScene = {
    title: "Tiny LinkedIn",
    intro: "Welcome to Tiny LinkedIn.",
    room: { id: "networking-lobby", name: "Networking Lobby", route: "/lobby", backdrop: "lobby.svg" },
    things: [],
    inventory: [],
    allThings: [],
    kinds: { contact: { name: "contact", properties: [] } },
    relations: {},
    flags: { authenticated: true },
    log: [],
  };
  const fakeVocab = { verbs: ["look", "travel", "search"], kinds: ["contact"], exits: [["east", "contact-rolodex"]] };

  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), method: opts.method || "GET", body: opts.body || null });
    const makeResp = (status, jsonBody) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (h) => (h.toLowerCase() === "content-type" ? "application/json" : null) },
      json: async () => jsonBody,
    });

    if (String(url) === "./api/scene") {
      return makeResp(200, { scene: fakeScene, vocabulary: fakeVocab, messages: ["ok"] });
    }
    if (String(url) === "./api/sitemap") {
      return makeResp(200, {
        title: "Tiny LinkedIn",
        currentRoom: "networking-lobby",
        rooms: [{ id: "networking-lobby", route: "/lobby", locked: false }],
        edges: [],
      });
    }
    if (String(url).startsWith("./api/search?")) {
      return makeResp(200, {
        hits: [{ id: "grace-hopper", kind: "contact", title: "Grace Hopper", roomId: "networking-lobby", score: 12, snippet: "Compiler Pioneer" }],
      });
    }
    if (String(url) === "./api/action") {
      const parsedBody = JSON.parse(opts.body);
      return makeResp(200, {
        ok: true,
        status: 200,
        messages: [`Executed ${parsedBody.verb} ${parsedBody.direct || ""}`.trim()],
        diffs: [],
        scene: { ...fakeScene, room: { id: "cv-studio", name: "CV Studio", route: "/cv", backdrop: "cv.svg" } },
        vocabulary: fakeVocab,
      });
    }
    return makeResp(404, { ok: false, message: "Not found" });
  };

  try {
    const serverTransport = await createTransport({ preference: "server" });
    assert.ok(serverTransport instanceof ServerApiTransport);
    const sInit = await serverTransport.init();
    assert.equal(sInit.ok, true);
    assert.equal(serverTransport.getWorldId(), "tiny-linkedin");

    const sm = await serverTransport.getSitemap();
    assert.equal(sm.currentRoom, "networking-lobby");

    const hits = await serverTransport.search("compiler", "contact");
    assert.equal(hits.length, 1);
    assert.equal(hits[0].id, "grace-hopper");

    const tr = await serverTransport.travelTo("cv-studio");
    assert.equal(tr.ok, true);
    assert.equal(tr.scene.room.route, "/cv");

    const denySwitch = await serverTransport.selectWorld("blog-wiki");
    assert.equal(denySwitch.ok, false);
    assert.equal(denySwitch.status, 501);

    assert.ok(calls.some((c) => c.url === "./api/sitemap" && c.method === "GET"));
    assert.ok(calls.some((c) => c.url === "./api/search?q=compiler&kind=contact" && c.method === "GET"));
    assert.ok(
      calls.some(
        (c) =>
          c.url === "./api/action" &&
          c.method === "POST" &&
          JSON.parse(c.body).verb === "travel" &&
          JSON.parse(c.body).direct === "cv-studio"
      )
    );
  } finally {
    if (prevFetch === undefined) {
      delete globalThis.fetch;
    } else {
      globalThis.fetch = prevFetch;
    }
  }
}

// C3. Iteration 2 regression: ServerApiTransport non-JSON HTTP 500 throws HTTP error (not SyntaxError)
{
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: false,
    status: 500,
    headers: { get: (h) => (h.toLowerCase() === "content-type" ? "text/html" : null) },
    json: async () => {
      throw new SyntaxError("Unexpected token '<'");
    },
  });

  try {
    const srv = new ServerApiTransport({ worldId: "leftys-bar" });
    await assert.rejects(() => srv.getScene(), /Scene failed \(500\)/);
    await assert.rejects(() => srv.getSitemap(), /Sitemap failed \(500\)/);
    await assert.rejects(() => srv.search("bourbon"), /Search failed \(500\)/);
    await assert.rejects(() => srv.runCommand("look"), /Command failed \(500\)/);
    await assert.rejects(() => srv.runAction("look"), /Action failed \(500\)/);
    await assert.rejects(() => srv.reset(), /Reset failed \(500\)/);
  } finally {
    if (prevFetch === undefined) {
      delete globalThis.fetch;
    } else {
      globalThis.fetch = prevFetch;
    }
  }
}

// ===========================================================================
// Part D: Track 5 (11-World Bar Drinks, Workbench, Terminal, open screen) & Track 6 Xanadu
// ===========================================================================

// D1. All 15 drinks (12 portal pours covering all 10 other worlds across 3 flights) + Guest Taps + Workbench Desk + Lighter Fluid return
{
  let s = initWorld("leftys-bar");
  s = runCommand(s, "take id card").state;
  s = runCommand(s, "use id card").state;

  const menuRes = runCommand(s, "use bar menu");
  assert.equal(menuRes.ok, true);
  assert.ok(menuRes.messages[0].includes("Web & Editorial"));
  assert.ok(menuRes.messages[0].includes("Business & Enterprise"));
  assert.ok(menuRes.messages[0].includes("Adventure & Simulation"));
  assert.ok(menuRes.messages[0].includes("Guest Taps"));

  const guestTapsRes = runCommand(s, "use guest taps");
  assert.equal(guestTapsRes.ok, true);
  assert.ok(guestTapsRes.messages[0].includes("/api/sites/public"));

  const leftyDrinksRes = runCommand(runAction(s, "travel", "leftys-bar").state, "talk to lefty about drinks");
  assert.equal(leftyDrinksRes.ok, true);
  for (const drinkName of [
    "Editorial Espresso",
    "Workshop Matcha",
    "Chirp Fizz",
    "Syndication Stout",
    "Client Cold Brew",
    "Rolodex Spritzer",
    "Workgroup Coffee",
    "Handbook Earl Grey",
    "Frontier Whiskey",
    "Parisian Champagne",
    "Bohemian Absinthe",
    "Nordic Schnapps",
    "Reserve Bourbon",
  ]) {
    assert.ok(leftyDrinksRes.messages[0].includes(drinkName), `Lefty drinks reply missing ${drinkName}`);
  }

  const allDrinks = exportState(s).things.filter((t) => t.kind === "drink");
  assert.equal(allDrinks.length, 15, `Expected 15 drinks in leftys-bar, got ${allDrinks.length}`);

  const portalPours = [
    ["leftys-bar", "editorial-espresso", "blog-wiki", "/site"],
    ["leftys-bar", "workshop-matcha", "webapp-tutorial", "/blog"],
    ["leftys-bar", "chirp-fizz", "chirper", "/chirps"],
    ["leftys-bar", "syndication-stout", "rss-reader", "/inbox"],
    ["leftys-bar", "rolodex-spritzer", "tiny-linkedin", "/lobby"],
    ["leftys-bar", "frontier-whiskey", "oregon-trail", "/independence"],
    ["leftys-bar", "parisian-champagne", "where-is-larry", "/paris"],
    ["leftys-bar", "bohemian-absinthe", "where-is-larry", "/prague"],
    ["leftys-bar", "nordic-schnapps", "where-is-larry", "/oslo"],
    ["vip-lounge", "client-cold-brew", "client-homepage", "/studio"],
    ["vip-lounge", "workgroup-coffee", "nsfw-catalog", "/catalog"],
    ["vip-lounge", "handbook-earl-grey", "corporate-wiki", "/"],
  ];

  const reachedWorlds = new Set();
  for (const [roomId, drinkId, targetWorld, targetRoute] of portalPours) {
    const inRoom = runAction(s, "travel", roomId);
    assert.equal(inRoom.ok, true, `Failed to travel to ${roomId}`);
    const pourRes = runAction(inRoom.state, "use", drinkId);
    assert.equal(pourRes.ok, true, `Failed to use portal drink ${drinkId}`);
    const tpDiff = pourRes.diffs.find((d) => d.type === "teleport");
    assert.ok(tpDiff, `Expected teleport diff for ${drinkId}, got diffs=${JSON.stringify(pourRes.diffs)}`);
    assert.equal(tpDiff.worldId, targetWorld);
    assert.equal(tpDiff.roomRoute, targetRoute);
    reachedWorlds.add(targetWorld);

    // Lighter Fluid in sibling worlds returns back to leftys-bar /bar
    if (["blog-wiki", "tiny-linkedin", "oregon-trail", "where-is-larry", "chirper", "rss-reader"].includes(targetWorld)) {
      const destState = initWorld(targetWorld);
      const lfRes = runAction(destState, "use", "lighter-fluid");
      assert.equal(lfRes.ok, true, `Lighter Fluid failed in ${targetWorld}`);
      const returnDiff = lfRes.diffs.find((d) => d.type === "teleport");
      assert.ok(returnDiff, `Expected return teleport diff for Lighter Fluid in ${targetWorld}`);
      assert.equal(returnDiff.worldId, "leftys-bar");
      assert.equal(returnDiff.roomRoute, "/bar");
    }
  }
  assert.equal(reachedWorlds.size, 10, "All 10 non-hub bundled worlds must be reachable via Bar drinks");

  // Workbench Desk in /office
  const officeRes = runAction(s, "travel", "larrys-office");
  assert.equal(officeRes.ok, true);
  assert.equal(officeRes.scene.room.route, "/office");
  const wbUse = runAction(officeRes.state, "use", "workbench-desk");
  assert.equal(wbUse.ok, true);
  assert.deepEqual(
    wbUse.diffs.find((d) => d.type === "open-screen"),
    { type: "open-screen", tab: "spec", mode: "", kind: "" },
  );
  for (const topic of ["spec", "publish", "media", "self-host"]) {
    const wbTopic = runCommand(officeRes.state, `open ${topic}`);
    assert.equal(wbTopic.ok, true);
    assert.deepEqual(
      wbTopic.diffs.find((d) => d.type === "open-screen"),
      { type: "open-screen", tab: topic, mode: "", kind: "" },
    );
  }
}

// D2. Include "terminal". across the 6 project worlds & open screen "spec"/"template"/"shell"
{
  for (const wid of ["blog-wiki", "corporate-wiki", "tiny-linkedin", "nsfw-catalog", "client-homepage", "webapp-tutorial"]) {
    const st = initWorld(wid);
    const sc = getScene(st);
    const term = sc.things.find((t) => t.id === "terminal");
    assert.ok(term, `Expected Terminal placed in initial room of ${wid}`);
    const useTerm = runAction(st, "use", "terminal");
    assert.equal(useTerm.ok, true, `use terminal failed in ${wid}`);
    assert.deepEqual(
      useTerm.diffs.find((d) => d.type === "open-screen"),
      { type: "open-screen", tab: "form", mode: "", kind: "" },
    );
  }

  const screenSrc = `#lang lsl
Title is "Screen Tabs Smoke".
Lobby is a room at "/lobby".
Desk is a scenery in Lobby.
The player starts in Lobby.
Instead of using Desk: open screen "spec".
Instead of examining Desk: open screen "template".
Instead of talking to Desk: open screen "shell".
`;
  const compiled = compileLsl(screenSrc);
  assert.equal(compiled.ok, true);
  const st = initCustomWorld(screenSrc, "screen-tabs-smoke");
  assert.deepEqual(
    runAction(st, "use", "desk").diffs.find((d) => d.type === "open-screen"),
    { type: "open-screen", tab: "spec", mode: "", kind: "" },
  );
  assert.deepEqual(
    runAction(st, "examine", "desk").diffs.find((d) => d.type === "open-screen"),
    { type: "open-screen", tab: "template", mode: "", kind: "" },
  );
  assert.deepEqual(
    runAction(st, "talk", "desk").diffs.find((d) => d.type === "open-screen"),
    { type: "open-screen", tab: "shell", mode: "", kind: "" },
  );
}

// D3. Xanadu compileLsl round-trip (Include stage, Link exit, Transclude + sha256)
{
  const sha = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const xanaduSrc = `#lang lsl
Title is "Xanadu JS Roundtrip".
Lobby is a room at "/lobby".
The player starts in Lobby.
Include stage "@ada/garden-world/courtyard" at "/portal/garden" east of Lobby.
Link exit west to "@bob/tea-house/parlor" of Lobby.
Transclude kinds from "@ada/garden-world@v2" sha256 "${sha}".
`;
  const compiled = compileLsl(xanaduSrc);
  assert.equal(compiled.ok, true);
  assertPlainJsValue(compiled.blueprint, "xanadu.blueprint");
  assert.equal(compiled.blueprint.stageLinks.length, 2);
  assert.equal(compiled.blueprint.stageLinks[0].kind, "include-stage");
  assert.equal(compiled.blueprint.stageLinks[0].mountRoute, "/portal/garden");
  assert.equal(compiled.blueprint.stageLinks[1].kind, "link-exit");
  assert.equal(compiled.blueprint.transclusions.length, 1);
  assert.equal(compiled.blueprint.transclusions[0].version, 2);
  assert.equal(compiled.blueprint.transclusions[0].sha256, sha);
}

console.log("smoke_v2_worlds.mjs: all assertions passed");
