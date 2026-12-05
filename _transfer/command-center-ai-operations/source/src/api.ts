import { ensureOwnerData, listProjects, ownsProject } from "./db";
import type { Env, Project } from "./types";
import { getProviderDefinition, listProviderDefinitions } from "./integrations/registry";
import { deleteProviderCredential, loadProviderCredential, storeProviderCredential } from "./integrations/credential-vault";
import { createCloudflareAdapter, verifyCloudflareToken } from "./integrations/cloudflare-adapter";
import { createGitHubAdapter } from "./integrations/github-adapter";
import { createGitHubInstallationToken, fetchGitHubInstallation } from "./integrations/github-app-auth";
import { createSupabaseAdapter, verifySupabaseToken } from "./integrations/supabase-adapter";
import { createVercelAdapter, verifyVercelToken } from "./integrations/vercel-adapter";
import { createActionApproval, decideActionApproval } from "./operations/approval-service";
import { addTaskDependency, createManualTaskRun, createTask, listTaskDependencies, listTaskEvents, listTaskRunEvents, listTaskRuns, listTasks, updateTask, updateTaskRunStatus } from "./operations/task-service";
import type { TaskPriority, TaskRunStatus, TaskStatus } from "./operations/task-service";
import { createTaskComment, createTaskFromTemplate, createTaskTemplateFromTask, deleteTaskTemplate, listTaskComments, listTaskTemplates } from "./operations/task-enhancements-service";
import { assignAgentToTask, createAgent, listAgentAssignments, listAgentEvents, listAgents, updateAgentAssignment, updateAgentStatus } from "./operations/agent-service";
import type { AgentOperatingMode, AgentType, AgentStatus, AssignmentStatus } from "./operations/agent-service";
import { createKnowledgeDocument, getKnowledgeDocument, listKnowledgeDocuments, listKnowledgeEvents, listKnowledgeVersions, updateKnowledgeDocument } from "./operations/knowledge-service";
import { getAnalyticsOverview } from "./operations/analytics-service";
import { captureAnalyticsSnapshot, listAnalyticsSnapshots } from "./operations/analytics-snapshot-service";
import { getMonitoringOverview } from "./operations/monitoring-service";
import { evaluateMonitoringIncidents, listMonitoringIncidents, listMonitoringIncidentEvents, updateMonitoringIncident } from "./operations/monitoring-incident-service";
import type { MonitoringIncidentStatus } from "./operations/monitoring-incident-service";
import { createOrchestrationPlan, listOrchestrationEvents, listOrchestrationPlans, updateOrchestrationPlanStatus } from "./operations/orchestration-service";
import type { OrchestrationStatus } from "./operations/orchestration-service";
import type { KnowledgeSourceType, KnowledgeStatus } from "./operations/knowledge-service";
import { hasBoundedJsonBody, isSameOriginJson } from "./security/request-guards";
import { getCentralAgentContext, getCentralAgentProfile, listCentralAgentIntakes, submitCentralAgentIntake } from "./operations/central-agent-service";
import { addAIOfficeMember, createAIOffice, createAIOfficeHandoff, listAIOfficeEvents, listAIOfficeMembers, listAIOfficeResources, listAIOffices, listAIOfficeHandoffs, linkAIOfficeResource, updateAIOfficeHandoffStatus, updateAIOfficeMemberStatus, updateAIOfficeStatus } from "./operations/ai-office-service";
import type { AIOfficeHandoffStatus, AIOfficeMembershipStatus, AIOfficeResourceType, AIOfficeRole, AIOfficeStatus } from "./operations/ai-office-service";
import { createConversation, listConversations, listConversationEvents, listConversationMessages, markConversationRead, sendConversationMessage, updateConversationStatus } from "./operations/messenger-service";
import { cancelAutomationRun, createAutomationTrigger, createAutomationVersion, createAutomationWorkflow, listAutomationVersions, listAutomationRunSteps, listAutomationRuns, listAutomationWorkflows, planAutomationRun, updateAutomationWorkflowStatus } from "./operations/automation-service";
import type { AutomationStepInput, AutomationTriggerType, AutomationWorkflowStatus } from "./operations/automation-service";
import { createAIModelProfile, createAIProviderConnection, createAIRoutingProfile, listAIProviderControlPlane, previewAIRoutingProfile, revokeAIProviderCredential, storeAIProviderCredential } from "./ai/providers/service";
import type { AIProviderKey } from "./ai/providers/registry";
import type { ConversationContextType, ConversationStatus } from "./operations/messenger-service";
import { createMCPServer, listMCPRegistry, previewMCPTool, registerMCPToolMetadata, revokeMCPServerCredential, revokeMCPServer, storeMCPServerCredential, updateMCPServerReview } from "./operations/mcp-registry-service";
import type { MCPServerStatus, MCPToolRisk, MCPTransport, MCPTrustLevel } from "./operations/mcp-registry-service";
import { getAdminControlPlane, updateAdminNotifications, updateAdminPreferences, updateAdminProfile } from "./operations/admin-service";
import type { AdminDateFormat, AdminDensity, AdminLandingView, AdminTheme } from "./operations/admin-service";
import { enforceApiRateLimit } from "./security/rate-limit";

const json = (data: unknown, status = 200): Response =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

const cleanText = (value: unknown, max: number): string =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

const validUrl = (value: string): boolean => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch { return false; }
};
const safeProviderUrl = (value: unknown): string | null => {
  const raw = cleanText(value, 2048);
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch { return null; }
};

const cleanColor = (value: unknown): string =>
  /^#[0-9a-fA-F]{6}$/.test(String(value ?? "")) ? String(value) : "#8b7cf6";
const readSmallJson = async (request: Request, maxBytes = 8192): Promise<Record<string, unknown> | null> => {
  const declaredLength = Number(request.headers.get("Content-Length") ?? 0);
  if (declaredLength > maxBytes) return null;
  const raw = await request.text();
  if (!raw || new TextEncoder().encode(raw).byteLength > maxBytes) return null;
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
};

const providerError = (error: unknown): string => {
  const code = error instanceof Error ? error.message : "";
  return ({
    cloudflare_authorization_failed: "Cloudflare rejected this token or its permissions.",
    cloudflare_request_failed: "Cloudflare could not complete the request.",
    cloudflare_response_invalid: "Cloudflare returned an unexpected response.",
    cloudflare_token_inactive: "This Cloudflare token is not active.",
    cloudflare_token_invalid: "The Cloudflare token format is invalid.",
    cloudflare_connection_invalid: "The Cloudflare connection is invalid.",
    cloudflare_cursor_invalid: "The discovery cursor is invalid.",
    cloudflare_resource_type_unsupported: "This Cloudflare resource type is not supported yet.",
    github_app_not_configured: "GitHub App credentials are not configured on the Worker.",
    github_app_private_key_invalid: "The GitHub App private key is invalid.",
    github_installation_id_invalid: "The GitHub installation identifier is invalid.",
    github_installation_authorization_failed: "GitHub could not verify this App installation.",
    github_installation_response_invalid: "GitHub returned an unexpected installation response.",
    github_provider_unavailable: "GitHub is temporarily unavailable.",
    github_installation_verification_failed: "GitHub installation verification failed.",
    github_credential_unavailable: "The encrypted GitHub installation reference is unavailable.",
    github_connection_invalid: "The GitHub connection is invalid.",
    github_authorization_failed: "GitHub authorization must be renewed.",
    github_resource_type_unsupported: "This GitHub resource type is not supported yet.",
    github_cursor_invalid: "The GitHub discovery cursor is invalid.",
    supabase_token_invalid: "The Supabase access token format is invalid.",
    supabase_authorization_failed: "Supabase rejected this token or its permissions.",
    supabase_request_failed: "Supabase could not complete the request.",
    supabase_response_invalid: "Supabase returned an unexpected response.",
    supabase_provider_unavailable: "Supabase is temporarily unavailable.",
    supabase_resource_not_found: "The Supabase organization or project was not found.",
    supabase_connection_invalid: "The Supabase connection is invalid.",
    supabase_cursor_invalid: "The Supabase discovery cursor is invalid.",
    supabase_resource_type_unsupported: "This Supabase resource type is not supported yet.",
    supabase_credential_unavailable: "The encrypted Supabase credential is unavailable.",
    vercel_token_invalid: "The Vercel access token format is invalid.",
    vercel_authorization_failed: "Vercel rejected this token or its permissions.",
    vercel_request_failed: "Vercel could not complete the request.",
    vercel_response_invalid: "Vercel returned an unexpected response.",
    vercel_provider_unavailable: "Vercel is temporarily unavailable.",
    vercel_resource_not_found: "The Vercel account or resource was not found.",
    vercel_connection_invalid: "The Vercel connection is invalid.",
    vercel_cursor_invalid: "The Vercel discovery cursor is invalid.",
    vercel_resource_type_unsupported: "This Vercel resource type is not supported yet.",
    vercel_credential_unavailable: "The encrypted Vercel credential is unavailable."
  } as Record<string, string>)[code] ?? "The provider request could not be completed.";
};

