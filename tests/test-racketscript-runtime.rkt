#lang racket/base

(require rackunit
         racket/file
         racket/path
         racket/port
         racket/runtime-path
         racket/string
         racket/system
         setup/dirs
         "../core/world.rkt"
         "../core/actions.rkt"
         "../core/lsl-compiler.rkt"
         "../core/rulebooks.rkt")

(define-runtime-path dist-entry-path "../dist/js-entry.js")
(define-runtime-path dist-modules-dir "../dist/js/modules")
(define-runtime-path entry-rkt-path "../adapters/browser/entry.rkt")

(define (find-node-exe)
  (or (find-executable-path "node")
      (and (file-exists? "/opt/homebrew/bin/node") "/opt/homebrew/bin/node")
      (and (file-exists? "/usr/local/bin/node") "/usr/local/bin/node")))

(define (find-racks-exe)
  (define user-bin (find-user-console-bin-dir))
  (define sys-bin (find-console-bin-dir))
  (or (and user-bin (file-exists? (build-path user-bin "racks")) (build-path user-bin "racks"))
      (and sys-bin (file-exists? (build-path sys-bin "racks")) (build-path sys-bin "racks"))
      (find-executable-path "racks")))

(define runtime-test-lsl
  (string-append
   "#lang lsl\n"
   "Title is \"Runtime Parity World\".\n"
   "A Ration is a kind of thing.\n"
   "A Ration has a number called qty.\n"
   "A Gadget is a kind of thing.\n"
   "A Gadget has a number called charges.\n"
   "Bar is a room at \"/bar\".\n"
   "Loft is a room at \"/loft\".\n"
   "Loft is northeast of Bar.\n"
   "Portal is a thing in Bar.\n"
   "Die is a thing in Bar.\n"
   "Chest is a thing in Bar.\n"
   "Key is a thing in Bar.\n"
   "Rations is a Ration in Bar with qty 12.\n"
   "Gizmo is a Gadget in Bar with charges 2.\n"
   "The player starts in Bar.\n"
   "The cash of player is 25.\n"
   "The turns of player is 0.\n"
   "The hazard of player is 0.\n"
   "Understand \"z\" as looking.\n"
   "Understand \"peek\" as examining.\n"
   "Understand \"pry [something] with [something]\" as unlocking.\n"
   "Understand \"upstairs\" as Loft.\n"
   "Instead of using Portal: teleport to world \"x\" at \"/y\" and say \"Ported!\".\n"
   "Instead of using Die: roll hazard from 1 to 6 and say \"Hazard [hazard] cash [player's cash].\".\n"
   "Instead of unlocking Chest: say \"Locked!\".\n"
   "Instead of unlocking Chest with Key: set chest-open to true and say \"Unlocked [name of target] with [indirect].\".\n"
   "Instead of using Gizmo when charges of target is at least 1 and charges of target is not greater than 5:\n"
   "  clamp qty of Rations between 1 and 6 and\n"
   "  clamp charges of target between 0 and 5 and\n"
   "  increase cash by 5 up to 40 and\n"
   "  decrease cash by 10 down to 0 and\n"
   "  clamp cash between 0 and 100 and\n"
   "  say \"Gizmo ok [cash].\".\n"
   "Instead of examining Gizmo when the charges of target is 2:\n"
   "  say \"Charges two.\".\n"
   "Every turn when cash is not at most 0: increase turns by 1.\n"))

