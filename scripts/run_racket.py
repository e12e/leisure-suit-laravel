#!/usr/bin/env python3
"""Portable launcher for Racket and Raco across macOS, Linux, and containers."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

ALLOWED_TOOLS = frozenset({"racket", "raco"})
MACOS_RACKET_BIN_DIRS = (
    Path("/Applications/Racket v9.3/bin"),
    Path("/Applications/Racket v9.2/bin"),
    Path("/Applications/Racket/bin"),
)


def resolve_tool(tool: str) -> str:
    if tool not in ALLOWED_TOOLS:
        raise ValueError(f"Unsupported tool '{tool}'; expected one of {sorted(ALLOWED_TOOLS)}")

    bin_override = os.environ.get("RACKET_BIN_DIR", "").strip()
    if bin_override:
        candidate = Path(bin_override) / tool
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)

    for mac_dir in MACOS_RACKET_BIN_DIRS:
        candidate = mac_dir / tool
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)

    on_path = shutil.which(tool)
    if on_path:
        return on_path

    raise FileNotFoundError(
        f"Could not locate '{tool}' on PATH or in RACKET_BIN_DIR / /Applications/Racket*"
    )


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print("Usage: run_racket.py <racket|raco> [args...]", file=sys.stderr)
        return 2

    tool = argv[1]
    args = argv[2:]
    try:
        exe = resolve_tool(tool)
    except (ValueError, FileNotFoundError) as exc:
        print(str(exc), file=sys.stderr)
        return 127

    completed = subprocess.run([exe, *args])
    return completed.returncode


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
