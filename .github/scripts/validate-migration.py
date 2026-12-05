from pathlib import Path
import sqlite3

migration_paths = sorted(Path("db/migrations").glob("*.sql"))
if not migration_paths:
    raise SystemExit("No SQL migrations found")

connection = sqlite3.connect(":memory:")
connection.execute("PRAGMA foreign_keys = ON")
for migration_path in migration_paths:
    connection.executescript(migration_path.read_text(encoding="utf-8"))

required_tables = {
    "organizations", "members", "organization_members", "departments",
    "projects", "agents", "agent_capabilities", "office_rooms",
    "conversations", "messages", "tasks", "task_dependencies", "task_events",
    "knowledge_documents", "knowledge_revisions", "decisions", "lessons",
    "approval_requests", "policy_rules", "automations", "ai_providers",
    "ai_models", "ai_usage", "mcp_servers", "mcp_tools", "audit_events",
    "system_state", "organization_invitations", "project_members", "project_milestones",
    "agent_instruction_revisions", "task_attempts", "task_artifacts", "research_records",
    "conversation_participants", "notifications", "automation_runs", "ai_quota_daily",
    "mcp_tool_grants", "metric_snapshots", "incidents", "data_export_jobs", "retention_policies", "api_rate_limits", "auth_sessions", "auth_audit_log", "auth_rate_limits",
}
actual_tables = {
    row[0]
    for row in connection.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table'"
    )
}
missing = sorted(required_tables - actual_tables)
if missing:
    raise SystemExit(f"Migration is missing tables: {', '.join(missing)}")

project_columns = {
    row[1] for row in connection.execute("PRAGMA table_info(projects)")
}
if "revision" not in project_columns:
    raise SystemExit("projects.revision is missing")

task_columns = {
    row[1] for row in connection.execute("PRAGMA table_info(tasks)")
}
for column in ("idempotency_key", "request_hash", "lease_owner", "lease_expires_at",
               "action_type", "action_payload_json", "action_schema_version"):
    if column not in task_columns:
        raise SystemExit(f"tasks.{column} is missing")

# Verify tenant-scoped operational tables and safe defaults.
for table in ("project_members", "project_milestones", "task_attempts", "task_artifacts",
              "research_records", "notifications", "automation_runs", "ai_quota_daily",
              "mcp_tool_grants", "metric_snapshots", "incidents", "api_rate_limits"):
    columns = {row[1] for row in connection.execute(f"PRAGMA table_info({table})")}
    if "organization_id" not in columns:
        raise SystemExit(f"{table}.organization_id is missing")

mcp_defaults = {
    row[1]: row[4] for row in connection.execute("PRAGMA table_info(mcp_tool_grants)")
}
if mcp_defaults.get("enabled") not in ("0", "0"):
    raise SystemExit("MCP tool grants must default to disabled")

auth_session_columns = {row[1] for row in connection.execute("PRAGMA table_info(auth_sessions)")}
for column in ("session_hash", "github_user_id", "github_login", "email", "expires_at", "revoked_at"):
    if column not in auth_session_columns:
        raise SystemExit(f"auth_sessions.{column} is missing")
auth_audit_columns = {row[1] for row in connection.execute("PRAGMA table_info(auth_audit_log)")}
if "event" not in auth_audit_columns:
    raise SystemExit("auth_audit_log.event is missing")
auth_rate_columns = {row[1] for row in connection.execute("PRAGMA table_info(auth_rate_limits)")}
if not {"ip_hash", "window_start", "request_count", "updated_at"}.issubset(auth_rate_columns):
    raise SystemExit("auth_rate_limits schema is incomplete")


session_
connection.execute(
    "INSERT INTO auth_sessions (session_hash, github_user_id, github_login, email, expires_at) "
    "VALUES ('expired-session-hash', '1', 'old-user', 'old@example.test', datetime('now', '-2 days'))"
)
connection.execute(
    "INSERT INTO auth_sessions (session_hash, github_user_id, github_login, email, expires_at) "
    "VALUES ('fresh-session-hash', '2', 'new-user', 'new@example.test', datetime('now', '+1 day'))"
)
if connection.execute(
    "SELECT 1 FROM auth_sessions WHERE session_hash = 'expired-session-hash'"
).fetchone():
    raise SystemExit("expired authentication session was not pruned")
if not connection.execute(
    "SELECT 1 FROM auth_sessions WHERE session_hash = 'fresh-session-hash'"
).fetchone():
    raise SystemExit("session retention trigger removed a live session")

retention_trigger = connection.execute(
    "SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_auth_session_retention'"
).fetchone()
if not session_retention_trigger:
    raise SystemExit("authentication session retention trigger is missing")

retention_trigger = connection.execute(
    "SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_auth_audit_retention'"
).fetchone()
if not retention_trigger:
    raise SystemExit("authentication audit retention trigger is missing")

connection.execute(
    "INSERT INTO auth_audit_log (id, event, client_ip_hash, user_agent, created_at) "
    "VALUES ('retention-30d', 'login_started', 'hashed-ip', 'bounded-agent', datetime('now', '-31 days'))"
)
connection.execute(
    "INSERT INTO auth_audit_log (id, event) VALUES ('retention-trigger', 'login_started')"
)
retained_metadata = connection.execute(
    "SELECT client_ip_hash, user_agent FROM auth_audit_log WHERE id = 'retention-30d'"
).fetchone()
if retained_metadata != (None, None):
    raise SystemExit("authentication audit metadata was not cleared after 30 days")

connection.execute(
    "INSERT INTO auth_audit_log (id, event, created_at) "
    "VALUES ('retention-180d', 'login_started', datetime('now', '-181 days'))"
)
if connection.execute(
    "SELECT 1 FROM auth_audit_log WHERE id = 'retention-180d'"
).fetchone():
    raise SystemExit("authentication audit event was not deleted after 180 days")

print(f"Validated {len(migration_paths)} migrations: {len(required_tables)} required tables and critical columns present.")
connection.close()
