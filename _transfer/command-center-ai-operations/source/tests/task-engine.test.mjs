import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { readFile } from "node:fs/promises";

test("Task Engine schema provides owner-scoped tasks, dependencies, runs, and append-only events", async () => {
  const sql = await readFile(new URL("../migrations/0008_task_engine.sql", import.meta.url), "utf8");
  for (const table of ["tasks", "task_dependencies", "task_events", "task_runs"]) {
    assert.match(sql, new RegExp("CREATE TABLE IF NOT EXISTS " + table));
  }
  assert.match(sql, /tasks_workspace_owner_insert/);
  assert.match(sql, /task_dependencies_owner_insert/);
  assert.match(sql, /task_events_owner_insert/);
  assert.match(sql, /task_runs_owner_insert/);
  assert.match(sql, /task_runs_owner_update/);
  assert.match(sql, /task_events_no_update/);
  assert.match(sql, /task_events_no_delete/);
  assert.match(sql, /UNIQUE\(owner_id, idempotency_key\)/);
  assert.doesNotMatch(sql, /CREATE TRIGGER[^;]*(?:execute|dispatch)[\s\S]*?BEGIN/i);
  const runSql = await readFile(new URL("../migrations/0011_task_run_lifecycle.sql", import.meta.url), "utf8");
  assert.match(runSql, /task_runs_identity_immutable/);
  assert.match(runSql, /task_runs_status_transition/);
  assert.match(runSql, /task_run_events_owner_insert/);
  assert.match(runSql, /task_run_events_no_update/);
  assert.match(runSql, /task_run_events_no_delete/);
});

test("Task Engine status policy permits safe progress and explicit reopen transitions only", async () => {
  let source = await readFile(new URL("../src/operations/task-service.ts", import.meta.url), "utf8");
  source = source.replace('import { ownsProject } from "../db";', "const ownsProject = async () => true;");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const service = await import("data:text/javascript;base64," + Buffer.from(compiled).toString("base64"));
  assert.equal(service.canTransitionTaskStatus("inbox", "ready"), true);
  assert.equal(service.canTransitionTaskStatus("ready", "in_progress"), true);
  assert.equal(service.canTransitionTaskStatus("in_progress", "blocked"), true);
  assert.equal(service.canTransitionTaskStatus("in_progress", "completed"), true);
  assert.equal(service.canTransitionTaskStatus("completed", "ready"), true);
  assert.equal(service.canTransitionTaskStatus("cancelled", "inbox"), true);
  assert.equal(service.canTransitionTaskStatus("completed", "in_progress"), false);
  assert.equal(service.canTransitionTaskStatus("cancelled", "completed"), false);
  assert.equal(service.canTransitionTaskStatus("inbox", "blocked"), false);
  assert.equal(service.TASK_STATUSES.size, 6);
  assert.equal(service.TASK_PRIORITIES.size, 4);
  assert.equal(service.canTransitionTaskRunStatus("queued", "running"), true);
  assert.equal(service.canTransitionTaskRunStatus("queued", "cancelled"), true);
  assert.equal(service.canTransitionTaskRunStatus("running", "succeeded"), true);
  assert.equal(service.canTransitionTaskRunStatus("running", "failed"), true);
  assert.equal(service.canTransitionTaskRunStatus("succeeded", "running"), false);
  assert.equal(service.canTransitionTaskRunStatus("failed", "succeeded"), false);
  assert.equal(service.TASK_RUN_STATUSES.size, 5);
});

test("Task Engine service is owner-scoped and records auditable events without an execution trigger", async () => {
  const service = await readFile(new URL("../src/operations/task-service.ts", import.meta.url), "utf8");
  assert.match(service, /WHERE owner_id = \?/);
  assert.match(service, /task\.created/);
  assert.match(service, /task\.updated/);
  assert.match(service, /task\.dependency\.added/);
  assert.match(service, /task_dependency_cycle/);
  assert.match(service, /INSERT OR IGNORE INTO task_dependencies[\s\S]*?WITH RECURSIVE reachable/);
  assert.match(service, /listTaskDependencies/);
  assert.match(service, /listTaskEvents/);
  assert.match(service, /createManualTaskRun/);
  assert.match(service, /execution_mode, status, idempotency_key/);
  assert.match(service, /task_run\.status\.changed/);
  assert.match(service, /task_run_idempotency_conflict/);
  assert.match(service, /idempotency_key = \?/);
  assert.match(service, /listTaskRunEvents/);
  assert.doesNotMatch(service, /fetch\(|dispatchAgent|executeTask|runWorkflow/);
});


test("Task Engine API and UI are owner-scoped, auditable, and do not execute tasks", async () => {
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  const app = await readFile(new URL("../src/assets/app.js.txt", import.meta.url), "utf8");
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(api, /path === "\/api\/tasks"/);
  assert.match(api, /listTasks\(env, ownerId/);
  assert.match(api, /createTask\(env, ownerId, ownerId/);
  assert.match(api, /updateTask\(env, ownerId, ownerId/);
  assert.match(api, /addTaskDependency\(env, ownerId, ownerId/);
  assert.match(api, /createManualTaskRun\(env, ownerId, ownerId/);
  assert.match(api, /updateTaskRunStatus\(env, ownerId, ownerId/);
  assert.match(api, /Agent and automation execution are disabled/);
  assert.match(api, /A valid manual run request is required/);
  assert.match(api, /task_run_idempotency_conflict/);
  assert.match(api, /listTaskDependencies\(env, ownerId/);
  assert.match(api, /WHERE id = \? AND owner_id = \?/);
  assert.match(html, /data-view="tasks"/);
  assert.match(app, /api\("\/api\/tasks/);
  assert.match(app, /Task Engine/);
  assert.match(app, /data-task-dependencies/);
  assert.match(app, /data-add-dependency/);
  assert.match(app, /data-task-runs/);
  assert.match(app, /data-create-manual-run/);
  assert.match(app, /Record manual run/);
  assert.match(html, /id="task-section"/);
  assert.match(html, /id="task-dialog"/);
  assert.doesNotMatch(api, /executeTask|dispatchAgent|runAutomation/);
});
