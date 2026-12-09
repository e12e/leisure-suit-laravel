#!/usr/bin/env python3
"""Apply adapters/edge/cloudflare/schema.sql to Cloudflare D1 via the `cf` CLI."""

from __future__ import annotations

import argparse
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.IGNORECASE)
D1_ID_EXTRACT_RE = re.compile(
    r"bindings\.d1\s*\(\s*\{[^}]*?\bid\s*:\s*[\"']([^\"']+)[\"']",
    re.DOTALL,
)


def cf_bin(repo_root: Path) -> str:
    local_bin = repo_root / "adapters" / "edge" / "cloudflare" / "node_modules" / ".bin" / "cf"
    if local_bin.is_file():
        return str(local_bin)
    found = shutil.which("cf")
    if found:
        return found
    raise RuntimeError(
        "Could not locate `cf` binary. Run `npm --prefix adapters/edge/cloudflare ci` "
        "or `npm install --global cf@latest`."
    )


def resolve_database_id(repo_root: Path, explicit: str) -> str:
    candidate = explicit.strip()
    if candidate:
        if not UUID_RE.match(candidate):
            raise ValueError(f"Invalid D1 database UUID: {candidate}")
        return candidate

    config_path = repo_root / "adapters" / "edge" / "cloudflare" / "cloudflare.config.ts"
    if not config_path.is_file():
        raise FileNotFoundError(f"Missing {config_path}; pass --database-id explicitly.")
    text = config_path.read_text(encoding="utf-8")
    match = D1_ID_EXTRACT_RE.search(text)
    if not match or not UUID_RE.match(match.group(1)):
        raise ValueError(
            f"Could not extract D1 database UUID from {config_path}; pass --database-id explicitly."
        )
    return match.group(1)


def split_sql_statements(sql_text: str) -> list[str]:
    cleaned_lines = [
        line for line in sql_text.splitlines() if not line.lstrip().startswith("--")
    ]
    body = "\n".join(cleaned_lines)
    statements: list[str] = []
    current: list[str] = []
    in_single_quote = False
    i = 0
    length = len(body)
    while i < length:
        ch = body[i]
        current.append(ch)
        if ch == "'":
            if in_single_quote and i + 1 < length and body[i + 1] == "'":
                current.append("'")
                i += 1
            else:
                in_single_quote = not in_single_quote
        elif ch == ";" and not in_single_quote:
            stmt = "".join(current).strip()
            if stmt:
                statements.append(stmt)
            current = []
        i += 1
    trailing = "".join(current).strip()
    if trailing:
        statements.append(trailing if trailing.endswith(";") else f"{trailing};")
    return statements


def batch_statements(statements: list[str], max_chars: int = 16_000) -> list[str]:
    batches: list[str] = []
    chunk: list[str] = []
    chunk_len = 0
    for stmt in statements:
        stmt_len = len(stmt) + 1
        if chunk and chunk_len + stmt_len > max_chars:
            batches.append(" ".join(chunk))
            chunk = [stmt]
            chunk_len = stmt_len
        else:
            chunk.append(stmt)
            chunk_len += stmt_len
    if chunk:
        batches.append(" ".join(chunk))
    return batches


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Apply schema.sql to Cloudflare D1 using the `cf` CLI."
    )
    parser.add_argument(
        "--database-id",
        default="",
        help="Target D1 database UUID (defaults to the D1 binding id in cloudflare.config.ts).",
    )
    parser.add_argument(
        "--file",
        default="adapters/edge/cloudflare/schema.sql",
        help="Path to SQL schema file (default: adapters/edge/cloudflare/schema.sql).",
    )
    parser.add_argument(
        "--local",
        action="store_true",
        help="Execute against local simulated D1 (`cf d1 raw --local`) instead of remote D1.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Preview planned `cf` invocations without executing SQL.",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)
    repo_root = Path(__file__).resolve().parent.parent
    schema_path = Path(args.file)
    if not schema_path.is_absolute():
        schema_path = repo_root / schema_path
    if not schema_path.is_file():
        print(f"error: schema file not found: {schema_path}", file=sys.stderr)
        return 2

    try:
        database_id = resolve_database_id(repo_root, args.database_id)
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2

    statements = split_sql_statements(schema_path.read_text(encoding="utf-8"))
    if not statements:
        print("error: schema file contains no SQL statements", file=sys.stderr)
        return 2

    batches = batch_statements(statements)
    edge_dir = repo_root / "adapters" / "edge" / "cloudflare"
    subcommand = "raw" if args.local else "query"

    if args.dry_run:
        binary = "cf"
        try:
            binary = cf_bin(repo_root)
        except Exception:
            pass
        sample_cmd = [binary, "d1", subcommand, database_id]
        if args.local:
            sample_cmd.append("--local")
        sample_cmd.extend(["--sql", "<batch>"])
        print(
            f"[dry-run] database_id={database_id} target={'local' if args.local else 'remote'} "
            f"statements={len(statements)} batches={len(batches)} cmd={' '.join(sample_cmd)}"
        )
        return 0

    try:
        binary = cf_bin(repo_root)
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1

    env = dict(os.environ)
    env.setdefault("CF_SEND_TELEMETRY", "false")

    for index, batch_sql in enumerate(batches, start=1):
        cmd = [binary, "d1", subcommand, database_id]
        if args.local:
            cmd.append("--local")
        cmd.extend(["--sql", batch_sql])
        res = subprocess.run(cmd, cwd=edge_dir, env=env, text=True, capture_output=True)
        if res.returncode != 0:
            detail = (res.stderr or res.stdout or "").strip()
            print(
                f"error: batch {index}/{len(batches)} failed: {detail}",
                file=sys.stderr,
            )
            return res.returncode or 1
        print(f"[{index}/{len(batches)}] applied D1 schema batch to {database_id}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
