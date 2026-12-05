import type { Env } from "../types";

export type OrchestrationStatus = "draft" | "ready" | "completed" | "cancelled";
export interface OrchestrationPlan {
  id: string;
  owner_id: string;
  title: string;
  description: string;
  status: OrchestrationStatus;
  created_by: string;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  step_count?: number;
}
export interface OrchestrationStep {
  id: string;
  plan_id: string;
  task_id: string;
  task_title: string;
  task_status: string;
  position: number;
}
export const ORCHESTRATION_STATUSES = new Set<OrchestrationStatus>(["draft", "ready", "completed", "cancelled"]);
export const ORCHESTRATION_TRANSITIONS: Record<OrchestrationStatus, readonly OrchestrationStatus[]> = {
  draft: ["ready", "cancelled"],
  ready: ["completed", "cancelled"],
  completed: [],
  cancelled: []
};
export const canTransitionOrchestrationStatus = (from: OrchestrationStatus, to: OrchestrationStatus): boolean =>
  from === to || ORCHESTRATION_TRANSITIONS[from].includes(to);

export async function listOrchestrationPlans(
  env: Env, ownerId: string
): Promise<Array<OrchestrationPlan & { steps: OrchestrationStep[] }>> {
  const plans = await env.DB.prepare(
    "SELECT p.*, COUNT(s.id) AS step_count FROM (SELECT * FROM orchestration_plans WHERE owner_id = ? ORDER BY updated_at DESC LIMIT 100) p LEFT JOIN orchestration_plan_steps s ON s.owner_id = p.owner_id AND s.plan_id = p.id GROUP BY p.id ORDER BY p.updated_at DESC"
  ).bind(ownerId).all<OrchestrationPlan>();
  if (plans.results.length === 0) return [];
  const steps = await env.DB.prepare(
    "SELECT s.id, s.plan_id, s.task_id, t.title AS task_title, t.status AS task_status, s.position FROM orchestration_plan_steps s JOIN tasks t ON t.id = s.task_id AND t.owner_id = s.owner_id WHERE s.owner_id = ? AND s.plan_id IN (SELECT id FROM orchestration_plans WHERE owner_id = ? ORDER BY updated_at DESC LIMIT 100) ORDER BY s.plan_id, s.position"
  ).bind(ownerId, ownerId).all<OrchestrationStep>();
  const grouped = new Map<string, OrchestrationStep[]>();
  for (const step of steps.results) {
    const items = grouped.get(step.plan_id) ?? [];
    items.push(step);
    grouped.set(step.plan_id, items);
  }
  return plans.results.map((plan) => ({ ...plan, steps: grouped.get(plan.id) ?? [] }));
}

export async function createOrchestrationPlan(
  env: Env, ownerId: string, actorId: string, titleInput: string,
  descriptionInput: string, taskIdsInput: string[]
): Promise<OrchestrationPlan> {
  const title = titleInput.trim();
  const description = descriptionInput.trim();
  const taskIds = [...new Set(taskIdsInput.map((id) => id.trim()).filter(Boolean))];
  if (title.length < 1 || title.length > 120) throw new Error("orchestration_title_invalid");
  if (description.length > 2000) throw new Error("orchestration_description_invalid");
  if (taskIds.length < 1 || taskIds.length > 50 || taskIds.length !== taskIdsInput.length) {
    throw new Error("orchestration_tasks_invalid");
  }
  const placeholders = taskIds.map(() => "?").join(",");
  const tasks = await env.DB.prepare(
    "SELECT id, title, status FROM tasks WHERE owner_id = ? AND id IN (" + placeholders + ")"
  ).bind(ownerId, ...taskIds).all<{ id: string; title: string; status: string }>();
  if (tasks.results.length !== taskIds.length) throw new Error("orchestration_task_not_found");
  const id = crypto.randomUUID();
  const statements = [
    env.DB.prepare(
      "INSERT INTO orchestration_plans (id, owner_id, title, description, status, created_by) VALUES (?, ?, ?, ?, 'draft', ?)"
    ).bind(id, ownerId, title, description, actorId),
    ...taskIds.map((taskId, position) => env.DB.prepare(
      "INSERT INTO orchestration_plan_steps (id, owner_id, plan_id, task_id, position) VALUES (?, ?, ?, ?, ?)"
    ).bind(crypto.randomUUID(), ownerId, id, taskId, position)),
    env.DB.prepare(
      "INSERT INTO orchestration_events (id, owner_id, plan_id, actor_id, event_type, details_json) VALUES (?, ?, ?, ?, 'orchestration.plan.created', ?)"
    ).bind(crypto.randomUUID(), ownerId, id, actorId, JSON.stringify({ task_count: taskIds.length, status: "draft" }))
  ];
  await env.DB.batch(statements);
  const plan = await env.DB.prepare(
    "SELECT * FROM orchestration_plans WHERE id = ? AND owner_id = ?"
  ).bind(id, ownerId).first<OrchestrationPlan>();
  if (!plan) throw new Error("orchestration_create_failed");
  return plan;
}

