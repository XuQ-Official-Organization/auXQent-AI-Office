import { requireMember, AuthError } from "./auth";
import type { Env, ApiErrorBody, AuthenticatedMember } from "./types";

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
  limit = 50,
) {
  const safeLimit = Math.min(Math.max(limit, 1), 100);
  const sql = `SELECT * FROM ${table} WHERE organization_id = ? ORDER BY created_at DESC LIMIT ?`;
  const result = await env.DB.prepare(sql).bind(organizationId, safeLimit).all();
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
        const items = await listForOrganization(env, table, member.organizationId, limitParam);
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
