import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { computeWorldVerbs } from "../../adapters/browser/web/verbs.js";
import { getMapThemeForWorld } from "../../adapters/browser/web/map.js";
import {
  getPreferredCreateKinds,
  findAuthUnlockThing,
  resolveCreateVerbForKind,
} from "../../adapters/browser/web/modes/helpers.js";
import {
  normalizeWorldTemplate,
  defaultStateForWorld,
  hydrateSiteState,
  handleSiteAction,
} from "../../adapters/edge/cloudflare/src/edge/sites.js";
import { handleMainMcpRequest } from "../../adapters/edge/cloudflare/src/mcp/main-tools.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

function listFilesInDir(relDir, ext) {
  const fullDir = path.join(repoRoot, relDir);
  if (!fs.existsSync(fullDir)) {
    return [];
  }
  return fs
    .readdirSync(fullDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(ext))
    .map((entry) => path.join(relDir, entry.name))
    .sort();
}

const GUARDED_FILES = [
  ...listFilesInDir("adapters/browser/web", ".js"),
  ...listFilesInDir("adapters/browser/web/modes", ".js"),
  ...listFilesInDir("adapters/browser/web/stage", ".js"),
  ...listFilesInDir("adapters/browser/web/auth", ".js"),
  "adapters/browser/web/index.html",
  ...listFilesInDir("adapters/edge/cloudflare/src/edge", ".js"),
  ...listFilesInDir("adapters/edge/cloudflare/src/mcp", ".js"),
];

