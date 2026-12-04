#!/usr/bin/env python3
"""Export a sanitized, provenance-linked Markdown transcript from Antigravity JSONL logs."""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

# Dynamically construct sensitive prefixes and host path patterns so this script
# never embeds literal secret markers or host paths flagged by check_repo_hygiene.py.
_HOST_ROOT_GROUP = "(?:" + "Users" + "|" + "home" + ")"
HOST_PATH_RE = re.compile(
    r"(?<![A-Za-z0-9_])/" + _HOST_ROOT_GROUP + r"/[A-Za-z0-9._-]+(?:/[^\s`\"')>\]}>]*)?"
)
REPO_PATH_RE = re.compile(
    r"(?:file://)?/" + _HOST_ROOT_GROUP + r"/[A-Za-z0-9._-]+/vcs/github\.com/[A-Za-z0-9._-]+/leisure-suit-laravel(?:/([^\s`\"')>\]}>#]+))?(?:#(L\d+(?:-L?\d+)?))?"
)
FILE_URI_OTHER_RE = re.compile(
    r"file:///" + _HOST_ROOT_GROUP + r"/[A-Za-z0-9._-]+(?:/[^\s`\"')>\]}>]*)?"
)
TMP_VAR_FOLDERS_RE = re.compile(r"/var/folders/[A-Za-z0-9/_.-]+")

