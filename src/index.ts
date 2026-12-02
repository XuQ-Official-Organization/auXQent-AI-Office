import { requireMember, AuthError } from "./auth";
import type { Env, ApiErrorBody, AuthenticatedMember } from "./types";
import { evaluatePolicy } from "./policy";

const jsonHeaders = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

function json(data: unknown, status = 200, requestId = crypto.randomUUID()): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...jsonHeaders, "x-request-id": requestId },
  });
}

function error(code: string, message: string, status: number, requestId: string): Response {
  const body: ApiErrorBody = { error: { code, message, requestId } };
  return json(body, status, requestId);
}

function cors(request: Request, response: Response, env: Env): Response {
  const origin = request.headers.get("origin");
  const allowed = env.APP_ORIGIN || new URL(request.url).origin;
  if (!origin || origin !== allowed) return response;
  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", allowed);
  headers.set("vary", "Origin");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function listForOrganization(
  env: Env,
  table: "agents" | "projects" | "tasks" | "knowledge_documents" | "approval_requests",
  organizationId: string,
  memberId: string,
  limit = 50,
) {
  const safeLimit = Math.min(Math.max(limit, 1), 100);
  const queries = {
    agents: {
      sql: `SELECT id, department_id, name, slug, title, purpose, status, is_central, created_at, updated_at
              FROM agents WHERE organization_id = ? ORDER BY created_at DESC LIMIT ?`,
      values: [organizationId, safeLimit],
    },
    projects: {
      sql: `SELECT id, name, description, status, owner_member_id, created_at, updated_at
              FROM projects WHERE organization_id = ? ORDER BY created_at DESC LIMIT ?`,
      values: [organizationId, safeLimit],
    },
    tasks: {
      sql: `SELECT id, project_id, parent_task_id, title, description, status, priority,
                    assigned_agent_id, created_by, attempt_count, max_attempts,
                    created_at, updated_at, completed_at, result_summary
              FROM tasks WHERE organization_id = ? ORDER BY created_at DESC LIMIT ?`,
      values: [organizationId, safeLimit],
    },
    knowledge_documents: {
      sql: `SELECT id, project_id, title, content, category, visibility, source_url,
                    source_label, created_by, updated_by, revision, created_at, updated_at
              FROM knowledge_documents
              WHERE organization_id = ?
                AND (visibility = 'organization' OR (visibility = 'private' AND created_by = ?))
              ORDER BY updated_at DESC LIMIT ?`,
      values: [organizationId, memberId, safeLimit],
    },
    approval_requests: {
      sql: `SELECT id, requested_by_type, requested_by_id, action_type, target_type, target_id,
                    summary, risk_level, status, decided_by, decision_reason, expires_at,
                    decided_at, created_at
              FROM approval_requests WHERE organization_id = ? ORDER BY created_at DESC LIMIT ?`,
      values: [organizationId, safeLimit],
    },
  } as const;
  const query = queries[table];
  const result = await env.DB.prepare(query.sql).bind(...query.values).all();
  return result.results;
}

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const requestId = request.headers.get("x-request-id") || crypto.randomUUID();

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
        "access-control-allow-headers": "content-type, cf-access-jwt-assertion, x-request-id, x-organization-id",
        "access-control-max-age": "600",
        "cache-control": "no-store",
      },
    });
  }

  if (url.pathname === "/api/health" && request.method === "GET") {
    try {
      await env.DB.prepare("SELECT 1 AS ok").first();
      return json({ status: "ok", service: "xuq-nexus-api", database: "reachable" }, 200, requestId);
    } catch {
      return error("DATABASE_UNAVAILABLE", "The database is not available.", 503, requestId);
    }
  }

  if (!url.pathname.startsWith("/api/")) {
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("XûQ Nexus static assets are not configured.", {
      status: 503,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }

  let member: AuthenticatedMember;
  try {
    member = await requireMember(request, env);
  } catch (cause) {
    if (cause instanceof AuthError) {
      const status = cause.code === "AUTH_REQUIRED" || cause.code === "AUTH_INVALID" ? 401
        : cause.code === "MEMBERSHIP_REQUIRED" ? 403
        : cause.code === "ORGANIZATION_SELECTION_REQUIRED" ? 409 : 503;
      return error(cause.code, cause.message, status, requestId);
    }
    return error("AUTH_ERROR", "Authentication could not be completed.", 503, requestId);
  }

  try {
    if (url.pathname === "/api/me" && request.method === "GET") {
      return json({ member }, 200, requestId);
    }

    if (url.pathname === "/api/organization" && request.method === "GET") {
      return json({
        organization: {
          id: member.organizationId,
          name: member.organizationName,
          role: member.role,
        },
      }, 200, requestId);
    }

    if (url.pathname === "/api/tasks" && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) {
        return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      }
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
        return error("CONTENT_TYPE_REQUIRED", "Send task data as application/json.", 415, requestId);
      }
      const contentLength = Number(request.headers.get("content-length") || "0");
      if (contentLength > 16_384) {
        return error("BODY_TOO_LARGE", "The task request exceeds the 16 KB limit.", 413, requestId);
      }
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 16_384) {
        return error("BODY_TOO_LARGE", "The task request exceeds the 16 KB limit.", 413, requestId);
      }

      let input: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(rawBody);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return error("INVALID_BODY", "The request body must be a JSON object.", 400, requestId);
        }
        input = parsed as Record<string, unknown>;
      } catch {
        return error("INVALID_JSON", "The request body is not valid JSON.", 400, requestId);
      }

      const title = typeof input.title === "string" ? input.title.trim() : "";
      const description = typeof input.description === "string" ? input.description.trim() : "";
      const projectId = typeof input.projectId === "string" && input.projectId.trim() ? input.projectId.trim() : null;
      const priority = input.priority === undefined ? 3 : Number(input.priority);
      const idempotencyKey = request.headers.get("idempotency-key") || crypto.randomUUID();

      if (!title || title.length > 160) {
        return error("INVALID_TITLE", "Task title is required and must be 160 characters or fewer.", 400, requestId);
      }
      if (description.length > 8_000) {
        return error("DESCRIPTION_TOO_LONG", "Task description must be 8,000 characters or fewer.", 400, requestId);
      }
      if (!Number.isInteger(priority) || priority < 1 || priority > 5) {
        return error("INVALID_PRIORITY", "Task priority must be an integer from 1 to 5.", 400, requestId);
      }
      if (idempotencyKey.length > 128) {
        return error("INVALID_IDEMPOTENCY_KEY", "The idempotency key must be 128 characters or fewer.", 400, requestId);
      }

      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "task.create" });
      if (policy.effect !== "allow") {
        return error("POLICY_DENIED", policy.reason, 403, requestId);
      }

      if (projectId) {
        const project = await env.DB.prepare(
          "SELECT id FROM projects WHERE id = ? AND organization_id = ?"
        ).bind(projectId, member.organizationId).first<{ id: string }>();
        if (!project) return error("PROJECT_NOT_FOUND", "The selected project does not exist in this organization.", 404, requestId);
      }

      const normalizedRequest = JSON.stringify({ title, description, projectId, priority });
      const hashBuffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalizedRequest));
      const requestHash = Array.from(new Uint8Array(hashBuffer)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
      const existing = await env.DB.prepare(
        "SELECT id, request_hash AS requestHash FROM tasks WHERE organization_id = ? AND idempotency_key = ?"
      ).bind(member.organizationId, idempotencyKey).first<{ id: string; requestHash: string | null }>();

      if (existing) {
        if (existing.requestHash !== requestHash) {
          return error("IDEMPOTENCY_CONFLICT", "This idempotency key was already used for a different task request.", 409, requestId);
        }
        return json({ task: { id: existing.id }, replayed: true }, 200, requestId);
      }

      const taskId = crypto.randomUUID();
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO tasks
            (id, organization_id, project_id, title, description, status, priority, created_by, idempotency_key, request_hash)
           VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?)`
        ).bind(taskId, member.organizationId, projectId, title, description, priority, member.id, idempotencyKey, requestHash),
        env.DB.prepare(
          `INSERT INTO task_events
            (id, organization_id, task_id, actor_type, actor_id, event_type, to_status, reason, correlation_id)
           VALUES (?, ?, ?, 'member', ?, 'created', 'draft', 'Task created by an organization member.', ?)`
        ).bind(crypto.randomUUID(), member.organizationId, taskId, member.id, requestId),
        env.DB.prepare(
          `INSERT INTO audit_events
            (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
           VALUES (?, ?, 'member', ?, 'task.create', 'task', ?, 'allowed', ?, ?)`
        ).bind(crypto.randomUUID(), member.organizationId, member.id, taskId, requestId, JSON.stringify({ priority, projectId })),
      ]);

      return json({ task: { id: taskId, title, description, status: "draft", priority, projectId } }, 201, requestId);
    }

    const listRoutes = [
      ["/api/agents", "agents"],
      ["/api/projects", "projects"],
      ["/api/tasks", "tasks"],
      ["/api/knowledge", "knowledge_documents"],
      ["/api/approvals", "approval_requests"],
    ] as const;

    for (const [path, table] of listRoutes) {
      if (url.pathname === path && request.method === "GET") {
        const limitParam = Number(url.searchParams.get("limit") || "50");
        const action = table === "agents" ? "agent.read"
          : table === "projects" ? "project.read"
          : table === "tasks" ? "task.read"
          : table === "knowledge_documents" ? "knowledge.read" : "approval.read";
        const decision = evaluatePolicy({ actorId: member.id, role: member.role, action });
        if (decision.effect !== "allow") {
          return error("POLICY_DENIED", decision.reason, 403, requestId);
        }
        const items = await listForOrganization(env, table, member.organizationId, member.id, limitParam);
        return json({ items }, 200, requestId);
      }
    }

    return error("NOT_FOUND", "The requested API route does not exist.", 404, requestId);
  } catch (cause) {
    console.error(JSON.stringify({
      event: "api_error",
      requestId,
      organizationId: member.organizationId,
      route: url.pathname,
      errorName: cause instanceof Error ? cause.name : "UnknownError",
    }));
    return error("INTERNAL_ERROR", "The request could not be completed.", 500, requestId);
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const response = await route(request, env, ctx);
    return cors(request, response, env);
  },
};
