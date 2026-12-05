import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("Task Engine supports combined status, priority, due-date, assignment, workspace, and search filters", async () => {
  const [html, app] = await Promise.all([
    readFile(new URL("../public/index.html", import.meta.url), "utf8"),
    readFile(new URL("../public/app.js", import.meta.url), "utf8")
  ]);
  for (const id of ["task-status-filter", "task-priority-filter", "task-due-filter", "task-assignment-filter", "task-workspace-filter"]) {
    assert.ok(html.includes('id="' + id + '"'), "Missing filter: " + id);
    assert.ok(app.includes("#" + id), "Filter is not wired: " + id);
  }
  assert.match(app, /task\.priority === priority/);
  assert.match(app, /task\.workspace_id === workspaceFilter/);
  assert.match(app, /dueFilter === "overdue"/);
  assert.match(app, /dueFilter === "upcoming"/);
  assert.match(app, /assignmentFilter === "assigned"/);
  assert.match(app, /state\.agentAssignments\.find/);
  assert.match(app, /workspaceFilter\.innerHTML/);
});

test("Task Engine filter UI remains responsive and source assets stay synchronized", async () => {
  const [app, appAsset, css, cssAsset] = await Promise.all([
    readFile(new URL("../public/app.js", import.meta.url), "utf8"),
    readFile(new URL("../src/assets/app.js.txt", import.meta.url), "utf8"),
    readFile(new URL("../public/styles.css", import.meta.url), "utf8"),
    readFile(new URL("../src/assets/styles.css.txt", import.meta.url), "utf8")
  ]);
  assert.equal(app, appAsset);
  assert.equal(css, cssAsset);
  assert.match(css, /\.task-heading-actions\{display:flex/);
  assert.match(css, /@media\(max-width:700px\)\{[\s\S]*?\.task-heading-actions/);
});
