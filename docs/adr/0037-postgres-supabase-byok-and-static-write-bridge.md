# ADR 0037: Native Postgres Adapter, BYOK Supabase RLS Compiler, and Static Write Bridge

- **Status:** Accepted
- **Date:** 2027-01-02
- **Extends:** [ADR 0007](0007-edge-passkey-auth-cloudflare-d1.md), [ADR 0023](0023-postgres-telemetry-metrics-and-log-viewer.md), [ADR 0034](0034-thin-edge-source-packs-and-aot-static-cli.md), [ADR 0036](0036-wiki-talk-pages-partial-locks-and-aria-auditor.md)
- **Related:** [docs/DESIGN.md](../DESIGN.md)

## 1. Context

`adapters/server/db.rkt` supports SQLite/FTS5 and Cloudflare Edge uses D1. [docs/DESIGN.md](../DESIGN.md) also calls for:
1. A native PostgreSQL runtime adapter and a **BYOK Supabase** migration + Row Level Security (RLS) compiler target derived directly from `#lang lsl` kinds, relations, and `Allow` policies.
2. An optional progressive-enhancement write bridge so zero-JS `--target web` static sites (for example GitHub Pages) can submit comments, talk notes, votes, and checkout requests to an explicit API origin while staying read-only when omitted.

## 2. Decision

### 2.1 Portable Postgres / Supabase DDL + RLS Compiler (`core/sql-ddl.rkt`)
- Pure `#lang racket/base` generator emitting deterministic PostgreSQL DDL from any `world-spec`:
  - `lsl_meta`, `lsl_entities`, `lsl_relations`, `lsl_tickets`, per-kind tables with inherited properties and `UNIQUE` indexes, and relation join tables.
  - `ALTER TABLE ... ENABLE ROW LEVEL SECURITY;` and `CREATE POLICY ...` statements compiled from `Allow ...` policies (default-deny for ungranted mutations, public read only where allowed).
  - Full-text search `tsvector` generated column + GIN index.
- Export via `lsl export:supabase <world.lsl> [--out schema.sql]`.

### 2.2 Native PostgreSQL Adapter (`adapters/server/pg-db.rkt`)
- Mirrors `adapters/server/db.rkt` (`open-pg-world-db`, `migrate-pg-world-db!`, `load-pg-world-state`, `save-pg-world-state!`, `search-pg-world-db`) over Racket `db` `postgresql-connect`.
- Dispatched automatically in `lsl serve` / `adapters/server/http.rkt` when `--db` starts with `postgres://` or `postgresql://`.

### 2.3 Static `--target web` Progressive-Enhancement Write Bridge (`core/static-bridge.rkt`)
- Optional `Api endpoint is "https://...".` / `--api-base <url>` strictly validates `http://` or `https://` origin.
- Generates zero-JS HTML `<form method="post" action="<api-base>/...">` targets for comments, talk pages, votes, and cart checkout. When omitted, emits clean static read-only notices.

## 3. Consequences

- One `.lsl` spec targets SQLite, Cloudflare D1, PostgreSQL, BYOK Supabase (with RLS), or zero-JS static hosting with optional API form posting.
- SQL generation stays pure and testable in `core/` without a live Postgres daemon.
