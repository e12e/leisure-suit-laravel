#!/usr/bin/env python3
"""Build the RacketScript ES6 browser bundle into dist/."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

REQUIRED_EXPORTS = (
    "listWorlds",
    "initWorld",
    "tokenizeLsl",
    "formatLsl",
    "compileLsl",
    "initCustomWorld",
    "getScene",
    "getVocabulary",
    "getSitemap",
    "searchWorld",
    "isThingReadable",
    "runCommand",
    "runAction",
    "teleportArrive",
    "getBlueprint",
    "listSoundtracks",
    "getSoundtrack",
    "soundtrackForRoom",
    "exportState",
    "importState",
    "reconcileStateFixtures",
    "setSessionContext",
    "markdownExcerpt",
    "markdownToc",
)

REQUIRED_WEB_FILES = (
    "NOTICE",
    "THIRD_PARTY_NOTICES.md",
    "js-entry.js",
    "index.html",
    "theme-init.js",
    "style.css",
    "app.js",
    "stage.js",
    "modes.js",
    "modes/lsl-editor.js",
    "map.js",
    "storage.js",
    "transport.js",
    "speech.js",
    "media-capture.js",
    "audio-quick.js",
    "rss-client.js",
    "auth.js",
    "auth/vault.js",
    "static-bundle.js",
    "tal-metal.js",
    "templates/builtins.js",
    "templates/corporate-shell.html",
    "templates/corporate-page.html",
    "templates/wiki-handbook.html",
    "visuals.js",
    "mod-parser.js",
    "mod-browser.js",
    "tracker.js",
    "sync.js",
    "pwa.js",
    "pub-audio.js",
    "pub-wiki.js",
    "vote-board.js",
    "computer-ui.js",
    "chat-companion.js",
    "admin-observability.js",
    "styles/computer.css",
    "manifest.webmanifest",
    "sw.js",
    "sw-precache-manifest.json",
    "assets/pwa-icon.svg",
    "assets/pwa-icon-192.png",
    "assets/pwa-icon-512.png",
    "assets/leftys-theme.mod",
    "assets/manifest.json",
    "assets/starters/studio-desk.webp",
    "assets/starters/editorial-table.webp",
    "assets/starters/craft-workshop.webp",
    "assets/starters/minimal-office.webp",
    "assets/posters/thinking-machines-1.webp",
    "assets/posters/thinking-machines-2.webp",
    "assets/posters/thinking-machines-3.webp",
    "assets/posters/lotus-notes-ad.webp",
    "assets/posters/powerbuilder-sign.webp",
    "assets/posters/powerbuilder-sign-back.webp",
    "assets/posters/os2-warp-ad.webp",
    "assets/posters/os2-neon-billboard.webp",
    "assets/posters/flopperus-sign.webp",
    "assets/alley-plate.webp",
    "assets/alley-plate.png",
    "assets/alley-noir-plate.webp",
    "assets/bar-plate.webp",
    "assets/bar-plate.png",
    "assets/bar-noir-plate.webp",
    "assets/vip-plate.webp",
    "assets/vip-plate.png",
    "assets/vip-noir-plate.webp",
    "assets/flopperus-plate.webp",
    "assets/flopperus-plate.png",
    "assets/flopperus-noir-plate.webp",
    "assets/blog-plate.webp",
    "assets/blog-plate.png",
    "assets/blog-noir-plate.webp",
    "assets/linkedin-plate.webp",
    "assets/linkedin-plate.png",
    "assets/linkedin-noir-plate.webp",
    "assets/bar-fg.png",
    "assets/vip-fg.png",
    "assets/larry-sheet.png",
    "assets/larry-noir-sheet.png",
    "assets/memo-sprite.svg",
    "assets/alley.svg",
    "assets/bar.svg",
    "assets/vip.svg",
    "assets/flopperus.svg",
)

HTML_ABS_RE = re.compile(r'''(?:src|href|action|poster)\s*=\s*["']/(?!/)[^"']*["']''')
CSS_ABS_RE = re.compile(
    r'''url\(\s*["']?/(?!/)[^)"']*["']?\)|@import\s+["']/(?!/)[^"']*["']'''
)
JS_ABS_RE = re.compile(
    r'''(?:from\s+|import\s*\(\s*|(?:src|href)\s*=\s*)["']/(?!/)[^"']*["']|url\(\s*["']?/(?!/)[^)"']*["']?\)|["']/(?:assets|js|css|style\.css|app\.js|stage\.js|modes\.js|map\.js|auth\.js|js-entry\.js|transport\.js|storage\.js|speech\.js|manifest\.json|index\.html)[^"']*["']'''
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
            stripped = line.strip()
            if stripped.startswith('("lsl"') or stripped.startswith('(("lsl"'):
                leading = "(" if stripped.startswith('(("lsl"') else ""
                trailing = ")" if line.rstrip().endswith("))") else ""
                new_lines.append(f' {leading}("lsl" #"{escaped_root}"){trailing}')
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

    links_text = "\n".join(new_lines) + "\n"
    if escaped_root not in links_text:
        raise AssertionError("Failed to rewrite links.rktd with stage_root")
    (temp_ver_dir / "links.rktd").write_text(links_text, encoding="utf-8")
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


def write_sw_precache_manifest(dist_dir: Path) -> int:
    """Emit relative ./ offline precache list for web shell, compiled RacketScript JS, and lightweight assets."""
    precache: set[str] = {"./"}
    excluded_exact = {
        "sw.js",
        "sw-precache-manifest.json",
        "_headers",
        "NOTICE",
        "THIRD_PARTY_NOTICES.md",
        "assets/voice/.r2-uploaded.json",
    }

    for file_path in dist_dir.rglob("*"):
        if not file_path.is_file():
            continue
        rel = file_path.relative_to(dist_dir).as_posix()
        if rel in excluded_exact:
            continue
        parts = rel.split("/")

        if parts[0] == "js":
            if "compiled" in parts or file_path.suffix != ".js":
                continue
            precache.add(f"./{rel}")
            continue

        if parts[0] == "assets":
            if rel.startswith("assets/voice/"):
                if rel == "assets/voice/voice-manifest.json":
                    precache.add(f"./{rel}")
                continue
            if rel.endswith("-plate.png") and (dist_dir / rel.replace("-plate.png", "-plate.webp")).is_file():
                continue
            if file_path.suffix in (".webp", ".svg", ".png", ".mod", ".json"):
                precache.add(f"./{rel}")
            continue

        if file_path.suffix in (".html", ".css", ".js", ".mjs", ".webmanifest", ".json"):
            precache.add(f"./{rel}")

    files = sorted(precache)
    manifest_path = dist_dir / "sw-precache-manifest.json"
    manifest_path.write_text(
        json.dumps({"version": 1, "files": files}, indent=2) + "\n",
        encoding="utf-8",
    )
    return len(files)


def verify_dist_files(dist_dir: Path) -> None:
    missing = [rel for rel in REQUIRED_WEB_FILES if not (dist_dir / rel).is_file()]
    if missing:
        raise FileNotFoundError(f"Missing required file(s) in {dist_dir}: {missing}")


def check_no_root_absolute_assets(dist_dir: Path) -> None:
    for html_file in sorted(dist_dir.rglob("*.html")):
        rel = html_file.relative_to(dist_dir).as_posix()
        html_text = html_file.read_text(encoding="utf-8")
        html_bad = HTML_ABS_RE.findall(html_text)
        if html_bad:
            raise AssertionError(f"Root-absolute asset path(s) found in dist/{rel}: {html_bad}")

    for css_file in sorted(dist_dir.rglob("*.css")):
        rel = css_file.relative_to(dist_dir).as_posix()
        css_text = css_file.read_text(encoding="utf-8")
        css_bad = CSS_ABS_RE.findall(css_text)
        if css_bad:
            raise AssertionError(f"Root-absolute asset path(s) found in dist/{rel}: {css_bad}")

    js_files = sorted(set(dist_dir.rglob("*.js")) | set(dist_dir.rglob("*.mjs")))
    for js_file in js_files:
        rel = js_file.relative_to(dist_dir).as_posix()
        js_text = js_file.read_text(encoding="utf-8")
        js_bad = JS_ABS_RE.findall(js_text)
        if js_bad:
            raise AssertionError(f"Root-absolute asset path(s) found in dist/{rel}: {js_bad}")


def compute_racketscript_digest(repo_root: Path) -> str:
    """Compute a deterministic digest of all RacketScript compilation inputs."""
    hasher = hashlib.sha256()
    hasher.update(json.dumps(REQUIRED_EXPORTS).encode("utf-8"))
    source_files: list[Path] = []
    for rel_dir in ("core", "lang", "examples"):
        base = repo_root / rel_dir
        if not base.is_dir():
            continue
        for p in sorted(base.rglob("*")):
            if not p.is_file():
                continue
            if "compiled" in p.parts:
                continue
            if p.suffix in (".rkt", ".lsl"):
                source_files.append(p)
    for rel_file in ("adapters/browser/entry.rkt", "info.rkt", "scripts/check_racks.rkt"):
        p = repo_root / rel_file
        if p.is_file():
            source_files.append(p)
    for path in sorted(set(source_files)):
        rel = path.relative_to(repo_root).as_posix()
        hasher.update(rel.encode("utf-8"))
        hasher.update(b"\x00")
        hasher.update(path.read_bytes())
        hasher.update(b"\x00")
    return hasher.hexdigest()


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Build the RacketScript ES6 browser bundle into dist/."
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Bypass the RacketScript build cache and force a clean recompilation.",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    repo_root = Path(__file__).resolve().parent.parent
    racket_exe = find_racket_exe()
    js_build_dir = repo_root / "js-build"
    dist_dir = repo_root / "dist"
    web_dir = repo_root / "adapters" / "browser" / "web"
    hash_file = js_build_dir / ".lsl-build-hash"
    expected_digest = compute_racketscript_digest(repo_root)

    cache_hit = (
        not args.force
        and js_build_dir.is_dir()
        and hash_file.is_file()
        and hash_file.read_text(encoding="utf-8").strip() == expected_digest
        and (js_build_dir / "modules").is_dir()
        and any((js_build_dir / "modules").rglob("entry.rkt.js"))
    )

    if cache_hit:
        print("Reused cached RacketScript build (unchanged sources).")
    else:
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
        hash_file.write_text(f"{expected_digest}\n", encoding="utf-8")

    if dist_dir.exists():
        shutil.rmtree(dist_dir)
    dist_dir.mkdir(parents=True, exist_ok=True)

    shutil.copytree(
        js_build_dir,
        dist_dir / "js",
        ignore=shutil.ignore_patterns(".lsl-build-hash"),
        symlinks=False,
    )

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
        shutil.copytree(
            web_dir,
            dist_dir,
            ignore=shutil.ignore_patterns(".DS_Store"),
            dirs_exist_ok=True,
        )
        voice_manifest = dist_dir / "assets" / "voice" / "voice-manifest.json"
        if not voice_manifest.is_file():
            voice_manifest.parent.mkdir(parents=True, exist_ok=True)
            voice_manifest.write_text('{"version": 1, "clips": {}}\n', encoding="utf-8")
        for notice_name in ("NOTICE", "THIRD_PARTY_NOTICES.md"):
            notice_src = repo_root / notice_name
            if notice_src.is_file():
                shutil.copy2(notice_src, dist_dir / notice_name)
        precache_count = write_sw_precache_manifest(dist_dir)
        verify_dist_files(dist_dir)
        check_no_root_absolute_assets(dist_dir)

    print(f"Built browser bundle into {dist_dir} (entry: {entry_rel}, precache={precache_count} files)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
