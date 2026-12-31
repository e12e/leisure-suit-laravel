# ADR 0030: Per-User Sandboxes, Forks, and Secure Feature Merges

- **Status:** Accepted
- **Date:** 2026-12-30
- **Related:** [docs/GOALS.md](../GOALS.md), ADR 0007, ADR 0012, ADR 0013, ADR 0016, ADR 0018, ADR 0019, ADR 0021, ADR 0025, ADR 0026, ADR 0028, ADR 0029, ADR 0031

## 1. Context & Goals

As outlined in [docs/GOALS.md](../GOALS.md), *Leisure Suit Laravel* should move beyond a static single-user demo toward a public platform where signed-in users can record custom voiceovers, edit copy, add or extend mini-games, own personal forks, share them, and safely merge features from other users—without putting the canonical system or other tenants at risk.

The existing Cloudflare D1 schema (`adapters/edge/cloudflare/schema.sql`) already provides `users`, `sites`, `site_specs`, `site_records`, `site_relations`, `site_revisions`, `site_assets`, `site_voiceovers`, and `suggestions`. This ADR specifies the fork lineage, copy-on-write media, patch/merge workflow, pre-merge security gate, and moderation model needed before opening broad public authoring.

## 2. Security Boundary

Safe community forking and merging are practical here because `#lang lsl` separates declarative world specs from host execution:

1. **Declarative-only specs (`core/lsl-compiler.rkt`).** User forks compile into pure IR structs (`world-spec`, rulebooks, kinds, rooms, relations). Users cannot author or execute arbitrary JavaScript, SQL, shell commands, or Racket FFI.
2. **Sanitized templates (`core/tal-html-parse.rkt`).** Custom TAL/METAL HTML templates are parsed into SXML and stripped of `<script>`, event-handler attributes (`on*`), and unsafe URL schemes.
3. **Fail-closed media (`site_assets`, `site_voiceovers`).** Uploaded images and recorded voiceovers are checked by magic bytes, allowlisted MIME type, and per-file byte limits before entering R2.
4. **Compiler-derived WAF (`core/waf.rkt`).** Route shapes, allowed verbs, and parameter classes derive deterministically from the compiled spec.
5. **Immutable canonical system worlds.** Repo-bundled showcase worlds are read-only templates on public deployments. Editing text, adding rooms, or recording custom voiceovers while signed in creates or updates a fork inside the user's own `/u/@handle/<slug>` sandbox; it never mutates the canonical world in place.

## 3. Per-User Sandbox, Fork Lineage & Copy-on-Write Media

### 3.1 `sites` Metadata and `site_snapshots`

The `sites` table (`adapters/edge/cloudflare/schema.sql`) records fork lineage, visibility, published snapshot pointer, and quarantine status:

- `parent_site_id TEXT REFERENCES sites(id) ON DELETE SET NULL` — immediate upstream fork source (`NULL` for new blank worlds or forks directly from a canonical bundled world).
- `parent_version INTEGER` — upstream `sites.version` at fork time.
- `upstream_kind TEXT NOT NULL DEFAULT 'none' CHECK (upstream_kind IN ('none', 'site', 'canonical'))` — classifies the fork origin alongside `world_template`.
- `visibility TEXT NOT NULL DEFAULT 'unlisted' CHECK (visibility IN ('private', 'unlisted', 'public'))` — controls directory listing and guest access.
- `published_revision_id TEXT` — points to the active immutable snapshot row in `site_snapshots`.
- `quarantined_at TEXT` and `quarantine_reason TEXT` — non-null `quarantined_at` enforces HTTP `451` suppression on public reads, forks, and patches without deleting evidence.

Immutable snapshots live in `site_snapshots` (`id`, `site_id`, `version`, `lsl_source`, `state_json`, `content_sha256`, `merged_patch_id`, `created_by_user_id`, `created_at`, with `UNIQUE (site_id, version)`) so every publish, merge, and rollback targets an addressed version.

### 3.2 Copy-on-Write Media (`site_media`) & Quotas

- Uploaded posters, plates, and voiceover clips are tracked in `site_media` (`id`, `site_id`, `object_key`, `content_type`, `size_bytes`, `sha256`, `created_at`) alongside `site_assets` and `site_voiceovers`. Forks clone `site_media` rows pointing to existing `object_key` and `sha256` values without duplicating R2 storage.
- New uploads write under the owner's R2 prefix (`sites/<owner_user_id>/<slug>/...`) and count against implemented storage quotas (`25 MB` per user, `15 MB` per site, `50` user assets, `2 GB` global R2 hard cutoff).
- Deleting a site or asset deletes its `site_media`, `site_assets`, and `site_voiceovers` rows and invokes `deleteR2KeysIfUnreferenced`, which evaluates a dynamic `COUNT(*)` across `site_media.object_key`, `site_assets.r2_key`, and `site_voiceovers.r2_key` and removes an R2 object only when total references reach zero.

