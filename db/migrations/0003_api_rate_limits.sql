-- Durable per-organization/member mutation rate-limit windows.
-- Window state is bounded to one row per member and bucket.
CREATE TABLE api_rate_limits (
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  bucket TEXT NOT NULL CHECK (bucket IN ('write')),
  window_start_ms INTEGER NOT NULL CHECK (window_start_ms >= 0),
  request_count INTEGER NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (organization_id, member_id, bucket)
);
CREATE INDEX idx_api_rate_limits_updated ON api_rate_limits(updated_at);
