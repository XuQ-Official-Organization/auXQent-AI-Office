-- Persist Central Agent plans as tenant-scoped drafts only.
-- Approval and execution are separate workflows and are not implied by draft creation.

CREATE TABLE central_agent_plans (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  created_by TEXT NOT NULL REFERENCES members(id) ON DELETE RESTRICT,
  goal TEXT NOT NULL CHECK(length(goal) BETWEEN 5 AND 1000),
  plan_json TEXT NOT NULL CHECK(length(plan_json) <= 16384),
  dispatch_order_json TEXT NOT NULL CHECK(length(dispatch_order_json) <= 16384),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK(status IN ('draft','pending_approval','approved','rejected','cancelled','expired')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision >= 1),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX idx_central_agent_plans_org_status
  ON central_agent_plans(organization_id,status,created_at DESC);

CREATE INDEX idx_central_agent_plans_creator
  ON central_agent_plans(organization_id,created_by,created_at DESC);
