# Project Goals (`leisure-suit-laravel`)

This document records the core goals, multi-user direction, and explicit non-goals for *Leisure Suit Laravel* (`#lang lsl`).

## 1. Core Project Goals

1. **Fun.** Keep the playful 1990s adventure spirit intact: humor, mini-games, chiptune music, custom human voiceovers, and the ability to remix other players' worlds and features.
2. **Inspired by text adventures.** Express applications with Inform 7–style natural-language specs (`#lang lsl`), rooms, typed objects, relations, rulebooks (`Before`/`Check`/`Instead`/`Carry out`/`Report`), a Zork-style parser, and Sierra/SCUMM verbs.
3. **Actually useful for real web applications.** Compile those same specifications into real routes, typed schemas, relations, full-text search, revision history, auth guards, and standalone production builds (`web`-only websites/apps and `game`-only games without workbench chrome).
4. **Secure.** Keep user-authored content inside a pure declarative `#lang lsl` IR with no arbitrary user JavaScript, SQL, or shell execution. Enforce compiler-derived positive-security WAF rules (`core/waf.rkt`), passkey authentication, fail-closed media validation, and strict per-user tenant isolation.
5. **Easy to manage.** Maintain a single `.lsl` source of truth per world, deterministic Racket and RacketScript builds, low-cost self-hostable deployment options (static snapshots, native SQLite/Docker, or Cloudflare Workers + D1 + R2), and explicit quota and moderation boundaries.

## 2. From Static Demo to Living Multi-User Platform

Local-only `IndexedDB` editing and static hosting are a reliable floor, not the end state. Before public multi-user launch, the platform needs a safe ownership, sharing, and collaboration loop:

- **Per-user sandboxes and forks.** Any signed-in user should be able to fork a world (including canonical showcase worlds or another user's public fork) into their own isolated `/u/@handle/<slug>` sandbox, record custom voiceovers, edit text and rooms, build new mini-games, and share a link without modifying the canonical system.
- **Selective, secure feature merges.** Users should be able to share and merge specific improvements—new rooms, mini-games, rules, copy edits, or voiceover packs—from each other's forks after automated compilation, policy-diff, and WAF checks plus a live preview.
- **Clear moderation boundaries.** Public uploads and community forks need trust tiers, per-user storage quotas, abuse reporting, soft-quarantine, hard takedowns, and immutable revision checkpoints for rollback.

See [Master Design Document](DESIGN.md) for the full unified architecture and roadmap, [ADR 0030: Per-User Sandboxes, Forks, and Secure Feature Merges](adr/0030-user-sandboxes-forks-and-secure-merges.md) for the proposed schema, patch workflow, pre-merge security gate, and moderation model, and [Story & Game Design Document](GAME_DESIGN.md) for how the alley start, creative loft, and bar drinks tour tie everything together.

Alongside multi-user sandboxing, standalone production build targets (`--target web` and `--target game` without workbench chrome) remain a parallel prerequisite so published sites and games look like finished standalone products rather than embedded editor views.

## 3. Non-Goals

- Executing untrusted user JavaScript, arbitrary SQL, or server-side shell/FFI code.
- Allowing direct, unreviewed writes to canonical system worlds.
- Forcing end users of deployed standalone websites or games to see builder, studio, or portal chrome.
