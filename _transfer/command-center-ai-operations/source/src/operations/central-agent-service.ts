import type { Env } from "../types";

export interface CentralAgentProfile {
  owner_id: string;
  display_name: string;
  operating_mode: "manual_only";
  system_boundaries_json: string;
  created_at: string;
  updated_at: string;
}
export interface CentralAgentIntakeInput {
  title: string;
  requestText: string;
  priority?: "low" | "normal" | "high" | "urgent";
  idempotencyKey: string;
}
const DEFAULT_BOUNDARIES = {
  may_create_tasks: true,
  may_read_owner_context: true,
  may_assign_agents: false,
  may_execute_agents: false,
  may_execute_automations: false,
  may_call_external_mcp: false,
  may_use_paid_ai: false
};

export async function getCentralAgentProfile(env: Env, ownerId: string): Promise<CentralAgentProfile> {
  await env.DB.prepare(
    "INSERT OR IGNORE INTO central_agent_profiles (owner_id, system_boundaries_json) VALUES (?, ?)"
  ).bind(ownerId, JSON.stringify(DEFAULT_BOUNDARIES)).run();
  const profile = await env.DB.prepare(
    "SELECT * FROM central_agent_profiles WHERE owner_id = ?"
  ).bind(ownerId).first<CentralAgentProfile>();
  if (!profile) throw new Error("central_agent_profile_unavailable");
  return profile;
}

export async function getCentralAgentContext(env: Env, ownerId: string): Promise<Record<string, unknown>> {
  const [tasks, agents, knowledge, plans, profile] = await Promise.all([
    env.DB.prepare(
      "SELECT id, title, description, status, priority, assigned_agent_id, due_at, updated_at FROM tasks WHERE owner_id = ? AND status NOT IN ('completed','cancelled') ORDER BY CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, updated_at DESC LIMIT 30"
    ).bind(ownerId).all<Record<string, unknown>>(),
    env.DB.prepare(
      "SELECT id, display_name, role, description, status, capabilities_json, operating_mode FROM agent_profiles WHERE owner_id = ? AND status <> 'archived' ORDER BY display_name LIMIT 30"
    ).bind(ownerId).all<Record<string, unknown>>(),
    env.DB.prepare(
      "SELECT id, title, description, tags_json, current_version, updated_at FROM knowledge_documents WHERE owner_id = ? AND status = 'published' ORDER BY updated_at DESC LIMIT 30"
    ).bind(ownerId).all<Record<string, unknown>>(),
    env.DB.prepare(
      "SELECT id, title, description, status, updated_at FROM orchestration_plans WHERE owner_id = ? AND status IN ('draft','ready') ORDER BY updated_at DESC LIMIT 20"
    ).bind(ownerId).all<Record<string, unknown>>(),
    getCentralAgentProfile(env, ownerId)
  ]);
  return {
    profile: {
      display_name: profile.display_name,
      operating_mode: profile.operating_mode,
      boundaries: JSON.parse(profile.system_boundaries_json)
    },
    context: {
      open_tasks: tasks.results,
      agents: agents.results.map((agent) => {
        let capabilities: unknown = [];
        try { capabilities = JSON.parse(String(agent.capabilities_json ?? "[]")); } catch { capabilities = []; }
        return { ...agent, capabilities };
      }),
      published_knowledge: knowledge.results.map((item) => {
        let tags: unknown = [];
        try { tags = JSON.parse(String(item.tags_json ?? "[]")); } catch { tags = []; }
        return { ...item, tags };
      }),
      orchestration_plans: plans.results
    },
    execution: {
      enabled: false,
      provider_calls_enabled: false,
      paid_ai_enabled: false,
      external_mcp_enabled: false,
      agent_dispatch_enabled: false,
      automation_execution_enabled: false
    }
  };
}