(define node-probe-mjs
  #<<EOS
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

const entryPath = process.argv[2];
const expectedRollsJson = process.argv[3];
const lslSrc = process.argv[4];
const expectedRolls = JSON.parse(expectedRollsJson);

const lsl = await import(pathToFileURL(entryPath).href);

// 1. World registry checks (10 worlds, default leftys-bar)
const worlds = lsl.listWorlds();
assert.equal(worlds.length, 11, "Expected 11 bundled worlds");
assert.ok(worlds.some((w) => w.id === "chirper"), "Expected chirper in listWorlds()");
const defaultScene = lsl.getScene(lsl.initWorld());
assert.ok(defaultScene && defaultScene.room && defaultScene.room.id, "Expected default world scene");

// 2. Compile & initialize runtime parity world in JS
const compiled = lsl.compileLsl(lslSrc);
assert.equal(compiled.ok, true, "Expected compileLsl ok: " + JSON.stringify(compiled.errors));

let st = lsl.initCustomWorld(lslSrc, "rt-parity");

// 3. Roll determinism, range 1..6, Racket parity, __rng stripped from scene.flags, preserved across export/import
const rollA = lsl.runCommand(st, "use Die");
assert.equal(rollA.ok, true, "use Die failed: " + JSON.stringify(rollA.messages));
const rollB = lsl.runCommand(st, "use Die");
assert.equal(rollB.ok, true);
assert.equal(rollA.scene.flags.hazard, expectedRolls[0], "First roll should match Racket sequence");
assert.equal(rollA.scene.flags.hazard, rollB.scene.flags.hazard, "Roll must be deterministic from same state");
assert.ok(!("__rng" in rollA.scene.flags), "__rng must be stripped from scene.flags");
assert.match(rollA.messages[0], /^Hazard [1-6] cash 25\.$/);

// Export / import preserves __rng and continues exact roll sequence
const snap = lsl.exportState(rollA.state);
assert.ok(snap.flags && "__rng" in snap.flags, "__rng must be preserved in exportState");
let stRestored = lsl.importState(snap, "rt-parity");
for (let i = 1; i < expectedRolls.length; i++) {
  const step = lsl.runCommand(stRestored, "use Die");
  assert.equal(step.ok, true);
  assert.equal(step.scene.flags.hazard, expectedRolls[i], `Roll ${i} mismatch`);
  stRestored = step.state;
}

// 4. Teleportation diff + worldLinks + Every turn skipped on teleport
const scene0 = lsl.getScene(st);
assert.ok(
  scene0.worldLinks.some(
    (wl) => wl.worldId === "x" && wl.roomRoute === "/y" && wl.thingId === "portal"
  ),
  "Expected worldLinks entry for Portal"
);
const tp = lsl.runCommand(st, "use Portal");
assert.equal(tp.ok, true);
assert.deepEqual(tp.diffs, [{ type: "teleport", worldId: "x", roomRoute: "/y" }]);
assert.equal(tp.scene.flags.turns, 0, "Every turn must skip teleport");

// 5. Inform 7 parser: x, l, i, ne, unlock...with..., quoted filler-only nouns, Understand rules
const crA = lsl.runCommand(st, 'create thing "A"');
assert.equal(crA.ok, true, 'create thing "A" failed: ' + JSON.stringify(crA.messages));
const crThe = lsl.runCommand(crA.state, 'create thing "The"');
assert.equal(crThe.ok, true, 'create thing "The" failed: ' + JSON.stringify(crThe.messages));

const exA = lsl.runCommand(crThe.state, 'x "A"');
assert.equal(exA.ok, true, 'x "A" failed: ' + JSON.stringify(exA.messages));
assert.ok(exA.messages[0].includes("A"), "Expected examine output for A");

const tkThe = lsl.runCommand(exA.state, 'take "The"');
assert.equal(tkThe.ok, true, 'take "The" failed: ' + JSON.stringify(tkThe.messages));
assert.ok(tkThe.scene.inventory.some((t) => t.name === "The"), "Expected The in inventory");

const useAonThe = lsl.runCommand(tkThe.state, 'use "A" on "The"');
assert.equal(useAonThe.ok, true, 'use "A" on "The" failed: ' + JSON.stringify(useAonThe.messages));

const lookZ = lsl.runCommand(useAonThe.state, "z");
assert.equal(lookZ.ok, true);
const lookL = lsl.runCommand(lookZ.state, "l");
assert.equal(lookL.ok, true);
const invI = lsl.runCommand(lookL.state, "i");
assert.equal(invI.ok, true);
const turnsBeforeInv = lookL.scene.flags.turns;
assert.equal(invI.scene.flags.turns, turnsBeforeInv, "Every turn must skip inventory");

const peekChest = lsl.runCommand(invI.state, "peek Chest");
assert.equal(peekChest.ok, true);

const unlockRes = lsl.runCommand(peekChest.state, "unlock Chest with Key");
assert.equal(unlockRes.ok, true);
assert.equal(unlockRes.messages[0], "Unlocked Chest with Key.");
assert.equal(unlockRes.scene.flags["chest-open"], true);

const pryRes = lsl.runCommand(unlockRes.state, "pry Chest with Key");
assert.equal(pryRes.ok, true);
assert.equal(pryRes.messages[0], "Unlocked Chest with Key.");

// 6. Game helpers: clamp <prop> of <ref> between ..., <prop> of target LHS, increase/decrease, Every turn
const exGizmo = lsl.runCommand(pryRes.state, "x Gizmo");
assert.equal(exGizmo.ok, true);
assert.equal(exGizmo.messages[0], "Charges two.");

const useGizmo = lsl.runCommand(exGizmo.state, "use Gizmo");
assert.equal(useGizmo.ok, true, "use Gizmo failed: " + JSON.stringify(useGizmo.messages));
assert.equal(useGizmo.messages[0], "Gizmo ok 20.");
assert.equal(useGizmo.scene.flags.cash, 20);
const rationsAfter = useGizmo.scene.things.find((t) => t.id === "rations");
assert.equal(rationsAfter.properties.qty, 6, "clamp qty of Rations between 1 and 6");
assert.ok(useGizmo.scene.flags.turns > turnsBeforeInv, "Every turn should advance on normal actions");

// Diagonal direction & Understand room synonym
const goNe = lsl.runCommand(useGizmo.state, "ne");
assert.equal(goNe.ok, true);
assert.equal(goNe.scene.room.id, "loft");
const goSw = lsl.runCommand(goNe.state, "sw");
assert.equal(goSw.ok, true);
assert.equal(goSw.scene.room.id, "bar");
const goSyn = lsl.runCommand(goSw.state, "go to upstairs");
assert.equal(goSyn.ok, true);
assert.equal(goSyn.scene.room.id, "loft");

// 7. F10 Wave 2: stdlib auth/crud/publishing, Allow 6-role matrix, traits, To phrases, publish/unpublish/archive
const wave2Src = `#lang lsl
Title is "Wave 2 Runtime Parity".
Include "auth".
Include "crud".
Include "publishing".
A Post has a required text called title.
A Post is publishable and versioned.
A WikiPage is publishable, versioned, and archivable.
Site is a room at "/site".
Drafts Archive is a room at "/drafts".
Drafts Archive is north of Site.
Press Badge is a thing in Site.
Seed Post is a Post in Site with title "Seed" and slug "seed" and body "Init" and published false.
Seed Wiki is a WikiPage in Site with title "Wiki" and slug "wiki" and body "Docs" and published false.
To stamp-and-publish (item): set item's published to true and record revision and say "Stamped [item's title].".
Instead of using Press Badge: sign in.
Carry out updating a Post: stamp-and-publish target.
Allow anyone to read Post and WikiPage.
Allow users to create Post and WikiPage.
Allow owners and admins to update and delete Post.
Allow editors to update WikiPage.
Allow super-admins to delete WikiPage.
Allow users to enter Drafts Archive.
`;

const w2Comp = lsl.compileLsl(wave2Src);
assert.equal(w2Comp.ok, true, "Wave 2 compile failed: " + JSON.stringify(w2Comp.errors));

// Negative compile diagnostics parity in JS
const badRole = lsl.compileLsl('Title is "B".\nInclude "publishing".\nR is a room.\nAllow wizards to create Post.\n');
assert.equal(badRole.ok, false);
assert.equal(badRole.errors[0].line, 4);

const badArity = lsl.compileLsl('Title is "B".\nR is a room.\nX is a thing in R.\nTo stamp (item): say "[item]".\nInstead of using X: stamp.\n');
assert.equal(badArity.ok, false);
assert.equal(badArity.errors[0].line, 5);

const badRec = lsl.compileLsl('Title is "B".\nR is a room.\nTo loop-forever (item): loop-forever item.\n');
assert.equal(badRec.ok, false);
assert.equal(badRec.errors[0].line, 3);

let w2 = lsl.initCustomWorld(wave2Src, "w2-parity");
// Guest read -> 200, create -> 401 + unlockHint, drafts -> 401 + locked sitemap
const anonRead = lsl.runCommand(w2, "x Seed Post");
assert.equal(anonRead.ok, true);
const anonCreate = lsl.runAction(w2, "create", "post", null, { title: "Blocked" });
assert.equal(anonCreate.ok, false);
assert.equal(anonCreate.status, 401);
assert.equal(anonCreate.unlockHint && anonCreate.unlockHint.thingId, "press-badge");
const anonDrafts = lsl.runCommand(w2, "north");
assert.equal(anonDrafts.ok, false);
assert.equal(anonDrafts.status, 401);
const smapAnon = lsl.getSitemap(w2);
assert.equal(smapAnon.rooms.find((r) => r.id === "drafts-archive").locked, true);

// User Alice creates Post -> 201, updates -> 200 with 1 revision
const sAlice = lsl.setSessionContext(w2, "u-alice", "alice", true, "user", true);
const okDrafts = lsl.runCommand(sAlice, "north");
assert.equal(okDrafts.ok, true);
const crAlice = lsl.runAction(sAlice, "create", "post", null, { id: "p-alice", title: "Alice Post", slug: "p-alice", body: "v1" });
assert.equal(crAlice.ok, true, "Alice create failed: " + JSON.stringify(crAlice.messages));
assert.equal(crAlice.status, 201);
const updAlice = lsl.runAction(crAlice.state, "update", "p-alice", null, { body: "v2" });
assert.equal(updAlice.ok, true);
assert.equal(updAlice.messages[0], "Stamped Alice Post.");
assert.equal(updAlice.scene.revisions["p-alice"].length, 1);

// Non-owner user Bob & editor Ed -> 403 on Post update; Ed -> 200 on WikiPage update & publish/unpublish/archive
const sBob = lsl.setSessionContext(updAlice.state, "u-bob", "bob", true, "user", true);
assert.equal(lsl.runAction(sBob, "update", "p-alice", null, { body: "x" }).status, 403);
const sEd = lsl.setSessionContext(updAlice.state, "u-ed", "ed", true, "editor", true);
assert.equal(lsl.runAction(sEd, "update", "p-alice", null, { body: "x" }).status, 403);
const updWiki = lsl.runAction(sEd, "update", "seed-wiki", null, { body: "v2" });
assert.equal(updWiki.ok, true);
assert.equal(updWiki.scene.revisions["seed-wiki"].length, 1);
const pubWiki = lsl.runCommand(updWiki.state, "publish Seed Wiki");
assert.equal(pubWiki.ok, true);
const archWiki = lsl.runCommand(pubWiki.state, "archive Seed Wiki");
assert.equal(archWiki.ok, true);
assert.equal(archWiki.scene.things.find((t) => t.id === "seed-wiki").properties.archived, true);

// Admin vs super_admin on WikiPage delete (super-admins only) and Post delete (owners and admins)
const sAdmin = lsl.setSessionContext(archWiki.state, "u-admin", "admin", true, "admin", true);
assert.equal(lsl.runAction(sAdmin, "delete", "seed-wiki").status, 403);
assert.equal(lsl.runAction(sAdmin, "delete", "p-alice").status, 200);
const sSuper = lsl.setSessionContext(archWiki.state, "u-super", "super", true, "super_admin", true);
assert.equal(lsl.runAction(sSuper, "delete", "seed-wiki").status, 200);

// Tokenize preserves parens as punctuation losslessly
const tokCheck = lsl.tokenizeLsl("To f (x): say \"hi\".\n");
assert.equal(tokCheck.map((t) => t.text).join(""), "To f (x): say \"hi\".\n");
assert.ok(tokCheck.some((t) => t.text === "(" && t.type === "punctuation"));

// 8. M2.2 Iteration 2 regressions in JS (Fixes 1-6)
// Fix 1: target-bound To param in literal position fails cleanly via compileLsl
const badLitTarget = lsl.compileLsl('Title is "B".\nInclude "publishing".\nR is a room.\nP is a Post in R with title "T" and slug "s" and body "b".\nTo set-p (val): set target\'s published to val.\nInstead of using P: set-p target.\n');
assert.equal(badLitTarget.ok, false);
assert.ok(badLitTarget.errors.length > 0);

// Fixes 2, 3, 4, 5, 6 combined parity world
const m22FixSrc = `#lang lsl
Title is "M2.2 Parity Fixes".
Include "auth".
Include "crud".
Include "publishing".
A Post is publishable and versioned.
A Widget is a kind of thing.
A Widget has a text called label.
A AuditLog is a kind of content.
A AuditLog has a text called detail.
Desk is a room at "/desk".
Press Badge is a thing in Desk.
P1 is a Post in Desk with title "Secret Post" and slug "p1" and body "classified-alpha" and published false.
PublicNote is a thing in Desk.
The description of PublicNote is "classified-alpha public".
Log1 is an AuditLog in Desk with detail "classified-audit".
To greet: say "Hi".
To pair (a, b): say "[a]-[b]".
To publish and tag (x): set x's published to true and say "Tagged [x's title].".
Instead of using Press Badge: sign in.
Carry out using P1: greet () and pair ("a", "b") and publish and tag (target) and say "Done.".
Allow admins to manage everything.
Allow users to create Post.
Allow editors to publish Post.
Allow owners to create AuditLog.
Allow owners to update Post.
Allow users to read everything.
Allow anyone to read PublicNote.
Allow admins to read AuditLog.
`;

const m22Comp = lsl.compileLsl(m22FixSrc);
assert.equal(m22Comp.ok, true, "M2.2 parity compile failed: " + JSON.stringify(m22Comp.errors));
const f0 = lsl.initCustomWorld(m22FixSrc, "m22-fixes");

// Fix 2 & 5: parenthesized and keyword To calls
const useP1 = lsl.runCommand(f0, "use P1");
assert.equal(useP1.ok, true);
assert.deepEqual(useP1.messages, ["Hi", "a-b", "Tagged Secret Post.", "Done."]);
assert.equal(useP1.scene.things.find((t) => t.id === "p1").properties.published, true);

// Fix 3: Allow specificity (everything does not block specific grants)
const fAnon = lsl.setSessionContext(f0, null, null, false, "guest", true);
const fUser = lsl.setSessionContext(f0, "u-user", "user", true, "user", true);
const fEd = lsl.setSessionContext(f0, "u-ed", "ed", true, "editor", true);
const fOwn = lsl.setSessionContext(f0, "u-own", "own", true, "owner", true);
const fAdm = lsl.setSessionContext(f0, "u-adm", "adm", true, "admin", true);

const crUserPost = lsl.runAction(fUser, "create", "post", null, { id: "u-post", title: "U", slug: "u", body: "b" });
assert.equal(crUserPost.status, 201);
assert.equal(lsl.runAction(fUser, "create", "widget", null, { label: "W" }).status, 403);
assert.equal(lsl.runAction(fEd, "publish", "p1").status, 200);
assert.equal(lsl.runAction(fAdm, "create", "widget", null, { label: "W" }).status, 201);

// Fix 4: searchWorld and runCommand("search ...") enforce Allow ... read
assert.deepEqual(lsl.searchWorld(fAnon, "classified-alpha").map((h) => h.id), ["publicnote"]);
assert.deepEqual(lsl.searchWorld(fAnon, "classified-audit"), []);
const anonSearchPost = lsl.runCommand(fAnon, "search Secret Post");
assert.equal(anonSearchPost.ok, false);
assert.equal(anonSearchPost.status, 401);
assert.equal(anonSearchPost.unlockHint && anonSearchPost.unlockHint.thingId, "press-badge");
const userSearchAudit = lsl.runCommand(fUser, "search classified-audit");
assert.equal(userSearchAudit.ok, false);
assert.equal(userSearchAudit.status, 403);
const admSearchAudit = lsl.runCommand(fAdm, "search classified-audit");
assert.equal(admSearchAudit.ok, true);
assert.deepEqual(admSearchAudit.results.map((r) => r.id), ["log1"]);

// Fix 6: session-role="owner" creates AuditLog (201) yet cannot update Alice's Post (403); authenticated=false + admin -> 401
assert.equal(lsl.runAction(fOwn, "create", "auditlog", null, { detail: "ok" }).status, 201);
const fOwnOnUser = lsl.setSessionContext(crUserPost.state, "u-own", "own", true, "owner", true);
assert.equal(lsl.runAction(fOwnOnUser, "update", "u-post", null, { body: "hijack" }).status, 403);
const fUnauthAdm = lsl.setSessionContext(f0, "u-adm", "adm", false, "admin", true);
assert.equal(lsl.runAction(fUnauthAdm, "examine", "log1").status, 401);

// 9. M2.3 Two-pass semantic highlighter & deterministic formatter parity (F11 + F12)
const expectedFmtText = process.argv[5];
const richHighlightSrc = `#lang lsl
# Semantic parity
Title is "Parity Fixture".
Include "auth".
Allow users to create Post.
Before entering Vault Room: say "Locked.".
UnknownFoo is here.
A Post is a kind of content.
A Post is publishable and versioned.
A Post has a text called title and a number called views and a boolean called featured.
Lobby is a room at "/lobby".
North Hall is a room at "/north".
North Hall is north of Lobby.
Vault Room is a room at "/vault".
Welcome Post is a Post in Lobby with title "Hi" and views 7 and featured true.
To boost (item): set item's views to 10 and say "Boosted [title of target].".
Instead of using Welcome Post: teleport to world "blog-wiki" at "/wiki" and boost Welcome Post.
`;

const richToks = lsl.tokenizeLsl(richHighlightSrc);
assert.equal(richToks.map((t) => t.text).join(""), richHighlightSrc, "tokenizeLsl must be 100% lossless");
assert.ok(!richToks.some((t) => t.type === "keyword"), "tokenizeLsl must not emit legacy keyword type");
for (const cat of ["directive", "comment", "control", "verb", "subject", "type", "slot", "direction", "string", "number", "boolean", "punctuation", "identifier", "whitespace"]) {
  assert.ok(richToks.some((t) => t.type === cat), `Missing token category '${cat}' in JS tokenizeLsl`);
}
assert.ok(richToks.some((t) => t.line === 6 && t.text === "Vault" && t.type === "subject"), "Forward ref Vault Room must be subject");
assert.ok(richToks.some((t) => t.line === 7 && t.text === "UnknownFoo" && t.type === "identifier"), "Undeclared UnknownFoo must be identifier");

const aboutToks = lsl.tokenizeLsl('#lang lsl\nLobby is a room.\nInspector is a person in Lobby.\nBistro File is a thing in Lobby.\nInstead of asking Inspector about Bistro File: say "Clue.".\n');
assert.ok(aboutToks.some((t) => t.line === 5 && t.text === "about" && t.type === "control"), "Two-noun rule preposition 'about' must be control");

const badToks = lsl.tokenizeLsl('#lang lsl\r\nTitle is "unterminated\n@$');
assert.equal(badToks.map((t) => t.text).join(""), '#lang lsl\r\nTitle is "unterminated\n@$');
assert.ok(badToks.some((t) => t.type === "error"));

assert.equal(typeof lsl.formatLsl, "function", "js-entry must export formatLsl");
const messyFmtSrc = `#lang   lsl\r\ntitle   is   "Parity Format"  .   # inline\r\n# Section\r\nlobby  is  a  room  at  "/lobby" .\nthe player starts in lobby .\ninstead of using x: say "1" and say "2" and say "3" .\n`;
const fmt1 = lsl.formatLsl(messyFmtSrc);
assert.equal(fmt1.ok, true, "formatLsl failed: " + JSON.stringify(fmt1));
assert.equal(fmt1.text, expectedFmtText, "JS formatLsl output must match Racket format-lsl-source byte-for-byte");
const fmt2 = lsl.formatLsl(fmt1.text);
assert.equal(fmt2.ok, true);
assert.equal(fmt2.text, fmt1.text, "formatLsl must be idempotent");

const regressionFmtSrc = `#lang lsl
Title is "Regression" # inline
.
Vault Room is a room # main room
at "/vault".
Key is a thing in Vault Room.
In Box is a thing in Vault Room.
Say is a thing in Vault Room.
Target is a thing in Vault Room.
True Grit is a thing in Vault Room.
Player One is a thing in Vault Room.
The description of Target is "old".
The description of True Grit is "Novel.".
The description of Player One is "Hero.".
The player starts in Vault Room.
Instead of examining In Box: say "Box.".
Instead of using Say: move Say to inventory and say "Moved.".
Instead of using Key: set description of Target to "new" and move Player One to Vault Room.
Instead of using Key when flag-a is 1 # cmt
and flag-b is 2: say "1".
Instead of using Key:
  if unlocked is true # already unlocked
  then say "Already." and set unlocked to true and record revision.
`;
const reg1 = lsl.formatLsl(regressionFmtSrc);
assert.equal(reg1.ok, true, "Regression formatLsl pass 1 failed: " + JSON.stringify(reg1));
assert.ok(reg1.text.includes('Vault Room is a room # main room\n  at "/vault".'));
assert.ok(reg1.text.includes('Instead of examining In Box: say "Box.".'));
assert.ok(reg1.text.includes('Instead of using Say: move Say to inventory and say "Moved.".'));
assert.ok(reg1.text.includes('set description of Target to "new"'));
assert.ok(reg1.text.includes('move Player One to Vault Room.'));
assert.ok(reg1.text.includes('The description of True Grit is "Novel.".'));
assert.ok(reg1.text.includes('The description of Player One is "Hero.".'));
const reg2 = lsl.formatLsl(reg1.text);
assert.equal(reg2.ok, true, "Regression formatLsl pass 2 failed: " + JSON.stringify(reg2));
assert.equal(reg2.text, reg1.text, "Regression formatLsl must be idempotent");
assert.equal(lsl.compileLsl(reg1.text).ok, true, "Formatted regression LSL must compile cleanly in JS");

// Iteration 2 regression parity: Allow verb/target boundary + consecutive # comments before '.' and 'and'
const allowBoundarySrc = `#lang lsl
Title is "Allow Boundary".
Lobby is a room at "/lobby".
A Create Post is a kind of content.
A Delete Log is a kind of content.
An Order is a kind of content.
Allow admins to manage Create Post and Delete Log.
Allow admins to manage Order and Create Post.
Allow admins to read, write, and delete Order.
The player starts in Lobby.
`;
const allowToks = lsl.tokenizeLsl(allowBoundarySrc);
assert.equal(allowToks.map((t) => t.text).join(""), allowBoundarySrc);
assert.ok(allowToks.some((t) => t.line === 7 && t.text === "manage" && t.type === "verb"));
assert.ok(allowToks.some((t) => t.line === 7 && t.text === "Create" && t.type === "type"));
assert.ok(allowToks.some((t) => t.line === 7 && t.text === "Delete" && t.type === "type"));
assert.ok(allowToks.some((t) => t.line === 8 && t.text === "Order" && t.type === "type"));
assert.ok(allowToks.some((t) => t.line === 8 && t.text === "Create" && t.type === "type"));
assert.ok(allowToks.some((t) => t.line === 9 && t.text === "read" && t.type === "verb"));
assert.ok(allowToks.some((t) => t.line === 9 && t.text === "write" && t.type === "verb"));
assert.ok(allowToks.some((t) => t.line === 9 && t.text === "delete" && t.type === "verb"));
assert.ok(allowToks.some((t) => t.line === 9 && t.text === "Order" && t.type === "type"));

const allowFmt1 = lsl.formatLsl(allowBoundarySrc);
assert.equal(allowFmt1.ok, true, "Allow boundary formatLsl failed: " + JSON.stringify(allowFmt1));
assert.ok(allowFmt1.text.includes("Allow admins to manage Create Post and Delete Log."));
assert.ok(allowFmt1.text.includes("Allow admins to manage Order and Create Post."));
assert.ok(allowFmt1.text.includes("Allow admins to read, write, and delete Order."));
const allowFmt2 = lsl.formatLsl(allowFmt1.text);
assert.equal(allowFmt2.ok, true);
assert.equal(allowFmt2.text, allowFmt1.text, "Allow boundary formatLsl must be idempotent");
assert.equal(lsl.compileLsl(allowFmt1.text).ok, true, "Formatted Allow boundary must compile cleanly in JS");

const consecCmtSrc = `#lang lsl
Title is "Consec Comments".
Lobby is a room.
Key is a thing in Lobby.
The player starts in Lobby.
Instead of using Key:
  say "1" # cmt1
  # cmt2
  .
Before using Key:
  say "1" # c1
  # c2
  and say "2"
  and say "3" # c3
  # c4
  .
Every turn:
  say "t1" # e1
  # e2
  and say "t2" # e3
  # e4
  .
`;
const consecFmt1 = lsl.formatLsl(consecCmtSrc);
assert.equal(consecFmt1.ok, true, "Consecutive comments formatLsl pass 1 failed: " + JSON.stringify(consecFmt1));
const consecFmt2 = lsl.formatLsl(consecFmt1.text);
assert.equal(consecFmt2.ok, true, "Consecutive comments formatLsl pass 2 failed: " + JSON.stringify(consecFmt2));
assert.equal(consecFmt2.text, consecFmt1.text, "Consecutive comments formatLsl must be idempotent");
assert.equal(lsl.compileLsl(consecFmt1.text).ok, true, "Formatted consecutive comments must compile cleanly in JS");

const fmtEmpty = lsl.formatLsl("   \n");
assert.equal(fmtEmpty.ok, true);
assert.equal(fmtEmpty.text, "");

const fmtBad = lsl.formatLsl('#lang lsl\nTitle is "unterminated\n');
assert.equal(fmtBad.ok, false);
assert.equal(fmtBad.text, null);
assert.ok(Array.isArray(fmtBad.errors) && fmtBad.errors.length >= 1);
assert.match(fmtBad.error, /^Line 2:/);

// 10. GAP-01 regression: Chirper single-player Login Pass -> create/update/delete own Chirp (200) while pre-seeded remains 403
const ch0 = lsl.initWorld("chirper");
const chAuth = lsl.runCommand(ch0, "use The Login Pass");
assert.equal(chAuth.ok, true);
const chSeedUpd = lsl.runAction(chAuth.state, "update", "hello-chirper", false, { title: "Tampered" });
assert.equal(chSeedUpd.ok, false);
assert.equal(chSeedUpd.status, 403);
const chCreate = lsl.runAction(chAuth.state, "create", "chirp", false, {
  title: "My Chirp",
  slug: "my-chirp",
  message: "hi",
  "posted-on": "2026-12-07",
});
assert.equal(chCreate.ok, true);
assert.equal(chCreate.status, 201);
const chDiff = chCreate.diffs.find((d) => d.type === "create");
assert.ok(chDiff && chDiff.id);
const chUpd = lsl.runAction(chCreate.state, "update", chDiff.id, false, { title: "Edited" });
assert.equal(chUpd.ok, true, "Single-player owner must be able to update own Chirp: " + JSON.stringify(chUpd.messages));
assert.equal(chUpd.status, 200);
const chDel = lsl.runAction(chUpd.state, "delete", chDiff.id, false, {});
assert.equal(chDel.ok, true, "Single-player owner must be able to delete own Chirp: " + JSON.stringify(chDel.messages));
assert.equal(chDel.status, 200);

// 11. Finding 1 regression: tiny-linkedin Contact.name is required and fails with 422 on empty/whitespace name
const li0 = lsl.initWorld("tiny-linkedin");
const liBlueprint = lsl.getBlueprint("tiny-linkedin");
const liContactKind = (liBlueprint.createKinds || []).find((k) => k.kind === "contact");
assert.ok(liContactKind, "tiny-linkedin blueprint must expose contact createKind");
const liNameProp = (liContactKind.properties || []).find((p) => p.name === "name");
assert.equal(Boolean(liNameProp && liNameProp.required), true, "tiny-linkedin Contact.name must be required");
for (const badName of ["", "   "]) {
  const badCreate = lsl.runAction(li0, "create", "contact", null, { name: badName, headline: "Test" });
  assert.equal(badCreate.ok, false, `Expected Contact creation with name=${JSON.stringify(badName)} to fail`);
  assert.equal(badCreate.status, 422, `Expected 422 on empty Contact.name, got ${badCreate.status}`);
  assert.equal((badCreate.diffs || []).some((d) => d.type === "create"), false, "Failed Contact creation must not emit create diff");
}

// 12. GAP-06 regression: cross-user isolation (userA create -> userB 403 -> admin 200) across tiny-linkedin, rss-reader, chirper
for (const tc of [
  {
    worldId: "tiny-linkedin",
    kind: "contact",
    createPayload: { name: "Alice Contact", headline: "Systems" },
    updatePayload: { headline: "Updated" },
  },
  {
    worldId: "rss-reader",
    kind: "feed",
    createPayload: { title: "Alice Feed", "feed-url": "https://alice.example.org/feed.xml", category: "tech", subscribed: true },
    updatePayload: { title: "Updated Feed" },
  },
  {
    worldId: "chirper",
    kind: "chirp",
    createPayload: { title: "Alice Chirp", slug: "alice-chirp-js-gap06", message: "Hello", "posted-on": "2026-12-07" },
    updatePayload: { title: "Moderated Chirp" },
  },
  {
    worldId: "chirper",
    kind: "author",
    createPayload: { name: "Alice Author", email: "alice@example.org", handle: "alice_js" },
    updatePayload: { handle: "alice_mod" },
  },
]) {
  const w0 = lsl.initWorld(tc.worldId);
  const wA = lsl.setSessionContext(w0, "user-a", "alice", true, "user", true);
  const created = lsl.runAction(wA, "create", tc.kind, null, tc.createPayload);
  assert.equal(created.ok, true, `${tc.worldId} ${tc.kind} create by userA failed: ${JSON.stringify(created.messages)}`);
  assert.equal(created.status, 201);
  const cDiff = created.diffs.find((d) => d.type === "create");
  assert.ok(cDiff && cDiff.id);

  const wB = lsl.setSessionContext(created.state, "user-b", "bob", true, "user", true);
  const bUpd = lsl.runAction(wB, "update", cDiff.id, null, tc.updatePayload);
  assert.equal(bUpd.ok, false);
  assert.equal(bUpd.status, 403, `${tc.worldId} ${tc.kind} userB update expected 403, got ${bUpd.status}`);
  const bDel = lsl.runAction(wB, "delete", cDiff.id, null, {});
  assert.equal(bDel.ok, false);
  assert.equal(bDel.status, 403, `${tc.worldId} ${tc.kind} userB delete expected 403, got ${bDel.status}`);

  const wAdmin = lsl.setSessionContext(created.state, "user-admin", "root", true, "admin", true);
  const admUpd = lsl.runAction(wAdmin, "update", cDiff.id, null, tc.updatePayload);
  assert.equal(admUpd.ok, true, `${tc.worldId} ${tc.kind} admin update failed: ${JSON.stringify(admUpd.messages)}`);
  assert.equal(admUpd.status, 200);
  const admDel = lsl.runAction(admUpd.state, "delete", cDiff.id, null, {});
  assert.equal(admDel.ok, true, `${tc.worldId} ${tc.kind} admin delete failed: ${JSON.stringify(admDel.messages)}`);
  assert.equal(admDel.status, 200);
}

// 13. C3-Core Splash compilation and null | { target, mode } JS contract
assert.equal(compiled.blueprint.splash, null, "Unset world splash must serialize to null in getBlueprint()");
for (const r of compiled.blueprint.routes) {
  assert.equal(r.splash, null, `Unset room splash on ${r.id} must serialize to null`);
}
assert.equal(scene0.splash, null, "Unset world splash must serialize to null in getScene()");
assert.equal(scene0.room.splash, null, "Unset room splash must serialize to null in getScene()");

const splashSrc = `#lang lsl
Title is "Splash Runtime Check".
Splash is "welcome-note" showing guest.
Lobby is a room at "/lobby".
Alley is a room at "/alley".
Alley is east of Lobby.
Welcome Note is a thing in Lobby.
Alley Cue is a thing in Alley.
The splash of Alley is Alley Cue showing always.
The player starts in Lobby.
`;
const splashComp = lsl.compileLsl(splashSrc);
assert.equal(splashComp.ok, true, "Splash compileLsl failed: " + JSON.stringify(splashComp.errors));
assert.deepEqual(splashComp.blueprint.splash, { target: "welcome-note", mode: "guest" });
const lobbyBp = splashComp.blueprint.routes.find((r) => r.id === "lobby");
const alleyBp = splashComp.blueprint.routes.find((r) => r.id === "alley");
assert.equal(lobbyBp.splash, null);
assert.deepEqual(alleyBp.splash, { target: "alley-cue", mode: "always" });

const spState = lsl.initCustomWorld(splashSrc, "splash-rt");
const spBp = lsl.getBlueprint(spState);
assert.deepEqual(spBp.splash, { target: "welcome-note", mode: "guest" });
assert.equal(spBp.routes.find((r) => r.id === "lobby").splash, null);
assert.deepEqual(spBp.routes.find((r) => r.id === "alley").splash, { target: "alley-cue", mode: "always" });

const spScene0 = lsl.getScene(spState);
assert.deepEqual(spScene0.splash, { target: "welcome-note", mode: "guest" });
assert.equal(spScene0.room.splash, null);

const spMove = lsl.runCommand(spState, "east");
assert.equal(spMove.ok, true);
assert.deepEqual(spMove.scene.splash, { target: "welcome-note", mode: "guest" });
assert.deepEqual(spMove.scene.room.splash, { target: "alley-cue", mode: "always" });
const spScene1 = lsl.getScene(spMove.state);
assert.deepEqual(spScene1.splash, { target: "welcome-note", mode: "guest" });
assert.deepEqual(spScene1.room.splash, { target: "alley-cue", mode: "always" });

// 14. M1 Packs & Declarative Templates live in / Template pack is JS parity
const nsfwBp = lsl.getBlueprint("nsfw-catalog");
assert.equal(nsfwBp.templatePack, "shop");
assert.equal(nsfwBp.templatesDir, "");

const customTplSrc = `#lang lsl
Title is "Custom Tpl JS".
Deploy as web only.
Templates live in "./templates".
Template pack is "shop".
Template is "custom-home.html".
Home is a room at "/".
`;
const customTplComp = lsl.compileLsl(customTplSrc);
assert.equal(customTplComp.ok, true, "Custom template directive compileLsl failed: " + JSON.stringify(customTplComp.errors));
assert.equal(customTplComp.blueprint.templatesDir, "./templates");
assert.equal(customTplComp.blueprint.templatePack, "shop");
assert.equal(customTplComp.blueprint.template, "custom-home.html");

const messyTplFmt = 'templates   live   in   "./templates" .\ntemplate   pack   is   "shop" .\nTitle is "Fmt".\nHome is a room.\n';
const tplFmt1 = lsl.formatLsl(messyTplFmt);
assert.equal(tplFmt1.ok, true, "Template directive formatLsl failed: " + JSON.stringify(tplFmt1));
assert.ok(tplFmt1.text.includes('Templates live in "./templates".'));
assert.ok(tplFmt1.text.includes('Template pack is "shop".'));
assert.equal(lsl.formatLsl(tplFmt1.text).text, tplFmt1.text);

const shopHtml = lsl.renderShopTalPage("catalog", {
  site: { brandTitle: "NextStar JS" },
  page: { title: "Catalog", currentPath: "./index.html", hasProducts: false },
});
assert.ok(shopHtml.includes("NextStar JS"));
assert.ok(shopHtml.includes(".wfw-shell"));
assert.equal(/<script\b/i.test(shopHtml), false);

console.log("RacketScript JS runtime parity suite passed.");
EOS
  )

