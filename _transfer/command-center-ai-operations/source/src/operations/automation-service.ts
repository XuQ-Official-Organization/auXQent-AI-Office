import type { Env } from "../types";

export type AutomationWorkflowStatus = "draft" | "ready" | "paused" | "archived";
export type AutomationTriggerType = "manual" | "schedule" | "event";
export type AutomationRisk = "read" | "internal_write" | "provider_write" | "external_execution" | "paid_ai";
export const AUTOMATION_WORKFLOW_TRANSITIONS: Record<AutomationWorkflowStatus, readonly AutomationWorkflowStatus[]> = {
  draft: ["ready", "paused", "archived"], ready: ["paused", "archived"],
  paused: ["ready", "archived"], archived: []
};
export const canTransitionAutomationWorkflow = (from: AutomationWorkflowStatus, to: AutomationWorkflowStatus): boolean =>
  from === to || AUTOMATION_WORKFLOW_TRANSITIONS[from].includes(to);

const ACTION_RISKS: Record<string, AutomationRisk> = {
  "task.create": "internal_write",
  "task.update": "internal_write",
  "agent.assign": "internal_write",
  "approval.request": "internal_write",
  "orchestrator.plan": "internal_write",
  "knowledge.read": "read",
  "provider.read": "read",
  "provider.write": "provider_write",
  "mcp.call": "external_execution",
  "ai.invoke_paid": "paid_ai"
};
export interface AutomationStepInput {
  action_type: string;
  payload?: Record<string, unknown>;
  condition?: Record<string, unknown>;
  timeout_ms?: number;
  retry_limit?: number;
}
interface NormalizedStep {
  action_type: string;
  risk_level: AutomationRisk;
  payload: Record<string, unknown>;
  condition: Record<string, unknown>;
  timeout_ms: number;
  retry_limit: number;
}
const normalizeSteps = (input: AutomationStepInput[]): NormalizedStep[] => {
  if (!Array.isArray(input) || input.length < 1 || input.length > 25) throw new Error("automation_steps_invalid");
  return input.map((step) => {
    if (!step || typeof step.action_type !== "string" || !Object.hasOwn(ACTION_RISKS, step.action_type)) {
      throw new Error("automation_action_invalid");
    }
    const payload = step.payload && typeof step.payload === "object" && !Array.isArray(step.payload) ? step.payload : {};
    const condition = step.condition && typeof step.condition === "object" && !Array.isArray(step.condition) ? step.condition : {};
    if (JSON.stringify(payload).length > 4000 || JSON.stringify(condition).length > 1000) throw new Error("automation_step_payload_invalid");
    const timeout = step.timeout_ms ?? 30000;
    const retries = step.retry_limit ?? 0;
    if (!Number.isInteger(timeout) || timeout < 100 || timeout > 120000) throw new Error("automation_timeout_invalid");
    if (!Number.isInteger(retries) || retries < 0 || retries > 3) throw new Error("automation_retry_invalid");
    return {
      action_type: step.action_type,
      risk_level: ACTION_RISKS[step.action_type]!,
      payload,
      condition,
      timeout_ms: timeout,
      retry_limit: retries
    };
  });
};
const validateAutomationReferences = async (env: Env, ownerId: string, steps: NormalizedStep[]): Promise<void> => {
  for (const step of steps) {
    const payload = step.payload;
    if (step.action_type === "task.create") {
      const title = payload.title;
      if (typeof title !== "string" || title.trim().length < 1 || title.trim().length > 120) {
        throw new Error("automation_task_title_invalid");
      }
    }
    if (step.action_type === "task.update") {
      const taskId = payload.task_id;
      if (typeof taskId !== "string" || !taskId.trim()) throw new Error("automation_task_reference_invalid");
      const task = await env.DB.prepare("SELECT id FROM tasks WHERE id = ? AND owner_id = ?")
        .bind(taskId, ownerId).first<{ id: string }>();
      if (!task) throw new Error("automation_task_not_found");
    }
    if (step.action_type === "agent.assign") {
      const taskId = payload.task_id;
      const agentId = payload.agent_id;
      if (typeof taskId !== "string" || !taskId.trim() || typeof agentId !== "string" || !agentId.trim()) {
        throw new Error("automation_assignment_reference_invalid");
      }
      const [task, agent] = await Promise.all([
        env.DB.prepare("SELECT id FROM tasks WHERE id = ? AND owner_id = ?").bind(taskId, ownerId).first<{ id: string }>(),
        env.DB.prepare("SELECT id FROM agent_profiles WHERE id = ? AND owner_id = ? AND status = 'available'").bind(agentId, ownerId).first<{ id: string }>()
      ]);
      if (!task) throw new Error("automation_task_not_found");
      if (!agent) throw new Error("automation_agent_not_available");
    }
    if (step.action_type === "orchestrator.plan") {
      const planId = payload.plan_id;
      if (typeof planId !== "string" || !planId.trim()) throw new Error("automation_plan_reference_invalid");
      const plan = await env.DB.prepare("SELECT id FROM orchestration_plans WHERE id = ? AND owner_id = ? AND status IN ('draft','ready')")
        .bind(planId, ownerId).first<{ id: string }>();
      if (!plan) throw new Error("automation_plan_not_found");
    }
    if (step.action_type === "approval.request" && payload.task_id !== undefined) {
      if (typeof payload.task_id !== "string" || !payload.task_id.trim()) throw new Error("automation_task_reference_invalid");
      const task = await env.DB.prepare("SELECT id FROM tasks WHERE id = ? AND owner_id = ?")
        .bind(payload.task_id, ownerId).first<{ id: string }>();
      if (!task) throw new Error("automation_task_not_found");
    }
  }
};

