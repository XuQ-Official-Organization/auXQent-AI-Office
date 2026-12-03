-- Durable lease and attempt lifecycle for scheduled automation runs.
-- This supports safe worker claiming only; it does not enable action execution.

ALTER TABLE automation_runs ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0
  CHECK (attempt_count >= 0);
ALTER TABLE automation_runs ADD COLUMN max_attempts INTEGER NOT NULL DEFAULT 3
  CHECK (max_attempts BETWEEN 1 AND 10);
ALTER TABLE automation_runs ADD COLUMN available_at TEXT;
ALTER TABLE automation_runs ADD COLUMN lease_owner TEXT;
ALTER TABLE automation_runs ADD COLUMN lease_token TEXT;
ALTER TABLE automation_runs ADD COLUMN lease_expires_at TEXT;
ALTER TABLE automation_runs ADD COLUMN heartbeat_at TEXT;

CREATE INDEX idx_automation_runs_claim
  ON automation_runs(status, available_at, created_at);
CREATE INDEX idx_automation_runs_lease
  ON automation_runs(organization_id, status, lease_expires_at);

CREATE TABLE automation_run_attempts (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES automation_runs(id) ON DELETE CASCADE,
  attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1),
  worker_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running','succeeded','failed','abandoned')),
  started_at TEXT NOT NULL,
  heartbeat_at TEXT,
  finished_at TEXT,
  error_code TEXT,
  error_message TEXT,
  UNIQUE(run_id, attempt_number)
);
CREATE INDEX idx_automation_attempts_org_run
  ON automation_run_attempts(organization_id, run_id, attempt_number DESC);
