#!/usr/bin/env python3
"""Download a whisper.cpp GGML model from Hugging Face into models/."""

import argparse
from pathlib import Path
import sys
import urllib.error
import urllib.request

HF_BASE_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main"
DEFAULT_MODEL = "ggml-base.en.bin"
CHUNK_SIZE = 65536


def repo_models_dir() -> Path:
    return Path(__file__).resolve().parent.parent / "models"


def validate_model_name(model: str) -> str:
    if not model or "/" in model or "\\" in model or ".." in model:
        raise ValueError(f"Invalid model filename: {model!r}")
    return model


def download_model(model: str, dest_dir: Path, force: bool = False) -> Path:
    validate_model_name(model)
    dest_dir.mkdir(parents=True, exist_ok=True)
    target = dest_dir / model

    if target.exists() and target.stat().st_size > 0 and not force:
        print(f"Model already present at {target}; skipping (use --force to re-download).")
        return target

    url = f"{HF_BASE_URL}/{model}"
    tmp_path = dest_dir / f"{model}.part"
    print(f"Downloading {url} -> {target}")

    try:
        with urllib.request.urlopen(url, timeout=60) as resp:
            with tmp_path.open("wb") as fh:
                while True:
                    chunk = resp.read(CHUNK_SIZE)
                    if not chunk:
                        break
                    fh.write(chunk)
        tmp_path.replace(target)
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink()
        raise

    print(f"Saved model to {target} ({target.stat().st_size} bytes).")
    return target


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Download a whisper.cpp GGML model into the git-ignored models/ directory."
    )
    parser.add_argument(
        "--model",
        default=DEFAULT_MODEL,
        help=f"GGML model filename in ggerganov/whisper.cpp (default: {DEFAULT_MODEL}, e.g. ggml-small.bin)",
    )
    parser.add_argument(
        "--dest-dir",
        type=Path,
        default=repo_models_dir(),
        help="Destination directory (default: <repo>/models)",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Re-download even if the model file already exists.",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        download_model(args.model, args.dest_dir, force=args.force)
    except ValueError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2
    except (urllib.error.HTTPError, urllib.error.URLError, OSError) as exc:
        print(f"Download failed: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
