-- Typed, allow-listed task actions. Manual tasks remain non-executable.
ALTER TABLE tasks ADD COLUMN action_type TEXT NOT NULL DEFAULT 'manual'
  CHECK (action_type IN ('manual','artifact.create_text'));
ALTER TABLE tasks ADD COLUMN action_payload_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE tasks ADD COLUMN action_schema_version INTEGER NOT NULL DEFAULT 1
  CHECK (action_schema_version = 1);

ALTER TABLE task_artifacts ADD COLUMN execution_key TEXT;
CREATE UNIQUE INDEX idx_task_artifacts_execution_key
  ON task_artifacts(organization_id, execution_key)
  WHERE execution_key IS NOT NULL;

CREATE INDEX idx_tasks_executable_queue
  ON tasks(organization_id, action_type, status, priority DESC, created_at);
