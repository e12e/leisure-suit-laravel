# Leisure Suit Laravel — Index

`PLAN.md` is the top-level repository index. Detailed goals, story/world design, architectural decisions, and tutorials live in `docs/`.

## Completed Milestones

- **Milestone A (PR #50, `827f179`):** Track 0 (CI parity, E2E baseline reconciliation, repository cleanup), Track 1 (Markdown GFM tables, `<ol>`, `<hr>` parity), Track 2 (1979 IBM pitch fax waterline brand assets), Track 3 (3-track multi-pattern `.mod` lounge score), and Track 4 (standalone `--target web` and `--target game` builds).
- **Milestone B (PR #51, `ec4d767`):** Track 5 (all 11 bar drinks, Loft workbench desk, `core/stdlib.rkt` `Include "terminal".`, 5-tab full-frame CRT terminal takeover) and Track 6 (Project Xanadu version-pinned stage linking and transclusion with quarantine tombstones, ADR 0030 D1 schema and Edge API for trust tiers, forks, CoW media, voiceover packs, 5-part patch merge gate, rollback, canonical Git PR export, moderation, and idempotent additive D1 migrations in `scripts/apply-d1-schema.rkt`).

## Next Milestone (Planned)

- **Milestone C (Product UX Polish):** Unified `1,024`-SKU NextStar storefront with persistent shopping cart and product detail views, website-native Wiki and Blog views, first-visit welcome splash screen with `/alley` turn-0 orientation, and an interactive 6-lesson `#lang lsl` tutorial runner.

## Key Documents

- [`README.md`](README.md) — System overview, benchmark summary, live demo targets, showcase worlds, and quickstart commands.
- [`docs/GOALS.md`](docs/GOALS.md) — Core goals, multi-user sandbox direction, and non-goals.
- [`docs/GAME_DESIGN.md`](docs/GAME_DESIGN.md) — Setting, opening loop, room topology, and drinks tour grounded in `examples/leftys-crud-bar.lsl`.
- [`docs/adr/README.md`](docs/adr/README.md) — Architecture Decision Records (`0001`–`0031`).
- [`docs/tutorial/README.md`](docs/tutorial/README.md) — 12-chapter `#lang lsl` handbook synced with `examples/webapp-tutorial.lsl`.
- [`docs/SELF_HOSTING.md`](docs/SELF_HOSTING.md) — Static export, native Racket + SQLite/Docker, and Cloudflare Workers + D1 self-hosting guide.
- [`docs/SECURITY_AUDIT.md`](docs/SECURITY_AUDIT.md) and [`docs/security/PRE_LAUNCH_SECURITY_REVIEW.md`](docs/security/PRE_LAUNCH_SECURITY_REVIEW.md) — Security audit and pre-launch review.
- [`docs/provenance/TRANSCRIPT.md`](docs/provenance/TRANSCRIPT.md) — Sanitized public build and prompt provenance transcript.
- [`AGENTS.md`](AGENTS.md) — Local toolchain paths, portability invariants, and verification workflow.

## Verification

- `mise run ci-fast` — Full Stage 1 (Racket tests, hygiene, assets, retro posters, RacketScript portability, tutorial snippets, browser build) and Stage 2 (Node smoke, unit, Gherkin, Edge Worker, and E2E suites).
- `LSL_CI_NODE_ONLY=1 node scripts/run_ci_node.mjs --skip-e2e` — Pure Node 24 CI stage against prebuilt `dist/`.
- `node tests/e2e/runner.mjs --json` — Full Playwright E2E suite.
