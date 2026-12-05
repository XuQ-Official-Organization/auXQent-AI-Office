PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS agent_profiles (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 1 AND 100),
  role TEXT NOT NULL CHECK(length(role) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK(length(description) <= 2000),
  agent_type TEXT NOT NULL DEFAULT 'ai' CHECK(agent_type IN ('ai','human','system')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','available','paused','archived')),
  provider_key TEXT,
  model_key TEXT,
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  operating_mode TEXT NOT NULL DEFAULT 'manual_only' CHECK(operating_mode IN ('manual_only','approval_required')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_agent_profiles_owner_status
  ON agent_profiles(owner_id, status, display_name);

CREATE TABLE IF NOT EXISTS agent_assignments (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agent_profiles(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'proposed' CHECK(status IN ('proposed','accepted','declined','cancelled','completed')),
  assigned_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '' CHECK(length(notes) <= 1000),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_assignments_one_open_per_task
  ON agent_assignments(owner_id, task_id)
  WHERE status IN ('proposed','accepted');
CREATE INDEX IF NOT EXISTS idx_agent_assignments_owner_agent
  ON agent_assignments(owner_id, agent_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS agent_events (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  agent_id TEXT NOT NULL REFERENCES agent_profiles(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  assignment_id TEXT REFERENCES agent_assignments(id) ON DELETE SET NULL,
  actor_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(length(event_type) BETWEEN 1 AND 80),
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_agent_events_owner_agent_time
  ON agent_events(owner_id, agent_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS agent_profiles_identity_immutable
BEFORE UPDATE OF id, owner_id ON agent_profiles
WHEN NEW.id <> OLD.id OR NEW.owner_id <> OLD.owner_id
BEGIN
  SELECT RAISE(ABORT, 'agent profile identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS agent_assignments_identity_immutable
BEFORE UPDATE OF id, owner_id, task_id, agent_id, assigned_by ON agent_assignments
WHEN NEW.id <> OLD.id OR NEW.owner_id <> OLD.owner_id OR NEW.task_id <> OLD.task_id
  OR NEW.agent_id <> OLD.agent_id OR NEW.assigned_by <> OLD.assigned_by
BEGIN
  SELECT RAISE(ABORT, 'agent assignment identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS agent_profiles_owner_insert
BEFORE INSERT ON agent_profiles
WHEN NEW.owner_id IS NULL OR length(NEW.owner_id) = 0
BEGIN
  SELECT RAISE(ABORT, 'agent owner required');
END;

CREATE TRIGGER IF NOT EXISTS agent_profiles_owner_update
BEFORE UPDATE OF owner_id ON agent_profiles
WHEN NEW.owner_id <> OLD.owner_id
BEGIN
  SELECT RAISE(ABORT, 'agent owner is immutable');
END;

CREATE TRIGGER IF NOT EXISTS agent_assignments_status_transition
BEFORE UPDATE OF status ON agent_assignments
WHEN NOT (
  NEW.status = OLD.status OR
  (OLD.status = 'proposed' AND NEW.status IN ('accepted','declined','cancelled')) OR
  (OLD.status = 'accepted' AND NEW.status IN ('completed','cancelled'))
)
BEGIN
  SELECT RAISE(ABORT, 'invalid agent assignment transition');
END;

CREATE TRIGGER IF NOT EXISTS agent_assignments_owner_insert
BEFORE INSERT ON agent_assignments
WHEN NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = NEW.task_id AND t.owner_id = NEW.owner_id)
  OR NOT EXISTS (SELECT 1 FROM agent_profiles a WHERE a.id = NEW.agent_id AND a.owner_id = NEW.owner_id AND a.status = 'available')
BEGIN
  SELECT RAISE(ABORT, 'agent assignment owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS agent_assignments_owner_update
BEFORE UPDATE OF owner_id, task_id, agent_id ON agent_assignments
WHEN NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = NEW.task_id AND t.owner_id = NEW.owner_id)
  OR NOT EXISTS (SELECT 1 FROM agent_profiles a WHERE a.id = NEW.agent_id AND a.owner_id = NEW.owner_id)
BEGIN
  SELECT RAISE(ABORT, 'agent assignment owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS tasks_assigned_agent_owner_update
BEFORE UPDATE OF assigned_agent_id, owner_id ON tasks
WHEN NEW.assigned_agent_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM agent_profiles a WHERE a.id = NEW.assigned_agent_id AND a.owner_id = NEW.owner_id
)
BEGIN
  SELECT RAISE(ABORT, 'task assigned agent owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS agent_assignments_set_task_agent_insert
AFTER INSERT ON agent_assignments
WHEN NEW.status IN ('proposed','accepted')
BEGIN
  UPDATE tasks SET assigned_agent_id = NEW.agent_id, updated_at = CURRENT_TIMESTAMP
  WHERE id = NEW.task_id AND owner_id = NEW.owner_id;
END;

CREATE TRIGGER IF NOT EXISTS agent_assignments_set_task_agent_update
AFTER UPDATE OF status ON agent_assignments
BEGIN
  UPDATE tasks SET assigned_agent_id = CASE
    WHEN NEW.status IN ('proposed','accepted') THEN NEW.agent_id
    WHEN assigned_agent_id = OLD.agent_id THEN NULL
    ELSE assigned_agent_id
  END, updated_at = CURRENT_TIMESTAMP
  WHERE id = NEW.task_id AND owner_id = NEW.owner_id;
END;

CREATE TRIGGER IF NOT EXISTS agent_events_owner_insert
BEFORE INSERT ON agent_events
WHEN NOT EXISTS (SELECT 1 FROM agent_profiles a WHERE a.id = NEW.agent_id AND a.owner_id = NEW.owner_id)
  OR (NEW.task_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = NEW.task_id AND t.owner_id = NEW.owner_id))
  OR (NEW.assignment_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM agent_assignments x WHERE x.id = NEW.assignment_id AND x.owner_id = NEW.owner_id))
BEGIN
  SELECT RAISE(ABORT, 'agent event owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS agent_events_no_update
BEFORE UPDATE ON agent_events
BEGIN
  SELECT RAISE(ABORT, 'agent events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS agent_events_no_delete
BEFORE DELETE ON agent_events
BEGIN
  SELECT RAISE(ABORT, 'agent events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS agent_profiles_prevent_archive_with_open_assignments
BEFORE UPDATE OF status ON agent_profiles
WHEN NEW.status = 'archived' AND EXISTS (
  SELECT 1 FROM agent_assignments x
  WHERE x.owner_id = OLD.owner_id AND x.agent_id = OLD.id AND x.status IN ('proposed','accepted')
)
BEGIN
  SELECT RAISE(ABORT, 'agent has open assignments');
END;

CREATE TRIGGER IF NOT EXISTS agent_assignment_event_on_insert
AFTER INSERT ON agent_assignments
BEGIN
  INSERT INTO agent_events (id, owner_id, agent_id, task_id, assignment_id, actor_id, event_type, details_json)
  VALUES (lower(hex(randomblob(16))), NEW.owner_id, NEW.agent_id, NEW.task_id, NEW.id, NEW.updated_by, 'agent.assignment.proposed', '{"status":"proposed"}');
END;

CREATE TRIGGER IF NOT EXISTS agent_assignment_event_on_update
AFTER UPDATE OF status ON agent_assignments
WHEN NEW.status <> OLD.status
BEGIN
  INSERT INTO agent_events (id, owner_id, agent_id, task_id, assignment_id, actor_id, event_type, details_json)
  VALUES (
    lower(hex(randomblob(16))), NEW.owner_id, NEW.agent_id, NEW.task_id, NEW.id, NEW.updated_by,
    'agent.assignment.status.changed',
    '{"from":"' || OLD.status || '","to":"' || NEW.status || '"}'
  );
END;

CREATE TRIGGER IF NOT EXISTS task_terminal_status_cancel_assignments
AFTER UPDATE OF status ON tasks
WHEN NEW.status IN ('completed','cancelled') AND NEW.status <> OLD.status
BEGIN
  UPDATE agent_assignments
  SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP, updated_by = 'system'
  WHERE owner_id = NEW.owner_id AND task_id = NEW.id AND status IN ('proposed','accepted');
END;