export async function handleApi(request: Request, env: Env, ownerId: string): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (request.method === "GET" && path === "/api/health") {
    return json({ ok: true, app: env.APP_NAME ?? "XûQ Central Command Center" });
  }

  // Apply one CSRF boundary to every state-changing API route, including workspace and backup operations.
  if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
    if (!isSameOriginJson(request, url)) return json({ error: "Same-origin JSON requests are required." }, 403);
    if (!(await hasBoundedJsonBody(request))) return json({ error: "The request body is invalid or exceeds the 1 MiB limit." }, 413);
  }
  await ensureOwnerData(env, ownerId);
  if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
    try {
      const decision = await enforceApiRateLimit(env, ownerId, path);
      if (!decision.allowed) {
        return new Response(JSON.stringify({ error: "Too many changes were submitted. Wait before trying again." }), {
          status: 429,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Retry-After": String(decision.retryAfterSeconds) }
        });
      }
    } catch {
      return json({ error: "The mutation rate-limit service is unavailable until migration 0023 is applied." }, 503);
    }
  }

  if (path === "/api/tasks" && request.method === "GET") {
    try {
      const status = url.searchParams.get("status") as TaskStatus | null;
      const tasks = await listTasks(env, ownerId, status, Number(url.searchParams.get("limit") ?? 100));
      return json({ tasks });
    } catch {
      return json({ error: "The task status or list limit is invalid." }, 400);
    }
  }

  if (path === "/api/tasks" && request.method === "POST") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid task request is required." }, 400);
    const priority = cleanText(body.priority, 20) as TaskPriority;
    const workspaceId = body.workspace_id === null || body.workspace_id === "" ? null : cleanText(body.workspace_id, 128);
    const dueValue = body.due_at === null || body.due_at === "" ? null : cleanText(body.due_at, 40);
    let dueAt: string | null = null;
    if (dueValue) {
      const timestamp = Date.parse(dueValue);
      if (!Number.isFinite(timestamp)) return json({ error: "The due date is invalid." }, 400);
      dueAt = new Date(timestamp).toISOString();
    }
    try {
      const task = await createTask(env, ownerId, ownerId, {
        title: cleanText(body.title, 121),
        description: cleanText(body.description, 4001),
        priority: priority || "normal",
        workspaceId,
        dueAt
      });
      return json({ task }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        task_title_invalid: "Task title must contain 1–120 characters.",
        task_description_invalid: "Task description must be 4,000 characters or fewer.",
        task_priority_invalid: "Choose a valid task priority.",
        task_workspace_not_found: "The selected workspace does not exist in this account.",
        task_due_date_invalid: "The due date is invalid."
      };
      return json({ error: messages[code] ?? "The task could not be created." }, code === "task_workspace_not_found" ? 404 : 400);
    }
  }

  if (path === "/api/task-templates" && request.method === "GET") {
    try { return json({ templates: await listTaskTemplates(env, ownerId) }); }
    catch { return json({ error: "Task templates are unavailable until migration 0015 is applied." }, 503); }
  }

  if (path === "/api/task-templates" && request.method === "POST") {
    const body = await readSmallJson(request);
    if (!body || typeof body.task_id !== "string") return json({ error: "Choose a task to save as a template." }, 400);
    const offset = body.due_offset_days === null || body.due_offset_days === "" || body.due_offset_days === undefined
      ? null : Number(body.due_offset_days);
    try {
      return json({ template: await createTaskTemplateFromTask(env, ownerId, body.task_id, offset) }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string,string> = {
        task_template_due_offset_invalid: "Due offset must be between 0 and 365 days.",
        task_template_source_not_found: "The source task was not found in this account."
      };
      return json({ error: messages[code] ?? "The task template could not be created." }, code === "task_template_source_not_found" ? 404 : 400);
    }
  }

  const taskTemplateMatch = path.match(/^\/api\/task-templates\/([\w-]+)$/);
  if (taskTemplateMatch && request.method === "DELETE") {
    const deleted = await deleteTaskTemplate(env, ownerId, taskTemplateMatch[1]);
    return deleted ? json({ deleted: true }) : json({ error: "Task template not found." }, 404);
  }

  const taskTemplateCreateMatch = path.match(/^\/api\/task-templates\/([\w-]+)\/tasks$/);
  if (taskTemplateCreateMatch && request.method === "POST") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid workspace selection is required." }, 400);
    const workspaceId = body.workspace_id === null || body.workspace_id === "" || body.workspace_id === undefined
      ? null : cleanText(body.workspace_id, 128);
    try {
      const task = await createTaskFromTemplate(env, ownerId, ownerId, taskTemplateCreateMatch[1], workspaceId);
      return json({ task }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      return json({ error: code === "task_template_not_found" ? "Task template not found." : "A task could not be created from this template." }, code === "task_template_not_found" ? 404 : 400);
    }
  }

  const taskCommentsMatch = path.match(/^\/api\/tasks\/([\w-]+)\/comments$/);
  if (taskCommentsMatch && request.method === "GET") {
    const task = await env.DB.prepare("SELECT id FROM tasks WHERE id = ? AND owner_id = ?")
      .bind(taskCommentsMatch[1], ownerId).first<{ id: string }>();
    if (!task) return json({ error: "Task not found." }, 404);
    return json({ comments: await listTaskComments(env, ownerId, task.id) });
  }
  if (taskCommentsMatch && request.method === "POST") {
    const body = await readSmallJson(request);
    if (!body || typeof body.body !== "string") return json({ error: "A comment is required." }, 400);
    try {
      return json({ comment: await createTaskComment(env, ownerId, ownerId, taskCommentsMatch[1], cleanText(body.body, 2001)) }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string,string> = {
        task_comment_body_invalid: "A comment must contain 1–2,000 characters.",
        task_comment_task_not_found: "Task not found."
      };
      return json({ error: messages[code] ?? "The comment could not be added." }, code === "task_comment_task_not_found" ? 404 : 400);
    }
  }

  const taskRunsMatch = path.match(/^\/api\/tasks\/([\w-]+)\/runs$/);
  if (taskRunsMatch && request.method === "GET") {
    const task = await env.DB.prepare("SELECT id FROM tasks WHERE id = ? AND owner_id = ?")
      .bind(taskRunsMatch[1], ownerId).first<{ id: string }>();
    if (!task) return json({ error: "Task not found." }, 404);
    return json({ runs: await listTaskRuns(env, ownerId, task.id) });
  }
  if (taskRunsMatch && request.method === "POST") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid manual run request is required." }, 400);
    if (body.execution_mode && body.execution_mode !== "manual") {
      return json({ error: "Agent and automation execution are disabled. Only manual run records are available." }, 403);
    }
    try {
      const run = await createManualTaskRun(env, ownerId, ownerId, taskRunsMatch[1],
        (typeof body?.idempotency_key === "string" ? body.idempotency_key : undefined));
      return json({ run }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        task_run_task_not_found: "Task not found.",
        task_run_task_terminal: "Completed or cancelled tasks cannot start a new run.",
        task_run_idempotency_invalid: "The idempotency key is too long.",
        task_run_idempotency_conflict: "This idempotency key is already used for a different task run."
      };
      return json({ error: messages[code] ?? "The manual run could not be recorded." }, code === "task_run_task_not_found" ? 404 : 400);
    }
  }

  const taskRunEventsMatch = path.match(/^\/api\/task-runs\/([\w-]+)\/events$/);
  if (taskRunEventsMatch && request.method === "GET") {
    const run = await env.DB.prepare("SELECT id FROM task_runs WHERE id = ? AND owner_id = ?")
      .bind(taskRunEventsMatch[1], ownerId).first<{ id: string }>();
    if (!run) return json({ error: "Task run not found." }, 404);
    return json({ events: await listTaskRunEvents(env, ownerId, run.id) });
  }

  const taskRunMatch = path.match(/^\/api\/task-runs\/([\w-]+)$/);
  if (taskRunMatch && request.method === "PATCH") {
    const body = await readSmallJson(request);
    if (!body || typeof body.status !== "string") return json({ error: "A valid run status is required." }, 400);
    try {
      const run = await updateTaskRunStatus(env, ownerId, ownerId, taskRunMatch[1],
        cleanText(body.status, 20) as TaskRunStatus,
        cleanText(body.result_summary, 2001),
        body.error_code ? cleanText(body.error_code, 81) : null);
      return run ? json({ run }) : json({ error: "Task run not found." }, 404);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        task_run_status_invalid: "Choose a valid task run status.",
        task_run_transition_invalid: "That task run status transition is not allowed.",
        task_run_summary_invalid: "The result summary must be 2,000 characters or fewer.",
        task_run_error_code_invalid: "The error code is invalid."
      };
      return json({ error: messages[code] ?? "The task run could not be updated." }, 400);
    }
  }

  const taskEventsMatch = path.match(/^\/api\/tasks\/([\w-]+)\/events$/);
  if (taskEventsMatch && request.method === "GET") {
    const task = await env.DB.prepare("SELECT id FROM tasks WHERE id = ? AND owner_id = ?")
      .bind(taskEventsMatch[1], ownerId).first<{ id: string }>();
    if (!task) return json({ error: "Task not found." }, 404);
    return json({ events: await listTaskEvents(env, ownerId, task.id) });
  }

  const taskDependenciesMatch = path.match(/^\/api\/tasks\/([\w-]+)\/dependencies$/);
  if (taskDependenciesMatch && request.method === "GET") {
    const task = await env.DB.prepare("SELECT id FROM tasks WHERE id = ? AND owner_id = ?")
      .bind(taskDependenciesMatch[1], ownerId).first<{ id: string }>();
    if (!task) return json({ error: "Task not found." }, 404);
    return json({ dependencies: await listTaskDependencies(env, ownerId, task.id) });
  }
  if (taskDependenciesMatch && request.method === "POST") {
    const body = await readSmallJson(request);
    const dependsOnTaskId = cleanText(body?.depends_on_task_id, 128);
    if (!dependsOnTaskId) return json({ error: "Choose a task dependency." }, 400);
    try {
      await addTaskDependency(env, ownerId, ownerId, taskDependenciesMatch[1], dependsOnTaskId);
      return json({ added: true }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        task_dependency_cycle: "This dependency would create a task cycle.",
        task_not_found: "One or both tasks were not found in this account."
      };
      return json({ error: messages[code] ?? "The dependency could not be added." }, 400);
    }
  }

  const taskMatch = path.match(/^\/api\/tasks\/([\w-]+)$/);
  if (taskMatch && request.method === "PATCH") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid task update is required." }, 400);
    const input: {
      title?: string; description?: string; priority?: TaskPriority; status?: TaskStatus;
      workspaceId?: string | null; dueAt?: string | null;
    } = {};
    if ("title" in body) input.title = cleanText(body.title, 121);
    if ("description" in body) input.description = cleanText(body.description, 4001);
    if ("priority" in body) input.priority = cleanText(body.priority, 20) as TaskPriority;
    if ("status" in body) input.status = cleanText(body.status, 30) as TaskStatus;
    if ("workspace_id" in body) input.workspaceId = body.workspace_id === null || body.workspace_id === "" ? null : cleanText(body.workspace_id, 128);
    if ("due_at" in body) {
      const dueValue = body.due_at === null || body.due_at === "" ? null : cleanText(body.due_at, 40);
      if (dueValue) {
        const timestamp = Date.parse(dueValue);
        if (!Number.isFinite(timestamp)) return json({ error: "The due date is invalid." }, 400);
        input.dueAt = new Date(timestamp).toISOString();
      } else input.dueAt = null;
    }
    try {
      const task = await updateTask(env, ownerId, ownerId, taskMatch[1], input);
      return task ? json({ task }) : json({ error: "Task not found." }, 404);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        task_title_invalid: "Task title must contain 1–120 characters.",
        task_description_invalid: "Task description must be 4,000 characters or fewer.",
        task_priority_invalid: "Choose a valid task priority.",
        task_status_invalid: "Choose a valid task status.",
        task_transition_invalid: "That task status transition is not allowed.",
        task_workspace_not_found: "The selected workspace does not exist in this account.",
        task_due_date_invalid: "The due date is invalid."
      };
      return json({ error: messages[code] ?? "The task could not be updated." }, code === "task_workspace_not_found" ? 404 : 400);
    }
  }

  if (request.method === "GET" && path === "/api/monitoring/incidents") {
    try {
      return json({ incidents: await listMonitoringIncidents(env, ownerId) });
    } catch {
      return json({ error: "Monitoring incident storage is unavailable until migration 0013 is applied." }, 503);
    }
  }

  if (request.method === "POST" && path === "/api/monitoring/evaluate") {
    try {
      const result = await evaluateMonitoringIncidents(env, ownerId, ownerId);
      return json(result);
    } catch {
      return json({ error: "Monitoring evaluation could not be recorded. Confirm migration 0013 is available." }, 503);
    }
  }

  const monitoringIncidentEventsMatch = path.match(/^\/api\/monitoring\/incidents\/([\w-]+)\/events$/);
  if (monitoringIncidentEventsMatch && request.method === "GET") {
    const incident = await env.DB.prepare("SELECT id FROM monitoring_incidents WHERE id = ? AND owner_id = ?")
      .bind(monitoringIncidentEventsMatch[1], ownerId).first<{ id: string }>();
    if (!incident) return json({ error: "Monitoring incident not found." }, 404);
    return json({ events: await listMonitoringIncidentEvents(env, ownerId, incident.id) });
  }

  const monitoringIncidentMatch = path.match(/^\/api\/monitoring\/incidents\/([\w-]+)$/);
  if (monitoringIncidentMatch && request.method === "PATCH") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid incident status is required." }, 400);
    try {
      const incident = await updateMonitoringIncident(env, ownerId, ownerId,
        monitoringIncidentMatch[1], cleanText(body.status, 20) as MonitoringIncidentStatus);
      return incident ? json({ incident }) : json({ error: "Monitoring incident not found." }, 404);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        monitoring_incident_status_invalid: "Choose a valid incident status.",
        monitoring_incident_transition_invalid: "That incident status transition is not allowed.",
        monitoring_incident_status_conflict: "The incident changed in another request. Refresh and try again."
      };
      return json({ error: messages[code] ?? "The incident could not be updated." }, 400);
    }
  }

  if (request.method === "GET" && path === "/api/monitoring/overview") {
    try {
      return json({ monitoring: await getMonitoringOverview(env, ownerId) });
    } catch {
      return json({ error: "Monitoring data is not available until the required module migrations are applied." }, 503);
    }
  }

  if (request.method === "GET" && path === "/api/analytics/snapshots") {
    try {
      return json({ snapshots: await listAnalyticsSnapshots(env, ownerId) });
    } catch {
      return json({ error: "Analytics snapshot storage is unavailable until migration 0014 is applied." }, 503);
    }
  }

  if (request.method === "POST" && path === "/api/analytics/snapshots") {
    try {
      return json({ snapshot: await captureAnalyticsSnapshot(env, ownerId) }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      return json({ error: code === "analytics_snapshot_too_large"
        ? "The current analytics report is too large to snapshot."
        : "Analytics snapshot could not be recorded. Confirm migration 0014 is available." }, 503);
    }
  }

  if (request.method === "GET" && path === "/api/analytics/overview") {
    try {
      return json({ analytics: await getAnalyticsOverview(env, ownerId) });
    } catch {
      return json({ error: "Analytics data is not available until the required module migrations are applied." }, 503);
    }
  }

  if (request.method === "GET" && path === "/api/mcp") {
    try { return json(await listMCPRegistry(env, ownerId)); }
    catch { return json({ error: "MCP registry is unavailable until migration 0021 is applied." }, 503); }
  }

  if (request.method === "POST" && ["/api/mcp-servers", "/api/mcp/servers"].includes(path)) {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid MCP server registration is required." }, 400);
    try {
      const server = await createMCPServer(env, ownerId, ownerId, {
        name: cleanText(body.name, 121), transport: cleanText(body.transport, 40) as MCPTransport, endpointUrl: cleanText(body.endpoint_url, 2049), scopes: Array.isArray(body.granted_scopes) ? body.granted_scopes.filter((value): value is string => typeof value === "string") : []
      });
      return json({ server }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        mcp_server_name_invalid: "Server name must contain 1–120 characters.",
        mcp_transport_invalid: "Choose Streamable HTTP or SSE transport.",
        mcp_endpoint_invalid: "MCP endpoints must use public HTTPS URLs without embedded credentials or local/private hosts.",
        mcp_scopes_invalid: "Scopes must be up to 12 unique, valid identifiers."
      };
      return json({ error: messages[code] ?? "The MCP server could not be registered." }, 400);
    }
  }

  const mcpCredentialMatch = path.match(/^\/api\/mcp-servers\/([\w-]+)\/credential$/) || path.match(/^\/api\/mcp\/servers\/([\w-]+)\/credential$/);
  if (mcpCredentialMatch && request.method === "PUT") {
    const body = await readSmallJson(request, 24_000);
    if (!body || typeof body.credential !== "string") return json({ error: "A valid MCP credential is required." }, 400);
    try {
      await storeMCPServerCredential(env, ownerId, ownerId, mcpCredentialMatch[1], body.credential);
      return json({ credential_stored: true, execution_enabled: false });
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        mcp_server_not_found: "MCP server not found.",
        mcp_credential_invalid: "Credential must contain 1–16,384 bytes."
      };
      return json({ error: messages[code] ?? "The encrypted MCP credential could not be stored." }, 400);
    }
  }
  if (mcpCredentialMatch && request.method === "DELETE") {
    try {
      await revokeMCPServerCredential(env, ownerId, ownerId, mcpCredentialMatch[1]);
      return json({ credential_revoked: true, execution_enabled: false });
    } catch { return json({ error: "MCP server not found." }, 404); }
  }

  const mcpReviewMatch = path.match(/^\/api\/mcp\/servers\/([\w-]+)\/trust$/);
  if (mcpReviewMatch && request.method === "PATCH") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid MCP review update is required." }, 400);
    try {
      const updated = await updateMCPServerReview(env, ownerId, ownerId, mcpReviewMatch[1],
        cleanText(body.trust_level, 20) as MCPTrustLevel,
        body.status ? cleanText(body.status, 20) as MCPServerStatus : undefined);
      return updated ? json({ updated: true, execution_enabled: false })
        : json({ error: "MCP server not found or already revoked." }, 404);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      return json({ error: code === "mcp_trust_invalid" ? "Choose a valid MCP trust level."
        : code === "mcp_status_invalid" ? "Choose a valid MCP server status."
        : "MCP server review could not be updated." }, 400);
    }
  }

  const mcpRevokeMatch = path.match(/^\/api\/mcp(?:-servers|\/servers)\/([\w-]+)\/revoke$/);
  if (mcpRevokeMatch && request.method === "POST") {
    const revoked = await revokeMCPServer(env, ownerId, ownerId, mcpRevokeMatch[1]);
    return revoked ? json({ revoked: true, execution_enabled: false })
      : json({ error: "MCP server not found." }, 404);
  }

  const mcpToolsMatch = path.match(/^\/api\/mcp-servers\/([\w-]+)\/tools$/) || path.match(/^\/api\/mcp\/servers\/([\w-]+)\/tools$/);
  if (mcpToolsMatch && request.method === "POST") {
    const body = await readSmallJson(request, 40_000);
    if (!body) return json({ error: "Valid MCP tool metadata is required." }, 400);
    try {
      const inputSchema = body.input_schema && typeof body.input_schema === "object" && !Array.isArray(body.input_schema) ? body.input_schema as Record<string, unknown> : {};
      const outputSchema = body.output_schema && typeof body.output_schema === "object" && !Array.isArray(body.output_schema) ? body.output_schema as Record<string, unknown> : null;
      const tool = await registerMCPToolMetadata(env, ownerId, ownerId, mcpToolsMatch[1], {
        name: cleanText(body.name, 121), description: cleanText(body.description, 2001), inputSchema,
        outputSchema, riskLevel: cleanText(body.risk_level, 40) as MCPToolRisk
      });
      return json({ tool }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        mcp_server_not_found: "MCP server not found.",
        mcp_tool_metadata_invalid: "Tool name and description exceed their allowed limits.",
        mcp_tool_risk_invalid: "Choose a valid tool risk classification.",
        mcp_tool_schema_invalid: "Tool schemas must be JSON objects within the size limit."
      };
      return json({ error: messages[code] ?? "MCP tool metadata could not be recorded." }, 400);
    }
  }

  const mcpToolPreviewMatch = path.match(/^\/api\/mcp\/tools\/([\w-]+)\/preview$/);
  if (mcpToolPreviewMatch && request.method === "GET") {
    const preview = await previewMCPTool(env, ownerId, mcpToolPreviewMatch[1]);
    return preview ? json({ preview }) : json({ error: "MCP tool metadata not found." }, 404);
  }

  if (request.method === "GET" && path === "/api/ai-providers") {
    try { return json(await listAIProviderControlPlane(env, ownerId)); }
    catch { return json({ error: "AI Provider configuration is unavailable until migration 0020 is applied." }, 503); }
  }

  if (request.method === "POST" && path === "/api/ai-provider-connections") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid AI provider connection is required." }, 400);
    try {
      const connection = await createAIProviderConnection(env, ownerId, ownerId, {
        providerKey: cleanText(body.provider_key, 40) as AIProviderKey,
        displayName: cleanText(body.display_name, 121),
        accountLabel: cleanText(body.account_label, 161),
        baseUrl: body.base_url === null || body.base_url === "" ? null : cleanText(body.base_url, 2049)
      });
      return json({ connection }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        ai_provider_unsupported: "Choose a supported AI provider.",
        ai_provider_name_invalid: "Connection name must contain 1–120 characters.",
        ai_provider_account_invalid: "Account label must be 160 characters or fewer.",
        ai_provider_url_invalid: "Custom provider URLs must be valid HTTPS URLs without embedded credentials."
      };
      return json({ error: messages[code] ?? "The AI provider connection could not be created." }, 400);
    }
  }

  const aiProviderCredentialMatch = path.match(/^\/api\/ai-provider-connections\/([\w-]+)\/credential$/);
  if (aiProviderCredentialMatch && request.method === "PUT") {
    const body = await readSmallJson(request, 24_000);
    if (!body || typeof body.credential !== "string") return json({ error: "A valid provider credential is required." }, 400);
    try {
      await storeAIProviderCredential(env, ownerId, ownerId, aiProviderCredentialMatch[1], body.credential);
      return json({ credential_stored: true, execution_enabled: false });
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        ai_provider_connection_not_found: "AI provider connection not found.",
        ai_provider_credential_not_required: "Cloudflare Workers AI uses a Worker binding and does not accept an API key here.",
        ai_provider_credential_invalid: "Credential must contain 1–16,384 bytes."
      };
      return json({ error: messages[code] ?? "The encrypted AI provider credential could not be stored." }, 400);
    }
  }
  if (aiProviderCredentialMatch && request.method === "DELETE") {
    try {
      await revokeAIProviderCredential(env, ownerId, ownerId, aiProviderCredentialMatch[1]);
      return json({ credential_revoked: true, execution_enabled: false });
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      return json({ error: code === "ai_provider_connection_not_found" ? "AI provider connection not found." : "The AI provider credential could not be revoked." }, 404);
    }
  }

  if (request.method === "POST" && path === "/api/ai-model-profiles") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid AI model profile is required." }, 400);
    const capabilities = Array.isArray(body.capabilities) ? body.capabilities.filter((value): value is string => typeof value === "string") : [];
    try {
      const model = await createAIModelProfile(env, ownerId, ownerId, {
        connectionId: cleanText(body.connection_id, 128),
        modelKey: cleanText(body.model_key, 121),
        displayName: cleanText(body.display_name, 121),
        capabilities,
        contextWindow: body.context_window === null || body.context_window === "" ? null : Number(body.context_window)
      });
      return json({ model }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        ai_provider_connection_not_found: "AI provider connection not found.",
        ai_model_key_invalid: "Model key format is invalid.",
        ai_model_name_invalid: "Model name must contain 1–120 characters.",
        ai_model_capabilities_invalid: "Choose supported model capabilities.",
        ai_model_context_window_invalid: "Context window must be between 1 and 2,000,000 tokens."
      };
      return json({ error: messages[code] ?? "The AI model profile could not be created." }, 400);
    }
  }

  if (request.method === "POST" && path === "/api/ai-routing-profiles") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid AI routing profile is required." }, 400);
    const fallbackIds = Array.isArray(body.fallback_profile_ids)
      ? body.fallback_profile_ids.filter((value): value is string => typeof value === "string")
      : [];
    try {
      const profile = await createAIRoutingProfile(env, ownerId, ownerId, {
        name: cleanText(body.name, 121),
        purpose: cleanText(body.purpose, 81),
        primaryModelProfileId: cleanText(body.primary_model_profile_id, 128),
        fallbackProfileIds: fallbackIds
      });
      return json({ profile }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        ai_route_name_invalid: "Routing profile name and purpose are required and bounded.",
        ai_route_fallback_invalid: "Choose up to five unique fallback profiles other than the primary.",
        ai_route_model_not_found: "All selected model profiles must belong to this account and be available."
      };
      return json({ error: messages[code] ?? "The AI routing profile could not be created." }, 400);
    }
  }

  const aiRoutingPreviewMatch = path.match(/^\/api\/ai-routing-profiles\/([\w-]+)\/preview$/);
  if (aiRoutingPreviewMatch && request.method === "GET") {
    const preview = await previewAIRoutingProfile(env, ownerId, aiRoutingPreviewMatch[1]);
    return preview ? json({ preview }) : json({ error: "AI routing profile not found." }, 404);
  }

  if (request.method === "GET" && path === "/api/automations") {
    return json({ workflows: await listAutomationWorkflows(env, ownerId) });
  }

  if (request.method === "POST" && path === "/api/automations") {
    const body = await readSmallJson(request, 60_000);
    if (!body) return json({ error: "A valid automation workflow is required." }, 400);
    const steps = Array.isArray(body.steps) ? body.steps.filter((step): step is AutomationStepInput =>
      Boolean(step) && typeof step === "object" && !Array.isArray(step)) : [];
    try {
      const workflow = await createAutomationWorkflow(env, ownerId, ownerId, {
        name: cleanText(body.name, 121),
        description: cleanText(body.description, 2001),
        steps
      });
      return json({ workflow }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        automation_name_invalid: "Workflow name must contain 1–120 characters.",
        automation_description_invalid: "Workflow description must be 2,000 characters or fewer.",
        automation_steps_invalid: "A workflow must contain 1–25 steps.",
        automation_action_invalid: "One or more steps use an unsupported action type.",
        automation_step_payload_invalid: "A step payload or condition exceeds its size limit.",
        automation_timeout_invalid: "Step timeout must be 100–120,000 milliseconds.",
        automation_retry_invalid: "Step retry limit must be 0–3.",
        automation_task_title_invalid: "Task creation steps require a title of 1–120 characters.",
        automation_task_reference_invalid: "Task update or approval steps require a valid task reference.",
        automation_task_not_found: "A referenced task was not found in this account.",
        automation_assignment_reference_invalid: "Agent assignment steps require valid task and agent references.",
        automation_agent_not_available: "The referenced agent is not available in this account.",
        automation_plan_reference_invalid: "Orchestrator steps require a valid plan reference.",
        automation_plan_not_found: "The referenced Orchestrator plan was not found in this account."
      };
      return json({ error: messages[code] ?? "The automation workflow could not be created." }, 400);
    }
  }

  const automationRunsMatch = path.match(/^\/api\/automations\/([\w-]+)\/runs$/);
  if (automationRunsMatch && request.method === "GET") {
    const workflow = await env.DB.prepare("SELECT id FROM automation_workflows WHERE id = ? AND owner_id = ?")
      .bind(automationRunsMatch[1], ownerId).first<{ id: string }>();
    if (!workflow) return json({ error: "Automation workflow not found." }, 404);
    return json({ runs: await listAutomationRuns(env, ownerId, workflow.id) });
  }
  if (automationRunsMatch && request.method === "POST") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid dry-run planning request is required." }, 400);
    try {
      const run = await planAutomationRun(env, ownerId, ownerId, automationRunsMatch[1], cleanText(body.idempotency_key, 129));
      return json({ run }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        automation_idempotency_invalid: "A valid idempotency key is required.",
        automation_idempotency_conflict: "This idempotency key was already used for another workflow.",
        automation_workflow_not_found: "Automation workflow not found.",
        automation_workflow_not_ready: "Only ready workflows can be planned.",
        automation_definition_invalid: "The saved workflow definition is invalid.",
        automation_steps_invalid: "The saved workflow must contain 1–25 valid steps.",
        automation_action_invalid: "The workflow contains an unsupported action.",
        automation_step_payload_invalid: "A step payload or condition exceeds its size limit.",
        automation_timeout_invalid: "Step timeout must be 100–120,000 milliseconds.",
        automation_retry_invalid: "Step retry limit must be 0–3.",
        automation_task_title_invalid: "Task creation steps require a title of 1–120 characters.",
        automation_task_reference_invalid: "Task update or approval steps require a valid task reference.",
        automation_task_not_found: "A referenced task was not found in this account.",
        automation_assignment_reference_invalid: "Agent assignment steps require valid task and agent references.",
        automation_agent_not_available: "The referenced agent is not available in this account.",
        automation_plan_reference_invalid: "Orchestrator steps require a valid plan reference.",
        automation_plan_not_found: "The referenced Orchestrator plan was not found in this account."
      };
      return json({ error: messages[code] ?? "The dry-run plan could not be created." }, 400);
    }
  }

  const automationVersionListMatch = path.match(/^\/api\/automations\/([\w-]+)\/versions$/);
  if (automationVersionListMatch && request.method === "GET") {
    const workflow = await env.DB.prepare("SELECT id FROM automation_workflows WHERE id = ? AND owner_id = ?")
      .bind(automationVersionListMatch[1], ownerId).first<{ id: string }>();
    if (!workflow) return json({ error: "Automation workflow not found." }, 404);
    return json({ versions: await listAutomationVersions(env, ownerId, workflow.id) });
  }

  const automationVersionsMatch = path.match(/^\/api\/automations\/([\w-]+)\/versions$/);
  if (automationVersionsMatch && request.method === "POST") {
    const body = await readSmallJson(request, 60_000);
    if (!body) return json({ error: "A valid workflow version is required." }, 400);
    const steps = Array.isArray(body.steps) ? body.steps.filter((step): step is AutomationStepInput =>
      Boolean(step) && typeof step === "object" && !Array.isArray(step)) : [];
    try {
      const version = await createAutomationVersion(env, ownerId, ownerId, automationVersionsMatch[1], steps);
      return json({ version }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        automation_workflow_not_found: "Automation workflow not found.",
        automation_version_requires_paused_workflow: "Pause or keep the workflow in draft before creating a new version.",
        automation_version_conflict: "The workflow changed in another request. Refresh and try again.",
        automation_steps_invalid: "A workflow version must contain 1–25 steps.",
        automation_action_invalid: "One or more steps use an unsupported action type.",
        automation_step_payload_invalid: "A step payload or condition exceeds its size limit.",
        automation_timeout_invalid: "Step timeout must be 100–120,000 milliseconds.",
        automation_retry_invalid: "Step retry limit must be 0–3.",
        automation_task_title_invalid: "Task creation steps require a title of 1–120 characters.",
        automation_task_reference_invalid: "Task update or approval steps require a valid task reference.",
        automation_task_not_found: "A referenced task was not found in this account.",
        automation_assignment_reference_invalid: "Agent assignment steps require valid task and agent references.",
        automation_agent_not_available: "The referenced agent is not available in this account.",
        automation_plan_reference_invalid: "Orchestrator steps require a valid plan reference.",
        automation_plan_not_found: "The referenced Orchestrator plan was not found in this account."
      };
      return json({ error: messages[code] ?? "The workflow version could not be created." }, 400);
    }
  }

  const automationStatusMatch = path.match(/^\/api\/automations\/([\w-]+)$/);
  if (automationStatusMatch && request.method === "PATCH") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid workflow status is required." }, 400);
    try {
      const workflow = await updateAutomationWorkflowStatus(env, ownerId, ownerId, automationStatusMatch[1], cleanText(body.status, 20) as AutomationWorkflowStatus);
      return workflow ? json({ workflow }) : json({ error: "Automation workflow not found." }, 404);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        automation_status_invalid: "Choose a valid workflow status.",
        automation_status_transition_invalid: "That workflow status transition is not allowed.",
        automation_status_conflict: "The workflow changed in another request. Refresh and try again."
      };
      return json({ error: messages[code] ?? "The workflow status could not be updated." }, 400);
    }
  }

  const automationTriggersMatch = path.match(/^\/api\/automations\/([\w-]+)\/triggers$/);
  if (automationTriggersMatch && request.method === "POST") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid disabled trigger definition is required." }, 400);
    try {
      const trigger = await createAutomationTrigger(env, ownerId, ownerId, automationTriggersMatch[1],
        cleanText(body.trigger_type, 20) as AutomationTriggerType,
        body.config && typeof body.config === "object" && !Array.isArray(body.config) ? body.config as Record<string, unknown> : {});
      return json({ trigger }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        automation_trigger_invalid: "Choose manual, schedule, or event trigger type.",
        automation_trigger_config_invalid: "Trigger configuration must be 2,000 characters or fewer.",
        automation_workflow_not_found: "Automation workflow not found."
      };
      return json({ error: messages[code] ?? "The disabled trigger could not be recorded." }, 400);
    }
  }

  const automationRunStepsMatch = path.match(/^\/api\/automation-runs\/([\w-]+)\/steps$/);
  if (automationRunStepsMatch && request.method === "GET") {
    const run = await env.DB.prepare("SELECT id FROM automation_runs WHERE id = ? AND owner_id = ?")
      .bind(automationRunStepsMatch[1], ownerId).first<{ id: string }>();
    if (!run) return json({ error: "Automation run not found." }, 404);
    return json({ steps: await listAutomationRunSteps(env, ownerId, run.id) });
  }

  const automationRunCancelMatch = path.match(/^\/api\/automation-runs\/([\w-]+)\/cancel$/);
  if (automationRunCancelMatch && request.method === "POST") {
    try {
      const run = await cancelAutomationRun(env, ownerId, ownerId, automationRunCancelMatch[1]);
      return run ? json({ run }) : json({ error: "Automation run not found." }, 404);
    } catch {
      return json({ error: "The automation run changed in another request. Refresh and try again." }, 409);
    }
  }

  if (request.method === "GET" && path === "/api/conversations") {
    return json({ conversations: await listConversations(env, ownerId) });
  }

  if (request.method === "POST" && path === "/api/conversations") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid conversation is required." }, 400);
    const agentIds = Array.isArray(body.agent_ids)
      ? body.agent_ids.filter((value): value is string => typeof value === "string")
      : [];
    try {
      const conversation = await createConversation(env, ownerId, ownerId, {
        title: cleanText(body.title, 161),
        contextType: body.context_type === null || body.context_type === "" ? null : cleanText(body.context_type, 40) as ConversationContextType,
        contextId: body.context_id === null || body.context_id === "" ? null : cleanText(body.context_id, 128),
        agentIds
      });
      return json({ conversation }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        conversation_title_invalid: "Conversation title must contain 1–160 characters.",
        conversation_context_invalid: "Choose a valid context type and matching record.",
        conversation_context_not_found: "The selected context record was not found in this account.",
        conversation_agents_invalid: "Choose no more than 20 unique agent participants.",
        conversation_agent_not_found: "One or more agent profiles were not found in this account.",
        conversation_create_failed: "The conversation could not be created."
      };
      return json({ error: messages[code] ?? "The conversation could not be created." }, 400);
    }
  }

  const conversationMessagesMatch = path.match(/^\/api\/conversations\/([\w-]+)\/messages$/);
  if (conversationMessagesMatch && request.method === "GET") {
    const conversation = await env.DB.prepare("SELECT id FROM conversations WHERE id = ? AND owner_id = ?")
      .bind(conversationMessagesMatch[1], ownerId).first<{ id: string }>();
    if (!conversation) return json({ error: "Conversation not found." }, 404);
    return json({ messages: await listConversationMessages(env, ownerId, conversation.id) });
  }
  if (conversationMessagesMatch && request.method === "POST") {
    const body = await readSmallJson(request, 12_000);
    if (!body) return json({ error: "A valid message is required." }, 400);
    try {
      const message = await sendConversationMessage(env, ownerId, ownerId, conversationMessagesMatch[1],
        cleanText(body.body, 8001), body.reply_to_id === null || body.reply_to_id === "" ? null : cleanText(body.reply_to_id, 128));
      return json({ message }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        message_body_invalid: "Message must contain 1–8,000 characters.",
        conversation_not_found: "Conversation not found.",
        conversation_archived: "Archived conversations cannot receive new messages.",
        conversation_participant_required: "You must be an active conversation participant.",
        message_reply_target_not_found: "The reply target was not found in this conversation."
      };
      return json({ error: messages[code] ?? "The message could not be sent." }, 400);
    }
  }

  const conversationReadMatch = path.match(/^\/api\/conversations\/([\w-]+)\/read$/);
  if (conversationReadMatch && request.method === "POST") {
    const updated = await markConversationRead(env, ownerId, ownerId, conversationReadMatch[1]);
    return updated ? json({ marked_read: true }) : json({ error: "Conversation not found." }, 404);
  }

  const conversationEventsMatch = path.match(/^\/api\/conversations\/([\w-]+)\/events$/);
  if (conversationEventsMatch && request.method === "GET") {
    const conversation = await env.DB.prepare("SELECT id FROM conversations WHERE id = ? AND owner_id = ?")
      .bind(conversationEventsMatch[1], ownerId).first<{ id: string }>();
    if (!conversation) return json({ error: "Conversation not found." }, 404);
    return json({ events: await listConversationEvents(env, ownerId, conversation.id) });
  }

  const conversationMatch = path.match(/^\/api\/conversations\/([\w-]+)$/);
  if (conversationMatch && request.method === "PATCH") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid conversation status is required." }, 400);
    try {
      const conversation = await updateConversationStatus(env, ownerId, ownerId, conversationMatch[1], cleanText(body.status, 20) as ConversationStatus);
      return conversation ? json({ conversation }) : json({ error: "Conversation not found." }, 404);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        conversation_status_invalid: "Choose a valid conversation status.",
        conversation_status_conflict: "The conversation changed in another request. Refresh and try again."
      };
      return json({ error: messages[code] ?? "The conversation could not be updated." }, 400);
    }
  }

  if (request.method === "GET" && path === "/api/ai-offices") {
    return json({ offices: await listAIOffices(env, ownerId), handoffs: await listAIOfficeHandoffs(env, ownerId) });
  }

  if (request.method === "POST" && path === "/api/ai-offices") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid AI Office definition is required." }, 400);
    try {
      const office = await createAIOffice(env, ownerId, ownerId, {
        name: cleanText(body.name, 101), slug: cleanText(body.slug, 81),
        description: cleanText(body.description, 2001),
        responsibilities: cleanText(body.responsibilities, 4001)
      });
      return json({ office }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        ai_office_name_invalid: "Office name must contain 1–100 characters.",
        ai_office_slug_invalid: "Office name must produce a valid unique slug.",
        ai_office_description_invalid: "Office description or responsibilities exceed their limits.",
        ai_office_slug_conflict: "An office with this name or slug already exists.",
        ai_office_create_failed: "The AI Office could not be created."
      };
      return json({ error: messages[code] ?? "The AI Office could not be created." }, 400);
    }
  }

  const officeMembersMatch = path.match(/^\/api\/ai-offices\/([\w-]+)\/members$/);
  if (officeMembersMatch && request.method === "GET") {
    return json({ members: await listAIOfficeMembers(env, ownerId, officeMembersMatch[1]) });
  }
  if (officeMembersMatch && request.method === "POST") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid office membership is required." }, 400);
    try {
      const membership = await addAIOfficeMember(env, ownerId, ownerId, officeMembersMatch[1],
        cleanText(body.agent_id, 128), (cleanText(body.membership_role, 20) || "member") as AIOfficeRole);
      return json({ membership }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        ai_office_role_invalid: "Choose a valid office role.",
        ai_office_member_target_not_found: "The office or agent profile was not found in this account.",
        ai_office_not_active: "Only active offices can receive members.",
        ai_office_member_exists: "This agent already has an active or pending membership."
      };
      return json({ error: messages[code] ?? "The office membership could not be added." }, 400);
    }
  }

  const officeResourcesMatch = path.match(/^\/api\/ai-offices\/([\w-]+)\/resources$/);
  if (officeResourcesMatch && request.method === "GET") {
    return json({ resources: await listAIOfficeResources(env, ownerId, officeResourcesMatch[1]) });
  }
  if (officeResourcesMatch && request.method === "POST") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid canonical resource reference is required." }, 400);
    try {
      const resource = await linkAIOfficeResource(env, ownerId, ownerId, officeResourcesMatch[1],
        cleanText(body.resource_type, 40) as AIOfficeResourceType, cleanText(body.resource_id, 128));
      return json({ resource }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        ai_office_resource_type_invalid: "Choose a supported canonical resource type.",
        ai_office_not_found: "The AI Office was not found.",
        ai_office_not_active: "Only active offices can receive resources.",
        ai_office_resource_not_found: "The canonical resource was not found in this account.",
        ai_office_resource_already_linked: "This resource is already linked to the office."
      };
      return json({ error: messages[code] ?? "The resource could not be linked." }, 400);
    }
  }

  const officeEventsMatch = path.match(/^\/api\/ai-offices\/([\w-]+)\/events$/);
  if (officeEventsMatch && request.method === "GET") {
    return json({ events: await listAIOfficeEvents(env, ownerId, officeEventsMatch[1]) });
  }

  const officeStatusMatch = path.match(/^\/api\/ai-offices\/([\w-]+)$/);
  if (officeStatusMatch && request.method === "PATCH") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid office status is required." }, 400);
    try {
      const office = await updateAIOfficeStatus(env, ownerId, ownerId, officeStatusMatch[1], cleanText(body.status, 20) as AIOfficeStatus);
      return office ? json({ office }) : json({ error: "AI Office not found." }, 404);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        ai_office_status_invalid: "Choose a valid office status.",
        ai_office_status_transition_invalid: "That office status transition is not allowed."
      };
      return json({ error: messages[code] ?? "The office status could not be updated." }, 400);
    }
  }

  if (request.method === "GET" && path === "/api/ai-office-handoffs") {
    const officeId = cleanText(url.searchParams.get("office_id"), 128) || undefined;
    return json({ handoffs: await listAIOfficeHandoffs(env, ownerId, officeId) });
  }
  if (request.method === "POST" && path === "/api/ai-office-handoffs") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid office handoff is required." }, 400);
    try {
      const handoff = await createAIOfficeHandoff(env, ownerId, ownerId,
        cleanText(body.source_office_id, 128), cleanText(body.target_office_id, 128),
        cleanText(body.task_id, 128), cleanText(body.notes, 2001));
      return json({ handoff }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        ai_office_handoff_same_office: "Choose two different offices.",
        ai_office_handoff_notes_invalid: "Handoff notes must be 2,000 characters or fewer.",
        ai_office_handoff_target_not_found: "Both offices and the task must belong to this account.",
        ai_office_not_active: "Both offices must be active to coordinate a handoff.",
        ai_office_handoff_task_terminal: "Completed or cancelled tasks cannot be handed off."
      };
      return json({ error: messages[code] ?? "The office handoff could not be created." }, 400);
    }
  }

  const officeMembershipMatch = path.match(/^\/api\/ai-office-memberships\/([\w-]+)$/);
  if (officeMembershipMatch && request.method === "PATCH") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid membership status is required." }, 400);
    try {
      const membership = await updateAIOfficeMemberStatus(env, ownerId, ownerId, officeMembershipMatch[1], cleanText(body.status, 20) as AIOfficeMembershipStatus);
      return membership ? json({ membership }) : json({ error: "Office membership not found." }, 404);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        ai_office_membership_status_invalid: "Choose a valid membership status.",
        ai_office_membership_transition_invalid: "That membership transition is not allowed."
      };
      return json({ error: messages[code] ?? "The office membership could not be updated." }, 400);
    }
  }

  const officeHandoffMatch = path.match(/^\/api\/ai-office-handoffs\/([\w-]+)$/);
  if (officeHandoffMatch && request.method === "PATCH") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid handoff status is required." }, 400);
    try {
      const handoff = await updateAIOfficeHandoffStatus(env, ownerId, ownerId, officeHandoffMatch[1], cleanText(body.status, 20) as AIOfficeHandoffStatus);
      return handoff ? json({ handoff }) : json({ error: "Office handoff not found." }, 404);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        ai_office_handoff_status_invalid: "Choose a valid handoff status.",
        ai_office_handoff_transition_invalid: "That handoff transition is not allowed."
      };
      return json({ error: messages[code] ?? "The office handoff could not be updated." }, 400);
    }
  }

  if (request.method === "GET" && path === "/api/central-agent/overview") {
    try {
      return json({
        profile: await getCentralAgentProfile(env, ownerId),
        overview: await getCentralAgentContext(env, ownerId),
        intakes: await listCentralAgentIntakes(env, ownerId)
      });
    } catch {
      return json({ error: "Central Agent context is unavailable until migration 0016 is applied." }, 503);
    }
  }

  if (request.method === "POST" && path === "/api/central-agent/intakes") {
    const body = await readSmallJson(request, 12000);
    if (!body) return json({ error: "A valid task intake is required." }, 400);
    try {
      const intake = await submitCentralAgentIntake(env, ownerId, ownerId, {
        title: cleanText(body.title, 121),
        requestText: cleanText(body.request_text, 4001),
        priority: (cleanText(body.priority, 20) || "normal") as "low" | "normal" | "high" | "urgent",
        idempotencyKey: cleanText(body.idempotency_key, 129)
      });
      return json({ intake }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        central_agent_title_invalid: "Task title must contain 1–120 characters.",
        central_agent_request_invalid: "Describe the request in 1–4,000 characters.",
        central_agent_idempotency_invalid: "A valid idempotency key is required.",
        central_agent_priority_invalid: "Choose a valid task priority."
      };
      return json({ error: messages[code] ?? "Central Agent could not accept this task intake." }, 400);
    }
  }

  if (request.method === "GET" && path === "/api/orchestration-plans") {
    return json({ plans: await listOrchestrationPlans(env, ownerId) });
  }

  if (request.method === "POST" && path === "/api/orchestration-plans") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid orchestration plan is required." }, 400);
    const taskIds = Array.isArray(body.task_ids)
      ? body.task_ids.filter((value): value is string => typeof value === "string")
      : [];
    try {
      const plan = await createOrchestrationPlan(env, ownerId, ownerId,
        cleanText(body.title, 121), cleanText(body.description, 2001), taskIds);
      return json({ plan }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        orchestration_title_invalid: "Plan title must contain 1–120 characters.",
        orchestration_description_invalid: "Plan description must be 2,000 characters or fewer.",
        orchestration_tasks_invalid: "Select 1–50 unique tasks.",
        orchestration_task_not_found: "One or more tasks were not found in this account."
      };
      return json({ error: messages[code] ?? "The orchestration plan could not be created." }, code === "orchestration_task_not_found" ? 404 : 400);
    }
  }

  const orchestrationEventsMatch = path.match(/^\/api\/orchestration-plans\/([\w-]+)\/events$/);
  if (orchestrationEventsMatch && request.method === "GET") {
    const plan = await env.DB.prepare("SELECT id FROM orchestration_plans WHERE id = ? AND owner_id = ?")
      .bind(orchestrationEventsMatch[1], ownerId).first<{ id: string }>();
    if (!plan) return json({ error: "Orchestration plan not found." }, 404);
    return json({ events: await listOrchestrationEvents(env, ownerId, plan.id) });
  }

  const orchestrationPlanMatch = path.match(/^\/api\/orchestration-plans\/([\w-]+)$/);
  if (orchestrationPlanMatch && request.method === "PATCH") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid plan status is required." }, 400);
    try {
      const plan = await updateOrchestrationPlanStatus(env, ownerId, ownerId,
        orchestrationPlanMatch[1], cleanText(body.status, 20) as OrchestrationStatus);
      return plan ? json({ plan }) : json({ error: "Orchestration plan not found." }, 404);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        orchestration_status_invalid: "Choose a valid plan status.",
        orchestration_transition_invalid: "That plan status transition is not allowed.",
        orchestration_plan_empty: "A plan needs at least one task.",
        orchestration_task_cancelled: "A plan cannot be readied while one of its tasks is cancelled.",
        orchestration_dependency_order_invalid: "Order dependent tasks after the tasks they depend on.",
        orchestration_external_dependency_unresolved: "Complete dependencies outside this plan before marking it ready.",
        orchestration_tasks_incomplete: "Complete every task in the plan before marking it completed.",
        orchestration_status_conflict: "The plan changed in another request. Refresh and try again."
      };
      return json({ error: messages[code] ?? "The orchestration plan could not be updated." }, 400);
    }
  }

  if (request.method === "GET" && path === "/api/agents") {
    return json({ agents: await listAgents(env, ownerId) });
  }

  if (request.method === "POST" && path === "/api/agents") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid agent profile is required." }, 400);
    const rawCapabilities = Array.isArray(body.capabilities)
      ? body.capabilities.filter((value): value is string => typeof value === "string")
      : typeof body.capabilities === "string" ? body.capabilities.split(",") : [];
    try {
      const agent = await createAgent(env, ownerId, ownerId, {
        displayName: cleanText(body.display_name, 101),
        role: cleanText(body.role, 81),
        description: cleanText(body.description, 2001),
        agentType: (cleanText(body.agent_type, 20) || "ai") as AgentType,
        providerKey: body.provider_key === null || body.provider_key === "" ? null : cleanText(body.provider_key, 40),
        modelKey: body.model_key === null || body.model_key === "" ? null : cleanText(body.model_key, 100),
        capabilities: rawCapabilities.map((value) => value.trim()).filter(Boolean),
        operatingMode: (cleanText(body.operating_mode, 30) || "manual_only") as AgentOperatingMode
      });
      return json({ agent }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        agent_name_invalid: "Agent name must contain 1–100 characters.",
        agent_role_invalid: "Agent role must contain 1–80 characters.",
        agent_description_invalid: "Agent description must be 2,000 characters or fewer.",
        agent_type_invalid: "Choose a valid agent type.",
        agent_mode_invalid: "Choose a valid operating mode.",
        agent_provider_invalid: "The provider key is invalid.",
        agent_model_invalid: "The model key is invalid."
      };
      return json({ error: messages[code] ?? "The agent profile could not be created." }, 400);
    }
  }

  if (request.method === "GET" && path === "/api/agent-assignments") {
    const taskId = cleanText(url.searchParams.get("task_id"), 128) || undefined;
    return json({ assignments: await listAgentAssignments(env, ownerId, taskId) });
  }

  if (request.method === "GET" && path === "/api/agent-events") {
    return json({ events: await listAgentEvents(env, ownerId) });
  }

  const agentMatch = path.match(/^\/api\/agents\/([\w-]+)$/);
  if (agentMatch && request.method === "PATCH") {
    const body = await readSmallJson(request);
    const status = cleanText(body?.status, 20) as AgentStatus;
    try {
      const agent = await updateAgentStatus(env, ownerId, ownerId, agentMatch[1], status);
      return agent ? json({ agent }) : json({ error: "Agent not found." }, 404);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        agent_status_invalid: "Choose a valid agent status.",
        agent_status_transition_invalid: "That agent status transition is not allowed."
      };
      return json({ error: messages[code] ?? "The agent profile could not be updated." }, 400);
    }
  }

  const taskAssignmentMatch = path.match(/^\/api\/tasks\/([\w-]+)\/assignment$/);
  if (taskAssignmentMatch && request.method === "POST") {
    const body = await readSmallJson(request);
    const agentId = cleanText(body?.agent_id, 128);
    const notes = cleanText(body?.notes, 1001);
    if (!agentId) return json({ error: "Choose an available agent." }, 400);
    try {
      const assignment = await assignAgentToTask(env, ownerId, ownerId, taskAssignmentMatch[1], agentId, notes);
      return json({ assignment }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        agent_assignment_target_not_found: "The task or agent was not found in this account.",
        agent_not_available: "Only an available agent can receive a proposed assignment.",
        task_already_assigned: "This task already has an open agent assignment.",
        agent_assignment_task_terminal: "Completed or cancelled tasks cannot receive new agent assignments."
      };
      return json({ error: messages[code] ?? "The task assignment could not be created." }, 400);
    }
  }

  const assignmentMatch = path.match(/^\/api\/agent-assignments\/([\w-]+)$/);
  if (assignmentMatch && request.method === "PATCH") {
    const body = await readSmallJson(request);
    const status = cleanText(body?.status, 20) as AssignmentStatus;
    try {
      const assignment = await updateAgentAssignment(env, ownerId, ownerId, assignmentMatch[1], status);
      return assignment ? json({ assignment }) : json({ error: "Assignment not found." }, 404);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        agent_assignment_status_invalid: "Choose a valid assignment status.",
        agent_assignment_transition_invalid: "That assignment status transition is not allowed."
      };
      return json({ error: messages[code] ?? "The assignment could not be updated." }, 400);
    }
  }

  if (request.method === "GET" && path === "/api/knowledge") {
    try {
      const query = cleanText(url.searchParams.get("q"), 121);
      const status = (cleanText(url.searchParams.get("status"), 20) || null) as KnowledgeStatus | null;
      const documents = await listKnowledgeDocuments(env, ownerId, query, status, Number(url.searchParams.get("limit") ?? 100));
      return json({ documents });
    } catch {
      return json({ error: "The Knowledge search filters are invalid." }, 400);
    }
  }

  if (request.method === "POST" && path === "/api/knowledge") {
    const body = await readSmallJson(request, 60_000);
    if (!body) return json({ error: "A valid Knowledge document is required." }, 400);
    const tags = Array.isArray(body.tags) ? body.tags.filter((value): value is string => typeof value === "string") : [];
    try {
      const document = await createKnowledgeDocument(env, ownerId, ownerId, {
        title: cleanText(body.title, 161),
        description: cleanText(body.description, 2001),
        content: typeof body.content === "string" ? body.content.slice(0, 50001) : "",
        sourceType: (cleanText(body.source_type, 20) || "note") as KnowledgeSourceType,
        sourceUrl: body.source_url === null || body.source_url === "" ? null : cleanText(body.source_url, 2049),
        tags
      });
      return json({ document }, 201);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        knowledge_title_invalid: "Document title must contain 1–160 characters.",
        knowledge_description_invalid: "Document description must be 2,000 characters or fewer.",
        knowledge_content_invalid: "Document content must be 50,000 characters or fewer.",
        knowledge_source_type_invalid: "Choose a valid Knowledge source type.",
        knowledge_source_url_invalid: "Link sources must use a valid HTTPS URL without embedded credentials."
      };
      return json({ error: messages[code] ?? "The Knowledge document could not be created." }, 400);
    }
  }

  const knowledgeVersionsMatch = path.match(/^\/api\/knowledge\/([\w-]+)\/versions$/);
  if (knowledgeVersionsMatch && request.method === "GET") {
    const document = await getKnowledgeDocument(env, ownerId, knowledgeVersionsMatch[1]);
    if (!document) return json({ error: "Knowledge document not found." }, 404);
    return json({ versions: await listKnowledgeVersions(env, ownerId, document.id) });
  }

  const knowledgeEventsMatch = path.match(/^\/api\/knowledge\/([\w-]+)\/events$/);
  if (knowledgeEventsMatch && request.method === "GET") {
    const document = await getKnowledgeDocument(env, ownerId, knowledgeEventsMatch[1]);
    if (!document) return json({ error: "Knowledge document not found." }, 404);
    return json({ events: await listKnowledgeEvents(env, ownerId, document.id) });
  }

  const knowledgeMatch = path.match(/^\/api\/knowledge\/([\w-]+)$/);
  if (knowledgeMatch && request.method === "GET") {
    const document = await getKnowledgeDocument(env, ownerId, knowledgeMatch[1]);
    return document ? json({ document }) : json({ error: "Knowledge document not found." }, 404);
  }
  if (knowledgeMatch && request.method === "PATCH") {
    const body = await readSmallJson(request, 60_000);
    if (!body) return json({ error: "A valid Knowledge update is required." }, 400);
    const input: {
      title?: string; description?: string; content?: string; sourceType?: KnowledgeSourceType;
      sourceUrl?: string | null; status?: KnowledgeStatus; tags?: string[];
    } = {};
    if ("title" in body) input.title = cleanText(body.title, 161);
    if ("description" in body) input.description = cleanText(body.description, 2001);
    if ("content" in body) input.content = typeof body.content === "string" ? body.content.slice(0, 50001) : "";
    if ("source_type" in body) input.sourceType = cleanText(body.source_type, 20) as KnowledgeSourceType;
    if ("source_url" in body) input.sourceUrl = body.source_url === null || body.source_url === "" ? null : cleanText(body.source_url, 2049);
    if ("status" in body) input.status = cleanText(body.status, 20) as KnowledgeStatus;
    if ("tags" in body) input.tags = Array.isArray(body.tags) ? body.tags.filter((value): value is string => typeof value === "string") : [];
    try {
      const document = await updateKnowledgeDocument(env, ownerId, ownerId, knowledgeMatch[1], input);
      return document ? json({ document }) : json({ error: "Knowledge document not found." }, 404);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const messages: Record<string, string> = {
        knowledge_title_invalid: "Document title must contain 1–160 characters.",
        knowledge_description_invalid: "Document description must be 2,000 characters or fewer.",
        knowledge_content_invalid: "Document content must be 50,000 characters or fewer.",
        knowledge_source_type_invalid: "Choose a valid Knowledge source type.",
        knowledge_source_url_invalid: "Link sources must use a valid HTTPS URL without embedded credentials.",
        knowledge_status_invalid: "Choose a valid Knowledge document status.",
        knowledge_status_transition_invalid: "That Knowledge publication transition is not allowed."
      };
      return json({ error: messages[code] ?? "The Knowledge document could not be updated." }, 400);
    }
  }

  if (request.method === "GET" && path === "/api/providers") {
    return json({ providers: listProviderDefinitions() });
  }

  if (request.method === "GET" && path === "/api/approvals") {
    const result = await env.DB.prepare(
      "SELECT id, requester_id, approver_id, action, target_type, target_id, provider_key, risk_level, environment, justification, status, requested_at, decided_at, expires_at, consumed_at, consumed_by, decision_reason FROM action_approvals WHERE owner_id = ? ORDER BY requested_at DESC LIMIT 100"
    ).bind(ownerId).all<Record<string, unknown>>();
    return json({ approvals: result.results });
  }

  if (request.method === "GET" && path === "/api/approval-events") {
    const result = await env.DB.prepare(
      "SELECT id, approval_id, actor_id, event_type, details_json, created_at FROM action_approval_events WHERE owner_id = ? ORDER BY created_at DESC, id DESC LIMIT 100"
    ).bind(ownerId).all<Record<string, unknown>>();
    return json({ events: result.results.map((row) => ({
      id: row.id,
      approval_id: row.approval_id,
      actor_id: row.actor_id,
      event_type: row.event_type,
      created_at: row.created_at,
      details: (() => { try { const value = JSON.parse(String(row.details_json ?? "{}")); return value && typeof value === "object" && !Array.isArray(value) ? value : {}; } catch { return {}; } })()
    })) });
  }

  if (request.method === "POST" && path === "/api/approvals") {
    if (!isSameOriginJson(request, url)) return json({ error: "Same-origin JSON requests are required." }, 403);
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid approval request is required." }, 400);
    const risks = ["reversible", "sensitive", "production", "destructive", "external_execution", "paid_ai"];
    const environments = ["production", "staging", "development", "other"];
    const riskLevel = risks.includes(String(body.risk_level)) ? String(body.risk_level) : "";
    const environment = environments.includes(String(body.environment)) ? String(body.environment) : "";
    if (!riskLevel || !environment) return json({ error: "Choose a supported risk level and environment." }, 400);
    try {
      const id = await createActionApproval(env, {
        ownerId,
        requesterId: ownerId,
        action: cleanText(body.action, 120),
        targetType: cleanText(body.target_type, 100),
        targetId: cleanText(body.target_id, 240),
        providerKey: cleanText(body.provider_key, 64) || null,
        riskLevel: riskLevel as "reversible" | "sensitive" | "production" | "destructive" | "external_execution" | "paid_ai",
        environment: environment as "production" | "staging" | "development" | "other",
        justification: cleanText(body.justification, 500)
      });
      return json({ id, status: "pending" }, 201);
    } catch (error) {
      return json({ error: error instanceof Error && error.message === "approval_request_invalid" ? "Complete the action and target details." : "The approval request could not be created." }, 400);
    }
  }

  const approvalDecisionMatch = path.match(/^\/api\/approvals\/([\w-]+)\/decision$/);
  if (approvalDecisionMatch && request.method === "POST") {
    if (!isSameOriginJson(request, url)) return json({ error: "Same-origin JSON requests are required." }, 403);
    const body = await readSmallJson(request);
    if (!body || (body.decision !== "approved" && body.decision !== "rejected")) {
      return json({ error: "Choose approve or reject." }, 400);
    }
    const changed = await decideActionApproval(env, {
      ownerId,
      approverId: ownerId,
      approvalId: approvalDecisionMatch[1]!,
      decision: body.decision,
      reason: cleanText(body.reason, 500)
    });
    if (!changed) return json({ error: "This approval is no longer pending or has expired." }, 409);
    return json({ ok: true, status: body.decision });
  }

  if (request.method === "POST" && path === "/api/github/installations/start") {
    if (!isSameOriginJson(request, url)) return json({ error: "Same-origin JSON requests are required." }, 403);
    const slug = cleanText(env.GITHUB_APP_SLUG, 100);
    if (!/^[a-z0-9-]{1,100}$/.test(slug) || !env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY) {
      return json({ error: "GitHub App installation is not configured on this Worker." }, 503);
    }
    const stateBytes = crypto.getRandomValues(new Uint8Array(32));
    let binary = "";
    for (const byte of stateBytes) binary += String.fromCharCode(byte);
    const state = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(state));
    const stateHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    await env.DB.batch([
      env.DB.prepare("DELETE FROM github_installation_states WHERE expires_at < datetime('now', '-1 day') OR consumed_at < datetime('now', '-1 day')"),
      env.DB.prepare("INSERT INTO github_installation_states (state_hash, owner_id, expires_at) VALUES (?, ?, datetime('now', '+10 minutes'))").bind(stateHash, ownerId)
    ]);
    const installationUrl = "https://github.com/apps/" + encodeURIComponent(slug) +
      "/installations/new?state=" + encodeURIComponent(state);
    return json({ installation_url: installationUrl, expires_in_seconds: 600 });
  }

  if (request.method === "GET" && path === "/api/github/installations/callback") {
    const state = cleanText(url.searchParams.get("state"), 128);
    const installationId = url.searchParams.get("installation_id") ?? "";
    const setupAction = cleanText(url.searchParams.get("setup_action"), 20);
    const failure = (): Response => Response.redirect(new URL("/?github_install=failed", url.origin), 303);
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(state) || !["install", "update", "cancel"].includes(setupAction)) return failure();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(state));
    const stateHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const stateRecord = await env.DB.prepare(
      "SELECT owner_id FROM github_installation_states WHERE state_hash = ? AND consumed_at IS NULL AND expires_at > CURRENT_TIMESTAMP"
    ).bind(stateHash).first<{ owner_id: string }>();
    if (!stateRecord || stateRecord.owner_id !== ownerId) return failure();
    if (setupAction === "cancel") {
      await env.DB.prepare(
        "UPDATE github_installation_states SET consumed_at = CURRENT_TIMESTAMP WHERE state_hash = ? AND owner_id = ? AND consumed_at IS NULL AND expires_at > CURRENT_TIMESTAMP"
      ).bind(stateHash, ownerId).run();
      return Response.redirect(new URL("/?github_install=cancelled", url.origin), 303);
    }
    if (!/^\d{1,20}$/.test(installationId) || !env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY || !env.PROVIDER_CREDENTIAL_ENCRYPTION_KEY) return failure();
    let installation;
    try { installation = await fetchGitHubInstallation(env, installationId); }
    catch { return failure(); }
    const consumed = await env.DB.prepare(
      "UPDATE github_installation_states SET consumed_at = CURRENT_TIMESTAMP WHERE state_hash = ? AND owner_id = ? AND consumed_at IS NULL AND expires_at > CURRENT_TIMESTAMP"
    ).bind(stateHash, ownerId).run();
    if (consumed.meta.changes !== 1) return failure();

    const existing = await env.DB.prepare(
      "SELECT id FROM provider_connections WHERE owner_id = ? AND provider_key = 'github' AND external_account_id = ?"
    ).bind(ownerId, installation.accountLogin).first<{ id: string }>();
    const connectionId = existing?.id ?? crypto.randomUUID();
    if (!existing) {
      await env.DB.prepare(
        "INSERT INTO provider_connections (id, owner_id, provider_key, display_name, external_account_id, status, scopes_json) VALUES (?, ?, 'github', ?, ?, 'pending', '[]')"
      ).bind(connectionId, installation.accountLogin, installation.accountLogin).run();
    }
    try {
      await storeProviderCredential(env, ownerId, connectionId, JSON.stringify({ installationId: installation.id }));
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE provider_connections SET display_name = ?, status = 'connected', last_checked_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND owner_id = ?"
        ).bind(installation.accountLogin, connectionId, ownerId),
        env.DB.prepare(
          "INSERT INTO audit_events (id, owner_id, actor_id, action, target_type, target_id, provider_key, result, details_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
        ).bind(crypto.randomUUID(), ownerId, ownerId, "provider.connection.connect", "provider_connection", connectionId, "github", "succeeded", JSON.stringify({ account_type: "Organization", installation_id_verified: true, credential_storage: "encrypted" }))
      ]);
    } catch {
      if (!existing) await env.DB.prepare("DELETE FROM provider_connections WHERE id = ? AND owner_id = ?").bind(connectionId, ownerId).run();
      return failure();
    }
    return Response.redirect(new URL("/?github_install=connected", url.origin), 303);
  }

  if (request.method === "GET" && path === "/api/provider-connections") {
    const result = await env.DB.prepare(
      "SELECT id, provider_key, display_name, external_account_id, status, scopes_json, last_checked_at, created_at, updated_at FROM provider_connections WHERE owner_id = ? ORDER BY provider_key, display_name LIMIT 200"
    ).bind(ownerId).all<Record<string, unknown>>();
    return json({ connections: result.results.map((row) => ({
      ...row,
      scopes: (() => { try { const value = JSON.parse(String(row.scopes_json ?? "[]")); return Array.isArray(value) ? value.filter((scope) => typeof scope === "string").slice(0, 50) : []; } catch { return []; } })()
    })) });
  }

  if (request.method === "POST" && path === "/api/provider-connections/verify") {
    if (!isSameOriginJson(request, url)) return json({ error: "Same-origin JSON requests are required." }, 403);
    const body = await readSmallJson(request);
    if (!body || !["cloudflare", "supabase", "vercel"].includes(String(body.provider_key))) return json({ error: "Choose a supported provider." }, 400);
    try {
      if (body.provider_key === "cloudflare") {
        const verified = await verifyCloudflareToken(body.token);
        return json({ verified: true, accounts: verified.accounts });
      }
      if (body.provider_key === "supabase") {
        const verified = await verifySupabaseToken(body.token);
        return json({ verified: true, accounts: verified.organizations.map((org) => ({ id: org.slug, name: org.name })) });
      }
      const verified = await verifyVercelToken(body.token);
      return json({ verified: true, accounts: verified.accounts.map((account) => ({ id: account.id, name: account.name })) });
    } catch (error) {
      return json({ error: providerError(error) }, 400);
    }
  }

  if (request.method === "POST" && path === "/api/provider-connections") {
    if (!isSameOriginJson(request, url)) return json({ error: "Same-origin JSON requests are required." }, 403);
    const body = await readSmallJson(request);
    if (!body || !["cloudflare", "supabase", "vercel"].includes(String(body.provider_key))) return json({ error: "Choose a supported provider." }, 400);
    const providerKey = body.provider_key as "cloudflare" | "supabase" | "vercel";
    const token = typeof body.token === "string" ? body.token.trim() : "";
    const accountId = cleanText(body.external_account_id, 128);
    if (!accountId) return json({ error: "Select an account or organization." }, 400);
    let displayName = "";
    try {
      if (providerKey === "cloudflare") {
        const verified = await verifyCloudflareToken(token);
        const account = verified.accounts.find((item) => item.id === accountId);
        if (!account) return json({ error: "The selected account is not accessible with this token." }, 403);
        displayName = account.name;
      } else if (providerKey === "supabase") {
        const verified = await verifySupabaseToken(token);
        const organization = verified.organizations.find((item) => item.slug === accountId);
        if (!organization) return json({ error: "The selected organization is not accessible with this token." }, 403);
        displayName = organization.name;
      } else {
        const verified = await verifyVercelToken(token);
        const account = verified.accounts.find((item) => item.id === accountId);
        if (!account) return json({ error: "The selected Vercel account is not accessible with this token." }, 403);
        displayName = account.name;
      }
    } catch (error) { return json({ error: providerError(error) }, 400); }

    const existing = await env.DB.prepare(
      "SELECT id FROM provider_connections WHERE owner_id = ? AND provider_key = ? AND external_account_id = ?"
    ).bind(ownerId, providerKey, accountId).first<{ id: string }>();
    const connectionId = existing?.id ?? crypto.randomUUID();
    if (!existing) {
      await env.DB.prepare(
        "INSERT INTO provider_connections (id, owner_id, provider_key, display_name, external_account_id, status, scopes_json) VALUES (?, ?, ?, ?, ?, 'pending', '[]')"
      ).bind(connectionId, ownerId, providerKey, displayName, accountId).run();
    }
    try {
      await storeProviderCredential(env, ownerId, connectionId, JSON.stringify({ apiToken: token }));
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE provider_connections SET display_name = ?, status = 'connected', last_checked_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND owner_id = ?"
        ).bind(displayName, connectionId, ownerId),
        env.DB.prepare(
          "INSERT INTO audit_events (id, owner_id, actor_id, action, target_type, target_id, provider_key, result, details_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
        ).bind(crypto.randomUUID(), ownerId, ownerId, "provider.connection.connect", "provider_connection", connectionId, providerKey, "succeeded", JSON.stringify({ external_account_id: accountId, credential_storage: "encrypted", access_mode: "read_only" }))
      ]);
    } catch {
      if (!existing) await env.DB.prepare("DELETE FROM provider_connections WHERE id = ? AND owner_id = ?").bind(connectionId, ownerId).run();
      return json({ error: "The encrypted credential could not be saved. Check the vault configuration." }, 503);
    }
    return json({ connection: { id: connectionId, provider_key: providerKey, display_name: displayName, external_account_id: accountId, status: "connected" } }, 201);
  }

  const disconnectMatch = path.match(/^\/api\/provider-connections\/([\w-]+)$/);
  if (disconnectMatch && request.method === "DELETE") {
    if (!isSameOriginJson(request, url)) return json({ error: "Same-origin JSON requests are required." }, 403);
    const connection = await env.DB.prepare(
      "SELECT id, provider_key FROM provider_connections WHERE id = ? AND owner_id = ?"
    ).bind(disconnectMatch[1], ownerId).first<{ id: string; provider_key: string }>();
    if (!connection || !["cloudflare", "github", "supabase", "vercel"].includes(connection.provider_key)) return json({ error: "Provider connection not found." }, 404);
    await deleteProviderCredential(env, ownerId, connection.id);
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE provider_connections SET status = 'disconnected', last_checked_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND owner_id = ?"
      ).bind(connection.id, ownerId),
      env.DB.prepare(
        "INSERT INTO audit_events (id, owner_id, actor_id, action, target_type, target_id, provider_key, result, details_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
      ).bind(crypto.randomUUID(), ownerId, ownerId, "provider.connection.disconnect", "provider_connection", connection.id, connection.provider_key, "succeeded", JSON.stringify({ local_credential_removed: true, upstream_revocation_performed: false }))
    ]);
    return json({ status: "disconnected", upstream_token_revoked: false });
  }

  const checkConnectionMatch = path.match(/^\/api\/provider-connections\/([\w-]+)\/check$/);
  if (checkConnectionMatch && request.method === "POST") {
    if (!isSameOriginJson(request, url)) return json({ error: "Same-origin JSON requests are required." }, 403);
    const connection = await env.DB.prepare(
      "SELECT id, provider_key, external_account_id, credential_ref FROM provider_connections WHERE id = ? AND owner_id = ?"
    ).bind(checkConnectionMatch[1], ownerId).first<{ id: string; provider_key: string; external_account_id: string; credential_ref: string | null }>();
    if (!connection) return json({ error: "Provider connection not found." }, 404);
    const context = {
      ownerId, connectionId: connection.id, providerKey: connection.provider_key,
      externalAccountId: connection.external_account_id, grantedScopes: [] as string[],
      credentialRef: connection.credential_ref
    };
    let health;
    if (connection.provider_key === "cloudflare") {
      const adapter = createCloudflareAdapter(async (ctx) => {
        const payload = await loadProviderCredential(env, ownerId, ctx.connectionId);
        if (!payload) return null;
        try { return String((JSON.parse(payload) as { apiToken?: unknown }).apiToken ?? "") || null; } catch { return null; }
      }, getProviderDefinition("cloudflare")!);
      health = await adapter.checkHealth(context);
    } else if (connection.provider_key === "github") {
      const adapter = createGitHubAdapter(async (ctx) => {
        const payload = await loadProviderCredential(env, ownerId, ctx.connectionId);
        if (!payload) return null;
        try {
          const installationId = String((JSON.parse(payload) as { installationId?: unknown }).installationId ?? "");
          return (await createGitHubInstallationToken(env, installationId)).token;
        } catch { return null; }
      }, getProviderDefinition("github")!);
      health = await adapter.checkHealth(context);
    } else if (connection.provider_key === "supabase") {
      const adapter = createSupabaseAdapter(async (ctx) => {
        const payload = await loadProviderCredential(env, ownerId, ctx.connectionId);
        if (!payload) return null;
        try { return String((JSON.parse(payload) as { apiToken?: unknown }).apiToken ?? "") || null; } catch { return null; }
      }, getProviderDefinition("supabase")!);
      health = await adapter.checkHealth(context);
    } else if (connection.provider_key === "vercel") {
      const adapter = createVercelAdapter(async (ctx) => {
        const payload = await loadProviderCredential(env, ownerId, ctx.connectionId);
        if (!payload) return null;
        try { return String((JSON.parse(payload) as { apiToken?: unknown }).apiToken ?? "") || null; } catch { return null; }
      }, getProviderDefinition("vercel")!);
      health = await adapter.checkHealth(context);
    } else return json({ error: "This provider health check is not available yet." }, 501);
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE provider_connections SET status = ?, last_checked_at = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND owner_id = ?"
      ).bind(health.status, health.checkedAt, connection.id, ownerId),
      env.DB.prepare(
        "INSERT INTO audit_events (id, owner_id, actor_id, action, target_type, target_id, provider_key, result, details_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
      ).bind(crypto.randomUUID(), ownerId, ownerId, "provider.connection.health_check", "provider_connection", connection.id, connection.provider_key, health.status === "connected" ? "succeeded" : "failed", JSON.stringify({ status: health.status, message_code: health.messageCode ?? null }))
    ]);
    return json({ status: health.status, checked_at: health.checkedAt });
  }

  const discoverMatch = path.match(/^\/api\/provider-connections\/([\w-]+)\/discover$/);
  if (discoverMatch && request.method === "POST") {
    if (!isSameOriginJson(request, url)) return json({ error: "Same-origin JSON requests are required." }, 403);
    const body = await readSmallJson(request);
    const requestedType = cleanText(body?.resource_type, 100);
    const cursor = body?.cursor === null || body?.cursor === undefined ? null : cleanText(body.cursor, 20);
    if (!requestedType) return json({ error: "Choose a supported resource type." }, 400);
    const connection = await env.DB.prepare(
      "SELECT id, provider_key, external_account_id, credential_ref FROM provider_connections WHERE id = ? AND owner_id = ? AND status = 'connected'"
    ).bind(discoverMatch[1], ownerId).first<{ id: string; provider_key: string; external_account_id: string; credential_ref: string | null }>();
    if (!connection) return json({ error: "Connected provider account not found." }, 404);
    const context = {
      ownerId, connectionId: connection.id, providerKey: connection.provider_key,
      externalAccountId: connection.external_account_id, grantedScopes: [] as string[],
      credentialRef: connection.credential_ref
    };
    let page;
    try {
    if (connection.provider_key === "cloudflare" && ["worker", "d1_database"].includes(requestedType)) {
      const previous = cursor === null ? await env.DB.prepare(
        "SELECT cursor, status FROM provider_sync_state WHERE owner_id = ? AND connection_id = ? AND resource_type = ?"
      ).bind(ownerId, connection.id, requestedType).first<{ cursor: string | null; status: string }>() : null;
      const effectiveCursor = previous?.status === "partial" && previous.cursor ? previous.cursor : cursor;
      const adapter = createCloudflareAdapter(async (ctx) => {
        const payload = await loadProviderCredential(env, ownerId, ctx.connectionId);
        if (!payload) return null;
        try { return String((JSON.parse(payload) as { apiToken?: unknown }).apiToken ?? "") || null; } catch { return null; }
      }, getProviderDefinition("cloudflare")!);
      page = await adapter.discoverResources(context, requestedType, effectiveCursor);
    } else if (connection.provider_key === "github" && ["organization", "repository"].includes(requestedType)) {
      const previous = cursor === null ? await env.DB.prepare(
        "SELECT cursor, status FROM provider_sync_state WHERE owner_id = ? AND connection_id = ? AND resource_type = ?"
      ).bind(ownerId, connection.id, requestedType).first<{ cursor: string | null; status: string }>() : null;
      const effectiveCursor = previous?.status === "partial" && previous.cursor ? previous.cursor : cursor;
      const adapter = createGitHubAdapter(async (ctx) => {
        const payload = await loadProviderCredential(env, ownerId, ctx.connectionId);
        if (!payload) return null;
        try {
          const installationId = String((JSON.parse(payload) as { installationId?: unknown }).installationId ?? "");
          return (await createGitHubInstallationToken(env, installationId)).token;
        } catch { return null; }
      }, getProviderDefinition("github")!);
      page = await adapter.discoverResources(context, requestedType, effectiveCursor);
    } else if (connection.provider_key === "supabase" && ["organization", "project"].includes(requestedType)) {
      const previous = cursor === null ? await env.DB.prepare(
        "SELECT cursor, status FROM provider_sync_state WHERE owner_id = ? AND connection_id = ? AND resource_type = ?"
      ).bind(ownerId, connection.id, requestedType).first<{ cursor: string | null; status: string }>() : null;
      const effectiveCursor = previous?.status === "partial" && previous.cursor ? previous.cursor : cursor;
      const adapter = createSupabaseAdapter(async (ctx) => {
        const payload = await loadProviderCredential(env, ownerId, ctx.connectionId);
        if (!payload) return null;
        try { return String((JSON.parse(payload) as { apiToken?: unknown }).apiToken ?? "") || null; } catch { return null; }
      }, getProviderDefinition("supabase")!);
      page = await adapter.discoverResources(context, requestedType, effectiveCursor);
    } else if (connection.provider_key === "vercel" && ["team", "user", "project"].includes(requestedType)) {
      const previous = cursor === null ? await env.DB.prepare(
        "SELECT cursor, status FROM provider_sync_state WHERE owner_id = ? AND connection_id = ? AND resource_type = ?"
      ).bind(ownerId, connection.id, requestedType).first<{ cursor: string | null; status: string }>() : null;
      const effectiveCursor = previous?.status === "partial" && previous.cursor ? previous.cursor : cursor;
      const adapter = createVercelAdapter(async (ctx) => {
        const payload = await loadProviderCredential(env, ownerId, ctx.connectionId);
        if (!payload) return null;
        try { return String((JSON.parse(payload) as { apiToken?: unknown }).apiToken ?? "") || null; } catch { return null; }
      }, getProviderDefinition("vercel")!);
      page = await adapter.discoverResources(context, requestedType, effectiveCursor);
    } else return json({ error: "This provider resource type is not supported yet." }, 400);

      const statements: D1PreparedStatement[] = page.resources.map((resource) => env.DB.prepare(
        "INSERT INTO resource_inventory (id, owner_id, connection_id, provider_key, resource_type, external_resource_id, display_name, description, canonical_url, environment, lifecycle, status, capabilities_json, metadata_json, last_synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, CURRENT_TIMESTAMP) ON CONFLICT(owner_id, connection_id, provider_key, resource_type, external_resource_id) WHERE connection_id IS NOT NULL DO UPDATE SET display_name = excluded.display_name, description = excluded.description, canonical_url = excluded.canonical_url, environment = excluded.environment, status = excluded.status, capabilities_json = excluded.capabilities_json, metadata_json = excluded.metadata_json, last_synced_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP"
      ).bind(crypto.randomUUID(), ownerId, connection.id, resource.providerKey, resource.resourceType, resource.externalResourceId, resource.displayName, resource.description, resource.canonicalUrl, resource.environment, resource.status, JSON.stringify(resource.capabilities), JSON.stringify(resource.metadata)));
      statements.push(env.DB.prepare(
        "INSERT INTO provider_sync_state (id, owner_id, connection_id, resource_type, cursor, status, last_attempt_at, last_success_at, last_error_code, updated_at) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, NULL, CURRENT_TIMESTAMP) ON CONFLICT(owner_id, connection_id, resource_type) DO UPDATE SET cursor = excluded.cursor, status = excluded.status, last_attempt_at = CURRENT_TIMESTAMP, last_success_at = CURRENT_TIMESTAMP, last_error_code = NULL, updated_at = CURRENT_TIMESTAMP"
      ).bind(crypto.randomUUID(), ownerId, connection.id, requestedType, page.nextCursor, page.complete ? "succeeded" : "partial"));
      statements.push(env.DB.prepare(
        "INSERT INTO audit_events (id, owner_id, actor_id, action, target_type, target_id, provider_key, result, details_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
      ).bind(crypto.randomUUID(), ownerId, ownerId, "provider.resource.discover", "provider_connection", connection.id, connection.provider_key, "succeeded", JSON.stringify({ resource_type: requestedType, count: page.resources.length, complete: page.complete })));
      await env.DB.batch(statements);
      await env.DB.prepare("UPDATE provider_connections SET last_checked_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND owner_id = ?").bind(connection.id, ownerId).run();
      return json({ discovered: page.resources.length, resource_type: requestedType, next_cursor: page.nextCursor, complete: page.complete });
    } catch (error) {
      const message = providerError(error);
      await env.DB.prepare(
        "INSERT INTO provider_sync_state (id, owner_id, connection_id, resource_type, cursor, status, last_attempt_at, last_error_code, updated_at) VALUES (?, ?, ?, ?, ?, 'failed', CURRENT_TIMESTAMP, ?, CURRENT_TIMESTAMP) ON CONFLICT(owner_id, connection_id, resource_type) DO UPDATE SET status = 'failed', last_attempt_at = CURRENT_TIMESTAMP, last_error_code = excluded.last_error_code, updated_at = CURRENT_TIMESTAMP"
      ).bind(crypto.randomUUID(), ownerId, connection.id, requestedType, cursor, "provider_request_failed").run();
      return json({ error: message }, 502);
    }
  }

  if (request.method === "GET" && path === "/api/resources") {
    const limitValue = Number(url.searchParams.get("limit") ?? 50);
    const offsetValue = Number(url.searchParams.get("offset") ?? 0);
    const limit = Number.isSafeInteger(limitValue) ? Math.min(Math.max(limitValue, 1), 100) : 50;
    const offset = Number.isSafeInteger(offsetValue) ? Math.min(Math.max(offsetValue, 0), 10000) : 0;
    const filters: string[] = ["r.owner_id = ?"];
    const values: Array<string | number> = [ownerId];
    for (const [parameter, column, max] of [
      ["provider", "r.provider_key", 64],
      ["type", "r.resource_type", 100],
      ["status", "r.status", 24],
      ["environment", "r.environment", 24],
      ["workspace_id", "r.workspace_id", 80]
    ] as const) {
      const value = cleanText(url.searchParams.get(parameter), max);
      if (value) { filters.push(column + " = ?"); values.push(value); }
    }
    const where = filters.join(" AND ");
    const [items, count] = await Promise.all([
      env.DB.prepare(
        "SELECT r.id, r.workspace_id, p.name AS workspace_name, r.connection_id, r.provider_key, r.resource_type, r.external_resource_id, r.display_name, r.description, r.canonical_url, r.environment, r.lifecycle, r.status, r.capabilities_json, r.last_synced_at, r.updated_at FROM resource_inventory r LEFT JOIN projects p ON p.id = r.workspace_id AND p.owner_id = r.owner_id WHERE " + where + " ORDER BY r.updated_at DESC, r.id LIMIT ? OFFSET ?"
      ).bind(...values, limit, offset).all<Record<string, unknown>>(),
      env.DB.prepare("SELECT COUNT(*) AS total FROM resource_inventory r WHERE " + where).bind(...values).first<{ total: number }>()
    ]);
    const resources = items.results.map((row) => ({
      ...row,
      canonical_url: safeProviderUrl(row.canonical_url),
      capabilities: (() => { try { const value = JSON.parse(String(row.capabilities_json ?? "[]")); return Array.isArray(value) ? value.filter((item) => typeof item === "string").slice(0, 100) : []; } catch { return []; } })()
    }));
    return json({ resources, total: count?.total ?? 0, limit, offset, next_offset: offset + resources.length < (count?.total ?? 0) ? offset + resources.length : null });
  }

  if (request.method === "GET" && path === "/api/provider-sync-state") {
    const result = await env.DB.prepare(
      "SELECT s.id, s.connection_id, c.provider_key, c.display_name AS connection_name, s.resource_type, s.status, s.last_attempt_at, s.last_success_at, s.last_error_code, s.updated_at FROM provider_sync_state s JOIN provider_connections c ON c.id = s.connection_id AND c.owner_id = s.owner_id WHERE s.owner_id = ? ORDER BY s.updated_at DESC LIMIT 100"
    ).bind(ownerId).all<Record<string, unknown>>();
    return json({ sync: result.results });
  }

  if (request.method === "GET" && path === "/api/audit-events") {
    const result = await env.DB.prepare(
      "SELECT id, actor_id, action, target_type, target_id, provider_key, result, correlation_id, created_at FROM audit_events WHERE owner_id = ? ORDER BY created_at DESC, id DESC LIMIT 50"
    ).bind(ownerId).all<Record<string, unknown>>();
    return json({ events: result.results });
  }

  if (request.method === "GET" && path === "/api/operations") {
    const [database, workspaces, shortcuts, lifecycle, ownership, hierarchyCycles] = await Promise.all([
      env.DB.prepare("SELECT 1 AS ok").first<{ok:number}>(),
      env.DB.prepare("SELECT COUNT(*) AS total FROM projects WHERE owner_id = ?").bind(ownerId).first<{total:number}>(),
      env.DB.prepare("SELECT COUNT(*) AS total FROM shortcuts s JOIN projects p ON p.id = s.project_id WHERE p.owner_id = ?").bind(ownerId).first<{total:number}>(),
      env.DB.prepare("SELECT status, COUNT(*) AS total FROM projects WHERE owner_id = ? GROUP BY status").bind(ownerId).all<{status:string;total:number}>(),
      env.DB.prepare("SELECT COUNT(*) AS total FROM projects p LEFT JOIN projects parent ON parent.id = p.parent_id WHERE p.owner_id = ? AND p.parent_id IS NOT NULL AND (parent.id IS NULL OR parent.owner_id <> p.owner_id)").bind(ownerId).first<{total:number}>(),
      env.DB.prepare("WITH RECURSIVE ancestors(origin, node_id) AS (SELECT id, id FROM projects WHERE owner_id = ? UNION SELECT a.origin, p.parent_id FROM ancestors a JOIN projects p ON p.id = a.node_id WHERE p.parent_id IS NOT NULL AND p.owner_id = ?) SELECT COUNT(DISTINCT a.origin) AS total FROM ancestors a JOIN projects p ON p.id = a.node_id WHERE p.parent_id = a.origin").bind(ownerId, ownerId).first<{total:number}>()
    ]);
    const lifecycleCounts = Object.fromEntries((lifecycle.results || []).map((row) => [row.status, row.total]));
    const integrityIssues = (ownership?.total ?? 0) + (hierarchyCycles?.total ?? 0);
    return json({
      checked_at: new Date().toISOString(),
      application: { status: "operational", name: env.APP_NAME ?? "XûQ Central Command Center" },
      database: { status: database?.ok === 1 ? "operational" : "attention" },
      portfolio: {
        workspaces: workspaces?.total ?? 0,
        shortcuts: shortcuts?.total ?? 0,
        active: lifecycleCounts.active ?? 0,
        paused: lifecycleCounts.paused ?? 0,
        archived: lifecycleCounts.archived ?? 0
      },
      integrity: { status: integrityIssues === 0 ? "healthy" : "attention", ownership_violations: ownership?.total ?? 0, hierarchy_cycles: hierarchyCycles?.total ?? 0 }
    });
  }

  if (request.method === "GET" && path === "/api/projects") {
    return json({ projects: await listProjects(env, ownerId) });
  }

  if (request.method === "POST" && path === "/api/projects") {
    const body = await request.json() as Record<string, unknown>;
    const name = cleanText(body.name, 80);
    if (!name) return json({ error: "Project name is required." }, 400);
    const kind = ["business", "project", "system"].includes(String(body.kind)) ? String(body.kind) : "project";
    const parentId = cleanText(body.parent_id, 80) || null;
    if (parentId && !(await ownsProject(env, ownerId, parentId))) return json({ error: "Choose a parent in your workspace." }, 400);
    const id = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO projects (id, owner_id, name, description, notes, icon, color, kind, parent_id, status, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE((SELECT MAX(sort_order) + 1 FROM projects WHERE owner_id = ?), 0))"
    ).bind(id, ownerId, name, cleanText(body.description, 240), cleanText(body.notes, 2000), cleanText(body.icon, 8) || "◇", cleanColor(body.color), kind, parentId, ["active", "paused", "archived"].includes(String(body.status)) ? String(body.status) : "active", ownerId).run();
    return json({ id }, 201);
  }

  const projectMatch = path.match(/^\/api\/projects\/([\w-]+)$/);
  if (projectMatch && request.method === "PATCH") {
    const id = projectMatch[1]!;
    if (!(await ownsProject(env, ownerId, id))) return json({ error: "Project not found." }, 404);
    const body = await request.json() as Record<string, unknown>;
    const current = (await listProjects(env, ownerId)).find((item: Project) => item.id === id);
    if (!current) return json({ error: "Project not found." }, 404);
    const name = cleanText(body.name ?? current.name, 80) || current.name;
    const description = cleanText(body.description ?? current.description, 240);
    const notes = cleanText(body.notes ?? current.notes, 2000);
    const icon = cleanText(body.icon ?? current.icon, 8) || "◇";
    const color = body.color === undefined ? current.color : cleanColor(body.color);
    const kind = body.kind === undefined ? current.kind : ["business", "project", "system"].includes(String(body.kind)) ? String(body.kind) : current.kind;
    const parentId = body.parent_id === undefined ? current.parent_id : cleanText(body.parent_id, 80) || null;
    if (parentId === id) return json({ error: "A project cannot be its own parent." }, 400);
    if (parentId && !(await ownsProject(env, ownerId, parentId))) return json({ error: "Choose a parent in your workspace." }, 400);
    if (parentId) {
      const descendants = await env.DB.prepare("WITH RECURSIVE tree(id) AS (SELECT id FROM projects WHERE parent_id = ? AND owner_id = ? UNION ALL SELECT p.id FROM projects p JOIN tree t ON p.parent_id = t.id WHERE p.owner_id = ?) SELECT id FROM tree").bind(id, ownerId, ownerId).all<{id:string}>();
      if (descendants.results.some((row) => row.id === parentId)) return json({ error: "Moving this item would create a hierarchy loop." }, 400);
    }
    const status = body.status === undefined ? current.status : ["active", "paused", "archived"].includes(String(body.status)) ? String(body.status) : current.status;
    const sortOrder = body.sort_order === undefined ? current.sort_order : Number.isFinite(Number(body.sort_order)) ? Math.trunc(Number(body.sort_order)) : current.sort_order;
    await env.DB.prepare(
      "UPDATE projects SET name = ?, description = ?, notes = ?, icon = ?, color = ?, kind = ?, parent_id = ?, status = ?, sort_order = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND owner_id = ?"
    ).bind(name, description, notes, icon, color, kind, parentId, status, sortOrder, id, ownerId).run();
    return json({ ok: true });
  }
  if (projectMatch && request.method === "DELETE") {
    const id = projectMatch[1]!;
    if (!(await ownsProject(env, ownerId, id))) return json({ error: "Project not found." }, 404);
    const children = await env.DB.prepare("SELECT COUNT(*) AS total FROM projects WHERE parent_id = ? AND owner_id = ?").bind(id, ownerId).first<{total:number}>();
    if ((children?.total ?? 0) > 0) return json({ error: "Move or delete child workspaces before deleting this workspace." }, 409);
    await env.DB.prepare("DELETE FROM projects WHERE id = ? AND owner_id = ?").bind(id, ownerId).run();
    return json({ ok: true });
  }

  if (request.method === "POST" && path === "/api/shortcuts") {
    const body = await request.json() as Record<string, unknown>;
    const projectId = cleanText(body.project_id, 80);
    if (!(await ownsProject(env, ownerId, projectId))) return json({ error: "Choose a valid project." }, 400);
    const title = cleanText(body.title, 80);
    const target = cleanText(body.url, 2048);
    if (!title || !validUrl(target)) return json({ error: "A title and valid HTTP(S) URL are required." }, 400);
    const id = crypto.randomUUID();
    const environment = ["production", "staging", "development", "administration", "documentation", "other"].includes(String(body.environment)) ? String(body.environment) : "other";
    await env.DB.prepare(
      "INSERT INTO shortcuts (id, project_id, title, url, category, description, environment, provider) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(id, projectId, title, target, cleanText(body.category, 40) || "Other", cleanText(body.description, 160), environment, cleanText(body.provider, 80)).run();
    return json({ id }, 201);
  }

  const shortcutMatch = path.match(/^\/api\/shortcuts\/([\w-]+)$/);
  if (shortcutMatch && request.method === "PATCH") {
    const id = shortcutMatch[1]!;
    const body = await request.json() as Record<string, unknown>;
    const existing = await env.DB.prepare(
      "SELECT s.id FROM shortcuts s JOIN projects p ON p.id = s.project_id WHERE s.id = ? AND p.owner_id = ?"
    ).bind(id, ownerId).first();
    if (!existing) return json({ error: "Shortcut not found." }, 404);
    if (body.url !== undefined && !validUrl(cleanText(body.url, 2048))) return json({ error: "A valid HTTP(S) URL is required." }, 400);
    if (body.title !== undefined && !cleanText(body.title, 80)) return json({ error: "Shortcut title is required." }, 400);
    if (body.environment !== undefined && !["production", "staging", "development", "administration", "documentation", "other"].includes(String(body.environment))) return json({ error: "Choose a supported resource environment." }, 400);
    const allowed = ["title", "url", "category", "description", "environment", "provider", "favorite", "sort_order"] as const;
    const updates = allowed.filter((key) => body[key] !== undefined);
    if (!updates.length) return json({ ok: true });
    const assignments = updates.map((key) => `${key} = ?`).join(", ");
    const values: Array<string | number> = updates.map((key): string | number => {
      if (key === "favorite") return body[key] ? 1 : 0;
      if (key === "environment") return String(body[key]);
      if (key === "sort_order") {
        const order = Number(body[key]);
        return Number.isFinite(order) ? Math.trunc(order) : 0;
      }
      return cleanText(body[key], key === "url" ? 2048 : key === "title" ? 80 : key === "provider" ? 80 : key === "category" ? 40 : 160);
    });
    await env.DB.prepare(`UPDATE shortcuts SET ${assignments}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
      .bind(...values, id).run();
    return json({ ok: true });
  }
  if (shortcutMatch && request.method === "DELETE") {
    const id = shortcutMatch[1]!;
    const result = await env.DB.prepare(
      "DELETE FROM shortcuts WHERE id = ? AND project_id IN (SELECT id FROM projects WHERE owner_id = ?)"
    ).bind(id, ownerId).run();
    if (!result.meta.changes) return json({ error: "Shortcut not found." }, 404);
    return json({ ok: true });
  }

  if (request.method === "GET" && path === "/api/export") {
    return json({ version: 1, exported_at: new Date().toISOString(), projects: await listProjects(env, ownerId) });
  }

  if (request.method === "POST" && path === "/api/import") {
    let body: { version?: unknown; projects?: unknown };
    try {
      body = await request.json() as { version?: unknown; projects?: unknown };
    } catch {
      return json({ error: "Backup must contain valid JSON." }, 400);
    }
    if (!body || !Array.isArray(body.projects) || body.projects.length > 100) {
      return json({ error: "Invalid backup file. A backup may contain up to 100 projects." }, 400);
    }
    if (body.version !== undefined && body.version !== 1) {
      return json({ error: "This backup version is not supported." }, 400);
    }

    const statements: D1PreparedStatement[] = [];
    const importedIds = new Map<string, string>();
    const parentLinks: Array<{ id: string; parentId: string }> = [];
    let importedProjects = 0;
    for (const [projectIndex, raw] of body.projects.entries()) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const project = raw as Record<string, unknown>;
      const name = cleanText(project.name, 80);
      if (!name) continue;

      const id = crypto.randomUUID();
      if (typeof project.id === "string") importedIds.set(project.id, id);
      if (typeof project.parent_id === "string") parentLinks.push({ id, parentId: project.parent_id });
      const projectOrder = Number(project.sort_order);
      statements.push(env.DB.prepare(
        "INSERT INTO projects (id, owner_id, name, description, notes, icon, color, kind, parent_id, status, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)"
      ).bind(
        id, ownerId, name, cleanText(project.description, 240), cleanText(project.notes, 2000),
        cleanText(project.icon, 8) || "◇", cleanColor(project.color),
        ["business", "project", "system"].includes(String(project.kind)) ? String(project.kind) : "project",
        ["active", "paused", "archived"].includes(String(project.status)) ? String(project.status) : "active",
        Number.isSafeInteger(projectOrder) ? projectOrder : projectIndex
      ));
      importedProjects += 1;

      if (Array.isArray(project.shortcuts)) {
        for (const [shortcutIndex, item] of project.shortcuts.slice(0, 100).entries()) {
          if (!item || typeof item !== "object" || Array.isArray(item)) continue;
          const shortcut = item as Record<string, unknown>;
          const title = cleanText(shortcut.title, 80);
          const target = cleanText(shortcut.url, 2048);
          if (!title || !validUrl(target)) continue;

          const shortcutOrder = Number(shortcut.sort_order);
          statements.push(env.DB.prepare(
            "INSERT INTO shortcuts (id, project_id, title, url, category, description, environment, provider, favorite, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
          ).bind(
            crypto.randomUUID(), id, title, target, cleanText(shortcut.category, 40) || "Other",
            cleanText(shortcut.description, 160),
            ["production", "staging", "development", "administration", "documentation", "other"].includes(String(shortcut.environment)) ? String(shortcut.environment) : "other",
            cleanText(shortcut.provider, 80), shortcut.favorite ? 1 : 0,
            Number.isSafeInteger(shortcutOrder) ? shortcutOrder : shortcutIndex
          ));
        }
      }
    }

    const parentGraph = new Map<string, string>();
    for (const link of parentLinks) {
      const parentId = importedIds.get(link.parentId);
      if (parentId && parentId !== link.id) parentGraph.set(link.id, parentId);
    }
    for (const startId of parentGraph.keys()) {
      const visited = new Set<string>();
      let currentId: string | undefined = startId;
      while (currentId && parentGraph.has(currentId)) {
        if (visited.has(currentId)) return json({ error: "Backup contains a circular workspace hierarchy." }, 400);
        visited.add(currentId);
        currentId = parentGraph.get(currentId);
      }
    }
    for (let i = 0; i < statements.length; i += 90) {
      await env.DB.batch(statements.slice(i, i + 90));
    }
    const parentUpdates: D1PreparedStatement[] = [];
    for (const link of parentLinks) {
      const parentId = importedIds.get(link.parentId);
      if (parentId && parentId !== link.id) {
        parentUpdates.push(env.DB.prepare("UPDATE projects SET parent_id = ? WHERE id = ? AND owner_id = ?").bind(parentId, link.id, ownerId));
      }
    }
    for (let i = 0; i < parentUpdates.length; i += 90) {
      await env.DB.batch(parentUpdates.slice(i, i + 90));
    }
    return json({ imported: importedProjects }, 201);
  }

  if (request.method === "GET" && ["/api/admin", "/api/admin/overview"].includes(path)) {
    try { return json(await getAdminControlPlane(env, ownerId)); }
    catch { return json({ error: "Administration is unavailable until migration 0022 is applied." }, 503); }
  }

  if (request.method === "PATCH" && path === "/api/admin/profile") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "A valid account profile update is required." }, 400);
    try {
      const profile = await updateAdminProfile(env, ownerId, ownerId, {
        organizationDisplayName: cleanText(body.organization_display_name, 121),
        contactLabel: cleanText(body.contact_label, 121),
        timezone: cleanText(body.timezone, 81)
      });
      return json({ profile });
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      return json({ error: code === "admin_timezone_invalid" ? "Choose a valid IANA timezone."
        : "Organization name and contact label must fit their allowed limits." }, 400);
    }
  }

  if (request.method === "PATCH" && path === "/api/admin/preferences") {
    const body = await readSmallJson(request);
    if (!body) return json({ error: "Valid workspace preferences are required." }, 400);
    try {
      const preferences = await updateAdminPreferences(env, ownerId, ownerId, {
        theme: cleanText(body.theme, 20) as AdminTheme,
        density: cleanText(body.density, 20) as AdminDensity,
        dateFormat: cleanText(body.date_format, 20) as AdminDateFormat,
        defaultLandingView: cleanText(body.default_landing_view, 20) as AdminLandingView
      });
      return json({ preferences });
    } catch { return json({ error: "One or more workspace preferences are invalid." }, 400); }
  }

  if (request.method === "PATCH" && path === "/api/admin/notifications") {
    const body = await readSmallJson(request);
    if (!body || [body.tasks, body.approvals, body.security, body.automation].some((value) => typeof value !== "boolean")) return json({ error: "All in-app notification settings must be boolean values." }, 400);
    try {
      const notifications = await updateAdminNotifications(env, ownerId, ownerId, {
        tasks: body.tasks === true, approvals: body.approvals === true,
        security: body.security === true, automation: body.automation === true
      });
      return json({ notifications });
    } catch { return json({ error: "Notification preferences could not be saved." }, 400); }
  }

  return json({ error: "Not found." }, 404);
}