(define (compute-racket-rolls lsl-src count)
  (define cr (compile-lsl-source lsl-src))
  (check-true (lsl-compile-result-ok? cr)
              (format "Compile errors: ~a" (lsl-compile-result-errors cr)))
  (let loop ([st (make-initial-state (lsl-compile-result-spec cr))]
             [i 0]
             [acc '()])
    (if (= i count)
        (reverse acc)
        (let ([res (execute-action st (action 'use 'die #f (hasheq)))])
          (loop (action-result-state res)
                (+ i 1)
                (cons (world-flag (action-result-state res) 'hazard) acc))))))

(define (run-node-suite! node-exe js-entry-file)
  (define expected-rolls (compute-racket-rolls runtime-test-lsl 5))
  (define expected-json
    (string-append "["
                   (string-join (map number->string expected-rolls) ",")
                   "]"))
  (define messy-fmt-src
    (string-append
     "#lang   lsl\r\n"
     "title   is   \"Parity Format\"  .   # inline\r\n"
     "# Section\r\n"
     "lobby  is  a  room  at  \"/lobby\" .\n"
     "the player starts in lobby .\n"
     "instead of using x: say \"1\" and say \"2\" and say \"3\" .\n"))
  (define rkt-fmt-res (format-lsl-source messy-fmt-src))
  (check-true (lsl-format-result-ok? rkt-fmt-res))
  (define expected-fmt-text (lsl-format-result-text rkt-fmt-res))
  (define tmp-dir (make-temporary-file "lsl-js-rt-~a" 'directory))
  (dynamic-wind
    void
    (lambda ()
      (define script-path (build-path tmp-dir "probe.mjs"))
      (call-with-output-file script-path
        (lambda (out) (display node-probe-mjs out))
        #:exists 'replace)
      (define out-port (open-output-string))
      (define err-port (open-output-string))
      (define ok?
        (parameterize ([current-output-port out-port]
                       [current-error-port err-port])
          (system* node-exe
                   (path->string script-path)
                   (path->string js-entry-file)
                   expected-json
                   runtime-test-lsl
                   expected-fmt-text)))
      (check-true ok?
                  (format "Node runtime probe failed for ~a:\nstdout:\n~a\nstderr:\n~a"
                          js-entry-file
                          (get-output-string out-port)
                          (get-output-string err-port))))
    (lambda ()
      (when (directory-exists? tmp-dir)
        (delete-directory/files tmp-dir)))))

(test-case "RacketScript JS runtime executes roll, teleport, Inform 7 parser, and game helpers cleanly"
  (define node-exe (find-node-exe))
  (cond
    [(file-exists? dist-entry-path)
     (check-not-false node-exe "dist/js-entry.js exists, so node must be available")
     (run-node-suite! node-exe dist-entry-path)]
    [(and node-exe (find-racks-exe))
     ;; Fallback when running `raco test` prior to `build-browser` (e.g. CI pre-build step)
     (define racks-exe (find-racks-exe))
     (define tmp-dir (make-temporary-file "lsl-racks-rt-~a" 'directory))
     (dynamic-wind
       void
       (lambda ()
         (define out-port (open-output-string))
         (define err-port (open-output-string))
         (define ok?
           (parameterize ([current-output-port out-port]
                          [current-error-port err-port])
             (system* racks-exe "-t" "plain" "-n" "-d" (path->string tmp-dir) (path->string entry-rkt-path))))
         (check-true ok?
                     (format "racks failed for entry.rkt:\nstdout:\n~a\nstderr:\n~a"
                             (get-output-string out-port)
                             (get-output-string err-port)))
         (define modules-dir (build-path tmp-dir "modules"))
         (define compiled-entry
           (and (directory-exists? modules-dir)
                (for/first ([p (in-directory modules-dir)]
                            #:when (and (file-exists? p)
                                        (let ([fn (file-name-from-path p)])
                                          (and fn (equal? (path->string fn) "entry.rkt.js")))))
                  p)))
         (check-not-false compiled-entry
                          (format "Could not locate entry.rkt.js under ~a" modules-dir))
         (run-node-suite! node-exe compiled-entry))
       (lambda ()
         (when (directory-exists? tmp-dir)
           (delete-directory/files tmp-dir))))]
    [else
     ;; Only reachable in environments without both dist/js-entry.js and node (e.g. CI before setup-node)
     (void)]))

(test-case "Compiled dist/js/modules/*.js has zero missing M<n>.* kernel imports"
  (when (directory-exists? dist-modules-dir)
    (define js-files
      (for/list ([p (in-directory dist-modules-dir)]
                 #:when (and (file-exists? p)
                             (string-suffix? (path->string p) ".js")))
        p))
    (check-true (> (length js-files) 0))
    (for ([jf (in-list js-files)])
      (define content (file->string jf))
      (define imports (hasheq))
      (for ([m (in-list (regexp-match* #px"import\\s+\\*\\s+as\\s+(M\\d+)\\s+from\\s+\"([^\"]+)\""
                                       content
                                       #:match-select values))])
        (define alias (string->symbol (cadr m)))
        (define rel (caddr m))
        (define target-path (simplify-path (build-path (path-only jf) rel)))
        (check-true (file-exists? target-path)
                    (format "Missing imported JS file ~a in ~a" target-path jf))
        (define target-src (file->string target-path))
        (set! imports (hash-set imports alias target-src)))
      (for ([ref (in-list (regexp-match* #px"\\b(M\\d+)\\.([A-Za-z0-9_$]+)"
                                         content
                                         #:match-select values))])
        (define alias (string->symbol (cadr ref)))
        (define prop (caddr ref))
        (define target-src (hash-ref imports alias #f))
        (when target-src
          (check-true (or (regexp-match? (pregexp (string-append "\\bexport\\s+(?:const|let|var|function|class)\\s+" (regexp-quote prop) "\\b")) target-src)
                          (regexp-match? (pregexp (string-append "\\bas\\s+" (regexp-quote prop) "\\b")) target-src)
                          (regexp-match? (pregexp (string-append "\\bexport\\s*\\{[^}]*\\b" (regexp-quote prop) "\\b")) target-src))
                      (format "Missing export ~a.~a referenced in ~a" alias prop jf)))))))
