import type { Env } from "../types";

export type MonitorSeverity = "info" | "warning" | "critical";
export interface MonitorIssue {
  code: string;
  severity: MonitorSeverity;
  count: number;
  summary: string;
}
export interface MonitoringOverview {
  generatedAt: string;
  status: "healthy" | "attention" | "degraded";
  checks: {
    providerConnectionsNeedingAttention: number;
    failedProviderSyncs: number;
    staleProviderSyncs: number;
    failedTaskRuns24h: number;
    overdueTasks: number;
    failedAuditActions24h: number;
  };
  issues: MonitorIssue[];
}

export async function getMonitoringOverview(env: Env, ownerId: string): Promise<MonitoringOverview> {
  const [connections, failedSyncs, staleSyncs, failedRuns, overdueTasks, failedAudit] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS count FROM provider_connections WHERE owner_id = ? AND status IN ('needs_reauthorization','degraded')").bind(ownerId).first<{ count: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS count FROM provider_sync_state WHERE owner_id = ? AND status = 'failed'").bind(ownerId).first<{ count: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS count FROM provider_sync_state WHERE owner_id = ? AND status IN ('running','partial') AND COALESCE(last_attempt_at, updated_at) < datetime('now','-24 hours')").bind(ownerId).first<{ count: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS count FROM task_runs WHERE owner_id = ? AND status = 'failed' AND updated_at >= datetime('now','-24 hours')").bind(ownerId).first<{ count: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS count FROM tasks WHERE owner_id = ? AND due_at IS NOT NULL AND julianday(due_at) < julianday('now') AND status NOT IN ('completed','cancelled')").bind(ownerId).first<{ count: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS count FROM audit_events WHERE owner_id = ? AND result = 'failed' AND created_at >= datetime('now','-24 hours')").bind(ownerId).first<{ count: number }>()
  ]);
  const checks = {
    providerConnectionsNeedingAttention: Number(connections?.count || 0),
    failedProviderSyncs: Number(failedSyncs?.count || 0),
    staleProviderSyncs: Number(staleSyncs?.count || 0),
    failedTaskRuns24h: Number(failedRuns?.count || 0),
    overdueTasks: Number(overdueTasks?.count || 0),
    failedAuditActions24h: Number(failedAudit?.count || 0)
  };
  const issues: MonitorIssue[] = [];
  if (checks.providerConnectionsNeedingAttention) issues.push({
    code: "provider_connection_attention", severity: "warning", count: checks.providerConnectionsNeedingAttention,
    summary: "Provider connections are disconnected, degraded, or need reauthorization."
  });
  if (checks.failedProviderSyncs) issues.push({
    code: "provider_sync_failed", severity: "critical", count: checks.failedProviderSyncs,
    summary: "Provider synchronization attempts have failed."
  });
  if (checks.staleProviderSyncs) issues.push({
    code: "provider_sync_stale", severity: "warning", count: checks.staleProviderSyncs,
    summary: "Provider synchronization is running or partial without a recent update."
  });
  if (checks.failedTaskRuns24h) issues.push({
    code: "task_run_failed", severity: "warning", count: checks.failedTaskRuns24h,
    summary: "Manual task run records were marked failed in the last 24 hours."
  });
  if (checks.overdueTasks) issues.push({
    code: "tasks_overdue", severity: "warning", count: checks.overdueTasks,
    summary: "Open tasks have passed their due date."
  });
  if (checks.failedAuditActions24h) issues.push({
    code: "audit_action_failed", severity: "warning", count: checks.failedAuditActions24h,
    summary: "Provider or administrative actions failed in the last 24 hours."
  });
  const critical = issues.some((issue) => issue.severity === "critical");
  return {
    generatedAt: new Date().toISOString(),
    status: critical ? "degraded" : issues.length ? "attention" : "healthy",
    checks,
    issues
  };
}
