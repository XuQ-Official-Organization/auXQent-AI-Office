import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { readFile } from "node:fs/promises";

test("Orchestrator schema keeps plans, ordered task references, and events owner-scoped", async () => {
  const sql = await readFile(new URL("../migrations/0012_orchestration_plans.sql", import.meta.url), "utf8");
  for (const table of ["orchestration_plans", "orchestration_plan_steps", "orchestration_events"]) {
    assert.match(sql, new RegExp("CREATE TABLE IF NOT EXISTS " + table));
  }
  assert.match(sql, /orchestration_plans_identity_immutable/);
  assert.match(sql, /orchestration_steps_owner_insert/);
  assert.match(sql, /orchestration_steps_identity_immutable/);
  assert.match(sql, /orchestration_events_owner_insert/);
  assert.match(sql, /orchestration_events_no_update/);
  assert.match(sql, /orchestration_events_no_delete/);
  assert.match(sql, /orchestration_plan_status_transition/);
  assert.match(sql, /UNIQUE\(owner_id, plan_id, task_id\)/);
  assert.match(sql, /UNIQUE\(owner_id, plan_id, position\)/);
});

test("Orchestrator lifecycle only permits draft readiness and explicit completion or cancellation", async () => {
  const source = await readFile(new URL("../src/operations/orchestration-service.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const service = await import("data:text/javascript;base64," + Buffer.from(compiled).toString("base64"));
  assert.equal(service.canTransitionOrchestrationStatus("draft", "ready"), true);
  assert.equal(service.canTransitionOrchestrationStatus("draft", "cancelled"), true);
  assert.equal(service.canTransitionOrchestrationStatus("ready", "completed"), true);
  assert.equal(service.canTransitionOrchestrationStatus("ready", "cancelled"), true);
  assert.equal(service.canTransitionOrchestrationStatus("completed", "ready"), false);
  assert.equal(service.canTransitionOrchestrationStatus("cancelled", "completed"), false);
  assert.equal(service.ORCHESTRATION_STATUSES.size, 4);
});

test("Orchestrator composes existing Task Engine records and validates dependency order without executing work", async () => {
  const service = await readFile(new URL("../src/operations/orchestration-service.ts", import.meta.url), "utf8");
  assert.match(service, /WHERE owner_id = \?/);
  assert.match(service, /orchestration_plan_steps/);
  assert.match(service, /task_dependencies/);
  assert.match(service, /orchestration_dependency_order_invalid/);
  assert.match(service, /orchestration_external_dependency_unresolved/);
  assert.match(service, /orchestration_tasks_incomplete/);
  assert.match(service, /orchestration\.plan\.created/);
  assert.match(service, /orchestration\.plan\.status\.changed/);
  assert.doesNotMatch(service, /fetch\(|dispatchAgent|executeTask|runAutomation|invokeModel/);
});

test("Orchestrator API and mobile UI provide owner-scoped plan creation and readiness controls only", async () => {
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../src/assets/app.js.txt", import.meta.url), "utf8");
  assert.match(api, /path === "\/api\/orchestration-plans"/);
  assert.match(api, /createOrchestrationPlan\(env, ownerId, ownerId/);
  assert.match(api, /updateOrchestrationPlanStatus\(env, ownerId, ownerId/);
  assert.match(api, /listOrchestrationEvents\(env, ownerId/);
  assert.match(html, /data-view="orchestrator"/);
  assert.match(html, /id="orchestrator-section"/);
  assert.match(html, /id="orchestration-dialog"/);
  assert.match(html, /id="orchestration-task-picker"/);
  assert.match(html, /id="orchestration-selected-tasks"/);
  assert.match(app, /data-orchestration-status/);
  assert.match(app, /orchestrationTaskOrder/);
  assert.match(app, /data-move-orchestration-task/);
  assert.match(app, /renderOrchestrationTaskPicker/);
  assert.match(html, /DEPENDENCY-AWARE WORK PLANNING/);
  assert.doesNotMatch(api, /executeOrchestration|dispatchPlan|runOrchestration/);
});
