import type { Env } from "../types";

export type AgentStatus = "draft" | "available" | "paused" | "archived";
export type AgentType = "ai" | "human" | "system";
export type AgentOperatingMode = "manual_only" | "approval_required";
export type AssignmentStatus = "proposed" | "accepted" | "declined" | "cancelled" | "completed";

export interface AgentRecord {
  id: string;
  owner_id: string;
  display_name: string;
  role: string;
  description: string;
  agent_type: AgentType;
  status: AgentStatus;
  provider_key: string | null;
  model_key: string | null;
  capabilities_json: string;
  operating_mode: AgentOperatingMode;
  created_at: string;
  updated_at: string;
}

export interface CreateAgentInput {
  displayName: string;
  role: string;
  description?: string;
  agentType?: AgentType;
  providerKey?: string | null;
  modelKey?: string | null;
  capabilities?: string[];
  operatingMode?: AgentOperatingMode;
}

export const AGENT_STATUSES = new Set<AgentStatus>(["draft", "available", "paused", "archived"]);
export const AGENT_TYPES = new Set<AgentType>(["ai", "human", "system"]);
export const AGENT_OPERATING_MODES = new Set<AgentOperatingMode>(["manual_only", "approval_required"]);
export const ASSIGNMENT_STATUSES = new Set<AssignmentStatus>(["proposed", "accepted", "declined", "cancelled", "completed"]);
export const ASSIGNMENT_TRANSITIONS: Record<AssignmentStatus, readonly AssignmentStatus[]> = {
  proposed: ["accepted", "declined", "cancelled"],
  accepted: ["completed", "cancelled"],
  declined: [],
  cancelled: [],
  completed: []
};

export const AGENT_STATUS_TRANSITIONS: Record<AgentStatus, readonly AgentStatus[]> = {
  draft: ["available", "paused", "archived"],
  available: ["paused", "archived"],
  paused: ["available", "archived"],
  archived: []
};
export const canTransitionAgentStatus = (from: AgentStatus, to: AgentStatus): boolean => from === to || AGENT_STATUS_TRANSITIONS[from].includes(to);
export const canTransitionAssignmentStatus = (from: AssignmentStatus, to: AssignmentStatus): boolean => from === to || ASSIGNMENT_TRANSITIONS[from].includes(to);

const appendAgentEvent = async (
  env: Env, ownerId: string, actorId: string, agentId: string,
  eventType: string, details: Record<string, unknown>, taskId: string | null = null, assignmentId: string | null = null
): Promise<void> => {
  await env.DB.prepare(
    "INSERT INTO agent_events (id, owner_id, agent_id, task_id, assignment_id, actor_id, event_type, details_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), ownerId, agentId, taskId, assignmentId, actorId, eventType, JSON.stringify(details)).run();
};

export async function listAgents(env: Env, ownerId: string): Promise<AgentRecord[]> {
  const result = await env.DB.prepare(
    "SELECT * FROM agent_profiles WHERE owner_id = ? ORDER BY CASE status WHEN 'available' THEN 0 WHEN 'draft' THEN 1 WHEN 'paused' THEN 2 ELSE 3 END, display_name"
  ).bind(ownerId).all<AgentRecord>();
  return result.results;
}

export async function createAgent(
  env: Env, ownerId: string, actorId: string, input: CreateAgentInput
): Promise<AgentRecord> {
  const displayName = input.displayName.trim();
  const role = input.role.trim();
  const description = (input.description ?? "").trim();
  const agentType = input.agentType ?? "ai";
  const operatingMode = input.operatingMode ?? "manual_only";
  const providerKey = input.providerKey?.trim() || null;
  const modelKey = input.modelKey?.trim() || null;
  const capabilities = Array.isArray(input.capabilities)
    ? [...new Set(input.capabilities.map((item) => item.trim()).filter(Boolean))].slice(0, 20)
    : [];
  if (displayName.length < 1 || displayName.length > 100) throw new Error("agent_name_invalid");
  if (role.length < 1 || role.length > 80) throw new Error("agent_role_invalid");
  if (description.length > 2000) throw new Error("agent_description_invalid");
  if (!AGENT_TYPES.has(agentType)) throw new Error("agent_type_invalid");
  if (!AGENT_OPERATING_MODES.has(operatingMode)) throw new Error("agent_mode_invalid");
  if (providerKey && !/^[a-z0-9][a-z0-9_-]{0,39}$/i.test(providerKey)) throw new Error("agent_provider_invalid");
  if (modelKey && !/^[a-z0-9][a-z0-9._:/-]{0,99}$/i.test(modelKey)) throw new Error("agent_model_invalid");
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO agent_profiles (id, owner_id, display_name, role, description, agent_type, provider_key, model_key, capabilities_json, operating_mode) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, ownerId, displayName, role, description, agentType, providerKey, modelKey, JSON.stringify(capabilities), operatingMode).run();
  await appendAgentEvent(env, ownerId, actorId, id, "agent.created", {
    agent_type: agentType, status: "draft", operating_mode: operatingMode, capabilities
  });
  const agent = await env.DB.prepare("SELECT * FROM agent_profiles WHERE id = ? AND owner_id = ?")
    .bind(id, ownerId).first<AgentRecord>();
  if (!agent) throw new Error("agent_create_failed");
  return agent;
}

