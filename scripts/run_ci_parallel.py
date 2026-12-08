#!/usr/bin/env python3
"""Parallel local and GitHub CI runner for Leisure Suit Laravel."""

from __future__ import annotations

import argparse
import concurrent.futures
import glob
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path


def resolve_racket_runner(repo_root: Path) -> list[str]:
    run_racket = repo_root / "scripts" / "run_racket.py"
    if (Path("/Applications/Racket v9.3/bin/racket")).is_file() or run_racket.is_file():
        return [sys.executable, str(run_racket)]
    return []


def run_step(name: str, cmd: list[str], cwd: Path) -> tuple[str, int, float, str]:
    started = time.monotonic()
    res = subprocess.run(
        cmd,
        cwd=cwd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        check=False,
    )
    elapsed = time.monotonic() - started
    return name, res.returncode, elapsed, res.stdout


def run_parallel_stage(
    stage_label: str,
    tasks: list[tuple[str, list[str]]],
    cwd: Path,
    max_workers: int,
) -> bool:
    if not tasks:
        return True
    print(f"[{stage_label}] Running {len(tasks)} task(s) (workers={max_workers})...")
    failed = False
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, min(max_workers, len(tasks)))) as pool:
        future_map = {
            pool.submit(run_step, name, cmd, cwd): name for name, cmd in tasks
        }
        results_by_name: dict[str, tuple[int, float, str]] = {}
        for fut in concurrent.futures.as_completed(future_map):
            name, rc, elapsed, out = fut.result()
            results_by_name[name] = (rc, elapsed, out)
            status = "PASS" if rc == 0 else f"FAIL(rc={rc})"
            print(f"  [{status}] {name} ({elapsed:.2f}s)")
            if rc != 0:
                failed = True

    if failed:
        for name, _cmd in tasks:
            rc, _elapsed, out = results_by_name[name]
            if rc != 0:
                print(f"\n--- {name} output (rc={rc}) ---", file=sys.stderr)
                print(out, file=sys.stderr)
    return not failed


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Run local CI checks concurrently across Racket, Node, and E2E stages."
    )
    parser.add_argument(
        "--node-only",
        action="store_true",
        help="Run only the Node smoke/unit/Gherkin/edge stage (assumes dist/ already exists).",
    )
    parser.add_argument(
        "--skip-e2e",
        action="store_true",
        help="Skip tests/e2e/runner.mjs (used by environments without Chromium).",
    )
    parser.add_argument(
        "--jobs",
        "-j",
        type=int,
        default=max(2, min(8, os.cpu_count() or 4)),
        help="Max worker concurrency per stage.",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    repo_root = Path(__file__).resolve().parent.parent
    node_exe = shutil.which("node") or "node"
    py_exe = sys.executable
    started_all = time.monotonic()

    if not args.node_only:
        racket_prefix = resolve_racket_runner(repo_root)
        racket_cores = str(max(2, min(8, os.cpu_count() or 4)))
        racks_targets = [
            "core/tracker.rkt",
            "core/lsl-compiler.rkt",
            "examples/leftys-crud-bar.lsl",
            "examples/blog-wiki.lsl",
            "examples/tiny-linkedin.lsl",
            "examples/rss-reader.lsl",
            "examples/chirper.lsl",
            "examples/client-homepage.lsl",
            "examples/webapp-tutorial.lsl",
            "examples/oregon-trail.lsl",
            "examples/where-in-the-world-is-larry.lsl",
        ]
        stage1_tasks: list[tuple[str, list[str]]] = [
            ("hygiene", [py_exe, "scripts/check_repo_hygiene.py", "--all-history"]),
            ("assets", [py_exe, "scripts/check_assets.py"]),
            (
                "racket-tests",
                [*racket_prefix, "raco", "test", "-j", racket_cores, "tests/"],
            ),
            (
                "racks-check",
                [*racket_prefix, "racket", "scripts/check_racks.rkt", *racks_targets],
            ),
            ("tutorial-snippets", [py_exe, "scripts/check_tutorial_snippets.py"]),
            ("build-browser", [py_exe, "scripts/build_browser.py"]),
        ]
        if not run_parallel_stage("stage-1", stage1_tasks, repo_root, args.jobs):
            total = time.monotonic() - started_all
            print(f"[ci-fast] Stage 1 failed after {total:.2f}s", file=sys.stderr)
            return 1

    unit_files = sorted(glob.glob(str(repo_root / "tests" / "unit" / "*.test.mjs")))
    stage2_tasks: list[tuple[str, list[str]]] = [
        ("smoke-browser", [node_exe, "scripts/smoke_browser_bundle.mjs"]),
        ("smoke-v2-worlds", [node_exe, "scripts/smoke_v2_worlds.mjs"]),
        ("stage-smoke", [node_exe, "tests/test-stage-smoke.mjs"]),
        ("tracker-mod", [node_exe, "tests/test-tracker-mod.mjs"]),
        ("gherkin", [node_exe, "tests/gherkin/runner.mjs"]),
        ("unit-tests", [node_exe, "--test", *unit_files]),
        ("edge-worker", [node_exe, "scripts/test_edge_worker.mjs"]),
    ]
    if not args.skip_e2e:
        stage2_tasks.append(("e2e", [node_exe, "tests/e2e/runner.mjs"]))

    ok2 = run_parallel_stage("stage-2", stage2_tasks, repo_root, args.jobs)
    total = time.monotonic() - started_all
    if not ok2:
        print(f"[ci-fast] Stage 2 failed after {total:.2f}s", file=sys.stderr)
        return 1

    print(f"[ci-fast] All stages passed in {total:.2f}s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
