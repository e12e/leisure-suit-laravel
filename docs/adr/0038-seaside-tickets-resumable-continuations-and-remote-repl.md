# ADR 0038: Seaside Halted-Session Tickets, Resumable Continuations, and Remote REPL

- **Status:** Accepted
- **Date:** 2027-01-02
- **Extends:** [ADR 0001](0001-racket-lang-core-and-portable-ir.md), [ADR 0011](0011-mcp-access-and-accessible-audio-io.md), [ADR 0030](0030-user-sandboxes-forks-and-secure-merges.md)
- **Related:** [docs/DESIGN.md](../DESIGN.md)

## 1. Context

In Smalltalk's Seaside, errors pause execution on a walkback so developers can inspect live state, patch code, and resume the user's session. `#lang lsl` must support this workflow while keeping `core/` free of native continuations (`AGENTS.md` Invariant #1) and enforcing strict tenant-scoped auth+authz across multi-tenant hosted Edge and self-hosted native servers.

## 2. Decision

### 2.1 Pure Portable Ticket IR (`core/tickets.rkt`)
- Define serializable `ExecutionTicket` (`ticket-id`, `site-id`, `session-id`, `route`, `action-tuple`, `world-state-snapshot`, `rule-trace`, `error-message`, `status`, `created-at`).
- Provide PII/secret redaction, deterministic replay (`replay-ticket-with-source`), **Tier 1 sandboxed declarative `#lang lsl` / IR & TAL evaluation** (`eval-lsl-in-ticket`), and unified Git patch + `rackunit` regression test generation (`generate-ticket-patch-and-test`).

### 2.2 Native Racket CS Delimited Continuations (`adapters/server/seaside.rkt`)
- Isolate `racket/control` delimited continuation capture/resume strictly in `adapters/server/seaside.rkt` (enabled via `--debug-tickets`).
- Enforce bounded retention (default cap `64` live continuations, TTL `900s`), automatically falling back to durable `ExecutionTicket` replay after eviction or restart.
- Render a calm user-facing paused page at `/_tickets/<id>/resume`.

### 2.3 Mandatory Auth+Authz & Two-Tier `eval_in_ticket`
Every ticket, continuation, and remote REPL endpoint enforces fail-closed authentication (passkey session or scoped revocable MCP/admin token) and tenant authorization (`site-id` owner or `super_admin`; `401`/`403` otherwise):
1. **Tier 1 — Sandboxed `#lang lsl` / IR & TAL eval (all runtimes, including multi-tenant hosted Edge):** Pure `core/` evaluation against the authorized tenant's ticket snapshot. Zero host JS/Racket/SQL/shell execution; compatible with Cloudflare Workers `no-eval`.
2. **Tier 2 — Host-language Racket REPL eval (single-tenant / self-hosted native server only):** Enabled solely when `--allow-host-repl` is set alongside admin auth. Never shared across untrusted multi-tenant isolates.

### 2.4 Edge Storage, MCP Tools & CRT Terminal UI
- Add idempotent `site_tickets` table to Cloudflare D1 (`schema.sql`, `apply-d1-schema.rkt`) and Edge handler `adapters/edge/cloudflare/src/edge/tickets.js`.
- Expose MCP tools: `list_tickets`, `inspect_ticket`, `eval_in_ticket`, `hotfix_ticket`, `resume_ticket`, `export_ticket_patch`.
- Add CLI commands (`lsl tickets list|inspect|hotfix|resume|export-patch`) and CRT Terminal `Tickets` tab (`adapters/browser/web/tickets-panel.js`, zero `innerHTML`).

## 3. Consequences

- Developers debug and repair halted user sessions over Web UI, CLI, or MCP and export clean Git patches with regression tests.
- Multi-tenant Edge remains strictly isolated and `no-eval` compliant while self-hosted native Racket servers gain true delimited continuation resumption and optional Tier 2 live REPL evaluation.
