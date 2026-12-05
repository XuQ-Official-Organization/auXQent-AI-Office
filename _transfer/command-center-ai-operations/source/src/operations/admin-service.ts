import type { Env } from "../types";

export type AdminTheme = "system" | "dark" | "light";
export type AdminDensity = "comfortable" | "compact";
export type AdminDateFormat = "YYYY-MM-DD" | "DD/MM/YYYY" | "MM/DD/YYYY";
export type AdminLandingView = "all" | "favorites" | "recent";

const audit = async (env: Env, ownerId: string, actorId: string, eventType: string, targetType: string, details: Record<string, unknown>): Promise<void> => {
  await env.DB.prepare(
    "INSERT INTO admin_audit_events (id, owner_id, actor_id, event_type, target_type, target_id, details_json) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), ownerId, actorId, eventType, targetType, ownerId, JSON.stringify(details)).run();
};

const ensureAdminRecords = async (env: Env, ownerId: string): Promise<void> => {
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO admin_account_profiles (owner_id) VALUES (?)").bind(ownerId),
    env.DB.prepare("INSERT OR IGNORE INTO admin_preferences (owner_id) VALUES (?)").bind(ownerId),
    env.DB.prepare("INSERT OR IGNORE INTO admin_notification_preferences (owner_id) VALUES (?)").bind(ownerId),
    env.DB.prepare("INSERT OR IGNORE INTO admin_memberships (owner_id, subject_id, role, status, created_by) VALUES (?, ?, 'owner', 'active', ?)").bind(ownerId, ownerId, ownerId)
  ]);
};

export async function getAdminControlPlane(env: Env, ownerId: string): Promise<Record<string, unknown>> {
  await ensureAdminRecords(env, ownerId);
  const [profile, preferences, notifications, members, roles, events] = await Promise.all([
    env.DB.prepare("SELECT organization_display_name, contact_label, timezone, created_at, updated_at FROM admin_account_profiles WHERE owner_id = ?").bind(ownerId).first<Record<string, unknown>>(),
    env.DB.prepare("SELECT theme, density, date_format, default_landing_view, updated_at FROM admin_preferences WHERE owner_id = ?").bind(ownerId).first<Record<string, unknown>>(),
    env.DB.prepare("SELECT in_app_tasks, in_app_approvals, in_app_security, in_app_automation, updated_at FROM admin_notification_preferences WHERE owner_id = ?").bind(ownerId).first<Record<string, unknown>>(),
    env.DB.prepare("SELECT subject_id, role, status, created_at, updated_at FROM admin_memberships WHERE owner_id = ? ORDER BY created_at").bind(ownerId).all<Record<string, unknown>>(),
    env.DB.prepare("SELECT role, permission_key FROM admin_role_permissions ORDER BY role, permission_key").all<Record<string, unknown>>(),
    env.DB.prepare("SELECT id, actor_id, event_type, target_type, details_json, created_at FROM admin_audit_events WHERE owner_id = ? ORDER BY created_at DESC LIMIT 100").bind(ownerId).all<Record<string, unknown>>()
  ]);
  return {
    profile, preferences, notifications, members: members.results, roles: roles.results,
    events: events.results.map((event) => {
      let details: unknown = {};
      try { details = JSON.parse(String(event.details_json ?? "{}")); } catch { details = {}; }
      return { ...event, details };
    }),
    membership_management_enabled: false,
    reason: "additional_members_require_an_explicit_identity_invitation_flow"
  };
}

export async function updateAdminProfile(
  env: Env, ownerId: string, actorId: string,
  input: { organizationDisplayName: string; contactLabel: string; timezone: string }
): Promise<Record<string, unknown>> {
  const name = input.organizationDisplayName.trim();
  const contact = input.contactLabel.trim();
  const timezone = input.timezone.trim();
  if (!name || name.length > 120 || contact.length > 120) throw new Error("admin_profile_invalid");
  try { new Intl.DateTimeFormat("en", { timeZone: timezone }).format(); }
  catch { throw new Error("admin_timezone_invalid"); }
  await ensureAdminRecords(env, ownerId);
  await env.DB.prepare(
    "UPDATE admin_account_profiles SET organization_display_name = ?, contact_label = ?, timezone = ?, updated_at = CURRENT_TIMESTAMP WHERE owner_id = ?"
  ).bind(name, contact, timezone, ownerId).run();
  await audit(env, ownerId, actorId, "admin.profile.updated", "account_profile", {
    organization_display_name: name, timezone
  });
  return await env.DB.prepare("SELECT organization_display_name, contact_label, timezone, created_at, updated_at FROM admin_account_profiles WHERE owner_id = ?")
    .bind(ownerId).first<Record<string, unknown>>() ?? {};
}

export async function updateAdminPreferences(
  env: Env, ownerId: string, actorId: string,
  input: { theme: AdminTheme; density: AdminDensity; dateFormat: AdminDateFormat; defaultLandingView: AdminLandingView }
): Promise<Record<string, unknown>> {
  if (!["system", "dark", "light"].includes(input.theme) ||
      !["comfortable", "compact"].includes(input.density) ||
      !["YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY"].includes(input.dateFormat) ||
      !["all", "favorites", "recent"].includes(input.defaultLandingView)) throw new Error("admin_preferences_invalid");
  await ensureAdminRecords(env, ownerId);
  await env.DB.prepare(
    "UPDATE admin_preferences SET theme = ?, density = ?, date_format = ?, default_landing_view = ?, updated_at = CURRENT_TIMESTAMP WHERE owner_id = ?"
  ).bind(input.theme, input.density, input.dateFormat, input.defaultLandingView, ownerId).run();
  await audit(env, ownerId, actorId, "admin.preferences.updated", "workspace_preferences", {
    theme: input.theme, density: input.density, date_format: input.dateFormat, default_landing_view: input.defaultLandingView
  });
  return await env.DB.prepare("SELECT theme, density, date_format, default_landing_view, updated_at FROM admin_preferences WHERE owner_id = ?")
    .bind(ownerId).first<Record<string, unknown>>() ?? {};
}

export async function updateAdminNotifications(
  env: Env, ownerId: string, actorId: string,
  input: { tasks: boolean; approvals: boolean; security: boolean; automation: boolean }
): Promise<Record<string, unknown>> {
  if ([input.tasks, input.approvals, input.security, input.automation].some((value) => typeof value !== "boolean")) {
    throw new Error("admin_notifications_invalid");
  }
  await ensureAdminRecords(env, ownerId);
  await env.DB.prepare(
    "UPDATE admin_notification_preferences SET in_app_tasks = ?, in_app_approvals = ?, in_app_security = ?, in_app_automation = ?, updated_at = CURRENT_TIMESTAMP WHERE owner_id = ?"
  ).bind(Number(input.tasks), Number(input.approvals), Number(input.security), Number(input.automation), ownerId).run();
  await audit(env, ownerId, actorId, "admin.notifications.updated", "notification_preferences", {
    tasks: input.tasks, approvals: input.approvals, security: input.security, automation: input.automation
  });
  return await env.DB.prepare("SELECT in_app_tasks, in_app_approvals, in_app_security, in_app_automation, updated_at FROM admin_notification_preferences WHERE owner_id = ?")
    .bind(ownerId).first<Record<string, unknown>>() ?? {};
}
