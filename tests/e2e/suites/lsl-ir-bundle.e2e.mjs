import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import * as browser from "../lib/browser-harness.mjs";

const CUSTOM_PRESENTATION_LSL = `#lang lsl

Title is "Starlight Gazette".
Subtitle is "Independent hypertext wire and café ledger".
Intro is "Welcome to the Starlight Gazette newsroom.".
Default mode is "browse".
Default scope is "all".
Theme is "noir".
Map title is "Gazette Floorplan".
Soundtrack is "pina-colada-cove".
Status shows Article and Mug.

An Article is a kind of content.
An Article has a required text called title and a unique slug called slug and a markdown called body.

A Mug is a kind of thing.
A Mug has a text called roast.

Newsroom is a room at "/newsroom".
The description of Newsroom is "A bustling desk lit by green bankers lamps.".
The backdrop of Newsroom is "asset:newsroom-plate-01".
The soundtrack of Newsroom is "concorde-first-class".
The visual prompt of Newsroom is "16:9 noir newsroom with rain on tall windows".
The exit north of Newsroom is at 42, 18 size 16 by 28.

Darkroom is a room at "/darkroom".
Darkroom is north of Newsroom.
The description of Darkroom is "Amber safelights glow over fresh silver prints.".
The backdrop of Darkroom is "darkroom.svg".
The soundtrack of Darkroom is "mach2-midnight".
The visual prompt of Darkroom is "16:9 red amber darkroom with film strips".
The exit south of Darkroom is at 45, 80 size 14 by 16.

City Map is a map in Newsroom.
The description of City Map is "Annotated transit chart linking /newsroom and /darkroom.".
The hotspot of City Map is at 12, 48 size 14 by 14.
The visual prompt of City Map is "Folded ink city transit map on oak desk".

Press Token is a thing in Newsroom.
The description of Press Token is "A stamped copper press token.".
The hotspot of Press Token is at 74, 70 size 12 by 12.

Lead Story is an Article in Newsroom with title "Portable Gazette" and slug "portable-gazette" and body "# Gazette\\n\\nReporting from **Newsroom** with [[darkroom-notes|Darkroom Notes]].".
The description of Lead Story is "Front-page dispatch.".
The hotspot of Lead Story is at 24, 34 size 16 by 16.

Darkroom Notes is an Article in Darkroom with title "Darkroom Notes" and slug "darkroom-notes" and body "## Safelight\\n\\nDeveloping plates in [[portable-gazette|Portable Gazette]].".
The description of Darkroom Notes is "Notes on print development.".
The hotspot of Darkroom Notes is at 30, 40 size 16 by 16.

House Mug is a Mug in Newsroom with roast "French Roast".
The description of House Mug is "A chipped ceramic mug.".
The hotspot of House Mug is at 60, 56 size 10 by 12.

The player starts in Newsroom.
The player starts not authenticated.

Before creating an Article when the player is not authenticated: refuse 401 with "Copper press token required.".
Check entering Darkroom when the player is not authenticated: refuse 401 with "Darkroom requires press clearance.".
Instead of using Press Token: set authenticated to true and say "Press clearance verified.".
Carry out creating an Article: create an Article and say "Published new article.".
`;

const MINIMAL_WORLD_LSL = `#lang lsl

Title is "Minimal Desk".
Intro is "A tiny minimal desk.".

A Note is a kind of thing.
A Note has a text called label.

Desk is a room at "/desk".
The description of Desk is "A plain oak desk.".
The backdrop of Desk is "desk.svg".

Scratchpad is a Note in Desk with label "todo".
The description of Scratchpad is "A yellow notepad.".
The hotspot of Scratchpad is at 20, 40 size 12 by 12.

The player starts in Desk.
The player starts authenticated.
`;

const CONTENT_DEFAULT_SCOPE_LSL = `#lang lsl

Title is "Notebook Wiki".
Intro is "Wiki without explicit Default scope.".

A Page is a kind of content.
A Page has a text called title and a unique slug called slug and a markdown called body.

Study is a room at "/study".
The description of Study is "Quiet oak study.".
The backdrop of Study is "study.svg".

Index Page is a Page in Study with title "Home" and slug "home" and body "Hello world.".
The description of Index Page is "Main page.".
The hotspot of Index Page is at 30, 40 size 15 by 15.

The player starts in Study.
The player starts authenticated.
`;

const ORDER_WORLD_LSL = `#lang lsl

Title is "Midnight Diner".
Intro is "Order coffee and pie at the counter.".
Subtitle is "24-Hour Counter Service".
Theme is "noir".
Map title is "Diner Floorplan".
Status shows Dish and Patron.

A Dish is a kind of thing.
A Dish has a text called name and a number called price.

A Patron is a kind of person.
A Patron has a text called name.

Counter is a room at "/counter".
The description of Counter is "Chrome stools along a neon counter.".
The backdrop of Counter is "counter.svg".

Coffee is a Dish in Counter with name "Black Coffee" and price 3.
The description of Coffee is "Hot mug of diner roast.".
The hotspot of Coffee is at 50, 50 size 10 by 12.

Sam is a Patron in Counter with name "Sam".
The description of Sam is "Night-shift regular.".
The hotspot of Sam is at 25, 35 size 14 by 28.

Copper Key is a thing in Counter.
The description of Copper Key is "Counter register key.".
The hotspot of Copper Key is at 75, 70 size 10 by 10.

The player starts in Counter.
The player starts not authenticated.

Before ordering a Dish when the player is not authenticated: refuse 401 with "Unlock the counter register first.".
Instead of using Copper Key: set authenticated to true and say "Counter register unlocked.".
Carry out ordering a Dish: create a Dish and say "Served fresh dish.".
`;

const EXAMPLE_FILES = [
  "examples/leftys-crud-bar.lsl",
  "examples/blog-wiki.lsl",
  "examples/tiny-linkedin.lsl",
  "examples/oregon-trail.lsl",
  "examples/where-in-the-world-is-larry.lsl",
];

function resolveStaticBundleCompiler(mod) {
  const fn =
    mod.compileStaticBundle ||
    mod.buildStaticBundle ||
    mod.createStaticBundle ||
    mod.generateStaticBundle ||
    (typeof mod.default === "function" ? mod.default : null);
  return fn;
}

function normalizeStaticBundleFiles(rawOut) {
  const map = new Map();
  if (rawOut instanceof Map) {
    for (const [k, v] of rawOut.entries()) {
      map.set(String(k), v);
    }
    return map;
  }
  if (Array.isArray(rawOut)) {
    for (const entry of rawOut) {
      if (entry && typeof entry.path === "string") {
        map.set(entry.path, entry.content !== undefined ? entry.content : entry.bytes);
      }
    }
    return map;
  }
  if (rawOut && typeof rawOut === "object") {
    const filesObj = rawOut.files && typeof rawOut.files === "object" ? rawOut.files : rawOut;
    if (Array.isArray(filesObj)) {
      return normalizeStaticBundleFiles(filesObj);
    }
    if (filesObj instanceof Map) {
      return normalizeStaticBundleFiles(filesObj);
    }
    for (const [k, v] of Object.entries(filesObj)) {
      if (typeof k === "string" && (typeof v === "string" || v instanceof Uint8Array || ArrayBuffer.isView(v))) {
        map.set(k, v);
      }
    }
  }
  return map;
}

function asUtf8Text(content) {
  if (typeof content === "string") return content;
  if (content instanceof Uint8Array || ArrayBuffer.isView(content)) {
    return new TextDecoder().decode(content);
  }
  return String(content ?? "");
}

function makeSampleBundleInput() {
  return {
    worldId: "sample-gazette",
    title: "Sample Gazette",
    siteTitle: "Sample Gazette",
    subtitle: "Portable Hypertext Press",
    intro: "Welcome to Sample Gazette.",
    slug: "sample-gazette",
    lslSource: CUSTOM_PRESENTATION_LSL,
    includeWorkflows: false,
    includeCloudflareWorkflow: false,
    generatedAssets: [
      {
        id: "newsroom-plate-01",
        mimeType: "image/png",
        bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      },
    ],
    snapshot: {
      worldId: "sample-gazette",
      title: "Sample Gazette",
      currentRoom: "newsroom",
      things: [
        {
          id: "lead-story",
          kind: "article",
          name: "Lead Story",
          roomId: "newsroom",
          isContent: true,
          description: "Front-page dispatch.",
          properties: {
            title: "Portable Gazette",
            slug: "portable-gazette",
            body: "# Gazette\n\nRead [[darkroom-notes|Darkroom Notes]] and [[missing-page|Draft Link]].",
          },
        },
        {
          id: "darkroom-notes",
          kind: "article",
          name: "Darkroom Notes",
          roomId: "darkroom",
          isContent: true,
          description: "Notes on print development.",
          properties: {
            title: "Darkroom Notes",
            slug: "darkroom-notes",
            body: "## Safelight\n\nBack to [[portable-gazette|Portable Gazette]].",
          },
        },
      ],
      relations: {},
      flags: { authenticated: false },
    },
    scene: {
      title: "Sample Gazette",
      subtitle: "Portable Hypertext Press",
      intro: "Welcome to Sample Gazette.",
      room: {
        id: "newsroom",
        name: "Newsroom",
        route: "/newsroom",
        backdrop: "asset:newsroom-plate-01",
      },
      allThings: [
        {
          id: "lead-story",
          kind: "article",
          name: "Lead Story",
          roomId: "newsroom",
          isContent: true,
          description: "Front-page dispatch.",
          properties: {
            title: "Portable Gazette",
            slug: "portable-gazette",
            body: "# Gazette\n\nRead [[darkroom-notes|Darkroom Notes]] and [[missing-page|Draft Link]].",
          },
        },
        {
          id: "darkroom-notes",
          kind: "article",
          name: "Darkroom Notes",
          roomId: "darkroom",
          isContent: true,
          description: "Notes on print development.",
          properties: {
            title: "Darkroom Notes",
            slug: "darkroom-notes",
            body: "## Safelight\n\nBack to [[portable-gazette|Portable Gazette]].",
          },
        },
      ],
    },
  };
}

