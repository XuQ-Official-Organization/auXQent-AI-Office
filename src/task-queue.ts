export interface TaskQueueRow {
  id: string;
  organizationId: string;
  title: string;
  description: string;
  actionType: "artifact.create_text";
  actionPayloadJson: string;
  actionSchemaVersion: number;
  assignedAgentId: string;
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
        JOIN organizations o ON o.id = t.organization_id AND o.status = 'active'
        WHERE t.organization_id = ?
          AND t.status = 'queued'
          AND t.action_type = 'artifact.create_text'
          AND t.action_schema_version = 1
          AND t.assigned_agent_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM agent_capabilities capability
            WHERE capability.organization_id = t.organization_id
              AND capability.agent_id = t.assigned_agent_id
              AND capability.capability = 'task.artifact.create_text')
          AND EXISTS (
            SELECT 1 FROM agents assigned_agent
            WHERE assigned_agent.id = t.assigned_agent_id
              AND assigned_agent.organization_id = t.organization_id
              AND assigned_agent.status = 'active'
          ))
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
                action_type AS actionType, action_payload_json AS actionPayloadJson,
                action_schema_version AS actionSchemaVersion,
                assigned_agent_id AS assignedAgentId, priority, attempt_count AS attemptCount,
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
        AND lease_expires_at = ? AND status = 'leased'
        AND changes() = 1
        AND EXISTS (SELECT 1 FROM task_attempts WHERE id = ? AND organization_id = ?)`)
      .bind(eventId, workerId, JSON.stringify({ leaseExpiresAt }), organizationId, leaseToken, leaseExpiresAt, attemptId, organizationId),
    db.prepare(`DELETE FROM task_attempts
      WHERE id = ? AND organization_id = ?
        AND task_id = (SELECT id FROM tasks WHERE organization_id = ? AND lease_owner = ?)
        AND NOT EXISTS (SELECT 1 FROM task_events WHERE id = ? AND organization_id = ? AND event_type = 'task.leased')`)
      .bind(attemptId, organizationId, organizationId, leaseToken, eventId, organizationId),
    db.prepare(`UPDATE tasks
      SET status = 'queued', attempt_count = CASE WHEN attempt_count > 0 THEN attempt_count - 1 ELSE 0 END,
          started_at = CASE WHEN attempt_count = 1 THEN NULL ELSE started_at END,
          lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
      WHERE organization_id = ? AND lease_owner = ? AND status = 'leased'
        AND (NOT EXISTS (SELECT 1 FROM task_attempts WHERE id = ? AND organization_id = ?)
          OR NOT EXISTS (SELECT 1 FROM task_events WHERE id = ? AND organization_id = ? AND event_type = 'task.leased'))
      RETURNING id`)
      .bind(now, organizationId, leaseToken, attemptId, organizationId, eventId, organizationId),
  ]);

  const claimed = results[0]?.results?.[0] as TaskQueueRow | undefined;
  if (!claimed) return null;
  if (results[1]?.meta?.changes !== 1 || results[2]?.meta?.changes !== 1) {
    throw new Error("Task claim transaction was incomplete and has been rolled back.");
  }
  return claimed;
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
        AND status IN ('leased','running') AND changes() = 1`)
      .bind(now, organizationId, organizationId, leaseToken, leaseExpiresAt, organizationId, leaseToken, leaseExpiresAt),
  ]);
  return (results[0]?.results?.length ?? 0) === 1 && (results[1]?.meta?.changes ?? 0) === 1;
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
        AND status = 'leased' AND changes() = 1`)
      .bind(now, organizationId, organizationId, leaseToken, organizationId, leaseToken),
    db.prepare(`INSERT INTO task_events
      (id, organization_id, task_id, actor_type, actor_id, event_type, from_status, to_status)
      SELECT ?, organization_id, id, 'system',
             (SELECT worker_id FROM task_attempts WHERE organization_id = tasks.organization_id
               AND task_id = tasks.id AND attempt_number = tasks.attempt_count),
             'task.started', 'leased', 'running'
      FROM tasks WHERE organization_id = ? AND lease_owner = ? AND status = 'running' AND changes() = 1`)
      .bind(eventId, organizationId, leaseToken),
  ]);
  return (results[0]?.results?.length ?? 0) === 1 &&
    (results[1]?.meta?.changes ?? 0) === 1 && (results[2]?.meta?.changes ?? 0) === 1;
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
        AND status = 'running' AND changes() = 1`)
      .bind(now, now, organizationId, organizationId, leaseToken, now, organizationId, leaseToken, now),
    db.prepare(`UPDATE tasks
      SET status = 'succeeded', result_summary = ?, completed_at = ?,
          lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
      WHERE organization_id = ? AND lease_owner = ?
        AND status = 'running' AND lease_expires_at > ? AND changes() = 1
      RETURNING id`)
      .bind(resultSummary, now, now, organizationId, leaseToken, now),
  ]);
  return (results[0]?.meta?.changes ?? 0) === 1 &&
    (results[1]?.meta?.changes ?? 0) === 1 && (results[2]?.results?.length ?? 0) === 1;
}


