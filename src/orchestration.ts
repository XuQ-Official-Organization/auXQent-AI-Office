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
