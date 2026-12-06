import test from "node:test";
import assert from "node:assert/strict";

import {
  initWorld,
  getScene,
  runAction,
  exportState,
  importState,
} from "../../dist/js-entry.js";
import {
  computeBacklinks,
  extractWikilinks,
  normalizeLookupKey,
} from "../../adapters/browser/web/modes/markdown.js";

function findUnresolvedTargets(things, body) {
  const keys = new Set();
  for (const t of things) {
    for (const cand of [t.id, t.properties?.slug, t.properties?.title, t.name]) {
      const k = normalizeLookupKey(cand);
      if (k) keys.add(k);
    }
  }
  return extractWikilinks(body)
    .map((w) => w.target)
    .filter((target) => !keys.has(normalizeLookupKey(target)));
}

test("blog-wiki Drafts Archive holds WASM Bundle Roadmap with unresolved [[WASM Target Notes]] redlink", () => {
  const st0 = initWorld("blog-wiki");
  const scene0 = getScene(st0);
  assert.equal(scene0.defaultMode, "browse");
  assert.equal(scene0.defaultScope, "all");
  assert.equal(scene0.allThings.length, 8);

  const draft = scene0.allThings.find((t) => t.id === "wasm-roadmap-draft");
  assert.ok(draft, "Expected wasm-roadmap-draft in blog-wiki");
  assert.equal(draft.roomId, "drafts-archive");
  assert.equal(draft.properties?.title, "WASM Bundle Roadmap");
  assert.equal(draft.properties?.slug, "wasm-bundle-roadmap");
  assert.equal(draft.properties?.published, false);

  const unresolved = findUnresolvedTargets(scene0.allThings, draft.properties?.body || "");
  assert.deepEqual(unresolved, ["WASM Target Notes"]);
});

test("blog-wiki Ada guided editorial loop progresses cleanly and survives exportState/importState", () => {
  const st0 = initWorld("blog-wiki");

  // 1. Pre-auth Ada talk directs to Author Badge
  const preTalk = runAction(st0, "talk", "ada");
  assert.equal(preTalk.ok, true);
  assert.match(preTalk.messages.join(" "), /Author Badge/);

  // 2. Unauthenticated 401 refusal does not mutate quest flags and preserves unlockHint
  const blockedCreate = runAction(preTalk.state, "create", "wikipage", null, {
    title: "Blocked",
    slug: "blocked",
    body: "Blocked",
    published: true,
  });
  assert.equal(blockedCreate.ok, false);
  assert.equal(blockedCreate.status, 401);
  assert.equal(blockedCreate.unlockHint?.thingId, "author-badge");

  // 3. Unlock Author Badge -> post-auth Ada talk guides to /drafts & redlink
  const unlocked = runAction(preTalk.state, "use", "author-badge");
  assert.equal(unlocked.ok, true);
  const midTalk = runAction(unlocked.state, "talk", "ada");
  assert.equal(midTalk.ok, true);
  assert.match(midTalk.messages.join(" "), /\/drafts/);
  assert.match(midTalk.messages.join(" "), /redlink/i);

  // 4. Optionality: creating a page without talking to Ada first works
  const directCreate = runAction(unlocked.state, "create", "wikipage", null, {
    title: "Direct Note",
    slug: "direct-note",
    body: "Created directly.",
    published: true,
  });
  assert.equal(directCreate.ok, true);
  assert.equal(directCreate.status, 201);

  // 5. Resolve redlink with WASM Target Notes -> intermediate Ada talk -> publish draft -> completion Ada talk
  const created = runAction(midTalk.state, "create", "wikipage", null, {
    title: "WASM Target Notes",
    slug: "wasm-target-notes",
    body: "WASM target notes.",
    published: true,
  });
  assert.equal(created.ok, true);
  assert.equal(created.status, 201);

  const afterCreateTalk = runAction(created.state, "talk", "ada");
  assert.equal(afterCreateTalk.ok, true);
  assert.match(afterCreateTalk.messages.join(" "), /published/i);
  assert.notEqual(afterCreateTalk.messages.join(" "), midTalk.messages.join(" "));

  const published = runAction(afterCreateTalk.state, "update", "wasm-roadmap-draft", null, {
    published: true,
  });
  assert.equal(published.ok, true);
  assert.equal(published.status, 200);

  const backlinks = computeBacklinks(published.scene.allThings);
  const targetRecord = published.scene.allThings.find((t) => t.properties?.slug === "wasm-target-notes");
  assert.ok(targetRecord);
  const inbound = backlinks.get(targetRecord.id) || [];
  assert.ok(inbound.some((b) => b.id === "wasm-roadmap-draft"), "Expected backlink from wasm-roadmap-draft");

  const doneTalk = runAction(published.state, "talk", "ada");
  assert.equal(doneTalk.ok, true);
  assert.match(doneTalk.messages.join(" "), /published live/i);
  assert.notEqual(doneTalk.messages.join(" "), afterCreateTalk.messages.join(" "));

  // 6. Export -> reset -> import preserves completion dialogue
  const snap = exportState(doneTalk.state);
  const fresh = initWorld("blog-wiki");
  const restored = importState(snap, "blog-wiki");
  const talkFresh = runAction(fresh, "talk", "ada");
  assert.match(talkFresh.messages.join(" "), /Author Badge/);
  const talkRestored = runAction(restored, "talk", "ada");
  assert.equal(talkRestored.messages.join(" "), doneTalk.messages.join(" "));

  // 7. Unpublishing reverts draft-published state
  const unpublished = runAction(restored, "update", "wasm-roadmap-draft", null, {
    published: false,
  });
  assert.equal(unpublished.ok, true);
  const talkAfterUnpub = runAction(unpublished.state, "talk", "ada");
  assert.notEqual(talkAfterUnpub.messages.join(" "), doneTalk.messages.join(" "));
});
