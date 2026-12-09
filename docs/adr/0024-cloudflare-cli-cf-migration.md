# ADR 0024: Migration from Wrangler and Dashboard Operations to Cloudflare CLI (`cf` 1.0)

- **Status:** Accepted
- **Date:** 2026-12-09
- **Deciders:** `e12e`, Antigravity session

## Context

On December 8, 2026, Cloudflare released **Cloudflare CLI (`cf`) 1.0** in general availability (`npm install cf`) as the unified CLI for Workers projects and the full Cloudflare REST API schema (2,900+ resource commands across D1, R2, Workers secrets, Rulesets/WAF, Billing spend policies, DNS, and Pages).

Previously, `leisure-suit-laravel` used `wrangler` (`wrangler.toml`, `wrangler.example.toml`, `wrangler deploy`, `wrangler d1 execute`, `wrangler r2 object put`, `wrangler secret put`) alongside manual Cloudflare web dashboard instructions in `docs/SELF_HOSTING.md` and `docs/reviews/2026-12-06-redteam-playtest-and-tutorial-review.md`.

## Decision

1. **Typed programmatic configuration (`cloudflare.config.ts` + `@cloudflare/vite-plugin` 2.0):**
   - Replace `adapters/edge/cloudflare/wrangler.toml` and `wrangler.example.toml` with typed TypeScript configurations (`adapters/edge/cloudflare/cloudflare.config.ts` and `cloudflare.config.example.ts`) importing `bindings`, `defineConfig`, and `triggers` from `"cf/config"`.
   - Add `adapters/edge/cloudflare/vite.config.ts` using `@cloudflare/vite-plugin` (`^2.0.1`) and `vite` (`^8.0.0`) with `publicDir: "../../../dist"` so `cf build` emits Build Output v1 (`.cloudflare/output/v1/`) and `cf deploy --prebuilt` deploys the exact built artifact.
2. **Switch package dependencies and scripts to `cf`:**
   - Replace `"wrangler"` with `"cf": "^1.0.0"`, `"@cloudflare/vite-plugin": "^2.0.1"`, `"vite": "^8.0.0"`, and `"esbuild": "^0.28.0"` (used by `tests/unit/workerd-runtime.test.mjs`) in `adapters/edge/cloudflare/package.json`.
   - Update npm scripts (`cf dev`, `cf build`, `cf deploy`, `cf deploy --prebuilt --dry-run`) and `mise.toml` (`dev-edge`, `build-edge`, `apply-d1-schema`).
3. **Migrate all operator scripts, CI workflows, and static-export workflows:**
   - Add `scripts/apply_d1_schema.py` using `cf d1 query <database-id> --sql` (remote) and `cf d1 raw <database-id> --local --sql` (local) rather than `wrangler d1 execute --file`.
   - Update `scripts/upload_voice_pack_r2.py` to use `cf r2 objects put <key> --bucket-name <bucket> --file <path> --content-type <mime>`.
   - Update `scripts/reset_edge_passkeys.py` to use `cf d1 query` / `cf d1 raw --local`.
   - Update `.github/workflows/deploy-edge.yml`, `.github/workflows/ci.yml`, and emitted `.github/workflows/deploy-cloudflare.yml` (`adapters/browser/web/static-bundle.js`) to run `cf build`, `cf deploy --prebuilt --dry-run`, `scripts/apply_d1_schema.py`, and `cf deploy` with `CF_SEND_TELEMETRY="false"`.
   - Update `docs/SELF_HOSTING.md`, `docs/tutorial/06-authentication-and-deployment.md`, and security/red-team docs to use `cf` CLI commands (`cf workers secrets update`, `cf rulesets entrypoint replace`, `cf billing spend-policies create`, `cf r2 buckets domains managed get`) instead of Wrangler or the Cloudflare web dashboard.
4. **Ignore and guard `.cloudflare/` build artifacts:**
   - Add `.cloudflare/` to `.gitignore` and `FORBIDDEN_DIRS` in `scripts/check_repo_hygiene.py`.
5. **Preserve Worker isolate boundary (`src/edge/deploy.js`):**
   - `adapters/edge/cloudflare/src/edge/deploy.js` runs inside a Cloudflare Worker V8 isolate and cannot spawn external processes; its allowlisted server-side `fetch("https://api.cloudflare.com/client/v4/...")` calls for user BYOK Cloudflare Pages uploads remain HTTP API calls.

## Consequences

- Every local dev, CI, D1, R2, secrets, WAF ruleset, spend-policy, and deployment workflow runs through the single `cf` 1.0 CLI without Wrangler or dashboard click-ops.
- `tests/unit/workerd-runtime.test.mjs`, `tests/unit/vault-ai-stepup.test.mjs`, `tests/unit/sponsor-and-selfhosting.test.mjs`, `tests/e2e/lib/edge-harness.mjs`, `tests/e2e/suites/edge-byok-deploy.e2e.mjs`, and `tests/unit/cloudflare-cli-migration.test.mjs` verify configuration parity against `cloudflare.config.ts` and `cf` Build Output v1.
