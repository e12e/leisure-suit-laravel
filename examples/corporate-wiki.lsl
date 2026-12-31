#lang lsl

Title is "Northwind Engineering Handbook".
Subtitle is "Architecture decisions, platform standards, and operational runbooks".
Deploy as web only with design "corporate-wiki".
Template is "wiki-handbook".
Include "wiki".
Include "terminal".

Home is a section at "/" using landing layout.
Architecture is a section at "/architecture" using sidebar-toc layout.
Runbooks is a section at "/runbooks" using sidebar-toc layout.

Overview is a WikiPage in Home with slug "overview" and title "Overview" and body """
# Engineering Handbook

Welcome to the Northwind Engineering Handbook. Every specification, architecture decision, and on-call runbook compiles from `#lang lsl` into deterministic IR, HTML5 SSR, and an offline-capable browser reader.

## Handbook Directory

| Section | Focus | Primary Pages | Owner |
| :--- | :--- | :--- | :--- |
| Home | Standards & onboarding | [[Overview]], [[Service Standards]] | Platform Core |
| Architecture | Runtimes & persistence | [[Runtime Topology]], [[storage-and-caching|Storage & Caching]] | Systems Team |
| Runbooks | Operations & releases | [[Incident Response]], [[Release Checklist]] | SRE Rotation |

## Getting Started Checklist

- [x] Verify local toolchain (`racket`, `raco`, `mise`, `node`)
- [x] Read [[Service Standards]] for SLOs and accessibility baselines
- [ ] Review [[Runtime Topology]] before modifying edge routes
- [ ] Bookmark [[Incident Response]] prior to your first on-call shift

## Related References

- Read [[Runtime Topology]] for edge and static deployment targets.
- Check [[storage-and-caching|Storage & Caching]] for SQLite, D1, IndexedDB, and CacheStorage tiers.
- Follow [[Incident Response]] and [[Release Checklist]] during production operations.
- Browse the bundled [LSL Tutorial Handbook](lsl://world/webapp-tutorial/wiki) for `#lang lsl` patterns.
""" and published true.

Service Standards is a WikiPage in Home with slug "service-standards" and title "Service Standards" and body """
# Service Standards

All Northwind web services and compiled `#lang lsl` applications adhere to uniform reliability, latency, and accessibility baselines.

## Availability & Latency SLOs

| Service Tier | Availability Target | p95 Latency | Error Budget (30d) | Verification Gate |
| :--- | :--- | :--- | :--- | :--- |
| Tier 0 Edge SSR | 99.95% | <= 45 ms | 21.6 minutes | Synthetic canary + WAF parity |
| Tier 1 Static Bundle | 99.99% | <= 20 ms | 4.3 minutes | Asset budget + precache manifest |
| Tier 2 Local CLI / DB | 99.90% | <= 80 ms | 43.2 minutes | `raco test` + FTS5 smoke |

## Accessibility & UI Baseline

- Keyboard-first navigation with visible focus rings and 44x44 px touch targets on mobile.
- Zero horizontal overflow at `390x844` mobile and `1280x800` desktop viewports.
- Semantic headings (`h1` -> `h2` -> `h3`) so right-hand TOC and screen readers stay aligned.

See [[Overview]] for the full index or [[Runtime Topology]] for deployment targets.
""" and published true.

Runtime Topology is a WikiPage in Architecture with slug "runtime-topology" and title "Runtime Topology" and body """
# Runtime Topology

All public handbooks compile from pure `#lang lsl` specifications into deterministic IR shared between native Racket CS and RacketScript ES6 JavaScript. Edge SSR renders versioned HTML5 pages bound with [[Overview]] navigation.

## Architecture Matrix

| Target Runtime | Compilation Unit | Persistence | Auth Mechanism | Cold Start |
| :--- | :--- | :--- | :--- | :--- |
| Native Racket CS | `core/*.rkt` + `adapters/server/http.rkt` | SQLite WAL + FTS5 | Session token + rules | < 15 ms |
| Browser Offline | `dist/js-entry.js` (RacketScript ES6) | IndexedDB + localStorage | In-world unlock rules | < 5 ms |
| Cloudflare Edge | `adapters/edge/cloudflare/` | Cloudflare D1 + R2 | WebAuthn Passkeys | < 10 ms |
| Static Archive | `artisan render:site` (TAL/METAL) | Zero-JS HTML5 files | Public read-only | 0 ms |

## Request Flow

1. Incoming HTTP intent resolves against compiled room routes (`/`, `/architecture`, `/runbooks`).
2. `Before` and `Check` rulebooks enforce `401` / `403` guards before state mutation.
3. `Carry out` transitions emit deterministic diffs consumed by SQLite, D1, or IndexedDB.

Continue to [[storage-and-caching|Storage & Caching]] or return to [[Overview]].
""" and published true.

