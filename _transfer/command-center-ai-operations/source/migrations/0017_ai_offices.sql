PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS ai_offices (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
  slug TEXT NOT NULL CHECK(length(slug) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK(length(description) <= 2000),
  responsibilities TEXT NOT NULL DEFAULT '' CHECK(length(responsibilities) <= 4000),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','paused','archived')),
  operating_mode TEXT NOT NULL DEFAULT 'manual_only' CHECK(operating_mode = 'manual_only'),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(owner_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_ai_offices_owner_status ON ai_offices(owner_id, status, name);

CREATE TABLE IF NOT EXISTS ai_office_memberships (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  office_id TEXT NOT NULL REFERENCES ai_offices(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agent_profiles(id) ON DELETE CASCADE,
  membership_role TEXT NOT NULL DEFAULT 'member' CHECK(membership_role IN ('lead','member','specialist')),
  status TEXT NOT NULL DEFAULT 'invited' CHECK(status IN ('invited','active','removed')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(owner_id, office_id, agent_id)
);
CREATE INDEX IF NOT EXISTS idx_ai_office_memberships_owner_office ON ai_office_memberships(owner_id, office_id, status);

CREATE TABLE IF NOT EXISTS ai_office_resources (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  office_id TEXT NOT NULL REFERENCES ai_offices(id) ON DELETE CASCADE,
  resource_type TEXT NOT NULL CHECK(resource_type IN ('task','knowledge','orchestration_plan')),
  resource_id TEXT NOT NULL,
  added_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(owner_id, office_id, resource_type, resource_id)
);
CREATE INDEX IF NOT EXISTS idx_ai_office_resources_owner_office ON ai_office_resources(owner_id, office_id, resource_type);

CREATE TABLE IF NOT EXISTS ai_office_handoffs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  source_office_id TEXT NOT NULL REFERENCES ai_offices(id) ON DELETE CASCADE,
  target_office_id TEXT NOT NULL REFERENCES ai_offices(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  requested_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'proposed' CHECK(status IN ('proposed','accepted','declined','cancelled','completed')),
  notes TEXT NOT NULL DEFAULT '' CHECK(length(notes) <= 2000),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK(source_office_id <> target_office_id)
);
CREATE INDEX IF NOT EXISTS idx_ai_office_handoffs_owner_status ON ai_office_handoffs(owner_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS ai_office_events (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  office_id TEXT NOT NULL REFERENCES ai_offices(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(length(event_type) BETWEEN 1 AND 80),
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_ai_office_events_owner_office ON ai_office_events(owner_id, office_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS ai_offices_identity_immutable
BEFORE UPDATE OF id, owner_id, created_by, operating_mode ON ai_offices
WHEN NEW.id <> OLD.id OR NEW.owner_id <> OLD.owner_id OR NEW.created_by <> OLD.created_by OR NEW.operating_mode <> 'manual_only'
BEGIN
  SELECT RAISE(ABORT, 'AI Office identity and execution mode are immutable');
END;

CREATE TRIGGER IF NOT EXISTS ai_office_memberships_owner_insert
BEFORE INSERT ON ai_office_memberships
WHEN NOT EXISTS (SELECT 1 FROM ai_offices o WHERE o.id = NEW.office_id AND o.owner_id = NEW.owner_id AND o.status <> 'archived')
  OR NOT EXISTS (SELECT 1 FROM agent_profiles a WHERE a.id = NEW.agent_id AND a.owner_id = NEW.owner_id)
BEGIN
  SELECT RAISE(ABORT, 'AI Office membership owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS ai_office_memberships_status_transition
BEFORE UPDATE OF status ON ai_office_memberships
WHEN NOT (
  NEW.status = OLD.status OR
  (OLD.status = 'invited' AND NEW.status IN ('active','removed')) OR
  (OLD.status = 'active' AND NEW.status = 'removed') OR
  (OLD.status = 'removed' AND NEW.status = 'invited')
)
BEGIN
  SELECT RAISE(ABORT, 'invalid AI Office membership transition');
END;

CREATE TRIGGER IF NOT EXISTS ai_office_resources_owner_insert
BEFORE INSERT ON ai_office_resources
WHEN NOT EXISTS (SELECT 1 FROM ai_offices o WHERE o.id = NEW.office_id AND o.owner_id = NEW.owner_id AND o.status <> 'archived')
  OR (NEW.resource_type = 'task' AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = NEW.resource_id AND t.owner_id = NEW.owner_id))
  OR (NEW.resource_type = 'knowledge' AND NOT EXISTS (SELECT 1 FROM knowledge_documents k WHERE k.id = NEW.resource_id AND k.owner_id = NEW.owner_id))
  OR (NEW.resource_type = 'orchestration_plan' AND NOT EXISTS (SELECT 1 FROM orchestration_plans p WHERE p.id = NEW.resource_id AND p.owner_id = NEW.owner_id))
BEGIN
  SELECT RAISE(ABORT, 'AI Office resource owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS ai_office_handoffs_owner_insert
BEFORE INSERT ON ai_office_handoffs
WHEN NOT EXISTS (SELECT 1 FROM ai_offices o WHERE o.id = NEW.source_office_id AND o.owner_id = NEW.owner_id AND o.status = 'active')
  OR NOT EXISTS (SELECT 1 FROM ai_offices o WHERE o.id = NEW.target_office_id AND o.owner_id = NEW.owner_id AND o.status = 'active')
  OR NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = NEW.task_id AND t.owner_id = NEW.owner_id AND t.status NOT IN ('completed','cancelled'))
BEGIN
  SELECT RAISE(ABORT, 'AI Office handoff owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS ai_office_handoffs_status_transition
BEFORE UPDATE OF status ON ai_office_handoffs
WHEN NOT (
  NEW.status = OLD.status OR
  (OLD.status = 'proposed' AND NEW.status IN ('accepted','declined','cancelled')) OR
  (OLD.status = 'accepted' AND NEW.status IN ('completed','cancelled'))
)
BEGIN
  SELECT RAISE(ABORT, 'invalid AI Office handoff transition');
END;

CREATE TRIGGER IF NOT EXISTS ai_office_events_owner_insert
BEFORE INSERT ON ai_office_events
WHEN NOT EXISTS (SELECT 1 FROM ai_offices o WHERE o.id = NEW.office_id AND o.owner_id = NEW.owner_id)
BEGIN
  SELECT RAISE(ABORT, 'AI Office event owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS ai_office_events_no_update
BEFORE UPDATE ON ai_office_events
BEGIN
  SELECT RAISE(ABORT, 'AI Office events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS ai_office_events_no_delete
BEFORE DELETE ON ai_office_events
WHEN EXISTS (SELECT 1 FROM ai_offices o WHERE o.id = OLD.office_id)
BEGIN
  SELECT RAISE(ABORT, 'AI Office events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS ai_office_handoff_event_insert
AFTER INSERT ON ai_office_handoffs
BEGIN
  INSERT INTO ai_office_events (id, owner_id, office_id, actor_id, event_type, details_json)
  VALUES (lower(hex(randomblob(16))), NEW.owner_id, NEW.source_office_id, NEW.requested_by, 'ai_office.handoff.proposed',
    json_object('handoff_id', NEW.id, 'task_id', NEW.task_id, 'target_office_id', NEW.target_office_id));
  INSERT INTO ai_office_events (id, owner_id, office_id, actor_id, event_type, details_json)
  VALUES (lower(hex(randomblob(16))), NEW.owner_id, NEW.target_office_id, NEW.requested_by, 'ai_office.handoff.received',
    json_object('handoff_id', NEW.id, 'task_id', NEW.task_id, 'source_office_id', NEW.source_office_id));
END;

CREATE TRIGGER IF NOT EXISTS ai_office_handoff_event_update
AFTER UPDATE OF status ON ai_office_handoffs
WHEN NEW.status <> OLD.status
BEGIN
  INSERT INTO ai_office_events (id, owner_id, office_id, actor_id, event_type, details_json)
  VALUES (lower(hex(randomblob(16))), NEW.owner_id, NEW.source_office_id, NEW.updated_by, 'ai_office.handoff.status.changed',
    json_object('handoff_id', NEW.id, 'from', OLD.status, 'to', NEW.status));
  INSERT INTO ai_office_events (id, owner_id, office_id, actor_id, event_type, details_json)
  VALUES (lower(hex(randomblob(16))), NEW.owner_id, NEW.target_office_id, NEW.requested_by, 'ai_office.handoff.status.changed',
    json_object('handoff_id', NEW.id, 'from', OLD.status, 'to', NEW.status));
END;
