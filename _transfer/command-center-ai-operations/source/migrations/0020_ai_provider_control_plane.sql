PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS ai_provider_policy (
  owner_id TEXT PRIMARY KEY,
  paid_ai_enabled INTEGER NOT NULL DEFAULT 0 CHECK(paid_ai_enabled = 0),
  model_execution_enabled INTEGER NOT NULL DEFAULT 0 CHECK(model_execution_enabled = 0),
  monthly_budget_usd REAL NOT NULL DEFAULT 0 CHECK(monthly_budget_usd = 0),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ai_provider_connections (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  provider_key TEXT NOT NULL CHECK(provider_key IN ('openai','anthropic','google','cloudflare_workers_ai')),
  display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 1 AND 120),
  account_label TEXT NOT NULL DEFAULT '' CHECK(length(account_label) <= 160),
  base_url TEXT,
  credential_ref TEXT,
  status TEXT NOT NULL DEFAULT 'unverified' CHECK(status IN ('unverified','connected','degraded','disconnected')),
  execution_enabled INTEGER NOT NULL DEFAULT 0 CHECK(execution_enabled = 0),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(owner_id, provider_key, account_label)
);
CREATE INDEX IF NOT EXISTS idx_ai_provider_connections_owner ON ai_provider_connections(owner_id, provider_key, status);

CREATE TABLE IF NOT EXISTS ai_provider_credentials (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  connection_id TEXT NOT NULL REFERENCES ai_provider_connections(id) ON DELETE CASCADE,
  ciphertext_b64 TEXT NOT NULL CHECK(length(ciphertext_b64) BETWEEN 24 AND 24000),
  iv_b64 TEXT NOT NULL CHECK(length(iv_b64) = 16),
  algorithm TEXT NOT NULL DEFAULT 'AES-256-GCM' CHECK(algorithm = 'AES-256-GCM'),
  key_version INTEGER NOT NULL DEFAULT 1 CHECK(key_version >= 1),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(owner_id, connection_id)
);
CREATE INDEX IF NOT EXISTS idx_ai_provider_credentials_owner ON ai_provider_credentials(owner_id, connection_id);

CREATE TABLE IF NOT EXISTS ai_model_profiles (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  connection_id TEXT NOT NULL REFERENCES ai_provider_connections(id) ON DELETE RESTRICT,
  model_key TEXT NOT NULL CHECK(length(model_key) BETWEEN 1 AND 120),
  display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 1 AND 120),
  capabilities_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(capabilities_json) AND json_type(capabilities_json) = 'array' AND json_array_length(capabilities_json) <= 7),
  context_window INTEGER CHECK(context_window IS NULL OR context_window BETWEEN 1 AND 2000000),
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','available','disabled')),
  execution_enabled INTEGER NOT NULL DEFAULT 0 CHECK(execution_enabled = 0),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(owner_id, connection_id, model_key)
);
CREATE INDEX IF NOT EXISTS idx_ai_model_profiles_owner_status ON ai_model_profiles(owner_id, status);

CREATE TABLE IF NOT EXISTS ai_routing_profiles (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
  purpose TEXT NOT NULL CHECK(length(purpose) BETWEEN 1 AND 80),
  primary_model_profile_id TEXT NOT NULL REFERENCES ai_model_profiles(id) ON DELETE RESTRICT,
  fallback_profile_ids_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(fallback_profile_ids_json) AND json_type(fallback_profile_ids_json) = 'array' AND json_array_length(fallback_profile_ids_json) <= 5),
  version_number INTEGER NOT NULL DEFAULT 1 CHECK(version_number >= 1),
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','disabled')),
  execution_enabled INTEGER NOT NULL DEFAULT 0 CHECK(execution_enabled = 0),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(owner_id, name, version_number)
);
CREATE INDEX IF NOT EXISTS idx_ai_routing_profiles_owner_purpose ON ai_routing_profiles(owner_id, purpose, status);

