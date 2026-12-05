import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";

test("all ordered D1 migrations execute against a fresh SQLite database", async () => {
  const directory = new URL("../migrations/", import.meta.url);
  const names = (await readdir(directory))
    .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/.test(name))
    .sort();

  assert.equal(names.length, 23, "migration sequence should include all 23 checked-in migrations");
  assert.deepEqual(names, names.map((name, index) => {
    const expected = String(index + 1).padStart(4, "0");
    assert.equal(name.slice(0, 4), expected, "migration numbering must be contiguous");
    return name;
  }));

  const database = new DatabaseSync(":memory:");
  try {
    database.exec("PRAGMA foreign_keys = ON;");
    for (const name of names) {
      const sql = await readFile(new URL(name, directory), "utf8");
      assert.ok(sql.trim().length > 0, name + " must not be empty");
      try {
        database.exec(sql);
      } catch (error) {
        throw new Error("Migration " + name + " failed: " + (error instanceof Error ? error.message : String(error)));
      }
    }

    const violations = database.prepare("PRAGMA foreign_key_check").all();
    assert.deepEqual(violations, [], "fresh schema must have no foreign-key violations");

    const migrationTables = database.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    ).all().map((row) => row.name);
    assert.ok(migrationTables.includes("projects"));
    assert.ok(migrationTables.includes("provider_connections"));
    assert.ok(migrationTables.includes("action_approvals"));
    assert.ok(migrationTables.includes("tasks"));
    assert.ok(migrationTables.includes("ai_provider_connections"));
    assert.ok(migrationTables.includes("mcp_servers"));
    assert.ok(migrationTables.includes("automation_workflows"));
    assert.ok(migrationTables.includes("api_rate_limit_buckets"));
  } finally {
    database.close();
  }
});