export function registerTests(suite) {
  // =========================================================================
  // FEATURE 1: World presentation & entry IR fields
  // =========================================================================

  suite.test({
    id: "F1-T1-01",
    feature: 1,
    tier: 1,
    title: "Subtitle declaration appears on getScene and getBlueprint",
    tags: ["ir", "presentation"],
    fn: async ({ assert, cli }) => {
      const comp = await cli.compileLslJs(CUSTOM_PRESENTATION_LSL);
      assert.assertCompileOk(comp, "F1-T1-01");
      assert.assert.equal(comp.blueprint.subtitle, "Independent hypertext wire and café ledger");
      const st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "gazette");
      const scene = await cli.getSceneJs(st);
      assert.assertPlainJs(scene, "scene");
      assert.assert.equal(scene.subtitle, "Independent hypertext wire and café ledger");
    },
  });

  suite.test({
    id: "F1-T1-02",
    feature: 1,
    tier: 1,
    title: "Default mode declaration ('browse' vs 'adventure') reflected in IR",
    tags: ["ir", "presentation"],
    fn: async ({ assert, cli }) => {
      const stBrowse = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "gazette");
      const scBrowse = await cli.getSceneJs(stBrowse);
      const bpBrowse = await cli.getBlueprintJs(stBrowse);
      assert.assert.equal(scBrowse.defaultMode, "browse");
      assert.assert.equal(bpBrowse.defaultMode, "browse");

      const advLsl = CUSTOM_PRESENTATION_LSL.replace('Default mode is "browse".', 'Default mode is "adventure".');
      const stAdv = await cli.initCustomWorldJs(advLsl, "gazette-adv");
      assert.assert.equal((await cli.getSceneJs(stAdv)).defaultMode, "adventure");
    },
  });

  suite.test({
    id: "F1-T1-03",
    feature: 1,
    tier: 1,
    title: "Default scope declaration ('all' vs 'room') reflected in IR",
    tags: ["ir", "presentation"],
    fn: async ({ assert, cli }) => {
      const stAll = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "gazette");
      assert.assert.equal((await cli.getSceneJs(stAll)).defaultScope, "all");
      assert.assert.equal((await cli.getBlueprintJs(stAll)).defaultScope, "all");

      const roomScopeLsl = CUSTOM_PRESENTATION_LSL.replace('Default scope is "all".', 'Default scope is "room".');
      const stRoom = await cli.initCustomWorldJs(roomScopeLsl, "gazette-room");
      assert.assert.equal((await cli.getSceneJs(stRoom)).defaultScope, "room");
    },
  });

  suite.test({
    id: "F1-T1-04",
    feature: 1,
    tier: 1,
    title: "Theme declaration ('noir', 'parchment', 'editorial') reflected in theme and mapTheme",
    tags: ["ir", "presentation"],
    fn: async ({ assert, cli }) => {
      for (const theme of ["noir", "parchment", "editorial"]) {
        const src = CUSTOM_PRESENTATION_LSL.replace('Theme is "noir".', `Theme is "${theme}".`);
        const st = await cli.initCustomWorldJs(src, `t-${theme}`);
        const scene = await cli.getSceneJs(st);
        const bp = await cli.getBlueprintJs(st);
        assert.assert.equal(bp.mapTheme?.theme || bp.theme, theme);
        assert.assert.equal(scene.mapTheme?.theme || scene.theme, theme);
      }
    },
  });

  suite.test({
    id: "F1-T1-05",
    feature: 1,
    tier: 1,
    title: "Map title, Soundtrack, and Status shows declarations reflected in IR",
    tags: ["ir", "presentation"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "gazette");
      const scene = await cli.getSceneJs(st);
      const bp = await cli.getBlueprintJs(st);
      assert.assert.equal(scene.mapTheme?.title, "Gazette Floorplan");
      assert.assert.equal(bp.mapTheme?.title, "Gazette Floorplan");
      assert.assert.equal(scene.soundtrack, "pina-colada-cove");
      assert.assert.equal(bp.soundtrack, "pina-colada-cove");
      assert.assertLedgerSummary(scene.ledgerSummary, [
        { kind: "article", count: 2 },
        { kind: "mug", count: 1 },
      ]);
    },
  });

  suite.test({
    id: "F1-T2-01",
    feature: 1,
    tier: 2,
    title: "Omitted presentation clauses yield universal defaults",
    tags: ["ir", "defaults"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(MINIMAL_WORLD_LSL, "minimal");
      const scene = await cli.getSceneJs(st);
      const bp = await cli.getBlueprintJs(st);
      assert.assert.equal(scene.defaultMode, "adventure");
      assert.assert.equal(scene.defaultScope, "room");
      assert.assert.equal(scene.mapTheme?.theme || scene.theme, "sci");
      assert.assert.equal(typeof scene.subtitle, "string");
      assert.assert.equal(bp.defaultMode, "adventure");
    },
  });

  suite.test({
    id: "F1-T2-02",
    feature: 1,
    tier: 2,
    title: "World with kind of content defaults Default scope to 'all' when omitted",
    tags: ["ir", "defaults"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(CONTENT_DEFAULT_SCOPE_LSL, "content-default");
      const scene = await cli.getSceneJs(st);
      const bp = await cli.getBlueprintJs(st);
      assert.assert.equal(scene.defaultScope, "all");
      assert.assert.equal(bp.defaultScope, "all");
    },
  });

  suite.test({
    id: "F1-T2-03",
    feature: 1,
    tier: 2,
    title: "Invalid Default mode, Default scope, and Theme fail compilation with line/column",
    tags: ["compiler", "validation"],
    fn: async ({ assert, cli }) => {
      const badMode = await cli.compileLslJs(
        CUSTOM_PRESENTATION_LSL.replace('Default mode is "browse".', 'Default mode is "bogus".'),
      );
      assert.assertCompileError(badMode, /Default mode must be one of/i);

      const badScope = await cli.compileLslJs(
        CUSTOM_PRESENTATION_LSL.replace('Default scope is "all".', 'Default scope is "planet".'),
      );
      assert.assertCompileError(badScope, /Default scope must be one of/i);

      const badTheme = await cli.compileLslJs(
        CUSTOM_PRESENTATION_LSL.replace('Theme is "noir".', 'Theme is "cyberpunk-bogus".'),
      );
      assert.assertCompileError(badTheme, /Theme must be one of/i);
    },
  });

  suite.test({
    id: "F1-T2-04",
    feature: 1,
    tier: 2,
    title: "Status shows referencing an undeclared kind fails compilation cleanly",
    tags: ["compiler", "validation"],
    fn: async ({ assert, cli }) => {
      const badStatus = await cli.compileLslJs(
        CUSTOM_PRESENTATION_LSL.replace("Status shows Article and Mug.", "Status shows Article and GhostKind."),
      );
      assert.assertCompileError(badStatus, /Unknown kind.*GhostKind/i);
    },
  });

  suite.test({
    id: "F1-T2-05",
    feature: 1,
    tier: 2,
    title: "Native Racket #lang lsl vs JS compileLsl parity on all 7 presentation fields",
    tags: ["parity", "racket"],
    fn: async ({ assert, cli }) => {
      const rkt = await cli.evalLslRacket(CUSTOM_PRESENTATION_LSL);
      assert.assert.equal(rkt.compileOk, true, `Racket compile errors: ${JSON.stringify(rkt.errors)}`);
      assert.assert.equal(rkt.reader?.ok, true, `Reader error: ${rkt.reader?.error}`);

      const jsState = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "parity");
      const jsScene = await cli.getSceneJs(jsState);

      assert.assert.equal(rkt.scene.subtitle, jsScene.subtitle);
      assert.assert.equal(rkt.scene.defaultMode, jsScene.defaultMode);
      assert.assert.equal(rkt.scene.defaultScope, jsScene.defaultScope);
      assert.assert.equal(rkt.scene.soundtrack, jsScene.soundtrack);
      assert.assert.deepEqual(rkt.scene.mapTheme, jsScene.mapTheme);
      assert.assert.deepEqual(rkt.scene.ledgerSummary, jsScene.ledgerSummary);
    },
  });

  // =========================================================================
  // FEATURE 2: Room soundtrack, visual prompt, asset:<id> & exit hotspots
  // =========================================================================

  suite.test({
    id: "F2-T1-01",
    feature: 2,
    tier: 1,
    title: "Room soundtrack declaration exposed on scene.room.soundtrack and blueprint.routes",
    tags: ["ir", "room"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "gazette");
      const scene = await cli.getSceneJs(st);
      const bp = await cli.getBlueprintJs(st);
      assert.assert.equal(scene.room.soundtrack, "concorde-first-class");
      const darkroom = bp.routes.find((r) => r.id === "darkroom");
      assert.assert.ok(darkroom, "Expected darkroom route in blueprint");
      assert.assert.equal(darkroom.soundtrack, "mach2-midnight");
    },
  });

  suite.test({
    id: "F2-T1-02",
    feature: 2,
    tier: 1,
    title: "Room visual prompt declaration exposed on scene.room.visualPrompt and blueprint.routes",
    tags: ["ir", "room"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "gazette");
      const scene = await cli.getSceneJs(st);
      const bp = await cli.getBlueprintJs(st);
      assert.assert.equal(scene.room.visualPrompt, "16:9 noir newsroom with rain on tall windows");
      const darkroom = bp.routes.find((r) => r.id === "darkroom");
      assert.assert.equal(darkroom?.visualPrompt, "16:9 red amber darkroom with film strips");
    },
  });

  suite.test({
    id: "F2-T1-03",
    feature: 2,
    tier: 1,
    title: "Room backdrop 'asset:<id>' preserved verbatim on scene.room.backdrop",
    tags: ["ir", "assets"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "gazette");
      const scene = await cli.getSceneJs(st);
      assert.assert.equal(scene.room.backdrop, "asset:newsroom-plate-01");
    },
  });

  suite.test({
    id: "F2-T1-04",
    feature: 2,
    tier: 1,
    title: "Exit hotspot declaration populates room.exitHotspots with valid bounds",
    tags: ["ir", "hotspots"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "gazette");
      const scene = await cli.getSceneJs(st);
      assert.assert.ok(scene.room.exitHotspots && typeof scene.room.exitHotspots === "object");
      assert.assertHotspotRect(scene.room.exitHotspots.north, "newsroom.exitHotspots.north");
      assert.assert.equal(scene.room.exitHotspots.north.x, 42);
      assert.assert.equal(scene.room.exitHotspots.north.y, 18);
      assert.assert.equal(scene.room.exitHotspots.north.w, 16);
      assert.assert.equal(scene.room.exitHotspots.north.h, 28);
    },
  });

  suite.test({
    id: "F2-T1-05",
    feature: 2,
    tier: 1,
    title: "Multiple rooms retain independent soundtracks, prompts, and exit hotspots across travel",
    tags: ["ir", "travel"],
    fn: async ({ assert, cli }) => {
      let st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "gazette");
      st = (await cli.runActionJs(st, "use", "press-token")).state;
      const moved = await cli.runActionJs(st, "go", "north");
      assert.assertEnvelope(moved, { ok: true, status: 200 });
      assert.assert.equal(moved.scene.room.id, "darkroom");
      assert.assert.equal(moved.scene.room.soundtrack, "mach2-midnight");
      assert.assert.equal(moved.scene.room.backdrop, "darkroom.svg");
      assert.assertHotspotRect(moved.scene.room.exitHotspots?.south, "darkroom.exitHotspots.south");
    },
  });

  suite.test({
    id: "F2-T2-01",
    feature: 2,
    tier: 2,
    title: "Exit hotspot 'north' does not collide with thing hotspot ID 'north'",
    tags: ["ir", "hotspots", "boundary"],
    fn: async ({ assert, cli }) => {
      const lsl = CUSTOM_PRESENTATION_LSL.replace(
        "House Mug is a Mug in Newsroom with roast \"French Roast\".\nThe description of House Mug is \"A chipped ceramic mug.\".\nThe hotspot of House Mug is at 60, 56 size 10 by 12.",
        "North is a Mug in Newsroom with roast \"Arctic Roast\".\nThe description of North is \"A mug named North.\".\nThe hotspot of North is at 60, 56 size 10 by 12.",
      );
      const st = await cli.initCustomWorldJs(lsl, "collision");
      const scene = await cli.getSceneJs(st);
      assert.assert.ok(scene.room.hotspots?.north, "Expected thing hotspot 'north'");
      assert.assert.equal(scene.room.hotspots.north.x, 60);
      assert.assert.ok(scene.room.exitHotspots?.north, "Expected exitHotspots.north");
      assert.assert.equal(scene.room.exitHotspots.north.x, 42);
    },
  });

  suite.test({
    id: "F2-T2-02",
    feature: 2,
    tier: 2,
    title: "Room omitting soundtrack inherits world Soundtrack while overridden room uses room soundtrack",
    tags: ["ir", "soundtrack"],
    fn: async ({ assert, cli }) => {
      const lsl = CUSTOM_PRESENTATION_LSL.replace('The soundtrack of Newsroom is "concorde-first-class".\n', "");
      const st = await cli.initCustomWorldJs(lsl, "fallback-sound");
      const scene = await cli.getSceneJs(st);
      assert.assert.equal(scene.soundtrack, "pina-colada-cove");
      assert.assert.ok(
        scene.room.soundtrack === null || scene.room.soundtrack === false || scene.room.soundtrack === "pina-colada-cove",
        `Expected null/false or fallback world soundtrack, got ${String(scene.room.soundtrack)}`,
      );
    },
  });

  suite.test({
    id: "F2-T2-03",
    feature: 2,
    tier: 2,
    title: "Unknown room or invalid exit hotspot bounds fail compilation with line/column",
    tags: ["compiler", "validation"],
    fn: async ({ assert, cli }) => {
      const badRoom = await cli.compileLslJs(
        CUSTOM_PRESENTATION_LSL.replace(
          "The exit north of Newsroom is at 42, 18 size 16 by 28.",
          "The exit north of PhantomRoom is at 42, 18 size 16 by 28.",
        ),
      );
      assert.assertCompileError(badRoom);

      const badBounds = await cli.compileLslJs(
        CUSTOM_PRESENTATION_LSL.replace(
          "The exit north of Newsroom is at 42, 18 size 16 by 28.",
          "The exit north of Newsroom is at 42, 18 size 0 by 28.",
        ),
      );
      assert.assertCompileError(badBounds);
    },
  });

  suite.test({
    id: "F2-T2-04",
    feature: 2,
    tier: 2,
    title: "Room omitting soundtrack, visual prompt, and exit hotspots exposes safe empty defaults",
    tags: ["ir", "defaults"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(MINIMAL_WORLD_LSL, "minimal-room");
      const scene = await cli.getSceneJs(st);
      assert.assert.ok(scene.room.exitHotspots && typeof scene.room.exitHotspots === "object");
      assert.assert.deepEqual(Object.keys(scene.room.exitHotspots), []);
      assert.assert.ok(scene.room.visualPrompt === null || scene.room.visualPrompt === false || scene.room.visualPrompt === "");
    },
  });

  suite.test({
    id: "F2-T2-05",
    feature: 2,
    tier: 2,
    title: "Native Racket vs JS getScene parity for room soundtrack, visualPrompt, backdrop, and exitHotspots",
    tags: ["parity", "racket"],
    fn: async ({ assert, cli }) => {
      const rkt = await cli.evalLslRacket(CUSTOM_PRESENTATION_LSL);
      assert.assert.equal(rkt.compileOk, true);
      const jsScene = await cli.getSceneJs(await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "p2"));
      assert.assert.equal(rkt.scene.room.soundtrack, jsScene.room.soundtrack);
      assert.assert.equal(rkt.scene.room.visualPrompt, jsScene.room.visualPrompt);
      assert.assert.equal(rkt.scene.room.backdrop, jsScene.room.backdrop);
      assert.assert.deepEqual(rkt.scene.room.exitHotspots, jsScene.room.exitHotspots);
    },
  });

  // =========================================================================
  // FEATURE 3: Thing visual-prompt & built-in map kind (isMap)
  // =========================================================================

  suite.test({
    id: "F3-T1-01",
    feature: 3,
    tier: 1,
    title: "Thing visual prompt reflected on thing.visualPrompt in scene",
    tags: ["ir", "thing"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "gazette");
      const scene = await cli.getSceneJs(st);
      const cityMap = scene.allThings.find((t) => t.id === "city-map");
      assert.assert.ok(cityMap, "Expected city-map thing");
      assert.assert.equal(cityMap.visualPrompt, "Folded ink city transit map on oak desk");
    },
  });

  suite.test({
    id: "F3-T1-02",
    feature: 3,
    tier: 1,
    title: "Built-in 'map' kind sets thing.isMap === true in scene",
    tags: ["ir", "map"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "gazette");
      const scene = await cli.getSceneJs(st);
      const cityMap = scene.things.find((t) => t.id === "city-map");
      assert.assert.ok(cityMap);
      assert.assert.equal(cityMap.kind, "map");
      assert.assert.equal(cityMap.isMap, true);
    },
  });

  suite.test({
    id: "F3-T1-03",
    feature: 3,
    tier: 1,
    title: "Subkind 'A Guidebook is a kind of map.' inherits isMap === true",
    tags: ["ir", "map", "inheritance"],
    fn: async ({ assert, cli }) => {
      const src = CUSTOM_PRESENTATION_LSL.replace(
        "City Map is a map in Newsroom.",
        "A Guidebook is a kind of map.\nCity Map is a Guidebook in Newsroom.",
      );
      const st = await cli.initCustomWorldJs(src, "guidebook");
      const scene = await cli.getSceneJs(st);
      const cityMap = scene.allThings.find((t) => t.id === "city-map");
      assert.assert.equal(cityMap?.kind, "guidebook");
      assert.assert.equal(cityMap?.isMap, true);
    },
  });

  suite.test({
    id: "F3-T1-04",
    feature: 3,
    tier: 1,
    title: "Non-map things (thing, person, content) report isMap === false",
    tags: ["ir", "map"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "gazette");
      const scene = await cli.getSceneJs(st);
      const token = scene.allThings.find((t) => t.id === "press-token");
      const story = scene.allThings.find((t) => t.id === "lead-story");
      const mug = scene.allThings.find((t) => t.id === "house-mug");
      assert.assert.equal(token?.isMap, false);
      assert.assert.equal(story?.isMap, false);
      assert.assert.equal(mug?.isMap, false);
    },
  });

  suite.test({
    id: "F3-T1-05",
    feature: 3,
    tier: 1,
    title: "Thing visualPrompt and isMap preserved across take and drop actions",
    tags: ["ir", "actions"],
    fn: async ({ assert, cli }) => {
      let st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "gazette");
      const taken = await cli.runActionJs(st, "take", "city-map");
      assert.assertEnvelope(taken, { ok: true, status: 200 });
      const invMap = taken.scene.inventory.find((t) => t.id === "city-map");
      assert.assert.equal(invMap?.isMap, true);
      assert.assert.equal(invMap?.visualPrompt, "Folded ink city transit map on oak desk");

      const dropped = await cli.runActionJs(taken.state, "drop", "city-map");
      assert.assertEnvelope(dropped, { ok: true, status: 200 });
      const roomMap = dropped.scene.things.find((t) => t.id === "city-map");
      assert.assert.equal(roomMap?.isMap, true);
      assert.assert.equal(roomMap?.visualPrompt, "Folded ink city transit map on oak desk");
    },
  });

  suite.test({
    id: "F3-T2-01",
    feature: 3,
    tier: 2,
    title: "Multi-level kind hierarchy (Atlas -> Guidebook -> map) resolves isMap === true",
    tags: ["ir", "map", "inheritance"],
    fn: async ({ assert, cli }) => {
      const src = CUSTOM_PRESENTATION_LSL.replace(
        "City Map is a map in Newsroom.",
        "A Guidebook is a kind of map.\nAn Atlas is a kind of Guidebook.\nCity Map is an Atlas in Newsroom.",
      );
      const st = await cli.initCustomWorldJs(src, "deep-map");
      const scene = await cli.getSceneJs(st);
      const cityMap = scene.allThings.find((t) => t.id === "city-map");
      assert.assert.equal(cityMap?.isMap, true);

      const rkt = await cli.evalLslRacket(src, {
        kindChecks: [{ kind: "atlas", ancestor: "map" }],
      });
      assert.assert.equal(rkt.compileOk, true);
      assert.assert.equal(rkt.kindChecks[0]?.isA, true);
    },
  });

  suite.test({
    id: "F3-T2-02",
    feature: 3,
    tier: 2,
    title: "Map kind and visualPrompt survive exportState -> JSON -> importState round-trip",
    tags: ["ir", "serialization"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "rt-map");
      const exported = JSON.parse(JSON.stringify(await cli.exportStateJs(st)));
      const restored = await cli.importStateJs(exported, "rt-map");
      const scene = await cli.getSceneJs(restored);
      const cityMap = scene.allThings.find((t) => t.id === "city-map");
      assert.assert.equal(cityMap?.isMap, true);
      assert.assert.equal(cityMap?.visualPrompt, "Folded ink city transit map on oak desk");
    },
  });

  suite.test({
    id: "F3-T2-03",
    feature: 3,
    tier: 2,
    title: "Built-in abstract 'map' kind is excluded from blueprint.createKinds",
    tags: ["ir", "blueprint"],
    fn: async ({ assert, cli }) => {
      const bp = await cli.getBlueprintJs(await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "bp-map"));
      assert.assert.ok(Array.isArray(bp.createKinds), "Expected blueprint.createKinds array");
      assert.assert.equal(
        bp.createKinds.some((k) => k.kind === "map"),
        false,
        "Built-in abstract 'map' kind should not appear in createKinds",
      );
    },
  });

  suite.test({
    id: "F3-T2-04",
    feature: 3,
    tier: 2,
    title: "Invalid visual prompt target or non-string value fails compilation with line/column",
    tags: ["compiler", "validation"],
    fn: async ({ assert, cli }) => {
      const unknownThing = await cli.compileLslJs(
        CUSTOM_PRESENTATION_LSL.replace(
          'The visual prompt of City Map is "Folded ink city transit map on oak desk".',
          'The visual prompt of Ghost Item is "Missing".',
        ),
      );
      assert.assertCompileError(unknownThing);

      const nonString = await cli.compileLslJs(
        CUSTOM_PRESENTATION_LSL.replace(
          'The visual prompt of City Map is "Folded ink city transit map on oak desk".',
          "The visual prompt of City Map is 42.",
        ),
      );
      assert.assertCompileError(nonString);
    },
  });

  suite.test({
    id: "F3-T2-05",
    feature: 3,
    tier: 2,
    title: "Native Racket world-kind-is-a? 'map matches JS isMap across all initial things",
    tags: ["parity", "racket"],
    fn: async ({ assert, cli }) => {
      const rkt = await cli.evalLslRacket(CUSTOM_PRESENTATION_LSL);
      assert.assert.equal(rkt.compileOk, true);
      const jsScene = await cli.getSceneJs(await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "p3"));
      for (const jt of jsScene.allThings) {
        const rt = rkt.specSummary.things.find((x) => x.id === jt.id);
        assert.assert.ok(rt, `Expected ${jt.id} in Racket summary`);
        assert.assert.equal(jt.isMap, rt.isMap);
      }
    },
  });

  // =========================================================================
  // FEATURE 4: Compile-time Include stdlib
  // =========================================================================

  suite.test({
    id: "F4-T1-01",
    feature: 4,
    tier: 1,
    title: "Include \"wiki\". compiles minimal world with wiki content kinds and rules",
    tags: ["compiler", "include"],
    fn: async ({ assert, cli }) => {
      const src = `#lang lsl

Title is "Included Wiki".
Intro is "Testing stdlib wiki include.".
Include "wiki".

Library is a room at "/library".
The description of Library is "Quiet reading room.".
The backdrop of Library is "library.svg".

The player starts in Library.
The player starts authenticated.
`;
      const comp = await cli.compileLslJs(src);
      assert.assertCompileOk(comp, "Include wiki");
      const kindNames = comp.blueprint.models.map((m) => m.name);
      assert.assert.ok(
        kindNames.some((k) => k === "wikipage" || k === "post" || k === "page"),
        `Expected wiki content kind from Include "wiki", got ${JSON.stringify(kindNames)}`,
      );
    },
  });

  suite.test({
    id: "F4-T1-02",
    feature: 4,
    tier: 1,
    title: "Include \"directory\". compiles minimal world with directory kinds and rules",
    tags: ["compiler", "include"],
    fn: async ({ assert, cli }) => {
      const src = `#lang lsl

Title is "Included Directory".
Intro is "Testing stdlib directory include.".
Include "directory".

Lobby is a room at "/lobby".
The description of Lobby is "Directory reception.".
The backdrop of Lobby is "lobby.svg".

The player starts in Lobby.
The player starts authenticated.
`;
      const comp = await cli.compileLslJs(src);
      assert.assertCompileOk(comp, "Include directory");
      const userKinds = comp.blueprint.models.filter(
        (m) => !["thing", "person", "scenery", "content", "map"].includes(m.name),
      );
      assert.assert.ok(userKinds.length >= 1, "Expected >= 1 directory kind from Include \"directory\"");
    },
  });

  suite.test({
    id: "F4-T1-03",
    feature: 4,
    tier: 1,
    title: "Include \"adventure\". compiles minimal world with adventure kinds/rules",
    tags: ["compiler", "include"],
    fn: async ({ assert, cli }) => {
      const src = `#lang lsl

Title is "Included Adventure".
Intro is "Testing stdlib adventure include.".
Include "adventure".

Camp is a room at "/camp".
The description of Camp is "Trailhead camp.".
The backdrop of Camp is "camp.svg".

The player starts in Camp.
The player starts authenticated.
`;
      const comp = await cli.compileLslJs(src);
      assert.assertCompileOk(comp, "Include adventure");
      const userKinds = comp.blueprint.models.filter(
        (m) => !["thing", "person", "scenery", "content", "map"].includes(m.name),
      );
      assert.assert.ok(
        comp.blueprint.models.length > 5 && userKinds.length >= 1,
        `Expected >= 1 adventure kind beyond the 5 base kinds, got ${JSON.stringify(comp.blueprint.models.map((m) => m.name))}`,
      );
      assert.assert.ok(
        comp.blueprint.rules.length >= 1,
        `Expected >= 1 rule from Include "adventure", got ${comp.blueprint.rules.length}`,
      );
    },
  });

  suite.test({
    id: "F4-T1-04",
    feature: 4,
    tier: 1,
    title: "Kinds imported via Include \"wiki\". can be created via runAction",
    tags: ["compiler", "include", "actions"],
    fn: async ({ assert, cli }) => {
      const src = `#lang lsl

Title is "Included Wiki Create".
Intro is "Create records from included wiki kind.".
Include "wiki".

Study is a room at "/study".
The description of Study is "Reading study.".
The backdrop of Study is "study.svg".

The player starts in Study.
The player starts authenticated.
`;
      const st = await cli.initCustomWorldJs(src, "inc-wiki-create");
      const bp = await cli.getBlueprintJs(st);
      assert.assert.ok(Array.isArray(bp.createKinds) && bp.createKinds.length >= 1);
      const firstKind = bp.createKinds[0];
      const res = await cli.runActionJs(st, firstKind.primaryVerb || "create", firstKind.kind, null, {
        title: "Included Page",
        slug: "included-page",
        body: "Written using included kind.",
      });
      assert.assertEnvelope(res, { ok: true });
      assert.assert.ok([200, 201].includes(res.status));
    },
  });

  suite.test({
    id: "F4-T1-05",
    feature: 4,
    tier: 1,
    title: "Multiple Include directives compose cleanly without duplicate-kind collision",
    tags: ["compiler", "include"],
    fn: async ({ assert, cli }) => {
      const src = `#lang lsl

Title is "Composed World".
Intro is "Composing wiki and adventure stdlib.".
Include "wiki".
Include "adventure".

Hall is a room at "/hall".
The description of Hall is "Main hall.".
The backdrop of Hall is "hall.svg".

The player starts in Hall.
The player starts authenticated.
`;
      const comp = await cli.compileLslJs(src);
      assert.assertCompileOk(comp, "Multiple Includes");
      const names = comp.blueprint.models.map((m) => m.name);
      assert.assert.equal(new Set(names).size, names.length, "Expected no duplicate kind names");
    },
  });

  suite.test({
    id: "F4-T2-01",
    feature: 4,
    tier: 2,
    title: "Unknown Include pack fails compilation cleanly with line/column error",
    tags: ["compiler", "include", "error"],
    fn: async ({ assert, cli }) => {
      const bad = await cli.compileLslJs(`#lang lsl

Title is "Bad Include".
Intro is "Should fail.".
Include "unknown-pack".

RoomA is a room at "/a".
The description of RoomA is "Room A.".
The backdrop of RoomA is "a.svg".
The player starts in RoomA.
`);
      assert.assertCompileError(bad, /Unknown Include library/i);
    },
  });

  suite.test({
    id: "F4-T2-02",
    feature: 4,
    tier: 2,
    title: "Path traversal Include fails compilation without accessing filesystem",
    tags: ["compiler", "include", "security"],
    fn: async ({ assert, cli }) => {
      const bad = await cli.compileLslJs(`#lang lsl

Title is "Traversal Include".
Intro is "Should fail.".
Include "../examples/blog-wiki.lsl".

RoomA is a room at "/a".
The description of RoomA is "Room A.".
The backdrop of RoomA is "a.svg".
The player starts in RoomA.
`);
      assert.assertCompileError(bad, /Unknown Include library/i);
    },
  });

  suite.test({
    id: "F4-T2-03",
    feature: 4,
    tier: 2,
    title: "Author-declared kind extends or coexists deterministically with Include \"wiki\".",
    tags: ["compiler", "include"],
    fn: async ({ assert, cli }) => {
      const src = `#lang lsl

Title is "Extended Wiki".
Intro is "Author kind plus Include wiki.".
Include "wiki".

A Footnote is a kind of content.
A Footnote has a text called title and a text called body.

Archive is a room at "/archive".
The description of Archive is "Archive room.".
The backdrop of Archive is "archive.svg".

The player starts in Archive.
The player starts authenticated.
`;
      const comp = await cli.compileLslJs(src);
      assert.assertCompileOk(comp);
      assert.assert.ok(comp.blueprint.models.some((m) => m.name === "footnote"));
    },
  });

  suite.test({
    id: "F4-T2-04",
    feature: 4,
    tier: 2,
    title: "Include \"wiki\". compiles identically in native #lang lsl, JS compileLsl, and racks",
    tags: ["parity", "racket", "racks"],
    fn: async ({ assert, cli }) => {
      const src = `#lang lsl

Title is "Cross-Runtime Include".
Intro is "Works on Racket, JS, and racks.".
Include "wiki".

Desk is a room at "/desk".
The description of Desk is "A desk.".
The backdrop of Desk is "desk.svg".
The player starts in Desk.
`;
      const rkt = await cli.evalLslRacket(src);
      assert.assert.equal(rkt.compileOk, true);
      assert.assert.equal(rkt.reader?.ok, true);
      const js = await cli.compileLslJs(src);
      assert.assertCompileOk(js);
      const racks = await cli.compileLslRacketScript(src);
      assert.assert.equal(racks.ok, true, `racks failed: ${racks.stderr}`);
    },
  });

  suite.test({
    id: "F4-T2-05",
    feature: 4,
    tier: 2,
    title: "Include \"directory\". works combined with Default scope and custom room",
    tags: ["compiler", "include"],
    fn: async ({ assert, cli }) => {
      const src = `#lang lsl

Title is "Directory With Scope".
Intro is "Directory include with scope.".
Default scope is "all".
Include "directory".

Hub is a room at "/hub".
The description of Hub is "Central hub.".
The backdrop of Hub is "hub.svg".
The player starts in Hub.
`;
      const st = await cli.initCustomWorldJs(src, "inc-dir-scope");
      const scene = await cli.getSceneJs(st);
      const bp = await cli.getBlueprintJs(st);
      assert.assert.equal(scene.defaultScope, "all");
      const userKinds = bp.models.filter(
        (m) => !["thing", "person", "scenery", "content", "map"].includes(m.name),
      );
      assert.assert.ok(
        bp.models.length > 5 && userKinds.length >= 1,
        `Expected >= 1 directory kind beyond 5 base kinds, got ${JSON.stringify(bp.models.map((m) => m.name))}`,
      );
    },
  });

  // =========================================================================
  // FEATURE 5: Portable markdown->excerpt & markdown->toc
  // =========================================================================

  suite.test({
    id: "F5-T1-01",
    feature: 5,
    tier: 1,
    title: "markdownExcerpt strips headings, bold, italic, inline code, and blockquotes",
    tags: ["markdown", "format"],
    fn: async ({ assert, cli }) => {
      const md = "# Title\n\n> Quote here\n\nText with **bold**, *italic*, and `code`.";
      const out = await cli.markdownExcerptJs(md, 200);
      assert.assert.equal(typeof out, "string");
      assert.assert.equal(out.includes("#"), false);
      assert.assert.equal(out.includes("**"), false);
      assert.assert.equal(out.includes("`"), false);
      assert.assert.equal(out.includes(">"), false);
      assert.assert.ok(out.includes("bold"));
      assert.assert.ok(out.includes("italic"));
      assert.assert.ok(out.includes("code"));
    },
  });

  suite.test({
    id: "F5-T1-02",
    feature: 5,
    tier: 1,
    title: "markdownExcerpt converts markdown links and [[wikilinks]] to readable text",
    tags: ["markdown", "format"],
    fn: async ({ assert, cli }) => {
      const md = "See [Guide](https://example.com) and [[rulebook-lifecycle|Rulebook Ref]] or [[Routing]].";
      const out = await cli.markdownExcerptJs(md, 200);
      assert.assert.equal(out.includes("[["), false);
      assert.assert.equal(out.includes("]]"), false);
      assert.assert.equal(out.includes("https://example.com"), false);
      assert.assert.ok(out.includes("Guide"));
      assert.assert.ok(out.includes("Rulebook Ref"));
      assert.assert.ok(out.includes("Routing"));
    },
  });

  suite.test({
    id: "F5-T1-03",
    feature: 5,
    tier: 1,
    title: "markdownExcerpt respects maxLen boundary cleanly",
    tags: ["markdown", "boundary"],
    fn: async ({ assert, cli }) => {
      const md = "Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu.";
      const out = await cli.markdownExcerptJs(md, 25);
      assert.assert.ok(out.length <= 28, `Expected excerpt length near maxLen 25, got ${out.length}: '${out}'`);
      assert.assert.ok(out.length > 0);
    },
  });

  suite.test({
    id: "F5-T1-04",
    feature: 5,
    tier: 1,
    title: "markdownToc extracts H1/H2/H3 headings with level, text, and anchor id",
    tags: ["markdown", "toc"],
    fn: async ({ assert, cli }) => {
      const md = "# Main Heading\n\nIntro.\n\n## Five Phases\n\n### Edge Details\n";
      const toc = await cli.markdownTocJs(md);
      const entries = assert.assertTocEntries(toc);
      assert.assert.equal(entries.length, 3);
      assert.assert.equal(entries[0].level, 1);
      assert.assert.equal(entries[0].text, "Main Heading");
      assert.assert.equal(entries[1].level, 2);
      assert.assert.equal(entries[1].text, "Five Phases");
      assert.assert.equal(entries[2].level, 3);
      assert.assert.equal(entries[2].text, "Edge Details");
    },
  });

  suite.test({
    id: "F5-T1-05",
    feature: 5,
    tier: 1,
    title: "Native Racket markdown->excerpt and markdown->toc return expected outputs",
    tags: ["markdown", "racket"],
    fn: async ({ assert, cli }) => {
      const md = "# Intro\n\nHello **LSL** via [[docs|Docs Page]].\n\n## Details\n\nMore text.";
      const rkt = await cli.evalLslRacket(MINIMAL_WORLD_LSL, {
        useLangReader: false,
        markdown: { text: md, maxLen: 120 },
      });
      assert.assert.equal(rkt.markdown?.hasMarkdownExcerpt, true, "markdown->excerpt not exported in core/format.rkt");
      assert.assert.equal(rkt.markdown?.hasMarkdownToc, true, "markdown->toc not exported in core/format.rkt");
      assert.assert.ok(rkt.markdown.excerpt.includes("Hello LSL via Docs Page"));
      assert.assertTocEntries(rkt.markdown.toc);
      assert.assert.equal(rkt.markdown.toc.length, 2);
    },
  });

  suite.test({
    id: "F5-T2-01",
    feature: 5,
    tier: 2,
    title: "markdownExcerpt and markdownToc handle empty, whitespace, and null inputs safely",
    tags: ["markdown", "boundary"],
    fn: async ({ assert, cli }) => {
      for (const input of ["", "   \n\t  ", null, undefined]) {
        const ex = await cli.markdownExcerptJs(input, 80);
        const toc = await cli.markdownTocJs(input);
        assert.assert.equal(ex, "");
        assert.assert.deepEqual(toc, []);
      }
    },
  });

  suite.test({
    id: "F5-T2-02",
    feature: 5,
    tier: 2,
    title: "Headings inside fenced code blocks are ignored by markdownToc",
    tags: ["markdown", "boundary"],
    fn: async ({ assert, cli }) => {
      const md = [
        "# Real Heading",
        "",
        "```bash",
        "# Comment not heading",
        "## Also comment",
        "```",
        "",
        "## Second Real Heading",
      ].join("\n");
      const entries = assert.assertTocEntries(await cli.markdownTocJs(md));
      assert.assert.equal(entries.length, 2);
      assert.assert.equal(entries[0].text, "Real Heading");
      assert.assert.equal(entries[1].text, "Second Real Heading");
    },
  });

  suite.test({
    id: "F5-T2-03",
    feature: 5,
    tier: 2,
    title: "Duplicate headings produce deterministic unique anchor IDs in markdownToc",
    tags: ["markdown", "boundary"],
    fn: async ({ assert, cli }) => {
      const md = "## Overview\n\nFirst.\n\n## Overview\n\nSecond.";
      const entries = assert.assertTocEntries(await cli.markdownTocJs(md));
      assert.assert.equal(entries.length, 2);
      assert.assert.notEqual(entries[0].id, entries[1].id, "Duplicate headings must get unique anchor IDs");
    },
  });

  suite.test({
    id: "F5-T2-04",
    feature: 5,
    tier: 2,
    title: "XSS payloads in markdown do not break or pass raw script tags in excerpt/TOC",
    tags: ["markdown", "security"],
    fn: async ({ assert, cli }) => {
      const md = "# <script>alert(1)</script> Safe\n\nClick [xss](javascript:alert(1)).";
      const ex = await cli.markdownExcerptJs(md, 160);
      assert.assert.equal(ex.includes("javascript:alert"), false);
      const toc = assert.assertTocEntries(await cli.markdownTocJs(md));
      assert.assert.equal(toc.length, 1);
      assert.assert.equal(/[<>]/.test(toc[0].id), false);
    },
  });

  suite.test({
    id: "F5-T2-05",
    feature: 5,
    tier: 2,
    title: "Exact parity between native Racket and JS markdownExcerpt / markdownToc",
    tags: ["markdown", "parity"],
    fn: async ({ assert, cli }) => {
      const md = "# Alpha Section\n\nRead **portable** [[beta|Beta Guide]].\n\n## Beta Guide\n\n`code` notes.";
      const rkt = await cli.evalLslRacket(MINIMAL_WORLD_LSL, {
        useLangReader: false,
        markdown: { text: md, maxLen: 90 },
      });
      assert.assert.equal(rkt.markdown?.hasMarkdownExcerpt, true);
      assert.assert.equal(rkt.markdown?.hasMarkdownToc, true);
      const jsEx = await cli.markdownExcerptJs(md, 90);
      const jsToc = assert.assertTocEntries(await cli.markdownTocJs(md));
      const rktToc = assert.assertTocEntries(rkt.markdown.toc);
      assert.assert.equal(jsEx, rkt.markdown.excerpt);
      assert.assert.deepEqual(jsToc, rktToc);
    },
  });

  // =========================================================================
  // FEATURE 6: Universal search verb & structured results
  // =========================================================================

  suite.test({
    id: "F6-T1-01",
    feature: 6,
    tier: 1,
    title: "getVocabulary includes 'search' in a minimal world with zero search rules",
    tags: ["search", "vocabulary"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(MINIMAL_WORLD_LSL, "min-search");
      const vocab = await cli.getVocabularyJs(st);
      assert.assert.ok(vocab.verbs.includes("search"), `Expected 'search' in ${JSON.stringify(vocab.verbs)}`);
    },
  });

  suite.test({
    id: "F6-T1-02",
    feature: 6,
    tier: 1,
    title: "runAction(s, 'search', query) returns status 200 and non-empty results array",
    tags: ["search", "actions"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "search-world");
      const res = await cli.runActionJs(st, "search", "Portable");
      assert.assertEnvelope(res, { ok: true, status: 200 });
      assert.assert.ok(Array.isArray(res.results) && res.results.length >= 1, "Expected structured results array");
    },
  });

  suite.test({
    id: "F6-T1-03",
    feature: 6,
    tier: 1,
    title: "Each hit in action.results conforms to { id, kind, title, slug, roomId, snippet, isContent }",
    tags: ["search", "schema"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "search-shape");
      const res = await cli.runActionJs(st, "search", "Gazette");
      assert.assertEnvelope(res, { ok: true, status: 200 });
      assert.assert.ok(Array.isArray(res.results) && res.results.length >= 1);
      res.results.forEach((hit, idx) => assert.assertSearchResultShape(hit, idx));
    },
  });

  suite.test({
    id: "F6-T1-04",
    feature: 6,
    tier: 1,
    title: "runCommand(s, 'search <term>') returns structured results alongside narrative messages",
    tags: ["search", "parser"],
    fn: async ({ assert, cli }) => {
      let st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "search-cmd");
      st = (await cli.runActionJs(st, "use", "press-token")).state;
      const res = await cli.runCommandJs(st, "search Safelight");
      assert.assertEnvelope(res, { ok: true, status: 200 });
      assert.assert.ok(Array.isArray(res.results) && res.results.some((h) => h.id === "darkroom-notes"));
      assert.assert.ok(res.messages.length >= 1);
    },
  });

  suite.test({
    id: "F6-T1-05",
    feature: 6,
    tier: 1,
    title: "runAction(s, 'search', query, null, { kind }) filters structured results by kind",
    tags: ["search", "filter"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "search-kind");
      const res = await cli.runActionJs(st, "search", "mug", null, { kind: "mug" });
      assert.assertEnvelope(res, { ok: true, status: 200 });
      assert.assert.ok(Array.isArray(res.results) && res.results.length === 1);
      assert.assert.equal(res.results[0].kind, "mug");
      assert.assert.equal(res.results[0].id, "house-mug");
    },
  });

  suite.test({
    id: "F6-T2-01",
    feature: 6,
    tier: 2,
    title: "Empty or whitespace-only search returns ok: false, status: 400",
    tags: ["search", "boundary"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "search-empty");
      const res = await cli.runActionJs(st, "search", "   ");
      assert.assertEnvelope(res, { ok: false, status: 400 });
    },
  });

  suite.test({
    id: "F6-T2-02",
    feature: 6,
    tier: 2,
    title: "Non-matching query returns ok: true, status: 200 with empty results: []",
    tags: ["search", "boundary"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "search-miss");
      const res = await cli.runActionJs(st, "search", "zzznosuchtokenzzz");
      assert.assertEnvelope(res, { ok: true, status: 200 });
      assert.assert.deepEqual(res.results, []);
    },
  });

  suite.test({
    id: "F6-T2-03",
    feature: 6,
    tier: 2,
    title: "Inventory item search hit reports roomId: null while room item reports roomId",
    tags: ["search", "inventory"],
    fn: async ({ assert, cli }) => {
      let st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "search-inv");
      const roomRes = await cli.runActionJs(st, "search", "City Map");
      const roomHit = roomRes.results?.find((h) => h.id === "city-map");
      assert.assert.equal(roomHit?.roomId, "newsroom");

      st = (await cli.runActionJs(st, "take", "city-map")).state;
      const invRes = await cli.runActionJs(st, "search", "City Map");
      const invHit = invRes.results?.find((h) => h.id === "city-map");
      assert.assert.equal(invHit?.roomId, null);
    },
  });

  suite.test({
    id: "F6-T2-04",
    feature: 6,
    tier: 2,
    title: "Content hit sets isContent: true and populated slug; non-content sets isContent: false",
    tags: ["search", "content"],
    fn: async ({ assert, cli }) => {
      let st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "search-content");
      st = (await cli.runActionJs(st, "use", "press-token")).state;
      const articleRes = await cli.runActionJs(st, "search", "Safelight");
      const articleHit = articleRes.results?.find((h) => h.id === "darkroom-notes");
      assert.assert.equal(articleHit?.isContent, true);
      assert.assert.equal(articleHit?.slug, "darkroom-notes");

      const mugRes = await cli.runActionJs(st, "search", "French Roast");
      const mugHit = mugRes.results?.find((h) => h.id === "house-mug");
      assert.assert.equal(mugHit?.isContent, false);
    },
  });

  suite.test({
    id: "F6-T2-05",
    feature: 6,
    tier: 2,
    title: "Native Racket execute-action search matches JS structured results",
    tags: ["search", "parity", "racket"],
    fn: async ({ assert, cli }) => {
      const rkt = await cli.evalLslRacket(CUSTOM_PRESENTATION_LSL, {
        actions: [{ verb: "search", direct: "Portable" }],
      });
      const js = await cli.runActionJs(
        await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "p6"),
        "search",
        "Portable",
      );
      assert.assert.ok(Array.isArray(rkt.actions[0]?.results), "Expected Racket action results array");
      assert.assert.equal(rkt.actions[0].results.length, js.results.length);
      assert.assert.equal(rkt.actions[0].results[0].id, js.results[0].id);
      assert.assert.equal(rkt.actions[0].results[0].slug, js.results[0].slug);
    },
  });

  suite.test({
    id: "F6-T2-06",
    feature: 6,
    tier: 2,
    title: "Search snippets strip markdown sigils on blog-wiki 'packaging' and body hits past char 200 (Racket & JS parity)",
    tags: ["search", "markdown", "parity", "racket"],
    fn: async ({ assert, cli }) => {
      const blogSrc = cli.readRepoFile("examples/blog-wiki.lsl");
      let jsBlog = await cli.initCustomWorldJs(blogSrc, "blog-snip");
      jsBlog = (await cli.runActionJs(jsBlog, "use", "author-badge")).state;
      const jsBlogRes = await cli.runActionJs(jsBlog, "search", "packaging");
      assert.assertEnvelope(jsBlogRes, { ok: true, status: 200 });
      assert.assert.ok(Array.isArray(jsBlogRes.results) && jsBlogRes.results.length >= 1);
      const jsBlogSnip = jsBlogRes.results[0].snippet || "";
      assert.assert.ok(jsBlogSnip.toLowerCase().includes("packaging"));

      const rktBlog = await cli.evalLslRacket(blogSrc, {
        actions: [
          { verb: "use", direct: "author-badge" },
          { verb: "search", direct: "packaging" },
        ],
      });
      const rktBlogSnip = rktBlog.actions[1]?.results?.[0]?.snippet || "";
      assert.assert.equal(rktBlogSnip, jsBlogSnip);

      const mdBody = [
        "## Intro Heading",
        "x".repeat(210),
        "> quote intro",
        "```lsl",
        "Title is **fenced**.",
        "```",
        "See **bold packaging** and `code`, [[wasm-bundle-roadmap|WASM Bundle Roadmap]], ![alt](https://example.org/a.png), and ~~old~~.",
      ].join("\\n\\n");
      const customMdLsl = CUSTOM_PRESENTATION_LSL.replace(
        'Lead Story is an Article in Newsroom with title "Portable Gazette" and slug "portable-gazette" and body "# Gazette\\n\\nReporting from **Newsroom** with [[darkroom-notes|Darkroom Notes]].".',
        `Lead Story is an Article in Newsroom with title "Portable Gazette" and slug "portable-gazette" and body "${mdBody}".`,
      );
      assert.assert.ok(customMdLsl.includes("bold packaging"), "Expected replacement in customMdLsl");
      const jsCustom = await cli.initCustomWorldJs(customMdLsl, "md-snip");
      const jsCustomRes = await cli.runActionJs(jsCustom, "search", "packaging");
      assert.assertEnvelope(jsCustomRes, { ok: true, status: 200 });
      const jsCustomSnip = jsCustomRes.results?.[0]?.snippet || "";
      assert.assert.ok(jsCustomSnip.toLowerCase().includes("bold packaging"));

      const rktCustom = await cli.evalLslRacket(customMdLsl, {
        actions: [{ verb: "search", direct: "packaging" }],
      });
      const rktCustomSnip = rktCustom.actions[0]?.results?.[0]?.snippet || "";
      assert.assert.equal(rktCustomSnip, jsCustomSnip);

      for (const snip of [jsBlogSnip, jsCustomSnip]) {
        for (const sigil of ["**", "[[", "]]", "`", "##", "~~"]) {
          assert.assert.equal(
            snip.includes(sigil),
            false,
            `Search snippet leaked markdown sigil ${sigil}: ${snip}`,
          );
        }
      }
    },
  });

  // =========================================================================
  // FEATURE 7: Automatic 401 unlockHint discovery
  // =========================================================================

  suite.test({
    id: "F7-T1-01",
    feature: 7,
    tier: 1,
    title: "Before 401 refusal on create attaches unlockHint { thingId, name, verb }",
    tags: ["auth", "rulebooks"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "uh1");
      const denied = await cli.runActionJs(st, "create", "article", null, {
        title: "Blocked",
        slug: "blocked",
        body: "Denied",
      });
      assert.assertEnvelope(denied, { ok: false, status: 401 });
      assert.assertUnlockHint(denied, {
        thingId: "press-token",
        name: "Press Token",
        verb: "use",
      });
    },
  });

  suite.test({
    id: "F7-T1-02",
    feature: 7,
    tier: 1,
    title: "Check 401 refusal on room entry attaches unlockHint",
    tags: ["auth", "rulebooks"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "uh2");
      const denied = await cli.runActionJs(st, "travel", "darkroom");
      assert.assertEnvelope(denied, { ok: false, status: 401 });
      assert.assertUnlockHint(denied, {
        thingId: "press-token",
        name: "Press Token",
        verb: "use",
      });
    },
  });

  suite.test({
    id: "F7-T1-03",
    feature: 7,
    tier: 1,
    title: "Custom world with arbitrary unlock item (Copper Key) discovers unlockHint without hardcoding",
    tags: ["auth", "generic"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(ORDER_WORLD_LSL, "uh3");
      const denied = await cli.runActionJs(st, "order", "dish", null, { name: "Pie", price: 5 });
      assert.assertEnvelope(denied, { ok: false, status: 401 });
      assert.assertUnlockHint(denied, {
        thingId: "copper-key",
        name: "Copper Key",
        verb: "use",
      });
    },
  });

  suite.test({
    id: "F7-T1-04",
    feature: 7,
    tier: 1,
    title: "Executing discovered unlockHint action authenticates and unblocks the refused action",
    tags: ["auth", "flow"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "uh4");
      const denied = await cli.runActionJs(st, "travel", "darkroom");
      assert.assertUnlockHint(denied);
      const { verb, thingId } = denied.unlockHint;
      const unlocked = await cli.runActionJs(denied.state, verb, thingId);
      assert.assertEnvelope(unlocked, { ok: true, status: 200 });
      assert.assert.equal(unlocked.scene.flags.authenticated, true);
      const allowed = await cli.runActionJs(unlocked.state, "travel", "darkroom");
      assert.assertEnvelope(allowed, { ok: true, status: 200 });
      assert.assert.equal(allowed.scene.room.id, "darkroom");
    },
  });

  suite.test({
    id: "F7-T1-05",
    feature: 7,
    tier: 1,
    title: "unlockHint works identically across runCommand, runAction, and native Racket execute-action",
    tags: ["auth", "parity", "racket"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "uh5");
      const cmdRes = await cli.runCommandJs(st, "go north");
      assert.assertUnlockHint(cmdRes, { thingId: "press-token", verb: "use" });

      const rkt = await cli.evalLslRacket(CUSTOM_PRESENTATION_LSL, {
        actions: [{ verb: "travel", direct: "darkroom" }],
      });
      assert.assert.equal(rkt.actions[0]?.status, 401);
      assert.assert.deepEqual(rkt.actions[0]?.unlockHint, cmdRes.unlockHint);
    },
  });

  suite.test({
    id: "F7-T2-01",
    feature: 7,
    tier: 2,
    title: "401 refusal with no rule setting authenticated to true omits unlockHint cleanly",
    tags: ["auth", "boundary"],
    fn: async ({ assert, cli }) => {
      const noUnlockLsl = CUSTOM_PRESENTATION_LSL.replace(
        'Instead of using Press Token: set authenticated to true and say "Press clearance verified.".',
        'Instead of using Press Token: say "The token is jammed.".',
      );
      const st = await cli.initCustomWorldJs(noUnlockLsl, "no-uh");
      const denied = await cli.runActionJs(st, "travel", "darkroom");
      assert.assertEnvelope(denied, { ok: false, status: 401 });
      assert.assert.ok(denied.unlockHint === null || denied.unlockHint === undefined);
    },
  });

  suite.test({
    id: "F7-T2-02",
    feature: 7,
    tier: 2,
    title: "Non-401 refusals (403, 404, 422) do not attach unlockHint",
    tags: ["auth", "boundary"],
    fn: async ({ assert, cli }) => {
      const src = CUSTOM_PRESENTATION_LSL + '\nBefore examining House Mug: refuse 403 with "Hot mug.".\n';
      const st = await cli.initCustomWorldJs(src, "non-401");
      const res403 = await cli.runActionJs(st, "examine", "house-mug");
      assert.assertEnvelope(res403, { ok: false, status: 403 });
      assert.assert.ok(res403.unlockHint === null || res403.unlockHint === undefined);

      const res404 = await cli.runActionJs(st, "examine", "nonexistent-thing");
      assert.assert.equal(res404.ok, false);
      assert.assert.ok(res404.unlockHint === null || res404.unlockHint === undefined);
    },
  });

  suite.test({
    id: "F7-T2-03",
    feature: 7,
    tier: 2,
    title: "Compound effect (seq) setting authenticated to true is discovered for unlockHint",
    tags: ["auth", "rulebooks"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(ORDER_WORLD_LSL, "uh-seq");
      const denied = await cli.runActionJs(st, "order", "dish", null, { name: "Toast", price: 2 });
      assert.assertUnlockHint(denied, { thingId: "copper-key", verb: "use" });
    },
  });

  suite.test({
    id: "F7-T2-04",
    feature: 7,
    tier: 2,
    title: "Once authenticated, permitted action succeeds without unlockHint",
    tags: ["auth", "boundary"],
    fn: async ({ assert, cli }) => {
      let st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "uh-after");
      st = (await cli.runActionJs(st, "use", "press-token")).state;
      const created = await cli.runActionJs(st, "create", "article", null, {
        title: "Authorized Story",
        slug: "authorized-story",
        body: "Published cleanly.",
      });
      assert.assertEnvelope(created, { ok: true });
      assert.assert.ok(created.unlockHint === null || created.unlockHint === undefined);
    },
  });

  suite.test({
    id: "F7-T2-05",
    feature: 7,
    tier: 2,
    title: "Multiple unlock rules resolve deterministically",
    tags: ["auth", "determinism"],
    fn: async ({ assert, cli }) => {
      const src = CUSTOM_PRESENTATION_LSL.replace(
        'Instead of using Press Token: set authenticated to true and say "Press clearance verified.".',
        [
          'Backup Pass is a thing in Darkroom.',
          'The description of Backup Pass is "Backup pass in darkroom.".',
          'The hotspot of Backup Pass is at 10, 10 size 10 by 10.',
          'Instead of using Press Token: set authenticated to true and say "Press clearance verified.".',
          'Instead of using Backup Pass: set authenticated to true and say "Backup verified.".',
        ].join("\n"),
      );
      const st = await cli.initCustomWorldJs(src, "uh-multi");
      const r1 = await cli.runActionJs(st, "travel", "darkroom");
      const r2 = await cli.runActionJs(st, "travel", "darkroom");
      assert.assertUnlockHint(r1);
      assert.assert.deepEqual(r1.unlockHint, r2.unlockHint);
    },
  });

  // =========================================================================
  // FEATURE 8: Generic ledgerSummary & blueprint descriptors
  // =========================================================================

  suite.test({
    id: "F8-T1-01",
    feature: 8,
    tier: 1,
    title: "getScene emits ledgerSummary matching Status shows <KindA> and <KindB>",
    tags: ["ir", "ledger"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "ledger-1");
      const scene = await cli.getSceneJs(st);
      assert.assertLedgerSummary(scene.ledgerSummary, [
        { kind: "article", count: 2 },
        { kind: "mug", count: 1 },
      ]);
    },
  });

  suite.test({
    id: "F8-T1-02",
    feature: 8,
    tier: 1,
    title: "getScene and getBlueprint emit subtitle, defaultMode, defaultScope, soundtrack, and mapTheme",
    tags: ["ir", "blueprint"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "bp-meta");
      const scene = await cli.getSceneJs(st);
      const bp = await cli.getBlueprintJs(st);
      for (const obj of [scene, bp]) {
        assert.assert.equal(obj.subtitle, "Independent hypertext wire and café ledger");
        assert.assert.equal(obj.defaultMode, "browse");
        assert.assert.equal(obj.defaultScope, "all");
        assert.assert.equal(obj.soundtrack, "pina-colada-cove");
        assert.assert.ok(obj.mapTheme && typeof obj.mapTheme === "object");
        assert.assert.equal(obj.mapTheme.title, "Gazette Floorplan");
      }
    },
  });

  suite.test({
    id: "F8-T1-03",
    feature: 8,
    tier: 1,
    title: "getBlueprint emits createKinds with kind, label, primaryVerb, defaultRoomId, and properties",
    tags: ["ir", "blueprint"],
    fn: async ({ assert, cli }) => {
      const bp = await cli.getBlueprintJs(await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "ck1"));
      assert.assert.ok(Array.isArray(bp.createKinds) && bp.createKinds.length >= 2);
      const articleKind = bp.createKinds.find((k) => k.kind === "article");
      assert.assert.ok(articleKind, "Expected 'article' in createKinds");
      assert.assert.equal(typeof articleKind.label, "string");
      assert.assert.equal(articleKind.primaryVerb, "create");
      assert.assert.ok(typeof articleKind.defaultRoomId === "string" && articleKind.defaultRoomId.length > 0);
      assert.assert.ok(Array.isArray(articleKind.properties) && articleKind.properties.length >= 3);
    },
  });

  suite.test({
    id: "F8-T1-04",
    feature: 8,
    tier: 1,
    title: "createKinds sets primaryVerb: 'order' when ordering rule exists without creating",
    tags: ["ir", "blueprint"],
    fn: async ({ assert, cli }) => {
      const bp = await cli.getBlueprintJs(await cli.initCustomWorldJs(ORDER_WORLD_LSL, "ck-order"));
      const dish = bp.createKinds?.find((k) => k.kind === "dish");
      assert.assert.ok(dish, "Expected 'dish' in createKinds");
      assert.assert.equal(dish.primaryVerb, "order");
    },
  });

  suite.test({
    id: "F8-T1-05",
    feature: 8,
    tier: 1,
    title: "ledgerSummary counts update dynamically after create, order, and delete actions",
    tags: ["ir", "ledger", "actions"],
    fn: async ({ assert, cli }) => {
      let st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "ledger-dyn");
      st = (await cli.runActionJs(st, "use", "press-token")).state;
      const created = await cli.runActionJs(st, "create", "article", null, {
        title: "Extra Edition",
        slug: "extra-edition",
        body: "Breaking news.",
      });
      assert.assertEnvelope(created, { ok: true });
      assert.assertLedgerSummary(created.scene.ledgerSummary, [
        { kind: "article", count: 3 },
        { kind: "mug", count: 1 },
      ]);
      const deleted = await cli.runActionJs(created.state, "delete", "lead-story");
      assert.assertEnvelope(deleted, { ok: true });
      assert.assertLedgerSummary(deleted.scene.ledgerSummary, [
        { kind: "article", count: 2 },
        { kind: "mug", count: 1 },
      ]);
    },
  });

  suite.test({
    id: "F8-T2-01",
    feature: 8,
    tier: 2,
    title: "Omitting Status shows falls back to user-declared kinds cleanly",
    tags: ["ir", "ledger", "defaults"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(MINIMAL_WORLD_LSL, "ledger-fallback");
      const scene = await cli.getSceneJs(st);
      assert.assertLedgerSummary(scene.ledgerSummary, [{ kind: "note", count: 1 }]);
    },
  });

  suite.test({
    id: "F8-T2-02",
    feature: 8,
    tier: 2,
    title: "createKinds excludes built-in abstract base kinds when user kinds exist",
    tags: ["ir", "blueprint"],
    fn: async ({ assert, cli }) => {
      const bp = await cli.getBlueprintJs(await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "ck-filter"));
      const names = new Set((bp.createKinds || []).map((k) => k.kind));
      for (const base of ["thing", "person", "scenery", "content", "map"]) {
        assert.assert.equal(names.has(base), false, `Base kind '${base}' should not be in createKinds`);
      }
    },
  });

  suite.test({
    id: "F8-T2-03",
    feature: 8,
    tier: 2,
    title: "artisan.rkt route:list on custom world reports active routes cleanly",
    tags: ["cli", "artisan"],
    fn: async ({ assert, cli }) => {
      const res = await cli.runArtisanOnSource(ORDER_WORLD_LSL, ["route:list"]);
      assert.assert.equal(res.status, 0, `artisan route:list failed: ${res.stderr}`);
      assert.assert.ok(res.stdout.includes("/counter"));
    },
  });

  suite.test({
    id: "F8-T2-04",
    feature: 8,
    tier: 2,
    title: "mapTheme derives title, subtitle, buttonLabel, and theme from LSL declarations",
    tags: ["ir", "map"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(ORDER_WORLD_LSL, "map-theme");
      const scene = await cli.getSceneJs(st);
      assert.assert.equal(scene.mapTheme?.title, "Diner Floorplan");
      assert.assert.equal(scene.mapTheme?.theme, "noir");
      assert.assert.ok(typeof scene.mapTheme?.subtitle === "string" && scene.mapTheme.subtitle.length > 0);
      assert.assert.ok(typeof scene.mapTheme?.buttonLabel === "string" && scene.mapTheme.buttonLabel.length > 0);
    },
  });

  suite.test({
    id: "F8-T2-05",
    feature: 8,
    tier: 2,
    title: "Native Racket build-scene-data matches JS getScene on ledgerSummary and mapTheme",
    tags: ["parity", "racket"],
    fn: async ({ assert, cli }) => {
      const rkt = await cli.evalLslRacket(ORDER_WORLD_LSL);
      const js = await cli.getSceneJs(await cli.initCustomWorldJs(ORDER_WORLD_LSL, "p8"));
      assert.assert.deepEqual(rkt.scene.ledgerSummary, js.ledgerSummary);
      assert.assert.deepEqual(rkt.scene.mapTheme, js.mapTheme);
      assert.assert.equal(rkt.scene.defaultMode, js.defaultMode);
      assert.assert.equal(rkt.scene.defaultScope, js.defaultScope);
    },
  });

  // =========================================================================
  // FEATURE 9: Migrate all 5 examples/*.lsl + parity with custom worlds
  // =========================================================================

  suite.test({
    id: "F9-T1-01",
    feature: 9,
    tier: 1,
    title: "leftys-crud-bar.lsl declares Subtitle, Map title, Soundtrack, map kind, exit hotspots, and Status shows",
    tags: ["examples", "migration"],
    fn: async ({ assert, cli }) => {
      const bp = await cli.getBlueprintJs("leftys-bar");
      const sc = await cli.getSceneJs(await cli.initWorldJs("leftys-bar"));
      assert.assert.ok(typeof bp.subtitle === "string" && bp.subtitle.length > 0);
      assert.assert.ok(typeof bp.mapTheme?.title === "string" && bp.mapTheme.title.includes("Bar"));
      assert.assert.ok(typeof sc.room.soundtrack === "string" && sc.room.soundtrack.length > 0);
      assert.assert.equal(sc.allThings.find((t) => t.id === "bar-map")?.isMap, true);
      assert.assertHotspotRect(sc.room.exitHotspots?.west, "back-alley.exitHotspots.west");
      assert.assertLedgerSummary(sc.ledgerSummary);
    },
  });

  suite.test({
    id: "F9-T1-02",
    feature: 9,
    tier: 1,
    title: "blog-wiki.lsl declares Default scope 'all', Subtitle, Map title, Soundtrack, map kind, and Status shows",
    tags: ["examples", "migration"],
    fn: async ({ assert, cli }) => {
      const bp = await cli.getBlueprintJs("blog-wiki");
      const sc = await cli.getSceneJs(await cli.initWorldJs("blog-wiki"));
      assert.assert.equal(sc.defaultScope, "all");
      assert.assert.ok(typeof bp.subtitle === "string" && bp.subtitle.length > 0);
      assert.assert.ok(typeof bp.mapTheme?.title === "string" && bp.mapTheme.title.length > 0);
      assert.assert.ok(typeof sc.soundtrack === "string" && sc.soundtrack.length > 0);
      assert.assert.equal(sc.allThings.find((t) => t.id === "table-of-contents")?.isMap, true);
      assert.assertLedgerSummary(sc.ledgerSummary);
    },
  });

  suite.test({
    id: "F9-T1-03",
    feature: 9,
    tier: 1,
    title: "tiny-linkedin.lsl declares presentation fields, map kind, and Status shows",
    tags: ["examples", "migration"],
    fn: async ({ assert, cli }) => {
      const bp = await cli.getBlueprintJs("tiny-linkedin");
      const sc = await cli.getSceneJs(await cli.initWorldJs("tiny-linkedin"));
      assert.assert.ok(typeof bp.subtitle === "string" && bp.subtitle.length > 0);
      assert.assert.ok(typeof bp.mapTheme?.title === "string" && bp.mapTheme.title.length > 0);
      assert.assert.ok(typeof sc.soundtrack === "string" && sc.soundtrack.length > 0);
      assert.assert.equal(sc.allThings.find((t) => t.id === "yellow-pages")?.isMap, true);
      assert.assertLedgerSummary(sc.ledgerSummary);
    },
  });

  suite.test({
    id: "F9-T1-04",
    feature: 9,
    tier: 1,
    title: "oregon-trail.lsl declares presentation fields, map kind, and Status shows",
    tags: ["examples", "migration"],
    fn: async ({ assert, cli }) => {
      const bp = await cli.getBlueprintJs("oregon-trail");
      const sc = await cli.getSceneJs(await cli.initWorldJs("oregon-trail"));
      assert.assert.ok(typeof bp.subtitle === "string" && bp.subtitle.length > 0);
      assert.assert.ok(typeof bp.mapTheme?.title === "string" && bp.mapTheme.title.length > 0);
      assert.assert.ok(typeof sc.soundtrack === "string" && sc.soundtrack.length > 0);
      assert.assert.equal(sc.allThings.find((t) => t.id === "trail-map")?.isMap, true);
      assert.assertLedgerSummary(sc.ledgerSummary);
    },
  });

  suite.test({
    id: "F9-T1-05",
    feature: 9,
    tier: 1,
    title: "where-in-the-world-is-larry.lsl declares presentation fields, map kind, and Status shows",
    tags: ["examples", "migration"],
    fn: async ({ assert, cli }) => {
      const bp = await cli.getBlueprintJs("where-is-larry");
      const sc = await cli.getSceneJs(await cli.initWorldJs("where-is-larry"));
      assert.assert.ok(typeof bp.subtitle === "string" && bp.subtitle.length > 0);
      assert.assert.ok(typeof bp.mapTheme?.title === "string" && bp.mapTheme.title.length > 0);
      assert.assert.ok(typeof sc.soundtrack === "string" && sc.soundtrack.length > 0);
      assert.assert.equal(sc.allThings.find((t) => t.id === "world-atlas")?.isMap, true);
      assert.assertLedgerSummary(sc.ledgerSummary);
    },
  });

  suite.test({
    id: "F9-T2-01",
    feature: 9,
    tier: 2,
    title: "All 5 examples/*.lsl compile identically via native #lang lsl and JS compileLsl",
    tags: ["examples", "parity"],
    fn: async ({ assert, cli }) => {
      for (const rel of EXAMPLE_FILES) {
        const src = cli.readRepoFile(rel);
        const rkt = await cli.evalLslRacket(src);
        assert.assert.equal(rkt.compileOk, true, `${rel} Racket compile failed: ${JSON.stringify(rkt.errors)}`);
        assert.assert.equal(rkt.reader?.ok, true, `${rel} reader failed: ${rkt.reader?.error}`);
        const js = await cli.compileLslJs(src);
        assert.assertCompileOk(js, rel);
        assert.assert.equal(js.blueprint.title, rkt.specSummary.title);
        assert.assert.equal(js.blueprint.subtitle, rkt.scene.subtitle);
      }
    },
  });

  suite.test({
    id: "F9-T2-02",
    feature: 9,
    tier: 2,
    title: "Custom non-showcase world achieves full parity (search, unlockHint, isMap, exitHotspots, ledgerSummary, createKinds)",
    tags: ["examples", "parity"],
    fn: async ({ assert, cli }) => {
      const st = await cli.initCustomWorldJs(CUSTOM_PRESENTATION_LSL, "non-showcase-parity");
      const sc = await cli.getSceneJs(st);
      const bp = await cli.getBlueprintJs(st);
      assert.assert.equal(sc.allThings.find((t) => t.id === "city-map")?.isMap, true);
      assert.assertHotspotRect(sc.room.exitHotspots?.north, "custom.exit.north");
      assert.assertLedgerSummary(sc.ledgerSummary);
      assert.assert.ok(Array.isArray(bp.createKinds) && bp.createKinds.length >= 2);
      const searchRes = await cli.runActionJs(st, "search", "Portable");
      assert.assert.ok(Array.isArray(searchRes.results) && searchRes.results.length >= 1);
      const denied = await cli.runActionJs(st, "travel", "darkroom");
      assert.assertUnlockHint(denied, { thingId: "press-token", verb: "use" });
    },
  });

  suite.test({
    id: "F9-T2-03",
    feature: 9,
    tier: 2,
    title: "artisan.rkt route:list succeeds on all 5 migrated examples/*.lsl",
    tags: ["examples", "artisan"],
    fn: async ({ assert, cli }) => {
      for (const rel of EXAMPLE_FILES) {
        const src = cli.readRepoFile(rel);
        const res = await cli.runArtisanOnSource(src, ["route:list"]);
        assert.assert.equal(res.status, 0, `${rel} artisan failed: ${res.stderr}`);
      }
    },
  });

  suite.test({
    id: "F9-T2-04",
    feature: 9,
    tier: 2,
    title: "RacketScript (racks) compiles all 5 examples/*.lsl cleanly",
    tags: ["examples", "racks"],
    fn: async ({ assert, cli }) => {
      for (const rel of EXAMPLE_FILES) {
        const src = cli.readRepoFile(rel);
        const res = await cli.compileLslRacketScript(src);
        assert.assert.equal(res.ok, true, `${rel} racks compile failed: ${res.stderr}`);
      }
    },
  });

  suite.test({
    id: "F9-T2-05",
    feature: 9,
    tier: 2,
    title: "exportState -> importState preserves migrated showcase world state across all 6 examples",
    tags: ["examples", "serialization"],
    fn: async ({ assert, cli }) => {
      for (const wid of ["leftys-bar", "blog-wiki", "tiny-linkedin", "oregon-trail", "where-is-larry", "rss-reader"]) {
        const st = await cli.initWorldJs(wid);
        const snap = JSON.parse(JSON.stringify(await cli.exportStateJs(st)));
        const restored = await cli.importStateJs(snap, wid);
        const sc0 = await cli.getSceneJs(st);
        const sc1 = await cli.getSceneJs(restored);
        assert.assert.equal(sc1.title, sc0.title);
        assert.assert.equal(typeof sc0.subtitle, "string", `${wid} sc0.subtitle must be string`);
        assert.assert.ok(sc0.subtitle.length > 0, `${wid} sc0.subtitle must be non-empty`);
        assert.assert.equal(typeof sc1.subtitle, "string", `${wid} sc1.subtitle must be string`);
        assert.assert.ok(sc1.subtitle.length > 0, `${wid} sc1.subtitle must be non-empty`);
        assert.assert.equal(sc1.subtitle, sc0.subtitle);
        assert.assert.equal(sc1.room.id, sc0.room.id);
      }
    },
  });

  // =========================================================================
  // FEATURE 10: Purge JS worldId special-cases + guardrail test
  // =========================================================================

  suite.test({
    id: "F10-T1-01",
    feature: 10,
    tier: 1,
    title: "tests/unit/no-world-special-cases.test.mjs exists and passes under node --test",
    tags: ["guardrail", "adr0017"],
    fn: async ({ assert, cli }) => {
      assert.assert.equal(
        cli.repoFileExists("tests/unit/no-world-special-cases.test.mjs"),
        true,
        "Expected tests/unit/no-world-special-cases.test.mjs to exist",
      );
      const res = await cli.runNodeTestFile("tests/unit/no-world-special-cases.test.mjs");
      assert.assert.equal(res.status, 0, `Guardrail test failed:\n${res.stdout}\n${res.stderr}`);
    },
  });

  suite.test({
    id: "F10-T1-02",
    feature: 10,
    tier: 1,
    title: "Browser core modules (app, verbs, map, tracker, transport) contain zero hardcoded showcase worldId special-cases",
    tags: ["guardrail", "browser"],
    fn: async ({ assert, cli }) => {
      const files = [
        "adapters/browser/web/app.js",
        "adapters/browser/web/verbs.js",
        "adapters/browser/web/map.js",
        "adapters/browser/web/tracker.js",
        "adapters/browser/web/transport.js",
      ];
      const forbiddenTokens = [
        "WORLD_SUBTITLES",
        "MAP_ITEM_IDS",
        "MAP_THEMES",
        "EXIT_HOTSPOTS",
        "getRoomTrackFallback",
      ];
      const worldIdRe = /["'](?:leftys-bar|blog-wiki|tiny-linkedin|oregon-trail|where-is-larry|rss-reader)["']/;
      for (const rel of files) {
        const txt = cli.readRepoFile(rel);
        for (const tok of forbiddenTokens) {
          assert.assert.equal(txt.includes(tok), false, `${rel} still contains forbidden symbol ${tok}`);
        }
        assert.assert.equal(worldIdRe.test(txt), false, `${rel} still references a hardcoded showcase worldId`);
      }
    },
  });

  suite.test({
    id: "F10-T1-03",
    feature: 10,
    tier: 1,
    title: "Browser modes/helpers.js, modes/wizard.js, and stage/assets.js contain zero showcase worldId branches",
    tags: ["guardrail", "browser"],
    fn: async ({ assert, cli }) => {
      const files = [
        "adapters/browser/web/modes/helpers.js",
        "adapters/browser/web/modes/wizard.js",
        "adapters/browser/web/stage/assets.js",
      ];
      const worldIdRe = /["'](?:leftys-bar|blog-wiki|tiny-linkedin|oregon-trail|where-is-larry|rss-reader)["']/;
      for (const rel of files) {
        const txt = cli.readRepoFile(rel);
        assert.assert.equal(txt.includes("EXIT_HOTSPOTS"), false, `${rel} still contains EXIT_HOTSPOTS`);
        assert.assert.equal(worldIdRe.test(txt), false, `${rel} still references a hardcoded showcase worldId`);
      }
    },
  });

  suite.test({
    id: "F10-T1-04",
    feature: 10,
    tier: 1,
    title: "Edge adapter src/edge/sites.js contains zero hardcoded WORLD_DEFAULTS showcase switches",
    tags: ["guardrail", "edge"],
    fn: async ({ assert, cli }) => {
      const rel = "adapters/edge/cloudflare/src/edge/sites.js";
      const txt = cli.readRepoFile(rel);
      assert.assert.equal(txt.includes("WORLD_DEFAULTS"), false, `${rel} still contains WORLD_DEFAULTS`);
      assert.assert.equal(
        /["'](?:leftys-bar|blog-wiki|tiny-linkedin|oregon-trail|where-is-larry|rss-reader)["']/.test(txt),
        false,
        `${rel} still hardcodes showcase world IDs`,
      );
    },
  });

  suite.test({
    id: "F10-T1-05",
    feature: 10,
    tier: 1,
    title: "computeWorldVerbs enables 'search' for arbitrary custom worldId without hardcoding",
    tags: ["verbs", "generic"],
    fn: async ({ assert, cli }) => {
      const { computeWorldVerbs } = await cli.loadRepoModule("adapters/browser/web/verbs.js");
      const st = await cli.initCustomWorldJs(MINIMAL_WORLD_LSL, "night-owl-diner");
      const scene = await cli.getSceneJs(st);
      const bp = await cli.getBlueprintJs(st);
      const verbs = computeWorldVerbs(scene, { ...bp, worldId: "night-owl-diner" });
      assert.assert.ok(
        verbs.some((v) => v.id === "search"),
        `Expected 'search' verb for custom world, got ${JSON.stringify(verbs)}`,
      );
    },
  });

  suite.test({
    id: "F10-T2-01",
    feature: 10,
    tier: 2,
    title: "computeWorldVerbs derives 'order' for custom world with ordering rule (not just leftys-bar)",
    tags: ["verbs", "generic"],
    fn: async ({ assert, cli }) => {
      const { computeWorldVerbs } = await cli.loadRepoModule("adapters/browser/web/verbs.js");
      const st = await cli.initCustomWorldJs(ORDER_WORLD_LSL, "custom-tavern");
      const scene = await cli.getSceneJs(st);
      const bp = await cli.getBlueprintJs(st);
      const verbs = computeWorldVerbs(scene, { ...bp, worldId: "custom-tavern" });
      assert.assert.ok(verbs.some((v) => v.id === "order"));
      assert.assert.ok(verbs.some((v) => v.id === "search"));
    },
  });

  suite.test({
    id: "F10-T2-02",
    feature: 10,
    tier: 2,
    title: "getMapThemeForWorld derives theme from scene/blueprint metadata for arbitrary custom worldId",
    tags: ["map", "generic"],
    fn: async ({ assert, cli }) => {
      const { getMapThemeForWorld } = await cli.loadRepoModule("adapters/browser/web/map.js");
      const st = await cli.initCustomWorldJs(ORDER_WORLD_LSL, "custom-diner-42");
      const scene = await cli.getSceneJs(st);
      const theme = getMapThemeForWorld("custom-diner-42", scene);
      assert.assert.equal(theme.title, "Diner Floorplan");
      assert.assert.equal(theme.theme, "noir");
    },
  });

  suite.test({
    id: "F10-T2-03",
    feature: 10,
    tier: 2,
    title: "resolveCreateVerbForKind derives 'order' generically from blueprint rules without worldId check",
    tags: ["helpers", "generic"],
    fn: async ({ assert, cli }) => {
      const { resolveCreateVerbForKind } = await cli.loadRepoModule("adapters/browser/web/modes/helpers.js");
      const st = await cli.initCustomWorldJs(ORDER_WORLD_LSL, "custom-diner-99");
      const bp = await cli.getBlueprintJs(st);
      assert.assert.equal(resolveCreateVerbForKind("custom-diner-99", "dish", bp), "order");
    },
  });

  suite.test({
    id: "F10-T2-04",
    feature: 10,
    tier: 2,
    title: "Edge sites.js normalizeWorldTemplate/defaultStateForWorld works generically without 5-world switch",
    tags: ["edge", "generic"],
    fn: async ({ assert, cli }) => {
      const rel = "adapters/edge/cloudflare/src/edge/sites.js";
      const txt = cli.readRepoFile(rel);
      assert.assert.equal(txt.includes("WORLD_DEFAULTS"), false);
      const sites = await cli.loadRepoModule(rel);
      assert.assert.equal(typeof sites.normalizeWorldTemplate, "function");
      assert.assert.equal(sites.normalizeWorldTemplate("leftys-bar"), "leftys-bar");
      assert.assert.equal(sites.normalizeWorldTemplate("blog-wiki"), "blog-wiki");
    },
  });

  suite.test({
    id: "F10-T2-05",
    feature: 10,
    tier: 2,
    title: "adapters/browser/web/index.html does not hardcode showcase world picker options statically",
    tags: ["browser", "guardrail"],
    fn: async ({ assert, cli }) => {
      const html = cli.readRepoFile("adapters/browser/web/index.html");
      assert.assert.equal(
        /<option[^>]*value=["'](?:leftys-bar|blog-wiki|tiny-linkedin|oregon-trail|where-is-larry|rss-reader)["']/.test(html),
        false,
        "index.html must populate #world-select dynamically from listWorlds()",
      );
    },
  });

  // =========================================================================
  // FEATURE 23: Shared Pure JS Static Bundle Compiler (static-bundle.js)
  // =========================================================================

  suite.test({
    id: "F23-T1-01",
    feature: 23,
    tier: 1,
    title: "adapters/browser/web/static-bundle.js exists, imports in Node 24, and exports compiler",
    tags: ["static-bundle", "module"],
    fn: async ({ assert, cli }) => {
      assert.assert.equal(
        cli.repoFileExists("adapters/browser/web/static-bundle.js"),
        true,
        "Expected adapters/browser/web/static-bundle.js to exist",
      );
      const mod = await cli.loadRepoModule("adapters/browser/web/static-bundle.js");
      const compiler = resolveStaticBundleCompiler(mod);
      assert.assert.equal(typeof compiler, "function", "Expected static-bundle.js to export a compiler function");
    },
  });

  suite.test({
    id: "F23-T1-02",
    feature: 23,
    tier: 1,
    title: "Static bundle emits required Source-Pack files (manifest.json, .nojekyll, snapshot.json, world.lsl, assets)",
    tags: ["static-bundle", "layout"],
    fn: async ({ assert, cli }) => {
      const mod = await cli.loadRepoModule("adapters/browser/web/static-bundle.js");
      const compiler = resolveStaticBundleCompiler(mod);
      assert.assert.equal(typeof compiler, "function");
      const files = normalizeStaticBundleFiles(await compiler(makeSampleBundleInput()));
      for (const reqPath of [
        "manifest.json",
        ".nojekyll",
        "snapshot.json",
        "world.lsl",
        "assets/pwa-icon.svg",
      ]) {
        assert.assert.ok(files.has(reqPath), `Missing required Source-Pack file '${reqPath}'`);
      }
      assert.assert.equal(files.has("index.html"), false, "Source-Pack must not emit hand-coded index.html");
      for (const filePath of files.keys()) {
        assert.assert.equal(filePath.startsWith("/"), false, `Bundle path must be relative, got '${filePath}'`);
        assert.assert.equal(filePath.includes(".."), false, `Bundle path must not contain '..', got '${filePath}'`);
      }
    },
  });

  suite.test({
    id: "F23-T1-03",
    feature: 23,
    tier: 1,
    title: "Canonical TAL/METAL rewrites #wiki/<slug> links to relative ./p/<slug>.html links without Edge /u/ paths",
    tags: ["static-bundle", "links"],
    fn: async ({ assert, cli }) => {
      const { buildTalMetalContext, renderSiteWithTalMetal } = await cli.loadRepoModule("dist/js-entry.js");
      const input = makeSampleBundleInput();
      const homeCtx = buildTalMetalContext({
        title: input.title,
        subtitle: input.subtitle,
        intro: input.intro,
        things: input.scene.allThings,
        allThings: input.scene.allThings,
        staticMode: true,
        isHome: true,
      });
      const indexHtml = renderSiteWithTalMetal({
        designKey: "corporate-wiki",
        templateName: "wiki-handbook",
        layoutName: homeCtx.layoutName,
        context: homeCtx.context,
      });
      const pageCtx = buildTalMetalContext({
        title: input.title,
        subtitle: input.subtitle,
        intro: input.intro,
        things: input.scene.allThings,
        allThings: input.scene.allThings,
        record: input.scene.allThings[0],
        staticMode: true,
        isHome: false,
      });
      const pageHtml = renderSiteWithTalMetal({
        designKey: "corporate-wiki",
        templateName: "wiki-handbook",
        layoutName: pageCtx.layoutName,
        context: pageCtx.context,
      });
      assert.assert.match(
        indexHtml,
        /<a\b[^>]*\bhref\s*=\s*["'](?:\.\/)?p\/portable-gazette\.html["']/i,
        "index.html must contain an <a href> link to ./p/portable-gazette.html",
      );
      assert.assert.match(
        pageHtml,
        /<a\b[^>]*\bhref\s*=\s*["'](?:\.\/)?darkroom-notes\.html["']/i,
        "p/portable-gazette.html must contain an <a href> link to darkroom-notes.html",
      );
      assert.assert.equal(pageHtml.includes("/u/"), false, "Static output must not leak /u/:handle/:slug paths");
      assert.assert.equal(pageHtml.includes('href="#wiki/'), false, "Static subpage must rewrite #wiki/ links");
    },
  });

  suite.test({
    id: "F23-T1-04",
    feature: 23,
    tier: 1,
    title: "Emitted manifest.json uses relative './' start_url, scope, id, and icon paths",
    tags: ["static-bundle", "pwa"],
    fn: async ({ assert, cli }) => {
      const mod = await cli.loadRepoModule("adapters/browser/web/static-bundle.js");
      const compiler = resolveStaticBundleCompiler(mod);
      assert.assert.equal(typeof compiler, "function");
      const files = normalizeStaticBundleFiles(await compiler(makeSampleBundleInput()));
      const manifest = JSON.parse(asUtf8Text(files.get("manifest.json")));
      assert.assert.equal(manifest.start_url, "./");
      assert.assert.equal(manifest.scope, "./");
      if (manifest.id !== undefined) {
        assert.assert.equal(manifest.id, "./");
      }
      assert.assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 1);
      for (const icon of manifest.icons) {
        assert.assert.ok(icon.src.startsWith("./"), `Expected relative icon.src, got ${icon.src}`);
      }
    },
  });

  suite.test({
    id: "F23-T1-05",
    feature: 23,
    tier: 1,
    title: "Zero-key static bundle export succeeds without credentials, passkey, or Node fs",
    tags: ["static-bundle", "zero-key"],
    fn: async ({ assert, cli }) => {
      const src = cli.readRepoFile("adapters/browser/web/static-bundle.js");
      assert.assert.equal(/node:(?:fs|path|child_process)/.test(src), false, "static-bundle.js must be browser-pure");
      const mod = await cli.loadRepoModule("adapters/browser/web/static-bundle.js");
      const compiler = resolveStaticBundleCompiler(mod);
      const input = makeSampleBundleInput();
      const files = normalizeStaticBundleFiles(await compiler(input));
      assert.assert.ok(files.size >= 5);
      assert.assert.equal(files.has(".github/workflows/pages.yml"), false, "Workflows omitted by default");
    },
  });

  suite.test({
    id: "F23-T2-01",
    feature: 23,
    tier: 2,
    title: "Zero root-absolute '/...' asset, script, or stylesheet paths in Source-Pack and TAL/METAL HTML",
    tags: ["static-bundle", "paths"],
    fn: async ({ assert, cli }) => {
      const mod = await cli.loadRepoModule("adapters/browser/web/static-bundle.js");
      const compiler = resolveStaticBundleCompiler(mod);
      const input = makeSampleBundleInput();
      const files = normalizeStaticBundleFiles(await compiler(input));
      const { buildTalMetalContext, renderSiteWithTalMetal } = await cli.loadRepoModule("dist/js-entry.js");
      const htmlAbsRe = /(?:src|href|action|poster)\s*=\s*["']\/(?!\/)[^"']*["']/i;
      const cssUrlAbsRe = /url\(\s*["']?\/(?!\/)[^)"'\s]*["']?\s*\)/i;

      for (const [rel, raw] of files.entries()) {
        assert.assert.equal(rel.startsWith("/"), false);
        assert.assert.equal(rel.includes(".."), false);
        if (rel.endsWith(".json")) {
          const text = asUtf8Text(raw);
          assert.assert.equal(text.includes('"/assets/'), false, `${rel} contains root-absolute /assets/`);
        }
      }

      const homeCtx = buildTalMetalContext({
        title: input.title,
        things: input.scene.allThings,
        allThings: input.scene.allThings,
        staticMode: true,
        isHome: true,
      });
      const homeHtml = renderSiteWithTalMetal({
        designKey: "corporate-wiki",
        templateName: "wiki-handbook",
        layoutName: homeCtx.layoutName,
        context: homeCtx.context,
      });
      assert.assert.equal(htmlAbsRe.test(homeHtml), false, "index.html contains root-absolute HTML asset/link attribute");
      assert.assert.equal(cssUrlAbsRe.test(homeHtml), false, "index.html contains root-absolute url(/...)");
    },
  });

  suite.test({
    id: "F23-T2-02",
    feature: 23,
    tier: 2,
    title: "Optional GitHub Pages and Cloudflare workflows are SHA-pinned with explicit permissions",
    tags: ["static-bundle", "workflows", "security"],
    fn: async ({ assert, cli }) => {
      const mod = await cli.loadRepoModule("adapters/browser/web/static-bundle.js");
      const compiler = resolveStaticBundleCompiler(mod);
      const input = {
        ...makeSampleBundleInput(),
        includeWorkflows: true,
        includeCloudflareWorkflow: true,
        cloudflareProjectName: "sample-gazette",
      };
      const files = normalizeStaticBundleFiles(await compiler(input));
      for (const wfPath of [
        ".github/workflows/pages.yml",
        ".github/workflows/deploy-cloudflare.yml",
      ]) {
        const wfRaw = files.get(wfPath);
        assert.assert.ok(wfRaw, `Expected ${wfPath} when includeWorkflows and includeCloudflareWorkflow are true`);
        const wfTxt = asUtf8Text(wfRaw);
        assert.assert.match(wfTxt, /^\s*permissions:/m, `${wfPath} must define explicit permissions:`);
        assert.assert.equal(
          /\bpermissions:\s*(?:write-all|read-all)\b/i.test(wfTxt),
          false,
          `${wfPath} must not use write-all/read-all permissions`,
        );
        const usesLines = [...wfTxt.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
        assert.assert.ok(usesLines.length >= 1, `${wfPath} must pin >= 1 action`);
        for (const ref of usesLines) {
          assert.assert.match(
            ref,
            /@(?:[0-9a-f]{40}|[0-9a-f]{64})$/,
            `${wfPath} action must be 40/64-char lowercase hex SHA pinned, got ${ref}`,
          );
        }
      }
    },
  });

  suite.test({
    id: "F23-T2-03",
    feature: 23,
    tier: 2,
    title: "Static bundle strips or rejects secrets and contains zero host-specific paths",
    tags: ["static-bundle", "security"],
    fn: async ({ assert, cli }) => {
      const mod = await cli.loadRepoModule("adapters/browser/web/static-bundle.js");
      const compiler = resolveStaticBundleCompiler(mod);
      const noisy = makeSampleBundleInput();
      const fakeGeminiKey = "AIza" + "SyFakeTestSecret12345678901234567890123";
      const fakeGhToken = "ghp_" + "FakeTestToken1234567890123456";
      noisy.apiKey = fakeGeminiKey;
      noisy.githubToken = fakeGhToken;
      noisy.snapshot.user_secrets = { gemini: "secret" };
      const files = normalizeStaticBundleFiles(await compiler(noisy));
      const secretTokenRe =
        /(?<![A-Za-z0-9_])(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{35}|sk-proj-[A-Za-z0-9_-]{20,})|BYOK_MASTER_KEY/;
      for (const [rel, raw] of files.entries()) {
        const text = asUtf8Text(raw);
        assert.assert.equal(text.includes(fakeGeminiKey), false, `${rel} leaked passed apiKey`);
        assert.assert.equal(text.includes(fakeGhToken), false, `${rel} leaked passed githubToken`);
        assert.assert.equal(secretTokenRe.test(text), false, `${rel} leaked secret marker`);
        assert.assert.equal(cli.HOST_PATH_RE.test(text), false, `${rel} contains host user path`);
      }
    },
  });

  suite.test({
    id: "F23-T2-04",
    feature: 23,
    tier: 2,
    title: "Generated R2 plate assets (asset:<id>) emit under assets/ and preserve binary integrity",
    tags: ["static-bundle", "assets"],
    fn: async ({ assert, cli }) => {
      const mod = await cli.loadRepoModule("adapters/browser/web/static-bundle.js");
      const compiler = resolveStaticBundleCompiler(mod);
      const input = makeSampleBundleInput();
      const expectedBytes = input.generatedAssets[0].bytes;
      const files = normalizeStaticBundleFiles(await compiler(input));
      const assetKey = [...files.keys()].find((k) => k.startsWith("assets/") && k.includes("newsroom-plate-01"));
      assert.assert.ok(assetKey, `Expected emitted generated asset under assets/, got ${JSON.stringify([...files.keys()])}`);
      const emitted = files.get(assetKey);
      assert.assert.ok(
        emitted instanceof Uint8Array || ArrayBuffer.isView(emitted),
        `Expected binary Uint8Array/TypedArray for ${assetKey}, got ${typeof emitted}`,
      );
      const emittedBuf = Buffer.from(emitted.buffer, emitted.byteOffset, emitted.byteLength);
      const expectedBuf = Buffer.from(expectedBytes.buffer, expectedBytes.byteOffset, expectedBytes.byteLength);
      assert.assert.equal(
        Buffer.compare(emittedBuf, expectedBuf),
        0,
        `Emitted asset ${assetKey} bytes do not match generatedAssets[0].bytes`,
      );
    },
  });

  suite.test({
    id: "F23-T2-05",
    feature: 23,
    tier: 2,
    title: "XSS payloads inside content titles or bodies are escaped/sanitized in emitted TAL/METAL HTML",
    tags: ["static-bundle", "security"],
    fn: async ({ assert, cli }) => {
      const { buildTalMetalContext, renderSiteWithTalMetal } = await cli.loadRepoModule("dist/js-entry.js");
      const input = makeSampleBundleInput();
      input.scene.allThings[0].properties.title = '<script>alert("xss")</script> Gazette';
      input.scene.allThings[0].properties.body = 'Hello <img src=x onerror="alert(1)"> [bad](javascript:alert(1)).';
      const pageCtx = buildTalMetalContext({
        title: input.title,
        things: input.scene.allThings,
        allThings: input.scene.allThings,
        record: input.scene.allThings[0],
        staticMode: true,
        isHome: false,
      });
      const pageHtml = renderSiteWithTalMetal({
        designKey: "corporate-wiki",
        templateName: "wiki-handbook",
        layoutName: pageCtx.layoutName,
        context: pageCtx.context,
      });
      assert.assert.equal(pageHtml.includes("<script>alert"), false, "Raw <script> leaked into emitted static HTML");
      assert.assert.equal(/<img\b/i.test(pageHtml), false, "Raw <img> tag leaked into emitted static HTML");
      assert.assert.equal(/href=["']javascript:/i.test(pageHtml), false, "javascript: protocol leaked into emitted HTML");
    },
  });

  // -------------------------------------------------------------------------
  // No-JS Functional Verification (R5)
  // -------------------------------------------------------------------------

  async function withNoJsBrowserPage(baseUrl, fn) {
    const cdpBrowser = await browser.launchCdpBrowser();
    const ws = new globalThis.WebSocket(cdpBrowser.wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", (e) => reject(new Error(e?.message || "CDP ws open failed")), { once: true });
    });
    let nextId = 1;
    const pending = new Map();
    const eventWaiters = [];
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else p.resolve(msg.result);
      } else if (msg.method) {
        for (const w of [...eventWaiters]) {
          w(msg);
        }
      }
    });
    const send = (method, params = {}, sessionId = undefined) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        const frame = { id, method, params };
        if (sessionId) frame.sessionId = sessionId;
        ws.send(JSON.stringify(frame));
      });
    const waitForLoad = (sessionId, timeoutMs = 8000, label = "navigation") => {
      let timer = null;
      let onMsg = null;
      const promise = new Promise((resolve, reject) => {
        onMsg = (msg) => {
          if (msg.sessionId === sessionId && msg.method === "Page.loadEventFired") {
            clearTimeout(timer);
            const idx = eventWaiters.indexOf(onMsg);
            if (idx >= 0) eventWaiters.splice(idx, 1);
            resolve();
          }
        };
        timer = setTimeout(() => {
          const idx = eventWaiters.indexOf(onMsg);
          if (idx >= 0) eventWaiters.splice(idx, 1);
          reject(new Error(`Timed out waiting for Page.loadEventFired (${label})`));
        }, timeoutMs);
        eventWaiters.push(onMsg);
      });
      promise.cancel = () => {
        clearTimeout(timer);
        const idx = eventWaiters.indexOf(onMsg);
        if (idx >= 0) eventWaiters.splice(idx, 1);
      };
      return promise;
    };

    try {
      const { browserContextId } = await send("Target.createBrowserContext", {});
      const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId });
      const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
      await send("Page.enable", {}, sessionId);
      await send("DOM.enable", {}, sessionId);
      await send("Emulation.setScriptExecutionDisabled", { value: true }, sessionId);

      const getOuterHtml = async (selector = null) => {
        const { root } = await send("DOM.getDocument", { depth: -1 }, sessionId);
        let nodeId = root.nodeId;
        if (selector) {
          const q = await send("DOM.querySelector", { nodeId: root.nodeId, selector }, sessionId);
          nodeId = q.nodeId;
          if (!nodeId) return "";
        }
        const { outerHTML } = await send("DOM.getOuterHTML", { nodeId }, sessionId);
        return outerHTML || "";
      };

      const clickSelector = async (selector) => {
        const { root } = await send("DOM.getDocument", { depth: -1 }, sessionId);
        const q = await send("DOM.querySelector", { nodeId: root.nodeId, selector }, sessionId);
        if (!q.nodeId) throw new Error(`No-JS selector not found: ${selector}`);
        try {
          await send("DOM.scrollIntoViewIfNeeded", { nodeId: q.nodeId }, sessionId);
        } catch {}
        const { model } = await send("DOM.getBoxModel", { nodeId: q.nodeId }, sessionId);
        const quad = model.content;
        const cx = (quad[0] + quad[2] + quad[4] + quad[6]) / 4;
        const cy = (quad[1] + quad[3] + quad[5] + quad[7]) / 4;
        await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: cx, y: cy }, sessionId);
        await send("Input.dispatchMouseEvent", { type: "mousePressed", x: cx, y: cy, button: "left", clickCount: 1 }, sessionId);
        await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: cx, y: cy, button: "left", clickCount: 1 }, sessionId);
      };

      const clickAndNavigate = async (selector) => {
        const loaded = waitForLoad(sessionId, 8000, selector);
        try {
          await clickSelector(selector);
          await loaded;
        } catch (err) {
          loaded.cancel?.();
          throw err;
        }
      };

      const navigate = async (relUrl) => {
        const target = relUrl.startsWith("http") ? relUrl : `${baseUrl}${relUrl.startsWith("/") ? "" : "/"}${relUrl}`;
        const loaded = waitForLoad(sessionId, 8000, target);
        try {
          await send("Page.navigate", { url: target }, sessionId);
          await loaded;
        } catch (err) {
          loaded.cancel?.();
          throw err;
        }
      };

      const currentUrl = async () => {
        const hist = await send("Page.getNavigationHistory", {}, sessionId);
        return hist.entries[hist.currentIndex]?.url || "";
      };

      await fn({ navigate, getOuterHtml, clickSelector, clickAndNavigate, waitForLoad: () => waitForLoad(sessionId), currentUrl });
    } finally {
      try { ws.close(); } catch {}
      await cdpBrowser.close();
    }
  }

  suite.test({
    id: "F23-T2-06",
    feature: 23,
    tier: 2,
    title: "No-JS browser check: AOT --target web sites (nsfw-catalog, client-homepage, blog-wiki) emit 0 <script> tags and navigate links & <details> cleanly",
    tags: ["no-js", "aot", "web"],
    fn: async ({ assert, cli }) => {
      const racketExe = cli.findRacketExe();
      const buildAppRkt = path.join(cli.REPO_ROOT, "scripts/build-app.rkt");

      const buildTempWeb = async (worldRel) => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "lsl-nojs-web-"));
        await new Promise((resolve, reject) => {
          const proc = spawn(racketExe, [buildAppRkt, "--world", path.join(cli.REPO_ROOT, worldRel), "--target", "web", "--out", outDir], {
            cwd: cli.REPO_ROOT,
            stdio: ["ignore", "pipe", "pipe"],
          });
          let stderr = "";
          proc.stderr.on("data", (d) => { stderr += d.toString(); });
          proc.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`build-app failed (${code}): ${stderr}`))));
        });
        return outDir;
      };

      const shopDir = await buildTempWeb("examples/nsfw-catalog.lsl");
      const clientDir = await buildTempWeb("examples/client-homepage.lsl");
      const blogDir = await buildTempWeb("examples/blog-wiki.lsl");

      try {
        for (const dir of [shopDir, clientDir, blogDir]) {
          const stack = [dir];
          let htmlCount = 0;
          while (stack.length > 0) {
            const cur = stack.pop();
            for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
              const fp = path.join(cur, ent.name);
              if (ent.isDirectory()) stack.push(fp);
              else if (ent.isFile() && ent.name.endsWith(".html")) {
                htmlCount += 1;
                const html = fs.readFileSync(fp, "utf8");
                assert.assert.equal(/<script\b/i.test(html), false, `${fp} must contain zero <script> tags`);
              }
            }
          }
          assert.assert.ok(htmlCount >= 2, `Expected multiple HTML files in ${dir}`);
        }

        const serveDir = async (rootDir, testFn) => {
          const srv = http.createServer((req, res) => {
            const u = new URL(req.url || "/", "http://127.0.0.1");
            const rel = u.pathname === "/" ? "/index.html" : u.pathname;
            const target = path.resolve(rootDir, `.${rel}`);
            if (!target.startsWith(path.resolve(rootDir)) || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
              res.writeHead(404);
              res.end("Not found");
              return;
            }
            const ext = path.extname(target).toLowerCase();
            res.writeHead(200, { "Content-Type": browser.MIME_TYPES[ext] || "text/html; charset=utf-8" });
            fs.createReadStream(target).pipe(res);
          });
          await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
          const baseUrl = `http://127.0.0.1:${srv.address().port}`;
          try {
            await withNoJsBrowserPage(baseUrl, testFn);
          } finally {
            srv.closeAllConnections?.();
            await new Promise((resolve) => srv.close(resolve));
          }
        };

        await serveDir(shopDir, async (page) => {
          await page.navigate("/index.html");
          const idxHtml = await page.getOuterHtml();
          assert.assert.ok(idxHtml.includes("NextStar"));
          await page.clickAndNavigate('a[href^="products/"], a[href^="./products/"]');
          const cur = await page.currentUrl();
          assert.assert.ok(cur.includes("/products/"), `Expected product/category navigation, got ${cur}`);
        });

        await serveDir(clientDir, async (page) => {
          await page.navigate("/index.html");
          await page.clickAndNavigate('a[href*=".html"]:not([href="index.html"]):not([href="./index.html"])');
          const cur = await page.currentUrl();
          assert.assert.ok(cur.endsWith(".html") && !cur.endsWith("/index.html"), `Expected subpage navigation, got ${cur}`);
        });

        await serveDir(blogDir, async (page) => {
          await page.navigate("/p/hello-racket-world.html");
          const beforeDetails = await page.getOuterHtml("details.revision-history");
          if (beforeDetails) {
            await page.clickSelector("details.revision-history > summary");
            const afterDetails = await page.getOuterHtml("details.revision-history");
            assert.assert.match(afterDetails, /^<details[^>]*\bopen\b/i, "<details> must toggle open without JS");
          }
        });
      } finally {
        fs.rmSync(shopDir, { recursive: true, force: true });
        fs.rmSync(clientDir, { recursive: true, force: true });
        fs.rmSync(blogDir, { recursive: true, force: true });
      }
    },
  });

  suite.test({
    id: "F23-T2-07",
    feature: 23,
    tier: 2,
    title: "No-JS browser & HTTP check: native Racket server /shop GET + POST PRG redirects work with JS disabled",
    tags: ["no-js", "native-server", "shop"],
    fn: async ({ assert, cli }) => {
      const port = await new Promise((resolve, reject) => {
        const s = net.createServer();
        s.unref();
        s.once("error", reject);
        s.listen(0, "127.0.0.1", () => {
          const p = s.address().port;
          s.close((err) => (err ? reject(err) : resolve(p)));
        });
      });
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lsl-nojs-srv-"));
      const dbPath = path.join(tmpDir, "shop.sqlite");
      const racketExe = cli.findRacketExe();
      const proc = spawn(
        racketExe,
        [path.join(cli.REPO_ROOT, "adapters/server/main.rkt"), "--world", path.join(cli.REPO_ROOT, "examples/nsfw-catalog.lsl"), "--port", String(port), "--db", dbPath],
        { cwd: cli.REPO_ROOT, stdio: ["ignore", "pipe", "pipe"] },
      );
      const baseUrl = `http://127.0.0.1:${port}`;
      try {
        let serverUp = false;
        for (let i = 0; i < 80; i += 1) {
          try {
            const r = await fetch(`${baseUrl}/shop`);
            if (r.status === 200) {
              serverUp = true;
              break;
            }
          } catch {}
          await new Promise((r) => setTimeout(r, 150));
        }
        assert.assert.equal(serverUp, true, `Native Racket server did not become ready at ${baseUrl}/shop`);

        await withNoJsBrowserPage(baseUrl, async (page) => {
          await page.navigate("/shop");
          const shopHtml = await page.getOuterHtml();
          assert.assert.equal(/<script\b/i.test(shopHtml), false, "/shop must have zero <script> tags");
          await page.clickAndNavigate('a[href^="/shop/products/"]');
          assert.assert.ok((await page.currentUrl()).includes("/shop/products/"));
        });

        // Verify POST PRG redirects (/shop/splash/dismiss, /shop/theme, /shop/cart/add/:slug)
        const splashRes = await fetch(`${baseUrl}/shop/splash/dismiss`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: "returnTo=%2Fshop",
          redirect: "manual",
        });
        assert.assert.equal(splashRes.status, 303);
        assert.assert.equal(splashRes.headers.get("location"), "/shop");

        const themeRes = await fetch(`${baseUrl}/shop/theme`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: "theme=dark&returnTo=%2Fshop",
          redirect: "manual",
        });
        assert.assert.equal(themeRes.status, 303);

        const addRes = await fetch(`${baseUrl}/shop/cart/add/alpha-001`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: "returnTo=%2Fshop%2Forder",
          redirect: "manual",
        });
        assert.assert.equal(addRes.status, 303);
        assert.assert.equal(addRes.headers.get("location"), "/shop/order");
      } finally {
        try { proc.kill("SIGTERM"); } catch {}
        await new Promise((r) => proc.once("exit", r) || setTimeout(r, 1000));
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  });

  suite.test({
    id: "F23-T2-08",
    feature: 23,
    tier: 2,
    title: "No-JS browser check: Studio adapters/browser/web/index.html renders <noscript> fallback notice when JS is disabled",
    tags: ["no-js", "studio", "noscript"],
    fn: async ({ assert }) => {
      const server = await browser.startStaticServer({ rootMode: "overlay" });
      try {
        await withNoJsBrowserPage(server.baseUrl, async (page) => {
          await page.navigate("/index.html");
          const noscriptHtml = await page.getOuterHtml("noscript");
          assert.assert.ok(noscriptHtml.includes("require JavaScript enabled"), `Expected <noscript> fallback notice, got: ${noscriptHtml}`);
        });
      } finally {
        await server.close();
      }
    },
  });

  // =========================================================================
  // FEATURE 25: Release hygiene & ADR readiness
  // =========================================================================

  suite.test({
    id: "F25-T1-01",
    feature: 25,
    tier: 1,
    title: "Dangling uncommitted PLAN.html is removed from repository root",
    tags: ["release", "hygiene"],
    fn: async ({ assert, cli }) => {
      assert.assert.equal(
        cli.repoFileExists("PLAN.html"),
        false,
        "Dangling PLAN.html still exists at repository root",
      );
    },
  });

  suite.test({
    id: "F25-T1-02",
    feature: 25,
    tier: 1,
    title: "ADR 0016 has status Accepted",
    tags: ["release", "adr"],
    fn: async ({ assert, cli }) => {
      const txt = cli.readRepoFile("docs/adr/0016-passkey-bound-byok-ai-and-permanent-deployment.md");
      assert.assert.match(txt, /^-\s+\*\*Status:\*\*\s+Accepted\b/m);
    },
  });

  suite.test({
    id: "F25-T1-03",
    feature: 25,
    tier: 1,
    title: "ADR 0017 has status Accepted",
    tags: ["release", "adr"],
    fn: async ({ assert, cli }) => {
      const txt = cli.readRepoFile("docs/adr/0017-lsl-as-the-true-framework-zero-js-world-special-cases.md");
      assert.assert.match(txt, /^-\s+\*\*Status:\*\*\s+Accepted\b/m);
    },
  });

  suite.test({
    id: "F25-T1-04",
    feature: 25,
    tier: 1,
    title: "docs/adr/README.md lists ADRs 0016 and 0017 as Accepted",
    tags: ["release", "adr"],
    fn: async ({ assert, cli }) => {
      const readme = cli.readRepoFile("docs/adr/README.md");
      assert.assert.match(readme, /\|\s*\[0016\][^\n]*\|\s*Accepted\s*\|/);
      assert.assert.match(readme, /\|\s*\[0017\][^\n]*\|\s*Accepted\s*\|/);
    },
  });

  suite.test({
    id: "F25-T1-05",
    feature: 25,
    tier: 1,
    title: "scripts/check-hygiene.rkt passes cleanly",
    tags: ["release", "hygiene"],
    fn: async ({ assert, cli }) => {
      const res = await cli.runRepoScript("scripts/check-hygiene.rkt");
      assert.assert.equal(res.status, 0, `check-hygiene.rkt failed:\n${res.stdout}\n${res.stderr}`);
    },
  });

  suite.test({
    id: "F25-T2-01",
    feature: 25,
    tier: 2,
    title: "scripts/check-hygiene.rkt --all-history passes cleanly",
    tags: ["release", "hygiene"],
    fn: async ({ assert, cli }) => {
      const res = await cli.runRepoScript("scripts/check-hygiene.rkt", ["--all-history"]);
      assert.assert.equal(res.status, 0, `check-hygiene.rkt --all-history failed:\n${res.stdout}\n${res.stderr}`);
    },
  });

  suite.test({
    id: "F25-T2-02",
    feature: 25,
    tier: 2,
    title: "scripts/check-assets.rkt passes cleanly",
    tags: ["release", "assets"],
    fn: async ({ assert, cli }) => {
      const res = await cli.runRepoScript("scripts/check-assets.rkt");
      assert.assert.equal(res.status, 0, `check-assets.rkt failed:\n${res.stdout}\n${res.stderr}`);
    },
  });

  suite.test({
    id: "F25-T2-03",
    feature: 25,
    tier: 2,
    title: "scripts/check-tutorial-snippets.rkt passes cleanly",
    tags: ["release", "tutorial"],
    fn: async ({ assert, cli }) => {
      const res = await cli.runRepoScript("scripts/check-tutorial-snippets.rkt");
      assert.assert.equal(res.status, 0, `check-tutorial-snippets.rkt failed:\n${res.stdout}\n${res.stderr}`);
    },
  });

  suite.test({
    id: "F25-T2-04",
    feature: 25,
    tier: 2,
    title: "All .github/workflows/*.yml files enforce permissions and 40-char SHA pinning",
    tags: ["release", "workflows", "security"],
    fn: async ({ assert, cli }) => {
      const wfDir = path.join(cli.REPO_ROOT, ".github", "workflows");
      const files = fs.readdirSync(wfDir).filter((f) => /\.ya?ml$/i.test(f));
      assert.assert.ok(files.length >= 1, "Expected >= 1 GitHub Actions workflow");
      for (const f of files) {
        const text = fs.readFileSync(path.join(wfDir, f), "utf8");
        assert.assert.match(text, /^permissions:/m, `${f} missing permissions:`);
        const uses = [...text.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
        for (const u of uses) {
          if (u.startsWith("./")) continue;
          assert.assert.match(u, /@[0-9a-f]{40}$/, `${f} action '${u}' is not 40-char SHA pinned`);
        }
      }
    },
  });

  suite.test({
    id: "F25-T2-05",
    feature: 25,
    tier: 2,
    title: "docs/provenance/TRANSCRIPT.md exists and contains zero host user paths or secrets",
    tags: ["release", "provenance"],
    fn: async ({ assert, cli }) => {
      assert.assert.equal(cli.repoFileExists("docs/provenance/TRANSCRIPT.md"), true);
      const txt = cli.readRepoFile("docs/provenance/TRANSCRIPT.md");
      assert.assert.equal(cli.HOST_PATH_RE.test(txt), false, "TRANSCRIPT.md contains host user path");
      const secretTokenRe =
        /(?<![A-Za-z0-9_])(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{35}|sk-proj-[A-Za-z0-9_-]{20,})/;
      assert.assert.equal(secretTokenRe.test(txt), false, "TRANSCRIPT.md contains secret token");
    },
  });
}
