#!/usr/bin/env python3
"""Build the RacketScript ES6 browser bundle into dist/."""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

REQUIRED_EXPORTS = (
    "initWorld",
    "getScene",
    "getVocabulary",
    "runCommand",
    "runAction",
    "exportState",
    "importState",
)


def find_racket_exe() -> str:
    mac_racket = Path("/Applications/Racket v9.3/bin/racket")
    if mac_racket.is_file():
        return str(mac_racket)
    found = shutil.which("racket")
    if found:
        return found
    raise FileNotFoundError("Could not locate racket executable")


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
        return env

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

    escaped_root = str(stage_root.resolve()).replace("\\", "\\\\").replace('"', '\\"')
    new_lines: list[str] = []
    replaced = False
    if real_links.is_file():
        orig_lines = real_links.read_text(encoding="utf-8").splitlines()
        for line in orig_lines:
            if line.strip().startswith('("lsl"'):
                trailing = ")" if line.rstrip().endswith("))") else ""
                new_lines.append(f' ("lsl" #"{escaped_root}"){trailing}')
                replaced = True
            else:
                new_lines.append(line)
    if not replaced:
        if new_lines and new_lines[-1].rstrip().endswith(")"):
            last = new_lines.pop().rstrip()
            if last.endswith("))"):
                new_lines.append(last[:-1])
                new_lines.append(f' ("lsl" #"{escaped_root}"))')
            else:
                new_lines.append(last)
                new_lines.append(f' ("lsl" #"{escaped_root}")')
        else:
            new_lines = [f'(("lsl" #"{escaped_root}"))']

    (temp_ver_dir / "links.rktd").write_text("\n".join(new_lines) + "\n", encoding="utf-8")
    env["PLTADDONDIR"] = str(addon_tmp)
    return env


def stage_sources(repo_root: Path, stage_root: Path) -> None:
    """Copy minimal Racket/LSL source tree so RacketScript never writes outside js-build/."""
    ignore = shutil.ignore_patterns("compiled", "*.zo", "*.dep", "*.js", ".DS_Store")
    for rel in ("core", "lang", "examples", "adapters/browser", "scripts"):
        src = repo_root / rel
        if src.is_dir():
            shutil.copytree(src, stage_root / rel, ignore=ignore, dirs_exist_ok=True)
    info_rkt = repo_root / "info.rkt"
    if info_rkt.is_file():
        shutil.copy2(info_rkt, stage_root / "info.rkt")

    bundle_root = stage_root / "bundle-root.rkt"
    exports_list = " ".join(REQUIRED_EXPORTS)
    bundle_root.write_text(
        "#lang racketscript/base\n"
        '(require "adapters/browser/entry.rkt")\n'
        f"(provide {exports_list})\n"
        f"(void (list {exports_list}))\n",
        encoding="utf-8",
    )


def check_no_root_absolute_assets(dist_dir: Path) -> None:
    index_html = dist_dir / "index.html"
    if index_html.is_file():
        html_text = index_html.read_text(encoding="utf-8")
        html_bad = re.findall(r'''(?:src|href)\s*=\s*["']/(?!/)[^"']*["']''', html_text)
        if html_bad:
            raise AssertionError(
                f"Root-absolute asset path(s) found in dist/index.html: {html_bad}"
            )

    app_js = dist_dir / "app.js"
    if app_js.is_file():
        js_text = app_js.read_text(encoding="utf-8")
        js_bad = re.findall(
            r'''(?:from\s+|import\s*\(\s*|(?:src|href)\s*=\s*)["']/(?!/)[^"']*["']|url\(\s*["']?/(?!/)[^)"']*["']?\)|["']/(?:assets|js|css|style\.css|app\.js|js-entry\.js|transport\.js|storage\.js|speech\.js|index\.html)[^"']*["']''',
            js_text,
        )
        if js_bad:
            raise AssertionError(
                f"Root-absolute asset path(s) found in dist/app.js: {js_bad}"
            )


def main() -> int:
    repo_root = Path(__file__).resolve().parent.parent
    racket_exe = find_racket_exe()
    js_build_dir = repo_root / "js-build"
    dist_dir = repo_root / "dist"
    web_dir = repo_root / "adapters" / "browser" / "web"

    if js_build_dir.exists():
        shutil.rmtree(js_build_dir)

    with tempfile.TemporaryDirectory() as td:
        td_path = Path(td)
        stage_root = td_path / "src"
        addon_tmp = td_path / "addon"
        stage_root.mkdir(parents=True, exist_ok=True)
        addon_tmp.mkdir(parents=True, exist_ok=True)

        stage_sources(repo_root, stage_root)
        env = build_staged_env(racket_exe, stage_root, addon_tmp)

        subprocess.run(
            [racket_exe, "scripts/check_racks.rkt", "bundle-root.rkt"],
            cwd=stage_root,
            env=env,
            check=True,
        )

        staged_js_build = stage_root / "js-build"
        if not staged_js_build.is_dir():
            raise FileNotFoundError(f"Expected RacketScript output directory: {staged_js_build}")
        shutil.copytree(staged_js_build, js_build_dir, symlinks=False)

    if dist_dir.exists():
        shutil.rmtree(dist_dir)
    dist_dir.mkdir(parents=True, exist_ok=True)

    shutil.copytree(js_build_dir, dist_dir / "js", symlinks=False)

    modules_dir = dist_dir / "js" / "modules"
    entry_matches = sorted(modules_dir.rglob("entry.rkt.js"))
    if not entry_matches:
        raise FileNotFoundError(f"Could not find entry.rkt.js under {modules_dir}")

    entry_rel = "./" + entry_matches[0].relative_to(dist_dir).as_posix()
    exports_csv = ", ".join(REQUIRED_EXPORTS)
    js_entry_content = (
        "// Auto-generated by scripts/build_browser.py\n"
        f'export {{ {exports_csv} }} from "{entry_rel}";\n'
    )
    (dist_dir / "js-entry.js").write_text(js_entry_content, encoding="utf-8")

    if web_dir.is_dir():
        for item in web_dir.iterdir():
            dest = dist_dir / item.name
            if item.is_dir():
                shutil.copytree(item, dest, dirs_exist_ok=True)
            else:
                shutil.copy2(item, dest)
        check_no_root_absolute_assets(dist_dir)

    print(f"Built browser bundle into {dist_dir} (entry: {entry_rel})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
