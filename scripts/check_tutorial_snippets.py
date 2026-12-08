#!/usr/bin/env python3
"""Verify that every fenced #lang lsl block in docs/tutorial/*.md compiles.

Each extracted snippet is compiled and instantiated under both:
1. Native Racket (`#lang lsl` -> `world-spec` + `(make-world-state)`)
2. RacketScript (`racks -t plain -n -d ...`)

Uses Python 3 standard library only and an isolated PLTADDONDIR staging tree
so verification works cleanly in CI and git worktrees.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import os
import re
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

FENCE_OPEN_RE = re.compile(r"^ {0,3}(`{3,}|~{3,})\s*([^\s`~]*)(.*)$")


class SnippetParseError(Exception):
    """Raised when a markdown file contains malformed fenced code blocks."""


@dataclass(frozen=True)
class Snippet:
    rel_path: str
    index_in_file: int
    start_line: int
    code: str


def find_racket_exe() -> str:
    mac_racket = Path("/Applications/Racket v9.3/bin/racket")
    if mac_racket.is_file():
        return str(mac_racket)
    found = shutil.which("racket")
    if found:
        return found
    raise FileNotFoundError("Could not locate racket executable")


def find_racks_cmd(racket_exe: str) -> list[str]:
    res = subprocess.run(
        [
            racket_exe,
            "-e",
            "(require setup/dirs) "
            "(for-each (lambda (d) (when d (displayln (path->string d)))) "
            "(list (find-user-console-bin-dir) (find-console-bin-dir)))",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    if res.returncode == 0:
        for line in res.stdout.splitlines():
            d = line.strip()
            if not d:
                continue
            candidate = Path(d) / "racks"
            if candidate.is_file():
                return [str(candidate)]
    found = shutil.which("racks")
    if found:
        return [found]
    return [racket_exe, "-l-", "racketscript/compiler/main.rkt"]


def build_staged_env(racket_exe: str, stage_root: Path, addon_tmp: Path) -> dict[str, str]:
    """Point the `lsl` collection at `stage_root` in an isolated PLTADDONDIR."""
    env = os.environ.copy()
    info_res = subprocess.run(
        [
            racket_exe,
            "-e",
            "(require setup/dirs) "
            "(displayln (path->string (find-system-path (quote addon-dir)))) "
            "(displayln (path->string (find-user-links-file))) "
            "(displayln (version))",
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    lines = [line.strip() for line in info_res.stdout.splitlines() if line.strip()]
    if len(lines) < 3:
        raise RuntimeError("Unexpected output from Racket setup/dirs query")

    real_addon = Path(lines[0])
    real_links = Path(lines[1])
    racket_ver = lines[2]

    real_ver_dir = real_addon / racket_ver
    temp_ver_dir = addon_tmp / racket_ver
    temp_ver_dir.mkdir(parents=True, exist_ok=True)
    if real_ver_dir.is_dir():
        for item in real_ver_dir.iterdir():
            if item.name != "links.rktd":
                (temp_ver_dir / item.name).symlink_to(item)

    temp_links = temp_ver_dir / "links.rktd"
    stage_str = str(stage_root.resolve())
    rewrite_expr = (
        "(define real-links (vector-ref (current-command-line-arguments) 0)) "
        "(define temp-links (vector-ref (current-command-line-arguments) 1)) "
        "(define stage-path (vector-ref (current-command-line-arguments) 2)) "
        "(define entries "
        "  (if (file-exists? real-links) "
        "      (call-with-input-file real-links read) "
        "      (quote ()))) "
        "(define filtered "
        "  (filter (lambda (e) (not (and (pair? e) (equal? (car e) \"lsl\")))) "
        "          (if (list? entries) entries (quote ())))) "
        "(define updated "
        "  (append filtered (list (list \"lsl\" (string->bytes/utf-8 stage-path))))) "
        "(call-with-output-file temp-links "
        "  (lambda (out) (write updated out) (newline out)) "
        "  #:exists (quote truncate/replace))"
    )
    subprocess.run(
        [racket_exe, "-e", rewrite_expr, "--", str(real_links), str(temp_links), stage_str],
        capture_output=True,
        text=True,
        check=True,
    )
    env["PLTADDONDIR"] = str(addon_tmp)
    return env


def stage_sources(repo_root: Path, stage_root: Path) -> None:
    """Copy core/, lang/, and info.rkt into an isolated staging directory."""
    ignore = shutil.ignore_patterns("compiled", "*.zo", "*.dep", "*.js", ".DS_Store")
    for rel in ("core", "lang"):
        src = repo_root / rel
        if not src.is_dir():
            raise FileNotFoundError(f"Missing required directory: {src}")
        shutil.copytree(src, stage_root / rel, ignore=ignore, dirs_exist_ok=True)
    info_rkt = repo_root / "info.rkt"
    if not info_rkt.is_file():
        raise FileNotFoundError(f"Missing required file: {info_rkt}")
    shutil.copy2(info_rkt, stage_root / "info.rkt")


def extract_snippets_from_file(md_path: Path, repo_root: Path) -> list[Snippet]:
    rel_path = (
        md_path.relative_to(repo_root).as_posix()
        if md_path.is_relative_to(repo_root)
        else str(md_path)
    )
    text = md_path.read_text(encoding="utf-8")
    lines = text.splitlines()

    snippets: list[Snippet] = []
    in_fence = False
    fence_char = ""
    fence_len = 0
    fence_lang = ""
    block_start_line = 0
    block_lines: list[str] = []
    file_idx = 0

    for lineno, line in enumerate(lines, start=1):
        if not in_fence:
            m = FENCE_OPEN_RE.match(line)
            if m:
                fence = m.group(1)
                lang = m.group(2).strip().lower()
                in_fence = True
                fence_char = fence[0]
                fence_len = len(fence)
                fence_lang = lang
                block_start_line = lineno + 1
                block_lines = []
        else:
            stripped = line.strip()
            if (
                stripped
                and all(ch == fence_char for ch in stripped)
                and len(stripped) >= fence_len
            ):
                code = "\n".join(block_lines).strip()
                first_non_empty = next(
                    (ln.strip() for ln in block_lines if ln.strip()), ""
                )
                is_lsl_block = fence_lang == "lsl" or first_non_empty == "#lang lsl"
                if is_lsl_block:
                    file_idx += 1
                    snippets.append(
                        Snippet(
                            rel_path=rel_path,
                            index_in_file=file_idx,
                            start_line=block_start_line,
                            code=code + "\n",
                        )
                    )
                in_fence = False
                fence_char = ""
                fence_len = 0
                fence_lang = ""
                block_lines = []
            else:
                block_lines.append(line)

    if in_fence:
        raise SnippetParseError(
            f"{rel_path}:{block_start_line - 1}: unclosed fenced code block"
        )

    return snippets


def verify_snippet(
    snippet: Snippet,
    idx: int,
    racket_exe: str,
    racks_cmd: list[str],
    stage_root: Path,
    js_root: Path,
    staged_env: dict[str, str],
) -> tuple[bool, str]:
    first_non_empty = next(
        (ln.strip() for ln in snippet.code.splitlines() if ln.strip()), ""
    )
    if first_non_empty != "#lang lsl":
        return (
            False,
            f"{snippet.rel_path}#{snippet.index_in_file} (line {snippet.start_line}): "
            "fenced lsl block must start with '#lang lsl'",
        )

    fname = f"snippet_{idx:03d}.lsl"
    snippet_path = stage_root / fname
    snippet_path.write_text(snippet.code, encoding="utf-8")

    # 1. Native Racket #lang lsl compilation and initial state instantiation
    racket_expr = (
        f'(require (file "{fname}") (except-in lsl/core/world world-spec)) '
        '(unless (world-spec? world-spec) '
        '(error (quote check_tutorial_snippets) "exported world-spec is invalid")) '
        "(void (make-world-state))"
    )
    native_res = subprocess.run(
        [racket_exe, "-e", racket_expr],
        cwd=stage_root,
        env=staged_env,
        capture_output=True,
        text=True,
        check=False,
    )
    if native_res.returncode != 0:
        detail = (native_res.stderr or native_res.stdout).strip()
        return (
            False,
            f"{snippet.rel_path}#{snippet.index_in_file} (line {snippet.start_line}): "
            f"native #lang lsl compile failed:\n{detail}",
        )

    # 2. RacketScript ES6 compilation
    snippet_js_dir = js_root / f"snippet_{idx:03d}"
    snippet_js_dir.mkdir(parents=True, exist_ok=True)
    racks_res = subprocess.run(
        [*racks_cmd, "-t", "plain", "-n", "-d", str(snippet_js_dir), fname],
        cwd=stage_root,
        env=staged_env,
        capture_output=True,
        text=True,
        check=False,
    )
    expected_js = snippet_js_dir / "modules" / f"{fname}.js"
    if racks_res.returncode != 0 or not expected_js.is_file():
        detail = (racks_res.stderr or racks_res.stdout).strip()
        return (
            False,
            f"{snippet.rel_path}#{snippet.index_in_file} (line {snippet.start_line}): "
            f"racketscript compile failed (rc={racks_res.returncode}, "
            f"js_exists={expected_js.is_file()}):\n{detail}",
        )

    return (
        True,
        f"[ok] {snippet.rel_path}#{snippet.index_in_file} (line {snippet.start_line}): "
        f"#lang lsl + racks -> modules/{fname}.js",
    )


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Compile every fenced #lang lsl tutorial snippet under Racket and RacketScript."
    )
    parser.add_argument(
        "--docs-dir",
        type=Path,
        default=None,
        help="Tutorial markdown directory (defaults to docs/tutorial).",
    )
    parser.add_argument(
        "--jobs",
        "-j",
        type=int,
        default=min(8, os.cpu_count() or 4),
        help="Maximum parallel snippet verification workers (default: min(8, cpu_count)).",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)
    repo_root = Path(__file__).resolve().parent.parent
    docs_dir = (
        args.docs_dir.resolve()
        if args.docs_dir is not None
        else repo_root / "docs" / "tutorial"
    )
    if not docs_dir.is_dir():
        print(f"[fail] Tutorial directory not found: {docs_dir}", file=sys.stderr)
        return 1

    md_files = sorted(p for p in docs_dir.glob("*.md") if p.is_file())
    if not md_files:
        print(f"[fail] No markdown files found in {docs_dir}", file=sys.stderr)
        return 1

    snippets: list[Snippet] = []
    try:
        for md_file in md_files:
            snippets.extend(extract_snippets_from_file(md_file, repo_root))
    except SnippetParseError as exc:
        print(f"[fail] {exc}", file=sys.stderr)
        return 1

    if not snippets:
        print(
            f"[fail] Found 0 #lang lsl code snippets across {len(md_files)} tutorial file(s)",
            file=sys.stderr,
        )
        return 1

    racket_exe = find_racket_exe()
    racks_cmd = find_racks_cmd(racket_exe)

    failures: list[str] = []
    with tempfile.TemporaryDirectory() as td:
        td_path = Path(td)
        stage_root = td_path / "src"
        addon_tmp = td_path / "addon"
        js_root = td_path / "js"
        stage_root.mkdir(parents=True, exist_ok=True)
        addon_tmp.mkdir(parents=True, exist_ok=True)
        js_root.mkdir(parents=True, exist_ok=True)

        stage_sources(repo_root, stage_root)
        staged_env = build_staged_env(racket_exe, stage_root, addon_tmp)

        workers = max(1, min(args.jobs, len(snippets)))
        if workers == 1:
            ordered_results = [
                (
                    idx,
                    *verify_snippet(
                        snippet,
                        idx,
                        racket_exe,
                        racks_cmd,
                        stage_root,
                        js_root,
                        staged_env,
                    ),
                )
                for idx, snippet in enumerate(snippets, start=1)
            ]
        else:
            with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
                future_to_idx = {
                    pool.submit(
                        verify_snippet,
                        snippet,
                        idx,
                        racket_exe,
                        racks_cmd,
                        stage_root,
                        js_root,
                        staged_env,
                    ): idx
                    for idx, snippet in enumerate(snippets, start=1)
                }
                by_idx: dict[int, tuple[bool, str]] = {}
                for fut in concurrent.futures.as_completed(future_to_idx):
                    idx = future_to_idx[fut]
                    by_idx[idx] = fut.result()
                ordered_results = [(idx, *by_idx[idx]) for idx in range(1, len(snippets) + 1)]

        for _idx, ok, msg in ordered_results:
            if ok:
                print(msg)
            else:
                failures.append(msg)
                print(f"[fail] {msg}", file=sys.stderr)

    if failures:
        print(
            f"[fail] {len(failures)} of {len(snippets)} tutorial snippet(s) failed",
            file=sys.stderr,
        )
        return 1

    print(
        f"[ok] Verified {len(snippets)} #lang lsl snippet(s) across "
        f"{len(md_files)} tutorial file(s) under #lang lsl and RacketScript"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
