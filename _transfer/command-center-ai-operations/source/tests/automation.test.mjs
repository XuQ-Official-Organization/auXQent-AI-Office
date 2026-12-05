import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { readFile } from "node:fs/promises";

const loadService = async () => {
  const source = await readFile(new URL("../src/operations/automation-service.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  return import("data:text/javascript;base64," + Buffer.from(compiled).toString("base64"));
};

test("Automation schema enforces immutable versions, disabled triggers, dry-run-only runs, and bounded steps", async () => {
  const sql = await readFile(new URL("../migrations/0019_automation_planning.sql", import.meta.url), "utf8");
  for (const table of ["automation_workflows", "automation_versions", "automation_triggers", "automation_runs", "automation_run_steps", "automation_events"]) {
    assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS " + table));
  }
  assert.match(sql, /automation_workflows_status_transition/);
  assert.match(sql, /automation_versions_owner_insert/);
  assert.match(sql, /automation_versions_no_update/);
  assert.match(sql, /automation_versions_no_delete/);
  assert.match(sql, /automation_triggers_enabled_guard/);
  assert.match(sql, /automation_runs_owner_insert/);
  assert.match(sql, /automation_runs_identity_immutable/);
  assert.match(sql, /automation_runs_status_transition/);
  assert.match(sql, /automation_run_steps_owner_insert/);
  assert.match(sql, /automation_run_steps_no_update/);
  assert.match(sql, /automation_events_no_update/);
  assert.match(sql, /automation_events_no_delete/);
  assert.match(sql, /CHECK\(enabled = 0\)/);
  assert.match(sql, /CHECK\(execution_mode = 'dry_run'\)/);
  assert.match(sql, /CHECK\(step_count BETWEEN 1 AND 25\)/);
  assert.match(sql, /CHECK\(retry_limit BETWEEN 0 AND 3\)/);
  assert.match(sql, /CHECK\(timeout_ms BETWEEN 100 AND 120000\)/);
});

test("Automation workflow lifecycle is explicit and archived workflows are terminal", async () => {
  const service = await loadService();
  assert.equal(service.canTransitionAutomationWorkflow("draft", "ready"), true);
  assert.equal(service.canTransitionAutomationWorkflow("ready", "paused"), true);
  assert.equal(service.canTransitionAutomationWorkflow("paused", "ready"), true);
  assert.equal(service.canTransitionAutomationWorkflow("archived", "ready"), false);
  assert.equal(service.canTransitionAutomationWorkflow("ready", "draft"), false);
});

test("Automation planner bounds steps and maps write, provider, MCP, and paid-AI actions to blocked risks", async () => {
  const source = await readFile(new URL("../src/operations/automation-service.ts", import.meta.url), "utf8");
  assert.match(source, /"task\.create": "internal_write"/);
  assert.match(source, /"provider\.write": "provider_write"/);
  assert.match(source, /"mcp\.call": "external_execution"/);
  assert.match(source, /"ai\.invoke_paid": "paid_ai"/);
  assert.match(source, /step\.risk_level === "read" \? "planned" : "blocked"/);
  assert.match(source, /requiresApproval = steps\.some\(\(step\) => step\.risk_level !== "read"\)/);
  assert.match(source, /execution_mode: "dry_run"/);
  assert.ok(source.includes("createAutomationVersion"));
  assert.ok(source.includes("listAutomationVersions"));
  assert.match(source, /timeout < 100 \|\| timeout > 120000/);
  assert.match(source, /retries < 0 \|\| retries > 3/);
  assert.doesNotMatch(source, /fetch\(|dispatchAgent|executeWorkflow|runAutomation/);
});

test("Automation steps validate owner-scoped canonical Task, Agent, and Orchestrator references", async () => {
  const source = await readFile(new URL("../src/operations/automation-service.ts", import.meta.url), "utf8");
  assert.match(source, /"orchestrator\.plan": "internal_write"/);
  assert.match(source, /validateAutomationReferences/);
  assert.match(source, /SELECT id FROM tasks WHERE id = \? AND owner_id = \?/);
  assert.match(source, /SELECT id FROM agent_profiles WHERE id = \? AND owner_id = \? AND status = 'available'/);
  assert.match(source, /SELECT id FROM orchestration_plans WHERE id = \? AND owner_id = \? AND status IN \('draft','ready'\)/);
  assert.match(source, /automation_task_not_found/);
  assert.match(source, /automation_agent_not_available/);
  assert.match(source, /automation_plan_not_found/);
  assert.match(source, /await validateAutomationReferences\(env, ownerId, steps\)/);
  assert.doesNotMatch(source, /createTask\(|updateTask\(|assignAgentToTask\(|createOrchestrationPlan\(/);
});

test("Automation APIs expose workflow definition, disabled triggers, dry-run plans, and cancellation only", async () => {
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  for (const route of ["/api/automations", "automationRunsMatch", "automationStatusMatch", "automationTriggersMatch", "automationRunStepsMatch", "automationRunCancelMatch"]) {
    assert.ok(api.includes(route), "Missing Automation API route: " + route);
  }
  assert.ok(api.includes("createAutomationWorkflow(env, ownerId, ownerId"));
  assert.ok(api.includes("createAutomationVersion(env, ownerId, ownerId"));
  assert.ok(api.includes("listAutomationVersions(env, ownerId"));
  assert.ok(api.includes("planAutomationRun(env, ownerId, ownerId"));
  assert.ok(api.includes("createAutomationTrigger(env, ownerId, ownerId"));
  assert.ok(api.includes("cancelAutomationRun(env, ownerId, ownerId"));
  assert.ok(!api.includes("executeAutomation"));
});

test("Automation UI provides bounded workflow definitions and dry-run inspection without execution controls", async () => {
  const [html, app, appSource, styles, styleSource] = await Promise.all([
    readFile(new URL("../public/index.html", import.meta.url), "utf8"),
    readFile(new URL("../public/app.js", import.meta.url), "utf8"),
    readFile(new URL("../src/assets/app.js.txt", import.meta.url), "utf8"),
    readFile(new URL("../public/styles.css", import.meta.url), "utf8"),
    readFile(new URL("../src/assets/styles.css.txt", import.meta.url), "utf8")
  ]);
  assert.ok(html.includes('data-view="automation"'));
  assert.ok(html.includes('id="automation-section"'));
  assert.ok(html.includes('id="automation-form"'));
  assert.ok(html.includes("Execution disabled · Triggers disabled"));
  assert.ok(app.includes("Create immutable next version"));
  assert.ok(app.includes("/versions"));
  assert.ok(app.includes("loadAutomation"));
  assert.ok(app.includes("Create dry-run plan"));
  assert.ok(app.includes("No workflow step was executed"));
  assert.equal(app, appSource);
  assert.ok(styles.includes(".automation-form"));
  assert.equal(styles, styleSource);
});