const appendAutomationEvent = async (
  env: Env, ownerId: string, workflowId: string, actorId: string,
  eventType: string, details: Record<string, unknown>, runId: string | null = null
): Promise<void> => {
  await env.DB.prepare(
    "INSERT INTO automation_events (id, owner_id, workflow_id, run_id, actor_id, event_type, details_json) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), ownerId, workflowId, runId, actorId, eventType, JSON.stringify(details)).run();
};

export async function createAutomationWorkflow(
  env: Env, ownerId: string, actorId: string,
  input: { name: string; description?: string; steps: AutomationStepInput[] }
): Promise<Record<string, unknown>> {
  const name = input.name.trim();
  const description = (input.description ?? "").trim();
  if (name.length < 1 || name.length > 120) throw new Error("automation_name_invalid");
  if (description.length > 2000) throw new Error("automation_description_invalid");
  const steps = normalizeSteps(input.steps);
  await validateAutomationReferences(env, ownerId, steps);
  const definition = { schema_version: 1, steps };
  const definitionJson = JSON.stringify(definition);
  const definitionHash = await hashDefinition(definitionJson);
  const workflowId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO automation_workflows (id, owner_id, name, description, status, current_version, created_by) VALUES (?, ?, ?, ?, 'draft', 1, ?)"
    ).bind(workflowId, ownerId, name, description, actorId),
    env.DB.prepare(
      "INSERT INTO automation_versions (id, owner_id, workflow_id, version_number, definition_json, definition_hash, created_by) VALUES (?, ?, ?, 1, ?, ?, ?)"
    ).bind(versionId, ownerId, workflowId, definitionJson, definitionHash, actorId),
    env.DB.prepare(
      "INSERT INTO automation_triggers (id, owner_id, workflow_id, trigger_type, config_json, enabled, created_by) VALUES (?, ?, ?, 'manual', '{}', 0, ?)"
    ).bind(crypto.randomUUID(), ownerId, workflowId, actorId)
  ]);
  await appendAutomationEvent(env, ownerId, workflowId, actorId, "automation.workflow.created", { version: 1, step_count: steps.length });
  const workflow = await env.DB.prepare("SELECT * FROM automation_workflows WHERE id = ? AND owner_id = ?")
    .bind(workflowId, ownerId).first<Record<string, unknown>>();
  if (!workflow) throw new Error("automation_create_failed");
  return workflow;
}

