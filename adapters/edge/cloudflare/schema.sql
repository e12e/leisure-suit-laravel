-- Leisure Suit Laravel Edge Passkey Auth & Multi-Tenant Sites (Cloudflare D1)

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  handle TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  passkey_user_id TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin', 'super_admin')),
  email_lookup TEXT,
  email_salt TEXT,
  email_hash TEXT,
  email_verified_at TEXT,
  trust_tier INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS email_tokens (
  id TEXT PRIMARY KEY,
  purpose TEXT NOT NULL CHECK (purpose IN ('register', 'recovery')),
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  handle TEXT NOT NULL DEFAULT '',
  email_lookup TEXT NOT NULL,
  email_salt TEXT NOT NULL,
  email_hash TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  magic_hash TEXT NOT NULL UNIQUE,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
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
  rp_id TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  registered_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS user_recovery_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL UNIQUE,
  consumed_at INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS auth_challenges (
  id TEXT PRIMARY KEY,
  challenge TEXT NOT NULL UNIQUE,
  ceremony TEXT NOT NULL CHECK (ceremony IN ('registration', 'authentication', 'step_up')),
  user_id TEXT,
  handle TEXT,
  display_name TEXT,
  passkey_user_id TEXT,
  expected_uv TEXT NOT NULL DEFAULT 'preferred' CHECK (expected_uv IN ('required', 'preferred', 'discouraged')),
  email_meta_json TEXT,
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
  parent_site_id TEXT REFERENCES sites(id) ON DELETE SET NULL,
  parent_version INTEGER,
  upstream_kind TEXT NOT NULL DEFAULT 'none' CHECK (upstream_kind IN ('none', 'site', 'canonical')),
  visibility TEXT NOT NULL DEFAULT 'unlisted' CHECK (visibility IN ('private', 'unlisted', 'public')),
  published_revision_id TEXT,
  quarantined_at TEXT,
  quarantine_reason TEXT,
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

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lookup ON users(email_lookup) WHERE email_lookup IS NOT NULL AND email_lookup != '';
CREATE INDEX IF NOT EXISTS idx_email_tokens_expires ON email_tokens(expires_at);
CREATE INDEX IF NOT EXISTS idx_email_tokens_lookup ON email_tokens(email_lookup, purpose, expires_at);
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

CREATE TABLE IF NOT EXISTS user_secrets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN (
    'gemini',
    'openrouter',
    'cloudflare_pages',
    'github_pages',
    'neocities'
  )),
  scheme TEXT NOT NULL DEFAULT 'worker-hkdf-v1' CHECK (scheme IN ('worker-hkdf-v1', 'webauthn-prf-v1')),
  bound_credential_id TEXT NOT NULL REFERENCES passkey_credentials(id) ON DELETE CASCADE,
  key_version INTEGER NOT NULL DEFAULT 1,
  iv_b64 TEXT NOT NULL,
  ciphertext_b64 TEXT NOT NULL,
  key_hint TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT,
  UNIQUE (user_id, provider)
);

