export type TaskStatus =
  | "draft" | "pending_approval" | "queued" | "leased" | "running"
  | "waiting_input" | "waiting_approval" | "retry_wait"
  | "succeeded" | "failed" | "cancelled" | "expired";

const transitions: Record<TaskStatus, ReadonlySet<TaskStatus>> = {
  draft: new Set(["pending_approval", "queued", "cancelled"]),
  pending_approval: new Set(["queued", "draft", "cancelled", "expired"]),
  queued: new Set(["leased", "cancelled", "expired"]),
  leased: new Set(["running", "queued", "retry_wait", "cancelled", "expired"]),
  running: new Set(["waiting_input", "waiting_approval", "retry_wait", "succeeded", "failed", "cancelled"]),
  waiting_input: new Set(["queued", "cancelled", "expired"]),
  waiting_approval: new Set(["queued", "cancelled", "expired"]),
  retry_wait: new Set(["queued", "failed", "cancelled", "expired"]),
  succeeded: new Set(),
  failed: new Set(),
  cancelled: new Set(),
  expired: new Set(),
};

export function canTransitionTask(from: TaskStatus, to: TaskStatus): boolean {
  return transitions[from]?.has(to) ?? false;
}

export function assertTaskTransition(from: TaskStatus, to: TaskStatus): void {
  if (!canTransitionTask(from, to)) {
    throw new Error(`Invalid task transition: ${from} -> ${to}`);
  }
}

export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return transitions[status]?.size === 0;
}
