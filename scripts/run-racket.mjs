#!/usr/bin/env node
/**
 * Cross-platform launcher for Racket, Raco, Racks, and tools in the resolved
 * Racket bin directory (Windows, macOS, and Linux).
 *
 * Usage: node scripts/run-racket.mjs <tool> [args...]
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const IS_WIN = process.platform === "win32";
const KNOWN_TOOLS = new Set(["racket", "raco", "racks"]);

function candidateNames(tool) {
  if (!IS_WIN) {
    return [tool];
  }
  const lower = tool.toLowerCase();
  if (lower.endsWith(".exe") || lower.endsWith(".cmd") || lower.endsWith(".bat")) {
    return [tool];
  }
  if (lower === "racket") {
    return ["Racket.exe", "racket.exe", "racket.cmd", "racket.bat", "racket"];
  }
  return [`${tool}.exe`, `${tool}.cmd`, `${tool}.bat`, tool];
}

function isRunnableFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (!IS_WIN) {
      fs.accessSync(filePath, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function findInDir(dir, tool) {
  if (!dir) return null;
  for (const name of candidateNames(tool)) {
    const candidate = path.join(dir, name);
    if (isRunnableFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

function macosRacketDirs() {
  if (process.platform !== "darwin") return [];
  const dirs = [];
  try {
    const entries = fs
      .readdirSync("/Applications", { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name.startsWith("Racket v"))
      .map((e) => e.name)
      .sort()
      .reverse();
    for (const name of entries) {
      const binDir = path.join("/Applications", name, "bin");
      if (fs.existsSync(binDir)) dirs.push(binDir);
    }
  } catch {
    // Ignore unreadable /Applications
  }
  if (fs.existsSync("/Applications/Racket/bin")) {
    dirs.push("/Applications/Racket/bin");
  }
  return dirs;
}

function windowsRacketDirs() {
  if (!IS_WIN) return [];
  const roots = [
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "Programs", "Racket") : null,
    process.env.ProgramFiles ? path.join(process.env.ProgramFiles, "Racket") : null,
    process.env["ProgramFiles(x86)"] ? path.join(process.env["ProgramFiles(x86)"], "Racket") : null,
  ].filter(Boolean);
  const dirs = [];
  for (const root of roots) {
    if (fs.existsSync(root)) dirs.push(root);
    const binDir = path.join(root, "bin");
    if (fs.existsSync(binDir)) dirs.push(binDir);
  }
  return dirs;
}

function pathDirs() {
  return (process.env.PATH || "")
    .split(path.delimiter)
    .map((p) => p.trim())
    .filter(Boolean);
}

function resolveInStandardDirs(tool, allowPath) {
  if (process.env.RACKET_BIN_DIR) {
    const hit = findInDir(process.env.RACKET_BIN_DIR, tool);
    if (hit) return hit;
  }

  if (allowPath) {
    for (const dir of pathDirs()) {
      const hit = findInDir(dir, tool);
      if (hit) return hit;
    }
  }

  for (const dir of macosRacketDirs()) {
    const hit = findInDir(dir, tool);
    if (hit) return hit;
  }

  for (const dir of windowsRacketDirs()) {
    const hit = findInDir(dir, tool);
    if (hit) return hit;
  }

  if (allowPath && !IS_WIN) {
    for (const dir of ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"]) {
      const hit = findInDir(dir, tool);
      if (hit) return hit;
    }
  }

  return null;
}

function resolveTool(tool) {
  const allowPath = KNOWN_TOOLS.has(tool);
  const direct = resolveInStandardDirs(tool, allowPath);
  if (direct) return direct;

  const racketBin = resolveInStandardDirs("racket", true);
  if (racketBin) {
    const racketDir = path.dirname(racketBin);
    if (racketDir !== "/usr/bin" && racketDir !== "/bin") {
      const sibling = findInDir(racketDir, tool);
      if (sibling) return sibling;
    }

    if (tool === "racks") {
      const probe = spawnSync(
        racketBin,
        [
          "-e",
          "(require setup/dirs) (for-each (lambda (d) (when d (displayln (path->string d)))) (list (find-user-console-bin-dir) (find-console-bin-dir)))",
        ],
        { encoding: "utf8" },
      );
      if (probe.status === 0 && probe.stdout) {
        for (const rawDir of probe.stdout.split(/\r?\n/)) {
          const dir = rawDir.trim();
          if (!dir) continue;
          const hit = findInDir(dir, "racks");
          if (hit) return hit;
        }
      }
    }
  }

  return null;
}

function main() {
  const [tool, ...args] = process.argv.slice(2);
  if (!tool) {
    process.stderr.write("Usage: run-racket.mjs <tool> [args...]\n");
    process.exit(2);
  }
  if (tool.includes("/") || tool.includes("\\")) {
    process.stderr.write(`Unsupported tool '${tool}'; expected a plain executable basename\n`);
    process.exit(127);
  }

  const bin = resolveTool(tool);
  if (!bin) {
    if (KNOWN_TOOLS.has(tool)) {
      process.stderr.write(
        `Could not locate '${tool}' on PATH or in RACKET_BIN_DIR / standard Racket install directories\n`,
      );
    } else {
      process.stderr.write(
        `Unsupported tool '${tool}'; expected racket, raco, racks, or a binary in the resolved Racket bin dir\n`,
      );
    }
    process.exit(127);
  }

  const res = spawnSync(bin, args, { stdio: "inherit" });
  if (res.error) {
    process.stderr.write(`${res.error.message}\n`);
    process.exit(127);
  }
  process.exit(res.status ?? 1);
}

main();
