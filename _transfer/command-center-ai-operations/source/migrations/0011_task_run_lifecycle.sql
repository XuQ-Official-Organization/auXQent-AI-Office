PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS task_run_events (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES task_runs(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(length(event_type) BETWEEN 1 AND 80),
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_task_run_events_owner_run_time
  ON task_run_events(owner_id, run_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS task_runs_identity_immutable
BEFORE UPDATE OF id, owner_id, task_id, execution_mode, idempotency_key ON task_runs
WHEN NEW.id <> OLD.id OR NEW.owner_id <> OLD.owner_id OR NEW.task_id <> OLD.task_id
  OR NEW.execution_mode <> OLD.execution_mode
  OR COALESCE(NEW.idempotency_key, '') <> COALESCE(OLD.idempotency_key, '')
BEGIN
  SELECT RAISE(ABORT, 'task run identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS task_runs_status_transition
BEFORE UPDATE OF status ON task_runs
WHEN NOT (
  NEW.status = OLD.status OR
  (OLD.status = 'queued' AND NEW.status IN ('running','cancelled')) OR
  (OLD.status = 'running' AND NEW.status IN ('succeeded','failed','cancelled'))
)
BEGIN
  SELECT RAISE(ABORT, 'invalid task run status transition');
END;

CREATE TRIGGER IF NOT EXISTS task_run_events_owner_insert
BEFORE INSERT ON task_run_events
WHEN NOT EXISTS (
  SELECT 1 FROM task_runs r
  WHERE r.id = NEW.run_id AND r.task_id = NEW.task_id AND r.owner_id = NEW.owner_id
) OR NOT EXISTS (
  SELECT 1 FROM tasks t WHERE t.id = NEW.task_id AND t.owner_id = NEW.owner_id
)
BEGIN
  SELECT RAISE(ABORT, 'task run event owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS task_run_events_no_update
BEFORE UPDATE ON task_run_events
BEGIN
  SELECT RAISE(ABORT, 'task run events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS task_run_events_no_delete
BEFORE DELETE ON task_run_events
BEGIN
  SELECT RAISE(ABORT, 'task run events are append-only');
END;
