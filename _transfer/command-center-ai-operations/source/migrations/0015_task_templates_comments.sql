PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS task_templates (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 120),
  description TEXT NOT NULL DEFAULT '' CHECK(length(description) <= 4000),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('low','normal','high','urgent')),
  due_offset_days INTEGER CHECK(due_offset_days IS NULL OR due_offset_days BETWEEN 0 AND 365),
  created_from_task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_task_templates_owner_time
  ON task_templates(owner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS task_comments (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL,
  body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 2000),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_task_comments_owner_task_time
  ON task_comments(owner_id, task_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS task_templates_identity_immutable
BEFORE UPDATE OF id, owner_id, created_from_task_id, created_at ON task_templates
WHEN NEW.id <> OLD.id OR NEW.owner_id <> OLD.owner_id
  OR (NEW.created_from_task_id IS NOT NULL
      AND COALESCE(NEW.created_from_task_id,'') <> COALESCE(OLD.created_from_task_id,''))
  OR NEW.created_at <> OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'task template identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS task_templates_owner_insert
BEFORE INSERT ON task_templates
WHEN NEW.created_from_task_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM tasks t WHERE t.id = NEW.created_from_task_id AND t.owner_id = NEW.owner_id
)
BEGIN
  SELECT RAISE(ABORT, 'task template source owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS task_comments_owner_insert
BEFORE INSERT ON task_comments
WHEN NOT EXISTS (
  SELECT 1 FROM tasks t WHERE t.id = NEW.task_id AND t.owner_id = NEW.owner_id
)
BEGIN
  SELECT RAISE(ABORT, 'task comment owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS task_comments_no_update
BEFORE UPDATE ON task_comments
BEGIN
  SELECT RAISE(ABORT, 'task comments are append-only');
END;

CREATE TRIGGER IF NOT EXISTS task_comments_no_delete
BEFORE DELETE ON task_comments
WHEN EXISTS (SELECT 1 FROM tasks t WHERE t.id = OLD.task_id)
BEGIN
  SELECT RAISE(ABORT, 'task comments are append-only');
END;
