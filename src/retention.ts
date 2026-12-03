export type RetentionRecordType = "notifications" | "metric_snapshots";

interface RetentionStatement {
  bind(...values: unknown[]): RetentionStatement;
  all<T>(): Promise<{ results: T[] }>;
}

interface RetentionBatchResult {
  meta?: { changes?: number };
}

export interface RetentionDatabase {
  prepare(sql: string): RetentionStatement;
  batch(statements: RetentionStatement[]): Promise<RetentionBatchResult[]>;
}

interface RetentionPolicyRow {
  recordType: string;
  retentionDays: number;
}

interface RetentionCountRow {
  count: number;
}

export interface RetentionCleanupResult {
  policiesChecked: number;
  recordsDeleted: number;
  auditEventsWritten: number;
  skippedPolicies: number;
}

const MAX_RETENTION_DAYS = 3650;
const MAX_DELETE_BATCH = 500;

export interface ValidRetentionPolicyInput {
  recordType: RetentionRecordType;
  retentionDays: number;
}

export function validateRetentionPolicyInput(value: unknown): ValidRetentionPolicyInput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  if (Object.keys(input).length !== 2 ||
      !Object.prototype.hasOwnProperty.call(input, "recordType") ||
      !Object.prototype.hasOwnProperty.call(input, "retentionDays")) return null;
  if (input.recordType !== "notifications" && input.recordType !== "metric_snapshots") return null;
  if (!Number.isSafeInteger(input.retentionDays) ||
      (input.retentionDays as number) < 1 ||
      (input.retentionDays as number) > MAX_RETENTION_DAYS) return null;
  return { recordType: input.recordType, retentionDays: input.retentionDays as number };
}

/**
 * Purges only explicitly configured, low-risk ephemeral record types.
 * Audit evidence is written before deletion and gates the delete statement.
 * Audit events, messages, knowledge, tasks, artifacts, and exports are never
 * eligible for deletion through this worker.
 */
export async function purgeExpiredRetentionData(
  db: RetentionDatabase,
  organizationId: string,
  now = new Date().toISOString(),
): Promise<RetentionCleanupResult> {
  if (!organizationId || organizationId.length > 128 || !Number.isFinite(Date.parse(now))) {
    throw new Error("Retention cleanup identity or timestamp is invalid.");
  }

  const policies = await db.prepare(`SELECT rp.record_type AS recordType,
          rp.retention_days AS retentionDays
     FROM retention_policies rp
     JOIN organizations o ON o.id = rp.organization_id
    WHERE rp.organization_id = ? AND o.status = 'active'
      AND rp.record_type IN ('notifications','metric_snapshots')
    ORDER BY rp.record_type
    LIMIT 10`).bind(organizationId).all<RetentionPolicyRow>();

  const result: RetentionCleanupResult = {
    policiesChecked: policies.results.length,
    recordsDeleted: 0,
    auditEventsWritten: 0,
    skippedPolicies: 0,
  };

  for (const policy of policies.results) {
    if ((policy.recordType !== "notifications" && policy.recordType !== "metric_snapshots") ||
        !Number.isInteger(policy.retentionDays) ||
        policy.retentionDays < 1 || policy.retentionDays > MAX_RETENTION_DAYS) {
      result.skippedPolicies += 1;
      continue;
    }

    const cutoff = new Date(Date.parse(now) - policy.retentionDays * 86_400_000).toISOString();
    const countSql = policy.recordType === "notifications"
      ? "SELECT COUNT(*) AS count FROM notifications WHERE organization_id = ? AND created_at < ?"
      : "SELECT COUNT(*) AS count FROM metric_snapshots WHERE organization_id = ? AND captured_at < ?";
    const countRows = await db.prepare(countSql).bind(organizationId, cutoff).all<RetentionCountRow>();
    const candidateCount = countRows.results[0]?.count ?? 0;
    if (!Number.isSafeInteger(candidateCount) || candidateCount <= 0) continue;

    const auditId = crypto.randomUUID();
    const deleteSql = policy.recordType === "notifications"
      ? `DELETE FROM notifications
          WHERE id IN (
            SELECT id FROM notifications
             WHERE organization_id = ? AND created_at < ?
             ORDER BY created_at ASC, id ASC
             LIMIT ?
          )
          AND EXISTS (SELECT 1 FROM audit_events WHERE id = ? AND organization_id = ?
            AND action = 'retention.cleanup.started')`
      : `DELETE FROM metric_snapshots
          WHERE rowid IN (
            SELECT rowid FROM metric_snapshots
             WHERE organization_id = ? AND captured_at < ?
             ORDER BY captured_at ASC, rowid ASC
             LIMIT ?
          )
          AND EXISTS (SELECT 1 FROM audit_events WHERE id = ? AND organization_id = ?
            AND action = 'retention.cleanup.started')`;

    const batch = await db.batch([
      db.prepare(`INSERT INTO audit_events
        (id, organization_id, actor_type, action, target_type, target_id,
         outcome, correlation_id, metadata_json)
        SELECT ?, ?, 'system', 'retention.cleanup.started', 'retention_policy',
               ?, 'allowed', ?, json_object(
                 'recordType', ?, 'candidateCount', ?, 'cutoff', ?, 'batchLimit', ?
               )
        WHERE NOT EXISTS (SELECT 1 FROM audit_events WHERE id = ?)`)
        .bind(auditId, organizationId, policy.recordType, auditId,
          policy.recordType, candidateCount, cutoff, MAX_DELETE_BATCH, auditId),
      db.prepare(deleteSql).bind(organizationId, cutoff, MAX_DELETE_BATCH, auditId, organizationId),
      db.prepare(`UPDATE audit_events
        SET action = 'retention.records.purged',
            metadata_json = json_set(metadata_json, '$.deletedCount', changes())
        WHERE id = ? AND organization_id = ? AND action = 'retention.cleanup.started'`)
        .bind(auditId, organizationId),
    ]);

    if (batch[0]?.meta?.changes !== 1) {
      result.skippedPolicies += 1;
      continue;
    }
    result.auditEventsWritten += 1;
    result.recordsDeleted += batch[1]?.meta?.changes ?? 0;
    if (batch[2]?.meta?.changes !== 1) {
      throw new Error("Retention cleanup audit record was created but could not be finalized.");
    }
  }

  return result;
}