/** Record a failed attempt and schedule bounded retry, or mark the task terminal. */
export async function failClaimedTask(
  db: TaskQueueDatabase,
  organizationId: string,
  leaseToken: string,
  errorCode: string,
  errorMessage: string,
  now: string = new Date().toISOString(),
  retryDelaySeconds = 60,
): Promise<"retry_wait" | "failed" | null> {
  if (!organizationId || organizationId.length > 128 || !leaseToken || leaseToken.length > 128 ||
      !/^[A-Z0-9_.-]{1,64}$/i.test(errorCode) || typeof errorMessage !== "string" ||
      errorMessage.length > 2_000 || !Number.isFinite(Date.parse(now)) ||
      !Number.isInteger(retryDelaySeconds) || retryDelaySeconds < 5 || retryDelaySeconds > 86_400) {
    throw new Error("Task failure input is invalid.");
  }
  const availableAt = new Date(Date.parse(now) + retryDelaySeconds * 1_000).toISOString();
  const eventId = crypto.randomUUID();
  const results = await db.batch([
    db.prepare(`INSERT INTO task_events
      (id, organization_id, task_id, actor_type, actor_id, event_type, from_status, to_status, reason)
      SELECT ?, t.organization_id, t.id, 'system',
        (SELECT worker_id FROM task_attempts WHERE organization_id = t.organization_id
          AND task_id = t.id AND attempt_number = t.attempt_count),
        'task.failed_attempt', t.status,
        CASE WHEN t.attempt_count < t.max_attempts THEN 'retry_wait' ELSE 'failed' END, ?
      FROM tasks t WHERE t.organization_id = ? AND t.lease_owner = ?
        AND t.status IN ('leased','running') AND t.lease_expires_at > ?`)
      .bind(eventId, JSON.stringify({ code: errorCode, message: errorMessage }), organizationId, leaseToken, now),
    db.prepare(`UPDATE task_attempts SET status = 'failed', finished_at = ?,
        error_code = ?, error_message = ?
      WHERE organization_id = ?
        AND task_id = (SELECT id FROM tasks WHERE organization_id = ? AND lease_owner = ?
          AND status IN ('leased','running') AND lease_expires_at > ?)
        AND attempt_number = (SELECT attempt_count FROM tasks WHERE organization_id = ? AND lease_owner = ?
          AND status IN ('leased','running') AND lease_expires_at > ?)
        AND status IN ('leased','running') AND changes() = 1`)
      .bind(now, errorCode, errorMessage, organizationId, organizationId, leaseToken, now, organizationId, leaseToken, now),
    db.prepare(`UPDATE tasks
      SET status = CASE WHEN attempt_count < max_attempts THEN 'retry_wait' ELSE 'failed' END,
          available_at = CASE WHEN attempt_count < max_attempts THEN ? ELSE available_at END,
          failure_code = ?, failure_message = ?,
          completed_at = CASE WHEN attempt_count < max_attempts THEN NULL ELSE ? END,
          lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
      WHERE organization_id = ? AND lease_owner = ?
        AND status IN ('leased','running') AND lease_expires_at > ? AND changes() = 1
      RETURNING status`)
      .bind(availableAt, errorCode, errorMessage, now, now, organizationId, leaseToken, now),
  ]);
  const status = (results[2]?.results?.[0] as { status?: string } | undefined)?.status;
  if ((results[0]?.meta?.changes ?? 0) !== 1 || (results[1]?.meta?.changes ?? 0) !== 1) return null;
  return status === "retry_wait" || status === "failed" ? status : null;
}

