# Red-Team Security, Cost Audit, Tutorial Review & Cost-Sharing Plan (2026-12-06)

**Repository:** `e12e/leisure-suit-laravel` (`a8df3bc` baseline -> hardened in this wave)
**Live Edge URL:** `https://leisure-suit-laravel-edge.incus.workers.dev/`

---

## 1. Execution Status by Role

| Role | Agent Type | Status | Summary |
| --- | --- | --- | --- |
| 1. Red-Team Cost & Security Auditor | `research` | Complete + P0 fixes applied | Found 4 CRITICAL, 4 HIGH, 3 MEDIUM, 1 LOW vectors across Edge D1/R2/Workers; P0 hard quotas, dedup, caching, and pruning implemented and tested |
| 2. Playtester: *Where in the World Is Larry?* | `browser` (Chrome DevTools MCP) | Blocked on Chrome approval | Timed out after 60s waiting for user approval on Chrome's "Allow remote debugging?" dialog (`list_pages`); queued to run sequentially next |
| 3. Playtester: *The Oregon Trail* | `browser` (Chrome DevTools MCP) | Blocked on Chrome approval | Timed out on `list_pages`; queued next |
| 4. User Tester: *Blog & Wiki* | `browser` (Chrome DevTools MCP) | Blocked on Chrome approval | Timed out on `list_pages`; queued next |
| 5. User Tester: *Tiny LinkedIn* | `browser` (Chrome DevTools MCP) | Blocked on Chrome approval | Timed out on `list_pages`; queued next |
| 6. Tutorial Learner Reviewer | `research` | Complete + Fixes applied | Scored `3/5` clarity; found 4 invalid `#lang lsl` syntax examples in `02`, `content` portability misstatement in `04`/`08`, omitted `map` root kind, omitted `Include "wiki"` shortcut, and lack of a minimal wiki quickstart; all fixed alongside new `00-quickstart-wiki.md` |

To unblock Agents 2–5 in the next session: open Chrome, visit `chrome://inspect/#remote-debugging`, ensure remote debugging is enabled, and click **Allow** when the dialog appears; the agents will then run sequentially against the live Edge URL so only one prompt is triggered.

---

## 2. Red-Team Security & Cloudflare Cost Audit (Locking Spend at \$0/mo)

With a credit card on file for Cloudflare R2, non-fixed overage charges can occur if an attacker or script exceeds Cloudflare's permanent Free Tier allowances:
- **Workers Free:** 100,000 requests/day, 10 ms CPU/invocation (hard HTTP 1027 cap unless upgraded to Workers Paid).
- **D1 Free:** 100,000 rows written/day, 5,000,000 rows read/day, 5 GB total storage (500 MB max per DB).
- **R2 Free:** 10 GB-month storage (\$0.015/GB-mo overage), 1M Class A ops/mo (\$4.50/M overage), 10M Class B ops/mo (\$0.36/M overage), \$0 egress.

### Key Findings & P0 Guardrails Applied Immediately

1. **CRITICAL-1: Unauthenticated `auth_challenges` D1 Write Flood & Table Bloat (`src/edge/auth.js`)**
   - *Before:* `POST /api/auth/login/options` and `/register/options` inserted rows without limits, and expired `auth_challenges`, `sessions`, and `step_up_grants` were never deleted.
   - *Applied Fix:* Added `pruneAndCheckChallengeQuota` (prunes up to 100 expired rows per options request + hard caps active unconsumed challenges at `DEFAULT_MAX_ACTIVE_CHALLENGES = 1000`, `429`), rate-limited `auth` options endpoints via `checkEdgeRateLimit`, capped public user registrations at `DEFAULT_MAX_TOTAL_USERS = 200` (`503`), and added hourly `scheduled()` cron cleanup (`wrangler.toml` `[triggers] crons = ["15 * * * *"]` + `worker.js` `scheduled()`).

2. **CRITICAL-2: Cache-Bypassing R2 Class B & D1 Read Amplification (`src/edge/assets.js`, `src/worker.js`)**
   - *Before:* `handleGetSiteAsset` ignored `caches.default` and `If-None-Match`, hitting D1 (3-table `JOIN`) + `SITE_ASSETS.get` on every request under `run_worker_first`.
   - *Applied Fix:* Passed `ctx` from `worker.js` into `handleGetSiteAsset`, added `caches.default` lookup/store (safely guarded for Node tests), and emitted `ETag: "<sha256>"` with `304 Not Modified` handling.

