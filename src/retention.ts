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

export interface RetentionCleanupResult {
  policiesChecked: number;
  recordsDeleted: number;
  auditEventsWritten: number;
  skippedPolicies: number;
}

const MAX_RETENTION_DAYS = 3650;
const MAX_DELETE_BATCH = 500;

/**
 * Purges only explicitly configured, low-risk ephemeral record types.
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
    const auditId = crypto.randomUUID();
    const deleteSql = policy.recordType === "notifications"
      ? `DELETE FROM notifications
          WHERE id IN (
            SELECT id FROM notifications
             WHERE organization_id = ? AND created_at < ?
             ORDER BY created_at ASC, id ASC
             LIMIT ?
          )`
      : `DELETE FROM metric_snapshots
          WHERE rowid IN (
            SELECT rowid FROM metric_snapshots
             WHERE organization_id = ? AND captured_at < ?
             ORDER BY captured_at ASC, rowid ASC
             LIMIT ?
          )`;

    const batch = await db.batch([
      db.prepare(deleteSql).bind(organizationId, cutoff, MAX_DELETE_BATCH),
      db.prepare(`INSERT INTO audit_events
        (id, organization_id, actor_type, action, target_type, target_id,
         outcome, correlation_id, metadata_json)
        SELECT ?, ?, 'system', 'retention.records.purged', 'retention_policy',
               ?, 'allowed', ?, json_object(
                 'recordType', ?, 'deletedCount', changes(), 'cutoff', ?
               )
        WHERE changes() > 0`)
        .bind(auditId, organizationId, policy.recordType, auditId, policy.recordType, cutoff),
    ]);

    const deleted = batch[0]?.meta?.changes ?? 0;
    const audited = batch[1]?.meta?.changes ?? 0;
    if (deleted > 0 && audited !== 1) {
      throw new Error("Retention cleanup deleted records without its required audit event.");
    }
    result.recordsDeleted += deleted;
    result.auditEventsWritten += audited;
  }

  return result;
}
