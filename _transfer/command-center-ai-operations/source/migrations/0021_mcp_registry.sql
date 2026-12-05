PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS mcp_policy (
  owner_id TEXT PRIMARY KEY,
  external_execution_enabled INTEGER NOT NULL DEFAULT 0 CHECK(external_execution_enabled = 0),
  tool_execution_enabled INTEGER NOT NULL DEFAULT 0 CHECK(tool_execution_enabled = 0),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS mcp_servers (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
  transport TEXT NOT NULL CHECK(transport IN ('streamable_http','sse')),
  endpoint_url TEXT NOT NULL CHECK(length(endpoint_url) BETWEEN 9 AND 2048),
  trust_level TEXT NOT NULL DEFAULT 'unreviewed' CHECK(trust_level IN ('unreviewed','reviewed','trusted')),
  health_status TEXT NOT NULL DEFAULT 'unverified' CHECK(health_status IN ('unverified','healthy','degraded','offline')),
  status TEXT NOT NULL DEFAULT 'configured' CHECK(status IN ('configured','disabled','revoked')),
  execution_enabled INTEGER NOT NULL DEFAULT 0 CHECK(execution_enabled = 0),
  granted_scopes_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(granted_scopes_json) AND json_type(granted_scopes_json) = 'array' AND json_array_length(granted_scopes_json) <= 12),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(owner_id, name)
);
CREATE INDEX IF NOT EXISTS idx_mcp_servers_owner_status ON mcp_servers(owner_id, status, trust_level);

CREATE TABLE IF NOT EXISTS mcp_server_credentials (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  server_id TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
  ciphertext_b64 TEXT NOT NULL CHECK(length(ciphertext_b64) BETWEEN 24 AND 24000),
  iv_b64 TEXT NOT NULL CHECK(length(iv_b64) = 16),
  algorithm TEXT NOT NULL DEFAULT 'AES-256-GCM' CHECK(algorithm = 'AES-256-GCM'),
  key_version INTEGER NOT NULL DEFAULT 1 CHECK(key_version >= 1),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(owner_id, server_id)
);
CREATE INDEX IF NOT EXISTS idx_mcp_server_credentials_owner ON mcp_server_credentials(owner_id, server_id);

CREATE TABLE IF NOT EXISTS mcp_tools (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  server_id TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
  tool_name TEXT NOT NULL CHECK(length(tool_name) BETWEEN 1 AND 120),
  description TEXT NOT NULL DEFAULT '' CHECK(length(description) <= 2000),
  input_schema_json TEXT NOT NULL CHECK(json_valid(input_schema_json) AND json_type(input_schema_json) = 'object'),
  output_schema_json TEXT CHECK(output_schema_json IS NULL OR (json_valid(output_schema_json) AND json_type(output_schema_json) = 'object')),
  risk_level TEXT NOT NULL CHECK(risk_level IN ('read','write','sensitive','external_execution','paid_ai')),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled = 0),
  discovered_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_by TEXT NOT NULL,
  UNIQUE(owner_id, server_id, tool_name)
);
CREATE INDEX IF NOT EXISTS idx_mcp_tools_owner_server ON mcp_tools(owner_id, server_id, enabled);

