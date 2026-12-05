import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";

const migrationDirectory = new URL("../migrations/", import.meta.url);

async function migrationNames() {
  return (await readdir(migrationDirectory))
    .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/.test(name))
    .sort();
}

test("incremental upgrade preserves existing production-baseline workspace records", async () => {
  const names = await migrationNames();
  assert.equal(names.length, 23);

  const database = new DatabaseSync(":memory:");
  try {
    database.exec("PRAGMA foreign_keys = ON;");

    // Recreate the deployed baseline: migrations 0001–0003 are already live.
    for (const name of names.slice(0, 3)) {
      database.exec(await readFile(new URL(name, migrationDirectory), "utf8"));
    }

    database.prepare(
      "INSERT INTO projects (id, owner_id, name, description, notes) VALUES (?, ?, ?, ?, ?)"
    ).run("baseline-project", "owner-baseline", "Existing project", "Existing description", "Existing notes");

    database.prepare(
      "INSERT INTO shortcuts (id, project_id, title, url, category, description, favorite) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).run("baseline-shortcut", "baseline-project", "Existing resource", "https://example.com/resource", "Operations", "Existing shortcut", 1);

    // Apply only the not-yet-deployed migrations, exactly as a forward upgrade.
    for (const name of names.slice(3)) {
      database.exec(await readFile(new URL(name, migrationDirectory), "utf8"));
    }

    const project = database.prepare(
      "SELECT id, owner_id, name, description, notes, kind, status FROM projects WHERE id = ?"
    ).get("baseline-project");

    const shortcut = database.prepare(
      "SELECT id, project_id, title, url, category, description, favorite, environment, provider FROM shortcuts WHERE id = ?"
    ).get("baseline-shortcut");

    assert.deepEqual({ ...project }, {
      id: "baseline-project",
      owner_id: "owner-baseline",
      name: "Existing project",
      description: "Existing description",
      notes: "Existing notes",
      kind: "project",
      status: "active",
    });

    assert.deepEqual({ ...shortcut }, {
      id: "baseline-shortcut",
      project_id: "baseline-project",
      title: "Existing resource",
      url: "https://example.com/resource",
      category: "Operations",
      description: "Existing shortcut",
      favorite: 1,
      environment: "other",
      provider: "",
    });

    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    database.close();
  }
});