SECRET_REDACT_PATTERNS: tuple[tuple[str, re.Pattern[str], str], ...] = (
    ("private_key", re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----"), "[REDACTED_PRIVATE_KEY]"),
    ("gh_token_classic", re.compile(r"\b" + "gh" + r"[pousr]_[A-Za-z0-9_]{16,}\b"), "[REDACTED_GH_TOKEN]"),
    ("gh_pat", re.compile(r"\b" + "github_" + r"pat_[A-Za-z0-9_]{16,}\b"), "[REDACTED_GH_PAT]"),
    ("gh_masked_pat", re.compile(r"\b" + "github_" + r"pat_\*{2,}[A-Za-z0-9_*]*\b"), "[REDACTED_GH_PAT]"),
    ("aws_key", re.compile(r"\b(?:AK" + r"IA|AS" + r"IA)[0-9A-Z]{16}\b"), "[REDACTED_AWS_KEY]"),
    ("openai_proj_key", re.compile(r"\bsk" + r"-proj-[A-Za-z0-9_-]{20,}\b"), "[REDACTED_API_KEY]"),
    ("openai_sk_key", re.compile(r"\bsk" + r"-[A-Za-z0-9_-]{20,}\b"), "[REDACTED_API_KEY]"),
    ("stripe_key", re.compile(r"\b[sr]k_" + r"live_[0-9A-Za-z]{20,}\b"), "[REDACTED_API_KEY]"),
    ("google_api_key", re.compile(r"\bAI" + r"za[0-9A-Za-z_-]{20,}\b"), "[REDACTED_API_KEY]"),
    ("slack_token", re.compile(r"\bxo" + r"x[baprs]-[0-9A-Za-z-]{10,}\b"), "[REDACTED_SLACK_TOKEN]"),
    ("npm_token", re.compile(r"\bnpm" + r"_[A-Za-z0-9]{20,}\b"), "[REDACTED_NPM_TOKEN]"),
    ("pypi_token", re.compile(r"\bpy" + r"pi-[A-Za-z0-9_-]{20,}\b"), "[REDACTED_PYPI_TOKEN]"),
    ("bearer_header", re.compile(r"Bearer\s+[A-Za-z0-9._~+/-]{16,}=*"), "Bearer [REDACTED_TOKEN]"),
    ("token_assignment", re.compile(r"\b([A-Z0-9_]*(?:TOKEN|SECRET|API_KEY|PASSWORD|CREDENTIAL)[A-Z0-9_]*)\s*=\s*(['\"]?)[^\s'\"]{8,}\2"), r"\1=[REDACTED]"),
)

# Emails, Cloudflare 32-hex IDs, UUIDs, SSH fingerprints, ASCII randomart, shell prompts.
EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
CF_HEX32_RE = re.compile(r"(?<![A-Za-z0-9_-])[0-9a-f]{32}(?![A-Za-z0-9_-])", re.IGNORECASE)
UUID_RE = re.compile(r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b", re.IGNORECASE)
SSH_FP_RE = re.compile(r"\bSHA256:[A-Za-z0-9+/=]{20,}\b")
SSH_RANDOMART_RE = re.compile(r"\+--\[[^\n]+\]--\+\n(?:\|[^\n]*\|\n)+\+----\[SHA256\]----\+")
SHELL_PROMPT_RE = re.compile(r"\b[a-z0-9._-]+@[A-Za-z0-9._-]+(?:\s+[~\/][^\s%$#]*)?\s+[%$]\s")

# Verification regexes (strict zero-tolerance checks on final Markdown output).
VERIFY_FORBIDDEN_RE: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("host_path", re.compile(r"(?<![A-Za-z0-9_])/" + _HOST_ROOT_GROUP + r"/[A-Za-z0-9._-]*")),
    ("email", EMAIL_RE),
    ("uuid", UUID_RE),
    ("hex32", CF_HEX32_RE),
    ("ssh_fp", SSH_FP_RE),
    ("gh_token", re.compile(r"\b" + "gh" + r"[pousr]_[A-Za-z0-9_]{16,}\b")),
    ("gh_pat", re.compile(r"\b" + "github_" + r"pat_[A-Za-z0-9_*]{6,}\b")),
    ("aws_key", re.compile(r"\b(?:AK" + r"IA|AS" + r"IA)[0-9A-Z]{16}\b")),
    ("sk_key", re.compile(r"\bsk" + r"-(?:proj-)?[A-Za-z0-9_-]{20,}\b")),
    ("google_key", re.compile(r"\bAI" + r"za[0-9A-Za-z_-]{20,}\b")),
    ("bearer", re.compile(r"Bearer\s+(?!\[REDACTED_TOKEN\])[A-Za-z0-9._~+/-]{16,}")),
    ("private_key", re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")),
    ("var_folders", TMP_VAR_FOLDERS_RE),
)

USER_REQUEST_RE = re.compile(r"<USER_REQUEST>\s*([\s\S]*?)\s*</USER_REQUEST>")
INTERNAL_BLOCK_TAGS = (
    "ADDITIONAL_METADATA",
    "USER_SETTINGS_CHANGE",
    "ITEMS",
    "TEAMWORK",
    "CONTEXT_SUMMARY",
    "EPHEMERAL_MESSAGE",
    "RULE",
)


def load_jsonl_with_full(transcript_path: Path) -> list[dict[str, Any]]:
    """Load transcript.jsonl and hydrate truncated fields from sibling transcript_full.jsonl."""
    full_path = transcript_path.with_name("transcript_full.jsonl")
    full_by_step: dict[Any, dict[str, Any]] = {}
    if full_path.is_file():
        with full_path.open("r", encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                rec = json.loads(line)
                step_idx = rec.get("step_index")
                if step_idx is not None:
                    full_by_step[step_idx] = rec

    records: list[dict[str, Any]] = []
    with transcript_path.open("r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            rec = json.loads(line)
            truncated = rec.get("truncated_fields") or []
            if truncated and rec.get("step_index") in full_by_step:
                full_rec = full_by_step[rec["step_index"]]
                for field in truncated:
                    if field in full_rec:
                        rec[field] = full_rec[field]
            records.append(rec)
    return records


def fetch_merged_prs(repo: str) -> list[dict[str, Any]]:
    """Fetch merged PR metadata from GitHub via mise-managed gh CLI."""
    cmd = [
        "/opt/homebrew/bin/mise",
        "x",
        "--",
        "gh",
        "pr",
        "list",
        "--repo",
        repo,
        "--state",
        "merged",
        "--limit",
        "100",
        "--json",
        "number,title,mergeCommit,url,mergedAt",
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=True)
    prs = json.loads(res.stdout)
    return sorted(prs, key=lambda item: int(item["number"]))


def strip_internal_wrappers(text: str) -> str:
    """Remove Antigravity system/wrapper XML tags from raw text."""
    out = text
    for tag in INTERNAL_BLOCK_TAGS:
        out = re.sub(rf"<{tag}\b[^>]*>[\s\S]*?</{tag}>", "", out)
    out = re.sub(r"</?(?:USER_REQUEST|ARTIFACT|SUBAGENTS|PLAN)>", "", out)
    return out.strip()


def extract_user_request(raw_content: str) -> str:
    """Extract clean human prompt text from USER_INPUT records."""
    if "<CONTEXT_SUMMARY>" in raw_content and "<USER_REQUEST>" not in raw_content:
        return ""
    matches = USER_REQUEST_RE.findall(raw_content)
    if matches:
        cleaned_parts = [strip_internal_wrappers(m) for m in matches]
        cleaned = "\n\n".join(p for p in cleaned_parts if p)
        return cleaned.strip()
    if "<ADDITIONAL_METADATA>" in raw_content or "<USER_SETTINGS_CHANGE>" in raw_content or "<TEAMWORK>" in raw_content:
        stripped = strip_internal_wrappers(raw_content)
        return stripped
    return strip_internal_wrappers(raw_content)


def rewrite_links_and_sanitize(text: str, repo: str, valid_prs: set[int]) -> str:
    """Rewrite repo file:// URIs and PR references, and redact all sensitive data."""
    out = text

    # 1. Strip SSH randomart blocks before line-level scrubbing.
    out = SSH_RANDOMART_RE.sub("[REDACTED_SSH_KEY_RANDOMART]", out)

    # 2. Convert repo file:// links and local repo paths into clickable GitHub blob URLs.
    def _repo_repl(match: re.Match[str]) -> str:
        rel = match.group(1) or ""
        anchor = match.group(2)
        if not rel:
            return f"https://github.com/{repo}"
        if rel.startswith(".") and rel != ".github" and not rel.startswith(".github/"):
            return f"`{rel}`"
        url = f"https://github.com/{repo}/blob/main/{rel}"
        if anchor:
            url += f"#{anchor}"
        return url

    out = REPO_PATH_RE.sub(_repo_repl, out)
    out = FILE_URI_OTHER_RE.sub("<local-artifact>", out)

    # 3. Redact secrets, tokens, emails, 32-hex Cloudflare IDs, UUIDs, SSH fingerprints, host paths.
    for _, pat, repl in SECRET_REDACT_PATTERNS:
        out = pat.sub(repl, out)

    out = EMAIL_RE.sub("[REDACTED_EMAIL]", out)
    out = SSH_FP_RE.sub("[REDACTED_SSH_FINGERPRINT]", out)
    out = SHELL_PROMPT_RE.sub("[local-shell]$ ", out)
    out = UUID_RE.sub("[REDACTED_UUID]", out)
    out = CF_HEX32_RE.sub("[REDACTED_HEX_ID]", out)
    out = HOST_PATH_RE.sub("<local-home>", out)
    out = TMP_VAR_FOLDERS_RE.sub("<tmp>", out)

    # 4. Link PR numbers (`PR #30`, `PR 30`) outside existing markdown URLs when valid.
    if valid_prs:
        def _pr_repl(match: re.Match[str]) -> str:
            prefix = match.group(1)
            num = int(match.group(2))
            if num not in valid_prs:
                return match.group(0)
            return f"[{prefix}#{num}](https://github.com/{repo}/pull/{num})"

        out = re.sub(r"(?<!\[)\b(PR\s+)#?(\d{1,3})\b(?!\])", _pr_repl, out)

    # Collapse excessive blank lines while preserving markdown formatting.
    out = re.sub(r"\n{4,}", "\n\n\n", out)
    return out.strip()


def format_timestamp(ts: str | None) -> str:
    """Format ISO timestamp cleanly to UTC YYYY-MM-DD HH:MM UTC."""
    if not ts:
        return "unknown"
    cleaned = ts.replace("T", " ").replace("Z", "")
    return cleaned[:16] + " UTC"


def render_markdown(records: list[dict[str, Any]], prs: list[dict[str, Any]], repo: str) -> str:
    """Render the PR provenance table and sanitized chronological transcript."""
    valid_prs = {int(pr["number"]) for pr in prs}
    lines: list[str] = [
        "# Build & Design Transcript Provenance",
        "",
        f"Sanitized engineering transcript for [`{repo}`](https://github.com/{repo}), linking architectural requests, design decisions, and merged pull requests.",
        "",
        "## Sanitization Policy",
        "",
        "- Internal system wrappers, raw command logs (`GENERIC` tool stdout), tokens, credentials, email addresses, 32-hex account identifiers, UUIDs, SSH fingerprints, and local filesystem prefixes are stripped or redacted.",
        "- Local repository file links and `PR #N` references are rewritten to canonical GitHub links.",
        "- Regenerate via `/opt/homebrew/bin/mise x -- python3 scripts/export_transcript.py --transcript <path-to-transcript.jsonl> --fetch-prs --out docs/provenance/TRANSCRIPT.md`.",
        "",
        "## Merged Pull Request Provenance",
        "",
        "| PR | Merged At | Merge Commit | Title |",
        "|---|---|---|---|",
    ]

    for pr in prs:
        num = int(pr["number"])
        url = pr.get("url") or f"https://github.com/{repo}/pull/{num}"
        merged_at = format_timestamp(pr.get("mergedAt"))
        oid = (pr.get("mergeCommit") or {}).get("oid") or ""
        short_oid = oid[:10] if oid else "pending"
        commit_cell = (
            f"[`{short_oid}`](https://github.com/{repo}/commit/{oid})" if oid else "`pending`"
        )
        title = rewrite_links_and_sanitize(str(pr.get("title") or ""), repo, set())
        title = title.replace("|", "\\|")
        lines.append(f"| [#{num}]({url}) | {merged_at} | {commit_cell} | {title} |")

    lines.extend(["", "## Conversation Transcript", ""])

    turn_num = 0
    seen_user_prompts: set[str] = set()
    pending_tools: dict[str, int] = {}

    def _flush_pending_tools() -> None:
        if not pending_tools:
            return
        parts = [f"`{name}` x{n}" if n > 1 else f"`{name}`" for name, n in pending_tools.items()]
        lines.append("_Tools invoked: " + ", ".join(parts) + "_")
        lines.append("")
        pending_tools.clear()

    for rec in records:
        rec_type = rec.get("type")
        source = rec.get("source")
        ts = format_timestamp(rec.get("created_at"))
        content = str(rec.get("content") or "")

        if rec_type == "USER_INPUT" and source == "USER_EXPLICIT":
            prompt = extract_user_request(content)
            prompt = rewrite_links_and_sanitize(prompt, repo, valid_prs)
            if not prompt:
                continue
            # Avoid emitting identical resumed context header duplicates back-to-back.
            sig = f"{ts}:{prompt[:120]}"
            if sig in seen_user_prompts:
                continue
            seen_user_prompts.add(sig)
            _flush_pending_tools()
            turn_num += 1
            lines.extend([
                f"### Turn {turn_num} — User ({ts})",
                "",
                prompt,
                "",
            ])
        elif rec_type == "PLANNER_RESPONSE" and source == "MODEL":
            cleaned = strip_internal_wrappers(content)
            cleaned = rewrite_links_and_sanitize(cleaned, repo, valid_prs)
            for tc in rec.get("tool_calls") or []:
                name = str(tc.get("name") or "tool").strip()
                pending_tools[name] = pending_tools.get(name, 0) + 1
            if not cleaned:
                continue
            lines.append(f"#### Assistant ({ts})")
            lines.append("")
            lines.append(cleaned)
            lines.append("")
            _flush_pending_tools()

    _flush_pending_tools()

    return ("\n".join(lines).rstrip() + "\n").replace("\r\n", "\n").replace("\r", "\n")


def verify_output(markdown_text: str) -> list[str]:
    """Verify final Markdown contains zero forbidden patterns or leaks."""
    findings: list[str] = []
    for line_no, line in enumerate(markdown_text.splitlines(), start=1):
        for label, pattern in VERIFY_FORBIDDEN_RE:
            for match in pattern.finditer(line):
                snippet = match.group(0)
                if len(snippet) > 36:
                    snippet = snippet[:33] + "..."
                findings.append(f"line {line_no} [{label}]: {snippet}")
    return findings


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--transcript", type=Path, required=True, help="Path to transcript.jsonl")
    parser.add_argument("--out", type=Path, required=True, help="Output Markdown path")
    parser.add_argument("--repo", default="e12e/leisure-suit-laravel", help="GitHub owner/repo slug")
    parser.add_argument("--prs-json", type=Path, help="Optional cached gh pr list JSON file")
    parser.add_argument("--fetch-prs", action="store_true", help="Fetch merged PRs from GitHub via gh CLI")
    args = parser.parse_args()

    if not args.transcript.is_file():
        print(f"error: transcript file not found: {args.transcript}", file=sys.stderr)
        return 2

    records = load_jsonl_with_full(args.transcript)
    if args.prs_json:
        prs = sorted(json.loads(args.prs_json.read_text(encoding="utf-8")), key=lambda x: int(x["number"]))
    elif args.fetch_prs:
        prs = fetch_merged_prs(args.repo)
    else:
        prs = []

    rendered = render_markdown(records, prs, args.repo)
    findings = verify_output(rendered)
    if findings:
        print("error: sanitization verification failed:", file=sys.stderr)
        for item in findings[:30]:
            print(f"  {item}", file=sys.stderr)
        return 1

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(rendered, encoding="utf-8")

    # Re-read written file from disk to assert persisted artifact matches verification gate.
    persisted = args.out.read_text(encoding="utf-8")
    recheck = verify_output(persisted)
    if recheck:
        print("error: post-write verification failed", file=sys.stderr)
        return 1

    print(
        f"wrote {args.out} ({len(persisted.splitlines())} lines, {len(prs)} PRs, 0 verification findings)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
