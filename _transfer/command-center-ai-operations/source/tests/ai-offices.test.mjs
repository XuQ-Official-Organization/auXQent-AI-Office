import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { readFile } from "node:fs/promises";

const loadService = async () => {
  const source = await readFile(new URL("../src/operations/ai-office-service.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  return import("data:text/javascript;base64," + Buffer.from(compiled).toString("base64"));
};

test("AI Office schema enforces owner-scoped offices, members, canonical resources, and cross-office handoffs", async () => {
  const sql = await readFile(new URL("../migrations/0017_ai_offices.sql", import.meta.url), "utf8");
  for (const table of ["ai_offices", "ai_office_memberships", "ai_office_resources", "ai_office_handoffs", "ai_office_events"]) {
    assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS " + table));
  }
  assert.match(sql, /UNIQUE\(owner_id, slug\)/);
  assert.match(sql, /ai_offices_identity_immutable/);
  assert.match(sql, /ai_office_memberships_owner_insert/);
  assert.match(sql, /ai_office_memberships_status_transition/);
  assert.match(sql, /ai_office_resources_owner_insert/);
  assert.match(sql, /ai_office_handoffs_owner_insert/);
  assert.match(sql, /ai_office_handoffs_status_transition/);
  assert.match(sql, /ai_office_events_owner_insert/);
  assert.match(sql, /ai_office_events_no_update/);
  assert.match(sql, /ai_office_events_no_delete/);
  assert.match(sql, /NEW.updated_by, 'ai_office.handoff.status.changed'/);
  assert.match(sql, /operating_mode TEXT NOT NULL DEFAULT 'manual_only' CHECK\(operating_mode = 'manual_only'\)/);
  assert.doesNotMatch(sql, /api_key|private_key|access_token|refresh_token/i);
});

test("AI Office lifecycle transitions are explicit and terminal states cannot be reopened except removed memberships", async () => {
  const service = await loadService();
  assert.equal(service.canTransitionAIOfficeStatus("active", "paused"), true);
  assert.equal(service.canTransitionAIOfficeStatus("paused", "active"), true);
  assert.equal(service.canTransitionAIOfficeStatus("archived", "active"), false);
  assert.equal(service.canTransitionAIOfficeMembership("invited", "active"), true);
  assert.equal(service.canTransitionAIOfficeMembership("active", "removed"), true);
  assert.equal(service.canTransitionAIOfficeMembership("removed", "invited"), true);
  assert.equal(service.canTransitionAIOfficeHandoff("proposed", "accepted"), true);
  assert.equal(service.canTransitionAIOfficeHandoff("accepted", "completed"), true);
  assert.equal(service.canTransitionAIOfficeHandoff("declined", "accepted"), false);
  assert.equal(service.canTransitionAIOfficeHandoff("completed", "cancelled"), false);
});

test("AI Office service uses owner-scoped lookups and canonical resource references without duplicating work", async () => {
  const source = await readFile(new URL("../src/operations/ai-office-service.ts", import.meta.url), "utf8");
  assert.match(source, /WHERE owner_id = \?/);
  assert.match(source, /FROM tasks WHERE id = \? AND owner_id = \?/);
  assert.ok(source.includes('resourceType === "task" ? "tasks" : resourceType === "knowledge" ? "knowledge_documents" : "orchestration_plans"'));
  assert.match(source, /WHERE id = \? AND owner_id = \?/);
  assert.match(source, /INSERT INTO ai_office_resources/);
  assert.match(source, /INSERT INTO ai_office_handoffs/);
  assert.match(source, /updated_by = \?/);
  assert.doesNotMatch(source, /dispatchAgent|executeAgent|invokeModel|runInference|fetch\(/);
});

test("AI Office API exposes owner-scoped directory, membership, resources, events, and handoffs", async () => {
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  for (const route of [
    "/api/ai-offices", "/api/ai-office-handoffs",
    "members$/", "resources$/", "events$/", "ai-office-memberships"
  ]) assert.ok(api.includes(route), "Missing AI Office route contract: " + route);
  assert.ok(api.includes("createAIOfficeHandoff(env, ownerId, ownerId"));
  assert.ok(api.includes("addAIOfficeMember(env, ownerId, ownerId"));
  assert.ok(api.includes("linkAIOfficeResource(env, ownerId, ownerId"));
  assert.ok(api.includes("createAIOffice(env, ownerId, ownerId"));
  assert.ok(api.includes("updateAIOfficeHandoffStatus(env, ownerId, ownerId"));
});

test("AI Offices workspace provides mobile forms and canonical record links with matching source assets", async () => {
  const [html, app, appSource, styles, styleSource] = await Promise.all([
    readFile(new URL("../public/index.html", import.meta.url), "utf8"),
    readFile(new URL("../public/app.js", import.meta.url), "utf8"),
    readFile(new URL("../src/assets/app.js.txt", import.meta.url), "utf8"),
    readFile(new URL("../public/styles.css", import.meta.url), "utf8"),
    readFile(new URL("../src/assets/styles.css.txt", import.meta.url), "utf8")
  ]);
  assert.ok(html.includes('data-view="ai-offices"'));
  assert.ok(html.includes('id="ai-offices-section"'));
  assert.ok(html.includes('id="ai-office-form"'));
  assert.ok(html.includes('id="ai-office-handoff-form"'));
  assert.ok(app.includes("loadAIOffices"));
  assert.ok(app.includes("/api/ai-office-handoffs"));
  assert.ok(app.includes("no agent was dispatched"));
  assert.equal(app, appSource);
  assert.ok(styles.includes(".ai-office-form"));
  assert.equal(styles, styleSource);
});
