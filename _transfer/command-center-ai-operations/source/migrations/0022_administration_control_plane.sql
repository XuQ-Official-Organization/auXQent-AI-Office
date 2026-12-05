PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS admin_account_profiles (
  owner_id TEXT PRIMARY KEY,
  organization_display_name TEXT NOT NULL DEFAULT 'XûQ' CHECK(length(organization_display_name) BETWEEN 1 AND 120),
  contact_label TEXT NOT NULL DEFAULT '' CHECK(length(contact_label) <= 120),
  timezone TEXT NOT NULL DEFAULT 'UTC' CHECK(length(timezone) BETWEEN 1 AND 80),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS admin_preferences (
  owner_id TEXT PRIMARY KEY,
  theme TEXT NOT NULL DEFAULT 'system' CHECK(theme IN ('system','dark','light')),
  density TEXT NOT NULL DEFAULT 'comfortable' CHECK(density IN ('comfortable','compact')),
  date_format TEXT NOT NULL DEFAULT 'YYYY-MM-DD' CHECK(date_format IN ('YYYY-MM-DD','DD/MM/YYYY','MM/DD/YYYY')),
  default_landing_view TEXT NOT NULL DEFAULT 'all' CHECK(default_landing_view IN ('all','favorites','recent')),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS admin_notification_preferences (
  owner_id TEXT PRIMARY KEY,
  in_app_tasks INTEGER NOT NULL DEFAULT 1 CHECK(in_app_tasks IN (0,1)),
  in_app_approvals INTEGER NOT NULL DEFAULT 1 CHECK(in_app_approvals IN (0,1)),
  in_app_security INTEGER NOT NULL DEFAULT 1 CHECK(in_app_security IN (0,1)),
  in_app_automation INTEGER NOT NULL DEFAULT 1 CHECK(in_app_automation IN (0,1)),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS admin_role_permissions (
  role TEXT NOT NULL CHECK(role IN ('owner','administrator','operator','viewer')),
  permission_key TEXT NOT NULL CHECK(length(permission_key) BETWEEN 1 AND 80),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(role, permission_key)
);

INSERT OR IGNORE INTO admin_role_permissions (role, permission_key) VALUES
  ('owner','*'),
  ('administrator','workspace.read'),
  ('administrator','workspace.write'),
  ('administrator','members.read'),
  ('administrator','members.manage'),
  ('administrator','operations.read'),
  ('administrator','operations.manage'),
  ('operator','workspace.read'),
  ('operator','workspace.write'),
  ('operator','operations.read'),
  ('operator','operations.manage'),
  ('viewer','workspace.read'),
  ('viewer','operations.read');

CREATE TABLE IF NOT EXISTS admin_memberships (
  owner_id TEXT NOT NULL,
  subject_id TEXT NOT NULL CHECK(length(subject_id) BETWEEN 1 AND 255),
  role TEXT NOT NULL CHECK(role IN ('owner','administrator','operator','viewer')),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('pending','active','suspended','revoked')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(owner_id, subject_id)
);
CREATE INDEX IF NOT EXISTS idx_admin_memberships_owner_role ON admin_memberships(owner_id, role, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_single_owner_membership ON admin_memberships(owner_id) WHERE role = 'owner';

CREATE TABLE IF NOT EXISTS admin_audit_events (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(length(event_type) BETWEEN 1 AND 100),
  target_type TEXT NOT NULL CHECK(length(target_type) BETWEEN 1 AND 60),
  target_id TEXT,
  details_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(details_json)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_owner_time ON admin_audit_events(owner_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS admin_memberships_owner_identity_immutable
BEFORE UPDATE OF owner_id, subject_id, created_by ON admin_memberships
WHEN NEW.owner_id <> OLD.owner_id OR NEW.subject_id <> OLD.subject_id OR NEW.created_by <> OLD.created_by
BEGIN
  SELECT RAISE(ABORT, 'administrative membership identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS admin_owner_role_immutable
BEFORE UPDATE OF role, status ON admin_memberships
WHEN OLD.role = 'owner' AND (NEW.role <> 'owner' OR NEW.status <> 'active')
BEGIN
  SELECT RAISE(ABORT, 'owner membership cannot be changed');
END;

CREATE TRIGGER IF NOT EXISTS admin_owner_membership_no_delete
BEFORE DELETE ON admin_memberships
WHEN OLD.role = 'owner'
BEGIN
  SELECT RAISE(ABORT, 'owner membership cannot be deleted');
END;

CREATE TRIGGER IF NOT EXISTS admin_role_permissions_no_update
BEFORE UPDATE ON admin_role_permissions
BEGIN
  SELECT RAISE(ABORT, 'role permission definitions are immutable');
END;

CREATE TRIGGER IF NOT EXISTS admin_role_permissions_no_delete
BEFORE DELETE ON admin_role_permissions
BEGIN
  SELECT RAISE(ABORT, 'role permission definitions are immutable');
END;

CREATE TRIGGER IF NOT EXISTS admin_audit_events_no_update
BEFORE UPDATE ON admin_audit_events
BEGIN
  SELECT RAISE(ABORT, 'administrative audit events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS admin_audit_events_actor_owner_guard
BEFORE INSERT ON admin_audit_events
WHEN NOT EXISTS (
  SELECT 1 FROM admin_memberships m
  WHERE m.owner_id = NEW.owner_id AND m.subject_id = NEW.actor_id AND m.status = 'active'
)
BEGIN
  SELECT RAISE(ABORT, 'administrative audit actor must be an active owner-scoped member');
END;

CREATE TRIGGER IF NOT EXISTS admin_audit_events_no_delete
BEFORE DELETE ON admin_audit_events
BEGIN
  SELECT RAISE(ABORT, 'administrative audit events are append-only');
END;
