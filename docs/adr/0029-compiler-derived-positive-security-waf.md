# ADR 0029: Compiler-Derived Positive-Security WAF, Training Mode, and Redacted Review

- **Status:** Accepted
- **Date:** 2026-12-12
- **Extends:** ADR 0001, ADR 0012, ADR 0013, ADR 0023, ADR 0024

## Context

`#lang lsl` worlds already declare their complete application surface in portable IR (`world-spec`): rooms, routes, domain kinds, typed properties, and action rulebooks. Traditional signature-based Web Application Firewalls rely on brittle denylist regular expressions that miss novel probes and suffer from high maintenance overhead.

At the same time, web deployments face path traversal, double-encoding, scanner probes (`.env`, `.git`, `.php`, `wp-admin`), HTTP request smuggling (`Transfer-Encoding` + `Content-Length` conflicts, duplicate `Content-Length`), unexpected HTTP verbs, oversized payloads, and Unicode spoofing attacks (NUL bytes, C0/C1 controls, bidirectional override characters, non-characters, and combining-mark Zalgo runs).

## Decision

1. **Portable Compiler-Derived Policy (`core/waf.rkt`):**
   - Implement a pure `#lang racket/base` module (zero `ffi/unsafe`, RacketScript ES6 compatible) that compiles a positive-security `waf-policy` directly from a `world-spec`.
   - Extract exact room routes, kind CRUD collection and item routes, allowed HTTP methods per route, allowed query keys, kind property form/body keys, and bounded limits (path length, query length, header count/length, body size, JSON nesting depth).
   - Provide pure exporters `waf-policy->caddy-snippet` (native Caddyfile allowlist rules) and `waf-policy->cf-ruleset-json` (Cloudflare `cf rulesets` JSON expressions), plus CLI generation via `scripts/waf-profile.rkt`.

2. **Locked Sensible Unicode Policy:**
   - Restrict text and body fields to **Latin + Common Unicode** by default (printable ASCII, Latin-1 Supplement including Norwegian `æøå`, Latin Extended-A/B, digits, punctuation, currency symbols) unless a policy explicitly opts into additional scripts (`Arabic`, `Greek`, `Cyrillic`, `CJK`).
   - Keep paths, query keys, header names, and slugs strictly safe ASCII even when additional scripts are enabled. Standard `:<param>` segments enforce `[A-Za-z0-9._-]`; routes that explicitly opt in with `:<param>~` accept printable ASCII catalog-slug punctuation (`'`, `"`, `&`, `!`, `(`, `)`, `+`, `,`, `:`) while still rejecting NUL, control bytes, whitespace, `%`, `\`, `/`, `?`, `#`, `<`, `>`, `;`, `..`, leading `.`, and probe segments.
   - Unconditionally reject NUL (`U+0000`), C0/C1 control characters (except `\t`, `\n`, `\r` in body text), bidirectional override/spoofing controls (`U+202A–U+202E`, `U+2066–U+2069`, `U+200E–U+200F`, `U+061C`), surrogates, non-characters (`U+FDD0–U+FDEF`, `U+FFFE`, `U+FFFF`), and Zalgo combining-mark runs (`> 3` consecutive marks in `U+0300–U+036F`).

3. **Four Runtime Modes and Redacted Logging:**
   - Support `enforce` (default), `shadow`, `learn`, and `off`.
   - `waf-evaluate-request` always returns a redacted `event-hash` that strips `Cookie`, `Authorization`, `X-Admin-Token`, `X-Api-Key`, and password/token fields so credentials never enter ring buffers, JSONL capture files, or admin UI responses.
   - `waf-extract-shape` captures structural request shapes (method, route template, query keys, content type, redacted form keys, body size, observed scripts) for `learn` mode.
   - `waf-merge-learned-shapes` deterministically merges safe observed shapes into narrow allowlist additions and refuses wildcards (`*`), disallowed HTTP verbs, traversal paths, and probe paths.

4. **Single-Source RacketScript Parity Across Native Server, Edge Worker, and Admin Review UI:**
   - Wire WAF evaluation, redacted ring-buffer storage, optional `LSL_WAF_RECORD` JSONL capture, and authenticated `/api/admin/waf/*` endpoints (`status`, `mode`, `approve`, `dismiss`, `export`) into `adapters/server/http.rkt`.
   - Compile `core/waf.rkt` directly to a self-contained ES6 bundle (`adapters/edge/cloudflare/src/edge/generated/waf-core.js`) via `adapters/edge/waf-entry.rkt` and `scripts/build-edge-waf.rkt` (using RacketScript + esbuild without pulling in `.lsl` world fixtures), so `adapters/edge/cloudflare/src/edge/security.js` acts as a thin Cloudflare Workers/state adapter rather than duplicating Unicode, probe/traversal/smuggling, redaction, learning-merge, or Caddy/Cloudflare exporter logic in hand-maintained JavaScript.
   - Verify parity across native Racket and the compiled Edge Worker bundle via shared declarative vectors in `tests/fixtures/waf-parity-vectors.json`.
   - Expose a WAF Review and Training panel in `adapters/browser/web/admin-observability.js` so authenticated administrators can switch modes, triage grouped denied/shadow requests, promote narrow learned shapes, and export JSON/Caddy/Cloudflare policies.

## Consequences

- Every compiled `#lang lsl` world gains a zero-configuration positive-security WAF policy synchronized with its own schema and routes.
- Native Racket (`core/waf.rkt`) and Cloudflare Workers (`adapters/edge/cloudflare/src/edge/security.js`) execute the exact same compiled WAF ruleset, eliminating rule drift between server and edge deployments.
- Legitimate world traffic passes with zero false positives while unknown routes, verbs, smuggling headers, probes, and Unicode spoofing payloads are rejected deterministically.
- Administrators can safely run `shadow` or `learn` mode during E2E or manual verification and promote only reviewed narrow shapes into enforcement without ever introducing wildcards or leaking credentials into logs.
