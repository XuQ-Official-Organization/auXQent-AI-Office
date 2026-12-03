import { validateAutomationTrigger } from "./orchestration";

interface SchedulerStatement {
  bind(...values: unknown[]): SchedulerStatement;
  all<T>(): Promise<{ results: T[] }>;
}

interface SchedulerBatchResult {
  meta?: { changes?: number };
}

export interface AutomationSchedulerDatabase {
  prepare(sql: string): SchedulerStatement;
  batch(statements: SchedulerStatement[]): Promise<SchedulerBatchResult[]>;
}

interface ScheduledAutomation {
  id: string;
  organizationId: string;
  triggerConfig: string;
  createdAt: string;
}

export interface AutomationScheduleResult {
  scanned: number;
  created: number;
  skipped: number;
  invalid: number;
}

/**
 * Creates one pending automation_run per UTC interval bucket.
 * This scheduler never interprets action_config or executes automation actions.
 */
export async function scheduleDueAutomations(
  db: AutomationSchedulerDatabase,
  now: string = new Date().toISOString(),
): Promise<AutomationScheduleResult> {
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new Error("Automation scheduler timestamp is invalid.");

  const query = await db.prepare(
    `SELECT id, organization_id AS organizationId,
            trigger_config AS triggerConfig, created_at AS createdAt
       FROM automations a
       JOIN organizations o ON o.id = a.organization_id
      WHERE a.status = 'active' AND a.trigger_type = 'schedule'
        AND o.status = 'active'
      ORDER BY a.organization_id, a.id
      LIMIT 250`
  ).all<ScheduledAutomation>();

  const result: AutomationScheduleResult = {
    scanned: query.results.length, created: 0, skipped: 0, invalid: 0,
  };

  for (const automation of query.results) {
    let config: unknown;
    try {
      config = JSON.parse(automation.triggerConfig);
    } catch {
      result.invalid += 1;
      continue;
    }
    const validation = validateAutomationTrigger("schedule", config);
    if (!validation.valid) {
      result.invalid += 1;
      continue;
    }
    const intervalMs = validation.normalizedConfig.intervalMinutes! * 60_000;
    const bucketMs = Math.floor(nowMs / intervalMs) * intervalMs;
    const createdAtMs = Date.parse(automation.createdAt);
    if (!Number.isFinite(createdAtMs) || bucketMs < createdAtMs) {
      result.skipped += 1;
      continue;
    }

    const scheduledFor = new Date(bucketMs).toISOString();
    const runId = crypto.randomUUID();
    const triggerPayload = JSON.stringify({
      trigger: "schedule",
      scheduledFor,
      intervalMinutes: validation.normalizedConfig.intervalMinutes,
    });
    const batch = await db.batch([
      db.prepare(`INSERT INTO automation_schedule_ticks
        (organization_id, automation_id, scheduled_for, run_id)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(automation_id, scheduled_for) DO NOTHING
        RETURNING run_id`)
        .bind(automation.organizationId, automation.id, scheduledFor, runId),
      db.prepare(`INSERT INTO automation_runs
        (id, organization_id, automation_id, status, trigger_payload)
        SELECT ?, ?, ?, 'pending', ?
        WHERE changes() = 1`)
        .bind(runId, automation.organizationId, automation.id, triggerPayload),
      db.prepare(`INSERT INTO audit_events
        (id, organization_id, actor_type, action, target_type, target_id,
         outcome, correlation_id, metadata_json)
        SELECT ?, ?, 'system', 'automation.schedule.tick', 'automation_run',
               ?, 'allowed', ?, ?
        WHERE changes() = 1`)
        .bind(crypto.randomUUID(), automation.organizationId, runId, runId,
          JSON.stringify({ automationId: automation.id, scheduledFor, executionEnabled: false })),
    ]);

    if (batch[0]?.meta?.changes === 1 &&
        batch[1]?.meta?.changes === 1 &&
        batch[2]?.meta?.changes === 1) {
      result.created += 1;
    } else {
      result.skipped += 1;
    }
  }
  return result;
}
