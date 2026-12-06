import test from "node:test";
import assert from "node:assert/strict";
import { computeWorldVerbs, groupRoomHotspots } from "../../adapters/browser/web/verbs.js";

test("computeWorldVerbs tailors SCUMM verbs per world domain", () => {
  const barScene = { allThings: [{ id: "ale", kind: "drink", isContent: false }] };
  const barBp = {
    worldId: "leftys-bar",
    rules: [{ verb: "order" }, { verb: "delete" }],
  };
  const barVerbs = computeWorldVerbs(barScene, barBp).map((v) => v.id);
  assert.ok(barVerbs.includes("order"));
  assert.ok(barVerbs.includes("delete"));

  const wikiScene = { allThings: [{ id: "p1", kind: "wikipage", isContent: true }] };
  const wikiBp = {
    worldId: "blog-wiki",
    rules: [{ verb: "create" }, { verb: "update" }, { verb: "delete" }],
  };
  const wikiVerbs = computeWorldVerbs(wikiScene, wikiBp).map((v) => v.id);
  assert.ok(wikiVerbs.includes("read"));
  assert.ok(wikiVerbs.includes("edit"));
  assert.ok(wikiVerbs.includes("create"));
  assert.equal(wikiVerbs.includes("order"), false);

  const oregonVerbs = computeWorldVerbs(
    { allThings: [{ id: "s1", kind: "supply", isContent: false }] },
    { worldId: "oregon-trail", rules: [{ verb: "create" }, { verb: "delete" }] },
  ).map((v) => v.id);
  assert.ok(oregonVerbs.includes("create"));
  assert.equal(oregonVerbs.includes("order"), false);

  const larryVerbs = computeWorldVerbs(
    { allThings: [{ id: "c1", kind: "clue", isContent: false }] },
    { worldId: "where-is-larry", rules: [{ verb: "create" }, { verb: "search" }] },
  ).map((v) => v.id);
  assert.ok(larryVerbs.includes("search"));
  assert.equal(larryVerbs.includes("order"), false);

  const customDinerVerbs = computeWorldVerbs(
    { allThings: [{ id: "pie", kind: "dish", isContent: false }] },
    {
      worldId: "custom-diner-42",
      rules: [],
      createKinds: [{ kind: "dish", primaryVerb: "order" }],
    },
  ).map((v) => v.id);
  assert.ok(customDinerVerbs.includes("order"));
  assert.ok(customDinerVerbs.includes("search"));
});

test("groupRoomHotspots keeps <=6 items flat and groups 7+ content items into an archive-shelf", () => {
  const small = [
    { id: "a", name: "A", isContent: true },
    { id: "b", name: "B", isContent: true },
    { id: "badge", name: "Badge", isContent: false },
  ];
  const smallRes = groupRoomHotspots(small, 6);
  assert.equal(smallRes.direct.length, 3);
  assert.equal(smallRes.shelf, null);

  const large = [
    { id: "badge", name: "Badge", isContent: false },
    { id: "c1", name: "Page 1", isContent: true },
    { id: "c2", name: "Page 2", isContent: true },
    { id: "c3", name: "Page 3", isContent: true },
    { id: "c4", name: "Page 4", isContent: true },
    { id: "c5", name: "Page 5", isContent: true },
    { id: "c6", name: "Page 6", isContent: true },
    { id: "c7", name: "Page 7", isContent: true },
  ];
  const largeRes = groupRoomHotspots(large, 6);
  assert.ok(largeRes.shelf, "Expected an archive shelf cluster when 7+ content items exist");
  assert.equal(largeRes.direct.some((t) => t.id === "badge"), true);
  assert.equal(largeRes.direct.length, 6);
  assert.equal(largeRes.shelf.items.length, 2);
});
