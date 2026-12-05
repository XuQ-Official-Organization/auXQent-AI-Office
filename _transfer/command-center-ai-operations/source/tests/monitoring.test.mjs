import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("Monitoring computes owner-scoped operational health signals without mutating provider or task records", async () => {
  const service = await readFile(new URL("../src/operations/monitoring-service.ts", import.meta.url), "utf8");
  for (const table of ["provider_connections", "provider_sync_state", "task_runs", "tasks", "audit_events"]) {
    assert.ok(service.includes("FROM " + table), "missing monitoring source " + table);
  }
  assert.match(service, /WHERE owner_id = \?/);
  assert.match(service, /provider_sync_failed/);
  assert.match(service, /provider_sync_stale/);
  assert.match(service, /failedTaskRuns24h/);
  assert.match(service, /overdueTasks/);
  assert.doesNotMatch(service, /INSERT INTO|UPDATE |DELETE FROM|fetch\(/);
});

test("Monitoring API and UI provide read-only health status, safe issue summaries, and refresh", async () => {
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../src/assets/app.js.txt", import.meta.url), "utf8");
  assert.match(api, /path === "\/api\/monitoring\/overview"/);
  assert.match(api, /getMonitoringOverview\(env, ownerId\)/);
  assert.match(html, /data-view="monitoring"/);
  assert.match(html, /id="monitoring-section"/);
  assert.match(html, /id="refresh-monitoring"/);
  assert.match(app, /api\("\/api\/monitoring\/overview"\)/);
  assert.match(app, /filterMonitoring/);
  assert.match(html, /sensitive provider error payloads are not exposed/);
});

test("Monitoring incident lifecycle is owner-scoped, append-only, and evaluated from current health signals", async () => {
  const schema = await readFile(new URL("../migrations/0013_monitoring_incidents.sql", import.meta.url), "utf8");
  const service = await readFile(new URL("../src/operations/monitoring-incident-service.ts", import.meta.url), "utf8");
  for (const name of ["monitoring_incidents", "monitoring_incident_events"]) assert.match(schema, new RegExp("CREATE TABLE IF NOT EXISTS " + name));
  for (const trigger of ["monitoring_incidents_identity_immutable", "monitoring_incidents_status_transition", "monitoring_incident_events_owner_insert", "monitoring_incident_events_no_update", "monitoring_incident_events_no_delete"]) assert.match(schema, new RegExp(trigger));
  assert.match(schema, /WHERE status IN \('open','acknowledged'\)/);
  assert.match(service, /getMonitoringOverview\(env, ownerId\)/);
  assert.match(service, /monitoring\.incident\.observed/);
  assert.match(service, /monitoring\.incident\.auto_resolved/);
  assert.match(service, /monitoring\.incident\.status\.changed/);
  assert.match(service, /WHERE changes\(\) = 1/);
  assert.match(service, /WHERE owner_id = \?/);
  assert.doesNotMatch(service, /fetch\(|dispatchAgent|runAutomation|invokeModel/);
});

test("Monitoring incident APIs and UI support evaluation, acknowledgement, resolution, and history", async () => {
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../src/assets/app.js.txt", import.meta.url), "utf8");
  assert.match(api, /\/api\/monitoring\/evaluate/);
  assert.match(api, /listMonitoringIncidents\(env, ownerId\)/);
  assert.match(api, /updateMonitoringIncident\(env, ownerId, ownerId/);
  assert.match(html, /id="evaluate-monitoring"/);
  assert.match(html, /id="monitoring-incidents"/);
  assert.match(app, /data-incident-status/);
  assert.match(app, /data-incident-events/);
});
