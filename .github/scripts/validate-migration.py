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
auth_audit_events = {row[1]: row[4] for row in connection.execute("PRAGMA table_info(auth_audit_log)")}
if auth_audit_events.get("event") is None:
    raise SystemExit("auth_audit_log.event is missing")
auth_rate_columns = {row[1] for row in connection.execute("PRAGMA table_info(auth_rate_limits)")}
if not {"ip_hash", "window_start", "request_count", "updated_at"}.issubset(auth_rate_columns):
    raise SystemExit("auth_rate_limits schema is incomplete")

print(f"Validated {len(migration_paths)} migrations: {len(required_tables)} required tables and critical columns present.")
connection.close()