const SHOWCASE_WORLD_ID_RE =
  /["'`](?:leftys-bar|blog-wiki|tiny-linkedin|oregon-trail|where-is-larry|rss-reader|chirper)["'`]/g;

const SHOWCASE_ROOM_ITEM_ID_RE =
  /["'`](?:back-alley|vip-lounge|editorial-desk|wiki-archive|drafts-archive|networking-lobby|contact-rolodex|cv-studio|independence-outpost|detective-hq|inbox-desk|subscriptions-shelf|saved-vault|chirp-feed|authors-directory|id-card|author-badge|bar-map|table-of-contents|yellow-pages|trail-map|world-atlas|feed-index|reader-pass|chirp-directory|login-pass)["'`]/g;

const BANNED_SPECIAL_CASE_SYMBOLS = [
  "EXIT_HOTSPOTS",
  "WORLD_SUBTITLES",
  "MAP_THEMES",
  "MAP_ITEM_IDS",
  "WORLD_DEFAULTS",
  "ROOM_ID_ALIASES",
  "EXISTING_SVG_BACKDROPS",
  "getRoomTrackFallback",
  "inferWorldIdFromTitle",
];

test("guarded browser and edge files contain zero showcase worldId literals", () => {
  const violations = [];
  for (const rel of GUARDED_FILES) {
    const content = fs.readFileSync(path.join(repoRoot, rel), "utf8");
    const matches = content.match(SHOWCASE_WORLD_ID_RE);
    if (matches) {
      violations.push(`${rel}: ${matches.join(", ")}`);
    }
  }
  assert.deepEqual(
    violations,
    [],
    `Found showcase worldId literals:\n${violations.join("\n")}`,
  );
});

test("guarded browser and edge files contain zero showcase room or item ID literals", () => {
  const violations = [];
  for (const rel of GUARDED_FILES) {
    const content = fs.readFileSync(path.join(repoRoot, rel), "utf8");
    const matches = content.match(SHOWCASE_ROOM_ITEM_ID_RE);
    if (matches) {
      violations.push(`${rel}: ${matches.join(", ")}`);
    }
  }
  assert.deepEqual(
    violations,
    [],
    `Found showcase room/item ID literals:\n${violations.join("\n")}`,
  );
});

test("guarded browser and edge files contain zero banned special-case maps or functions", () => {
  const violations = [];
  for (const rel of GUARDED_FILES) {
    const content = fs.readFileSync(path.join(repoRoot, rel), "utf8");
    for (const sym of BANNED_SPECIAL_CASE_SYMBOLS) {
      const symRe = new RegExp(`\\b${sym}\\b`);
      if (symRe.test(content)) {
        violations.push(`${rel}: ${sym}`);
      }
    }
  }
  assert.deepEqual(
    violations,
    [],
    `Found banned special-case symbols:\n${violations.join("\n")}`,
  );
});

test("adapters/browser/web/index.html contains zero static showcase options or world titles", () => {
  const html = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/index.html"),
    "utf8",
  );
  assert.equal(
    /<option[^>]*value=["'](?:leftys-bar|blog-wiki|tiny-linkedin|oregon-trail|where-is-larry|rss-reader|chirper)["']/i.test(
      html,
    ),
    false,
    "index.html must not contain static showcase <option> elements",
  );

  const showcaseNameRe =
    /(?:Lefty'?s\s+(?:CRUD\s+)?Bar|LSL\s+Blog\s*(?:&amp;|&)\s*Wiki|Tiny\s+LinkedIn|The\s+Oregon\s+Trail|Where\s+in\s+the\s+World\s+Is\s+Larry|LSL\s+Wire\s+Reader|Chirper)/i;

  const titleMatch = html.match(/<title>([\s\S]*?)<\/title>/i);
  assert.ok(titleMatch, "Expected <title> in index.html");
  assert.equal(
    showcaseNameRe.test(titleMatch[1]),
    false,
    "<title> must not hardcode a showcase world name",
  );

  const appTitleMatch = html.match(/id=["']app-title["'][^>]*>([\s\S]*?)<\/h1>/i);
  assert.ok(appTitleMatch, "Expected #app-title in index.html");
  assert.equal(
    showcaseNameRe.test(appTitleMatch[1]),
    false,
    "#app-title must not hardcode a showcase world name",
  );

  const appSubMatch = html.match(/id=["']app-subtitle["'][^>]*>([\s\S]*?)<\/p>/i);
  assert.ok(appSubMatch, "Expected #app-subtitle in index.html");
  assert.equal(
    showcaseNameRe.test(appSubMatch[1]),
    false,
    "#app-subtitle must not hardcode a showcase world subtitle",
  );

  const selectMatch = html.match(/<select[^>]*id=["']world-select["'][^>]*>([\s\S]*?)<\/select>/i);
  assert.ok(selectMatch, "Expected #world-select in index.html");
  assert.equal(
    showcaseNameRe.test(selectMatch[1]),
    false,
    "#world-select must not statically contain showcase world options",
  );
});

test("computeWorldVerbs includes search universally and derives order/delete from rules or createKinds for custom worlds", () => {
  const baseVerbs = computeWorldVerbs(
    { allThings: [{ id: "desk", kind: "thing", isContent: false }] },
    { worldId: "custom-minimal-world", rules: [], createKinds: [] },
  ).map((v) => v.id);
  assert.ok(baseVerbs.includes("search"), "search must be enabled universally");
  assert.equal(baseVerbs.includes("order"), false);
  assert.equal(baseVerbs.includes("delete"), false);

  const ruleDrivenVerbs = computeWorldVerbs(
    { allThings: [{ id: "pie", kind: "dish", isContent: false }] },
    {
      worldId: "custom-diner-42",
      rules: [{ verb: "order" }, { verb: "delete" }],
    },
  ).map((v) => v.id);
  assert.ok(ruleDrivenVerbs.includes("search"));
  assert.ok(ruleDrivenVerbs.includes("order"));
  assert.ok(ruleDrivenVerbs.includes("delete"));

  const createKindOrderVerbs = computeWorldVerbs(
    { allThings: [] },
    {
      worldId: "custom-coffee-shop",
      rules: [],
      createKinds: [{ kind: "beverage", primaryVerb: "order" }],
    },
  ).map((v) => v.id);
  assert.ok(createKindOrderVerbs.includes("order"));
  assert.ok(createKindOrderVerbs.includes("search"));
});

test("getMapThemeForWorld reads scene.mapTheme generically for arbitrary worlds", () => {
  const customScene = {
    title: "Night Owl Diner",
    subtitle: "Late shift menu & booths",
    theme: "noir",
    mapTheme: {
      title: "Diner Floorplan",
      buttonLabel: "Diner Map",
      subtitle: "Booths, counter, and kitchen.",
      theme: "noir",
    },
  };
  const theme = getMapThemeForWorld("night-owl-diner", customScene);
  assert.equal(theme.worldId, "night-owl-diner");
  assert.equal(theme.title, "Diner Floorplan");
  assert.equal(theme.buttonLabel, "Diner Map");
  assert.equal(theme.subtitle, "Booths, counter, and kitchen.");
  assert.equal(theme.theme, "noir");

  const fallbackTheme = getMapThemeForWorld("plain-world", {
    title: "Plain World",
    intro: "A plain world intro.",
  });
  assert.equal(fallbackTheme.title, "Plain World Map");
  assert.equal(fallbackTheme.buttonLabel, "Site Map");
  assert.equal(fallbackTheme.subtitle, "A plain world intro.");
});

test("getPreferredCreateKinds consumes createKinds, excludes map, and preserves .name and .kind", () => {
  const bp = {
    createKinds: [
      { kind: "map", label: "Map", primaryVerb: "use", defaultRoomId: "lobby", properties: [] },
      {
        kind: "dish",
        label: "Dish",
        primaryVerb: "order",
        defaultRoomId: "diner-floor",
        properties: [{ name: "name", type: "text", required: true }],
      },
    ],
    models: [
      { name: "thing", properties: [] },
      { name: "map", parent: "thing", properties: [] },
      { name: "dish", parent: "thing", properties: [{ name: "name", type: "text" }] },
    ],
  };
  const kinds = getPreferredCreateKinds({ createKinds: bp.createKinds }, bp);
  assert.equal(kinds.length, 1);
  assert.equal(kinds[0].kind, "dish");
  assert.equal(kinds[0].name, "dish");
  assert.equal(kinds[0].primaryVerb, "order");
  assert.equal(kinds[0].defaultRoomId, "diner-floor");
  assert.equal(kinds.some((k) => k.kind === "map" || k.name === "map"), false);

  const modelFallbackKinds = getPreferredCreateKinds(
    { kinds: { map: { name: "map", properties: [] }, note: { name: "note", properties: [] } } },
    null,
  );
  assert.equal(modelFallbackKinds.length, 1);
  assert.equal(modelFallbackKinds[0].name, "note");
  assert.equal(modelFallbackKinds[0].kind, "note");
});

test("findAuthUnlockThing resolves unlock items via unlockHint and blueprint.rules generically", () => {
  const dinerScene = {
    things: [{ id: "counter-key", kind: "thing", name: "Counter Key", roomId: "diner-floor" }],
    inventory: [],
    allThings: [
      { id: "counter-key", kind: "thing", name: "Counter Key", roomId: "diner-floor" },
      { id: "cherry-pie", kind: "dish", name: "Cherry Pie", roomId: "diner-floor" },
    ],
  };
  const dinerBp = {
    rules: [
      {
        id: "r1",
        phase: "instead",
        verb: "use",
        targetSpec: "counter-key",
        effect: ["seq", ["set-flag", "authenticated", true], ["say", "Unlocked."]],
      },
    ],
  };
  const viaRule = findAuthUnlockThing(dinerScene, dinerBp);
  assert.ok(viaRule);
  assert.equal(viaRule.id, "counter-key");
  assert.equal(viaRule.unlockVerb, "use");

  const viaHint = findAuthUnlockThing(
    {
      allThings: [
        { id: "oxen-yoke", kind: "supply", name: "Oxen Yoke", roomId: "outpost" },
      ],
    },
    null,
    { thingId: "oxen-yoke", name: "Oxen Yoke", verb: "equip" },
  );
  assert.ok(viaHint);
  assert.equal(viaHint.id, "oxen-yoke");
  assert.equal(viaHint.unlockVerb, "equip");
});

test("resolveCreateVerbForKind uses createKinds.primaryVerb and blueprint.rules for arbitrary worlds (2-arg and 3-arg)", () => {
  const bpFromCreateKinds = {
    worldId: "night-owl-diner",
    createKinds: [{ kind: "dish", primaryVerb: "order" }],
    rules: [],
  };
  assert.equal(resolveCreateVerbForKind("night-owl-diner", "dish", bpFromCreateKinds), "order");
  assert.equal(resolveCreateVerbForKind("dish", bpFromCreateKinds), "order");

  const bpFromRules = {
    worldId: "custom-bistro",
    rules: [{ verb: "order", targetSpec: ["kind", "espresso"] }],
  };
  assert.equal(resolveCreateVerbForKind("custom-bistro", "espresso", bpFromRules), "order");
  assert.equal(resolveCreateVerbForKind("espresso", bpFromRules), "order");
  assert.equal(resolveCreateVerbForKind("custom-bistro", "article", bpFromRules), "create");
});

test("sites.js normalizeWorldTemplate and defaultStateForWorld operate dynamically without WORLD_DEFAULTS", () => {
  const defaultTmpl = normalizeWorldTemplate("");
  assert.ok(typeof defaultTmpl === "string" && defaultTmpl.length > 0);

  const customTmpl = normalizeWorldTemplate("custom");
  assert.equal(customTmpl, "custom");

  const arbitrarySlugTmpl = normalizeWorldTemplate("night-owl-diner");
  assert.equal(arbitrarySlugTmpl, "night-owl-diner");

  assert.equal(normalizeWorldTemplate("bad template!"), null);

  const state = defaultStateForWorld(defaultTmpl);
  assert.equal(state.worldId, defaultTmpl);
  assert.ok(typeof state.currentRoom === "string" && state.currentRoom.length > 0);
  assert.deepEqual(state.things, []);

  const customState = defaultStateForWorld("custom", {
    title: "Custom App",
    initialRoom: "foyer",
  });
  assert.equal(customState.worldId, "custom");
  assert.equal(customState.currentRoom, "foyer");
  assert.deepEqual(customState.things, []);
});

test("resolveCreateVerbForKind rejects empty or substring-matching kinds against structured targetSpec", () => {
  const bp = {
    worldId: "custom-diner",
    createKinds: [],
    rules: [{ verb: "order", targetSpec: ["kind", "apple-pie"] }],
  };
  assert.equal(resolveCreateVerbForKind("custom", "", bp), "create");
  assert.equal(resolveCreateVerbForKind("custom", "pie", bp), "create");
  assert.equal(resolveCreateVerbForKind("custom", "kind", bp), "create");
  assert.equal(resolveCreateVerbForKind("custom", "apple-pie", bp), "order");
});

test("sites.js normalizeWorldTemplate lowercases uppercase slugs", () => {
  assert.equal(normalizeWorldTemplate("CONSTRUCTOR"), "constructor");
  assert.equal(normalizeWorldTemplate("  Night-Owl-Diner  "), "night-owl-diner");
});

test("sites.js hydrateSiteState and handleSiteAction cleanly handle non-bundled state_json sites without lsl_source", async () => {
  const siteRow = {
    id: "site-diner-1",
    owner_user_id: "user-1",
    slug: "night-owl",
    title: "Night Owl Diner",
    world_template: "night-owl-diner",
    state_json: JSON.stringify({
      worldId: "night-owl-diner",
      currentRoom: "diner-floor",
      things: [],
    }),
    published: 0,
    version: 1,
  };
  const mockDb = {
    prepare(sql) {
      return {
        bind() {
          return this;
        },
        async first() {
          if (sql.includes("SELECT version FROM sites")) return { version: 1 };
          if (sql.includes("FROM sessions")) {
            return {
              id: "user-1",
              handle: "alice",
              display_name: "Alice",
              passkey_user_id: "pk-1",
              session_id: "sess-1",
            };
          }
          if (sql.includes("FROM sites WHERE owner_user_id")) return siteRow;
          if (sql.includes("FROM site_specs")) return null;
          return null;
        },
        async run() {
          return { success: true };
        },
      };
    },
  };
  const env = { DB: mockDb };

  const hydrated = await hydrateSiteState(env, siteRow, { id: "user-1", handle: "alice" });
  assert.equal(hydrated.isCompiled, false);
  assert.equal(hydrated.lslSource, null);
  assert.equal(hydrated.wrapped, null);
  assert.equal(hydrated.state.worldId, "night-owl-diner");
  assert.equal(hydrated.state.currentRoom, "diner-floor");

  const req = new Request("https://example.test/api/sites/night-owl/action", {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      cookie: "lsl_session=test-token",
    },
    body: JSON.stringify({ command: "look" }),
  });
  const res = await handleSiteAction(req, env, "night-owl");
  assert.equal(res.status, 400);
  const payload = await res.json();
  assert.equal(payload.ok, false);
  assert.equal(payload.status, 400);
});

test("GAP-06: mcp/main-tools.js resolves default world dynamically via engine.listWorlds() without showcase fallbacks", async () => {
  const customOnlyWorld = { id: "custom-only", title: "Custom Only" };
  const mockEngine = {
    listWorlds: () => [customOnlyWorld],
    initWorld(wid) {
      if (wid !== "custom-only") {
        throw new Error(`Unknown worldId: ${wid}`);
      }
      return { worldId: wid, room: "foyer" };
    },
    getScene: (st) => ({ worldId: st.worldId, title: "Custom Only", room: { id: st.room, name: "Foyer", route: "/" } }),
    getSitemap: () => ({ rooms: [{ id: "foyer", name: "Foyer", route: "/" }] }),
    getVocabulary: () => ({ verbs: ["look", "search"] }),
    getBlueprint(wid) {
      if (wid !== "custom-only") {
        throw new Error(`Unknown worldId: ${wid}`);
      }
      return { worldId: wid, title: "Custom Only", lslSource: 'Title is "Custom Only".' };
    },
    searchWorld: (_st, q) => [{ id: "desk", kind: "thing", title: "Desk", snippet: q }],
    runAction: (st, verb) => ({ ok: true, status: 200, messages: [`Ran ${verb}`], diffs: [], scene: { worldId: st.worldId }, state: st }),
    exportState: (st) => ({ worldId: st.worldId, currentRoom: st.room }),
  };

  const callTool = async (name, args = {}) => {
    const req = new Request("https://example.test/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    const res = await handleMainMcpRequest(req, {}, null, mockEngine);
    assert.equal(res.status, 200);
    return res.json();
  };

  const sceneRpc = await callTool("get_world_scene");
  assert.equal(sceneRpc.result?.structuredContent?.worldId, "custom-only");

  const specRpc = await callTool("inspect_lsl_spec");
  assert.equal(specRpc.result?.structuredContent?.worldId, "custom-only");

  const searchRpc = await callTool("search_world", { query: "desk" });
  assert.equal(searchRpc.result?.structuredContent?.count, 1);

  const cmdRpc = await callTool("run_world_command", { verb: "look" });
  assert.equal(cmdRpc.result?.structuredContent?.ok, true);
  assert.equal(cmdRpc.result?.structuredContent?.stateSnapshot?.worldId, "custom-only");
});
