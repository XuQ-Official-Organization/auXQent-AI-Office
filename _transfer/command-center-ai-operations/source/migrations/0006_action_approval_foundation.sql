PRAGMA foreign_keys = ON;

-- Explicit owner approvals for future provider and internal operations.
-- Approval records are scoped to one exact actor/action/target and are consumed once.
CREATE TABLE IF NOT EXISTS action_approvals (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  requester_id TEXT NOT NULL,
  approver_id TEXT,
  action TEXT NOT NULL CHECK(length(action) BETWEEN 1 AND 120),
  target_type TEXT NOT NULL CHECK(length(target_type) BETWEEN 1 AND 100),
  target_id TEXT NOT NULL CHECK(length(target_id) BETWEEN 1 AND 240),
  provider_key TEXT,
  risk_level TEXT NOT NULL CHECK(risk_level IN ('reversible', 'sensitive', 'production', 'destructive', 'external_execution', 'paid_ai')),
  environment TEXT NOT NULL CHECK(environment IN ('production', 'staging', 'development', 'other')),
  justification TEXT NOT NULL DEFAULT '' CHECK(length(justification) <= 500),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'rejected', 'cancelled', 'consumed', 'expired')),
  requested_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  decided_at TEXT,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  consumed_by TEXT,
  decision_reason TEXT,
  CHECK((status IN ('approved', 'consumed') AND approver_id IS NOT NULL AND decided_at IS NOT NULL) OR status NOT IN ('approved', 'consumed')),
  CHECK((status = 'consumed' AND consumed_at IS NOT NULL AND consumed_by IS NOT NULL) OR status <> 'consumed')
);

CREATE INDEX IF NOT EXISTS idx_action_approvals_owner_status
  ON action_approvals(owner_id, status, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_action_approvals_owner_target
  ON action_approvals(owner_id, target_type, target_id, status);

CREATE TABLE IF NOT EXISTS action_approval_events (
  id TEXT PRIMARY KEY,
  approval_id TEXT NOT NULL REFERENCES action_approvals(id) ON DELETE RESTRICT,
  owner_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(event_type IN ('requested', 'approved', 'rejected', 'cancelled', 'consumed', 'expired')),
  details_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(details_json)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_action_approval_events_owner_created
  ON action_approval_events(owner_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS action_approvals_immutable_fields
BEFORE UPDATE OF owner_id, requester_id, action, target_type, target_id, provider_key, risk_level, environment, justification, requested_at ON action_approvals
BEGIN
  SELECT RAISE(ABORT, 'approval request identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS action_approvals_valid_transition
BEFORE UPDATE OF status ON action_approvals
WHEN NOT (
  (OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected', 'cancelled', 'expired'))
  OR
  (OLD.status = 'approved' AND NEW.status IN ('consumed', 'cancelled', 'expired'))
)
BEGIN
  SELECT RAISE(ABORT, 'invalid approval state transition');
END;

CREATE TRIGGER IF NOT EXISTS action_approvals_event_insert
AFTER INSERT ON action_approvals
BEGIN
  INSERT INTO action_approval_events (id, approval_id, owner_id, actor_id, event_type, details_json)
  VALUES (lower(hex(randomblob(16))), NEW.id, NEW.owner_id, NEW.requester_id, 'requested',
    json_object('action', NEW.action, 'target_type', NEW.target_type, 'target_id', NEW.target_id, 'risk_level', NEW.risk_level, 'environment', NEW.environment));
END;

CREATE TRIGGER IF NOT EXISTS action_approvals_event_update
AFTER UPDATE OF status ON action_approvals
WHEN OLD.status <> NEW.status
BEGIN
  INSERT INTO action_approval_events (id, approval_id, owner_id, actor_id, event_type, details_json)
  VALUES (lower(hex(randomblob(16))), NEW.id, NEW.owner_id,
    COALESCE(NEW.consumed_by, NEW.approver_id, NEW.requester_id), NEW.status,
    json_object('action', NEW.action, 'target_type', NEW.target_type, 'target_id', NEW.target_id, 'risk_level', NEW.risk_level, 'environment', NEW.environment, 'decision_reason', NEW.decision_reason));
END;

CREATE TRIGGER IF NOT EXISTS action_approval_events_no_update
BEFORE UPDATE ON action_approval_events
BEGIN
  SELECT RAISE(ABORT, 'approval events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS action_approval_events_no_delete
BEFORE DELETE ON action_approval_events
BEGIN
  SELECT RAISE(ABORT, 'approval events are append-only');
END;
