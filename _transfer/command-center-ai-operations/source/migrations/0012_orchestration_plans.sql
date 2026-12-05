PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS orchestration_plans (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 120),
  description TEXT NOT NULL DEFAULT '' CHECK(length(description) <= 2000),
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','ready','completed','cancelled')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_orchestration_plans_owner_status
  ON orchestration_plans(owner_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS orchestration_plan_steps (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  plan_id TEXT NOT NULL REFERENCES orchestration_plans(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  position INTEGER NOT NULL CHECK(position >= 0),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(owner_id, plan_id, task_id),
  UNIQUE(owner_id, plan_id, position)
);
CREATE INDEX IF NOT EXISTS idx_orchestration_steps_owner_plan
  ON orchestration_plan_steps(owner_id, plan_id, position);

CREATE TABLE IF NOT EXISTS orchestration_events (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  plan_id TEXT NOT NULL REFERENCES orchestration_plans(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(length(event_type) BETWEEN 1 AND 80),
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_orchestration_events_owner_plan
  ON orchestration_events(owner_id, plan_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS orchestration_plans_identity_immutable
BEFORE UPDATE OF id, owner_id, created_by ON orchestration_plans
WHEN NEW.id <> OLD.id OR NEW.owner_id <> OLD.owner_id OR NEW.created_by <> OLD.created_by
BEGIN
  SELECT RAISE(ABORT, 'orchestration plan identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS orchestration_steps_owner_insert
BEFORE INSERT ON orchestration_plan_steps
WHEN NOT EXISTS (
  SELECT 1 FROM orchestration_plans p WHERE p.id = NEW.plan_id AND p.owner_id = NEW.owner_id AND p.status = 'draft'
) OR NOT EXISTS (
  SELECT 1 FROM tasks t WHERE t.id = NEW.task_id AND t.owner_id = NEW.owner_id
)
BEGIN
  SELECT RAISE(ABORT, 'orchestration step owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS orchestration_steps_identity_immutable
BEFORE UPDATE ON orchestration_plan_steps
BEGIN
  SELECT RAISE(ABORT, 'orchestration plan steps are immutable');
END;

CREATE TRIGGER IF NOT EXISTS orchestration_events_owner_insert
BEFORE INSERT ON orchestration_events
WHEN NOT EXISTS (
  SELECT 1 FROM orchestration_plans p WHERE p.id = NEW.plan_id AND p.owner_id = NEW.owner_id
)
BEGIN
  SELECT RAISE(ABORT, 'orchestration event owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS orchestration_events_no_update
BEFORE UPDATE ON orchestration_events
BEGIN
  SELECT RAISE(ABORT, 'orchestration events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS orchestration_events_no_delete
BEFORE DELETE ON orchestration_events
BEGIN
  SELECT RAISE(ABORT, 'orchestration events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS orchestration_plan_status_transition
BEFORE UPDATE OF status ON orchestration_plans
WHEN NOT (
  NEW.status = OLD.status OR
  (OLD.status = 'draft' AND NEW.status IN ('ready','cancelled')) OR
  (OLD.status = 'ready' AND NEW.status IN ('completed','cancelled'))
)
BEGIN
  SELECT RAISE(ABORT, 'invalid orchestration plan status transition');
END;
