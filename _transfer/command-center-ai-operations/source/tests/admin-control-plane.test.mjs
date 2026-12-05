import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("Administration schema defines owner-scoped profile, preferences, role permissions, and audit records", async () => {
  const sql = await readFile(new URL("../migrations/0022_administration_control_plane.sql", import.meta.url), "utf8");
  for (const table of ["admin_account_profiles", "admin_preferences", "admin_notification_preferences", "admin_role_permissions", "admin_memberships", "admin_audit_events"]) {
    assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS " + table));
  }
  assert.match(sql, /PRIMARY KEY\(owner_id, subject_id\)/);
  assert.match(sql, /role IN \('owner','administrator','operator','viewer'\)/);
  assert.match(sql, /admin_owner_role_immutable/);
  assert.match(sql, /admin_owner_membership_no_delete/);
  assert.match(sql, /idx_admin_single_owner_membership/);
  assert.match(sql, /admin_audit_events_actor_owner_guard/);
  assert.match(sql, /administrative audit actor must be an active owner-scoped member/);
  assert.match(sql, /admin_audit_events_no_update/);
  assert.match(sql, /admin_audit_events_no_delete/);
  assert.match(sql, /role permission definitions are immutable/);
});

test("Administration services seed only the authenticated owner and validate bounded preferences", async () => {
  const service = await readFile(new URL("../src/operations/admin-service.ts", import.meta.url), "utf8");
  assert.match(service, /INSERT OR IGNORE INTO admin_memberships \(owner_id, subject_id, role, status, created_by\) VALUES \(\?, \?, 'owner', 'active', \?\)/);
  assert.match(service, /WHERE owner_id = \?/);
  assert.match(service, /Intl\.DateTimeFormat/);
  assert.match(service, /admin_preferences_invalid/);
  assert.match(service, /admin_notifications_invalid/);
  assert.match(service, /admin\.profile\.updated/);
  assert.match(service, /admin\.preferences\.updated/);
  assert.match(service, /admin\.notifications\.updated/);
  assert.match(service, /membership_management_enabled: false/);
  assert.doesNotMatch(service, /inviteMember|sendEmail|fetch\(/i);
});

test("Administration APIs expose only owner-scoped profile and preference updates", async () => {
  const api = await readFile(new URL("../src/api.ts", import.meta.url), "utf8");
  assert.match(api, /path === "\/api\/admin\/profile"/);
  assert.match(api, /path === "\/api\/admin\/preferences"/);
  assert.match(api, /path === "\/api\/admin\/notifications"/);
  assert.match(api, /getAdminControlPlane\(env, ownerId\)/);
  assert.match(api, /updateAdminPreferences\(env, ownerId, ownerId/);
  assert.match(api, /updateAdminNotifications\(env, ownerId, ownerId/);
  assert.match(api, /typeof value !== "boolean"/);
});

test("Administration view is wired into the Android-responsive workspace and synchronized source assets", async () => {
  const [html, app, appAsset, css, cssAsset] = await Promise.all([
    readFile(new URL("../public/index.html", import.meta.url), "utf8"),
    readFile(new URL("../public/app.js", import.meta.url), "utf8"),
    readFile(new URL("../src/assets/app.js.txt", import.meta.url), "utf8"),
    readFile(new URL("../public/styles.css", import.meta.url), "utf8"),
    readFile(new URL("../src/assets/styles.css.txt", import.meta.url), "utf8")
  ]);
  assert.match(html, /data-view="admin"/);
  assert.match(html, /id="admin-section"/);
  assert.match(html, /id="admin-profile-form"/);
  assert.match(html, /id="admin-preferences-form"/);
  assert.match(html, /id="admin-notifications-form"/);
  assert.match(app, /const loadAdmin/);
  assert.match(app, /api\("\/api\/admin"\)/);
  assert.match(app, /state\.view === "admin"/);
  assert.equal(app, appAsset);
  assert.equal(css, cssAsset);
  assert.match(css, /\.admin-grid/);
});
