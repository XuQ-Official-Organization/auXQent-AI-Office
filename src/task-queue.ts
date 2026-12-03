export interface TaskQueueRow {
  id: string;
  organizationId: string;
  title: string;
  description: string;
  priority: number;
  attemptCount: number;
  maxAttempts: number;
  leaseExpiresAt: string;
  leaseToken: string;
}

interface QueueStatement {
  bind(...values: unknown[]): QueueStatement;
}

interface QueueBatchResult {
  results?: unknown[];
  meta?: { changes?: number };
}

export interface TaskQueueDatabase {
  prepare(sql: string): QueueStatement;
  batch(statements: QueueStatement[]): Promise<QueueBatchResult[]>;
}

/**
 * Atomically leases the next dependency-ready queued task and records its attempt
 * and event in the same D1 batch. This is a primitive only: it does not execute
 * task instructions or authorize external side effects.
 */
export async function claimNextTask(
  db: TaskQueueDatabase,
  organizationId: string,
  workerId: string,
  now: string = new Date().toISOString(),
  leaseSeconds = 60,
): Promise<TaskQueueRow | null> {
  if (!organizationId || organizationId.length > 128 || !workerId || workerId.length > 128) {
    throw new Error("Task claim identity is invalid.");
  }
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs) || !Number.isInteger(leaseSeconds) || leaseSeconds < 15 || leaseSeconds > 3_600) {
    throw new Error("Task lease time or duration is invalid.");
  }
  const leaseExpiresAt = new Date(nowMs + leaseSeconds * 1_000).toISOString();
  const attemptId = crypto.randomUUID();
  const eventId = crypto.randomUUID();
  const leaseToken = crypto.randomUUID();

  const results = await db.batch([
    db.prepare(`UPDATE tasks
      SET status = 'leased',
          lease_owner = ?,
          lease_expires_at = ?,
          attempt_count = attempt_count + 1,
          started_at = COALESCE(started_at, ?),
          updated_at = ?
      WHERE id = (
        SELECT t.id
        FROM tasks t
        WHERE t.organization_id = ?
          AND t.status = 'queued'
          AND (t.available_at IS NULL OR t.available_at <= ?)
          AND t.attempt_count < t.max_attempts
          AND NOT EXISTS (
            SELECT 1
            FROM task_dependencies td
            JOIN tasks dependency
              ON dependency.id = td.depends_on_task_id
             AND dependency.organization_id = t.organization_id
            WHERE td.task_id = t.id
              AND dependency.status <> 'succeeded'
          )
        ORDER BY t.priority DESC, t.created_at ASC, t.id ASC
        LIMIT 1
      )
        AND organization_id = ?
        AND status = 'queued'
      RETURNING id, organization_id AS organizationId, title, description,
                priority, attempt_count AS attemptCount,
                max_attempts AS maxAttempts, lease_expires_at AS leaseExpiresAt,
                lease_owner AS leaseToken`)
      .bind(leaseToken, leaseExpiresAt, now, now, organizationId, now, organizationId),
    db.prepare(`INSERT INTO task_attempts
      (id, organization_id, task_id, attempt_number, worker_id, status, started_at, heartbeat_at)
      SELECT ?, organization_id, id, attempt_count, ?, 'leased', ?, ?
      FROM tasks
      WHERE organization_id = ? AND lease_owner = ?
        AND lease_expires_at = ? AND status = 'leased'`)
      .bind(attemptId, workerId, now, now, organizationId, leaseToken, leaseExpiresAt),
    db.prepare(`INSERT INTO task_events
      (id, organization_id, task_id, actor_type, actor_id, event_type, to_status, reason)
      SELECT ?, organization_id, id, 'system', ?, 'task.leased', 'leased', ?
      FROM tasks
      WHERE organization_id = ? AND lease_owner = ?
        AND lease_expires_at = ? AND status = 'leased'`)
      .bind(eventId, workerId, JSON.stringify({ leaseExpiresAt }), organizationId, leaseToken, leaseExpiresAt),
  ]);

  const claimed = results[0]?.results?.[0] as TaskQueueRow | undefined;
  return claimed ?? null;
}


/** Extend an active lease only while its unexpired, unique token still owns it. */
export async function heartbeatTaskLease(
  db: TaskQueueDatabase,
  organizationId: string,
  leaseToken: string,
  now: string = new Date().toISOString(),
  leaseSeconds = 60,
): Promise<boolean> {
  if (!organizationId || organizationId.length > 128 || !leaseToken || leaseToken.length > 128) {
    throw new Error("Task lease identity is invalid.");
  }
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs) || !Number.isInteger(leaseSeconds) || leaseSeconds < 15 || leaseSeconds > 3_600) {
    throw new Error("Task lease time or duration is invalid.");
  }
  const leaseExpiresAt = new Date(nowMs + leaseSeconds * 1_000).toISOString();
  const results = await db.batch([
    db.prepare(`UPDATE tasks
      SET lease_expires_at = ?, updated_at = ?
      WHERE organization_id = ? AND lease_owner = ?
        AND status IN ('leased','running') AND lease_expires_at > ?
      RETURNING id`)
      .bind(leaseExpiresAt, now, organizationId, leaseToken, now),
    db.prepare(`UPDATE task_attempts
      SET heartbeat_at = ?
      WHERE organization_id = ?
        AND task_id = (SELECT id FROM tasks WHERE organization_id = ? AND lease_owner = ? AND lease_expires_at = ?)
        AND attempt_number = (SELECT attempt_count FROM tasks WHERE organization_id = ? AND lease_owner = ? AND lease_expires_at = ?)
        AND status IN ('leased','running')`)
      .bind(now, organizationId, organizationId, leaseToken, leaseExpiresAt, organizationId, leaseToken, leaseExpiresAt),
  ]);
  return (results[0]?.results?.length ?? 0) === 1;
}

