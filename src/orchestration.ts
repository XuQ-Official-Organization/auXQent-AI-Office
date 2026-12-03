import { validateTaskAction, type TaskAction } from "./task-actions";
export interface PlannedTask {
  id: string;
  dependsOn: string[];
  priority: number;
}

export interface PlanValidation {
  valid: boolean;
  errors: string[];
  dispatchOrder: string[];
}

/** Validate a task DAG and return a stable dependency-first order. */
export function validateTaskPlan(tasks: PlannedTask[]): PlanValidation {
  const errors: string[] = [];
  if (!Array.isArray(tasks)) {
    return { valid: false, errors: ["Task plan must be an array"], dispatchOrder: [] };
  }
  if (tasks.length > 100) {
    return { valid: false, errors: ["A task plan cannot contain more than 100 tasks"], dispatchOrder: [] };
  }

  const byId = new Map<string, PlannedTask>();
  for (const candidate of tasks as unknown[]) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
      errors.push("Every planned task must be an object");
      continue;
    }
    const task = candidate as PlannedTask;
    if (typeof task.id !== "string" || !task.id.trim() || task.id.length > 128) {
      errors.push("Every task must have a non-empty ID of at most 128 characters");
      continue;
    }
    if (byId.has(task.id)) {
      errors.push(`Duplicate task id: ${task.id}`);
      continue;
    }
    if (!Array.isArray(task.dependsOn) || task.dependsOn.length > 100) {
      errors.push(`Task ${task.id} must have an array of at most 100 dependencies`);
      continue;
    }
    if (!Number.isInteger(task.priority) || task.priority < 1 || task.priority > 5) {
      errors.push(`Invalid priority for task ${task.id}`);
    }
    const seenDependencies = new Set<string>();
    for (const dependency of task.dependsOn as unknown[]) {
      if (typeof dependency !== "string" || !dependency.trim() || dependency.length > 128) {
        errors.push(`Task ${task.id} has an invalid dependency ID`);
      } else if (seenDependencies.has(dependency)) {
        errors.push(`Task ${task.id} has duplicate dependency ${dependency}`);
      } else {
        seenDependencies.add(dependency);
      }
    }
    byId.set(task.id, task);
  }

  for (const task of byId.values()) {
    for (const dependency of task.dependsOn) {
      if (!byId.has(dependency)) errors.push(`Unknown dependency ${dependency} for task ${task.id}`);
      if (dependency === task.id) errors.push(`Task ${task.id} cannot depend on itself`);
    }
  }
  if (errors.length) return { valid: false, errors, dispatchOrder: [] };

  const indegree = new Map<string, number>(tasks.map(t => [t.id, t.dependsOn.length]));
  const dependents = new Map<string, string[]>();
  for (const task of tasks) for (const dep of task.dependsOn) {
    dependents.set(dep, [...(dependents.get(dep) || []), task.id]);
  }
  const ready = tasks.filter(t => indegree.get(t.id) === 0)
    .sort((a,b) => b.priority-a.priority || a.id.localeCompare(b.id));
  const order: string[] = [];
  while (ready.length) {
    const task = ready.shift()!;
    order.push(task.id);
    for (const child of dependents.get(task.id) || []) {
      const next = (indegree.get(child) || 0) - 1;
      indegree.set(child, next);
      if (next === 0) {
        const item = byId.get(child)!;
        ready.push(item);
        ready.sort((a,b) => b.priority-a.priority || a.id.localeCompare(b.id));
      }
    }
  }
  if (order.length !== tasks.length) {
    return { valid: false, errors: ["Task dependency cycle detected"], dispatchOrder: [] };
  }
  return { valid: true, errors: [], dispatchOrder: order };
}

export function retryDelayMs(attempt: number, baseMs = 5_000, maxMs = 15 * 60_000): number {
  if (!Number.isInteger(attempt) || attempt < 1) throw new Error("Attempt must be a positive integer.");
  if (!Number.isFinite(baseMs) || baseMs < 1 || !Number.isFinite(maxMs) || maxMs < baseMs) {
    throw new Error("Retry delay bounds are invalid.");
  }
  return Math.min(maxMs, baseMs * (2 ** Math.min(attempt - 1, 20)));
}

export function isLeaseExpired(expiresAt: string | null | undefined, nowMs: number): boolean {
  if (!expiresAt) return true;
  const expiry = Date.parse(expiresAt);
  return !Number.isFinite(expiry) || expiry <= nowMs;
}

export function canSpendQuota(used: number, requested: number, hardLimit: number): boolean {
  return Number.isFinite(used) && Number.isFinite(requested) && Number.isFinite(hardLimit)
    && used >= 0 && requested > 0 && hardLimit >= 0 && used + requested <= hardLimit;
}

export interface AutomationTriggerValidation {
  valid: boolean;
  normalizedConfig: Record<string, number>;
  error?: string;
}

