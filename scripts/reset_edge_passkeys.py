#!/usr/bin/env python3
"""Operator script for resetting Edge WebAuthn passkeys and sessions in Cloudflare D1.

Intended for RP ID / domain migrations where existing passkeys bound to an
earlier relying party domain become invalid. Uses Python 3 standard library only.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

DB_NAME_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Reset registered Edge passkeys and sessions in D1."
    )
    parser.add_argument(
        "--db-name",
        default="lsl-edge-db",
        help="D1 database binding name (default: lsl-edge-db).",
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
        help="Target remote Cloudflare D1 database.",
    )
    target_group.add_argument(
        "--local",
        action="store_true",
        help="Target local wrangler D1 database (default).",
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


def wrangler_bin(repo_root: Path) -> Path:
    local_bin = repo_root / "adapters" / "edge" / "cloudflare" / "node_modules" / ".bin" / "wrangler"
    if local_bin.exists():
        return local_bin
    return Path("wrangler")


def run_d1_sql(
    repo_root: Path, db_name: str, remote: bool, sql: str, *, json_output: bool = False
) -> subprocess.CompletedProcess[str]:
    edge_dir = repo_root / "adapters" / "edge" / "cloudflare"
    cmd = [
        str(wrangler_bin(repo_root)),
        "d1",
        "execute",
        db_name,
        "--remote" if remote else "--local",
        "--command",
        sql,
    ]
    if json_output:
        cmd.append("--json")
    return subprocess.run(
        cmd,
        cwd=edge_dir,
        text=True,
        capture_output=True,
        check=False,
    )


def parse_d1_rows(stdout: str) -> list[dict[str, object]]:
    payload = json.loads(stdout)
    if isinstance(payload, list) and payload:
        results = payload[0].get("results", [])
        if isinstance(results, list):
            return [r for r in results if isinstance(r, dict)]
    return []


def existing_tables(repo_root: Path, db_name: str, remote: bool) -> set[str]:
    res = run_d1_sql(
        repo_root,
        db_name,
        remote,
        "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name;",
        json_output=True,
    )
    if res.returncode != 0:
        raise RuntimeError(res.stderr or res.stdout or "Failed to query sqlite_master")
    return {str(row["name"]) for row in parse_d1_rows(res.stdout) if row.get("name")}


def count_sites(repo_root: Path, db_name: str, remote: bool) -> int:
    res = run_d1_sql(
        repo_root, db_name, remote, "SELECT COUNT(*) AS cnt FROM sites;", json_output=True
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
    if not DB_NAME_RE.match(args.db_name):
        print(f"[error] Invalid D1 database name: {args.db_name}", file=sys.stderr)
        return 2

    repo_root = Path(__file__).resolve().parent.parent
    remote = bool(args.remote)

    try:
        tables = existing_tables(repo_root, args.db_name, remote)
    except Exception as exc:
        print(f"[error] {exc}", file=sys.stderr)
        return 1

    if args.mode == "full-reset" and "sites" in tables and not args.force:
        sites_cnt = count_sites(repo_root, args.db_name, remote)
        if sites_cnt > 0:
            print(
                f"[refused] {args.db_name} has {sites_cnt} row(s) in sites; "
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
        print(f"{prefix} Target: {'remote' if remote else 'local'} ({args.db_name})")
        print(f"{prefix} SQL: {combined_sql}")
        if not args.confirm and not args.dry_run:
            print("[preview] Re-run with --confirm to execute.", file=sys.stderr)
            return 2
        return 0

    res = run_d1_sql(repo_root, args.db_name, remote, combined_sql)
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
    verify = run_d1_sql(repo_root, args.db_name, remote, verify_sql)
    print(res.stdout.strip())
    if verify.stdout:
        print(verify.stdout.strip())
    return verify.returncode


if __name__ == "__main__":
    sys.exit(main())
