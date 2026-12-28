import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const DIST_ENTRY = path.join(REPO_ROOT, "dist", "js-entry.js");

function runNodeScript(relScriptPath) {
  const absScript = path.join(REPO_ROOT, relScriptPath);
  return new Promise((resolve, reject) => {
    const chunks = [];
    const child = spawn(process.execPath, [absScript], {
      cwd: REPO_ROOT,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));
    child.on("error", reject);
    child.on("close", (code, signal) => {
      resolve({
        code: code ?? (signal ? 128 : 1),
        output: Buffer.concat(chunks).toString("utf8"),
      });
    });
  });
}

function requireDistOrSkip(t, label) {
  if (fs.existsSync(DIST_ENTRY)) {
    return true;
  }
  if (process.env.CI === "true" || process.env.LSL_REQUIRE_DIST === "1") {
    assert.fail(`${label} requires dist/js-entry.js; run 'mise run build-browser' first`);
  }
  t.skip("dist/js-entry.js not built; run 'mise run build-browser' before integration tests");
  return false;
}

test("Edge Worker integration suite (scripts/test_edge_worker.mjs)", async (t) => {
  if (!requireDistOrSkip(t, "test_edge_worker.mjs")) return;
  const res = await runNodeScript("scripts/test_edge_worker.mjs");
  assert.equal(res.code, 0, `scripts/test_edge_worker.mjs failed (rc=${res.code}):\n${res.output}`);
});

test("Browser ES6 bundle smoke suite (scripts/smoke_browser_bundle.mjs)", async (t) => {
  if (!requireDistOrSkip(t, "smoke_browser_bundle.mjs")) return;
  const res = await runNodeScript("scripts/smoke_browser_bundle.mjs");
  assert.equal(res.code, 0, `scripts/smoke_browser_bundle.mjs failed (rc=${res.code}):\n${res.output}`);
});