async function hashDefinition(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function createAutomationVersion(
  env: Env, ownerId: string, actorId: string, workflowId: string, stepInputs: AutomationStepInput[]
): Promise<Record<string, unknown>> {
  const workflow = await env.DB.prepare(
    "SELECT current_version, status FROM automation_workflows WHERE id = ? AND owner_id = ?"
  ).bind(workflowId, ownerId).first<{ current_version: number; status: AutomationWorkflowStatus }>();
  if (!workflow) throw new Error("automation_workflow_not_found");
  if (!["draft", "paused"].includes(workflow.status)) throw new Error("automation_version_requires_paused_workflow");
  const steps = normalizeSteps(stepInputs);
  await validateAutomationReferences(env, ownerId, steps);
  const definitionJson = JSON.stringify({ schema_version: 1, steps });
  const definitionHash = await hashDefinition(definitionJson);
  const nextVersion = workflow.current_version + 1;
  const versionId = crypto.randomUUID();
  const results = await env.DB.batch([
    env.DB.prepare(
      "UPDATE automation_workflows SET current_version = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND owner_id = ? AND current_version = ? AND status IN ('draft','paused')"
    ).bind(nextVersion, workflowId, ownerId, workflow.current_version),
    env.DB.prepare(
      "INSERT INTO automation_versions (id, owner_id, workflow_id, version_number, definition_json, definition_hash, created_by) SELECT ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1"
    ).bind(versionId, ownerId, workflowId, nextVersion, definitionJson, definitionHash, actorId),
    env.DB.prepare(
      "INSERT INTO automation_events (id, owner_id, workflow_id, actor_id, event_type, details_json) SELECT ?, ?, ?, ?, 'automation.workflow.version.created', ? WHERE changes() = 1"
    ).bind(crypto.randomUUID(), ownerId, workflowId, actorId, JSON.stringify({ version: nextVersion, step_count: steps.length }))
  ]);
  if ((results[0]?.meta?.changes ?? 0) !== 1) throw new Error("automation_version_conflict");
  return await env.DB.prepare(
    "SELECT * FROM automation_versions WHERE id = ? AND owner_id = ? AND workflow_id = ?"
  ).bind(versionId, ownerId, workflowId).first<Record<string, unknown>>() ?? {};
}

export async function listAutomationWorkflows(env: Env, ownerId: string): Promise<Array<Record<string, unknown>>> {
  const result = await env.DB.prepare(
    "SELECT w.*, v.definition_json, v.definition_hash, (SELECT COUNT(*) FROM automation_runs r WHERE r.owner_id = w.owner_id AND r.workflow_id = w.id) AS run_count, (SELECT COUNT(*) FROM automation_triggers t WHERE t.owner_id = w.owner_id AND t.workflow_id = w.id AND t.enabled = 1) AS enabled_trigger_count FROM automation_workflows w JOIN automation_versions v ON v.owner_id = w.owner_id AND v.workflow_id = w.id AND v.version_number = w.current_version WHERE w.owner_id = ? ORDER BY w.updated_at DESC LIMIT 100"
  ).bind(ownerId).all<Record<string, unknown>>();
  return result.results;
}

export async function updateAutomationWorkflowStatus(
  env: Env, ownerId: string, actorId: string, workflowId: string, status: AutomationWorkflowStatus
): Promise<Record<string, unknown> | null> {
  if (!["draft", "ready", "paused", "archived"].includes(status)) throw new Error("automation_status_invalid");
  const current = await env.DB.prepare("SELECT status FROM automation_workflows WHERE id = ? AND owner_id = ?")
    .bind(workflowId, ownerId).first<{ status: AutomationWorkflowStatus }>();
  if (!current) return null;
  if (status !== current.status && !canTransitionAutomationWorkflow(current.status, status)) throw new Error("automation_status_transition_invalid");
  if (status !== current.status) {
    const result = await env.DB.prepare("UPDATE automation_workflows SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND owner_id = ? AND status = ?")
      .bind(status, workflowId, ownerId, current.status).run();
    if ((result.meta?.changes ?? 0) !== 1) throw new Error("automation_status_conflict");
    await appendAutomationEvent(env, ownerId, workflowId, actorId, "automation.workflow.status.changed", { from: current.status, to: status });
  }
  return await env.DB.prepare("SELECT * FROM automation_workflows WHERE id = ? AND owner_id = ?")
    .bind(workflowId, ownerId).first<Record<string, unknown>>();
}

export async function createAutomationTrigger(
  env: Env, ownerId: string, actorId: string, workflowId: string,
  triggerType: AutomationTriggerType, config: Record<string, unknown>
): Promise<Record<string, unknown>> {
  if (!["manual", "schedule", "event"].includes(triggerType)) throw new Error("automation_trigger_invalid");
  if (JSON.stringify(config).length > 2000) throw new Error("automation_trigger_config_invalid");
  const workflow = await env.DB.prepare("SELECT id FROM automation_workflows WHERE id = ? AND owner_id = ?")
    .bind(workflowId, ownerId).first<{ id: string }>();
  if (!workflow) throw new Error("automation_workflow_not_found");
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO automation_triggers (id, owner_id, workflow_id, trigger_type, config_json, enabled, created_by) VALUES (?, ?, ?, ?, ?, 0, ?)"
  ).bind(id, ownerId, workflowId, triggerType, JSON.stringify(config), actorId).run();
  await appendAutomationEvent(env, ownerId, workflowId, actorId, "automation.trigger.created", { trigger_id: id, trigger_type: triggerType, enabled: false });
  return await env.DB.prepare("SELECT * FROM automation_triggers WHERE id = ? AND owner_id = ?")
    .bind(id, ownerId).first<Record<string, unknown>>() ?? {};
}