/** Requeue retry_wait tasks whose backoff period has elapsed. */
export async function promoteDueRetries(
  db: TaskQueueDatabase,
  organizationId: string,
  now: string = new Date().toISOString(),
  limit = 25,
): Promise<number> {
  if (!organizationId || organizationId.length > 128 || !Number.isFinite(Date.parse(now)) ||
      !Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new Error("Retry promotion input is invalid.");
  }
  const results = await db.batch([
    db.prepare(`INSERT INTO task_events
      (id, organization_id, task_id, actor_type, event_type, from_status, to_status, reason)
      SELECT lower(hex(randomblob(16))), organization_id, id, 'system',
        'task.retry_ready', 'retry_wait', 'queued', 'Retry delay elapsed'
      FROM tasks WHERE organization_id = ? AND status = 'retry_wait'
        AND available_at <= ? ORDER BY available_at ASC LIMIT ?`)
      .bind(organizationId, now, limit),
    db.prepare(`UPDATE tasks SET status = 'queued', updated_at = ?
      WHERE id IN (SELECT id FROM tasks WHERE organization_id = ?
        AND status = 'retry_wait' AND available_at <= ?
        ORDER BY available_at ASC LIMIT ?)
      AND organization_id = ? AND status = 'retry_wait'`)
      .bind(now, organizationId, now, limit, organizationId),
  ]);
  return results[1]?.meta?.changes ?? 0;
}

/** Recover expired leases without allowing the previous worker to finish them. */
export async function recoverExpiredTaskLeases(
  db: TaskQueueDatabase,
  organizationId: string,
  now: string = new Date().toISOString(),
  retryDelaySeconds = 60,
  limit = 25,
): Promise<number> {
  if (!organizationId || organizationId.length > 128 || !Number.isFinite(Date.parse(now)) ||
      !Number.isInteger(retryDelaySeconds) || retryDelaySeconds < 5 || retryDelaySeconds > 86_400 ||
      !Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new Error("Lease recovery input is invalid.");
  }
  const availableAt = new Date(Date.parse(now) + retryDelaySeconds * 1_000).toISOString();
  const results = await db.batch([
    db.prepare(`INSERT INTO task_events
      (id, organization_id, task_id, actor_type, actor_id, event_type, from_status, to_status, reason)
      SELECT lower(hex(randomblob(16))), t.organization_id, t.id, 'system',
        (SELECT worker_id FROM task_attempts WHERE organization_id = t.organization_id
          AND task_id = t.id AND attempt_number = t.attempt_count),
        'task.lease_expired',
        t.status,
        CASE WHEN t.attempt_count < t.max_attempts THEN 'retry_wait' ELSE 'failed' END,
        'Worker lease expired'
      FROM tasks t WHERE t.organization_id = ? AND t.status IN ('leased','running')
        AND t.lease_expires_at <= ?
      ORDER BY t.lease_expires_at ASC LIMIT ?`)
      .bind(organizationId, now, limit),
    db.prepare(`UPDATE task_attempts SET status = 'abandoned', finished_at = ?,
        error_code = 'LEASE_EXPIRED', error_message = 'Worker lease expired'
      WHERE organization_id = ? AND status IN ('leased','running')
        AND task_id IN (SELECT id FROM tasks WHERE organization_id = ?
          AND status IN ('leased','running') AND lease_expires_at <= ?
          ORDER BY lease_expires_at ASC LIMIT ?)`)
      .bind(now, organizationId, organizationId, now, limit),
    db.prepare(`UPDATE tasks SET
        status = CASE WHEN attempt_count < max_attempts THEN 'retry_wait' ELSE 'failed' END,
        available_at = CASE WHEN attempt_count < max_attempts THEN ? ELSE available_at END,
        failure_code = 'LEASE_EXPIRED', failure_message = 'Worker lease expired',
        completed_at = CASE WHEN attempt_count < max_attempts THEN NULL ELSE ? END,
        lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
      WHERE organization_id = ? AND status IN ('leased','running')
        AND lease_expires_at <= ?
        AND id IN (SELECT id FROM tasks WHERE organization_id = ?
          AND status IN ('leased','running') AND lease_expires_at <= ?
          ORDER BY lease_expires_at ASC LIMIT ?)
      RETURNING id`)
      .bind(availableAt, now, now, organizationId, now, organizationId, now, limit),
  ]);
  return results[2]?.results?.length ?? 0;
}
