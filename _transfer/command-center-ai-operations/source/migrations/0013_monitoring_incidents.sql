PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS monitoring_incidents (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  issue_code TEXT NOT NULL CHECK(length(issue_code) BETWEEN 1 AND 80),
  severity TEXT NOT NULL CHECK(severity IN ('info','warning','critical')),
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','acknowledged','resolved')),
  occurrence_count INTEGER NOT NULL DEFAULT 1 CHECK(occurrence_count >= 0),
  summary TEXT NOT NULL CHECK(length(summary) BETWEEN 1 AND 500),
  first_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  acknowledged_at TEXT,
  resolved_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_monitoring_incidents_active_issue
  ON monitoring_incidents(owner_id, issue_code) WHERE status IN ('open','acknowledged');
CREATE INDEX IF NOT EXISTS idx_monitoring_incidents_owner_status
  ON monitoring_incidents(owner_id, status, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS monitoring_incident_events (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  incident_id TEXT NOT NULL REFERENCES monitoring_incidents(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(length(event_type) BETWEEN 1 AND 80),
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_monitoring_incident_events_owner_incident
  ON monitoring_incident_events(owner_id, incident_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS monitoring_incidents_identity_immutable
BEFORE UPDATE OF id, owner_id, issue_code, first_seen_at, created_at ON monitoring_incidents
WHEN NEW.id <> OLD.id OR NEW.owner_id <> OLD.owner_id OR NEW.issue_code <> OLD.issue_code
  OR NEW.first_seen_at <> OLD.first_seen_at OR NEW.created_at <> OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'monitoring incident identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS monitoring_incidents_status_transition
BEFORE UPDATE OF status ON monitoring_incidents
WHEN NOT (
  NEW.status = OLD.status OR
  (OLD.status = 'open' AND NEW.status IN ('acknowledged','resolved')) OR
  (OLD.status = 'acknowledged' AND NEW.status = 'resolved')
)
BEGIN
  SELECT RAISE(ABORT, 'invalid monitoring incident status transition');
END;

CREATE TRIGGER IF NOT EXISTS monitoring_incident_events_owner_insert
BEFORE INSERT ON monitoring_incident_events
WHEN NOT EXISTS (
  SELECT 1 FROM monitoring_incidents i WHERE i.id = NEW.incident_id AND i.owner_id = NEW.owner_id
)
BEGIN
  SELECT RAISE(ABORT, 'monitoring incident event owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS monitoring_incident_events_no_update
BEFORE UPDATE ON monitoring_incident_events
BEGIN
  SELECT RAISE(ABORT, 'monitoring incident events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS monitoring_incident_events_no_delete
BEFORE DELETE ON monitoring_incident_events
BEGIN
  SELECT RAISE(ABORT, 'monitoring incident events are append-only');
END;