export async function planAutomationRun(
  env: Env, ownerId: string, actorId: string, workflowId: string, idempotencyKey: string
): Promise<Record<string, unknown>> {
  const key = idempotencyKey.trim();
  if (key.length < 1 || key.length > 128) throw new Error("automation_idempotency_invalid");
  const existing = await env.DB.prepare(
    "SELECT * FROM automation_runs WHERE owner_id = ? AND idempotency_key = ?"
  ).bind(ownerId, key).first<Record<string, unknown>>();
  if (existing) {
    if (existing.workflow_id !== workflowId) throw new Error("automation_idempotency_conflict");
    return existing;
  }
  const workflow = await env.DB.prepare(
    "SELECT w.id, w.status, w.current_version, v.id AS version_id, v.definition_json FROM automation_workflows w JOIN automation_versions v ON v.owner_id = w.owner_id AND v.workflow_id = w.id AND v.version_number = w.current_version WHERE w.id = ? AND w.owner_id = ?"
  ).bind(workflowId, ownerId).first<{ id: string; status: AutomationWorkflowStatus; current_version: number; version_id: string; definition_json: string }>();
  if (!workflow) throw new Error("automation_workflow_not_found");
  if (workflow.status !== "ready") throw new Error("automation_workflow_not_ready");
  let parsed: { steps?: AutomationStepInput[] };
  try { parsed = JSON.parse(workflow.definition_json); } catch { throw new Error("automation_definition_invalid"); }
  const steps = normalizeSteps(parsed.steps ?? []);
  await validateAutomationReferences(env, ownerId, steps);
  const requiresApproval = steps.some((step) => step.risk_level !== "read");
  const runId = crypto.randomUUID();
  const statements = [
    env.DB.prepare(
      "INSERT INTO automation_runs (id, owner_id, workflow_id, version_id, version_number, status, execution_mode, idempotency_key, step_count, requires_approval, created_by) VALUES (?, ?, ?, ?, ?, 'planned', 'dry_run', ?, ?, ?, ?)"
    ).bind(runId, ownerId, workflowId, workflow.version_id, workflow.current_version, key, steps.length, requiresApproval ? 1 : 0, actorId),
    ...steps.map((step, index) => env.DB.prepare(
      "INSERT INTO automation_run_steps (id, owner_id, run_id, step_number, action_type, risk_level, timeout_ms, retry_limit, condition_json, payload_json, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(crypto.randomUUID(), ownerId, runId, index + 1, step.action_type, step.risk_level, step.timeout_ms, step.retry_limit,
      JSON.stringify(step.condition), JSON.stringify(step.payload), step.risk_level === "read" ? "planned" : "blocked")),
    env.DB.prepare(
      "INSERT INTO automation_events (id, owner_id, workflow_id, run_id, actor_id, event_type, details_json) VALUES (?, ?, ?, ?, ?, 'automation.run.planned', ?)"
    ).bind(crypto.randomUUID(), ownerId, workflowId, runId, actorId, JSON.stringify({ step_count: steps.length, requires_approval: requiresApproval, execution_mode: "dry_run" }))
  ];
  try { await env.DB.batch(statements); }
  catch {
    const raced = await env.DB.prepare("SELECT * FROM automation_runs WHERE owner_id = ? AND idempotency_key = ?")
      .bind(ownerId, key).first<Record<string, unknown>>();
    if (raced && raced.workflow_id === workflowId) return raced;
    if (raced) throw new Error("automation_idempotency_conflict");
    throw new Error("automation_run_plan_failed");
  }
  return await env.DB.prepare("SELECT * FROM automation_runs WHERE id = ? AND owner_id = ?")
    .bind(runId, ownerId).first<Record<string, unknown>>() ?? {};
}

