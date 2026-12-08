import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as assertions from "./lib/assertions.mjs";
import * as cli from "./lib/cli-lsl.mjs";
import { closePooledBrowserSessions, setBrowserPoolEnabled } from "./lib/browser-harness.mjs";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const SUITES_DIR = path.join(THIS_DIR, "suites");

const EXPECTED_ALL_SUITES = [
  "lsl-ir-bundle",
  "mobile-wiki-ux",
  "edge-byok-deploy",
  "tier3-pairwise",
  "tier4-workloads",
];

function parseListFlag(values, rawArg, flagName) {
  const parts = String(rawArg).split(",");
  if (parts.some((p) => p.trim() === "")) {
    throw new Error(`${flagName} requires non-empty comma-separated values (got '${rawArg}')`);
  }
  for (const part of parts) {
    values.push(part.trim());
  }
}

function writeStream(stream, text) {
  const payload = text.endsWith("\n") ? text : `${text}\n`;
  return new Promise((resolve, reject) => {
    stream.write(payload, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

function parseCliArgs(argv) {
  const opts = {
    tiers: [],
    areas: [],
    features: [],
    selfCheck: false,
    list: false,
    json: false,
    strictCoverage: false,
    jobs: null,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--self-check") {
      opts.selfCheck = true;
    } else if (arg === "--list") {
      opts.list = true;
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--strict-coverage") {
      opts.strictCoverage = true;
    } else if (arg === "--jobs" || arg === "-j" || arg.startsWith("--jobs=")) {
      const val = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[++i];
      const n = Number(val);
      if (!val || !Number.isInteger(n) || n < 1) {
        throw new Error(`Invalid --jobs value: ${val} (expected positive integer)`);
      }
      opts.jobs = n;
    } else if (arg === "--tier" || arg.startsWith("--tier=")) {
      const val = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[++i];
      if (!val) throw new Error("--tier requires a value");
      const raw = [];
      parseListFlag(raw, val, "--tier");
      for (const item of raw) {
        const n = Number(item);
        if (!Number.isInteger(n) || !assertions.VALID_TIERS.has(n)) {
          throw new Error(`Invalid tier: ${item} (expected 1..4)`);
        }
        opts.tiers.push(n);
      }
    } else if (arg === "--area" || arg.startsWith("--area=")) {
      const val = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[++i];
      if (!val) throw new Error("--area requires a value");
      parseListFlag(opts.areas, val, "--area");
    } else if (arg === "--feature" || arg.startsWith("--feature=")) {
      const val = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[++i];
      if (!val) throw new Error("--feature requires a value");
      const raw = [];
      parseListFlag(raw, val, "--feature");
      for (const item of raw) {
        const n = Number(item);
        if (!Number.isInteger(n) || n < assertions.MIN_FEATURE || n > assertions.MAX_FEATURE) {
          throw new Error(`Invalid feature: ${item} (expected 1..25)`);
        }
        opts.features.push(n);
      }
    } else if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }
  if (opts.strictCoverage && !opts.selfCheck && !opts.help) {
    throw new Error("--strict-coverage requires --self-check");
  }
  return opts;
}

function discoverSuiteFiles() {
  if (!fs.existsSync(SUITES_DIR)) {
    return [];
  }
  return fs
    .readdirSync(SUITES_DIR, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith(".e2e.mjs"))
    .map((d) => d.name)
    .sort()
    .map((name) => ({
      area: name.replace(/\.e2e\.mjs$/, ""),
      filePath: path.join(SUITES_DIR, name),
    }));
}

async function loadAllSuites() {
  const discovered = discoverSuiteFiles();
  const allTests = [];
  const loadedAreas = [];
  const seenIds = new Set();

  for (const { area, filePath } of discovered) {
    const mod = await import(pathToFileURL(filePath).href);
    if (typeof mod.registerTests !== "function") {
      throw new Error(`Suite ${area}.e2e.mjs must export registerTests(suite)`);
    }
    const registry = assertions.createSuiteRegistry(area);
    await mod.registerTests(registry);
    const suiteTests = registry.getTests();
    for (const t of suiteTests) {
      if (seenIds.has(t.id)) {
        throw new Error(`Duplicate test id '${t.id}' across suites`);
      }
      seenIds.add(t.id);
      allTests.push(t);
    }
    loadedAreas.push(area);
  }

  return { loadedAreas, allTests };
}

function computeSummaryCounts(tests) {
  const byTier = { 1: 0, 2: 0, 3: 0, 4: 0 };
  const byFeature = {};
  const byArea = {};
  for (const t of tests) {
    byTier[t.tier] = (byTier[t.tier] || 0) + 1;
    byArea[t.area] = (byArea[t.area] || 0) + 1;
    for (const f of t.features) {
      if (!byFeature[f]) {
        byFeature[f] = { total: 0, 1: 0, 2: 0, 3: 0, 4: 0 };
      }
      byFeature[f].total += 1;
      byFeature[f][t.tier] += 1;
    }
  }
  return {
    total: tests.length,
    byTier,
    byFeature,
    byArea,
  };
}

function collectE2eFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectE2eFiles(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out.sort();
}

function checkHostPathsInE2e() {
  const violations = [];
  for (const filePath of collectE2eFiles(THIS_DIR)) {
    const text = fs.readFileSync(filePath, "utf8");
    const lines = text.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx += 1) {
      if (cli.HOST_PATH_RE.test(lines[idx])) {
        violations.push(`${path.relative(cli.REPO_ROOT, filePath)}:${idx + 1}`);
      }
    }
  }
  return violations;
}

function filterTests(tests, opts) {
  const tierSet = opts.tiers.length > 0 ? new Set(opts.tiers) : null;
  const areaSet = opts.areas.length > 0 ? new Set(opts.areas) : null;
  const featSet = opts.features.length > 0 ? new Set(opts.features) : null;
  return tests.filter((t) => {
    if (tierSet && !tierSet.has(t.tier)) return false;
    if (areaSet && !areaSet.has(t.area)) return false;
    if (featSet && !t.features.some((f) => featSet.has(f))) return false;
    return true;
  });
}

async function runSelfCheck(opts) {
  const errors = [];
  let loadedAreas = [];
  let allTests = [];

  try {
    const loaded = await loadAllSuites();
    loadedAreas = loaded.loadedAreas;
    allTests = loaded.allTests;
  } catch (err) {
    errors.push(`Suite loading failed: ${err.message}`);
  }

  if (loadedAreas.length === 0) {
    errors.push("No suite files (*.e2e.mjs) discovered under tests/e2e/suites/");
  }

  const summary = computeSummaryCounts(allTests);
  const allFiveExist = EXPECTED_ALL_SUITES.every((a) => loadedAreas.includes(a));
  const strict = opts.strictCoverage || allFiveExist;

  // Check >=5 Tier 1 and >=5 Tier 2 for every feature that appears in Tier 1/2
  const loadedFeatures = Object.keys(summary.byFeature).map(Number).sort((a, b) => a - b);
  for (const f of loadedFeatures) {
    const counts = summary.byFeature[f];
    if ((counts[1] || 0) < 5) {
      errors.push(`Feature ${f} has ${counts[1] || 0} Tier 1 tests (minimum 5 required)`);
    }
    if ((counts[2] || 0) < 5) {
      errors.push(`Feature ${f} has ${counts[2] || 0} Tier 2 tests (minimum 5 required)`);
    }
  }

  if (strict) {
    for (let f = assertions.MIN_FEATURE; f <= assertions.MAX_FEATURE; f += 1) {
      const counts = summary.byFeature[f];
      if (!counts) {
        errors.push(`Strict coverage: Feature ${f} has 0 tests`);
      }
    }
    if ((summary.byTier[3] || 0) < 25) {
      errors.push(`Strict coverage: Tier 3 has ${summary.byTier[3] || 0} tests (minimum 25 required)`);
    }
    if ((summary.byTier[4] || 0) < 13) {
      errors.push(`Strict coverage: Tier 4 has ${summary.byTier[4] || 0} tests (minimum 13 required)`);
    }
    if (summary.total < 288) {
      errors.push(`Strict coverage: Total tests ${summary.total} < 288 minimum`);
    }
  }

  const hostPathViolations = checkHostPathsInE2e();
  if (hostPathViolations.length > 0) {
    errors.push(`Host-path literals found in tests/e2e/: ${hostPathViolations.join(", ")}`);
  }

  let cliSmoke = null;
  try {
    cliSmoke = await cli.dryRunSmoke();
  } catch (err) {
    errors.push(`cli-lsl dryRunSmoke failed: ${err.message}`);
  }

  let browserSmoke = null;
  try {
    const browser = await import("./lib/browser-harness.mjs");
    browserSmoke = await browser.dryRunSmoke();
  } catch (err) {
    errors.push(`browser-harness dryRunSmoke failed: ${err.message}`);
  }

  let edgeSmoke = null;
  try {
    const edge = await import("./lib/edge-harness.mjs");
    edgeSmoke = await edge.dryRunSmoke();
  } catch (err) {
    errors.push(`edge-harness dryRunSmoke failed: ${err.message}`);
  }

  const smoke = {
    ...(cliSmoke || {}),
    cli: cliSmoke,
    browser: browserSmoke,
    edge: edgeSmoke,
  };

  const ok = errors.length === 0;
  const report = {
    ok,
    mode: "self-check",
    strictCoverage: strict,
    loadedAreas,
    totals: {
      total: summary.total,
      loadedFeatures: loadedFeatures.length,
    },
    byTier: summary.byTier,
    byArea: summary.byArea,
    byFeature: summary.byFeature,
    hostPathClean: hostPathViolations.length === 0,
    smoke,
    errors,
  };

  const reportFile = process.env.LSL_E2E_REPORT_FILE;
  if (reportFile) {
    fs.writeFileSync(reportFile, JSON.stringify(report, null, 2), "utf8");
  }
  if (opts.json) {
    if (!reportFile) {
      await writeStream(process.stdout, JSON.stringify(report, null, 2));
    }
  } else {
    const lines = [
      `Self-check: ${ok ? "PASS" : "FAIL"} (${summary.total} tests across ${loadedAreas.length} suite(s), ${loadedFeatures.length} feature(s))`,
    ];
    await writeStream(process.stdout, lines.join("\n"));
    if (!ok) {
      await writeStream(process.stderr, errors.map((e) => `  - ${e}`).join("\n"));
    }
  }
  process.exitCode = ok ? 0 : 1;
}

async function runList(opts) {
  const { loadedAreas, allTests } = await loadAllSuites();
  const selected = filterTests(allTests, opts);
  const summary = computeSummaryCounts(selected);
  const metadata = selected.map((t) => ({
    id: t.id,
    area: t.area,
    tier: t.tier,
    feature: t.feature,
    features: t.features,
    title: t.title,
    tags: t.tags,
  }));

  if (opts.json) {
    await writeStream(
      process.stdout,
      JSON.stringify(
        {
          ok: true,
          mode: "list",
          loadedAreas,
          totals: { total: summary.total },
          byTier: summary.byTier,
          byArea: summary.byArea,
          byFeature: summary.byFeature,
          tests: metadata,
        },
        null,
        2,
      ),
    );
  } else {
    const lines = [`Registered E2E tests (${selected.length}):`];
    for (const t of metadata) {
      lines.push(`  [T${t.tier}][${t.area}][F${t.features.join(",")}] ${t.id}: ${t.title}`);
    }
    await writeStream(process.stdout, lines.join("\n"));
  }
  process.exitCode = 0;
}

async function runAreaWorker(area, opts, staged = null) {
  const repDir = fs.mkdtempSync(path.join(os.tmpdir(), "lsl-e2e-rep-"));
  const repPath = path.join(repDir, `${area}.json`);
  const args = [path.join(THIS_DIR, "runner.mjs"), "--jobs", "1", "--json", "--area", area];
  if (opts.tiers.length > 0) {
    args.push("--tier", opts.tiers.join(","));
  }
  if (opts.features.length > 0) {
    args.push("--feature", opts.features.join(","));
  }
  const childEnv = {
    ...process.env,
    LSL_E2E_POOL: "1",
    LSL_E2E_REPORT_FILE: repPath,
    ...(staged
      ? {
          LSL_E2E_STAGED_DIR: staged.stageDir,
          LSL_E2E_ADDON_DIR: staged.addonDir,
        }
      : {}),
  };
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: childEnv,
    });
    const stdoutChunks = [];
    const stderrChunks = [];
    child.stdout.on("data", (c) => stdoutChunks.push(c));
    child.stderr.on("data", (c) => stderrChunks.push(c));
    child.on("close", (code, signal) => {
      const stdoutText = Buffer.concat(stdoutChunks).toString("utf8").trim();
      const stderrText = Buffer.concat(stderrChunks).toString("utf8").trim();
      let parsed = null;
      if (fs.existsSync(repPath)) {
        try {
          parsed = JSON.parse(fs.readFileSync(repPath, "utf8"));
        } catch {
          parsed = null;
        }
      }
      if (!parsed && stdoutText) {
        const jsonStart = stdoutText.indexOf("{");
        if (jsonStart >= 0) {
          try {
            parsed = JSON.parse(stdoutText.slice(jsonStart));
          } catch {
            parsed = null;
          }
        }
      }
      try {
        fs.rmSync(repDir, { recursive: true, force: true });
      } catch {}
      resolve({ area, code, signal, parsed, stderrText });
    });
  });
}

