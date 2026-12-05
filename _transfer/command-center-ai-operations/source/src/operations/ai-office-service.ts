import type { Env } from "../types";

export type AIOfficeStatus = "active" | "paused" | "archived";
export type AIOfficeRole = "lead" | "member" | "specialist";
export type AIOfficeMembershipStatus = "invited" | "active" | "removed";
export type AIOfficeResourceType = "task" | "knowledge" | "orchestration_plan";
export type AIOfficeHandoffStatus = "proposed" | "accepted" | "declined" | "cancelled" | "completed";

export const AIOFFICE_STATUS_TRANSITIONS: Record<AIOfficeStatus, readonly AIOfficeStatus[]> = {
  active: ["paused", "archived"], paused: ["active", "archived"], archived: []
};
export const AIOFFICE_MEMBERSHIP_TRANSITIONS: Record<AIOfficeMembershipStatus, readonly AIOfficeMembershipStatus[]> = {
  invited: ["active", "removed"], active: ["removed"], removed: ["invited"]
};
export const AIOFFICE_HANDOFF_TRANSITIONS: Record<AIOfficeHandoffStatus, readonly AIOfficeHandoffStatus[]> = {
  proposed: ["accepted", "declined", "cancelled"], accepted: ["completed", "cancelled"],
  declined: [], cancelled: [], completed: []
};
export const canTransitionAIOfficeStatus = (from: AIOfficeStatus, to: AIOfficeStatus): boolean => from === to || AIOFFICE_STATUS_TRANSITIONS[from].includes(to);
export const canTransitionAIOfficeMembership = (from: AIOfficeMembershipStatus, to: AIOfficeMembershipStatus): boolean => from === to || AIOFFICE_MEMBERSHIP_TRANSITIONS[from].includes(to);
export const canTransitionAIOfficeHandoff = (from: AIOfficeHandoffStatus, to: AIOfficeHandoffStatus): boolean => from === to || AIOFFICE_HANDOFF_TRANSITIONS[from].includes(to);
const slugify = (value: string): string => value.toLowerCase().normalize("NFKD")
  .replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
