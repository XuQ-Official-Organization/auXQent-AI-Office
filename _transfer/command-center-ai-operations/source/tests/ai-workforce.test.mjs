import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { readFile } from "node:fs/promises";

test("AI Workforce schema enforces owner-scoped profiles, assignments, and append-only events", async () => {
  const sql = await readFile(new URL("../migrations/0009_ai_workforce.sql", import.meta.url), "utf8");
  for (const table of ["agent_profiles", "agent_assignments", "agent_events"]) {
    assert.match(sql, new RegExp("CREATE TABLE IF NOT EXISTS " + table));
  }
  assert.match(sql, /agent_profiles_identity_immutable/);
  assert.match(sql, /agent_assignments_identity_immutable/);
  assert.match(sql, /agent_assignments_owner_insert/);
  assert.match(sql, /agent_assignments_owner_update/);
  assert.match(sql, /agent_events_owner_insert/);
  assert.match(sql, /agent_events_no_update/);
  assert.match(sql, /agent_events_no_delete/);
  assert.match(sql, /agent_assignment_event_on_insert/);
  assert.match(sql, /agent_assignment_event_on_update/);
  assert.match(sql, /task_terminal_status_cancel_assignments/);
  assert.match(sql, /agent_profiles_prevent_archive_with_open_assignments/);
  assert.match(sql, /updated_by TEXT NOT NULL/);
  assert.match(sql, /tasks_assigned_agent_owner_update/);
  assert.match(sql, /agent_assignments_status_transition/);
  assert.match(sql, /idx_agent_assignments_one_open_per_task/);
  assert.doesNotMatch(sql, /access_token|refresh_token|api_key|private_key/i);
});

test("AI Workforce lifecycle policy prevents accidental activation or invalid assignment transitions", async () => {
  const source = await readFile(new URL("../src/operations/agent-service.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const service = await import("data:text/javascript;base64," + Buffer.from(compiled).toString("base64"));
  assert.equal(service.canTransitionAgentStatus("draft", "available"), true);
  assert.equal(service.canTransitionAgentStatus("available", "paused"), true);
  assert.equal(service.canTransitionAgentStatus("paused", "available"), true);
  assert.equal(service.canTransitionAgentStatus("archived", "available"), false);
  assert.equal(service.canTransitionAssignmentStatus("proposed", "accepted"), true);
  assert.equal(service.canTransitionAssignmentStatus("accepted", "completed"), true);
  assert.equal(service.canTransitionAssignmentStatus("completed", "accepted"), false);
  assert.equal(service.canTransitionAssignmentStatus("declined", "accepted"), false);
  assert.equal(service.AGENT_STATUSES.size, 4);
  assert.equal(service.ASSIGNMENT_STATUSES.size, 5);
});

test("AI Workforce service stores descriptive agent metadata only and never executes agents", async () => {
  const service = await readFile(new URL("../src/operations/agent-service.ts", import.meta.url), "utf8");
  assert.match(service, /WHERE owner_id = \?/);
  assert.match(service, /operatingMode \?\? "manual_only"/);
  assert.match(service, /agent\.created/);
  assert.match(service, /updated_by = \?/);
  assert.match(service, /updated_by, notes/);
  assert.match(service, /agent_assignment_task_terminal/);
  assert.match(service, /assignAgentToTask/);
  assert.doesNotMatch(service, /appendAgentEvent\(env, ownerId, actorId, agentId, "agent\.assignment/);
  assert.match(service, /updateAgentAssignment/);
  assert.doesNotMatch(service, /fetch\(|dispatchAgent|executeAgent|invokeModel|runInference/);
});

test("AI Workforce API exposes owner-scoped registry and task assignment without execution routes", async () => {
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
  const browserSource = await readFile(new URL("../src/assets/app.js.txt", import.meta.url), "utf8");
  assert.match(api, /path === "\/api\/agents"/);
  assert.match(api, /listAgents\(env, ownerId\)/);
  assert.match(api, /createAgent\(env, ownerId, ownerId/);
  assert.match(api, /assignAgentToTask\(env, ownerId, ownerId/);
  assert.match(api, /updateAgentAssignment\(env, ownerId, ownerId/);
  assert.match(api, /listAgentEvents\(env, ownerId\)/);
  assert.match(html, /AI Workforce/);
  assert.match(html, /id="workforce-section"/);
  assert.match(html, /id="agent-dialog"/);
  assert.match(browserSource, /data-task-assignment/);
  assert.match(browserSource, /data-create-task-assignment/);
  assert.match(browserSource, /Propose assignment/);
  assert.match(browserSource, /No agent execution was started/);
  assert.doesNotMatch(api, /executeAgent|dispatchAgent|invokeModel|runInference/);
});