async function runTests(opts) {
  const startAll = Date.now();
  const { loadedAreas, allTests } = await loadAllSuites();
  const selected = filterTests(allTests, opts);

  if (selected.length === 0) {
    const emptyReport = {
      ok: false,
      mode: "run",
      loadedAreas,
      totals: { total: 0, passed: 0, failed: 0, durationMs: 0 },
      byTier: { 1: 0, 2: 0, 3: 0, 4: 0 },
      byFeature: {},
      results: [],
      failures: [{ id: "RUNNER", error: "No tests matched selection filters" }],
    };
    if (opts.json) {
      await writeStream(process.stdout, JSON.stringify(emptyReport, null, 2));
    } else {
      await writeStream(process.stderr, "No tests matched selection filters.");
    }
    process.exitCode = 1;
    return;
  }

  const matchedAreas = [...new Set(selected.map((t) => t.area))];
  const cpuCount = typeof os.availableParallelism === "function" ? os.availableParallelism() : 4;
  const maxJobs =
    opts.jobs !== null
      ? Math.min(opts.jobs, matchedAreas.length)
      : Math.min(matchedAreas.length, 6, Math.max(1, cpuCount - 1));

  const results = [];
  const failures = [];

  if (maxJobs <= 1 || matchedAreas.length <= 1) {
    setBrowserPoolEnabled(true);
    try {
      for (const t of selected) {
        const started = Date.now();
        try {
          await t.fn({
            area: t.area,
            tier: t.tier,
            feature: t.feature,
            features: t.features,
            assert: assertions,
            cli,
          });
          results.push({
            id: t.id,
            area: t.area,
            tier: t.tier,
            feature: t.feature,
            features: t.features,
            title: t.title,
            status: "pass",
            durationMs: Date.now() - started,
          });
        } catch (err) {
          const errMsg = err && err.message ? String(err.message) : String(err);
          const stackLines =
            err && typeof err.stack === "string"
              ? err.stack.split(/\r?\n/).slice(0, 5).join("\n")
              : "";
          const failureRecord = {
            id: t.id,
            area: t.area,
            tier: t.tier,
            feature: t.feature,
            features: t.features,
            title: t.title,
            status: "fail",
            durationMs: Date.now() - started,
            error: errMsg,
            stack: stackLines,
          };
          results.push(failureRecord);
          failures.push({
            id: t.id,
            feature: t.feature,
            features: t.features,
            tier: t.tier,
            area: t.area,
            title: t.title,
            error: errMsg,
          });
        }
      }
    } finally {
      await closePooledBrowserSessions();
    }
  } else {
    const heavyPriority = new Set(["lsl-ir-bundle", "tier3-pairwise", "tier4-workloads"]);
    const countByArea = new Map();
    for (const t of selected) {
      countByArea.set(t.area, (countByArea.get(t.area) || 0) + 1);
    }
    const queue = [...matchedAreas].sort((a, b) => {
      const aHeavy = heavyPriority.has(a) ? 1 : 0;
      const bHeavy = heavyPriority.has(b) ? 1 : 0;
      if (aHeavy !== bHeavy) return bHeavy - aHeavy;
      return (countByArea.get(b) || 0) - (countByArea.get(a) || 0);
    });
    const workerOutputs = new Map();
    const staged = await cli.getStagedRacketEnv();
    try {
      const workers = Array.from({ length: maxJobs }, async () => {
        while (queue.length > 0) {
          const area = queue.shift();
          if (!area) break;
          const out = await runAreaWorker(area, opts, staged);
          workerOutputs.set(area, out);
        }
      });
      await Promise.all(workers);
    } finally {
      cli.cleanupStagedRacket();
    }

    const resultsById = new Map();
    for (const area of matchedAreas) {
      const out = workerOutputs.get(area);
      if (out?.parsed && Array.isArray(out.parsed.results)) {
        for (const r of out.parsed.results) {
          resultsById.set(r.id, r);
        }
      } else {
        failures.push({
          id: `WORKER_${area}`,
          feature: 0,
          features: [],
          tier: 0,
          area,
          title: `Worker for area '${area}' exited abnormally (code=${out?.code}, signal=${out?.signal})`,
          error: out?.stderrText || "Worker produced no valid JSON report",
        });
      }
    }

    for (const t of selected) {
      const r = resultsById.get(t.id);
      if (r) {
        results.push(r);
        if (r.status !== "pass") {
          failures.push({
            id: r.id,
            feature: r.feature,
            features: r.features,
            tier: r.tier,
            area: r.area,
            title: r.title,
            error: r.error || "Test failed",
          });
        }
      } else if (!failures.some((f) => f.area === t.area && f.id.startsWith("WORKER_"))) {
        const missingFail = {
          id: t.id,
          area: t.area,
          tier: t.tier,
          feature: t.feature,
          features: t.features,
          title: t.title,
          status: "fail",
          durationMs: 0,
          error: "Missing test result from parallel area worker",
        };
        results.push(missingFail);
        failures.push({
          id: t.id,
          feature: t.feature,
          features: t.features,
          tier: t.tier,
          area: t.area,
          title: t.title,
          error: missingFail.error,
        });
      }
    }
  }

  const passed = results.filter((r) => r.status === "pass").length;
  const failed = failures.length;
  const summary = computeSummaryCounts(selected);
  const ok = failed === 0;

  const report = {
    ok,
    mode: "run",
    loadedAreas,
    totals: {
      total: selected.length,
      passed,
      failed,
      durationMs: Date.now() - startAll,
    },
    byTier: summary.byTier,
    byFeature: summary.byFeature,
    results,
    failures,
  };

  const reportFile = process.env.LSL_E2E_REPORT_FILE;
  if (reportFile) {
    fs.writeFileSync(reportFile, JSON.stringify(report, null, 2), "utf8");
  }
  if (opts.json) {
    if (!reportFile) {
      await writeStream(process.stdout, JSON.stringify(report, null, 2));
    }
  } else {
    await writeStream(
      process.stdout,
      `E2E Run: ${passed}/${selected.length} passed, ${failed} failed (${report.totals.durationMs}ms)`,
    );
    if (failures.length > 0) {
      await writeStream(
        process.stderr,
        failures
          .map((f) => `  FAIL [${f.id}][T${f.tier}][F${f.feature}] ${f.title}: ${f.error}`)
          .join("\n"),
      );
    }
  }

  process.exitCode = ok ? 0 : 1;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    await writeStream(
      process.stdout,
      [
        "Usage: node tests/e2e/runner.mjs [options]",
        "  --tier <1|2|3|4>        Filter by tier (repeatable or comma-separated)",
        "  --area <name>           Filter by suite area name (repeatable or comma-separated)",
        "  --feature <1..25>       Filter by feature number (repeatable or comma-separated)",
        "  --jobs, -j <N>          Parallel suite workers (1 disables multi-process sharding)",
        "  --list                  List registered tests without running them",
        "  --self-check            Validate suite registration, coverage, hygiene, and harness smoke",
        "  --strict-coverage       Enforce full 25-feature / >=288-test threshold in --self-check",
        "  --json                  Output structured JSON report",
      ].join("\n"),
    );
    process.exitCode = 0;
    return;
  }
  if (opts.selfCheck) {
    await runSelfCheck(opts);
    return;
  }
  if (opts.list) {
    await runList(opts);
    return;
  }
  await runTests(opts);
}

main().catch(async (err) => {
  await writeStream(process.stderr, err?.stack || err?.message || String(err));
  process.exitCode = 1;
});