### 3.3 Community Voiceover Packs (`voiceover_packs`)

Custom voiceovers are grouped in `voiceover_packs` (`id`, `site_id`, `author_user_id`, `title`, `locale`, `visibility`, `manifest_json`, `total_bytes`, `quarantined_at`, `created_at`, `updated_at`) and exposed read-only at `GET /api/sites/public/:handle/:slug/voiceover-packs` (filtering `quarantined_at IS NULL AND visibility != 'private'`), with an upper pack cap of `16 MB` (`100` clips max). Players switch between bundled on-device `mesm-tts` (`Heart v3`, Tier 1) and selectable community voiceover packs via `#voiceover-pack-select`, while Tier 0 local microphone overrides in IndexedDB always keep precedence (ADR 0028).

## 4. Structured Merge & Cherry-Pick Workflow (`site_patches`)

Contributors submit scoped patches against a target site or canonical world via `POST /api/sites/:id/patches` and inspect queued patches via `GET /api/sites/:id/patches`.

### 4.1 `site_patches` Schema & Canonical PR Export

- `id`, `target_site_id` (nullable `REFERENCES sites(id) ON DELETE CASCADE`), `target_world_id`, `source_site_id` (`REFERENCES sites(id) ON DELETE SET NULL`), `author_user_id` (`REFERENCES users(id) ON DELETE CASCADE`), constrained by `CHECK (target_site_id IS NOT NULL OR target_world_id IS NOT NULL)` (with `author_handle` joined from `users.handle` in query responses)
- `patch_kind` (`'lsl_diff'`, `'record_upsert'`, `'voiceover_pack'`, `'poster_override'`, `'template_patch'`)
- `base_snapshot_id`, `base_version`, `source_snapshot_id`, `title`, `summary`, `payload_json`, `diff_json` (containing `unified_diff`), `lsl_patch_source`
- `gate_checks_json` — serialized 5-part gate report (`compile_and_budget`, `static_policy_diff`, `waf_route_diff`, `media_integrity`, `isolated_sandbox_preview`)
- `status` (`'open'`, `'approved'`, `'merged'`, `'rejected'`, `'rolled_back'`), `merged_snapshot_id`, `rollback_snapshot_id`, `pr_export_json`, `reviewed_by_user_id`, `reviewed_at`, `created_at`, `updated_at`

Canonical worlds reject direct in-place D1 merges (`POST /api/sites/:id/patches/:patchId/merge` sets `status = 'approved'` and generates `pr_export_json` without mutating D1 site tables). `GET /api/sites/:id/patches/:patchId/export` (or `GET /api/sites/:id/patches?format=git-pr`) returns a deterministic GitHub Pull Request export payload (`target_repo`, `target_file`, `target_world_id`, `branch_suggestion`, `commit_message`, `patch_kind`, `base_version`, `unified_diff`, `security_report`) so canonical specs remain Git-reviewed and CI-verified.

### 4.2 Automated 5-Part Pre-Merge Security & Compatibility Gate

Every `POST /api/sites/:id/patches/:patchId/merge` evaluates five deterministic checks before applying a merge and fails closed (`422`) when any check fails:

1. **`compile_and_budget`:** Verifies `lsl_source` (`128 KB` limit), `state_json` (`512 KB` limit), `base_version`, dangerous pattern checks (`ffi/unsafe`, `system/unsafe`, `<script>`, `<iframe>`, `javascript:`, inline `on*` handlers, destructive SQL), valid `#lang lsl` compilation, and entity budgets (`64` rooms, `1000` things, `500` rules).
2. **`static_policy_diff`:** Flags removal of `Before`/`Check` `refuse` guards, unsafe markup in `customTemplateHtml`, and insecure `http://` external URLs in templates or LSL source.
3. **`waf_route_diff`:** Compiles the candidate WAF policy via `compileCandidateWafPolicy` (`core/waf.rkt` compiled to `waf-core.js`) and rejects invalid route shapes or control-plane collisions.
4. **`media_integrity`:** Rejects active `<svg>`/`<script>` media, validates inline images (`2 MB` cap, PNG/WebP/JPEG magic bytes) and audio (`16 MB` voiceover pack cap, Ogg/MP3/WAV/WebM/MP4 magic bytes), and confirms referenced R2 keys exist in `site_media` or `site_assets` with matching `sha256` within the `15 MB` site quota.
5. **`isolated_sandbox_preview`:** Compiles and boots the candidate patch in an isolated in-memory world session before `site_snapshots` advances.

### 4.3 Cherry-Picking & 1-Click Rollback

