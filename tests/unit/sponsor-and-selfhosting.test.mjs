import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  renderPublicArticleHtml,
  renderPublicSiteHtml,
} from "../../adapters/edge/cloudflare/src/edge/render.js";
import { buildStaticBundle } from "../../adapters/browser/web/static-bundle.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

test("SSR renderPublicSiteHtml and renderPublicArticleHtml support configurable safe sponsorUrl", () => {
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

  const withSponsor = renderPublicSiteHtml({
    handle: "ada",
    displayName: "Ada",
    slug: "notes",
    title: "Ada Notes",
    worldTemplate: "blog-wiki",
    state: { currentRoom: "wiki-home", things: [sampleRecord], log: [] },
    updatedAt: "2026-12-06T00:00:00Z",
    sponsorUrl: "https://github.com/sponsors/e12e",
  });
  assert.ok(withSponsor.includes('href="https://github.com/sponsors/e12e"'));
  assert.ok(withSponsor.includes(">Sponsor Hosting</a>"));

  const withoutSponsor = renderPublicSiteHtml({
    handle: "ada",
    displayName: "Ada",
    slug: "notes",
    title: "Ada Notes",
    worldTemplate: "blog-wiki",
    state: { currentRoom: "wiki-home", things: [sampleRecord], log: [] },
    updatedAt: "2026-12-06T00:00:00Z",
    sponsorUrl: "",
  });
  assert.equal(withoutSponsor.includes("Sponsor Hosting"), false);

  const articleUnsafeSponsor = renderPublicArticleHtml({
    handle: "ada",
    displayName: "Ada",
    slug: "notes",
    title: "Ada Notes",
    record: sampleRecord,
    allThings: [sampleRecord],
    revisions: [],
    updatedAt: "2026-12-06T00:00:00Z",
    sponsorUrl: "javascript:alert(1)",
  });
  assert.equal(articleUnsafeSponsor.includes("javascript:alert"), false);
  assert.equal(articleUnsafeSponsor.includes("Sponsor Hosting"), false);

  const articleSafeSponsor = renderPublicArticleHtml({
    handle: "ada",
    displayName: "Ada",
    slug: "notes",
    title: "Ada Notes",
    record: sampleRecord,
    allThings: [sampleRecord],
    revisions: [],
    updatedAt: "2026-12-06T00:00:00Z",
    sponsorUrl: "https://github.com/sponsors/e12e",
  });
  assert.ok(articleSafeSponsor.includes('href="https://github.com/sponsors/e12e"'));

  const perSiteOverride = renderPublicSiteHtml({
    handle: "bob",
    displayName: "Bob",
    slug: "bob-wiki",
    title: "Bob Wiki",
    worldTemplate: "blog-wiki",
    state: { currentRoom: "wiki-home", things: [sampleRecord], log: [], sponsorUrl: "https://github.com/sponsors/bob" },
    updatedAt: "2026-12-06T00:00:00Z",
    sponsorUrl: "https://github.com/sponsors/bob",
    sponsorLabel: "Support This Project",
  });
  assert.ok(perSiteOverride.includes('href="https://github.com/sponsors/bob"'));
  assert.ok(perSiteOverride.includes(">Support This Project</a>"));
  assert.equal(perSiteOverride.includes("Sponsor Hosting"), false);

  const bundleWithSponsor = buildStaticBundle({
    worldId: "blog-wiki",
    title: "Bob Wiki",
    slug: "bob-wiki",
    snapshot: {
      currentRoom: "wiki-home",
      things: [sampleRecord],
      sponsorUrl: "https://github.com/sponsors/bob",
    },
  });
  assert.ok(bundleWithSponsor.files["index.html"].includes('href="https://github.com/sponsors/bob"'));
  assert.ok(bundleWithSponsor.files["index.html"].includes(">Support This Project</a>"));
  assert.ok(bundleWithSponsor.files["p/home-note.html"].includes('href="https://github.com/sponsors/bob"'));

  const bundleUnsafeSponsor = buildStaticBundle({
    worldId: "blog-wiki",
    title: "Bob Wiki",
    slug: "bob-wiki",
    snapshot: {
      currentRoom: "wiki-home",
      things: [sampleRecord],
      sponsorUrl: "javascript:alert(1)",
    },
  });
  assert.equal(bundleUnsafeSponsor.files["index.html"].includes("Support This Project"), false);
  assert.equal(bundleUnsafeSponsor.files["index.html"].includes("javascript:alert"), false);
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
