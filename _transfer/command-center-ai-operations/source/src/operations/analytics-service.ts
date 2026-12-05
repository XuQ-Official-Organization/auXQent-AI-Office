import type { Env } from "../types";

type CountRow = { status?: string; priority?: string; provider_key?: string; resource_type?: string; count: number };

export interface AnalyticsOverview {
  generatedAt: string;
  totals: {
    tasks: number;
    openTasks: number;
    overdueTasks: number;
    agents: number;
    knowledgeDocuments: number;
    orchestrationPlans: number;
    taskRuns: number;
    providerConnections: number;
    discoveredResources: number;
    activityEvents7d: number;
  };
  tasksByStatus: CountRow[];
  tasksByPriority: CountRow[];
  agentsByStatus: CountRow[];
  knowledgeByStatus: CountRow[];
  plansByStatus: CountRow[];
  runsByStatus: CountRow[];
  connectionsByProvider: CountRow[];
  resourcesByProvider: CountRow[];
}

export async function getAnalyticsOverview(env: Env, ownerId: string): Promise<AnalyticsOverview> {
  const [
    tasksByStatus, tasksByPriority, overdue, agentsByStatus, knowledgeByStatus,
    plansByStatus, runsByStatus, connectionsByProvider, resourcesByProvider,
    taskEvents, taskRunEvents, agentEvents, knowledgeEvents, orchestrationEvents, providerAuditEvents
  ] = await Promise.all([
    env.DB.prepare("SELECT status, COUNT(*) AS count FROM tasks WHERE owner_id = ? GROUP BY status ORDER BY status").bind(ownerId).all<CountRow>(),
    env.DB.prepare("SELECT priority, COUNT(*) AS count FROM tasks WHERE owner_id = ? GROUP BY priority ORDER BY priority").bind(ownerId).all<CountRow>(),
    env.DB.prepare("SELECT COUNT(*) AS count FROM tasks WHERE owner_id = ? AND due_at IS NOT NULL AND julianday(due_at) < julianday('now') AND status NOT IN ('completed','cancelled')").bind(ownerId).first<{ count: number }>(),
    env.DB.prepare("SELECT status, COUNT(*) AS count FROM agent_profiles WHERE owner_id = ? GROUP BY status ORDER BY status").bind(ownerId).all<CountRow>(),
    env.DB.prepare("SELECT status, COUNT(*) AS count FROM knowledge_documents WHERE owner_id = ? GROUP BY status ORDER BY status").bind(ownerId).all<CountRow>(),
    env.DB.prepare("SELECT status, COUNT(*) AS count FROM orchestration_plans WHERE owner_id = ? GROUP BY status ORDER BY status").bind(ownerId).all<CountRow>(),
    env.DB.prepare("SELECT status, COUNT(*) AS count FROM task_runs WHERE owner_id = ? GROUP BY status ORDER BY status").bind(ownerId).all<CountRow>(),
    env.DB.prepare("SELECT provider_key, status, COUNT(*) AS count FROM provider_connections WHERE owner_id = ? GROUP BY provider_key, status ORDER BY provider_key, status").bind(ownerId).all<CountRow>(),
    env.DB.prepare("SELECT provider_key, resource_type, COUNT(*) AS count FROM resource_inventory WHERE owner_id = ? GROUP BY provider_key, resource_type ORDER BY provider_key, resource_type").bind(ownerId).all<CountRow>(),
    env.DB.prepare("SELECT COUNT(*) AS count FROM task_events WHERE owner_id = ? AND created_at >= datetime('now','-7 days')").bind(ownerId).first<{ count: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS count FROM task_run_events WHERE owner_id = ? AND created_at >= datetime('now','-7 days')").bind(ownerId).first<{ count: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS count FROM agent_events WHERE owner_id = ? AND created_at >= datetime('now','-7 days')").bind(ownerId).first<{ count: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS count FROM knowledge_events WHERE owner_id = ? AND created_at >= datetime('now','-7 days')").bind(ownerId).first<{ count: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS count FROM orchestration_events WHERE owner_id = ? AND created_at >= datetime('now','-7 days')").bind(ownerId).first<{ count: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS count FROM audit_events WHERE owner_id = ? AND created_at >= datetime('now','-7 days')").bind(ownerId).first<{ count: number }>()
  ]);
  const sum = (rows: CountRow[]) => rows.reduce((total, row) => total + Number(row.count || 0), 0);
  const taskCount = sum(tasksByStatus.results);
  const openTasks = tasksByStatus.results
    .filter((row) => row.status !== "completed" && row.status !== "cancelled")
    .reduce((total, row) => total + Number(row.count || 0), 0);
  return {
    generatedAt: new Date().toISOString(),
    totals: {
      tasks: taskCount,
      openTasks,
      overdueTasks: Number(overdue?.count || 0),
      agents: sum(agentsByStatus.results),
      knowledgeDocuments: sum(knowledgeByStatus.results),
      orchestrationPlans: sum(plansByStatus.results),
      taskRuns: sum(runsByStatus.results),
      providerConnections: sum(connectionsByProvider.results),
      discoveredResources: sum(resourcesByProvider.results),
      activityEvents7d: Number(taskEvents?.count || 0) + Number(agentEvents?.count || 0) +
        Number(knowledgeEvents?.count || 0) + Number(orchestrationEvents?.count || 0) +
        Number(taskRunEvents?.count || 0) + Number(providerAuditEvents?.count || 0)
    },
    tasksByStatus: tasksByStatus.results,
    tasksByPriority: tasksByPriority.results,
    agentsByStatus: agentsByStatus.results,
    knowledgeByStatus: knowledgeByStatus.results,
    plansByStatus: plansByStatus.results,
    runsByStatus: runsByStatus.results,
    connectionsByProvider: connectionsByProvider.results,
    resourcesByProvider: resourcesByProvider.results
  };
}
