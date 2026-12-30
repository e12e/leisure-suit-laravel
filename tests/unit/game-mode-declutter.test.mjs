import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

test("Game Mode defaults to collapsed classic controls and transcript drawers on both desktop and mobile", () => {
  const html = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/index.html"),
    "utf8",
  );
  assert.match(html, /<details id="classic-controls-drawer" class="classic-controls-drawer">/);
  assert.doesNotMatch(html, /<details id="classic-controls-drawer"[^>]*\bopen\b/);
  assert.doesNotMatch(html, /<details id="mobile-verb-drawer"[^>]*\bopen\b/);
  assert.doesNotMatch(html, /<details id="transcript-drawer"[^>]*\bopen\b/);

  const parserPos = html.indexOf('id="parser-form"');
  const classicPos = html.indexOf('id="classic-controls-drawer"');
  const transcriptPos = html.indexOf('id="transcript-drawer"');
  assert.ok(parserPos > 0 && classicPos > parserPos, "Free-form prompt must appear before classic SCUMM drawer");
  assert.ok(transcriptPos > classicPos, "Transcript drawer must appear below controls");
});

test("app.js does not force classic controls or transcript drawers open on desktop", () => {
  const appJs = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/app.js"),
    "utf8",
  );
  assert.ok(appJs.includes("CLASSIC_CONTROLS_DRAWER_KEY"));
  assert.ok(appJs.includes("dom.classicControlsDrawer"));
  assert.ok(appJs.includes("dom.transcriptDrawer.open = false"));
  assert.equal(
    appJs.includes("dom.transcriptDrawer.open = !mql.matches"),
    false,
    "transcriptDrawer must default closed on desktop too",
  );
});

test("stage.css uses single-column theater layout and hides duplicate stage audio bar outside fullscreen", () => {
  const stageCss = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/styles/stage.css"),
    "utf8",
  );
  assert.ok(stageCss.includes('body:not([data-stage-fullscreen="true"]) #stage-audio-toolbar'));
  assert.ok(stageCss.includes('body[data-mode="adventure"] #room-route-caption'));
  assert.ok(stageCss.includes(".classic-controls-summary"));
  assert.ok(stageCss.includes("max-inline-size: 960px"));
});

test("index.html uses direct CSS links (no @import waterfall) and hides generic Records/Kinds HUD", () => {
  const html = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/index.html"),
    "utf8",
  );
  assert.equal(html.includes('href="./style.css"'), false, "index.html should load styles directly");
  assert.ok(html.includes('href="./styles/tokens.css"'));
  assert.ok(html.includes('href="./styles/stage.css"'));
  assert.match(html, /id="game-status-hud"[^>]*hidden><\/div>/);
});

test("app.js lazy-loads heavy modal modules and sw.js caches TTS/posters lazily on first fetch", () => {
  const appJs = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/app.js"),
    "utf8",
  );
  assert.equal(appJs.includes('from "./computer-ui.js"'), false);
  assert.equal(appJs.includes('from "./static-bundle.js"'), false);
  assert.equal(appJs.includes('from "./chat-companion.js"'), false);
  assert.ok(appJs.includes('import("./computer-ui.js")'));
  assert.ok(appJs.includes('import("./static-bundle.js")'));
  assert.ok(appJs.includes('import("./chat-companion.js")'));

  const swJs = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/sw.js"),
    "utf8",
  );
  const precacheBlock = swJs.slice(swJs.indexOf("PRECACHE_REL_PATHS"), swJs.indexOf("function resolveRelativeUrl"));
  assert.equal(precacheBlock.includes("./assets/tts/weights/v3.pdn"), false);
  assert.equal(precacheBlock.includes("./assets/posters/"), false);
  assert.ok(swJs.includes('assets\\/(?:tts|posters|nsfw\\/img)\\/'));
});
