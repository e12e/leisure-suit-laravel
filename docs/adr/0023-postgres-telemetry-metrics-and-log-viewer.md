# ADR 0023: Postgres Telemetry, Metrics Dashboard, and Request/Error Log Viewer

- **Status:** Accepted
- **Date:** 2026-12-08
- **Extends:** ADR 0018, ADR 0019

## Context

Self-hosted native Racket servers (`adapters/server/`) and Cloudflare Workers edge deployments (`adapters/edge/cloudflare/`) handle passkey authentication, BYOK AI/deploy requests, published sites, and world API traffic. Operators need aggregated request/error observability and scrubbed error logs without introducing:

1. Hard dependencies on PostgreSQL for local development, tests, or zero-config self-hosted installs.
2. Any `db` or PostgreSQL dependencies inside portable `core/` modules (which must compile on both native Racket v9.3 and `racketscript-compiler` ES6 JS).
3. PII or credential leakage (raw IPs, cookies, `Authorization` headers, API keys, magic tokens, or raw email addresses) in telemetry logs or SQL tables.
4. `innerHTML` or root-absolute `/api/...` fetches in browser admin UI modules.

## Decision

### 1. Idempotent PostgreSQL Schema (`docs/sql/postgres-telemetry-schema.sql`)

- **`lsl_access_logs`**: Append-only request/error log table storing `created_at`, `runtime` (`edge` / `racket`), `method`, `route_group`, scrubbed `path`, `status_code`, `duration_ms`, coarse `user_role`, optional `error_code`, scrubbed `error_message`, and `request_id`. Indexed on `(created_at DESC)`, `(status_code, created_at DESC)`, and `(route_group, created_at DESC)`.
- **`lsl_metric_rollups`**: Pre-aggregated bucket table keyed by `(bucket_start, bucket_granularity, route_group)` tracking `request_count`, `error_4xx_count`, `error_5xx_count`, `total_duration_ms`, and `max_duration_ms`.

### 2. Dual-Mode Fail-Open Telemetry Adapters

- **Edge Adapter (`adapters/edge/cloudflare/src/edge/telemetry.js`)**:
  - Exports `sanitizeTelemetryPath`, `scrubTelemetryMessage`, `classifyRouteGroup`, `createMemoryTelemetryStore`, `recordEdgeRequestTelemetry`, `handleAdminMetrics`, and `handleAdminLogs`.
  - Always writes into a bounded in-memory ring buffer (`MAX 500` entries) so unconfigured workers and unit tests serve live metrics and logs immediately.
  - When `env.LSL_TELEMETRY_PG_REST_URL` is configured (validated as `https://` or loopback `http://`), asynchronously posts scrubbed rows to PostgREST / Hyperdrive HTTP bridge with `redirect: "manual"` and optional `env.LSL_TELEMETRY_PG_API_KEY`.
  - Guards `GET /api/admin/metrics` and `GET /api/admin/logs` with `requireSuperAdmin` (`401` unauthenticated, `403` non-`super_admin`), failing open to the in-memory ring buffer if Postgres reads fail.
- **Native Server Adapter (`adapters/server/telemetry.rkt`)**:
  - Keeps `db` (`postgresql-connect`) isolated inside `adapters/server/telemetry.rkt`, preserving `core/` portability.
  - Exports `telemetry-sanitize-path`, `telemetry-scrub-message`, `telemetry-classify-route`, `make-telemetry-collector`, `record-request-telemetry!`, `telemetry-metrics-hash`, and `telemetry-logs-hash`.
  - Connects to `LSL_TELEMETRY_PG_URL` (`postgres://...` or DSN) on a fail-open basis and always maintains a 500-entry bounded ring buffer fallback.

### 3. Strict Privacy Scrubbing & Browser Admin Observability Panel

- **Privacy & Secret Redaction:** Both JS and Racket scrubbers strip secret query parameters (`token`, `key`, `secret`, `code`, `auth`, `password`), redact `Bearer ...`, `x-goog-api-key`, `AIza...`, `sk-or-...`, GitHub tokens, and email addresses, and never record raw IP addresses or cookies.
- **Browser Panel (`adapters/browser/web/admin-observability.js`):** Exports `renderAdminObservabilityPanel` using solely `document.createElement`, `document.createElementNS("http://www.w3.org/2000/svg", ...)`, and `textContent` (zero `innerHTML`). Fetches relative `./api/admin/metrics` and `./api/admin/logs` endpoints, rendering time-window controls (`1h`, `24h`, `7d`), KPI cards, inline SVG access/error charts, and a filterable scrubbed log table.

## Consequences

- Operators without PostgreSQL continue running with zero setup errors and immediate in-memory observability for recent requests.
- Operators configuring `LSL_TELEMETRY_PG_URL` or `LSL_TELEMETRY_PG_REST_URL` gain durable multi-instance PostgreSQL metrics and error logs while remaining resilient to database outages.
- `worker.js` and `adapters/server/http.rkt` wire `recordEdgeRequestTelemetry` / `record-request-telemetry!` and the `/api/admin/metrics` + `/api/admin/logs` routes during coordinator integration.
