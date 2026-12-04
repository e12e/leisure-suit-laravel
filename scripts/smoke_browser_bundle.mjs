import assert from "node:assert/strict";
import {
  listWorlds,
  initWorld,
  getScene,
  getVocabulary,
  getSitemap,
  searchWorld,
  runCommand,
  runAction,
  getBlueprint,
  exportState,
  importState,
} from "../dist/js-entry.js";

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

// 1. Initial world state in Back Alley (/alley), unauthenticated
let s = initWorld();
const s0Scene = getScene(s);
assertPlainJsValue(s0Scene, "s0Scene");
assert.equal(s0Scene.room.id, "back-alley");
assert.equal(s0Scene.room.route, "/alley");
assert.equal(s0Scene.flags.authenticated, false);

const s0Vocab = getVocabulary(s);
assertPlainJsValue(s0Vocab, "s0Vocab");
assert.ok(Array.isArray(s0Vocab.verbs) && s0Vocab.verbs.includes("order"));
assert.ok(Array.isArray(s0Vocab.kinds) && s0Vocab.kinds.includes("drink"));
assert.ok(Array.isArray(s0Vocab.exits) && s0Vocab.exits.some((e) => e[0] === "west"));

// 2. Parse error & unauthenticated refusal
const errEmpty = runCommand(s, "   ");
assert.equal(errEmpty.ok, false);
assert.equal(errEmpty.status, 400);
assertPlainJsValue(errEmpty.messages, "errEmpty.messages");
assert.ok(errEmpty.messages.length >= 1);

const errUnknown = runCommand(s, "frobnicate");
assert.equal(errUnknown.ok, false);
assert.equal(errUnknown.status, 400);
assertPlainJsValue(errUnknown.messages, "errUnknown.messages");

const rOrderDenied = runCommand(s, "order drink");
assert.equal(rOrderDenied.ok, false);
assert.equal(rOrderDenied.status, 401);
assertPlainJsValue(rOrderDenied.messages, "rOrderDenied.messages");
assert.ok(rOrderDenied.messages.some((m) => m.includes("Show some ID")));
assertPlainJsValue(rOrderDenied.scene, "rOrderDenied.scene");
assertPlainJsValue(rOrderDenied.vocabulary, "rOrderDenied.vocabulary");
s = rOrderDenied.state;

// 3. Take ID card & use ID card -> authenticated === true
const rTake = runCommand(s, "take ID card");
assert.equal(rTake.ok, true);
assert.equal(rTake.status, 200);
assertPlainJsValue(rTake.diffs, "rTake.diffs");
s = rTake.state;

const rUse = runCommand(s, "use ID card");
assert.equal(rUse.ok, true);
assert.equal(rUse.status, 200);
assert.equal(rUse.scene.flags.authenticated, true);
s = rUse.state;

// 4. Move west to Leftys Bar (/bar)
const rWest = runCommand(s, "west");
assert.equal(rWest.ok, true);
assert.equal(rWest.status, 200);
assert.equal(rWest.scene.room.route, "/bar");
s = rWest.state;

// 5. Order drink "Gin Fizz" -> 201, Tab relation links larry -> created drink
const rOrder = runCommand(s, 'order drink "Gin Fizz"');
assert.equal(rOrder.ok, true);
assert.equal(rOrder.status, 201);
assertPlainJsValue(rOrder.diffs, "rOrder.diffs");
assertPlainJsValue(rOrder.scene, "rOrder.scene");

const createdThing = rOrder.scene.things.find((t) => t.name === "Gin Fizz");
assert.ok(createdThing, "Gin Fizz should appear in scene.things");
const createdId = createdThing.id;
assert.ok(
  rOrder.scene.relations.tab.some(([fromId, toId]) => fromId === "larry" && toId === createdId),
  "scene.relations.tab should link larry to newly created drink"
);
s = rOrder.state;

// 6. Test runAction update with payload object + optional arg count + ambiguity (300)
const rUpdate = runAction(s, "update", createdId, null, { price: 14 });
assert.equal(rUpdate.ok, true);
assert.equal(rUpdate.status, 200);
const updatedThing = rUpdate.scene.things.find((t) => t.id === createdId);
assert.equal(updatedThing.properties.price, 14);
s = rUpdate.state;