CREATE TABLE IF NOT EXISTS ai_provider_events (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  connection_id TEXT REFERENCES ai_provider_connections(id) ON DELETE SET NULL,
  actor_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(length(event_type) BETWEEN 1 AND 80),
  details_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(details_json)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_ai_provider_events_owner_time ON ai_provider_events(owner_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS ai_provider_policy_guard_insert
BEFORE INSERT ON ai_provider_policy
WHEN NEW.paid_ai_enabled <> 0 OR NEW.model_execution_enabled <> 0 OR NEW.monthly_budget_usd <> 0
BEGIN
  SELECT RAISE(ABORT, 'AI model execution and paid AI are disabled');
END;

CREATE TRIGGER IF NOT EXISTS ai_provider_policy_guard_update
BEFORE UPDATE ON ai_provider_policy
WHEN NEW.paid_ai_enabled <> 0 OR NEW.model_execution_enabled <> 0 OR NEW.monthly_budget_usd <> 0
BEGIN
  SELECT RAISE(ABORT, 'AI model execution and paid AI are disabled');
END;

CREATE TRIGGER IF NOT EXISTS ai_provider_connections_owner_insert
BEFORE INSERT ON ai_provider_connections
WHEN NEW.owner_id IS NULL OR length(NEW.owner_id) = 0 OR NEW.execution_enabled <> 0
BEGIN
  SELECT RAISE(ABORT, 'AI provider connection must remain disabled');
END;

CREATE TRIGGER IF NOT EXISTS ai_provider_connections_identity_immutable
BEFORE UPDATE OF id, owner_id, provider_key, created_by, execution_enabled ON ai_provider_connections
WHEN NEW.id <> OLD.id OR NEW.owner_id <> OLD.owner_id OR NEW.provider_key <> OLD.provider_key
  OR NEW.created_by <> OLD.created_by OR NEW.execution_enabled <> 0
BEGIN
  SELECT RAISE(ABORT, 'AI provider connection identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS ai_provider_credentials_owner_insert
BEFORE INSERT ON ai_provider_credentials
WHEN NOT EXISTS (SELECT 1 FROM ai_provider_connections c WHERE c.id = NEW.connection_id AND c.owner_id = NEW.owner_id)
BEGIN
  SELECT RAISE(ABORT, 'AI provider credential owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS ai_provider_credentials_owner_update
BEFORE UPDATE OF owner_id, connection_id ON ai_provider_credentials
WHEN NOT EXISTS (SELECT 1 FROM ai_provider_connections c WHERE c.id = NEW.connection_id AND c.owner_id = NEW.owner_id)
BEGIN
  SELECT RAISE(ABORT, 'AI provider credential owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS ai_provider_connection_credential_ref_guard
BEFORE UPDATE OF credential_ref ON ai_provider_connections
WHEN NEW.credential_ref IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM ai_provider_credentials cr
  WHERE cr.id = NEW.credential_ref AND cr.owner_id = NEW.owner_id AND cr.connection_id = NEW.id
)
BEGIN
  SELECT RAISE(ABORT, 'AI provider credential reference mismatch');
END;

CREATE TRIGGER IF NOT EXISTS ai_provider_credentials_clear_ref
AFTER DELETE ON ai_provider_credentials
BEGIN
  UPDATE ai_provider_connections SET credential_ref = NULL, updated_at = CURRENT_TIMESTAMP
  WHERE id = OLD.connection_id AND owner_id = OLD.owner_id AND credential_ref = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS ai_model_profiles_owner_insert
BEFORE INSERT ON ai_model_profiles
WHEN NOT EXISTS (SELECT 1 FROM ai_provider_connections c WHERE c.id = NEW.connection_id AND c.owner_id = NEW.owner_id)
  OR NEW.execution_enabled <> 0
BEGIN
  SELECT RAISE(ABORT, 'AI model profile owner mismatch or execution enabled');
END;

CREATE TRIGGER IF NOT EXISTS ai_model_profiles_identity_immutable
BEFORE UPDATE OF id, owner_id, connection_id, model_key, capabilities_json, context_window, execution_enabled, created_by ON ai_model_profiles
WHEN NEW.id <> OLD.id OR NEW.owner_id <> OLD.owner_id OR NEW.connection_id <> OLD.connection_id
  OR NEW.model_key <> OLD.model_key OR NEW.capabilities_json <> OLD.capabilities_json
  OR NEW.context_window IS NOT OLD.context_window OR NEW.execution_enabled <> 0
  OR NEW.created_by <> OLD.created_by
BEGIN
  SELECT RAISE(ABORT, 'AI model profile configuration is immutable');
END;

CREATE TRIGGER IF NOT EXISTS ai_routing_profiles_identity_immutable
BEFORE UPDATE OF id, owner_id, name, purpose, primary_model_profile_id, fallback_profile_ids_json, version_number, execution_enabled, created_by ON ai_routing_profiles
WHEN NEW.id <> OLD.id OR NEW.owner_id <> OLD.owner_id OR NEW.name <> OLD.name OR NEW.purpose <> OLD.purpose
  OR NEW.primary_model_profile_id <> OLD.primary_model_profile_id
  OR NEW.fallback_profile_ids_json <> OLD.fallback_profile_ids_json
  OR NEW.version_number <> OLD.version_number OR NEW.execution_enabled <> 0 OR NEW.created_by <> OLD.created_by
BEGIN
  SELECT RAISE(ABORT, 'AI routing profile configuration is immutable');
END;

CREATE TRIGGER IF NOT EXISTS ai_routing_profiles_owner_insert
BEFORE INSERT ON ai_routing_profiles
WHEN NOT EXISTS (
  SELECT 1 FROM ai_model_profiles m WHERE m.id = NEW.primary_model_profile_id AND m.owner_id = NEW.owner_id
) OR NEW.execution_enabled <> 0
BEGIN
  SELECT RAISE(ABORT, 'AI routing profile owner mismatch or execution enabled');
END;

CREATE TRIGGER IF NOT EXISTS ai_provider_connections_base_url_insert
BEFORE INSERT ON ai_provider_connections
WHEN NEW.base_url IS NOT NULL AND (substr(NEW.base_url, 1, 8) <> 'https://' OR instr(NEW.base_url, '@') > 0)
BEGIN
  SELECT RAISE(ABORT, 'AI provider base URL must use HTTPS without credentials');
END;

CREATE TRIGGER IF NOT EXISTS ai_provider_connections_base_url_update
BEFORE UPDATE OF base_url ON ai_provider_connections
WHEN NEW.base_url IS NOT NULL AND (substr(NEW.base_url, 1, 8) <> 'https://' OR instr(NEW.base_url, '@') > 0)
BEGIN
  SELECT RAISE(ABORT, 'AI provider base URL must use HTTPS without credentials');
END;

CREATE TRIGGER IF NOT EXISTS ai_routing_profiles_fallback_owner_insert
BEFORE INSERT ON ai_routing_profiles
WHEN EXISTS (
  SELECT 1 FROM json_each(NEW.fallback_profile_ids_json) f
  LEFT JOIN ai_model_profiles m ON m.id = f.value AND m.owner_id = NEW.owner_id
  WHERE m.id IS NULL
)
BEGIN
  SELECT RAISE(ABORT, 'AI routing fallback owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS ai_provider_events_owner_insert
BEFORE INSERT ON ai_provider_events
WHEN NEW.connection_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM ai_provider_connections c WHERE c.id = NEW.connection_id AND c.owner_id = NEW.owner_id
)
BEGIN
  SELECT RAISE(ABORT, 'AI provider event owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS ai_provider_events_no_update
BEFORE UPDATE ON ai_provider_events
BEGIN
  SELECT RAISE(ABORT, 'AI provider events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS ai_provider_events_no_delete
BEFORE DELETE ON ai_provider_events
WHEN OLD.connection_id IS NULL OR EXISTS (SELECT 1 FROM ai_provider_connections c WHERE c.id = OLD.connection_id)
BEGIN
  SELECT RAISE(ABORT, 'AI provider events are append-only');
END;


CREATE TRIGGER IF NOT EXISTS ai_model_profiles_identity_immutable
BEFORE UPDATE OF id, owner_id, connection_id, model_key, display_name, capabilities_json, context_window, created_by, execution_enabled ON ai_model_profiles
WHEN NEW.id <> OLD.id OR NEW.owner_id <> OLD.owner_id OR NEW.connection_id <> OLD.connection_id
  OR NEW.model_key <> OLD.model_key OR NEW.display_name <> OLD.display_name
  OR NEW.capabilities_json <> OLD.capabilities_json OR NEW.context_window IS NOT OLD.context_window
  OR NEW.created_by <> OLD.created_by OR NEW.execution_enabled <> 0
BEGIN
  SELECT RAISE(ABORT, 'AI model profile identity is immutable and execution remains disabled');
END;

CREATE TRIGGER IF NOT EXISTS ai_model_profiles_owner_update
BEFORE UPDATE OF owner_id, connection_id ON ai_model_profiles
WHEN NOT EXISTS (
  SELECT 1 FROM ai_provider_connections c WHERE c.id = NEW.connection_id AND c.owner_id = NEW.owner_id
)
BEGIN
  SELECT RAISE(ABORT, 'AI model profile owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS ai_routing_profiles_definition_immutable
BEFORE UPDATE OF id, owner_id, name, purpose, primary_model_profile_id, fallback_profile_ids_json,
  version_number, created_by, execution_enabled ON ai_routing_profiles
WHEN NEW.id <> OLD.id OR NEW.owner_id <> OLD.owner_id OR NEW.name <> OLD.name
  OR NEW.purpose <> OLD.purpose OR NEW.primary_model_profile_id <> OLD.primary_model_profile_id
  OR NEW.fallback_profile_ids_json <> OLD.fallback_profile_ids_json
  OR NEW.version_number <> OLD.version_number OR NEW.created_by <> OLD.created_by
  OR NEW.execution_enabled <> 0
BEGIN
  SELECT RAISE(ABORT, 'AI routing profile versions are immutable and execution remains disabled');
END;

CREATE TRIGGER IF NOT EXISTS ai_routing_profiles_owner_update
BEFORE UPDATE OF owner_id, primary_model_profile_id, fallback_profile_ids_json ON ai_routing_profiles
WHEN NOT EXISTS (
  SELECT 1 FROM ai_model_profiles m WHERE m.id = NEW.primary_model_profile_id AND m.owner_id = NEW.owner_id
) OR EXISTS (
  SELECT 1 FROM json_each(NEW.fallback_profile_ids_json) f
  LEFT JOIN ai_model_profiles m ON m.id = f.value AND m.owner_id = NEW.owner_id
  WHERE m.id IS NULL
)
BEGIN
  SELECT RAISE(ABORT, 'AI routing profile owner mismatch');
END;
