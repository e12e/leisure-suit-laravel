#!/usr/bin/env python3
"""Upload generated Opus voice pack clips and manifest to Cloudflare R2 (lsl-site-assets)."""

from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from pathlib import Path
from typing import Any

DEFAULT_VOICE_DIR = "adapters/browser/web/assets/voice"
DEFAULT_BUCKET = "lsl-site-assets"
DEFAULT_PREFIX = "voice"


def resolve_cf_bin(repo_root: Path) -> str:
    local_bin = repo_root / "adapters" / "edge" / "cloudflare" / "node_modules" / ".bin" / "cf"
    if local_bin.is_file():
        return str(local_bin)
    which_cf = shutil.which("cf")
    if which_cf:
        return which_cf
    raise RuntimeError(
        "Could not locate `cf` binary. Run `npm --prefix adapters/edge/cloudflare ci` "
        "or `npm install --global cf@latest`."
    )


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def put_r2_object(
    cf_bin: str,
    repo_root: Path,
    bucket: str,
    object_key: str,
    file_path: Path,
    content_type: str,
) -> None:
    edge_dir = repo_root / "adapters" / "edge" / "cloudflare"
    cmd = [
        cf_bin,
        "r2",
        "objects",
        "put",
        object_key,
        "--bucket-name",
        bucket,
        "--file",
        str(file_path),
        "--content-type",
        content_type,
    ]
    env = dict(os.environ)
    env.setdefault("CF_SEND_TELEMETRY", "false")
    res = subprocess.run(cmd, cwd=edge_dir, env=env, capture_output=True, text=True)
    if res.returncode != 0:
        detail = (res.stderr or res.stdout or "").strip()[-400:]
        raise RuntimeError(f"cf r2 objects put failed for {object_key}: {detail}")


def save_json_atomic(path: Path, payload: dict[str, Any]) -> None:
    fd, tmp_name = tempfile.mkstemp(dir=path.parent, suffix=".json.tmp")
    try:
        with open(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, indent=2, sort_keys=True)
            fh.write("\n")
        Path(tmp_name).replace(path)
    except Exception:
        Path(tmp_name).unlink(missing_ok=True)
        raise


def infer_mime_type(filename: str, entry: dict[str, Any]) -> str:
    explicit = str(entry.get("mimeType") or "").strip().lower()
    if explicit:
        return explicit
    lower = filename.lower()
    if lower.endswith(".ogg") or lower.endswith(".opus"):
        return "audio/ogg"
    if lower.endswith(".wav"):
        return "audio/wav"
    return "audio/mpeg"


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Upload synthesized Opus voice clips and voice-manifest.json to Cloudflare R2."
    )
    parser.add_argument(
        "--dir",
        default=DEFAULT_VOICE_DIR,
        help=f"Voice directory containing voice-manifest.json (default: {DEFAULT_VOICE_DIR}).",
    )
    parser.add_argument(
        "--bucket",
        default=DEFAULT_BUCKET,
        help=f"Target Cloudflare R2 bucket name (default: {DEFAULT_BUCKET}).",
    )
    parser.add_argument(
        "--prefix",
        default=DEFAULT_PREFIX,
        help=f"Target R2 object prefix (default: {DEFAULT_PREFIX}).",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=8,
        help="Concurrent `cf r2 objects put` upload workers (default: 8).",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Re-upload all clips even if already recorded in .r2-uploaded.json.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Print upload plan without contacting Cloudflare R2.",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)
    repo_root = Path(__file__).resolve().parent.parent
    voice_dir = Path(args.dir)
    if not voice_dir.is_absolute():
        voice_dir = repo_root / voice_dir

    manifest_path = voice_dir / "voice-manifest.json"
    if not manifest_path.is_file():
        print(f"error: missing manifest at {manifest_path}", file=sys.stderr)
        return 2

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    clips = manifest.get("clips")
    if not isinstance(clips, dict) or not clips:
        print(f"error: voice manifest contains no clips: {manifest_path}", file=sys.stderr)
        return 2

    state_path = voice_dir / ".r2-uploaded.json"
    uploaded_state: dict[str, str] = {}
    if state_path.is_file() and not args.force:
        try:
            loaded = json.loads(state_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                uploaded_state = {str(k): str(v) for k, v in loaded.items()}
        except Exception:
            uploaded_state = {}

    unique_files: dict[str, tuple[Path, str, str]] = {}
    for _clip_hash, entry in sorted(clips.items()):
        if not isinstance(entry, dict):
            continue
        candidates = [
            (str(entry.get("file") or "").strip(), str(entry.get("mimeType") or "").strip().lower()),
            (str(entry.get("mp3File") or "").strip(), str(entry.get("mp3MimeType") or "audio/mpeg").strip().lower()),
        ]
        for filename, explicit_mime in candidates:
            if not filename:
                continue
            clip_path = voice_dir / filename
            if not clip_path.is_file() or clip_path.stat().st_size == 0:
                raise FileNotFoundError(
                    f"Missing or empty voice clip referenced in manifest: {clip_path}"
                )
            digest = sha256_file(clip_path)
            if not args.force and uploaded_state.get(filename) == digest:
                continue
            mime = explicit_mime or infer_mime_type(filename, entry)
            unique_files[filename] = (clip_path, mime, digest)

    pending = list(unique_files.items())
    prefix = args.prefix.strip("/")
    if args.dry_run:
        print(
            json.dumps(
                {
                    "dryRun": True,
                    "bucket": args.bucket,
                    "prefix": prefix,
                    "totalManifestClips": len(clips),
                    "pendingUploads": len(pending),
                },
                indent=2,
            )
        )
        return 0

    cf_bin = resolve_cf_bin(repo_root)
    state_lock = threading.Lock()
    uploaded_count = 0
    total = len(pending)

    if pending:
        workers = max(1, min(args.workers, total))
        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
            futures = {
                pool.submit(
                    put_r2_object,
                    cf_bin,
                    repo_root,
                    args.bucket,
                    f"{prefix}/{filename}",
                    clip_path,
                    mime,
                ): (filename, digest)
                for filename, (clip_path, mime, digest) in pending
            }
            for fut in concurrent.futures.as_completed(futures):
                filename, digest = futures[fut]
                fut.result()
                with state_lock:
                    uploaded_state[filename] = digest
                    uploaded_count += 1
                    if uploaded_count % 20 == 0 or uploaded_count == total:
                        save_json_atomic(state_path, uploaded_state)
                    print(f"[{uploaded_count}/{total}] uploaded {prefix}/{filename}", flush=True)

    save_json_atomic(state_path, uploaded_state)
    put_r2_object(
        cf_bin,
        repo_root,
        args.bucket,
        f"{prefix}/voice-manifest.json",
        manifest_path,
        "application/json; charset=utf-8",
    )
    print(
        f"Uploaded {uploaded_count} clip(s) + {prefix}/voice-manifest.json to r2://{args.bucket}/{prefix}/"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