Target owners cherry-pick individual `lsl_diff`, `record_upsert`, `voiceover_pack`, `poster_override`, or `template_patch` submissions. Every user-site merge writes a new immutable row in `site_snapshots` with `merged_patch_id`, and `POST /api/sites/:id/patches/:patchId/rollback` creates a new rollback snapshot restoring the base snapshot's `lsl_source` and `state_json` while marking the patch `'rolled_back'`.

## 5. Trust Tiers, Quotas & Moderation Workflow

### 5.1 Trust Tiers & Quotas

Implemented resource limits are uniform across signed-in accounts (`DEFAULT_MAX_SITES_PER_USER = 20`, `DEFAULT_MAX_USER_ASSET_BYTES = 25 MB`, `DEFAULT_MAX_SITE_ASSET_BYTES = 15 MB`, `MAX_VOICEOVER_PACK_BYTES = 16 MB`, `DEFAULT_MAX_USER_ASSET_COUNT = 50`), while `users.trust_tier` (`1`–`3`) gates public listing and cross-site contribution privileges:

| Tier | Capabilities | Quota Limits |
| --- | --- | --- |
| **Tier 0 — Guest** | Play non-quarantined public/unlisted worlds and forks; edit locally in IndexedDB. | None (client-local only) |
| **Tier 1 — Open Passkey User (`trust_tier = 1`)** | Default on open passkey signup without verified email. Create/fork `private` or `unlisted` sites, upload validated media, submit patches. Setting `visibility = 'public'` returns `403 TRUST_TIER_REQUIRED`. | `20` sites, `25 MB` user media, `15 MB` site media, `16 MB` voiceover pack |
| **Tier 2 — Email-Verified / Trusted Creator (`trust_tier = 2`)** | Auto-promoted on email-verified signup or email recovery, or set by admin. Unlocks `visibility = 'public'` listing, contributing `voiceover_packs` to other non-private published sites, and submitting patches to canonical worlds. | `20` sites, `25 MB` user media, `15 MB` site media, `16 MB` voiceover pack |
| **Tier 3 / `admin` / `super_admin`** | `trust_tier = 3` (highest admin-assignable tier). `admin` / `super_admin` roles (with `account_security` step-up) manage quarantine, trust tiers, canonical patch approval, and `moderation_audit_log`. | `20` sites, `25 MB` user media, `15 MB` site media, `16 MB` voiceover pack (operational admin controls) |

### 5.2 Moderation & Audit Trail

- `moderation_reports` records `target_type` (`'site'`, `'patch'`, `'voiceover_pack'`, `'user'`), `target_id`, `reporter_user_id`, `reason`, `details`, `status` (`'open'`, `'reviewed'`, `'actioned'`, `'dismissed'`), `resolved_by_user_id`, and `resolved_at`, submitted by signed-in users via `POST /api/reports`.
- `POST /api/admin/quarantine` (`admin` / `super_admin` with `account_security` step-up) sets or clears `quarantined_at` and `quarantine_reason` on `sites` (`target_type = 'site'`) or `quarantined_at` on `voiceover_packs` (`target_type = 'voiceover_pack'`), resolves matching `'open'` `moderation_reports` to `'actioned'`, and causes public stage, transclusion, fork, and patch endpoints on quarantined sites (`quarantined_at IS NOT NULL`) to fail closed with HTTP `451`.
- `POST /api/admin/users/:id/trust-tier` (`admin` / `super_admin` with `account_security` step-up) sets `users.trust_tier` to `1`, `2`, or `3`.
- `moderation_audit_log` appends every `quarantine`, `unquarantine`, `set_trust_tier`, `patch_merge`, `patch_rollback`, and `patch_approve_canonical_pr` event with `actor_user_id`, `action`, `target_type`, `target_id`, `reason`, `metadata_json`, and `created_at`.

## 6. Resolved Decisions

1. **Canonical upstream merges:** Canonical repo worlds never accept direct D1 merges; approved patches (`status = 'approved'`) export as structured GitHub Pull Request diffs via `GET /api/sites/:id/patches/:patchId/export`.
2. **Community voiceovers:** Public worlds expose selectable `voiceover_packs` (`16 MB` cap) alongside bundled `mesm-tts` (`Heart v3`), with Tier 0 local microphone recordings always retaining precedence.
3. **Implemented quotas, trust tiers, and quarantine:** Signed-in accounts share flat quotas (`20` sites per user, `25 MB` per user, `15 MB` per site, `16 MB` per voiceover pack); open passkey signup starts at `trust_tier = 1` (`private`/`unlisted`), email-verified signup and email recovery auto-promote to `trust_tier = 2` (`public`), admins adjust tiers via `POST /api/admin/users/:id/trust-tier`, and `quarantined_at IS NOT NULL` (`POST /api/admin/quarantine`) enforces HTTP `451` uniformly across public stage, transclusion, fork, and patch endpoints.
