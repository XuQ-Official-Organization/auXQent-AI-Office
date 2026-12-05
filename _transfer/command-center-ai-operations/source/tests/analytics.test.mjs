import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("Analytics read model aggregates owner-scoped canonical module records only", async () => {
  const service = await readFile(new URL("../src/operations/analytics-service.ts", import.meta.url), "utf8");
  for (const table of ["tasks", "agent_profiles", "knowledge_documents", "orchestration_plans", "task_runs", "provider_connections", "resource_inventory", "task_events", "task_run_events", "agent_events", "knowledge_events", "orchestration_events", "audit_events"]) {
    assert.ok(service.includes("FROM " + table), "missing analytics source " + table);
  }
  assert.match(service, /WHERE owner_id = \?/);
  assert.match(service, /julianday\(due_at\) < julianday\('now'\)/);
  assert.match(service, /activityEvents7d/);
  assert.doesNotMatch(service, /INSERT INTO|UPDATE |DELETE FROM|fetch\(/);
});

test("Analytics API and UI expose read-only cross-module metrics with refresh and search", async () => {
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../src/assets/app.js.txt", import.meta.url), "utf8");
  assert.match(api, /path === "\/api\/analytics\/overview"/);
  assert.match(api, /getAnalyticsOverview\(env, ownerId\)/);
  assert.match(html, /data-view="analytics"/);
  assert.match(html, /id="analytics-section"/);
  assert.match(html, /id="refresh-analytics"/);
  assert.match(app, /api\("\/api\/analytics\/overview"\)/);
  assert.match(app, /filterAnalytics/);
  assert.doesNotMatch(api, /createAnalytics|updateAnalytics|deleteAnalytics/);
});

test("Analytics snapshots persist bounded owner-scoped immutable reports", async () => {
  const schema = await readFile(new URL("../migrations/0014_analytics_snapshots.sql", import.meta.url), "utf8");
  const service = await readFile(new URL("../src/operations/analytics-snapshot-service.ts", import.meta.url), "utf8");
  assert.match(schema, /CREATE TABLE IF NOT EXISTS analytics_snapshots/);
  assert.match(schema, /idx_analytics_snapshots_owner_time/);
  assert.match(schema, /analytics_snapshots_identity_immutable/);
  assert.match(schema, /analytics_snapshots_no_delete/);
  assert.match(service, /getAnalyticsOverview\(env, ownerId\)/);
  assert.match(service, /65_536/);
  assert.match(service, /WHERE owner_id = \?/);
  assert.match(service, /LIMIT 90/);
  assert.match(service, /JSON\.parse/);
});

test("Analytics snapshot APIs and UI support capture and historical trend comparison", async () => {
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../src/assets/app.js.txt", import.meta.url), "utf8");
  assert.match(api, /captureAnalyticsSnapshot\(env, ownerId\)/);
  assert.match(api, /listAnalyticsSnapshots\(env, ownerId\)/);
  assert.match(html, /id="capture-analytics-snapshot"/);
  assert.match(html, /id="analytics-history"/);
  assert.match(app, /renderAnalyticsSnapshots/);
  assert.match(app, /vs previous/);
});