Storage Tiering is a WikiPage in Architecture with slug "storage-and-caching" and title "Storage & Caching" and body """
# Storage & Caching

Northwind separates authoritative server persistence from browser-local offline drafts and static asset precaching.

## Storage Tiers

| Tier | Engine | Scope | Eviction / Sync Policy |
| :--- | :--- | :--- | :--- |
| Server Primary | SQLite / Cloudflare D1 | Published records & revisions | Idempotent migrations + FTS5 index |
| Object Assets | Cloudflare R2 / `./assets/` | Plates, WebP media, `.mod` audio | Immutable hash or relative path |
| Browser Drafts | IndexedDB | Unsynced local mutations | Export JSON or publish via passkey |
| Offline Shell | Service Worker CacheStorage | App shell + `catalog-pack.json` | Lazy fetch for large media |

## Caching Rules

- Never cache authenticated mutations or private `/drafts` responses in shared edge caches.
- Keep asset URLs strictly relative (`./...`) so GitHub Pages and local subpaths resolve cleanly.

Cross-references: [[Runtime Topology]] | [[Release Checklist]].
""" and published true.

Incident Response is a WikiPage in Runbooks with slug "incident-response" and title "Incident Response" and body """
# Incident Response

Follow this runbook during production alerts, WAF anomalies, or edge deployment regressions.

## Severity Matrix

| Severity | Definition | Initial Response | Escalation | Update Cadence |
| :--- | :--- | :--- | :--- | :--- |
| SEV-1 | Total outage or auth bypass | <= 10 min | Immediate page to Platform Lead | Every 15 min |
| SEV-2 | Degraded latency or partial 5xx | <= 30 min | Notify Systems on-call | Every 30 min |
| SEV-3 | Non-critical UI or build warning | Next business day | Triage in daily standup | Daily |

## Triage Procedure

1. Verify edge health metrics and WAF telemetry before mutating routing rules.
2. Confirm whether the regression reproduces in local `dist/` via deterministic IR.
3. Roll back the Worker deployment or revert the offending `.lsl` spec if SEV-1/SEV-2 persists past 15 minutes.
4. Link postmortems back to [[Runtime Topology]] and update [[Release Checklist]].

## Recovery Checklist

- [ ] Error rate returned below 0.1% for 15 consecutive minutes
- [ ] Passkey sign-in and `/api/search` verified end-to-end
- [ ] Postmortem issue opened and cross-linked to [[Overview]]
""" and published true.

Release Checklist is a WikiPage in Runbooks with slug "release-checklist" and title "Release Checklist" and body """
# Release Checklist

Every production merge and static bundle release must pass all deterministic verification gates before tagging.

## Pre-Release Verification Gates

| Gate | Command | Purpose | Blocking |
| :--- | :--- | :--- | :--- |
| Core & Compiler | `raco test tests/` | Native Racket rulebooks, compiler, SSR | Yes |
| Portability | `racket scripts/check_racks.rkt` | Verify RacketScript ES6 parity | Yes |
| Asset Budget | `racket scripts/check-assets.rkt` | Validate relative URLs & manifest budgets | Yes |
| Hygiene | `racket scripts/check-hygiene.rkt --all-history` | Zero host paths, tokens, or secrets | Yes |
| Browser E2E | `node tests/e2e/runner.mjs --json` | Mobile `390x844` and desktop workflows | Yes |

## Rollout Steps

- [ ] Build fresh browser bundle (`mise run build-browser`)
- [ ] Confirm `git status --short` is clean after transcript refresh
- [ ] Deploy staging and verify [[Service Standards]] SLOs
- [ ] Monitor on-call dashboards per [[Incident Response]]
""" and published true.
