-- Leisure Suit Laravel — Postgres Telemetry Schema (ADR 0023)
-- Idempotent DDL for request/error access logs and pre-aggregated metric rollups.
-- Privacy invariant: never store raw client IP addresses, cookies, Authorization
-- headers, API keys, or unredacted user emails in these tables.

CREATE TABLE IF NOT EXISTS lsl_access_logs (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  runtime TEXT NOT NULL,
  method TEXT NOT NULL,
  route_group TEXT NOT NULL,
  path TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  duration_ms DOUBLE PRECISION NOT NULL DEFAULT 0,
  user_role TEXT NOT NULL DEFAULT 'guest',
  error_code TEXT,
  error_message TEXT,
  request_id TEXT
);

CREATE TABLE IF NOT EXISTS lsl_metric_rollups (
  bucket_start TIMESTAMPTZ NOT NULL,
  bucket_granularity TEXT NOT NULL,
  route_group TEXT NOT NULL,
  request_count BIGINT NOT NULL DEFAULT 0,
  error_4xx_count BIGINT NOT NULL DEFAULT 0,
  error_5xx_count BIGINT NOT NULL DEFAULT 0,
  total_duration_ms DOUBLE PRECISION NOT NULL DEFAULT 0,
  max_duration_ms DOUBLE PRECISION NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket_start, bucket_granularity, route_group)
);

CREATE INDEX IF NOT EXISTS idx_lsl_access_logs_created_at_desc
  ON lsl_access_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_lsl_access_logs_status_created_at_desc
  ON lsl_access_logs (status_code, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_lsl_access_logs_route_group_created_at_desc
  ON lsl_access_logs (route_group, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_lsl_metric_rollups_granularity_bucket_desc
  ON lsl_metric_rollups (bucket_granularity, bucket_start DESC);