export async function listAutomationVersions(
  env: Env, ownerId: string, workflowId: string
): Promise<Array<Record<string, unknown>>> {
  const result = await env.DB.prepare(
    "SELECT id, workflow_id, version_number, definition_json, definition_hash, created_by, created_at FROM automation_versions WHERE owner_id = ? AND workflow_id = ? ORDER BY version_number DESC LIMIT 50"
  ).bind(ownerId, workflowId).all<Record<string, unknown>>();
  return result.results;
}

export async function listAutomationRuns(
  env: Env, ownerId: string, workflowId: string
): Promise<Array<Record<string, unknown>>> {
  const result = await env.DB.prepare(
    "SELECT * FROM automation_runs WHERE owner_id = ? AND workflow_id = ? ORDER BY created_at DESC LIMIT 50"
  ).bind(ownerId, workflowId).all<Record<string, unknown>>();
  return result.results;
}

export async function listAutomationRunSteps(
  env: Env, ownerId: string, runId: string
): Promise<Array<Record<string, unknown>>> {
  const result = await env.DB.prepare(
    "SELECT * FROM automation_run_steps WHERE owner_id = ? AND run_id = ? ORDER BY step_number"
  ).bind(ownerId, runId).all<Record<string, unknown>>();
  return result.results;
}

export async function cancelAutomationRun(
  env: Env, ownerId: string, actorId: string, runId: string
): Promise<Record<string, unknown> | null> {
  const current = await env.DB.prepare("SELECT * FROM automation_runs WHERE id = ? AND owner_id = ?")
    .bind(runId, ownerId).first<Record<string, unknown> & { status: "planned" | "cancelled"; workflow_id: string }>();
  if (!current) return null;
  if (current.status === "cancelled") return current;
  const result = await env.DB.prepare("UPDATE automation_runs SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND owner_id = ? AND status = 'planned'")
    .bind(runId, ownerId).run();
  if ((result.meta?.changes ?? 0) !== 1) throw new Error("automation_run_status_conflict");
  await appendAutomationEvent(env, ownerId, current.workflow_id, actorId, "automation.run.cancelled", {}, runId);
  return await env.DB.prepare("SELECT * FROM automation_runs WHERE id = ? AND owner_id = ?")
    .bind(runId, ownerId).first<Record<string, unknown>>();
}
