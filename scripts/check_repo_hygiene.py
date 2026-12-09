#!/usr/bin/env python3
"""Repository security and hygiene scanner for leisure-suit-laravel.

Supports both working-tree/tracked checks (default) and full Git history
blob/object checks (--all-history). Uses Python 3 standard library only.
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path, PurePosixPath


SECRET_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("GitHub classic PAT", re.compile(r"(?<![A-Za-z0-9_])ghp_[A-Za-z0-9]{20,}")),
    ("GitHub fine-grained PAT", re.compile(r"(?<![A-Za-z0-9_])github_pat_[A-Za-z0-9_]{20,}")),
    ("GitHub OAuth token", re.compile(r"(?<![A-Za-z0-9_])gho_[A-Za-z0-9]{20,}")),
    ("GitHub user-to-server token", re.compile(r"(?<![A-Za-z0-9_])ghu_[A-Za-z0-9]{20,}")),
    ("GitHub server-to-server token", re.compile(r"(?<![A-Za-z0-9_])ghs_[A-Za-z0-9]{20,}")),
    ("AWS access key ID", re.compile(r"(?<![A-Za-z0-9_])AKIA[0-9A-Z]{16}(?![A-Za-z0-9])")),
    ("AWS temporary access key ID", re.compile(r"(?<![A-Za-z0-9_])ASIA[0-9A-Z]{16}(?![A-Za-z0-9])")),
    ("PEM private key header", re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")),
    ("OpenAI / generic sk- key", re.compile(r"(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}")),
    ("OpenAI project key", re.compile(r"(?<![A-Za-z0-9_-])sk-proj-[A-Za-z0-9_-]{20,}")),
    ("Stripe live secret key", re.compile(r"(?<![A-Za-z0-9_])sk_live_[0-9A-Za-z]{20,}")),
    ("Stripe restricted live key", re.compile(r"(?<![A-Za-z0-9_])rk_live_[0-9A-Za-z]{20,}")),
    ("Google API key", re.compile(r"(?<![A-Za-z0-9_])AIza[0-9A-Za-z_-]{35}")),
    ("Slack token", re.compile(r"(?<![A-Za-z0-9_])xox[baprs]-[0-9A-Za-z-]{10,}")),
    ("npm token", re.compile(r"(?<![A-Za-z0-9_])npm_[A-Za-z0-9]{36}")),
    ("PyPI token", re.compile(r"(?<![A-Za-z0-9_])pypi-[A-Za-z0-9_-]{32,}")),
    ("Bearer token", re.compile(r"\bBearer\s+[A-Za-z0-9._-]{20,}")),
)

FORBIDDEN_EXTENSIONS: tuple[str, ...] = (
    ".bin",
    ".gguf",
    ".wav",
    ".sqlite",
    ".sqlite3",
    ".db",
    ".pem",
    ".key",
    ".p12",
    ".pfx",
)

FORBIDDEN_DIRS: frozenset[str] = frozenset(
    {".cloudflare", ".wrangler", "models", "dist", "js-build", "compiled"}
)

# Built dynamically so this script does not contain literal host path segments.
HOST_PATH_RE = re.compile(
    r"(?<![A-Za-z0-9_])/(?:" + "Users" + "|" + "home" + r")/[A-Za-z0-9._-]*"
)

SHA_USES_RE = re.compile(
    r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*@[0-9a-f]{40}$"
)
USES_LINE_RE = re.compile(r"^\s*(?:-\s*)?uses:\s*(.+?)\s*$")
TOP_PERMISSIONS_RE = re.compile(r"^permissions:\s*(?:#.*)?$|^permissions:\s*\{.*\}\s*(?:#.*)?$")
RUNNABLE_PREFIXES: tuple[str, ...] = (
    "core/",
    "lang/",
    "adapters/",
    "scripts/",
    "tests/",
    "examples/",
    ".github/workflows/",
)
RUNNABLE_EXTENSIONS: tuple[str, ...] = (".toml", ".yml", ".yaml", ".json")


def run_git(repo_root: Path, args: list[str]) -> bytes:
    res = subprocess.run(
        ["git", *args],
        cwd=repo_root,
        capture_output=True,
        check=True,
    )
    return res.stdout


def redact_match(text: str) -> str:
    prefix = text[:6] if len(text) >= 6 else text[:4]
    return f"{prefix}***(len={len(text)})"


def list_tracked_files(repo_root: Path) -> list[str]:
    raw = run_git(repo_root, ["ls-files", "-z"])
    return [p for p in raw.decode("utf-8", errors="replace").split("\0") if p]


def scan_text_for_secrets(text: str, location: str) -> list[str]:
    findings: list[str] = []
    for lineno, line in enumerate(text.splitlines(), start=1):
        for label, pattern in SECRET_PATTERNS:
            for match in pattern.finditer(line):
                findings.append(
                    f"{location}:{lineno}: {label} ({redact_match(match.group(0))})"
                )
    return findings


def is_forbidden_artifact_path(rel_path: str) -> str | None:
    posix = PurePosixPath(rel_path)
    name = posix.name
    lower_name = name.lower()
    if name == ".env" or name.startswith(".env.") or name == ".dev.vars":
        return f"forbidden env/secrets filename ({name})"
    if lower_name.endswith(FORBIDDEN_EXTENSIONS):
        return f"forbidden binary/state/key extension ({name})"
    for parent in posix.parts[:-1]:
        if parent in FORBIDDEN_DIRS:
            return f"forbidden build/model/state directory ({parent}/)"
    return None


def is_runnable_config_or_source(rel_path: str) -> bool:
    if rel_path in {"mise.toml", "info.rkt"}:
        return True
    if rel_path.endswith(RUNNABLE_EXTENSIONS):
        return True
    if rel_path.startswith(RUNNABLE_PREFIXES):
        return True
    return False


def check_secrets(
    repo_root: Path, tracked_files: list[str], all_history: bool
) -> tuple[list[str], int, int]:
    findings: list[str] = []
    for rel_path in tracked_files:
        full_path = repo_root / rel_path
        if not full_path.is_file():
            continue
        text = full_path.read_bytes().decode("utf-8", errors="replace")
        findings.extend(scan_text_for_secrets(text, f"working-tree:{rel_path}"))

    commit_count = 0
    blob_count = 0
    if all_history:
        commit_count = int(
            run_git(repo_root, ["rev-list", "--count", "--all"])
            .decode("utf-8")
            .strip()
            or "0"
        )
        obj_raw = run_git(repo_root, ["rev-list", "--objects", "--all"]).decode(
            "utf-8", errors="replace"
        )
        sha_to_paths: dict[str, set[str]] = {}
        ordered_shas: list[str] = []
        for line in obj_raw.splitlines():
            if not line.strip():
                continue
            parts = line.split(" ", 1)
            sha = parts[0]
            obj_path = parts[1] if len(parts) > 1 else ""
            if sha not in sha_to_paths:
                sha_to_paths[sha] = set()
                ordered_shas.append(sha)
            if obj_path:
                sha_to_paths[sha].add(obj_path)

        if ordered_shas:
            batch_input = ("\n".join(ordered_shas) + "\n").encode("ascii")
            batch_res = subprocess.run(
                ["git", "cat-file", "--batch"],
                cwd=repo_root,
                input=batch_input,
                capture_output=True,
                check=True,
            )
            data = batch_res.stdout
            pos = 0
            total = len(data)
            while pos < total:
                nl = data.find(b"\n", pos)
                if nl == -1:
                    break
                header = data[pos:nl].decode("utf-8", errors="replace")
                pos = nl + 1
                header_parts = header.split(" ")
                if len(header_parts) < 3 or header_parts[1] == "missing":
                    continue
                obj_sha, obj_type, size_str = (
                    header_parts[0],
                    header_parts[1],
                    header_parts[2],
                )
                size = int(size_str)
                content = data[pos : pos + size]
                pos += size + 1
                if obj_type != "blob":
                    continue
                blob_count += 1
                paths = sorted(sha_to_paths.get(obj_sha, set()))
                label_path = paths[0] if paths else "<unnamed>"
                text = content.decode("utf-8", errors="replace")
                findings.extend(
                    scan_text_for_secrets(text, f"git-blob:{obj_sha[:12]}({label_path})")
                )

    return findings, commit_count, blob_count


def check_forbidden_artifacts(
    repo_root: Path, tracked_files: list[str], all_history: bool
) -> tuple[list[str], int]:
    findings: list[str] = []
    seen_paths: set[str] = set()

    for rel_path in tracked_files:
        seen_paths.add(rel_path)
        reason = is_forbidden_artifact_path(rel_path)
        if reason:
            findings.append(f"tracked:{rel_path}: {reason}")

    historical_paths: set[str] = set()
    if all_history:
        obj_raw = run_git(repo_root, ["rev-list", "--objects", "--all"]).decode(
            "utf-8", errors="replace"
        )
        for line in obj_raw.splitlines():
            parts = line.split(" ", 1)
            if len(parts) < 2:
                continue
            obj_path = parts[1].strip()
            if not obj_path or obj_path in historical_paths:
                continue
            historical_paths.add(obj_path)
            if obj_path in seen_paths:
                continue
            reason = is_forbidden_artifact_path(obj_path)
            if reason:
                findings.append(f"history:{obj_path}: {reason}")

    return findings, len(historical_paths)


def strip_yaml_inline_comment(value: str) -> str:
    in_single = False
    in_double = False
    for idx, ch in enumerate(value):
        if ch == "'" and not in_double:
            in_single = not in_single
        elif ch == '"' and not in_single:
            in_double = not in_double
        elif ch == "#" and not in_single and not in_double:
            if idx == 0 or value[idx - 1].isspace():
                return value[:idx].strip()
    return value.strip()


def unquote_yaml_scalar(value: str) -> str:
    if len(value) >= 2 and (
        (value[0] == '"' and value[-1] == '"')
        or (value[0] == "'" and value[-1] == "'")
    ):
        return value[1:-1]
    return value


def check_workflows(repo_root: Path) -> tuple[list[str], list[str]]:
    findings: list[str] = []
    workflows_dir = repo_root / ".github" / "workflows"
    workflow_files = sorted(
        p for p in workflows_dir.glob("*.y*ml") if p.is_file()
    )
    if not workflow_files:
        findings.append(".github/workflows/: no workflow YAML files found")
        return findings, []

    checked_paths: list[str] = []
    for wf in workflow_files:
        rel_wf = wf.relative_to(repo_root).as_posix()
        checked_paths.append(rel_wf)
        lines = wf.read_text(encoding="utf-8").splitlines()

        has_top_permissions = False
        in_jobs = False
        jobs_indent = 0
        current_job: str | None = None
        job_indent = 0
        job_has_permissions: dict[str, bool] = {}

        for lineno, raw_line in enumerate(lines, start=1):
            stripped = raw_line.strip()
            if not stripped or stripped.startswith("#"):
                continue

            indent = len(raw_line) - len(raw_line.lstrip(" "))

            if indent == 0 and TOP_PERMISSIONS_RE.match(stripped):
                has_top_permissions = True
                if "write-all" in stripped or "read-all" in stripped:
                    findings.append(
                        f"{rel_wf}:{lineno}: overly broad permissions ({stripped})"
                    )

            if indent == 0 and stripped == "jobs:":
                in_jobs = True
                jobs_indent = indent
                current_job = None
                continue
            if indent == 0 and stripped != "jobs:":
                in_jobs = False
                current_job = None

            if in_jobs:
                if indent > jobs_indent and current_job is None and stripped.endswith(":"):
                    job_indent = indent
                    current_job = stripped[:-1].strip()
                    job_has_permissions[current_job] = False
                elif indent == job_indent and stripped.endswith(":"):
                    current_job = stripped[:-1].strip()
                    job_has_permissions[current_job] = False
                elif current_job is not None and indent > job_indent:
                    if stripped.startswith("permissions:"):
                        job_has_permissions[current_job] = True
                        if "write-all" in stripped or "read-all" in stripped:
                            findings.append(
                                f"{rel_wf}:{lineno}: overly broad job permissions ({stripped})"
                            )

            uses_match = USES_LINE_RE.match(raw_line)
            if uses_match:
                raw_target = strip_yaml_inline_comment(uses_match.group(1))
                target = unquote_yaml_scalar(raw_target)
                if target.startswith("./"):
                    continue
                if not SHA_USES_RE.match(target):
                    findings.append(
                        f"{rel_wf}:{lineno}: action not pinned to 40-char lowercase commit SHA ({target})"
                    )

        if not has_top_permissions:
            if not job_has_permissions or not all(job_has_permissions.values()):
                findings.append(
                    f"{rel_wf}: missing explicit top-level or per-job permissions block"
                )

    return findings, checked_paths


def check_host_paths(repo_root: Path, tracked_files: list[str]) -> tuple[list[str], int]:
    findings: list[str] = []
    scanned = 0
    for rel_path in tracked_files:
        if not is_runnable_config_or_source(rel_path):
            continue
        full_path = repo_root / rel_path
        if not full_path.is_file():
            continue
        scanned += 1
        text = full_path.read_bytes().decode("utf-8", errors="replace")
        for lineno, line in enumerate(text.splitlines(), start=1):
            match = HOST_PATH_RE.search(line)
            if match:
                findings.append(
                    f"{rel_path}:{lineno}: host-specific user path ({match.group(0)})"
                )
    return findings, scanned


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Verify repository security, secret hygiene, workflow pinning, and path portability."
    )
    parser.add_argument(
        "--all-history",
        action="store_true",
        help="Scan all Git commits, blobs, and historical object paths in addition to tracked files.",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)
    repo_root = Path(__file__).resolve().parent.parent
    tracked_files = list_tracked_files(repo_root)

    secret_findings, commit_count, blob_count = check_secrets(
        repo_root, tracked_files, args.all_history
    )
    artifact_findings, hist_path_count = check_forbidden_artifacts(
        repo_root, tracked_files, args.all_history
    )
    workflow_findings, workflow_paths = check_workflows(repo_root)
    host_findings, runnable_count = check_host_paths(repo_root, tracked_files)

    all_findings = [
        *secret_findings,
        *artifact_findings,
        *workflow_findings,
        *host_findings,
    ]

    if secret_findings:
        for item in secret_findings:
            print(f"[fail] secret: {item}", file=sys.stderr)
    else:
        if args.all_history:
            print(
                f"[ok] 0 secret patterns across {len(tracked_files)} tracked files "
                f"({commit_count} commits / {blob_count} blobs scanned)"
            )
        else:
            print(f"[ok] 0 secret patterns across {len(tracked_files)} tracked files")

    if artifact_findings:
        for item in artifact_findings:
            print(f"[fail] artifact: {item}", file=sys.stderr)
    else:
        if args.all_history:
            print(
                f"[ok] 0 forbidden artifacts across {len(tracked_files)} tracked paths "
                f"({hist_path_count} historical object paths)"
            )
        else:
            print(f"[ok] 0 forbidden artifacts across {len(tracked_files)} tracked paths")

    if workflow_findings:
        for item in workflow_findings:
            print(f"[fail] workflow: {item}", file=sys.stderr)
    else:
        wf_list = ", ".join(workflow_paths)
        print(
            f"[ok] {len(workflow_paths)} workflow file(s) ({wf_list}) "
            "actions pinned to 40-char commit SHAs with explicit permissions"
        )

    if host_findings:
        for item in host_findings:
            print(f"[fail] host-path: {item}", file=sys.stderr)
    else:
        print(
            f"[ok] 0 host-specific user paths across {runnable_count} runnable config/source files"
        )

    return 1 if all_findings else 0


if __name__ == "__main__":
    sys.exit(main())