const appendOfficeEvent = async (
  env: Env, ownerId: string, officeId: string, actorId: string,
  eventType: string, details: Record<string, unknown>
): Promise<void> => {
  await env.DB.prepare(
    "INSERT INTO ai_office_events (id, owner_id, office_id, actor_id, event_type, details_json) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), ownerId, officeId, actorId, eventType, JSON.stringify(details)).run();
};

export async function listAIOffices(env: Env, ownerId: string): Promise<Array<Record<string, unknown>>> {
  const result = await env.DB.prepare(
    "SELECT o.*, (SELECT COUNT(*) FROM ai_office_memberships m WHERE m.owner_id = o.owner_id AND m.office_id = o.id AND m.status = 'active') AS active_member_count, (SELECT COUNT(*) FROM ai_office_resources r WHERE r.owner_id = o.owner_id AND r.office_id = o.id) AS resource_count, (SELECT COUNT(*) FROM ai_office_handoffs h WHERE h.owner_id = o.owner_id AND (h.source_office_id = o.id OR h.target_office_id = o.id) AND h.status IN ('proposed','accepted')) AS open_handoff_count FROM ai_offices o WHERE o.owner_id = ? ORDER BY CASE o.status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, o.name LIMIT 100"
  ).bind(ownerId).all<Record<string, unknown>>();
  return result.results;
}

export async function createAIOffice(
  env: Env, ownerId: string, actorId: string,
  input: { name: string; description?: string; responsibilities?: string; slug?: string }
): Promise<Record<string, unknown>> {
  const name = input.name.trim();
  const description = (input.description ?? "").trim();
  const responsibilities = (input.responsibilities ?? "").trim();
  const slug = slugify(input.slug?.trim() || name);
  if (name.length < 1 || name.length > 100) throw new Error("ai_office_name_invalid");
  if (!slug || slug.length > 80) throw new Error("ai_office_slug_invalid");
  if (description.length > 2000 || responsibilities.length > 4000) throw new Error("ai_office_description_invalid");
  const id = crypto.randomUUID();
  try {
    await env.DB.prepare(
      "INSERT INTO ai_offices (id, owner_id, name, slug, description, responsibilities, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).bind(id, ownerId, name, slug, description, responsibilities, actorId).run();
  } catch {
    const existing = await env.DB.prepare("SELECT id FROM ai_offices WHERE owner_id = ? AND slug = ?")
      .bind(ownerId, slug).first<{ id: string }>();
    if (existing) throw new Error("ai_office_slug_conflict");
    throw new Error("ai_office_create_failed");
  }
  await appendOfficeEvent(env, ownerId, id, actorId, "ai_office.created", { name, slug });
  const office = await env.DB.prepare("SELECT * FROM ai_offices WHERE id = ? AND owner_id = ?")
    .bind(id, ownerId).first<Record<string, unknown>>();
  if (!office) throw new Error("ai_office_create_failed");
  return office;
}

export async function updateAIOfficeStatus(
  env: Env, ownerId: string, actorId: string, officeId: string, status: AIOfficeStatus
): Promise<Record<string, unknown> | null> {
  if (!["active", "paused", "archived"].includes(status)) throw new Error("ai_office_status_invalid");
  const current = await env.DB.prepare("SELECT * FROM ai_offices WHERE id = ? AND owner_id = ?")
    .bind(officeId, ownerId).first<Record<string, unknown> & { status: AIOfficeStatus }>();
  if (!current) return null;
  if (status !== current.status && !AIOFFICE_STATUS_TRANSITIONS[current.status].includes(status)) throw new Error("ai_office_status_transition_invalid");
  if (status !== current.status) {
    const changed = await env.DB.prepare("UPDATE ai_offices SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND owner_id = ? AND status = ?")
      .bind(status, officeId, ownerId, current.status).run();
    if ((changed.meta?.changes ?? 0) !== 1) throw new Error("ai_office_status_conflict");
    await appendOfficeEvent(env, ownerId, officeId, actorId, "ai_office.status.changed", { from: current.status, to: status });
  }
  return await env.DB.prepare("SELECT * FROM ai_offices WHERE id = ? AND owner_id = ?")
    .bind(officeId, ownerId).first<Record<string, unknown>>();
}

export async function listAIOfficeMembers(
  env: Env, ownerId: string, officeId: string
): Promise<Array<Record<string, unknown>>> {
  const result = await env.DB.prepare(
    "SELECT m.id, m.office_id, m.agent_id, a.display_name AS agent_name, a.role AS agent_role, a.agent_type, m.membership_role, m.status, m.created_at, m.updated_at FROM ai_office_memberships m JOIN ai_offices o ON o.id = m.office_id AND o.owner_id = m.owner_id JOIN agent_profiles a ON a.id = m.agent_id AND a.owner_id = m.owner_id WHERE m.owner_id = ? AND m.office_id = ? ORDER BY CASE m.membership_role WHEN 'lead' THEN 0 WHEN 'specialist' THEN 1 ELSE 2 END, a.display_name"
  ).bind(ownerId, officeId).all<Record<string, unknown>>();
  return result.results;
}

export async function addAIOfficeMember(
  env: Env, ownerId: string, actorId: string, officeId: string, agentId: string, role: AIOfficeRole
): Promise<Record<string, unknown>> {
  if (!["lead", "member", "specialist"].includes(role)) throw new Error("ai_office_role_invalid");
  const [office, agent] = await Promise.all([
    env.DB.prepare("SELECT id, status FROM ai_offices WHERE id = ? AND owner_id = ?").bind(officeId, ownerId).first<{ id: string; status: AIOfficeStatus }>(),
    env.DB.prepare("SELECT id FROM agent_profiles WHERE id = ? AND owner_id = ?").bind(agentId, ownerId).first<{ id: string }>()
  ]);
  if (!office || !agent) throw new Error("ai_office_member_target_not_found");
  if (office.status !== "active") throw new Error("ai_office_not_active");
  const existing = await env.DB.prepare("SELECT id, status FROM ai_office_memberships WHERE owner_id = ? AND office_id = ? AND agent_id = ?")
    .bind(ownerId, officeId, agentId).first<{ id: string; status: AIOfficeMembershipStatus }>();
  let membershipId = existing?.id;
  if (existing) {
    if (existing.status !== "removed") throw new Error("ai_office_member_exists");
    await env.DB.prepare("UPDATE ai_office_memberships SET status = 'invited', membership_role = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND owner_id = ?")
      .bind(role, existing.id, ownerId).run();
  } else {
    membershipId = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO ai_office_memberships (id, owner_id, office_id, agent_id, membership_role, status, created_by) VALUES (?, ?, ?, ?, ?, 'invited', ?)"
    ).bind(membershipId, ownerId, officeId, agentId, role, actorId).run();
  }
  await appendOfficeEvent(env, ownerId, officeId, actorId, "ai_office.member.invited", { membership_id: membershipId, agent_id: agentId, role });
  return await env.DB.prepare("SELECT * FROM ai_office_memberships WHERE id = ? AND owner_id = ?")
    .bind(membershipId, ownerId).first<Record<string, unknown>>() ?? {};
}

export async function updateAIOfficeMemberStatus(
  env: Env, ownerId: string, actorId: string, membershipId: string, status: AIOfficeMembershipStatus
): Promise<Record<string, unknown> | null> {
  if (!["invited", "active", "removed"].includes(status)) throw new Error("ai_office_membership_status_invalid");
  const current = await env.DB.prepare("SELECT * FROM ai_office_memberships WHERE id = ? AND owner_id = ?")
    .bind(membershipId, ownerId).first<Record<string, unknown> & { status: AIOfficeMembershipStatus; office_id: string; agent_id: string }>();
  if (!current) return null;
  if (status !== current.status && !AIOFFICE_MEMBERSHIP_TRANSITIONS[current.status].includes(status)) throw new Error("ai_office_membership_transition_invalid");
  if (status !== current.status) {
    const changed = await env.DB.prepare("UPDATE ai_office_memberships SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND owner_id = ? AND status = ?")
      .bind(status, membershipId, ownerId, current.status).run();
    if ((changed.meta?.changes ?? 0) !== 1) throw new Error("ai_office_membership_conflict");
    await appendOfficeEvent(env, ownerId, current.office_id, actorId, "ai_office.member.status.changed", { membership_id: membershipId, agent_id: current.agent_id, from: current.status, to: status });
  }
  return await env.DB.prepare("SELECT * FROM ai_office_memberships WHERE id = ? AND owner_id = ?")
    .bind(membershipId, ownerId).first<Record<string, unknown>>();
}

export async function linkAIOfficeResource(
  env: Env, ownerId: string, actorId: string, officeId: string,
  resourceType: AIOfficeResourceType, resourceId: string
): Promise<Record<string, unknown>> {
  if (!["task", "knowledge", "orchestration_plan"].includes(resourceType)) throw new Error("ai_office_resource_type_invalid");
  const office = await env.DB.prepare("SELECT id, status FROM ai_offices WHERE id = ? AND owner_id = ?")
    .bind(officeId, ownerId).first<{ id: string; status: AIOfficeStatus }>();
  if (!office) throw new Error("ai_office_not_found");
  if (office.status !== "active") throw new Error("ai_office_not_active");
  const table = resourceType === "task" ? "tasks" : resourceType === "knowledge" ? "knowledge_documents" : "orchestration_plans";
  const resource = await env.DB.prepare("SELECT id FROM " + table + " WHERE id = ? AND owner_id = ?")
    .bind(resourceId, ownerId).first<{ id: string }>();
  if (!resource) throw new Error("ai_office_resource_not_found");
  const id = crypto.randomUUID();
  try {
    await env.DB.prepare("INSERT INTO ai_office_resources (id, owner_id, office_id, resource_type, resource_id, added_by) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(id, ownerId, officeId, resourceType, resourceId, actorId).run();
  } catch {
    const existing = await env.DB.prepare("SELECT id FROM ai_office_resources WHERE owner_id = ? AND office_id = ? AND resource_type = ? AND resource_id = ?")
      .bind(ownerId, officeId, resourceType, resourceId).first<{ id: string }>();
    if (existing) throw new Error("ai_office_resource_already_linked");
    throw new Error("ai_office_resource_link_failed");
  }
  await appendOfficeEvent(env, ownerId, officeId, actorId, "ai_office.resource.linked", { resource_type: resourceType, resource_id: resourceId });
  return { id, office_id: officeId, resource_type: resourceType, resource_id: resourceId };
}

export async function listAIOfficeResources(
  env: Env, ownerId: string, officeId: string
): Promise<Array<Record<string, unknown>>> {
  const result = await env.DB.prepare(
    "SELECT id, office_id, resource_type, resource_id, added_by, created_at FROM ai_office_resources WHERE owner_id = ? AND office_id = ? ORDER BY created_at DESC LIMIT 100"
  ).bind(ownerId, officeId).all<Record<string, unknown>>();
  return result.results;
}

export async function listAIOfficeHandoffs(
  env: Env, ownerId: string, officeId?: string
): Promise<Array<Record<string, unknown>>> {
  const result = officeId
    ? await env.DB.prepare(
      "SELECT h.*, s.name AS source_office_name, t.name AS target_office_name, task.title AS task_title FROM ai_office_handoffs h JOIN ai_offices s ON s.id = h.source_office_id AND s.owner_id = h.owner_id JOIN ai_offices t ON t.id = h.target_office_id AND t.owner_id = h.owner_id JOIN tasks task ON task.id = h.task_id AND task.owner_id = h.owner_id WHERE h.owner_id = ? AND (h.source_office_id = ? OR h.target_office_id = ?) ORDER BY h.updated_at DESC LIMIT 100"
    ).bind(ownerId, officeId, officeId).all<Record<string, unknown>>()
    : await env.DB.prepare(
      "SELECT h.*, s.name AS source_office_name, t.name AS target_office_name, task.title AS task_title FROM ai_office_handoffs h JOIN ai_offices s ON s.id = h.source_office_id AND s.owner_id = h.owner_id JOIN ai_offices t ON t.id = h.target_office_id AND t.owner_id = h.owner_id JOIN tasks task ON task.id = h.task_id AND task.owner_id = h.owner_id WHERE h.owner_id = ? ORDER BY h.updated_at DESC LIMIT 100"
    ).bind(ownerId).all<Record<string, unknown>>();
  return result.results;
}

export async function createAIOfficeHandoff(
  env: Env, ownerId: string, actorId: string, sourceOfficeId: string,
  targetOfficeId: string, taskId: string, notes = ""
): Promise<Record<string, unknown>> {
  if (sourceOfficeId === targetOfficeId) throw new Error("ai_office_handoff_same_office");
  if (notes.length > 2000) throw new Error("ai_office_handoff_notes_invalid");
  const [source, target, task] = await Promise.all([
    env.DB.prepare("SELECT id, status FROM ai_offices WHERE id = ? AND owner_id = ?").bind(sourceOfficeId, ownerId).first<{ id: string; status: AIOfficeStatus }>(),
    env.DB.prepare("SELECT id, status FROM ai_offices WHERE id = ? AND owner_id = ?").bind(targetOfficeId, ownerId).first<{ id: string; status: AIOfficeStatus }>(),
    env.DB.prepare("SELECT id, status FROM tasks WHERE id = ? AND owner_id = ?").bind(taskId, ownerId).first<{ id: string; status: string }>()
  ]);
  if (!source || !target || !task) throw new Error("ai_office_handoff_target_not_found");
  if (source.status !== "active" || target.status !== "active") throw new Error("ai_office_not_active");
  if (task.status === "completed" || task.status === "cancelled") throw new Error("ai_office_handoff_task_terminal");
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO ai_office_handoffs (id, owner_id, source_office_id, target_office_id, task_id, requested_by, updated_by, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, ownerId, sourceOfficeId, targetOfficeId, taskId, actorId, actorId, notes.trim()).run();
  return await env.DB.prepare(
    "SELECT h.*, s.name AS source_office_name, t.name AS target_office_name, task.title AS task_title FROM ai_office_handoffs h JOIN ai_offices s ON s.id = h.source_office_id JOIN ai_offices t ON t.id = h.target_office_id JOIN tasks task ON task.id = h.task_id WHERE h.id = ? AND h.owner_id = ?"
  ).bind(id, ownerId).first<Record<string, unknown>>() ?? {};
}

export async function updateAIOfficeHandoffStatus(
  env: Env, ownerId: string, actorId: string, handoffId: string, status: AIOfficeHandoffStatus
): Promise<Record<string, unknown> | null> {
  if (!["proposed", "accepted", "declined", "cancelled", "completed"].includes(status)) throw new Error("ai_office_handoff_status_invalid");
  const current = await env.DB.prepare("SELECT * FROM ai_office_handoffs WHERE id = ? AND owner_id = ?")
    .bind(handoffId, ownerId).first<Record<string, unknown> & { status: AIOfficeHandoffStatus }>();
  if (!current) return null;
  if (status !== current.status && !AIOFFICE_HANDOFF_TRANSITIONS[current.status].includes(status)) throw new Error("ai_office_handoff_transition_invalid");
  if (status !== current.status) {
    const changed = await env.DB.prepare("UPDATE ai_office_handoffs SET status = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND owner_id = ? AND status = ?")
      .bind(status, actorId, handoffId, ownerId, current.status).run();
    if ((changed.meta?.changes ?? 0) !== 1) throw new Error("ai_office_handoff_conflict");
  }
  return await env.DB.prepare(
    "SELECT h.*, s.name AS source_office_name, t.name AS target_office_name, task.title AS task_title FROM ai_office_handoffs h JOIN ai_offices s ON s.id = h.source_office_id JOIN ai_offices t ON t.id = h.target_office_id JOIN tasks task ON task.id = h.task_id WHERE h.id = ? AND h.owner_id = ?"
  ).bind(handoffId, ownerId).first<Record<string, unknown>>();
}

export async function listAIOfficeEvents(
  env: Env, ownerId: string, officeId: string
): Promise<Array<Record<string, unknown>>> {
  const result = await env.DB.prepare(
    "SELECT id, office_id, actor_id, event_type, details_json, created_at FROM ai_office_events WHERE owner_id = ? AND office_id = ? ORDER BY created_at DESC LIMIT 100"
  ).bind(ownerId, officeId).all<Record<string, unknown>>();
  return result.results.map((row) => {
    let details: unknown = {};
    try { details = JSON.parse(String(row.details_json ?? "{}")); } catch { details = {}; }
    return { ...row, details };
  });
}
