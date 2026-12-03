export interface AutomationRunRow {
  id: string;
  organizationId: string;
  automationId: string;
  triggerPayload: string;
  attemptCount: number;
  maxAttempts: number;
  leaseExpiresAt: string;
  leaseToken: string;
}

interface RunStatement {
  bind(...values: unknown[]): RunStatement;
}

interface RunBatchResult {
  results?: unknown[];
  meta?: { changes?: number };
}

export interface AutomationRunDatabase {
  prepare(sql: string): RunStatement;
  batch(statements: RunStatement[]): Promise<RunBatchResult[]>;
}

/**
 * Atomically claims one pending run for an active automation in an active
 * organization. Claiming is infrastructure only: action_config is never read
 * or executed by this module.
 */
export async function claimNextAutomationRun(
  db: AutomationRunDatabase,
  organizationId: string,
  workerId: string,
  now = new Date().toISOString(),
  leaseSeconds = 90,
): Promise<AutomationRunRow | null> {
  if (!organizationId || organizationId.length > 128 || !workerId || workerId.length > 128) {
    throw new Error("Automation run claim identity is invalid.");
  }
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs) || !Number.isInteger(leaseSeconds) || leaseSeconds < 15 || leaseSeconds > 3600) {
    throw new Error("Automation run lease time or duration is invalid.");
  }
  const leaseExpiresAt = new Date(nowMs + leaseSeconds * 1000).toISOString();
  const leaseToken = crypto.randomUUID();
  const attemptId = crypto.randomUUID();
  const auditId = crypto.randomUUID();

  const results = await db.batch([
    db.prepare(`UPDATE automation_runs
      SET status = 'running', attempt_count = attempt_count + 1,
          lease_owner = ?, lease_token = ?, lease_expires_at = ?,
          heartbeat_at = ?, started_at = COALESCE(started_at, ?)
      WHERE id = (
        SELECT r.id
          FROM automation_runs r
          JOIN automations a
            ON a.id = r.automation_id AND a.organization_id = r.organization_id
          JOIN organizations o ON o.id = r.organization_id
         WHERE r.organization_id = ? AND r.status = 'pending'
           AND (r.available_at IS NULL OR r.available_at <= ?)
           AND r.attempt_count < r.max_attempts
           AND a.status = 'active' AND o.status = 'active'
         ORDER BY r.created_at ASC, r.id ASC LIMIT 1
      )
        AND organization_id = ? AND status = 'pending'
      RETURNING id, organization_id AS organizationId,
                automation_id AS automationId, trigger_payload AS triggerPayload,
                attempt_count AS attemptCount, max_attempts AS maxAttempts,
                lease_expires_at AS leaseExpiresAt, lease_token AS leaseToken`)
      .bind(workerId, leaseToken, leaseExpiresAt, now, now, organizationId, now, organizationId),
    db.prepare(`INSERT INTO automation_run_attempts
      (id, organization_id, run_id, attempt_number, worker_id, status, started_at, heartbeat_at)
      SELECT ?, organization_id, id, attempt_count, ?, 'running', ?, ?
        FROM automation_runs
       WHERE organization_id = ? AND lease_token = ? AND status = 'running'`)
      .bind(attemptId, workerId, now, now, organizationId, leaseToken),
    db.prepare(`INSERT INTO audit_events
      (id, organization_id, actor_type, actor_id, action, target_type, target_id,
       outcome, correlation_id, metadata_json)
      SELECT ?, organization_id, 'system', ?, 'automation.run.claimed',
             'automation_run', id, 'allowed', id, ?
        FROM automation_runs
       WHERE organization_id = ? AND lease_token = ? AND status = 'running'
         AND changes() = 1
         AND EXISTS (SELECT 1 FROM automation_run_attempts WHERE id = ? AND organization_id = ?)`)
      .bind(auditId, workerId, JSON.stringify({ leaseExpiresAt, executionEnabled: false }), organizationId, leaseToken, attemptId, organizationId),
    db.prepare(`DELETE FROM automation_run_attempts
      WHERE id = ? AND organization_id = ?
        AND run_id = (SELECT id FROM automation_runs WHERE organization_id = ? AND lease_token = ?)
        AND NOT EXISTS (SELECT 1 FROM audit_events WHERE id = ? AND organization_id = ?
          AND action = 'automation.run.claimed' AND target_type = 'automation_run')`)
      .bind(attemptId, organizationId, organizationId, leaseToken, auditId, organizationId),
    db.prepare(`UPDATE automation_runs
      SET status = 'pending', attempt_count = CASE WHEN attempt_count > 0 THEN attempt_count - 1 ELSE 0 END,
          started_at = CASE WHEN attempt_count = 1 THEN NULL ELSE started_at END,
          lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL, heartbeat_at = NULL
      WHERE organization_id = ? AND lease_token = ? AND status = 'running'
        AND (NOT EXISTS (SELECT 1 FROM automation_run_attempts WHERE id = ? AND organization_id = ?)
          OR NOT EXISTS (SELECT 1 FROM audit_events WHERE id = ? AND organization_id = ?
            AND action = 'automation.run.claimed' AND target_type = 'automation_run'))
      RETURNING id`)
      .bind(organizationId, leaseToken, attemptId, organizationId, auditId, organizationId),
  ]);

  const claimed = results[0]?.results?.[0] as AutomationRunRow | undefined;
  if (!claimed) return null;
  if (results[1]?.meta?.changes !== 1 || results[2]?.meta?.changes !== 1) {
    throw new Error("Automation run claim transaction was incomplete and has been rolled back.");
  }
  return claimed;
}

