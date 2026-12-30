# ADR 0030: Per-User Sandboxes, Forks, and Secure Feature Merges

- **Status:** Proposed
- **Date:** 2026-12-30
- **Related:** [docs/GOALS.md](../GOALS.md), ADR 0007, ADR 0012, ADR 0013, ADR 0016, ADR 0018, ADR 0019, ADR 0021, ADR 0025, ADR 0026, ADR 0028, ADR 0029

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

### 3.1 Proposed `sites` Columns

Extend the existing `sites` table with fork and moderation metadata:

- `parent_site_id TEXT REFERENCES sites(id) ON DELETE SET NULL` — immediate upstream fork source (`NULL` for new blank worlds or forks directly from a repo template).
- `parent_version INTEGER` — upstream `sites.version` at fork time (used as the 3-way merge base).
- `root_template TEXT` — canonical bundled template ID (for grouping community remixes and voiceover packs).
- `visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'unlisted', 'public'))` — controls directory listing and guest access.
- `forkable INTEGER NOT NULL DEFAULT 1` — whether other signed-in users may fork this site.
- `moderation_state TEXT NOT NULL DEFAULT 'active' CHECK (moderation_state IN ('active', 'quarantined', 'removed'))` — allows instant public suppression without deleting evidence.

### 3.2 Copy-on-Write Media & Quotas

- Forks reference immutable base posters, plates, and inherited audio by `(sha256, r2_key)` instead of duplicating R2 objects.
- Newly uploaded images or recorded voiceovers write to the fork owner's R2 prefix and count strictly against that owner's byte and file-count quota.
- Deleting a fork only removes R2 objects whose `sha256` / `r2_key` reference count drops to zero.

### 3.3 Voiceover Packs

Custom voiceovers (`site_voiceovers`) are keyed by `clip_hash` / `text_hash` and `owner_user_id`. A fork can carry its own voiceover recordings, and optional **Voiceover Packs** let players swap between community-recorded tracks (or mute back to on-device `mesm-tts` Heart v3) without overwriting the base world's default audio.

## 4. Structured Merge & Cherry-Pick Workflow (`site_patches`)

Rather than merging whole forks blindly, contributors submit scoped patches to a target site (another user's fork or a canonical template).

### 4.1 Proposed `site_patches` Table

- `id`, `source_site_id`, `source_version`, `target_site_id`, `target_version`, `author_user_id`
- `title`, `summary`
- `unit_kind` (`room | minigame | rules | copy | voiceover_pack | template | full_diff`)
- `canonical_diff` — deterministic diff computed after running `format-lsl-source` on both specs so whitespace noise is eliminated.
- `referenced_media_json` — list of verified `(sha256, r2_key, kind, byte_size)` references introduced by the patch.
- `gate_report_json` — machine-readable result of the automated pre-merge security and compatibility gate.
- `status` (`open | approved | merged | rejected | withdrawn`)
- `reviewer_user_id`, `review_note`, `created_at`, `updated_at`

### 4.2 Automated Pre-Merge Security & Compatibility Gate

Every submitted patch runs an automated, read-only gate before the merge button is enabled:

1. **Compile & resource budgets:** The candidate merged spec must compile cleanly under `core/lsl-compiler.rkt` within configured limits (AST size, rooms, entities, rules, recursion/loop bounds).
2. **Static policy diff:** Explicitly flags any change that relaxes `Allow` / `Before` / `Check` auth guards, alters `deploySurface` or `template`, adds external URLs (`http://`, `https://`), or changes system routes.
3. **WAF route diff:** Re-derives the `core/waf.rkt` route policy for the candidate spec and rejects unsafe or conflicting route patterns.
4. **Media verification:** Confirms every referenced asset/voiceover exists in R2, matches its recorded `sha256`, passes MIME/magic-byte validation, and fits the target owner's quota.
5. **Isolated preview sandbox:** Renders the candidate merge in a non-persistent preview session so the target owner can playtest the room, mini-game, or voiceover clip live before merging.

### 4.3 Cherry-Picking, Rollback & Canonical Protection

- **Cherry-pickable units:** Target owners can accept an individual room, mini-game module, rule block, text edit, or voiceover clip instead of replacing their entire fork.
- **1-click rollback:** Every accepted merge creates an immutable `site_revisions` checkpoint tagged with `merged_patch_id`, allowing immediate revert.
- **Canonical main system protection:** Repo-owned canonical worlds never accept direct unreviewed D1 writes from user patches. Approved patches targeting canonical worlds either require maintainer sign-off or export as a GitHub Pull Request so canonical worlds stay Git-reviewed and CI-verified.

## 5. Trust Tiers, Quotas & Moderation Workflow

### 5.1 Trust Tiers

| Tier | Capabilities | Server Storage Quota |
| --- | --- | --- |
| **Guest** | Play public worlds and forks; edit locally in `IndexedDB` only. | None |
| **Verified Passkey User** | Create private/unlisted forks and sandboxes, upload validated images, record voiceovers, submit patches. | Strict per-user cap (sites, MB, clips) |
| **Trusted Creator** | List forks in the public directory; submit patches directly to canonical worlds; publish selectable voiceover packs. | Elevated cap |
| **Moderator / `super_admin`** | Triage `moderation_reports`, set `quarantined` or `removed` state, purge R2 objects, manage trust tiers, review audit logs. | Operational |

### 5.2 Moderation & Safety Controls

- **`moderation_reports` table:** Tracks reporter (or rate-limited anonymous abuse/DMCA submission), target (`site | patch | asset | voiceover`), reason category, status (`open | actioned | dismissed`), reviewer, and resolution note.
- **Soft-quarantine vs. hard-delete:** Soft-quarantine immediately hides a site, patch, or voiceover from public listings and playback while retaining evidence for review. Hard-delete purges R2 objects and records an audit event.
- **Voiceover safety:** Enforce strict per-clip duration/size caps, display creator provenance (`@handle`) next to every community voiceover pack, and keep a one-click mute/fallback toggle to bundled on-device `mesm-tts`.
- **Audit trail:** Record all trust-tier changes, patch merges, quarantines, and deletions with actor ID, target ID, timestamp, and reason.

## 6. Open Decisions Before Implementation

1. **Canonical upstream merges:** Should accepted patches to canonical repo worlds export as GitHub Pull Requests (Git as single source of truth), or apply as maintainer-approved D1 overlays?
2. **Community voiceovers:** Should public worlds expose multiple selectable **Voiceover Packs** side by side, or keep one default voice track per fork?
3. **Initial quotas & public listing gate:** What concrete starting limits (max sites, max voiceover MB/clips per user, and criteria to move from Verified Passkey User to Trusted Creator) fit the target Cloudflare D1 + R2 budget?
