-- Deduplication ledger for scheduled automation ticks.
-- It records pending runs only; no action executor is enabled by this migration.

CREATE TABLE automation_schedule_ticks (
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  scheduled_for TEXT NOT NULL,
  run_id TEXT NOT NULL UNIQUE REFERENCES automation_runs(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (automation_id, scheduled_for)
);

CREATE INDEX idx_automation_ticks_org_time
  ON automation_schedule_ticks(organization_id, scheduled_for DESC);