/** Extend a run lease only while the same token owns a live run. */
export async function heartbeatAutomationRun(
  db: AutomationRunDatabase,
  organizationId: string,
  leaseToken: string,
  now = new Date().toISOString(),
  leaseSeconds = 90,
): Promise<boolean> {
  if (!organizationId || organizationId.length > 128 || !leaseToken || leaseToken.length > 128) {
    throw new Error("Automation run lease identity is invalid.");
  }
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs) || !Number.isInteger(leaseSeconds) || leaseSeconds < 15 || leaseSeconds > 3600) {
    throw new Error("Automation run lease time or duration is invalid.");
  }
  const expiresAt = new Date(nowMs + leaseSeconds * 1000).toISOString();
  const results = await db.batch([
    db.prepare(`UPDATE automation_runs
      SET lease_expires_at = ?, heartbeat_at = ?
      WHERE organization_id = ? AND lease_token = ?
        AND status = 'running' AND lease_expires_at > ?
      RETURNING id`)
      .bind(expiresAt, now, organizationId, leaseToken, now),
    db.prepare(`UPDATE automation_run_attempts
      SET heartbeat_at = ?
      WHERE organization_id = ?
        AND run_id = (SELECT id FROM automation_runs
          WHERE organization_id = ? AND lease_token = ? AND lease_expires_at = ?)
        AND attempt_number = (SELECT attempt_count FROM automation_runs
          WHERE organization_id = ? AND lease_token = ? AND lease_expires_at = ?)
        AND status = 'running' AND changes() = 1`)
      .bind(now, organizationId, organizationId, leaseToken, expiresAt, organizationId, leaseToken, expiresAt),
  ]);
  return (results[0]?.results?.length ?? 0) === 1 && results[1]?.meta?.changes === 1;
}

