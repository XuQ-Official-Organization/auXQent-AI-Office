PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS automation_workflows (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
  description TEXT NOT NULL DEFAULT '' CHECK(length(description) <= 2000),
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','ready','paused','archived')),
  current_version INTEGER NOT NULL DEFAULT 1 CHECK(current_version >= 1),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(owner_id, name)
);
CREATE INDEX IF NOT EXISTS idx_automation_workflows_owner_status ON automation_workflows(owner_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS automation_versions (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  workflow_id TEXT NOT NULL REFERENCES automation_workflows(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL CHECK(version_number >= 1),
  definition_json TEXT NOT NULL CHECK(json_valid(definition_json)),
  definition_hash TEXT NOT NULL CHECK(length(definition_hash) BETWEEN 1 AND 128),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(owner_id, workflow_id, version_number)
);
CREATE INDEX IF NOT EXISTS idx_automation_versions_owner_workflow ON automation_versions(owner_id, workflow_id, version_number DESC);

CREATE TABLE IF NOT EXISTS automation_triggers (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  workflow_id TEXT NOT NULL REFERENCES automation_workflows(id) ON DELETE CASCADE,
  trigger_type TEXT NOT NULL CHECK(trigger_type IN ('manual','schedule','event')),
  config_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(config_json)),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled = 0),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_automation_triggers_owner_workflow ON automation_triggers(owner_id, workflow_id, trigger_type);

CREATE TABLE IF NOT EXISTS automation_runs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  workflow_id TEXT NOT NULL REFERENCES automation_workflows(id) ON DELETE RESTRICT,
  version_id TEXT NOT NULL REFERENCES automation_versions(id) ON DELETE RESTRICT,
  version_number INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'planned' CHECK(status IN ('planned','cancelled')),
  execution_mode TEXT NOT NULL DEFAULT 'dry_run' CHECK(execution_mode = 'dry_run'),
  idempotency_key TEXT NOT NULL CHECK(length(idempotency_key) BETWEEN 1 AND 128),
  step_count INTEGER NOT NULL CHECK(step_count BETWEEN 1 AND 25),
  requires_approval INTEGER NOT NULL DEFAULT 0 CHECK(requires_approval IN (0,1)),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(owner_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_automation_runs_owner_workflow ON automation_runs(owner_id, workflow_id, created_at DESC);

CREATE TABLE IF NOT EXISTS automation_run_steps (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES automation_runs(id) ON DELETE CASCADE,
  step_number INTEGER NOT NULL CHECK(step_number BETWEEN 1 AND 25),
  action_type TEXT NOT NULL CHECK(length(action_type) BETWEEN 1 AND 80),
  risk_level TEXT NOT NULL CHECK(risk_level IN ('read','internal_write','provider_write','external_execution','paid_ai')),
  timeout_ms INTEGER NOT NULL CHECK(timeout_ms BETWEEN 100 AND 120000),
  retry_limit INTEGER NOT NULL CHECK(retry_limit BETWEEN 0 AND 3),
  condition_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(condition_json)),
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  status TEXT NOT NULL DEFAULT 'planned' CHECK(status IN ('planned','blocked','cancelled')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(owner_id, run_id, step_number)
);
CREATE INDEX IF NOT EXISTS idx_automation_run_steps_owner_run ON automation_run_steps(owner_id, run_id, step_number);

CREATE TABLE IF NOT EXISTS automation_events (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  workflow_id TEXT NOT NULL REFERENCES automation_workflows(id) ON DELETE CASCADE,
  run_id TEXT REFERENCES automation_runs(id) ON DELETE SET NULL,
  actor_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(length(event_type) BETWEEN 1 AND 80),
  details_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(details_json)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_automation_events_owner_workflow ON automation_events(owner_id, workflow_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS automation_workflows_identity_immutable
BEFORE UPDATE OF id, owner_id, created_by ON automation_workflows
WHEN NEW.id <> OLD.id OR NEW.owner_id <> OLD.owner_id OR NEW.created_by <> OLD.created_by
BEGIN
  SELECT RAISE(ABORT, 'automation workflow identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS automation_workflows_status_transition
BEFORE UPDATE OF status ON automation_workflows
WHEN NOT (
  NEW.status = OLD.status OR
  (OLD.status = 'draft' AND NEW.status IN ('ready','paused','archived')) OR
  (OLD.status = 'ready' AND NEW.status IN ('paused','archived')) OR
  (OLD.status = 'paused' AND NEW.status IN ('ready','archived'))
)
BEGIN
  SELECT RAISE(ABORT, 'invalid automation workflow transition');
END;

CREATE TRIGGER IF NOT EXISTS automation_versions_owner_insert
BEFORE INSERT ON automation_versions
WHEN NOT EXISTS (SELECT 1 FROM automation_workflows w WHERE w.id = NEW.workflow_id AND w.owner_id = NEW.owner_id)
BEGIN
  SELECT RAISE(ABORT, 'automation version owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS automation_versions_no_update
BEFORE UPDATE ON automation_versions
BEGIN
  SELECT RAISE(ABORT, 'automation versions are immutable');
END;

CREATE TRIGGER IF NOT EXISTS automation_versions_no_delete
BEFORE DELETE ON automation_versions
WHEN EXISTS (SELECT 1 FROM automation_workflows w WHERE w.id = OLD.workflow_id)
BEGIN
  SELECT RAISE(ABORT, 'automation versions are immutable');
END;

CREATE TRIGGER IF NOT EXISTS automation_triggers_owner_insert
BEFORE INSERT ON automation_triggers
WHEN NOT EXISTS (SELECT 1 FROM automation_workflows w WHERE w.id = NEW.workflow_id AND w.owner_id = NEW.owner_id)
  OR NEW.enabled <> 0
BEGIN
  SELECT RAISE(ABORT, 'automation triggers must remain disabled');
END;

CREATE TRIGGER IF NOT EXISTS automation_triggers_enabled_guard
BEFORE UPDATE OF enabled ON automation_triggers
WHEN NEW.enabled <> 0
BEGIN
  SELECT RAISE(ABORT, 'automation trigger execution is disabled');
END;

CREATE TRIGGER IF NOT EXISTS automation_runs_owner_insert
BEFORE INSERT ON automation_runs
WHEN NOT EXISTS (
  SELECT 1 FROM automation_workflows w JOIN automation_versions v
    ON v.workflow_id = w.id AND v.owner_id = w.owner_id
  WHERE w.id = NEW.workflow_id AND w.owner_id = NEW.owner_id AND w.status = 'ready'
    AND v.id = NEW.version_id AND v.version_number = NEW.version_number
)
BEGIN
  SELECT RAISE(ABORT, 'automation run owner or version mismatch');
END;

CREATE TRIGGER IF NOT EXISTS automation_runs_identity_immutable
BEFORE UPDATE OF id, owner_id, workflow_id, version_id, version_number, execution_mode, idempotency_key, step_count, requires_approval, created_by ON automation_runs
WHEN NEW.id <> OLD.id OR NEW.owner_id <> OLD.owner_id OR NEW.workflow_id <> OLD.workflow_id
  OR NEW.version_id <> OLD.version_id OR NEW.version_number <> OLD.version_number
  OR NEW.execution_mode <> 'dry_run' OR NEW.idempotency_key <> OLD.idempotency_key
  OR NEW.step_count <> OLD.step_count OR NEW.requires_approval <> OLD.requires_approval
  OR NEW.created_by <> OLD.created_by
BEGIN
  SELECT RAISE(ABORT, 'automation run identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS automation_runs_status_transition
BEFORE UPDATE OF status ON automation_runs
WHEN NOT (NEW.status = OLD.status OR (OLD.status = 'planned' AND NEW.status = 'cancelled'))
BEGIN
  SELECT RAISE(ABORT, 'invalid automation run transition');
END;

CREATE TRIGGER IF NOT EXISTS automation_run_steps_owner_insert
BEFORE INSERT ON automation_run_steps
WHEN NOT EXISTS (SELECT 1 FROM automation_runs r WHERE r.id = NEW.run_id AND r.owner_id = NEW.owner_id AND r.status = 'planned')
BEGIN
  SELECT RAISE(ABORT, 'automation run step owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS automation_run_steps_no_update
BEFORE UPDATE ON automation_run_steps
BEGIN
  SELECT RAISE(ABORT, 'automation run plans are immutable');
END;

CREATE TRIGGER IF NOT EXISTS automation_run_steps_no_delete
BEFORE DELETE ON automation_run_steps
WHEN EXISTS (SELECT 1 FROM automation_runs r WHERE r.id = OLD.run_id)
BEGIN
  SELECT RAISE(ABORT, 'automation run plans are immutable');
END;

CREATE TRIGGER IF NOT EXISTS automation_events_owner_insert
BEFORE INSERT ON automation_events
WHEN NOT EXISTS (SELECT 1 FROM automation_workflows w WHERE w.id = NEW.workflow_id AND w.owner_id = NEW.owner_id)
  OR (NEW.run_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM automation_runs r WHERE r.id = NEW.run_id AND r.owner_id = NEW.owner_id AND r.workflow_id = NEW.workflow_id))
BEGIN
  SELECT RAISE(ABORT, 'automation event owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS automation_events_no_update
BEFORE UPDATE ON automation_events
BEGIN
  SELECT RAISE(ABORT, 'automation events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS automation_events_no_delete
BEFORE DELETE ON automation_events
WHEN EXISTS (SELECT 1 FROM automation_workflows w WHERE w.id = OLD.workflow_id)
BEGIN
  SELECT RAISE(ABORT, 'automation events are append-only');
END;
