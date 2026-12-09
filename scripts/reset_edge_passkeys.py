#!/usr/bin/env python3
"""Operator script for resetting Edge WebAuthn passkeys and sessions in Cloudflare D1.

Intended for RP ID / domain migrations where existing passkeys bound to an
earlier relying party domain become invalid. Uses Python 3 standard library and `cf` CLI.
"""

from __future__ import annotations

import argparse
import json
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


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Reset registered Edge passkeys and sessions in D1 via `cf`."
    )
    parser.add_argument(
        "--database-id",
        default="",
        help="D1 database UUID (defaults to the D1 id in cloudflare.config.ts).",
    )
    parser.add_argument(
        "--db-name",
        default="",
        help="Deprecated alias retained for CLI compatibility; ignored when --database-id or cloudflare.config.ts id is present.",
    )
    parser.add_argument(
        "--mode",
        choices=("credentials-only", "full-reset"),
        default="credentials-only",
        help="credentials-only keeps users/sites; full-reset also removes users.",
    )
    target_group = parser.add_mutually_exclusive_group()
    target_group.add_argument(
        "--remote",
        action="store_true",
        help="Target remote Cloudflare D1 database via `cf d1 query`.",
    )
    target_group.add_argument(
        "--local",
        action="store_true",
        help="Target local D1 simulation via `cf d1 raw --local` (default).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Print planned SQL statements without mutating D1.",
    )
    parser.add_argument(
        "--confirm",
        action="store_true",
        help="Required flag to actually execute destructive DELETE statements.",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Allow full-reset even when sites table is non-empty.",
    )
    return parser.parse_args(argv)


def cf_bin(repo_root: Path) -> str:
    local_bin = repo_root / "adapters" / "edge" / "cloudflare" / "node_modules" / ".bin" / "cf"
    if local_bin.is_file():
        return str(local_bin)
    found = shutil.which("cf")
    if found:
        return found
    return "cf"


def resolve_database_id(repo_root: Path, explicit: str, legacy_db_name: str = "") -> str:
    for candidate in (explicit.strip(), legacy_db_name.strip()):
        if candidate and UUID_RE.match(candidate):
            return candidate
    if explicit.strip():
        raise ValueError(f"Invalid D1 database UUID: {explicit.strip()}")
    config_path = repo_root / "adapters" / "edge" / "cloudflare" / "cloudflare.config.ts"
    if not config_path.is_file():
        raise FileNotFoundError(f"Missing {config_path}; pass --database-id explicitly.")
    match = D1_ID_EXTRACT_RE.search(config_path.read_text(encoding="utf-8"))
    if not match or not UUID_RE.match(match.group(1)):
        raise ValueError(
            f"Could not extract D1 database UUID from {config_path}; pass --database-id explicitly."
        )
    return match.group(1)


def run_d1_sql(
    repo_root: Path, database_id: str, remote: bool, sql: str
) -> subprocess.CompletedProcess[str]:
    edge_dir = repo_root / "adapters" / "edge" / "cloudflare"
    cmd = [
        cf_bin(repo_root),
        "d1",
        "query" if remote else "raw",
        database_id,
    ]
    if not remote:
        cmd.append("--local")
    cmd.extend(["--sql", sql])
    env = dict(os.environ)
    env.setdefault("CF_SEND_TELEMETRY", "false")
    return subprocess.run(
        cmd,
        cwd=edge_dir,
        env=env,
        text=True,
        capture_output=True,
        check=False,
    )


def parse_d1_rows(stdout: str) -> list[dict[str, object]]:
    payload = json.loads(stdout)
    entry = payload[0] if isinstance(payload, list) and payload else payload
    if not isinstance(entry, dict):
        return []
    results = entry.get("results")
    if isinstance(results, list):
        return [r for r in results if isinstance(r, dict)]
    if isinstance(results, dict):
        columns = results.get("columns")
        raw_rows = results.get("rows")
        if isinstance(columns, list) and isinstance(raw_rows, list):
            out: list[dict[str, object]] = []
            for row in raw_rows:
                if isinstance(row, list):
                    out.append({str(col): val for col, val in zip(columns, row)})
            return out
    return []


def existing_tables(repo_root: Path, database_id: str, remote: bool) -> set[str]:
    res = run_d1_sql(
        repo_root,
        database_id,
        remote,
        "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name;",
    )
    if res.returncode != 0:
        raise RuntimeError(res.stderr or res.stdout or "Failed to query sqlite_master")
    return {str(row["name"]) for row in parse_d1_rows(res.stdout) if row.get("name")}


def count_sites(repo_root: Path, database_id: str, remote: bool) -> int:
    res = run_d1_sql(
        repo_root, database_id, remote, "SELECT COUNT(*) AS cnt FROM sites;"
    )
    if res.returncode != 0:
        raise RuntimeError(res.stderr or res.stdout or "Failed to count sites")
    rows = parse_d1_rows(res.stdout)
    return int(rows[0].get("cnt", 0)) if rows else 0


def build_delete_statements(mode: str, tables: set[str]) -> list[str]:
    ordered = [
        "step_up_grants",
        "sessions",
        "auth_challenges",
        "passkey_credentials",
    ]
    if mode == "full-reset":
        ordered.extend(["user_recovery_codes", "mcp_tokens", "user_secrets", "users"])
    stmts: list[str] = []
    for tbl in ordered:
        if tbl in tables:
            stmts.append(f"DELETE FROM {tbl};")
    return stmts


def main(argv: list[str] | None = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)
    repo_root = Path(__file__).resolve().parent.parent
    remote = bool(args.remote)

    try:
        database_id = resolve_database_id(repo_root, args.database_id, args.db_name)
    except Exception as exc:
        print(f"[error] {exc}", file=sys.stderr)
        return 2

    try:
        tables = existing_tables(repo_root, database_id, remote)
    except Exception as exc:
        print(f"[error] {exc}", file=sys.stderr)
        return 1

    if args.mode == "full-reset" and "sites" in tables and not args.force:
        sites_cnt = count_sites(repo_root, database_id, remote)
        if sites_cnt > 0:
            print(
                f"[refused] {database_id} has {sites_cnt} row(s) in sites; "
                "use --mode credentials-only or pass --force.",
                file=sys.stderr,
            )
            return 2

    stmts = build_delete_statements(args.mode, tables)
    if not stmts:
        print("[ok] No matching auth tables found; nothing to delete.")
        return 0

    combined_sql = " ".join(stmts)
    if args.dry_run or not args.confirm:
        prefix = "[dry-run]" if args.dry_run else "[preview]"
        print(f"{prefix} Target: {'remote' if remote else 'local'} ({database_id})")
        print(f"{prefix} SQL: {combined_sql}")
        if not args.confirm and not args.dry_run:
            print("[preview] Re-run with --confirm to execute.", file=sys.stderr)
            return 2
        return 0

    res = run_d1_sql(repo_root, database_id, remote, combined_sql)
    if res.returncode != 0:
        print(res.stdout, end="")
        print(res.stderr, end="", file=sys.stderr)
        return res.returncode

    verify_sql = (
        "SELECT (SELECT COUNT(*) FROM users) AS users, "
        "(SELECT COUNT(*) FROM passkey_credentials) AS creds, "
        "(SELECT COUNT(*) FROM sessions) AS sessions, "
        "(SELECT COUNT(*) FROM auth_challenges) AS challenges;"
    )
    verify = run_d1_sql(repo_root, database_id, remote, verify_sql)
    print(res.stdout.strip())
    if verify.stdout:
        print(verify.stdout.strip())
    return verify.returncode


if __name__ == "__main__":
    sys.exit(main())