/** Mark a claimed run successful only while its lease is still live. */
export async function completeAutomationRun(
  db: AutomationRunDatabase,
  organizationId: string,
  leaseToken: string,
  summary: string,
  now = new Date().toISOString(),
): Promise<boolean> {
  if (!organizationId || organizationId.length > 128 || !leaseToken || leaseToken.length > 128 ||
      typeof summary !== "string" || summary.length > 4000 || !Number.isFinite(Date.parse(now))) {
    throw new Error("Automation run completion input is invalid.");
  }
  const results = await db.batch([
    db.prepare(`UPDATE automation_run_attempts SET status = 'succeeded', finished_at = ?, heartbeat_at = ?
      WHERE organization_id = ?
        AND run_id = (SELECT id FROM automation_runs WHERE organization_id = ?
          AND lease_token = ? AND status = 'running' AND lease_expires_at > ?)
        AND attempt_number = (SELECT attempt_count FROM automation_runs WHERE organization_id = ?
          AND lease_token = ? AND status = 'running' AND lease_expires_at > ?)
        AND status = 'running'`)
      .bind(now, now, organizationId, organizationId, leaseToken, now, organizationId, leaseToken, now),
    db.prepare(`UPDATE automation_runs
      SET status = 'succeeded', result_summary = ?, finished_at = ?,
          lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL, heartbeat_at = ?
      WHERE organization_id = ? AND lease_token = ?
        AND status = 'running' AND lease_expires_at > ? AND changes() = 1
      RETURNING id`)
      .bind(summary, now, now, organizationId, leaseToken, now),
  ]);
  return results[0]?.meta?.changes === 1 && results[1]?.meta?.changes === 1 && (results[1]?.results?.length ?? 0) === 1;
}

/**
 * Record a failed attempt and schedule bounded retry. No action execution is
 * performed here; callers must never pass raw automation instructions to it.
 */
export async function failAutomationRun(
  db: AutomationRunDatabase,
  organizationId: string,
  leaseToken: string,
  errorCode: string,
  errorMessage: string,
  now = new Date().toISOString(),
  retryDelaySeconds = 60,
): Promise<"pending" | "failed" | null> {
  if (!organizationId || organizationId.length > 128 || !leaseToken || leaseToken.length > 128 ||
      !/^[A-Z0-9_.-]{1,64}$/i.test(errorCode) || typeof errorMessage !== "string" ||
      errorMessage.length > 2000 || !Number.isFinite(Date.parse(now)) ||
      !Number.isInteger(retryDelaySeconds) || retryDelaySeconds < 5 || retryDelaySeconds > 86400) {
    throw new Error("Automation run failure input is invalid.");
  }
  const availableAt = new Date(Date.parse(now) + retryDelaySeconds * 1000).toISOString();
  const results = await db.batch([
    db.prepare(`UPDATE automation_run_attempts
      SET status = 'failed', finished_at = ?, error_code = ?, error_message = ?
      WHERE organization_id = ?
        AND run_id = (SELECT id FROM automation_runs WHERE organization_id = ?
          AND lease_token = ? AND status = 'running' AND lease_expires_at > ?)
        AND attempt_number = (SELECT attempt_count FROM automation_runs WHERE organization_id = ?
          AND lease_token = ? AND status = 'running' AND lease_expires_at > ?)
        AND status = 'running'`)
      .bind(now, errorCode, errorMessage, organizationId, organizationId, leaseToken, now, organizationId, leaseToken, now),
    db.prepare(`UPDATE automation_runs
      SET status = CASE WHEN attempt_count < max_attempts THEN 'pending' ELSE 'failed' END,
          available_at = CASE WHEN attempt_count < max_attempts THEN ? ELSE available_at END,
          error_code = ?, result_summary = ?, finished_at = ?,
          lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL
      WHERE organization_id = ? AND lease_token = ?
        AND status = 'running' AND lease_expires_at > ? AND changes() = 1
      RETURNING status`)
      .bind(availableAt, errorCode, errorMessage, now, organizationId, leaseToken, now),
  ]);
  if (results[0]?.meta?.changes !== 1 || results[1]?.meta?.changes !== 1) return null;
  const status = (results[1]?.results?.[0] as { status?: string } | undefined)?.status;
  return status === "pending" || status === "failed" ? status : null;
}

/**
 * Recover expired worker leases. The attempt is abandoned and the run is
 * returned to pending with bounded backoff, or failed after max_attempts.
 * No automation action is executed by recovery.
 */
