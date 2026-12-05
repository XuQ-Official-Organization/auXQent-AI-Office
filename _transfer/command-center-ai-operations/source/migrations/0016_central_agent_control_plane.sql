PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS central_agent_profiles (
  owner_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL DEFAULT 'Central Agent' CHECK(length(display_name) BETWEEN 1 AND 100),
  operating_mode TEXT NOT NULL DEFAULT 'manual_only' CHECK(operating_mode = 'manual_only'),
  system_boundaries_json TEXT NOT NULL DEFAULT '{"may_create_tasks":true,"may_read_owner_context":true,"may_assign_agents":false,"may_execute_agents":false,"may_execute_automations":false,"may_call_external_mcp":false,"may_use_paid_ai":false}' CHECK (
    json_valid(system_boundaries_json)
    AND json_extract(system_boundaries_json, '$.may_create_tasks') = 1
    AND json_extract(system_boundaries_json, '$.may_read_owner_context') = 1
    AND json_extract(system_boundaries_json, '$.may_assign_agents') = 0
    AND json_extract(system_boundaries_json, '$.may_execute_agents') = 0
    AND json_extract(system_boundaries_json, '$.may_execute_automations') = 0
    AND json_extract(system_boundaries_json, '$.may_call_external_mcp') = 0
    AND json_extract(system_boundaries_json, '$.may_use_paid_ai') = 0
  ),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS central_agent_intakes (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  submitted_by TEXT NOT NULL,
  request_text TEXT NOT NULL CHECK(length(request_text) BETWEEN 1 AND 4000),
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  idempotency_key TEXT NOT NULL CHECK(length(idempotency_key) BETWEEN 1 AND 128),
  status TEXT NOT NULL DEFAULT 'accepted' CHECK(status IN ('accepted','dismissed')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(owner_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_central_agent_intakes_owner_created
  ON central_agent_intakes(owner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS central_agent_events (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  intake_id TEXT REFERENCES central_agent_intakes(id) ON DELETE SET NULL,
  actor_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(length(event_type) BETWEEN 1 AND 80),
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_central_agent_events_owner_time
  ON central_agent_events(owner_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS central_agent_profile_mode_guard
BEFORE INSERT ON central_agent_profiles
WHEN NEW.operating_mode <> 'manual_only'
BEGIN
  SELECT RAISE(ABORT, 'central agent execution is disabled');
END;

CREATE TRIGGER IF NOT EXISTS central_agent_profile_update_guard
BEFORE UPDATE OF operating_mode, system_boundaries_json ON central_agent_profiles
WHEN NEW.operating_mode <> 'manual_only'
  OR NEW.system_boundaries_json <> OLD.system_boundaries_json
BEGIN
  SELECT RAISE(ABORT, 'central agent execution boundaries are immutable');
END;

CREATE TRIGGER IF NOT EXISTS central_agent_intakes_owner_insert
BEFORE INSERT ON central_agent_intakes
WHEN NEW.owner_id IS NULL OR length(NEW.owner_id) = 0
  OR (NEW.task_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM tasks t WHERE t.id = NEW.task_id AND t.owner_id = NEW.owner_id
  ))
BEGIN
  SELECT RAISE(ABORT, 'central agent intake owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS central_agent_events_owner_insert
BEFORE INSERT ON central_agent_events
WHEN NEW.intake_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM central_agent_intakes i WHERE i.id = NEW.intake_id AND i.owner_id = NEW.owner_id
)
BEGIN
  SELECT RAISE(ABORT, 'central agent event owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS central_agent_events_no_update
BEFORE UPDATE ON central_agent_events
BEGIN
  SELECT RAISE(ABORT, 'central agent events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS central_agent_events_no_delete
BEFORE DELETE ON central_agent_events
WHEN EXISTS (SELECT 1 FROM central_agent_intakes i WHERE i.id = OLD.intake_id)
BEGIN
  SELECT RAISE(ABORT, 'central agent events are append-only');
END;
