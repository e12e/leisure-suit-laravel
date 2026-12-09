#!/usr/bin/env node
/** Zero-dependency Node 24 Stage 2 CI runner (replaces run_ci_parallel.py --node-only). */

import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

function parseArgs(argv) {
  let skipE2e = false;
  let jobs = Math.max(2, Math.min(8, os.cpus().length || 4));

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--skip-e2e") {
      skipE2e = true;
    } else if (arg === "--jobs" || arg === "-j") {
      const next = argv[i + 1];
      if (!next || !/^[1-9]\d*$/.test(next)) {
        throw new Error(`${arg} requires a positive integer argument`);
      }
      jobs = Number.parseInt(next, 10);
      i += 1;
    } else if (arg.startsWith("--jobs=")) {
      const raw = arg.slice(7);
      if (!/^[1-9]\d*$/.test(raw)) {
        throw new Error(`Invalid --jobs value: ${raw}`);
      }
      jobs = Number.parseInt(raw, 10);
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/run_ci_node.mjs [--skip-e2e] [--jobs N|-j N]"
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { skipE2e, jobs };
}

function listUnitTestFiles(repoRoot) {
  const unitDir = path.join(repoRoot, "tests", "unit");
  try {
    return readdirSync(unitDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".test.mjs"))
      .map((entry) => path.posix.join("tests", "unit", entry.name))
      .sort();
  } catch {
    return [];
  }
}

function runStep(name, cmd, cwd) {
  return new Promise((resolve) => {
    const started = performance.now();
    const chunks = [];
    const child = spawn(cmd[0], cmd.slice(1), {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });

    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));

    child.on("error", (err) => {
      const elapsed = (performance.now() - started) / 1000;
      const msg = err instanceof Error ? err.message : String(err);
      resolve({ name, rc: 1, elapsed, out: msg });
    });

    child.on("close", (code, signal) => {
      const elapsed = (performance.now() - started) / 1000;
      const rc = code !== null ? code : signal ? 128 : 1;
      const out = Buffer.concat(chunks).toString("utf8");
      resolve({ name, rc, elapsed, out });
    });
  });
}

async function runParallelStage(stageLabel, tasks, cwd, maxWorkers) {
  if (tasks.length === 0) {
    return true;
  }

  const workers = Math.max(1, Math.min(maxWorkers, tasks.length));
  console.log(`[${stageLabel}] Running ${tasks.length} task(s) (workers=${workers})...`);

  const resultsByName = new Map();
  let failed = false;
  let nextIndex = 0;

  async function worker() {
    while (true) {
      const idx = nextIndex;
      if (idx >= tasks.length) {
        return;
      }
      nextIndex += 1;
      const [name, cmd] = tasks[idx];
      const result = await runStep(name, cmd, cwd);
      resultsByName.set(name, result);
      const status = result.rc === 0 ? "PASS" : `FAIL(rc=${result.rc})`;
      console.log(`  [${status}] ${name} (${result.elapsed.toFixed(2)}s)`);
      if (result.rc !== 0) {
        failed = true;
      }
    }
  }

  await Promise.all(Array.from({ length: workers }, () => worker()));

  if (failed) {
    for (const [name] of tasks) {
      const result = resultsByName.get(name);
      if (result && result.rc !== 0) {
        process.stderr.write(`\n--- ${name} output (rc=${result.rc}) ---\n`);
        process.stderr.write(`${result.out}\n`);
      }
    }
  }

  return !failed;
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${msg}\n`);
    return 2;
  }

  const startedAll = performance.now();
  const nodeExe = process.execPath;
  const unitFiles = listUnitTestFiles(REPO_ROOT);

  const stage2Tasks = [
    ["smoke-browser", [nodeExe, "scripts/smoke_browser_bundle.mjs"]],
    ["smoke-v2-worlds", [nodeExe, "scripts/smoke_v2_worlds.mjs"]],
    ["stage-smoke", [nodeExe, "tests/test-stage-smoke.mjs"]],
    ["tracker-mod", [nodeExe, "tests/test-tracker-mod.mjs"]],
    ["gherkin", [nodeExe, "tests/gherkin/runner.mjs"]],
    ["unit-tests", [nodeExe, "--test", ...unitFiles]],
    ["edge-worker", [nodeExe, "scripts/test_edge_worker.mjs"]],
  ];

  if (!options.skipE2e) {
    stage2Tasks.push(["e2e", [nodeExe, "tests/e2e/runner.mjs"]]);
  }

  const ok = await runParallelStage("stage-2", stage2Tasks, REPO_ROOT, options.jobs);
  const total = (performance.now() - startedAll) / 1000;
  if (!ok) {
    process.stderr.write(`[ci-fast] Stage 2 failed after ${total.toFixed(2)}s\n`);
    return 1;
  }

  console.log(`[ci-fast] All stages passed in ${total.toFixed(2)}s`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    process.stderr.write(`${err instanceof Error ? err.stack || err.message : String(err)}\n`);
    process.exit(1);
  }
);
