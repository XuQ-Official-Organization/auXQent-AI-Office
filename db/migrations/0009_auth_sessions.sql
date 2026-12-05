-- GitHub OAuth session foundation.
-- Session IDs are never stored in plaintext; only SHA-256 hashes are persisted.
-- This migration does not create or enable any authentication credentials.

CREATE TABLE auth_sessions (
  session_hash TEXT PRIMARY KEY,
  github_user_id TEXT NOT NULL,
  github_login TEXT NOT NULL,
  email TEXT NOT NULL COLLATE NOCASE,
  display_name TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE INDEX idx_auth_sessions_expiry
  ON auth_sessions (expires_at);

CREATE INDEX idx_auth_sessions_github_user
  ON auth_sessions (github_user_id, created_at);

CREATE TABLE auth_audit_log (
  id TEXT PRIMARY KEY,
  event TEXT NOT NULL CHECK (event IN (
    'login_started',
    'login_succeeded',
    'login_denied',
    'login_failed',
    'logout',
    'session_revoked'
  )),
  github_user_id TEXT,
  github_login TEXT,
  client_ip_hash TEXT,
  user_agent TEXT,
  detail_code TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX idx_auth_audit_created
  ON auth_audit_log (created_at);

CREATE INDEX idx_auth_audit_github_user
  ON auth_audit_log (github_user_id, created_at);

-- Hashed-IP fixed-window limiter for unauthenticated OAuth endpoints.
CREATE TABLE auth_rate_limits (
  ip_hash TEXT PRIMARY KEY,
  window_start TEXT NOT NULL,
  request_count INTEGER NOT NULL CHECK (request_count >= 0),
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_auth_rate_limits_updated
  ON auth_rate_limits (updated_at);
