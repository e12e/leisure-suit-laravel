# Security Audit — Repository History & CI Hardening (PR 17)

## Audit Scope

- **Repository:** `e12e/leisure-suit-laravel` (baseline `main` at `757905b`, branched on `chore/security-audit-and-ci-hardening`)
- **History inspected:** All commits, trees, and blobs reachable from `git log --all` / `git rev-list --objects --all` (47 commits, 91 unique blobs, 76 historical object paths prior to PR 17)
- **Working tree inspected:** All tracked files (`git ls-files`), `.gitignore`, `mise.toml`, `.github/workflows/ci.yml`, `.github/workflows/pages.yml`, and untracked/ignored path status (`git status --short --branch -uall`)

## Findings & Remediations

1. **Secrets and Credentials in Git History and Tracked Files — Clean**
   - **Finding:** Zero matches across all tracked files and all historical Git blobs for GitHub PATs (`ghp_`, `github_pat_`, `gho_`, `ghu_`, `ghs_`), AWS access key IDs (`AKIA`, `ASIA`), PEM private key headers, OpenAI/Stripe/Google/Slack/npm/PyPI tokens, or Bearer tokens.
   - **Action:** Added automated detection across both tracked files and full Git history via `scripts/check_repo_hygiene.py --all-history`.

2. **Forbidden Artifacts and Untracked Local Files — Remediated**
   - **Finding:** Zero `.env`, `.env.*`, `.dev.vars`, `.bin`, `.gguf`, `.wav`, `.sqlite`, `.sqlite3`, `.db`, key/certificate files, or build directories (`compiled/`, `dist/`, `js-build/`, `models/`, `.wrangler/`) have ever been committed to Git history.
   - **Finding (Working Tree):** Local `.env` was already ignored (`.gitignore:3`), and `PLAN.html` remains untracked. However, `.wrangler/cache/wrangler-account.json` was present in the working directory and unignored by `.gitignore`.
   - **Action:** Hardened `.gitignore` to ignore `.wrangler/`, `.env.*`, `.dev.vars`, `*.sqlite`, `*.sqlite3`, `*.db`, `*.sqlite-wal`, `*.sqlite-shm`, `__pycache__/`, and `*.pyc`. Confirmed `.env` and `.wrangler/cache/wrangler-account.json` are ignored and `PLAN.html` remains untracked and unmodified.

3. **Machine-Specific User Paths in Task Configuration — Remediated**
   - **Finding:** `mise.toml` lines 31, 35, and 39 invoked `/Users/e12e/.local/share/mise/shims/python3` and `/Users/e12e/.local/share/mise/shims/node`. `AGENTS.md:19` also mentions the local developer shim paths as documentation.
   - **Action:** Updated `mise.toml` to invoke portable `python3` and `node` commands (resolved via `mise` / `PATH`), added `[tasks.check-hygiene]`, and retained `"/Applications/Racket v9.3/bin/racket"` and `"/Applications/Racket v9.3/bin/raco"` per `AGENTS.md`. Left `AGENTS.md:19` intact as local developer documentation.

4. **GitHub Actions Pinning and Permissions — Remediated**
   - **Finding:** `.github/workflows/ci.yml` lacked an explicit `permissions:` block and used mutable version tags (`@v6`, `@v1.16`, `@v4`). `.github/workflows/pages.yml` declared explicit permissions (`contents: read`, `pages: write`, `id-token: write`) but used mutable action tags (`@v6`, `@v1.16`, `@v4`, `@v5`, `@v3`).
   - **Action:**
     - Added top-level `permissions: contents: read` to `.github/workflows/ci.yml`.
     - Configured `fetch-depth: 0` on `actions/checkout` in `.github/workflows/ci.yml` and added the `python3 scripts/check_repo_hygiene.py --all-history` CI step.
     - Pinned all third-party actions in both `.github/workflows/ci.yml` and `.github/workflows/pages.yml` to immutable 40-character commit SHAs:
       - `actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803` (`# v6`)
       - `Bogdanp/setup-racket@8889db76ff6cdc86df8aa09fdd1729cd090b7144` (`# v1.16`)
       - `actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020` (`# v4`)
       - `actions/configure-pages@983d7736d9b0ae728b81ab479565c72886d7745b` (`# v5`)
       - `actions/upload-pages-artifact@56afc609e74202658d3ffba0e8f6dda462b719fa` (`# v3`)
       - `actions/deploy-pages@d6db90164ac5ed86f2b6aed7e0febac5b3c0c03e` (`# v4`)

## Verification & Ongoing CI Gate

- Local verification commands:
  - `/opt/homebrew/bin/mise run check-hygiene` (executes `python3 scripts/check_repo_hygiene.py --all-history`)
  - `/opt/homebrew/bin/mise run test`
  - `/opt/homebrew/bin/mise run build-browser`
  - `/opt/homebrew/bin/mise run smoke-browser`
- Ongoing CI gate: `.github/workflows/ci.yml` executes `python3 scripts/check_repo_hygiene.py --all-history` on every `pull_request` and `push` to `main`.