/** Move a claimed task into running state without permitting stale lease owners. */
export async function startClaimedTask(
  db: TaskQueueDatabase,
  organizationId: string,
  leaseToken: string,
  now: string = new Date().toISOString(),
): Promise<boolean> {
  if (!organizationId || organizationId.length > 128 || !leaseToken || leaseToken.length > 128 || !Number.isFinite(Date.parse(now))) {
    throw new Error("Task start identity or timestamp is invalid.");
  }
  const eventId = crypto.randomUUID();
  const results = await db.batch([
    db.prepare(`UPDATE tasks
      SET status = 'running', updated_at = ?
      WHERE organization_id = ? AND lease_owner = ?
        AND status = 'leased' AND lease_expires_at > ?
      RETURNING id`)
      .bind(now, organizationId, leaseToken, now),
    db.prepare(`UPDATE task_attempts
      SET status = 'running', heartbeat_at = ?
      WHERE organization_id = ?
        AND task_id = (SELECT id FROM tasks WHERE organization_id = ? AND lease_owner = ? AND status = 'running')
        AND attempt_number = (SELECT attempt_count FROM tasks WHERE organization_id = ? AND lease_owner = ? AND status = 'running')
        AND status = 'leased'`)
      .bind(now, organizationId, organizationId, leaseToken, organizationId, leaseToken),
    db.prepare(`INSERT INTO task_events
      (id, organization_id, task_id, actor_type, actor_id, event_type, from_status, to_status)
      SELECT ?, organization_id, id, 'system',
             (SELECT worker_id FROM task_attempts WHERE organization_id = tasks.organization_id
               AND task_id = tasks.id AND attempt_number = tasks.attempt_count),
             'task.started', 'leased', 'running'
      FROM tasks WHERE organization_id = ? AND lease_owner = ? AND status = 'running'`)
      .bind(eventId, organizationId, leaseToken),
  ]);
  return (results[0]?.results?.length ?? 0) === 1;
}

/** Complete a running task only if the caller still owns its live lease. */
export async function completeClaimedTask(
  db: TaskQueueDatabase,
  organizationId: string,
  leaseToken: string,
  resultSummary: string,
  now: string = new Date().toISOString(),
): Promise<boolean> {
  if (!organizationId || organizationId.length > 128 || !leaseToken || leaseToken.length > 128 ||
      typeof resultSummary !== "string" || resultSummary.length > 8_000 || !Number.isFinite(Date.parse(now))) {
    throw new Error("Task completion input is invalid.");
  }
  const eventId = crypto.randomUUID();
  const results = await db.batch([
    db.prepare(`INSERT INTO task_events
      (id, organization_id, task_id, actor_type, actor_id, event_type, from_status, to_status, reason)
      SELECT ?, t.organization_id, t.id, 'system',
             (SELECT worker_id FROM task_attempts WHERE organization_id = t.organization_id
               AND task_id = t.id AND attempt_number = t.attempt_count),
             'task.succeeded', 'running', 'succeeded', ?
      FROM tasks t
      WHERE t.organization_id = ? AND t.lease_owner = ?
        AND t.status = 'running' AND t.lease_expires_at > ?`)
      .bind(eventId, resultSummary, organizationId, leaseToken, now),
    db.prepare(`UPDATE task_attempts
      SET status = 'succeeded', finished_at = ?, heartbeat_at = ?
      WHERE organization_id = ?
        AND task_id = (SELECT id FROM tasks WHERE organization_id = ? AND lease_owner = ?
          AND status = 'running' AND lease_expires_at > ?)
        AND attempt_number = (SELECT attempt_count FROM tasks WHERE organization_id = ? AND lease_owner = ?
          AND status = 'running' AND lease_expires_at > ?)
        AND status = 'running'`)
      .bind(now, now, organizationId, organizationId, leaseToken, now, organizationId, leaseToken, now),
    db.prepare(`UPDATE tasks
      SET status = 'succeeded', result_summary = ?, completed_at = ?,
          lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
      WHERE organization_id = ? AND lease_owner = ?
        AND status = 'running' AND lease_expires_at > ?
      RETURNING id`)
      .bind(resultSummary, now, now, organizationId, leaseToken, now),
  ]);
  return (results[2]?.results?.length ?? 0) === 1;
}
