# ADR 0031: Xanadu-Style Transclusion and Stage-Path Linking

- **Status:** Accepted
- **Date:** 2026-12-30
- **Related:** ADR 0012, ADR 0017, ADR 0022, ADR 0025, ADR 0030

## 1. Context

Published `#lang lsl` worlds and forks can already link internally via `[[wikilinks]]` and teleport between local bundled showcase rooms via `lsl://world/...` (ADR 0022). As public user sandboxes move to `/u/@handle/<slug>` (ADR 0030), authors need two cross-world primitives that remain safe across untrusted tenants:

1. **Version-pinned content transclusion:** Embedding a specific record or passage from another user's public site with verifiable integrity, explicit provenance, and opt-in upstream updates.
2. **Stage-path linking:** Stepping from a room, record, or in-game terminal into another public world's stage without losing the caller's return context or executing remote scripts.

## 2. Decision

### 2.1 Xanadu Transclusion Syntax and Resolution

Authors reference external records in Markdown prose using `[[transclude:@handle/slug/p/record-slug@vN]]` (with `/p/`, mandatory `@vN` where `N >= 1`, and optional `#sha256=<hex64>`), and declare source-level transclusions in `#lang lsl` using `Transclude <kinds|room> from "@handle/slug@vN".` (with optional `sha256 "<hex64>"` and optional `in <Room>`).

- The compiler (`core/compiler/`) extracts `Transclude` declarations into `blueprint.transclusions` alongside `Include stage` and `Link exit` declarations in `blueprint.stageLinks`.
- In Markdown (`adapters/browser/web/modes/markdown.js`), `parseXanaduWikilink` and `extractXanaduNodes` parse `[[transclude:@handle/slug/p/record-slug@vN#sha256=<hex64>]]` and `[[world:@handle/slug/room|label]]`, emitting `.xanadu-transclusion` and `.stage-portal-link` nodes (`zero innerHTML`), hydrated against `GET /api/sites/public/:handle/:slug/transclude/:recordSlug?version=N&sha256=...`.
- Each hydrated block displays plain/sanitized content inside `<blockquote class="xanadu-transclusion-body">`, a clickable provenance button linking to the origin site, a truncated `sha256` badge, and an opt-in `Update to v(N+1)` button when `latest_version > pinned_version`.
- If the upstream record or site is deleted (`404`) or soft-quarantined (`451`), the client renders a non-destructive tombstone notice without collapsing the enclosing document. If the pinned `sha256` disagrees with the server digest (`409`), the client renders an explicit integrity mismatch notice instead of stale or tampered prose.

### 2.2 Stage-Path Linking and Bounded Return Stack

Cross-site room transitions use `[[world:@handle/slug/room]]` or `[[world:@handle/slug/room|label]]` in Markdown, or `Include stage "@handle/slug/room" at "/route" <dir> of <Room>.` and `Link exit <dir> to "@handle/slug/room".` (with optional `of <Room>`) in `#lang lsl`.

- Navigating a stage link pushes `{ handle, slug, worldId, roomId, roomRoute, worldTitle, lslSource, stateSnapshot, sourceKind }` onto a bounded return stack (maximum depth `16`, mirrored to `sessionStorage`).
- The client fetches `GET /api/sites/public/:handle/:slug/stage?room=:room`, compiles only pure `lsl_source` inside the local sandboxed compiler/runtime (never evaluating remote JavaScript or `<script>` tags), and travels to the requested room.
- A persistent `Return to <Source World>` control (`data-action="portal-return"`) remains visible in the Web view, Stage header, Game status strip, and Workstation Terminal, paired with the typed `return` command, popping one frame from the stack and restoring the source world and room.
- Both `stage` and `transclude` endpoints fail closed with HTTP `451` when a target site has `quarantined_at IS NOT NULL`.

## 3. Consequences

- Cross-world citations preserve attribution, content-addressed pinning, and graceful tombstones when upstream content changes or is moderated.
- Players can traverse between user-authored worlds and return cleanly along a bounded trail without trusting remote executable code.
- Pure metadata emission keeps `core/` portable across native Racket and RacketScript targets without HTTP dependencies.
