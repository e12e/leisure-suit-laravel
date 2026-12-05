-- Leisure Suit Laravel Edge Passkey Auth & Multi-Tenant Sites (Cloudflare D1)

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  handle TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  passkey_user_id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS passkey_credentials (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  passkey_user_id TEXT NOT NULL,
  credential_public_key BLOB NOT NULL,
  credential_device_type TEXT NOT NULL,
  credential_backed_up INTEGER NOT NULL DEFAULT 0,
  aaguid TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  transports TEXT NOT NULL DEFAULT '[]',
  counter INTEGER NOT NULL DEFAULT 0,
  registered_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS auth_challenges (
  id TEXT PRIMARY KEY,
  challenge TEXT NOT NULL UNIQUE,
  ceremony TEXT NOT NULL CHECK (ceremony IN ('registration', 'authentication')),
  user_id TEXT,
  handle TEXT,
  display_name TEXT,
  passkey_user_id TEXT,
  expected_uv TEXT NOT NULL DEFAULT 'preferred' CHECK (expected_uv IN ('required', 'preferred', 'discouraged')),
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sites (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  world_template TEXT NOT NULL DEFAULT 'leftys-bar',
  state_json TEXT NOT NULL,
  published INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (owner_user_id, slug)
);

CREATE TABLE IF NOT EXISTS site_specs (
  site_id TEXT PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,
  lsl_source TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS site_records (
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  record_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL DEFAULT '',
  room_id TEXT,
  owner_id TEXT,
  description TEXT NOT NULL DEFAULT '',
  portable INTEGER NOT NULL DEFAULT 0,
  properties_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (site_id, record_id)
);

CREATE TABLE IF NOT EXISTS site_relations (
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  relation_name TEXT NOT NULL,
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  PRIMARY KEY (site_id, relation_name, from_id, to_id)
);

CREATE TABLE IF NOT EXISTS site_revisions (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  record_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  snapshot_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS mcp_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  site_slug TEXT,
  label TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL DEFAULT 'read-write',
  revoked_at INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_mcp_tokens_user ON mcp_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_passkey_credentials_user ON passkey_credentials(user_id);
CREATE INDEX IF NOT EXISTS idx_passkey_credentials_puid ON passkey_credentials(passkey_user_id);
CREATE INDEX IF NOT EXISTS idx_auth_challenges_expires ON auth_challenges(expires_at);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_sites_owner_slug ON sites(owner_user_id, slug);
CREATE INDEX IF NOT EXISTS idx_sites_published ON sites(published);
CREATE INDEX IF NOT EXISTS idx_site_records_kind ON site_records(site_id, kind);
CREATE INDEX IF NOT EXISTS idx_site_records_slug ON site_records(site_id, slug);
CREATE INDEX IF NOT EXISTS idx_site_revisions_rec ON site_revisions(site_id, record_id);