export async function updateAgentStatus(
  env: Env, ownerId: string, actorId: string, agentId: string, status: AgentStatus
): Promise<AgentRecord | null> {
  if (!AGENT_STATUSES.has(status)) throw new Error("agent_status_invalid");
  const current = await env.DB.prepare("SELECT * FROM agent_profiles WHERE id = ? AND owner_id = ?")
    .bind(agentId, ownerId).first<AgentRecord>();
  if (!current) return null;
  if (!canTransitionAgentStatus(current.status, status)) throw new Error("agent_status_transition_invalid");
  if (status !== current.status) {
    await env.DB.prepare(
      "UPDATE agent_profiles SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND owner_id = ?"
    ).bind(status, agentId, ownerId).run();
    await appendAgentEvent(env, ownerId, actorId, agentId, "agent.status.changed", { from: current.status, to: status });
  }
  return await env.DB.prepare("SELECT * FROM agent_profiles WHERE id = ? AND owner_id = ?")
    .bind(agentId, ownerId).first<AgentRecord>();
}

export async function listAgentAssignments(
  env: Env, ownerId: string, taskId?: string
): Promise<Array<Record<string, unknown>>> {
  const result = taskId
    ? await env.DB.prepare(
      "SELECT x.id, x.task_id, x.agent_id, a.display_name AS agent_name, x.status, x.notes, x.assigned_by, x.created_at, x.updated_at FROM agent_assignments x JOIN tasks t ON t.id = x.task_id JOIN agent_profiles a ON a.id = x.agent_id WHERE x.owner_id = ? AND x.task_id = ? AND t.owner_id = ? AND a.owner_id = ? ORDER BY x.created_at DESC"
    ).bind(ownerId, taskId, ownerId, ownerId).all<Record<string, unknown>>()
    : await env.DB.prepare(
      "SELECT x.id, x.task_id, x.agent_id, a.display_name AS agent_name, x.status, x.notes, x.assigned_by, x.created_at, x.updated_at FROM agent_assignments x JOIN tasks t ON t.id = x.task_id JOIN agent_profiles a ON a.id = x.agent_id WHERE x.owner_id = ? AND t.owner_id = ? AND a.owner_id = ? ORDER BY x.created_at DESC LIMIT 100"
    ).bind(ownerId, ownerId, ownerId).all<Record<string, unknown>>();
  return result.results;
}