export async function recoverExpiredAutomationRuns(
  db: AutomationRunDatabase,
  organizationId: string,
  now = new Date().toISOString(),
  retryDelaySeconds = 60,
  limit = 50,
): Promise<number> {
  if (!organizationId || organizationId.length > 128 ||
      !Number.isFinite(Date.parse(now)) ||
      !Number.isInteger(retryDelaySeconds) || retryDelaySeconds < 5 || retryDelaySeconds > 86400 ||
      !Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new Error("Automation run recovery input is invalid.");
  }
  const availableAt = new Date(Date.parse(now) + retryDelaySeconds * 1000).toISOString();
  const results = await db.batch([
    db.prepare(`UPDATE automation_run_attempts
      SET status = 'abandoned', finished_at = ?, error_code = 'LEASE_EXPIRED',
          error_message = 'Automation worker lease expired.'
      WHERE organization_id = ? AND status = 'running'
        AND run_id IN (
          SELECT id FROM automation_runs
           WHERE organization_id = ? AND status = 'running'
             AND lease_expires_at <= ?
           ORDER BY lease_expires_at ASC LIMIT ?
        )`)
      .bind(now, organizationId, organizationId, now, limit),
    db.prepare(`UPDATE automation_runs
      SET status = CASE WHEN attempt_count < max_attempts THEN 'pending' ELSE 'failed' END,
          available_at = CASE WHEN attempt_count < max_attempts THEN ? ELSE available_at END,
          error_code = 'LEASE_EXPIRED',
          result_summary = 'Automation worker lease expired.',
          finished_at = CASE WHEN attempt_count < max_attempts THEN NULL ELSE ? END,
          lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL, heartbeat_at = NULL
      WHERE organization_id = ? AND status = 'running' AND lease_expires_at <= ?
        AND id IN (SELECT run_id FROM automation_run_attempts
          WHERE organization_id = ? AND status = 'abandoned' AND error_code = 'LEASE_EXPIRED'
            AND finished_at = ?)
      RETURNING id, status`)
      .bind(availableAt, now, organizationId, now, organizationId, now),
    db.prepare(`INSERT INTO audit_events
      (id, organization_id, actor_type, action, target_type, target_id,
       outcome, correlation_id, metadata_json)
      SELECT lower(hex(randomblob(16))), r.organization_id, 'system',
             'automation.run.lease_expired', 'automation_run', r.id,
             'error', r.id, ?
        FROM automation_run_attempts aa
        JOIN automation_runs r ON r.id = aa.run_id AND r.organization_id = aa.organization_id
       WHERE aa.organization_id = ? AND aa.status = 'abandoned'
         AND aa.error_code = 'LEASE_EXPIRED' AND aa.finished_at = ?
         AND r.error_code = 'LEASE_EXPIRED' AND r.lease_token IS NULL
         AND r.attempt_count = aa.attempt_number`)
      .bind(JSON.stringify({ retryScheduled: true }), organizationId, now),
  ]);
  return results[1]?.results?.length ?? 0;
}

/** Cancel a pending run before any worker has claimed it. */
export async function cancelPendingAutomationRun(
  db: AutomationRunDatabase,
  organizationId: string,
  runId: string,
  actorId: string,
  now = new Date().toISOString(),
): Promise<boolean> {
  if (!organizationId || organizationId.length > 128 || !runId || runId.length > 128 ||
      !actorId || actorId.length > 128 || !Number.isFinite(Date.parse(now))) {
    throw new Error("Automation run cancellation input is invalid.");
  }
  const results = await db.batch([
    db.prepare(`UPDATE automation_runs
      SET status = 'cancelled', finished_at = ?, available_at = NULL
      WHERE organization_id = ? AND id = ? AND status = 'pending'
      RETURNING id`)
      .bind(now, organizationId, runId),
    db.prepare(`INSERT INTO audit_events
      (id, organization_id, actor_type, actor_id, action, target_type, target_id,
       outcome, correlation_id, metadata_json)
      SELECT lower(hex(randomblob(16))), organization_id, 'member', ?,
             'automation.run.cancelled', 'automation_run', id,
             'allowed', id, '{}'
        FROM automation_runs
       WHERE organization_id = ? AND id = ? AND status = 'cancelled'
         AND finished_at = ? AND changes() = 1`)
      .bind(actorId, organizationId, runId, now),
  ]);
  return (results[0]?.results?.length ?? 0) === 1 && results[1]?.meta?.changes === 1;
}
