PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  workspace_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 120),
  description TEXT NOT NULL DEFAULT '' CHECK(length(description) <= 4000),
  status TEXT NOT NULL DEFAULT 'inbox' CHECK(status IN ('inbox','ready','in_progress','blocked','completed','cancelled')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('low','normal','high','urgent')),
  assigned_agent_id TEXT,
  due_at TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_tasks_owner_status_priority
  ON tasks(owner_id, status, priority, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_tasks_owner_workspace
  ON tasks(owner_id, workspace_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_tasks_owner_due
  ON tasks(owner_id, due_at) WHERE due_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS task_dependencies (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  depends_on_task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK(task_id <> depends_on_task_id),
  UNIQUE(owner_id, task_id, depends_on_task_id)
);
CREATE INDEX IF NOT EXISTS idx_task_dependencies_task ON task_dependencies(owner_id, task_id);
CREATE INDEX IF NOT EXISTS idx_task_dependencies_blocker ON task_dependencies(owner_id, depends_on_task_id);

CREATE TABLE IF NOT EXISTS task_events (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(length(event_type) BETWEEN 1 AND 80),
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_task_events_owner_task_time
  ON task_events(owner_id, task_id, created_at DESC);

CREATE TABLE IF NOT EXISTS task_runs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  execution_mode TEXT NOT NULL CHECK(execution_mode IN ('manual','agent','automation')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','succeeded','failed','cancelled')),
  idempotency_key TEXT,
  started_at TEXT,
  finished_at TEXT,
  result_summary TEXT NOT NULL DEFAULT '',
  error_code TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(owner_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_task_runs_owner_task_time
  ON task_runs(owner_id, task_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS tasks_workspace_owner_insert
BEFORE INSERT ON tasks
WHEN NEW.workspace_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM projects p WHERE p.id = NEW.workspace_id AND p.owner_id = NEW.owner_id
)
BEGIN
  SELECT RAISE(ABORT, 'task workspace owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS tasks_workspace_owner_update
BEFORE UPDATE OF workspace_id, owner_id ON tasks
WHEN NEW.workspace_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM projects p WHERE p.id = NEW.workspace_id AND p.owner_id = NEW.owner_id
)
BEGIN
  SELECT RAISE(ABORT, 'task workspace owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS task_dependencies_owner_insert
BEFORE INSERT ON task_dependencies
WHEN NOT EXISTS (
  SELECT 1 FROM tasks t WHERE t.id = NEW.task_id AND t.owner_id = NEW.owner_id
) OR NOT EXISTS (
  SELECT 1 FROM tasks t WHERE t.id = NEW.depends_on_task_id AND t.owner_id = NEW.owner_id
)
BEGIN
  SELECT RAISE(ABORT, 'task dependency owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS task_dependencies_owner_update
BEFORE UPDATE OF owner_id, task_id, depends_on_task_id ON task_dependencies
WHEN NOT EXISTS (
  SELECT 1 FROM tasks t WHERE t.id = NEW.task_id AND t.owner_id = NEW.owner_id
) OR NOT EXISTS (
  SELECT 1 FROM tasks t WHERE t.id = NEW.depends_on_task_id AND t.owner_id = NEW.owner_id
)
BEGIN
  SELECT RAISE(ABORT, 'task dependency owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS task_events_owner_insert
BEFORE INSERT ON task_events
WHEN NOT EXISTS (
  SELECT 1 FROM tasks t WHERE t.id = NEW.task_id AND t.owner_id = NEW.owner_id
)
BEGIN
  SELECT RAISE(ABORT, 'task event owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS task_events_no_update
BEFORE UPDATE ON task_events
BEGIN
  SELECT RAISE(ABORT, 'task events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS task_events_no_delete
BEFORE DELETE ON task_events
BEGIN
  SELECT RAISE(ABORT, 'task events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS task_runs_owner_insert
BEFORE INSERT ON task_runs
WHEN NOT EXISTS (
  SELECT 1 FROM tasks t WHERE t.id = NEW.task_id AND t.owner_id = NEW.owner_id
)
BEGIN
  SELECT RAISE(ABORT, 'task run owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS task_runs_owner_update
BEFORE UPDATE OF owner_id, task_id ON task_runs
WHEN NOT EXISTS (
  SELECT 1 FROM tasks t WHERE t.id = NEW.task_id AND t.owner_id = NEW.owner_id
)
BEGIN
  SELECT RAISE(ABORT, 'task run owner mismatch');
END;
