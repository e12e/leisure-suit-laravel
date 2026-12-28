import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { compileStaticBundle } from "../../adapters/browser/web/static-bundle.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const EDGE_DIR = path.join(REPO_ROOT, "adapters", "edge", "cloudflare");

function createMinimalVotesD1(schemaSql) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(schemaSql);
  const runStmt = (sql, params) => sqlite.prepare(sql).run(...params);
  return {
    sqlite,
    prepare(sql) {
      let bound = [];
      return {
        bind(...params) {
          bound = params;
          return this;
        },
        async first() {
          return sqlite.prepare(sql).get(...bound) ?? null;
        },
        async all() {
          return { success: true, results: sqlite.prepare(sql).all(...bound) };
        },
        async run() {
          const info = runStmt(sql, bound);
          return { success: true, meta: { changes: Number(info?.changes || 0) } };
        },
      };
    },
  };
}

test("Edge Worker configuration uses cf CLI (cloudflare.config.ts & vite.config.ts) with no wrangler dependency", () => {
  assert.equal(fs.existsSync(path.join(EDGE_DIR, "cloudflare.config.ts")), true);
  assert.equal(fs.existsSync(path.join(EDGE_DIR, "cloudflare.config.example.ts")), true);
  assert.equal(fs.existsSync(path.join(EDGE_DIR, "vite.config.ts")), true);
  assert.equal(fs.existsSync(path.join(EDGE_DIR, "wrangler.toml")), false);
  assert.equal(fs.existsSync(path.join(EDGE_DIR, "wrangler.example.toml")), false);

  const pkg = JSON.parse(fs.readFileSync(path.join(EDGE_DIR, "package.json"), "utf8"));
  assert.equal(pkg.scripts.dev, "cf dev");
  assert.equal(pkg.scripts.build, "cf build");
  assert.equal(pkg.scripts.deploy, "cf deploy");
  assert.equal(pkg.scripts["deploy:dry-run"], "cf deploy --prebuilt --dry-run");
  assert.ok(pkg.devDependencies.cf, "devDependencies.cf must be declared");
  assert.ok(pkg.devDependencies["@cloudflare/vite-plugin"], "devDependencies.@cloudflare/vite-plugin must be declared");
  assert.equal(pkg.devDependencies.wrangler, undefined, "wrangler dependency must be removed");
});

test("GitHub Actions workflows and static bundle generator deploy through cf CLI", () => {
  const deployEdgeYml = fs.readFileSync(path.join(REPO_ROOT, ".github/workflows/deploy-edge.yml"), "utf8");
  const ciYml = fs.readFileSync(path.join(REPO_ROOT, ".github/workflows/ci.yml"), "utf8");

  assert.equal(/\bwrangler\b/.test(deployEdgeYml), false, "deploy-edge.yml must not invoke wrangler");
  assert.ok(deployEdgeYml.includes("npx cf build"));
  assert.ok(deployEdgeYml.includes("npx cf deploy --prebuilt --dry-run"));
  assert.ok(deployEdgeYml.includes("racket scripts/apply-d1-schema.rkt"));
  assert.ok(deployEdgeYml.includes("npx cf deploy --prebuilt"));

  assert.ok(ciYml.includes("npx cf build"));
  assert.ok(ciYml.includes("npx cf deploy --prebuilt --dry-run"));

  const { files } = compileStaticBundle({
    worldId: "leftys-bar",
    title: "Test Site",
    includeCloudflareWorkflow: true,
    cloudflareProjectName: "my-cf-site",
    state: { world: { id: "leftys-bar", title: "Test Site" }, rooms: [], things: [] },
  });
  const rawCfYml = files[".github/workflows/deploy-cloudflare.yml"];
  const generatedCfYml = typeof rawCfYml === "string" ? rawCfYml : new TextDecoder().decode(rawCfYml);
  assert.equal(/\bwrangler\b/.test(generatedCfYml), false, "generated workflow must use cf CLI");
  assert.ok(generatedCfYml.includes("npx --yes cf@1 deploy ."));
});

test("Operator scripts use cf CLI and dry-run cleanly", () => {
  for (const relPath of [
    "scripts/apply-d1-schema.rkt",
    "scripts/reset-edge-passkeys.rkt",
  ]) {
    const src = fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
    assert.equal(/\bwrangler\b/.test(src), false, `${relPath} must not reference wrangler`);
  }

  if (process.env.LSL_CI_NODE_ONLY !== "1") {
    const useNodeLauncher = process.platform === "win32";
    const d1DryRun = execFileSync(
      useNodeLauncher ? process.execPath : "sh",
      [
        path.join(REPO_ROOT, useNodeLauncher ? "scripts/run-racket.mjs" : "scripts/run-racket.sh"),
        "racket",
        path.join(REPO_ROOT, "scripts/apply-d1-schema.rkt"),
        "--dry-run",
      ],
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
      },
    );
    assert.ok(d1DryRun.includes("database_id=f2f89094-83c5-4f66-81a8-d7c4672baf33"));
    assert.ok(d1DryRun.includes("d1 query f2f89094-83c5-4f66-81a8-d7c4672baf33 --sql"));
  }
});

test("GET and HEAD /api/votes both return 200 with empty body on HEAD", async () => {
  const schemaSql = fs.readFileSync(path.join(EDGE_DIR, "schema.sql"), "utf8");
  const d1 = createMinimalVotesD1(schemaSql);
  try {
    const { default: worker } = await import("../../adapters/edge/cloudflare/src/worker.js");
    const getRes = await worker.fetch(new Request("https://example.test/api/votes", { method: "GET" }), {
      DB: d1,
    });
    assert.equal(getRes.status, 200);
    const bodyText = await getRes.text();
    assert.ok(bodyText.includes('"suggestions"'));

    const headRes = await worker.fetch(new Request("https://example.test/api/votes", { method: "HEAD" }), {
      DB: d1,
    });
    assert.equal(headRes.status, 200);
    assert.equal(await headRes.text(), "");
  } finally {
    d1.sqlite.close();
  }
});