3. **CRITICAL-3: Unbounded R2 Storage & Missing SHA-256 Deduplication (`src/edge/assets.js`, `schema.sql`)**
   - *Before:* Only single-file `2 MB` size was checked; identical images created duplicate R2 UUID objects without quota limits.
   - *Applied Fix:* Added `sha256` deduplication (`idx_site_assets_owner_sha`) prior to `SITE_ASSETS.put`, plus hard pre-upload D1 quotas returning `507 STORAGE_QUOTA_EXCEEDED`: `DEFAULT_MAX_GLOBAL_ASSET_BYTES = 2 GB` (80% below 10 GB free tier), `DEFAULT_MAX_USER_ASSET_BYTES = 25 MB`, `DEFAULT_MAX_SITE_ASSET_BYTES = 15 MB`, and `DEFAULT_MAX_USER_ASSET_COUNT = 50` (all overridable via `env.MAX_R2_*`).

4. **CRITICAL-4 & HIGH-2/3/4 & MEDIUM-2/3: Payload, Revision, Deploy, MCP, Vault, and Rendering Caps**
   - `src/edge/security.js`: Capped `readJsonBody` at `256 KB`, bounded `sanitizePlainObject` recursion at `10,000` nodes, added `clientIp` and `checkEdgeRateLimit` wrapper.
   - `src/edge/sites.js`: Enforced `DEFAULT_MAX_SITES_PER_USER = 20` (`429`), `MAX_LSL_SOURCE_BYTES = 128 KB` (`413`), `MAX_STATE_JSON_BYTES = 512 KB` (`413`), skipped full-table `syncNormalizedTables` rewrites on read-only no-diff actions (`look`, `examine`, `travel`, `help`, `inventory`, `search`), and pruned `site_revisions` to the latest `50` per `(site_id, record_id)` (`idx_site_revisions_site_ver`).
   - `src/edge/render.js`: Indexed `allThings` once per render in `rewriteWikiHrefs` (`O(N)` instead of `O(N^2)`).
   - `src/edge/mcp-tokens.js`: Throttled `last_used_at` D1 writes to at most once per hour per token, added `assertSameOrigin` on token create/revoke, and capped `MAX_MCP_TOKENS_PER_USER = 25`.
   - `src/edge/vault.js`: Bounded `apiKey` (`<= 4096`), `prfWrapped.ciphertextB64` (`<= 8192`), `metadata_json` (`<= 4096`), and masked `keyHint` for `<= 6`-character secrets so short inputs cannot leak trailing plaintext.
   - `src/edge/ai.js` & `src/edge/deploy.js`: Added `redirect: "error"` on outbound `fetch` calls, capped `loadGeneratedAssetsForSite` at 12 assets / 16 MB cumulative RAM, and pruned `site_deployments` to the latest 50 rows per site.
   - `src/mcp/{protocol,main-tools,site-tools}.js`: Capped MCP JSON-RPC request bodies at `256 KB` (`413`), capped custom `lslSource` MCP calls at `128 KB`, added `LIMIT 50` to `list_published_sites` and `get_record_revisions`, and deferred `hydrateSiteState` until after `resources/list`.

### Cloudflare CLI Operational Hardening Steps (`cf`)

Code-level quotas keep D1 and R2 within free-tier boundaries under normal Worker execution, **but** Cloudflare R2 does not yet offer a hard automatic billing cutoff toggle like Workers Paid Spend Management, and `caches.default` in Workers only activates behind a proxied custom domain (not `*.workers.dev`). Complete these four steps via the Cloudflare CLI (`cf`):

1. **Set Spend Policies / Alerts (`cf billing spend-policies create`):** Add notification policies at `100` and `1000` US cents (`$1` / `$10`) so any unexpected usage triggers immediate email notice (informational; does not block traffic).
2. **Add a Free WAF Rate-Limiting Rule (`cf rulesets entrypoint replace http_ratelimit --zone <domain>`):**
   - Expression: `(http.request.uri.path starts_with "/api/" or http.request.uri.path starts_with "/u/")` -> threshold `30 requests / 10 seconds` -> `Block` for `60 seconds`. This drops floods at the edge before they count toward Workers Free `100,000 req/day` or D1 rows.
3. **Move Public Traffic Off `*.workers.dev` Onto a Custom Domain Route:** Attach `domains: ["lsl.yourdomain"]` in `cloudflare.config.ts` so Cloudflare `caches.default` and WAF rules actually take effect in front of `/u/:handle/:slug/assets/*`.
4. **Optional Follow-up Hardening:** Wire frontend UI passkey step-up before calling `/api/ai/generate-*`, then enable `requireStepUp(request, env, user, "ai_generate")` in `src/edge/ai.js` and mark `step_up_grants.consumed_at` after single use (`auth.js:1015`). Also consider adding authenticated `DELETE /api/sites/:slug` and `DELETE /api/sites/:slug/assets/:id` cleanup endpoints that delete matching `r2_key` objects from R2.