const rExam = runAction(s, "examine", createdId);
assert.equal(rExam.ok, true);
assert.equal(rExam.status, 200);
assertPlainJsValue(rExam.messages, "rExam.messages");

const rOrder2 = runCommand(s, 'order drink "House Lager"');
assert.equal(rOrder2.ok, true);
assert.equal(rOrder2.status, 201);
const lagerId = rOrder2.scene.things.find((t) => t.name === "House Lager")?.id;
assert.ok(lagerId);
const rAmbig = runCommand(rOrder2.state, "examine house");
assert.equal(rAmbig.ok, false);
assert.equal(rAmbig.status, 300);
assertPlainJsValue(rAmbig.messages, "rAmbig.messages");
assert.ok(rAmbig.messages[0].includes("Which did you mean"));

// 7. Delete created drink via runAction -> 200, removed from scene.things & scene.relations.tab
const rDelete = runAction(s, "delete", createdId, null, {});
assert.equal(rDelete.ok, true);
assert.equal(rDelete.status, 200);
assert.ok(
  !rDelete.scene.things.some((t) => t.id === createdId),
  "Deleted drink should be removed from scene.things"
);
assert.ok(
  !rDelete.scene.relations.tab.some(([, toId]) => toId === createdId),
  "Deleted drink should be removed from scene.relations.tab"
);
s = rDelete.state;

// 8. Move north to VIP Lounge (/vip)
const rNorth = runCommand(s, "north");
assert.equal(rNorth.ok, true);
assert.equal(rNorth.status, 200);
assert.equal(rNorth.scene.room.route, "/vip");
s = rNorth.state;

// 9. Export -> JSON round-trip -> import -> verify preserved state
const exported = exportState(s);
assertPlainJsValue(exported, "exported");
const jsonText = JSON.stringify(exported);
const parsed = JSON.parse(jsonText);
const restored = importState(parsed);
const restoredScene = getScene(restored);
assertPlainJsValue(restoredScene, "restoredScene");
assert.equal(restoredScene.room.route, "/vip");
assert.equal(restoredScene.flags.authenticated, true);

const afterRestore = runCommand(restored, 'order drink "VIP Fizz"');
assert.equal(afterRestore.ok, true);
assert.equal(afterRestore.status, 201);
assert.ok(afterRestore.scene.things.some((t) => t.name === "VIP Fizz"));

// 10. PR 22 multi-world / sitemap / search / blueprint exports
const worlds = listWorlds();
assertPlainJsValue(worlds, "worlds");
assert.equal(worlds.length, 3);
assert.deepEqual(
  worlds.map((w) => w.id),
  ["leftys-bar", "blog-wiki", "tiny-linkedin"]
);

const sitemap = getSitemap(restored);
assertPlainJsValue(sitemap, "sitemap");
assert.equal(sitemap.currentRoom, "vip-lounge");
assert.equal(sitemap.rooms.length, 3);
assert.ok(sitemap.edges.length >= 4);

const velvetHits = searchWorld(restored, "Velvet");
assertPlainJsValue(velvetHits, "velvetHits");
assert.ok(velvetHits.some((h) => h.id === "velvet-martini"));
assert.ok(velvetHits.some((h) => h.id === "velvet-ledger"));

const bourbonHits = searchWorld(restored, "Bourbon", "drink");
assertPlainJsValue(bourbonHits, "bourbonHits");
assert.equal(bourbonHits.length, 1);
assert.equal(bourbonHits[0].id, "reserve-bourbon");
assert.equal(bourbonHits[0].kind, "drink");

const bp = getBlueprint();
assertPlainJsValue(bp, "bp");
assert.equal(bp.worldId, "leftys-bar");
assert.ok(bp.lslSource.startsWith("#lang lsl"));
assert.equal(bp.routes.length, 3);
assert.ok(bp.models.some((m) => m.name === "drink"));
assert.ok(bp.relations.some((r) => r.name === "tab"));
assert.equal(bp.rules.length, 8);

console.log("smoke_browser_bundle.mjs: all assertions passed");