export async function listCentralAgentIntakes(
  env: Env, ownerId: string
): Promise<Array<Record<string, unknown>>> {
  const result = await env.DB.prepare(
    "SELECT i.id, i.request_text, i.status, i.idempotency_key, i.created_at, t.id AS task_id, t.title AS task_title, t.status AS task_status, t.priority AS task_priority FROM central_agent_intakes i LEFT JOIN tasks t ON t.id = i.task_id AND t.owner_id = i.owner_id WHERE i.owner_id = ? ORDER BY i.created_at DESC LIMIT 50"
  ).bind(ownerId).all<Record<string, unknown>>();
  return result.results;
}

export async function submitCentralAgentIntake(
  env: Env, ownerId: string, actorId: string, input: CentralAgentIntakeInput
): Promise<Record<string, unknown>> {
  const title = input.title.trim();
  const requestText = input.requestText.trim();
  const key = input.idempotencyKey.trim();
  const priority = input.priority ?? "normal";
  if (title.length < 1 || title.length > 120) throw new Error("central_agent_title_invalid");
  if (requestText.length < 1 || requestText.length > 4000) throw new Error("central_agent_request_invalid");
  if (key.length < 1 || key.length > 128) throw new Error("central_agent_idempotency_invalid");
  if (!["low", "normal", "high", "urgent"].includes(priority)) throw new Error("central_agent_priority_invalid");
  const existing = await env.DB.prepare(
    "SELECT i.id, i.request_text, i.status, i.created_at, t.id AS task_id, t.title AS task_title FROM central_agent_intakes i LEFT JOIN tasks t ON t.id = i.task_id AND t.owner_id = i.owner_id WHERE i.owner_id = ? AND i.idempotency_key = ?"
  ).bind(ownerId, key).first<Record<string, unknown>>();
  if (existing) return existing;

  const intakeId = crypto.randomUUID();
  const taskId = crypto.randomUUID();
  const eventId = crypto.randomUUID();
  const taskEventId = crypto.randomUUID();
  try {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO tasks (id, owner_id, workspace_id, title, description, status, priority) VALUES (?, ?, NULL, ?, ?, 'inbox', ?)"
      ).bind(taskId, ownerId, title, requestText, priority),
      env.DB.prepare(
        "INSERT INTO task_events (id, owner_id, task_id, actor_id, event_type, details_json) VALUES (?, ?, ?, ?, 'task.created', ?)"
      ).bind(taskEventId, ownerId, taskId, actorId, JSON.stringify({ status: "inbox", priority, source: "central_agent_intake" })),
      env.DB.prepare(
        "INSERT INTO central_agent_intakes (id, owner_id, submitted_by, request_text, task_id, idempotency_key) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind(intakeId, ownerId, actorId, requestText, taskId, key),
      env.DB.prepare(
        "INSERT INTO central_agent_events (id, owner_id, intake_id, actor_id, event_type, details_json) VALUES (?, ?, ?, ?, 'central_agent.intake.accepted', ?)"
      ).bind(eventId, ownerId, intakeId, actorId, JSON.stringify({ task_id: taskId, priority }))
    ]);
  } catch {
    const raced = await env.DB.prepare(
      "SELECT i.id, i.request_text, i.status, i.created_at, t.id AS task_id, t.title AS task_title FROM central_agent_intakes i LEFT JOIN tasks t ON t.id = i.task_id AND t.owner_id = i.owner_id WHERE i.owner_id = ? AND i.idempotency_key = ?"
    ).bind(ownerId, key).first<Record<string, unknown>>();
    if (raced) return raced;
    throw new Error("central_agent_intake_create_failed");
  }
  const intake = await env.DB.prepare(
    "SELECT i.id, i.request_text, i.status, i.created_at, t.id AS task_id, t.title AS task_title, t.status AS task_status, t.priority AS task_priority FROM central_agent_intakes i JOIN tasks t ON t.id = i.task_id AND t.owner_id = i.owner_id WHERE i.id = ? AND i.owner_id = ?"
  ).bind(intakeId, ownerId).first<Record<string, unknown>>();
  if (!intake) throw new Error("central_agent_intake_failed");
  return intake;
}