---

## 3. Tutorial Learner Review (`01`–`09` -> Now `00`–`09`)

- **Initial Clarity Score:** `3 / 5`.
- **Key Obstacles Identified:**
  1. Newcomers wanting a simple Browse-first wiki or blog had to wade through adventure-game vocabulary (`room`, `hotspot`, `player`, `backdrop`, `Badge`) before reaching Browse mode in Chapter 08.
  2. Four `#lang lsl` rulebook examples in `02-lifecycle-and-rulebooks.md` did not match `core/lsl-compiler.rkt` (`the Noun's prop`, `set Noun's prop`, `relate Entity to Entity`, `record revision of target`).
  3. `04-models-database-and-search.md` and `08-rss-reader.md` inaccurately stated `content` instances are non-portable by default (`core/world.rkt` inherits `thing` portability), and `04` omitted the fifth built-in root kind (`map`).
  4. `Include "wiki"` / `"directory"` / `"adventure"` stdlib shortcuts and the rule that `hotspot` / `exit ... at` are optional for Browse/HTTP/Edge apps were undocumented.
- **Applied Fixes:**
  - Added [docs/tutorial/00-quickstart-wiki.md](file:///Users/e12e/vcs/github.com/e12e/leisure-suit-laravel/docs/tutorial/00-quickstart-wiki.md) demonstrating a 20-line Browse-first wiki (`Default mode is "browse".`, `Default scope is "all".`, `Include "wiki".`, zero hotspots/backdrops/sprites) runnable immediately via `mise run serve -- --world my-wiki.lsl` or Live Spec Studio.
  - Corrected all four syntax rules and `Carry out` fallthrough semantics in `02-lifecycle-and-rulebooks.md`, added `map` and fixed `content` portability + field format constraints in `04-models-database-and-search.md` / `08-rss-reader.md`, clarified `when the player is not owner` vs. seeded records in `09-chirper.md`, and updated `docs/tutorial/README.md` and `README.md`.

---

## 4. Infrastructure & AI Cost-Sharing Options (Norway)

Goal: let users contribute transparently toward cloud hosting, domains, AI usage, and tooling without running a commercial store or complex Norwegian tax entity.

1. **Can Google Play Gift Cards (NOK) Pay for AI / Cloud Subscriptions?**
   - **Google One AI Pro (consumer plan):** **Yes, partially.** In Norway, NOK Google Play gift card balance can pay for a Google One / AI Pro subscription when subscribed via the Google One or Gemini Android app (Google still typically requires a backup card/PayPal on file).
   - **Gemini API (Google AI Studio) & Google Cloud Billing:** **No.** Cloud Billing explicitly rejects Google Play gift cards and Play balance; it requires a bank-issued Visa/Mastercard tied to a Payments profile. So Google Play gift cards work for a personal consumer AI subscription, **not** as a pool for API/Cloud infrastructure bills.

2. **Open Collective via Open Source Europe (OSE) — Recommended for Transparent Cloud/AI Pooling:**
   - **How it works:** OSE (`opensourceeurope.org`, Belgian non-profit Fiscal Host) holds contributions in a public ledger so no Norwegian legal entity (*Forening* / *AS*) is required.
   - **Spending on cloud & AI:** Contributors either charge expenses via OSE virtual cards or pay out-of-pocket in Norway and submit **itemized vendor invoices/receipts** (Cloudflare, OpenAI/Anthropic/Google API invoices, domain renewals) for tax-free **reimbursement** paid out via Wise (NOK/EUR) or PayPal.
   - **Transparency:** Every contribution and every cloud/AI receipt is publicly visible on the Collective page—contributors directly fund infrastructure rather than an opaque tip jar. (Cost: Fiscal Host + Stripe processing fees apply per transaction.)

3. **GitHub Sponsors (`.github/FUNDING.yml`) + Public Ledger File:**
   - **How it works:** 0% GitHub platform fee (GitHub absorbs card processing for individual maintainers in supported countries including Norway); links directly from the repository Sponsor button.
   - **Trade-off:** Payouts land in your personal bank account with no automatic public expense ledger, so you would publish a voluntary `COSTS.md` table listing monthly Cloudflare/AI receipts if transparency matters.