CREATE TABLE IF NOT EXISTS mcp_events (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  server_id TEXT REFERENCES mcp_servers(id) ON DELETE SET NULL,
  tool_id TEXT REFERENCES mcp_tools(id) ON DELETE SET NULL,
  actor_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(length(event_type) BETWEEN 1 AND 80),
  details_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(details_json)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_mcp_events_owner_time ON mcp_events(owner_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS mcp_policy_guard_insert
BEFORE INSERT ON mcp_policy
WHEN NEW.external_execution_enabled <> 0 OR NEW.tool_execution_enabled <> 0
BEGIN
  SELECT RAISE(ABORT, 'MCP execution is disabled');
END;

CREATE TRIGGER IF NOT EXISTS mcp_policy_guard_update
BEFORE UPDATE ON mcp_policy
WHEN NEW.external_execution_enabled <> 0 OR NEW.tool_execution_enabled <> 0
BEGIN
  SELECT RAISE(ABORT, 'MCP execution is disabled');
END;

CREATE TRIGGER IF NOT EXISTS mcp_servers_owner_insert
BEFORE INSERT ON mcp_servers
WHEN NEW.owner_id IS NULL OR length(NEW.owner_id) = 0 OR NEW.execution_enabled <> 0
BEGIN
  SELECT RAISE(ABORT, 'MCP server execution is disabled');
END;

CREATE TRIGGER IF NOT EXISTS mcp_servers_identity_immutable
BEFORE UPDATE OF id, owner_id, transport, endpoint_url, created_by, execution_enabled ON mcp_servers
WHEN NEW.id <> OLD.id OR NEW.owner_id <> OLD.owner_id OR NEW.transport <> OLD.transport
  OR NEW.endpoint_url <> OLD.endpoint_url OR NEW.created_by <> OLD.created_by OR NEW.execution_enabled <> 0
BEGIN
  SELECT RAISE(ABORT, 'MCP server identity and endpoint are immutable');
END;

CREATE TRIGGER IF NOT EXISTS mcp_servers_endpoint_https_insert
BEFORE INSERT ON mcp_servers
WHEN substr(NEW.endpoint_url, 1, 8) <> 'https://' OR instr(NEW.endpoint_url, '@') > 0 OR instr(NEW.endpoint_url, '?') > 0 OR instr(NEW.endpoint_url, '#') > 0
BEGIN
  SELECT RAISE(ABORT, 'MCP endpoint must use HTTPS without embedded credentials');
END;

CREATE TRIGGER IF NOT EXISTS mcp_server_credentials_owner_insert
BEFORE INSERT ON mcp_server_credentials
WHEN NOT EXISTS (SELECT 1 FROM mcp_servers s WHERE s.id = NEW.server_id AND s.owner_id = NEW.owner_id)
BEGIN
  SELECT RAISE(ABORT, 'MCP credential owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS mcp_server_credentials_identity_immutable
BEFORE UPDATE OF id, owner_id, server_id ON mcp_server_credentials
WHEN NEW.id <> OLD.id OR NEW.owner_id <> OLD.owner_id OR NEW.server_id <> OLD.server_id
BEGIN
  SELECT RAISE(ABORT, 'MCP credential identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS mcp_server_credentials_owner_update
BEFORE UPDATE OF owner_id, server_id ON mcp_server_credentials
WHEN NOT EXISTS (SELECT 1 FROM mcp_servers s WHERE s.id = NEW.server_id AND s.owner_id = NEW.owner_id)
BEGIN
  SELECT RAISE(ABORT, 'MCP credential owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS mcp_server_credentials_clear_ref
AFTER DELETE ON mcp_server_credentials
BEGIN
  UPDATE mcp_servers SET updated_at = CURRENT_TIMESTAMP WHERE id = OLD.server_id AND owner_id = OLD.owner_id;
END;

CREATE TRIGGER IF NOT EXISTS mcp_tools_owner_insert
BEFORE INSERT ON mcp_tools
WHEN NOT EXISTS (SELECT 1 FROM mcp_servers s WHERE s.id = NEW.server_id AND s.owner_id = NEW.owner_id AND s.status <> 'revoked')
  OR NEW.enabled <> 0
BEGIN
  SELECT RAISE(ABORT, 'MCP tool owner mismatch or execution enabled');
END;

CREATE TRIGGER IF NOT EXISTS mcp_tools_immutable
BEFORE UPDATE ON mcp_tools
BEGIN
  SELECT RAISE(ABORT, 'MCP tool discovery metadata is immutable');
END;

CREATE TRIGGER IF NOT EXISTS mcp_events_owner_insert
BEFORE INSERT ON mcp_events
WHEN (NEW.server_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM mcp_servers s WHERE s.id = NEW.server_id AND s.owner_id = NEW.owner_id))
  OR (NEW.tool_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM mcp_tools t WHERE t.id = NEW.tool_id AND t.owner_id = NEW.owner_id
      AND (NEW.server_id IS NULL OR t.server_id = NEW.server_id)
  ))
BEGIN
  SELECT RAISE(ABORT, 'MCP event owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS mcp_events_no_update
BEFORE UPDATE ON mcp_events
BEGIN
  SELECT RAISE(ABORT, 'MCP events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS mcp_events_no_delete
BEFORE DELETE ON mcp_events
WHEN OLD.server_id IS NULL OR EXISTS (SELECT 1 FROM mcp_servers s WHERE s.id = OLD.server_id)
BEGIN
  SELECT RAISE(ABORT, 'MCP events are append-only');
END;