CREATE TABLE IF NOT EXISTS step_up_grants (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  credential_id TEXT NOT NULL REFERENCES passkey_credentials(id) ON DELETE CASCADE,
  scope TEXT NOT NULL CHECK (scope IN ('vault_write', 'deploy', 'ai_generate', 'account_security')),
  grant_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS site_assets (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  site_slug TEXT NOT NULL,
  room_id TEXT NOT NULL DEFAULT '',
  asset_kind TEXT NOT NULL CHECK (asset_kind IN ('plate', 'sprite', 'attachment')),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/png', 'image/webp', 'image/jpeg')),
  byte_size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  r2_key TEXT NOT NULL UNIQUE,
  prompt_summary TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL DEFAULT 'gemini',
  model TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS site_deployments (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  site_slug TEXT NOT NULL,
  target TEXT NOT NULL CHECK (target IN ('github_pages', 'cloudflare_pages', 'neocities')),
  destination_url TEXT NOT NULL DEFAULT '',
  external_ref TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS site_voiceovers (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  site_slug TEXT NOT NULL,
  clip_hash TEXT NOT NULL DEFAULT '',
  text_hash TEXT NOT NULL DEFAULT '',
  target_label TEXT NOT NULL DEFAULT '',
  mime_type TEXT NOT NULL CHECK (mime_type IN ('audio/ogg', 'audio/webm', 'audio/mpeg', 'audio/mp4', 'audio/wav')),
  byte_size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  r2_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_user_secrets_user ON user_secrets(user_id);
CREATE INDEX IF NOT EXISTS idx_user_recovery_codes_user ON user_recovery_codes(user_id);
CREATE INDEX IF NOT EXISTS idx_step_up_grants_expires ON step_up_grants(expires_at);
CREATE INDEX IF NOT EXISTS idx_site_assets_owner_slug ON site_assets(owner_user_id, site_slug);
CREATE INDEX IF NOT EXISTS idx_site_assets_owner_sha ON site_assets(owner_user_id, site_slug, sha256);
CREATE INDEX IF NOT EXISTS idx_site_revisions_site_ver ON site_revisions(site_id, record_id, version DESC);
CREATE INDEX IF NOT EXISTS idx_site_deployments_owner_slug ON site_deployments(owner_user_id, site_slug);
CREATE INDEX IF NOT EXISTS idx_site_voiceovers_owner_slug ON site_voiceovers(owner_user_id, site_slug);
CREATE INDEX IF NOT EXISTS idx_site_voiceovers_owner_sha ON site_voiceovers(owner_user_id, site_slug, sha256);

CREATE TABLE IF NOT EXISTS suggestions (
  id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL DEFAULT '',
  room_id TEXT NOT NULL DEFAULT '',
  room_name TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  author_handle TEXT NOT NULL DEFAULT 'guest',
  author_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'prioritized', 'implemented', 'ignored', 'merged')),
  priority INTEGER NOT NULL DEFAULT 0,
  merged_into_id TEXT,
  votes_count INTEGER NOT NULL DEFAULT 1,
  admin_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS suggestion_votes (
  suggestion_id TEXT NOT NULL REFERENCES suggestions(id) ON DELETE CASCADE,
  voter_key TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (suggestion_id, voter_key)
);

CREATE TABLE IF NOT EXISTS suggestion_digests (
  id TEXT PRIMARY KEY,
  cadence TEXT NOT NULL DEFAULT 'hourly' CHECK (cadence IN ('hourly', 'twice-daily', 'manual')),
  summary_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_suggestions_rank ON suggestions(status, priority DESC, votes_count DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_suggestions_world ON suggestions(world_id, status);
CREATE INDEX IF NOT EXISTS idx_suggestion_digests_created ON suggestion_digests(created_at DESC);

CREATE TABLE IF NOT EXISTS site_snapshots (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  lsl_source TEXT NOT NULL DEFAULT '',
  state_json TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  merged_patch_id TEXT,
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (site_id, version)
);

CREATE TABLE IF NOT EXISTS site_media (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  object_key TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS voiceover_packs (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  author_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  locale TEXT NOT NULL DEFAULT 'en-GB',
  visibility TEXT NOT NULL DEFAULT 'public',
  manifest_json TEXT NOT NULL,
  total_bytes INTEGER NOT NULL DEFAULT 0,
  quarantined_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS site_patches (
  id TEXT PRIMARY KEY,
  target_site_id TEXT REFERENCES sites(id) ON DELETE CASCADE,
  target_world_id TEXT,
  source_site_id TEXT REFERENCES sites(id) ON DELETE SET NULL,
  author_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  patch_kind TEXT NOT NULL CHECK (patch_kind IN ('lsl_diff', 'record_upsert', 'voiceover_pack', 'poster_override', 'template_patch')),
  base_snapshot_id TEXT NOT NULL DEFAULT '',
  base_version INTEGER NOT NULL DEFAULT 1,
  source_snapshot_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}',
  diff_json TEXT NOT NULL DEFAULT '{}',
  lsl_patch_source TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'approved', 'merged', 'rejected', 'rolled_back')),
  gate_checks_json TEXT NOT NULL DEFAULT '{}',
  merged_snapshot_id TEXT,
  rollback_snapshot_id TEXT,
  pr_export_json TEXT,
  reviewed_by_user_id TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (target_site_id IS NOT NULL OR target_world_id IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS moderation_reports (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL CHECK (target_type IN ('site', 'patch', 'voiceover_pack', 'user')),
  target_id TEXT NOT NULL,
  reporter_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  reason TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewed', 'actioned', 'dismissed')),
  resolved_by_user_id TEXT,
  resolved_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS moderation_audit_log (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT NOT NULL REFERENCES users(id),
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_sites_public_listing ON sites(published, visibility, quarantined_at);
CREATE INDEX IF NOT EXISTS idx_sites_parent ON sites(parent_site_id);
CREATE INDEX IF NOT EXISTS idx_site_snapshots_site ON site_snapshots(site_id, version);
CREATE INDEX IF NOT EXISTS idx_site_media_site ON site_media(site_id);
CREATE INDEX IF NOT EXISTS idx_site_media_key ON site_media(object_key);
CREATE INDEX IF NOT EXISTS idx_site_media_sha256 ON site_media(sha256);
CREATE INDEX IF NOT EXISTS idx_voiceover_packs_site ON voiceover_packs(site_id);
CREATE INDEX IF NOT EXISTS idx_site_patches_target ON site_patches(target_site_id, status);
CREATE INDEX IF NOT EXISTS idx_site_patches_world ON site_patches(target_world_id, status);
CREATE INDEX IF NOT EXISTS idx_moderation_reports_target ON moderation_reports(target_type, target_id, status);
CREATE INDEX IF NOT EXISTS idx_moderation_audit_actor ON moderation_audit_log(actor_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS shop_orders (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  order_number TEXT NOT NULL,
  status TEXT NOT NULL,
  items_json TEXT NOT NULL,
  total_cents INTEGER NOT NULL,
  shipping_json TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_shop_orders_user ON shop_orders(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS site_tickets (
  ticket_id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  session_id TEXT NOT NULL DEFAULT '',
  route TEXT NOT NULL DEFAULT '/',
  action_tuple TEXT NOT NULL DEFAULT '[]',
  state_snapshot TEXT NOT NULL DEFAULT '{}',
  rule_trace TEXT NOT NULL DEFAULT '[]',
  error_message TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'halted' CHECK (status IN ('halted', 'open', 'patched', 'resumed', 'closed')),
  patched_source TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_site_tickets_site_created ON site_tickets(site_id, created_at DESC);
