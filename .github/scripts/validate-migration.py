from pathlib import Path
import sqlite3

migration_path = Path("db/migrations/0001_initial.sql")
sql = migration_path.read_text(encoding="utf-8")

connection = sqlite3.connect(":memory:")
connection.execute("PRAGMA foreign_keys = ON")
connection.executescript(sql)

required_tables = {
    "organizations", "members", "organization_members", "departments",
    "projects", "agents", "agent_capabilities", "office_rooms",
    "conversations", "messages", "tasks", "task_dependencies", "task_events",
    "knowledge_documents", "knowledge_revisions", "decisions", "lessons",
    "approval_requests", "policy_rules", "automations", "ai_providers",
    "ai_models", "ai_usage", "mcp_servers", "mcp_tools", "audit_events",
    "system_state",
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
for column in ("idempotency_key", "request_hash", "lease_owner", "lease_expires_at"):
    if column not in task_columns:
        raise SystemExit(f"tasks.{column} is missing")

print(f"Migration validated: {len(required_tables)} required tables and critical columns present.")
connection.close()
