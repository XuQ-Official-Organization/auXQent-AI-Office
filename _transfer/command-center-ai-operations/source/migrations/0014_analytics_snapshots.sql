PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS analytics_snapshots (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  captured_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  metrics_json TEXT NOT NULL CHECK(length(metrics_json) BETWEEN 2 AND 65536),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_analytics_snapshots_owner_time
  ON analytics_snapshots(owner_id, captured_at DESC);

CREATE TRIGGER IF NOT EXISTS analytics_snapshots_identity_immutable
BEFORE UPDATE ON analytics_snapshots
BEGIN
  SELECT RAISE(ABORT, 'analytics snapshots are immutable');
END;

CREATE TRIGGER IF NOT EXISTS analytics_snapshots_no_delete
BEFORE DELETE ON analytics_snapshots
BEGIN
  SELECT RAISE(ABORT, 'analytics snapshots are append-only');
END;