/** Validate only deterministic, bounded interval schedules. No execution is enabled here. */
export function validateAutomationTrigger(
  triggerType: string,
  config: unknown,
): AutomationTriggerValidation {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    return { valid: false, normalizedConfig: {}, error: "Trigger configuration must be an object." };
  }
  const value = config as Record<string, unknown>;
  if (triggerType === "schedule") {
    if (Object.keys(value).length !== 1 || !Number.isInteger(value.intervalMinutes) ||
        Number(value.intervalMinutes) < 15 || Number(value.intervalMinutes) > 10_080) {
      return { valid: false, normalizedConfig: {}, error: "Schedule triggers require only intervalMinutes, an integer from 15 to 10080." };
    }
    return { valid: true, normalizedConfig: { intervalMinutes: Number(value.intervalMinutes) } };
  }
  if (triggerType === "manual" || triggerType === "event") {
    if (Object.keys(value).length !== 0) {
      return { valid: false, normalizedConfig: {}, error: "Manual and event triggers currently require an empty configuration." };
    }
    return { valid: true, normalizedConfig: {} };
  }
  return { valid: false, normalizedConfig: {}, error: "Unsupported automation trigger type." };
}


export interface CentralPlanTask {
  id: string;
  title: string;
  description: string;
  dependsOn: string[];
  priority: number;
  assignedAgentId: string | null;
  action: TaskAction | null;
}

export interface CentralPlanValidation {
  valid: boolean;
  errors: string[];
  goal: string | null;
  tasks: CentralPlanTask[];
  dispatchOrder: string[];
}

/**
 * Validate an untrusted Central Agent plan before it can be persisted or
 * considered for approval. Unknown fields are rejected to prevent hidden
 * action payloads from bypassing the task schema.
 */
export function validateCentralAgentPlan(
  input: unknown,
  availableAgentIds: readonly string[],
): CentralPlanValidation {
  const invalid = (errors: string[]): CentralPlanValidation => ({
    valid: false, errors, goal: null, tasks: [], dispatchOrder: [],
  });
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return invalid(["Plan must be an object"]);
  }
  const plan = input as Record<string, unknown>;
  if (Object.keys(plan).some(key => key !== "goal" && key !== "tasks")) {
    return invalid(["Plan contains unsupported fields"]);
  }
  if (typeof plan.goal !== "string" || plan.goal.trim().length < 5 || plan.goal.trim().length > 1_000) {
    return invalid(["Plan goal must contain 5 to 1000 characters"]);
  }
  if (!Array.isArray(plan.tasks) || plan.tasks.length < 1 || plan.tasks.length > 100) {
    return invalid(["Plan must contain between 1 and 100 tasks"]);
  }
  const agentIds = new Set(availableAgentIds);
  const tasks: CentralPlanTask[] = [];
  const errors: string[] = [];
  for (const [index, candidate] of plan.tasks.entries()) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
      errors.push(`Task at index ${index} must be an object`);
      continue;
    }
    const task = candidate as Record<string, unknown>;
    const allowed = ["id", "title", "description", "dependsOn", "priority", "assignedAgentId", "action"];
    if (Object.keys(task).some(key => !allowed.includes(key))) {
      errors.push(`Task at index ${index} contains unsupported fields`);
      continue;
    }
    if (typeof task.id !== "string" || !task.id.trim() || task.id.length > 128) {
      errors.push(`Task at index ${index} has an invalid ID`);
      continue;
    }
    if (typeof task.title !== "string" || !task.title.trim() || task.title.trim().length > 160) {
      errors.push(`Task ${task.id} must have a title of 1 to 160 characters`);
    }
    if (typeof task.description !== "string" || task.description.length > 4_000) {
      errors.push(`Task ${task.id} must have a description of at most 4000 characters`);
    }
    if (!Array.isArray(task.dependsOn) || task.dependsOn.length > 100 ||
        task.dependsOn.some(dependency => typeof dependency !== "string")) {
      errors.push(`Task ${task.id} has an invalid dependency list`);
    }
    if (typeof task.priority !== "number" || !Number.isInteger(task.priority) || task.priority < 1 || task.priority > 5) {
      errors.push(`Task ${task.id} has an invalid priority`);
    }
    const assignedAgentId = task.assignedAgentId === undefined || task.assignedAgentId === null
      ? null : task.assignedAgentId;
    const action = task.action === undefined || task.action === null
      ? null : validateTaskAction(task.action);
    if (task.action !== undefined && task.action !== null && !action) {
      errors.push(`Task ${task.id} has an unsupported or invalid typed action`);
    }
    if (assignedAgentId !== null &&
        (typeof assignedAgentId !== "string" || !agentIds.has(assignedAgentId))) {
      errors.push(`Task ${task.id} references an unavailable agent`);
    }
    if (typeof task.title === "string" && typeof task.description === "string" &&
        Array.isArray(task.dependsOn) && task.dependsOn.every(dependency => typeof dependency === "string") &&
        typeof task.priority === "number" && Number.isInteger(task.priority) &&
        (assignedAgentId === null || (typeof assignedAgentId === "string" && agentIds.has(assignedAgentId))) &&
        (task.action === undefined || task.action === null || action !== null)) {
      tasks.push({
        id: task.id,
        title: task.title.trim(),
        description: task.description,
        dependsOn: [...task.dependsOn] as string[],
        priority: task.priority,
        assignedAgentId: assignedAgentId as string | null,
        action,
      });
    }
  }
  if (errors.length) return invalid(errors);
  const graph = validateTaskPlan(tasks.map(task => ({
    id: task.id, dependsOn: task.dependsOn, priority: task.priority,
  })));
  if (!graph.valid) return invalid(graph.errors);
  return {
    valid: true,
    errors: [],
    goal: plan.goal.trim(),
    tasks,
    dispatchOrder: graph.dispatchOrder,
  };
}
