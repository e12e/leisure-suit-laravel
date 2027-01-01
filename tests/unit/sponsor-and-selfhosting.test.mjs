import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { buildStaticBundle } from "../../adapters/browser/web/static-bundle.js";
import { buildTalMetalContext, renderSiteWithTalMetal } from "../../dist/js-entry.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

test("TAL/METAL export supports configurable safe sponsorUrl and strips unsafe schemes", () => {
  const sampleRecord = {
    id: "home-note",
    kind: "wikipage",
    name: "Home Note",
    roomId: "wiki-home",
    description: "Wiki intro.",
    properties: {
      title: "Home Note",
      slug: "home-note",
      body: "## Intro\n\nPlain wiki page.",
      published: true,
    },
  };

  const homeCtxSafe = buildTalMetalContext({
    title: "Bob Wiki",
    staticMode: true,
    isHome: true,
    things: [sampleRecord],
    allThings: [sampleRecord],
    sponsorUrl: "https://github.com/sponsors/bob",
  });
  const homeHtmlSafe = renderSiteWithTalMetal({
    designKey: "corporate-wiki",
    templateName: "wiki-handbook",
    layoutName: homeCtxSafe.layoutName,
    context: homeCtxSafe.context,
  });
  assert.ok(homeHtmlSafe.includes('href="https://github.com/sponsors/bob"'));
  assert.ok(homeHtmlSafe.includes(">Support This Project</a>"));

  const pageCtxSafe = buildTalMetalContext({
    title: "Bob Wiki",
    staticMode: true,
    isHome: false,
    things: [sampleRecord],
    allThings: [sampleRecord],
    record: sampleRecord,
    sponsorUrl: "https://github.com/sponsors/bob",
  });
  const pageHtmlSafe = renderSiteWithTalMetal({
    designKey: "corporate-wiki",
    templateName: "wiki-handbook",
    layoutName: pageCtxSafe.layoutName,
    context: pageCtxSafe.context,
  });
  assert.ok(pageHtmlSafe.includes('href="https://github.com/sponsors/bob"'));

  const homeCtxUnsafe = buildTalMetalContext({
    title: "Bob Wiki",
    staticMode: true,
    isHome: true,
    things: [sampleRecord],
    allThings: [sampleRecord],
    sponsorUrl: "javascript:alert(1)",
  });
  const homeHtmlUnsafe = renderSiteWithTalMetal({
    designKey: "corporate-wiki",
    templateName: "wiki-handbook",
    layoutName: homeCtxUnsafe.layoutName,
    context: homeCtxUnsafe.context,
  });
  assert.equal(homeHtmlUnsafe.includes("Support This Project"), false);
  assert.equal(homeHtmlUnsafe.includes("javascript:alert"), false);

  const sourcePack = buildStaticBundle({
    worldId: "blog-wiki",
    title: "Bob Wiki",
    slug: "bob-wiki",
    snapshot: {
      currentRoom: "wiki-home",
      things: [sampleRecord],
      sponsorUrl: "https://github.com/sponsors/bob",
    },
  });
  assert.ok(Object.hasOwn(sourcePack.files, "snapshot.json"));
  assert.ok(Object.hasOwn(sourcePack.files, "manifest.json"));
  assert.ok(Object.hasOwn(sourcePack.files, "world.lsl"));
});

test("Self-hosting artifacts, FUNDING.yml, cloudflare.config.example.ts, and portable Racket launcher exist and are clean", () => {
  const funding = fs.readFileSync(path.join(repoRoot, ".github/FUNDING.yml"), "utf8");
  assert.ok(funding.includes("github: [e12e]"));

  const cfConfigExample = fs.readFileSync(
    path.join(repoRoot, "adapters/edge/cloudflare/cloudflare.config.example.ts"),
    "utf8",
  );
  assert.ok(cfConfigExample.includes("REPLACE_WITH_YOUR_D1_DATABASE_ID"));
  assert.ok(cfConfigExample.includes('SPONSOR_URL: bindings.text("")'));
  assert.equal(cfConfigExample.includes("f2f89094-83c5-4f66-81a8-d7c4672baf33"), false);

  const selfHostingDoc = fs.readFileSync(path.join(repoRoot, "docs/SELF_HOSTING.md"), "utf8");
  assert.ok(selfHostingDoc.includes("IndexedDB"));
  assert.ok(selfHostingDoc.includes("cloudflare.config.example.ts"));
  assert.ok(selfHostingDoc.includes("cf deploy"));

  const dockerfile = fs.readFileSync(path.join(repoRoot, "Dockerfile"), "utf8");
  assert.ok(dockerfile.includes("adapters/server/main.rkt"));
  assert.ok(dockerfile.includes("--listen-ip"));

  const useNodeLauncher = process.platform === "win32";
  const launcherBin = useNodeLauncher ? process.execPath : "sh";
  const launcherScript = path.join(repoRoot, useNodeLauncher ? "scripts/run-racket.mjs" : "scripts/run-racket.sh");

  if (process.env.LSL_CI_NODE_ONLY === "1") {
    const tmpBinDir = fs.mkdtempSync(path.join(os.tmpdir(), "lsl-racket-stub-"));
    try {
      const stubPath = path.join(tmpBinDir, useNodeLauncher ? "racket.cmd" : "racket");
      const stubBody = useNodeLauncher
        ? "@echo Welcome to Racket stub.\r\n"
        : "#!/bin/sh\necho 'Welcome to Racket stub.'\n";
      fs.writeFileSync(stubPath, stubBody, { mode: 0o755 });
      const versionOut = execFileSync(
        launcherBin,
        [launcherScript, "racket", "--version"],
        { encoding: "utf8", env: { ...process.env, RACKET_BIN_DIR: tmpBinDir } },
      );
      assert.ok(versionOut.includes("Racket"));
    } finally {
      fs.rmSync(tmpBinDir, { recursive: true, force: true });
    }
  } else {
    const versionOut = execFileSync(
      launcherBin,
      [launcherScript, "racket", "--version"],
      { encoding: "utf8" },
    );
    assert.ok(versionOut.includes("Racket"));
  }
});