async function validatePlanReadiness(env: Env, ownerId: string, planId: string): Promise<void> {
  const steps = await env.DB.prepare(
    "SELECT s.task_id, s.position, t.status FROM orchestration_plan_steps s JOIN tasks t ON t.id = s.task_id WHERE s.owner_id = ? AND s.plan_id = ? AND t.owner_id = ? ORDER BY s.position"
  ).bind(ownerId, planId, ownerId).all<{ task_id: string; position: number; status: string }>();
  if (steps.results.length === 0) throw new Error("orchestration_plan_empty");
  const positions = new Map(steps.results.map((step) => [step.task_id, step.position]));
  if (steps.results.some((step) => step.status === "cancelled")) throw new Error("orchestration_task_cancelled");
  const taskIds = steps.results.map((step) => step.task_id);
  const placeholders = taskIds.map(() => "?").join(",");
  const dependencies = await env.DB.prepare(
    "SELECT d.task_id, d.depends_on_task_id, blocker.status AS blocker_status FROM task_dependencies d JOIN tasks blocker ON blocker.id = d.depends_on_task_id WHERE d.owner_id = ? AND d.task_id IN (" + placeholders + ") AND blocker.owner_id = ?"
  ).bind(ownerId, ...taskIds, ownerId).all<{ task_id: string; depends_on_task_id: string; blocker_status: string }>();
  for (const dependency of dependencies.results) {
    const currentPosition = positions.get(dependency.task_id);
    const dependencyPosition = positions.get(dependency.depends_on_task_id);
    if (dependencyPosition !== undefined && currentPosition !== undefined) {
      if (dependencyPosition >= currentPosition) throw new Error("orchestration_dependency_order_invalid");
    } else if (dependency.blocker_status !== "completed") {
      throw new Error("orchestration_external_dependency_unresolved");
    }
  }
}

export async function updateOrchestrationPlanStatus(
  env: Env, ownerId: string, actorId: string, planId: string, status: OrchestrationStatus
): Promise<OrchestrationPlan | null> {
  if (!ORCHESTRATION_STATUSES.has(status)) throw new Error("orchestration_status_invalid");
  const current = await env.DB.prepare(
    "SELECT * FROM orchestration_plans WHERE id = ? AND owner_id = ?"
  ).bind(planId, ownerId).first<OrchestrationPlan>();
  if (!current) return null;
  if (!canTransitionOrchestrationStatus(current.status, status)) throw new Error("orchestration_transition_invalid");
  if (status === "ready") await validatePlanReadiness(env, ownerId, planId);
  if (status === "completed") {
    const pending = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM orchestration_plan_steps s JOIN tasks t ON t.id = s.task_id WHERE s.owner_id = ? AND s.plan_id = ? AND t.owner_id = ? AND t.status <> 'completed'"
    ).bind(ownerId, planId, ownerId).first<{ count: number }>();
    if ((pending?.count ?? 0) > 0) throw new Error("orchestration_tasks_incomplete");
  }
  if (status !== current.status) {
    const eventId = crypto.randomUUID();
    const results = await env.DB.batch([
      env.DB.prepare(
        "UPDATE orchestration_plans SET status = ?, updated_at = CURRENT_TIMESTAMP, completed_at = CASE WHEN ? = 'completed' THEN CURRENT_TIMESTAMP ELSE completed_at END WHERE id = ? AND owner_id = ? AND status = ?"
      ).bind(status, status, planId, ownerId, current.status),
      env.DB.prepare(
        "INSERT INTO orchestration_events (id, owner_id, plan_id, actor_id, event_type, details_json) SELECT ?, ?, ?, ?, 'orchestration.plan.status.changed', ? WHERE changes() = 1"
      ).bind(eventId, ownerId, planId, actorId, JSON.stringify({ from: current.status, to: status }))
    ]);
    if ((results[0]?.meta?.changes ?? 0) !== 1) throw new Error("orchestration_status_conflict");
  }
  return await env.DB.prepare(
    "SELECT * FROM orchestration_plans WHERE id = ? AND owner_id = ?"
  ).bind(planId, ownerId).first<OrchestrationPlan>();
}

export async function listOrchestrationEvents(
  env: Env, ownerId: string, planId: string
): Promise<Array<Record<string, unknown>>> {
  const result = await env.DB.prepare(
    "SELECT id, plan_id, actor_id, event_type, details_json, created_at FROM orchestration_events WHERE owner_id = ? AND plan_id = ? ORDER BY created_at DESC LIMIT 100"
  ).bind(ownerId, planId).all<Record<string, unknown>>();
  return result.results.map((row) => {
    let details: unknown = {};
    try { details = JSON.parse(String(row.details_json ?? "{}")); } catch { details = {}; }
    return { ...row, details };
  });
}