export async function assignAgentToTask(
  env: Env, ownerId: string, actorId: string, taskId: string, agentId: string, notes = ""
): Promise<Record<string, unknown>> {
  const [task, agent] = await Promise.all([
    env.DB.prepare("SELECT id, status FROM tasks WHERE id = ? AND owner_id = ?").bind(taskId, ownerId).first<{ id: string; status: string }>(),
    env.DB.prepare("SELECT id, status FROM agent_profiles WHERE id = ? AND owner_id = ?").bind(agentId, ownerId).first<{ id: string; status: AgentStatus }>()
  ]);
  if (!task || !agent) throw new Error("agent_assignment_target_not_found");
  if (task.status === "completed" || task.status === "cancelled") throw new Error("agent_assignment_task_terminal");
  if (agent.status !== "available") throw new Error("agent_not_available");
  const open = await env.DB.prepare(
    "SELECT id FROM agent_assignments WHERE owner_id = ? AND task_id = ? AND status IN ('proposed','accepted')"
  ).bind(ownerId, taskId).first<{ id: string }>();
  if (open) throw new Error("task_already_assigned");
  const assignmentId = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO agent_assignments (id, owner_id, task_id, agent_id, status, assigned_by, updated_by, notes) VALUES (?, ?, ?, ?, 'proposed', ?, ?, ?)"
  ).bind(assignmentId, ownerId, taskId, agentId, actorId, actorId, notes.trim().slice(0, 1000)).run();
  const assignment = await env.DB.prepare(
    "SELECT x.id, x.task_id, x.agent_id, a.display_name AS agent_name, x.status, x.notes, x.assigned_by, x.created_at, x.updated_at FROM agent_assignments x JOIN agent_profiles a ON a.id = x.agent_id WHERE x.id = ? AND x.owner_id = ? AND a.owner_id = ?"
  ).bind(assignmentId, ownerId, ownerId).first<Record<string, unknown>>();
  if (!assignment) throw new Error("agent_assignment_failed");
  return assignment;
}

export async function updateAgentAssignment(
  env: Env, ownerId: string, actorId: string, assignmentId: string, status: AssignmentStatus
): Promise<Record<string, unknown> | null> {
  if (!ASSIGNMENT_STATUSES.has(status)) throw new Error("agent_assignment_status_invalid");
  const current = await env.DB.prepare(
    "SELECT id, task_id, agent_id, status FROM agent_assignments WHERE id = ? AND owner_id = ?"
  ).bind(assignmentId, ownerId).first<{ id: string; task_id: string; agent_id: string; status: AssignmentStatus }>();
  if (!current) return null;
  if (status !== current.status && !canTransitionAssignmentStatus(current.status, status)) {
    throw new Error("agent_assignment_transition_invalid");
  }
  if (status !== current.status) {
    await env.DB.prepare(
      "UPDATE agent_assignments SET status = ?, updated_at = CURRENT_TIMESTAMP, updated_by = ? WHERE id = ? AND owner_id = ?"
    ).bind(status, actorId, assignmentId, ownerId).run();
  }
  return await env.DB.prepare(
    "SELECT x.id, x.task_id, x.agent_id, a.display_name AS agent_name, x.status, x.notes, x.assigned_by, x.created_at, x.updated_at FROM agent_assignments x JOIN agent_profiles a ON a.id = x.agent_id WHERE x.id = ? AND x.owner_id = ? AND a.owner_id = ?"
  ).bind(assignmentId, ownerId, ownerId).first<Record<string, unknown>>();
}

export async function listAgentEvents(
  env: Env, ownerId: string
): Promise<Array<Record<string, unknown>>> {
  const result = await env.DB.prepare(
    "SELECT id, agent_id, task_id, assignment_id, actor_id, event_type, details_json, created_at FROM agent_events WHERE owner_id = ? ORDER BY created_at DESC, id DESC LIMIT 100"
  ).bind(ownerId).all<Record<string, unknown>>();
  return result.results.map((row) => {
    let details: unknown = {};
    try { details = JSON.parse(String(row.details_json ?? "{}")); } catch { details = {}; }
    return { ...row, details };
  });
}
