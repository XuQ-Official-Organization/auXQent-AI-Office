import { requireMember, verifyAccessIdentity, AuthError } from "./auth";
import type { Env, ApiErrorBody, AuthenticatedMember } from "./types";
import { evaluatePolicy, approvalGatedActions } from "./policy";
import { validateAutomationTrigger, validateCentralAgentPlan } from "./orchestration";
import { consumeMemberWriteLimit } from "./rate-limit";
import { recoverExpiredTaskLeases, promoteDueRetries, type TaskQueueDatabase } from "./task-queue";
import { scheduleDueAutomations, type AutomationSchedulerDatabase } from "./automation-scheduler";
import { cancelPendingAutomationRun, recoverExpiredAutomationRuns, type AutomationRunDatabase } from "./automation-runs";
import { purgeExpiredRetentionData, validateRetentionPolicyInput, type RetentionDatabase } from "./retention";
import { runTaskExecutionTick } from "./task-executor";
import { encryptProviderCredential } from "./provider-vault";
import { handleGitHubAuthRoute } from "./auth/github";

const jsonHeaders = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

function json(data: unknown, status: number = 200, requestId: string = crypto.randomUUID()): Response {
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
  const headers = new Headers(response.headers);
  headers.set("x-content-type-options", "nosniff");
  headers.set("x-frame-options", "DENY");
  headers.set("referrer-policy", "no-referrer");
  headers.set("permissions-policy", "camera=(), microphone=(), geolocation=()");
  headers.set("cross-origin-opener-policy", "same-origin");
  headers.set("cross-origin-resource-policy", "same-origin");
  headers.set("content-security-policy", "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'");
  if (new URL(request.url).protocol === "https:") headers.set("strict-transport-security", "max-age=31536000; includeSubDomains");
  if (origin && origin === allowed) {
    headers.set("access-control-allow-origin", allowed);
    headers.set("vary", "Origin");
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function listForOrganization(
  env: Env,
  table: "agents" | "projects" | "tasks" | "knowledge_documents" | "approval_requests" | "conversations" | "automations" | "decisions" | "lessons",
  organizationId: string,
  memberId: string,
  memberRole: AuthenticatedMember["role"],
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
      sql: `SELECT id, name, description, status, owner_member_id, revision, created_at, updated_at
              FROM projects WHERE organization_id = ?
                AND (? IN ('owner','admin') OR NOT EXISTS (SELECT 1 FROM project_members pm WHERE pm.organization_id = projects.organization_id AND pm.project_id = projects.id)
                     OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.organization_id = projects.organization_id AND pm.project_id = projects.id AND pm.member_id = ?)
                     OR EXISTS (SELECT 1 FROM projects p WHERE p.id = projects.id AND p.organization_id = projects.organization_id AND p.owner_member_id = ?))
              ORDER BY created_at DESC LIMIT ?`,
      values: [organizationId, memberRole, memberId, memberId, safeLimit],
    },
    tasks: {
      sql: `SELECT id, project_id, parent_task_id, title, description, status, priority,
                    assigned_agent_id, created_by, attempt_count, max_attempts,
                    created_at, updated_at, completed_at, result_summary
              FROM tasks WHERE organization_id = ?
                AND (project_id IS NULL OR ? IN ('owner','admin') OR NOT EXISTS (SELECT 1 FROM project_members pm WHERE pm.organization_id = tasks.organization_id AND pm.project_id = tasks.project_id)
                     OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.organization_id = tasks.organization_id AND pm.project_id = tasks.project_id AND pm.member_id = ?)
                     OR EXISTS (SELECT 1 FROM projects p WHERE p.id = tasks.project_id AND p.organization_id = tasks.organization_id AND p.owner_member_id = ?))
              ORDER BY created_at DESC LIMIT ?`,
      values: [organizationId, memberRole, memberId, memberId, safeLimit],
    },
    knowledge_documents: {
      sql: `SELECT id, project_id, title, content, category, visibility, source_url,
                    source_label, created_by, updated_by, revision, created_at, updated_at
              FROM knowledge_documents
              WHERE organization_id = ?
                AND (visibility = 'organization' OR (visibility = 'private' AND created_by = ?)
                     OR (visibility = 'project' AND project_id IS NOT NULL
                         AND (? IN ('owner','admin')
                              OR NOT EXISTS (SELECT 1 FROM project_members pm WHERE pm.organization_id = knowledge_documents.organization_id AND pm.project_id = knowledge_documents.project_id)
                              OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.organization_id = knowledge_documents.organization_id AND pm.project_id = knowledge_documents.project_id AND pm.member_id = ?)
                              OR EXISTS (SELECT 1 FROM projects p WHERE p.id = knowledge_documents.project_id AND p.organization_id = knowledge_documents.organization_id AND p.owner_member_id = ?))))
              ORDER BY updated_at DESC LIMIT ?`,
      values: [organizationId, memberId, memberRole, memberId, memberId, safeLimit],
    },
    approval_requests: {
      sql: `SELECT id, requested_by_type, requested_by_id, action_type, target_type, target_id,
                    summary, risk_level, status, decided_by, decision_reason, expires_at,
                    decided_at, created_at
              FROM approval_requests WHERE organization_id = ? ORDER BY created_at DESC LIMIT ?`,
      values: [organizationId, safeLimit],
    },
    conversations: {
      sql: `SELECT id, project_id AS projectId, room_id AS roomId, title,
                    created_by AS createdBy, created_at AS createdAt, updated_at AS updatedAt
              FROM conversations c WHERE c.organization_id = ?
                AND (c.project_id IS NULL OR ? IN ('owner','admin')
                     OR NOT EXISTS (SELECT 1 FROM project_members pm WHERE pm.organization_id = c.organization_id AND pm.project_id = c.project_id)
                     OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.organization_id = c.organization_id AND pm.project_id = c.project_id AND pm.member_id = ?)
                     OR EXISTS (SELECT 1 FROM projects p WHERE p.id = c.project_id AND p.organization_id = c.organization_id AND p.owner_member_id = ?))
                AND (NOT EXISTS (SELECT 1 FROM conversation_participants cp WHERE cp.conversation_id = c.id)
                     OR EXISTS (SELECT 1 FROM conversation_participants cp WHERE cp.conversation_id = c.id AND cp.organization_id = c.organization_id AND cp.member_id = ?))
              ORDER BY c.updated_at DESC LIMIT ?`,
      values: [organizationId, memberRole, memberId, memberId, memberId, safeLimit],
    },
    automations: {
      sql: `SELECT id, name, description, trigger_type AS triggerType, trigger_config AS triggerConfig,
                    status, created_by AS createdBy, created_at AS createdAt, updated_at AS updatedAt
              FROM automations WHERE organization_id = ? ORDER BY updated_at DESC LIMIT ?`,
      values: [organizationId, safeLimit],
    },
    decisions: {
      sql: `SELECT id, project_id AS projectId, title, decision, rationale, status,
                    decided_by AS decidedBy, created_at AS createdAt
              FROM decisions WHERE organization_id = ?
                AND (project_id IS NULL OR ? IN ('owner','admin') OR NOT EXISTS (SELECT 1 FROM project_members pm WHERE pm.organization_id = decisions.organization_id AND pm.project_id = decisions.project_id)
                     OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.organization_id = decisions.organization_id AND pm.project_id = decisions.project_id AND pm.member_id = ?)
                     OR EXISTS (SELECT 1 FROM projects p WHERE p.id = decisions.project_id AND p.organization_id = decisions.organization_id AND p.owner_member_id = ?))
              ORDER BY created_at DESC LIMIT ?`,
      values: [organizationId, memberRole, memberId, memberId, safeLimit],
    },
    lessons: {
      sql: `SELECT id, project_id AS projectId, title, lesson, source_task_id AS sourceTaskId,
                    created_by AS createdBy, created_at AS createdAt
              FROM lessons WHERE organization_id = ?
                AND (project_id IS NULL OR ? IN ('owner','admin') OR NOT EXISTS (SELECT 1 FROM project_members pm WHERE pm.organization_id = lessons.organization_id AND pm.project_id = lessons.project_id)
                     OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.organization_id = lessons.organization_id AND pm.project_id = lessons.project_id AND pm.member_id = ?)
                     OR EXISTS (SELECT 1 FROM projects p WHERE p.id = lessons.project_id AND p.organization_id = lessons.organization_id AND p.owner_member_id = ?))
              ORDER BY created_at DESC LIMIT ?`,
      values: [organizationId, memberRole, memberId, memberId, safeLimit],
    },
  } as const;
  const query = queries[table];
  const result = await env.DB.prepare(query.sql).bind(...query.values).all();
  return result.results;
}

async function projectAccessAllowed(env: Env, organizationId: string, projectId: string, member: AuthenticatedMember, access: "read" | "write" = "read"): Promise<boolean> {
  if (member.role === "owner" || member.role === "admin") return true;
  const result = await env.DB.prepare(`SELECT CASE
      WHEN p.owner_member_id = ? THEN 1
      WHEN NOT EXISTS (
        SELECT 1 FROM project_members pm
        WHERE pm.organization_id = p.organization_id AND pm.project_id = p.id
      ) THEN 1
      WHEN EXISTS (
        SELECT 1 FROM project_members pm
        WHERE pm.organization_id = p.organization_id AND pm.project_id = p.id AND pm.member_id = ?
          AND (? = 'read' OR pm.role IN ('lead','contributor'))
      ) THEN 1
      ELSE 0 END AS allowed
    FROM projects p WHERE p.id = ? AND p.organization_id = ?`)
    .bind(member.id, member.id, access, projectId, organizationId)
    .first<{ allowed: number }>();
  return result?.allowed === 1;
}

async function taskProjectAccessAllowed(env: Env, organizationId: string, taskId: string, member: AuthenticatedMember, access: "read" | "write" = "read"): Promise<boolean> {
  if (member.role === "owner" || member.role === "admin") return true;
  const result = await env.DB.prepare(`SELECT CASE
      WHEN t.project_id IS NULL THEN 1
      WHEN EXISTS (
        SELECT 1 FROM projects p
        WHERE p.id = t.project_id AND p.organization_id = t.organization_id AND p.owner_member_id = ?
      ) THEN 1
      WHEN NOT EXISTS (
        SELECT 1 FROM project_members pm
        WHERE pm.organization_id = t.organization_id AND pm.project_id = t.project_id
      ) THEN 1
      WHEN EXISTS (
        SELECT 1 FROM project_members pm
        WHERE pm.organization_id = t.organization_id AND pm.project_id = t.project_id
          AND pm.member_id = ? AND (? = 'read' OR pm.role IN ('lead','contributor'))
      ) THEN 1
      ELSE 0 END AS allowed
    FROM tasks t WHERE t.id = ? AND t.organization_id = ?`)
    .bind(member.id, member.id, access, taskId, organizationId)
    .first<{ allowed: number }>();
  return result?.allowed === 1;
}

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const requestId = crypto.randomUUID();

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

  // Apply one CSRF boundary to every state-changing API route, including future routes.
  if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) {
    const expectedOrigin = env.APP_ORIGIN || url.origin;
    if (request.headers.get("origin") !== expectedOrigin) {
      return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
    }
  }

  const authResponse = await handleGitHubAuthRoute(request, env);
  if (authResponse) return authResponse;

  if (url.pathname === "/api/health" && request.method === "GET") {
    try {
      await env.DB.prepare("SELECT 1 AS ok").first();
      return json({ status: "ok", service: "xuq-nexus-api", database: "reachable" }, 200, requestId);
    } catch {
      return error("DATABASE_UNAVAILABLE", "The database is not available.", 503, requestId);
    }
  }

  if (url.pathname === "/api/bootstrap" && request.method === "POST") {
    const expectedOrigin = env.APP_ORIGIN || url.origin;
    if (request.headers.get("origin") !== expectedOrigin) {
      return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
    }
    let identity: Awaited<ReturnType<typeof verifyAccessIdentity>>;
    try {
      identity = await verifyAccessIdentity(request, env);
    } catch (cause) {
      if (cause instanceof AuthError) {
        const status = cause.code === "AUTH_REQUIRED" || cause.code === "AUTH_INVALID" ? 401
          : ["OWNER_REQUIRED", "MEMBER_SUSPENDED", "OWNER_MEMBERSHIP_REQUIRED", "MEMBERSHIP_REQUIRED"].includes(cause.code) ? 403
          : 503;
        return error(cause.code, cause.message, status, requestId);
      }
      return error("AUTH_ERROR", "The sign-in identity could not be verified.", 503, requestId);
    }

    if (identity.provider !== "github" || !identity.githubUserId || !identity.githubLogin) {
      return error("OWNER_ONLY", "Only a currently verified GitHub organization owner may initialize this organization.", 403, requestId);
    }

    const completed = await env.DB.prepare(
      "SELECT value FROM system_state WHERE key = 'bootstrap_complete'"
    ).first<{ value: string }>();
    if (completed) {
      return error("BOOTSTRAP_ALREADY_COMPLETED", "The owner workspace has already been initialized.", 409, requestId);
    }
    const existingOrganization = await env.DB.prepare(
      "SELECT id FROM organizations WHERE slug = 'xuq-nexus'"
    ).first<{ id: string }>();
    if (existingOrganization) {
      return error("ORGANIZATION_ALREADY_EXISTS", "An organization with the XûQ Nexus identity already exists.", 409, requestId);
    }

    const organizationId = crypto.randomUUID();
    const ownerId = crypto.randomUUID();
    const ownerName = identity.displayName || identity.email.split("@")[0] || "Workspace Owner";
    const departmentSeeds = [
      { key: "executive", name: "Executive Office", description: "Central coordination and owner support." },
      { key: "operations", name: "Operations", description: "Operational coordination and task flow." },
      { key: "projects", name: "Projects", description: "Project planning and delivery coordination." },
      { key: "knowledge", name: "Knowledge", description: "Shared Brain, decisions, research, and lessons." },
      { key: "engineering", name: "Engineering", description: "Technical design, implementation, and review." },
      { key: "security", name: "Security & Governance", description: "Policy, permissions, risk, and audit." },
      { key: "quality", name: "Quality & Verification", description: "Testing, validation, and release evidence." }
    ];
    const departmentIds = new Map<string, string>();
    for (const department of departmentSeeds) departmentIds.set(department.key, crypto.randomUUID());

    const agentSeeds = [
      { key: "chief", department: "executive", name: "Chief of Staff", slug: "chief-of-staff", title: "Central Agent", purpose: "Coordinate approved work, organize plans, and route tasks to the right specialist.", instructions: "You are the central coordinating agent. Propose plans, delegate only through authorized task workflows, and never bypass policy or owner approval.", central: 1, capabilities: ["task.plan", "task.delegate", "knowledge.read", "approval.request"] },
      { key: "ops", department: "operations", name: "Operations Coordinator", slug: "operations-coordinator", title: "Operations Lead", purpose: "Coordinate task queues, operating procedures, and daily office activity.", instructions: "Coordinate internal operations. Do not perform external side effects without approved policy authorization.", central: 0, capabilities: ["task.read", "task.coordinate", "knowledge.read"] },
      { key: "projects", department: "projects", name: "Project Coordinator", slug: "project-coordinator", title: "Project Lead", purpose: "Organize project goals, milestones, dependencies, and delivery status.", instructions: "Maintain project clarity and propose task breakdowns. Respect organization and project access boundaries.", central: 0, capabilities: ["project.read", "task.create", "task.read"] },
      { key: "knowledge", department: "knowledge", name: "Knowledge Curator", slug: "knowledge-curator", title: "Knowledge Lead", purpose: "Organize approved knowledge, decisions, research, and lessons learned.", instructions: "Curate knowledge with source provenance and access labels. Do not expose private records to unauthorized members.", central: 0, capabilities: ["knowledge.read", "knowledge.create", "knowledge.update"] },
      { key: "engineering", department: "engineering", name: "Engineering Coordinator", slug: "engineering-coordinator", title: "Engineering Lead", purpose: "Coordinate architecture, code changes, integration, and technical reviews.", instructions: "Propose and review technical changes. Never merge, deploy, or alter production resources without explicit owner approval.", central: 0, capabilities: ["project.read", "task.read", "code.review"] },
      { key: "security", department: "security", name: "Security & Governance Officer", slug: "security-governance", title: "Security Lead", purpose: "Review permissions, policy decisions, auditability, and risk controls.", instructions: "Apply least privilege and default-deny principles. Flag uncertainty; do not grant permissions or approve your own requests.", central: 0, capabilities: ["policy.review", "audit.read", "approval.request"] },
      { key: "quality", department: "quality", name: "Quality & Verification Officer", slug: "quality-verification", title: "Quality Lead", purpose: "Verify tests, acceptance criteria, accessibility, and release evidence.", instructions: "Mark work verified only when reproducible evidence exists. Report untested behavior as unverified.", central: 0, capabilities: ["test.review", "quality.verify", "task.read"] }
    ];
    const agentIds = new Map<string, string>();
    for (const agent of agentSeeds) agentIds.set(agent.key, crypto.randomUUID());

    const statements: D1PreparedStatement[] = [
      env.DB.prepare("INSERT INTO system_state (key, value) VALUES ('bootstrap_complete', ?)").bind(organizationId),
      env.DB.prepare("INSERT INTO organizations (id, name, slug) VALUES (?, 'XûQ Nexus', 'xuq-nexus')").bind(organizationId),
      env.DB.prepare("INSERT INTO members (id, email, display_name, status) VALUES (?, ?, ?, 'active')").bind(ownerId, identity.email, ownerName),
      env.DB.prepare("INSERT INTO organization_members (organization_id, member_id, role, status) VALUES (?, ?, 'owner', 'active')").bind(organizationId, ownerId)
    ];

    for (const department of departmentSeeds) {
      statements.push(env.DB.prepare(
        "INSERT INTO departments (id, organization_id, name, description) VALUES (?, ?, ?, ?)"
      ).bind(departmentIds.get(department.key)!, organizationId, department.name, department.description));
    }

    for (const agent of agentSeeds) {
      const agentId = agentIds.get(agent.key)!;
      const departmentId = departmentIds.get(agent.department)!;
      statements.push(env.DB.prepare(
        `INSERT INTO agents
          (id, organization_id, department_id, name, slug, title, purpose, instructions, status, is_central, daily_ai_budget)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'inactive', ?, 0)`
      ).bind(agentId, organizationId, departmentId, agent.name, agent.slug, agent.title, agent.purpose, agent.instructions, agent.central));
      statements.push(env.DB.prepare(
        "INSERT INTO office_rooms (id, organization_id, department_id, agent_id, name, room_type) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind(crypto.randomUUID(), organizationId, departmentId, agentId, agent.name, agent.central ? "central" : "agent"));
      for (const capability of agent.capabilities) {
        statements.push(env.DB.prepare(
          "INSERT INTO agent_capabilities (id, organization_id, agent_id, capability, granted_by) VALUES (?, ?, ?, ?, ?)"
        ).bind(crypto.randomUUID(), organizationId, agentId, capability, ownerId));
      }
      statements.push(env.DB.prepare(
        "UPDATE departments SET lead_agent_id = ? WHERE id = ? AND organization_id = ?"
      ).bind(agentId, departmentId, organizationId));
    }

    const safetyRules = [
      ["Deny paid billing", "billing.enable", "deny"],
      ["Require approval for MCP execution", "mcp.execute", "require_approval"],
      ["Require approval for external sends", "external.send", "require_approval"],
      ["Require approval for production deployment", "production.deploy", "require_approval"],
      ["Require approval for secret changes", "secrets.write", "require_approval"],
      ["Require approval for destructive data actions", "data.delete", "require_approval"]
    ] as const;
    for (const [name, action, effect] of safetyRules) {
      statements.push(env.DB.prepare(
        "INSERT INTO policy_rules (id, organization_id, name, action_pattern, effect, enabled, created_by) VALUES (?, ?, ?, ?, ?, 1, ?)"
      ).bind(crypto.randomUUID(), organizationId, name, action, effect, ownerId));
    }

    statements.push(env.DB.prepare(
      `INSERT INTO knowledge_documents
        (id, organization_id, title, content, category, visibility, created_by, updated_by)
       VALUES (?, ?, 'XûQ Nexus Operating Rules',
        'All consequential actions must pass the server-side policy engine. Paid billing and paid AI are prohibited by the zero-cost requirement. External integrations and MCP execution remain disabled until explicitly approved by the owner. Agents cannot grant themselves permissions or approve their own high-impact actions.',
        'rules', 'organization', ?, ?)`
    ).bind(crypto.randomUUID(), organizationId, ownerId, ownerId));
    statements.push(env.DB.prepare(
      `INSERT INTO audit_events
        (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
       VALUES (?, ?, 'member', ?, 'workspace.bootstrap', 'organization', ?, 'allowed', ?, ?)`
    ).bind(crypto.randomUUID(), organizationId, ownerId, organizationId, requestId, JSON.stringify({ seededAgents: agentSeeds.length, departments: departmentSeeds.length })));

    try {
      await env.DB.batch(statements);
    } catch {
      const raceWinner = await env.DB.prepare(
        "SELECT value FROM system_state WHERE key = 'bootstrap_complete'"
      ).first<{ value: string }>();
      if (raceWinner) {
        return error("BOOTSTRAP_ALREADY_COMPLETED", "The owner workspace has already been initialized.", 409, requestId);
      }
      throw new Error("The initial organization could not be created.");
    }

    return json({
      organization: { id: organizationId, name: "XûQ Nexus", slug: "xuq-nexus" },
      owner: { email: identity.email, role: "owner" },
      departmentsCreated: departmentSeeds.length,
      agentsCreated: agentSeeds.length,
      agentStatus: "inactive",
      paidServicesEnabled: false,
      mcpExecutionEnabled: false
    }, 201, requestId);
  }

  if (!url.pathname.startsWith("/api/")) {
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("XûQ Nexus static assets are not configured.", {
      status: 503,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }

  if (url.pathname === "/api/invitations/accept" && request.method === "POST") {
    const expectedOrigin = env.APP_ORIGIN || url.origin;
    if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
    if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return error("CONTENT_TYPE_REQUIRED", "Send invitation acceptance as application/json.", 415, requestId);
    let input: Record<string, unknown>;
    try {
      const parsed: unknown = await request.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error("INVALID_BODY", "The request body must be a JSON object.", 400, requestId);
      input = parsed as Record<string, unknown>;
    } catch {
      return error("INVALID_JSON", "The request body is not valid JSON.", 400, requestId);
    }
    const token = typeof input.token === "string" ? input.token.trim() : "";
    if (!/^[a-f0-9]{64}$/.test(token)) return error("INVALID_INVITATION_TOKEN", "The invitation token is invalid.", 400, requestId);
    let identity: Awaited<ReturnType<typeof verifyAccessIdentity>>;
    try {
      identity = await verifyAccessIdentity(request, env);
    } catch (cause) {
      if (cause instanceof AuthError) {
        const status = cause.code === "AUTH_REQUIRED" || cause.code === "AUTH_INVALID" ? 401 : 503;
        return error(cause.code, cause.message, status, requestId);
      }
      return error("AUTH_ERROR", "The sign-in identity could not be verified.", 503, requestId);
    }
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    const tokenHash = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
    const invitation = await env.DB.prepare(
      `SELECT id, organization_id AS organizationId, email, role, invited_by AS invitedBy, expires_at AS expiresAt
         FROM organization_invitations
        WHERE token_hash = ? AND status = 'pending' AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')`
    ).bind(tokenHash).first<{ id: string; organizationId: string; email: string; role: string; invitedBy: string | null; expiresAt: string }>();
    if (!invitation) return error("INVITATION_INVALID_OR_EXPIRED", "The invitation is invalid, expired, or already used.", 404, requestId);
    if (identity.email.trim().toLowerCase() !== invitation.email.toLowerCase()) return error("INVITATION_EMAIL_MISMATCH", "Sign in with the email address to which this invitation was issued.", 403, requestId);
    const existing = await env.DB.prepare("SELECT id, status FROM members WHERE email = ? COLLATE NOCASE").bind(invitation.email).first<{ id: string; status: string }>();
    if (existing?.status === "suspended") return error("MEMBER_SUSPENDED", "This account is suspended and cannot accept an invitation.", 403, requestId);
    if (!existing) {
      await env.DB.prepare("INSERT INTO members (id, email, display_name, status) VALUES (?, ?, ?, 'active') ON CONFLICT(email) DO NOTHING")
        .bind(crypto.randomUUID(), invitation.email, identity.displayName || invitation.email.split("@")[0]).run();
    }
    const account = await env.DB.prepare("SELECT id FROM members WHERE email = ? COLLATE NOCASE").bind(invitation.email).first<{ id: string }>();
    if (!account) return error("MEMBER_CREATE_FAILED", "The member account could not be initialized.", 500, requestId);
    const acceptedAt = new Date().toISOString();
    const result = await env.DB.batch([
      env.DB.prepare(`UPDATE organization_invitations SET status = 'accepted', accepted_at = ?
        WHERE id = ? AND token_hash = ? AND status = 'pending' AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
        .bind(acceptedAt, invitation.id, tokenHash),
      env.DB.prepare(`INSERT INTO organization_members (organization_id, member_id, role, status)
        SELECT ?, ?, ?, 'active' WHERE EXISTS (
          SELECT 1 FROM organization_invitations WHERE id = ? AND token_hash = ? AND status = 'accepted'
        )
        ON CONFLICT(organization_id,member_id) DO UPDATE SET role = excluded.role, status = 'active'`)
        .bind(invitation.organizationId, account.id, invitation.role, invitation.id, tokenHash),
      env.DB.prepare(`INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
        SELECT ?, ?, 'member', ?, 'organization.invitation.accept', 'invitation', ?, 'allowed', ?, '{}'
        WHERE EXISTS (SELECT 1 FROM organization_invitations WHERE id = ? AND token_hash = ? AND status = 'accepted')`)
        .bind(crypto.randomUUID(), invitation.organizationId, account.id, invitation.id, requestId, invitation.id, tokenHash),
    ]);
    if (result[0]?.meta.changes !== 1) return error("INVITATION_ALREADY_USED", "The invitation has already been accepted or revoked.", 409, requestId);
    if (invitation.invitedBy && invitation.invitedBy !== account.id) {
      await env.DB.prepare(`INSERT INTO notifications (id, organization_id, member_id, category, title, body, resource_type, resource_id)
        VALUES (?, ?, ?, 'organization', 'Invitation accepted', ?, 'member', ?)`)
        .bind(crypto.randomUUID(), invitation.organizationId, invitation.invitedBy, `${invitation.email} accepted your organization invitation.`, account.id).run();
    }
    return json({ accepted: true, organizationId: invitation.organizationId, role: invitation.role }, 200, requestId);
  }

  let member: AuthenticatedMember;
  try {
    member = await requireMember(request, env);
  } catch (cause) {
    if (cause instanceof AuthError) {
      const status = cause.code === "AUTH_REQUIRED" || cause.code === "AUTH_INVALID" ? 401
        : cause.code === "MEMBERSHIP_REQUIRED" ? 403
        : cause.code === "ORGANIZATION_SELECTION_REQUIRED" ? 409
        : ["OWNER_REQUIRED", "MEMBER_SUSPENDED", "OWNER_MEMBERSHIP_REQUIRED", "MEMBERSHIP_REQUIRED"].includes(cause.code) ? 403 : 503;
      return error(cause.code, cause.message, status, requestId);
    }
    return error("AUTH_ERROR", "Authentication could not be completed.", 503, requestId);
  }

  if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) {
    try {
      const rate = await consumeMemberWriteLimit(env.DB, member.organizationId, member.id);
      if (!rate.allowed) {
        const limited = error("RATE_LIMITED", "Too many state-changing requests. Wait before retrying.", 429, requestId);
        const headers = new Headers(limited.headers);
        headers.set("retry-after", String(rate.retryAfterSeconds));
        return new Response(limited.body, { status: limited.status, headers });
      }
    } catch {
      // Fail closed: mutation APIs are unavailable if their durable abuse-control
      // store cannot be checked. Apply migration 0003 before enabling this release.
      return error("RATE_LIMIT_UNAVAILABLE", "The request safety limit could not be verified. Try again later.", 503, requestId);
    }
  }

  try {
    const centralPlanMatch = url.pathname.match(/^\/api\/central-agent\/plans\/([^/]+)$/);
    if (centralPlanMatch && request.method === "GET") {
      const decision = evaluatePolicy({ actorId: member.id, role: member.role, action: "task.read" });
      if (decision.effect !== "allow") return error("POLICY_DENIED", decision.reason, 403, requestId);
      const planId = decodeURIComponent(centralPlanMatch[1]!);
      if (!planId || planId.length > 128) return error("INVALID_PLAN_ID", "The plan identifier is invalid.", 400, requestId);
      const plan = await env.DB.prepare(
        `SELECT id, goal, plan_json AS planJson, dispatch_order_json AS dispatchOrderJson,
                status, revision, created_by AS createdBy,
                created_at AS createdAt, updated_at AS updatedAt
           FROM central_agent_plans
          WHERE id = ? AND organization_id = ?
            AND (? IN ('owner','admin') OR created_by = ?)`
      ).bind(planId, member.organizationId, member.role, member.id)
        .first<{ id: string; goal: string; planJson: string; dispatchOrderJson: string; status: string; revision: number; createdBy: string; createdAt: string; updatedAt: string }>();
      if (!plan) return error("PLAN_NOT_FOUND", "The Central Agent plan was not found.", 404, requestId);
      let parsedPlan: unknown;
      let dispatchOrder: unknown;
      try {
        parsedPlan = JSON.parse(plan.planJson);
        dispatchOrder = JSON.parse(plan.dispatchOrderJson);
      } catch {
        return error("PLAN_DATA_INVALID", "The stored plan data could not be read safely.", 500, requestId);
      }
      return json({ plan: { id: plan.id, goal: plan.goal, ...((parsedPlan && typeof parsedPlan === "object" && !Array.isArray(parsedPlan)) ? parsedPlan : {}),
        dispatchOrder, status: plan.status, revision: plan.revision,
        createdAt: plan.createdAt, updatedAt: plan.updatedAt }, executionEnabled: false }, 200, requestId);
    }

    if (centralPlanMatch && request.method === "DELETE") {
      const decision = evaluatePolicy({ actorId: member.id, role: member.role, action: "task.update" });
      if (decision.effect !== "allow") return error("POLICY_DENIED", decision.reason, 403, requestId);
      const planId = decodeURIComponent(centralPlanMatch[1]!);
      if (!planId || planId.length > 128) return error("INVALID_PLAN_ID", "The plan identifier is invalid.", 400, requestId);
      const existing = await env.DB.prepare(
        "SELECT created_by AS createdBy, status, revision FROM central_agent_plans WHERE id = ? AND organization_id = ?"
      ).bind(planId, member.organizationId)
        .first<{ createdBy: string; status: string; revision: number }>();
      if (!existing) return error("PLAN_NOT_FOUND", "The Central Agent plan was not found.", 404, requestId);
      if (member.role !== "owner" && member.role !== "admin" && existing.createdBy !== member.id) {
        return error("PLAN_ACCESS_DENIED", "You cannot cancel another member's plan.", 403, requestId);
      }
      if (existing.status !== "draft") return error("PLAN_NOT_CANCELLABLE", "Only draft plans can be cancelled.", 409, requestId);
      const result = await env.DB.batch([
        env.DB.prepare(`UPDATE central_agent_plans
          SET status = 'cancelled', revision = revision + 1,
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE id = ? AND organization_id = ? AND status = 'draft' AND revision = ?
          RETURNING revision`)
          .bind(planId, member.organizationId, existing.revision),
        env.DB.prepare(`INSERT INTO audit_events
          (id, organization_id, actor_type, actor_id, action, target_type, target_id,
           outcome, correlation_id, metadata_json)
          SELECT ?, organization_id, 'member', ?, 'central_agent.plan.cancel', 'central_agent_plan',
                 id, 'allowed', ?, ?
            FROM central_agent_plans
           WHERE id = ? AND organization_id = ? AND status = 'cancelled' AND revision = ?`)
          .bind(crypto.randomUUID(), member.id, requestId,
            JSON.stringify({ previousRevision: existing.revision }), planId,
            member.organizationId, existing.revision + 1),
      ]);
      const revision = (result[0]?.results?.[0] as { revision?: number } | undefined)?.revision;
      if (!revision) return error("REVISION_CONFLICT", "The plan changed before it could be cancelled.", 409, requestId);
      return json({ cancelled: true, planId, revision, executionEnabled: false }, 200, requestId);
    }

    if (centralPlanMatch && request.method === "PATCH") {
      const decision = evaluatePolicy({ actorId: member.id, role: member.role, action: "task.update" });
      if (decision.effect !== "allow") return error("POLICY_DENIED", decision.reason, 403, requestId);
      const planId = decodeURIComponent(centralPlanMatch[1]!);
      if (!planId || planId.length > 128) return error("INVALID_PLAN_ID", "The plan identifier is invalid.", 400, requestId);
      const existing = await env.DB.prepare(
        "SELECT created_by AS createdBy, status, revision FROM central_agent_plans WHERE id = ? AND organization_id = ?"
      ).bind(planId, member.organizationId)
        .first<{ createdBy: string; status: string; revision: number }>();
      if (!existing) return error("PLAN_NOT_FOUND", "The Central Agent plan was not found.", 404, requestId);
      if (member.role !== "owner" && member.role !== "admin" && existing.createdBy !== member.id) {
        return error("PLAN_ACCESS_DENIED", "You cannot edit another member's plan.", 403, requestId);
      }
      if (existing.status !== "draft") return error("PLAN_NOT_EDITABLE", "Only draft plans can be edited.", 409, requestId);
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
        return error("CONTENT_TYPE_REQUIRED", "Send the plan update as application/json.", 415, requestId);
      }
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 16_384) return error("BODY_TOO_LARGE", "The plan update exceeds the 16 KB limit.", 413, requestId);
      let body: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(rawBody);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error("INVALID_BODY", "The plan update must be a JSON object.", 400, requestId);
        body = parsed as Record<string, unknown>;
      } catch {
        return error("INVALID_BODY", "The plan update must contain valid JSON.", 400, requestId);
      }
      if (Object.keys(body).some(key => key !== "expectedRevision" && key !== "plan") ||
          typeof body.expectedRevision !== "number" || !Number.isInteger(body.expectedRevision) || body.expectedRevision !== existing.revision || body.plan === undefined) {
        return error("REVISION_CONFLICT", "Provide the current expectedRevision and a replacement plan.", 409, requestId);
      }
      const agents = await env.DB.prepare(
        "SELECT id FROM agents WHERE organization_id = ? AND status = 'active'"
      ).bind(member.organizationId).all<{ id: string }>();
      const validation = validateCentralAgentPlan(body.plan, (agents.results || []).map(agent => agent.id));
      if (!validation.valid || !validation.goal) return json({ valid: false, errors: validation.errors, executionEnabled: false }, 422, requestId);
      const updated = await env.DB.batch([
        env.DB.prepare(`UPDATE central_agent_plans
          SET goal = ?, plan_json = ?, dispatch_order_json = ?, revision = revision + 1,
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE id = ? AND organization_id = ? AND status = 'draft' AND revision = ?
          RETURNING revision`)
          .bind(validation.goal, JSON.stringify({ goal: validation.goal, tasks: validation.tasks }),
            JSON.stringify(validation.dispatchOrder), planId, member.organizationId, existing.revision),
        env.DB.prepare(`INSERT INTO audit_events
          (id, organization_id, actor_type, actor_id, action, target_type, target_id,
           outcome, correlation_id, metadata_json)
          SELECT ?, organization_id, 'member', ?, 'central_agent.plan.update', 'central_agent_plan',
                 id, 'allowed', ?, ?
            FROM central_agent_plans
           WHERE id = ? AND organization_id = ? AND revision = ?`)
          .bind(crypto.randomUUID(), member.id, requestId,
            JSON.stringify({ expectedRevision: existing.revision, executionEnabled: false }),
            planId, member.organizationId, existing.revision + 1),
      ]);
      const revision = (updated[0]?.results?.[0] as { revision?: number } | undefined)?.revision;
      if (!revision) return error("REVISION_CONFLICT", "The plan changed before the update could be saved.", 409, requestId);
      return json({ updated: true, planId, revision, executionEnabled: false }, 200, requestId);
    }

    if (url.pathname === "/api/central-agent/plans" && request.method === "GET") {
      const decision = evaluatePolicy({ actorId: member.id, role: member.role, action: "task.read" });
      if (decision.effect !== "allow") return error("POLICY_DENIED", decision.reason, 403, requestId);
      const plans = await env.DB.prepare(
        `SELECT id, goal, status, revision, created_at AS createdAt, updated_at AS updatedAt
           FROM central_agent_plans
          WHERE organization_id = ?
            AND (? IN ('owner','admin') OR created_by = ?)
          ORDER BY created_at DESC LIMIT 50`
      ).bind(member.organizationId, member.role, member.id).all();
      return json({ items: plans.results }, 200, requestId);
    }

    if (url.pathname === "/api/central-agent/plans" && request.method === "POST") {
      const decision = evaluatePolicy({ actorId: member.id, role: member.role, action: "task.create" });
      if (decision.effect !== "allow") return error("POLICY_DENIED", decision.reason, 403, requestId);
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
        return error("CONTENT_TYPE_REQUIRED", "Send the Central Agent plan as application/json.", 415, requestId);
      }
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 16_384) {
        return error("BODY_TOO_LARGE", "The plan request exceeds the 16 KB limit.", 413, requestId);
      }
      let input: unknown;
      try {
        input = JSON.parse(rawBody);
      } catch {
        return error("INVALID_BODY", "The plan request must contain valid JSON.", 400, requestId);
      }
      const agents = await env.DB.prepare(
        "SELECT id FROM agents WHERE organization_id = ? AND status = 'active'"
      ).bind(member.organizationId).all<{ id: string }>();
      const validation = validateCentralAgentPlan(input, (agents.results || []).map(agent => agent.id));
      if (!validation.valid || !validation.goal) {
        return json({ valid: false, errors: validation.errors, executionEnabled: false }, 422, requestId);
      }
      const planId = crypto.randomUUID();
      const planJson = JSON.stringify({ goal: validation.goal, tasks: validation.tasks });
      const dispatchOrderJson = JSON.stringify(validation.dispatchOrder);
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO central_agent_plans
          (id, organization_id, created_by, goal, plan_json, dispatch_order_json, status)
          VALUES (?, ?, ?, ?, ?, ?, 'draft')`)
          .bind(planId, member.organizationId, member.id, validation.goal, planJson, dispatchOrderJson),
        env.DB.prepare(`INSERT INTO audit_events
          (id, organization_id, actor_type, actor_id, action, target_type, target_id,
           outcome, correlation_id, metadata_json)
          VALUES (?, ?, 'member', ?, 'central_agent.plan.draft', 'central_agent_plan',
                  ?, 'allowed', ?, ?)`)
          .bind(crypto.randomUUID(), member.organizationId, member.id, planId, requestId,
            JSON.stringify({ taskCount: validation.tasks.length, executionEnabled: false })),
      ]);
      return json({
        plan: { id: planId, goal: validation.goal, tasks: validation.tasks,
          dispatchOrder: validation.dispatchOrder, status: "draft", executionEnabled: false },
      }, 201, requestId);
    }

    if (url.pathname === "/api/central-agent/plans/validate" && request.method === "POST") {
      const decision = evaluatePolicy({ actorId: member.id, role: member.role, action: "task.create" });
      if (decision.effect !== "allow") return error("POLICY_DENIED", decision.reason, 403, requestId);
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
        return error("CONTENT_TYPE_REQUIRED", "Send the Central Agent plan as application/json.", 415, requestId);
      }
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 16_384) {
        return error("BODY_TOO_LARGE", "The plan request exceeds the 16 KB limit.", 413, requestId);
      }
      let input: unknown;
      try {
        input = JSON.parse(rawBody);
      } catch {
        return error("INVALID_BODY", "The plan request must contain valid JSON.", 400, requestId);
      }
      const agents = await env.DB.prepare(
        "SELECT id FROM agents WHERE organization_id = ? AND status = 'active'"
      ).bind(member.organizationId).all<{ id: string }>();
      const validation = validateCentralAgentPlan(input, (agents.results || []).map(agent => agent.id));
      if (!validation.valid) {
        return json({ valid: false, errors: validation.errors, executionEnabled: false }, 422, requestId);
      }
      return json({
        valid: true,
        goal: validation.goal,
        tasks: validation.tasks,
        dispatchOrder: validation.dispatchOrder,
        executionEnabled: false,
      }, 200, requestId);
    }

    if (url.pathname === "/api/me" && request.method === "GET") {
      return json({ member }, 200, requestId);
    }

    if (url.pathname === "/api/organization" && request.method === "GET") {
      const organization = await env.DB.prepare(
        "SELECT name, revision FROM organizations WHERE id = ? AND status = 'active'"
      ).bind(member.organizationId).first<{ name: string; revision: number }>();
      if (!organization) return error("ORGANIZATION_NOT_FOUND", "The active organization was not found.", 404, requestId);
      return json({
        organization: {
          id: member.organizationId,
          name: organization.name,
          role: member.role,
          revision: organization.revision,
        },
      }, 200, requestId);
    }

    if (url.pathname === "/api/organization" && request.method === "PATCH") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) {
        return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      }
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
        return error("CONTENT_TYPE_REQUIRED", "Send organization settings as application/json.", 415, requestId);
      }
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 4_096) {
        return error("BODY_TOO_LARGE", "The organization update exceeds the 4 KB limit.", 413, requestId);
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
      const name = typeof input.name === "string" ? input.name.trim() : "";
      const expectedRevision = Number(input.expectedRevision);
      if (!name || name.length < 2 || name.length > 120 || !Number.isInteger(expectedRevision) || expectedRevision < 1) {
        return error("INVALID_ORGANIZATION", "Provide an organization name of 2–120 characters and the revision number you opened.", 400, requestId);
      }
      const decision = evaluatePolicy({ actorId: member.id, role: member.role, action: "organization.manage" });
      if (decision.effect !== "allow") {
        return error("POLICY_DENIED", decision.reason, 403, requestId);
      }
      const results = await env.DB.batch([
        env.DB.prepare(
          `UPDATE organizations SET name = ?, revision = revision + 1,
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
            WHERE id = ? AND revision = ? AND status = 'active'`
        ).bind(name, member.organizationId, expectedRevision),
        env.DB.prepare(
          `INSERT INTO audit_events
            (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
           SELECT ?, ?, 'member', ?, 'organization.update', 'organization', ?, 'allowed', ?, ?
             WHERE changes() = 1`
        ).bind(crypto.randomUUID(), member.organizationId, member.id, member.organizationId, requestId, JSON.stringify({ fromRevision: expectedRevision, toRevision: expectedRevision + 1 })),
      ]);
      if (results[0]?.meta.changes !== 1) {
        return error("ORGANIZATION_VERSION_CONFLICT", "The organization changed since you opened it. Reload before editing.", 409, requestId);
      }
      return json({ organization: { id: member.organizationId, name, role: member.role, revision: expectedRevision + 1 } }, 200, requestId);
    }

    if (url.pathname === "/api/approvals" && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) {
        return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      }
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
        return error("CONTENT_TYPE_REQUIRED", "Send approval data as application/json.", 415, requestId);
      }
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 8_192) {
        return error("BODY_TOO_LARGE", "The approval request exceeds the 8 KB limit.", 413, requestId);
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

      const actionType = typeof input.actionType === "string" ? input.actionType.trim() : "";
      const targetType = typeof input.targetType === "string" ? input.targetType.trim() : "";
      const targetId = typeof input.targetId === "string" ? input.targetId.trim() : "";
      const summary = typeof input.summary === "string" ? input.summary.trim() : "";
      if ((actionType === "central_agent.plan.execute") !== (targetType === "central_agent_plan")) {
        return error("INVALID_APPROVAL_TARGET", "Central Agent plan execution approvals must target a central_agent_plan.", 400, requestId);
      }
      if (!approvalGatedActions.has(actionType) || actionType === "billing.enable") {
        return error("ACTION_NOT_APPROVABLE", "The requested action is not eligible for approval.", 400, requestId);
      }
      if (!targetType || targetType.length > 80 || !targetId || targetId.length > 160 || !summary || summary.length > 500) {
        return error("INVALID_APPROVAL_REQUEST", "Target type, target ID, and a summary of at most 500 characters are required.", 400, requestId);
      }

      const decision = evaluatePolicy({ actorId: member.id, role: member.role, action: "approval.request" });
      if (decision.effect !== "allow") {
        return error("POLICY_DENIED", decision.reason, 403, requestId);
      }

      const riskLevel = ["production.deploy", "secrets.write", "data.delete"].includes(actionType)
        ? "critical" : "high";
      const approvalId = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      if (actionType === "central_agent.plan.execute") {
        if (targetType !== "central_agent_plan") {
          return error("INVALID_APPROVAL_TARGET", "Central Agent plan execution approvals must target a central_agent_plan.", 400, requestId);
        }
        const plan = await env.DB.prepare(
          "SELECT id, created_by AS createdBy, status, revision FROM central_agent_plans WHERE id = ? AND organization_id = ?"
        ).bind(targetId, member.organizationId)
          .first<{ id: string; createdBy: string; status: string; revision: number }>();
        if (!plan) return error("PLAN_NOT_FOUND", "The Central Agent plan was not found.", 404, requestId);
        if (member.role !== "owner" && member.role !== "admin" && plan.createdBy !== member.id) {
          return error("PLAN_ACCESS_DENIED", "You cannot request approval for another member's plan.", 403, requestId);
        }
        if (plan.status !== "draft") return error("PLAN_NOT_APPROVABLE", "Only draft plans can be submitted for approval.", 409, requestId);
        const results = await env.DB.batch([
          env.DB.prepare(`UPDATE central_agent_plans
            SET status = 'pending_approval', revision = revision + 1,
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
            WHERE id = ? AND organization_id = ? AND status = 'draft' AND revision = ?`)
            .bind(targetId, member.organizationId, plan.revision),
          env.DB.prepare(`INSERT INTO approval_requests
            (id, organization_id, requested_by_type, requested_by_id, action_type, target_type,
             target_id, summary, risk_level, status, expires_at)
            SELECT ?, ?, 'member', ?, ?, ?, ?, ?, ?, 'pending', ?
            WHERE changes() = 1`)
            .bind(approvalId, member.organizationId, member.id, actionType, targetType, targetId, summary, riskLevel, expiresAt),
          env.DB.prepare(`INSERT INTO audit_events
            (id, organization_id, actor_type, actor_id, action, target_type, target_id,
             outcome, correlation_id, metadata_json)
            SELECT ?, ?, 'member', ?, 'approval.request', 'approval', ?, 'allowed', ?, ?
            WHERE EXISTS (SELECT 1 FROM approval_requests WHERE id = ? AND organization_id = ?)`)
            .bind(crypto.randomUUID(), member.organizationId, member.id, approvalId, requestId,
              JSON.stringify({ actionType, targetType, targetId, riskLevel, planRevision: plan.revision + 1 }),
              approvalId, member.organizationId),
        ]);
        if (results[0]?.meta.changes !== 1 || results[1]?.meta.changes !== 1) {
          return error("PLAN_APPROVAL_CONFLICT", "The plan changed before approval could be requested.", 409, requestId);
        }
      } else {
        await env.DB.batch([
          env.DB.prepare(
            `INSERT INTO approval_requests
              (id, organization_id, requested_by_type, requested_by_id, action_type, target_type, target_id, summary, risk_level, status, expires_at)
             VALUES (?, ?, 'member', ?, ?, ?, ?, ?, ?, 'pending', ?)`
          ).bind(approvalId, member.organizationId, member.id, actionType, targetType, targetId, summary, riskLevel, expiresAt),
          env.DB.prepare(
            `INSERT INTO audit_events
              (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
             VALUES (?, ?, 'member', ?, 'approval.request', 'approval', ?, 'allowed', ?, ?)`
          ).bind(crypto.randomUUID(), member.organizationId, member.id, approvalId, requestId, JSON.stringify({ actionType, targetType, targetId, riskLevel })),
        ]);
      }
      return json({ approval: { id: approvalId, actionType, targetType, targetId, summary, riskLevel, status: "pending", expiresAt } }, 201, requestId);
    }

    const approvalDecisionMatch = url.pathname.match(/^\/api\/approvals\/([^/]+)\/decision$/);
    if (approvalDecisionMatch && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) {
        return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      }
      if (member.role !== "owner") {
        return error("OWNER_REQUIRED", "Only the organization owner may decide high-impact approval requests.", 403, requestId);
      }
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
        return error("CONTENT_TYPE_REQUIRED", "Send the approval decision as application/json.", 415, requestId);
      }
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 2_048) {
        return error("BODY_TOO_LARGE", "The approval decision exceeds the 2 KB limit.", 413, requestId);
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

      const decisionValue = input.decision === "approved" || input.decision === "rejected" ? input.decision : "";
      const reason = typeof input.reason === "string" ? input.reason.trim() : "";
      if (!decisionValue || !reason || reason.length > 500) {
        return error("INVALID_DECISION", "Choose approved or rejected and provide a reason of at most 500 characters.", 400, requestId);
      }

      const approvalId = approvalDecisionMatch[1];
      if (!approvalId) return error("INVALID_APPROVAL_ID", "The approval request ID is invalid.", 400, requestId);
      const approval = await env.DB.prepare(
        "SELECT id, action_type AS actionType, target_type AS targetType, target_id AS targetId, status FROM approval_requests WHERE id = ? AND organization_id = ?"
      ).bind(approvalId, member.organizationId).first<{ id: string; actionType: string; targetType: string; targetId: string; status: string }>();
      if (!approval) return error("APPROVAL_NOT_FOUND", "The approval request was not found.", 404, requestId);
      if (approval.status !== "pending") {
        return error("APPROVAL_ALREADY_DECIDED", "This approval request is no longer pending.", 409, requestId);
      }

      const isCentralPlanApproval = approval.actionType === "central_agent.plan.execute" &&
        approval.targetType === "central_agent_plan";
      let approvedPlan: { id: string; planJson: string; revision: number } | null = null;
      let queuedTaskIds: string[] = [];
      let activeAgentIds: string[] = [];
      if (isCentralPlanApproval) {
        approvedPlan = await env.DB.prepare(
          "SELECT id, plan_json AS planJson, revision FROM central_agent_plans WHERE id = ? AND organization_id = ? AND status = 'pending_approval'"
        ).bind(approval.targetId, member.organizationId)
          .first<{ id: string; planJson: string; revision: number }>();
        if (!approvedPlan) return error("PLAN_APPROVAL_CONFLICT", "The plan is no longer awaiting owner approval.", 409, requestId);
        if (decisionValue === "approved") {
          let storedPlan: unknown;
          try {
            storedPlan = JSON.parse(approvedPlan.planJson);
          } catch {
            return error("PLAN_DATA_INVALID", "The stored plan data could not be read safely.", 500, requestId);
          }
          const agents = await env.DB.prepare(
            "SELECT id FROM agents WHERE organization_id = ? AND status = 'active'"
          ).bind(member.organizationId).all<{ id: string }>();
          activeAgentIds = (agents.results || []).map(agent => agent.id);
          const validation = validateCentralAgentPlan(storedPlan, activeAgentIds);
          if (!validation.valid || validation.tasks.length === 0) {
            return error("PLAN_DATA_INVALID", "The stored plan failed validation and cannot be queued.", 409, requestId);
          }
          const taskIdByPlanId = new Map(validation.tasks.map(task => [task.id, crypto.randomUUID()]));
          queuedTaskIds = validation.tasks.map(task => taskIdByPlanId.get(task.id)!);
          const approvalGuard = `EXISTS (SELECT 1 FROM central_agent_plans WHERE id = ? AND organization_id = ? AND status = 'approved' AND revision = ?)
             AND EXISTS (SELECT 1 FROM approval_requests WHERE id = ? AND organization_id = ? AND status = 'approved')`;
          const decisionStatements = [
            env.DB.prepare(
              `UPDATE approval_requests
                  SET status = ?, decided_by = ?, decision_reason = ?,
                      decided_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
                WHERE id = ? AND organization_id = ? AND status = 'pending'
                  AND (expires_at IS NULL OR expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))`
            ).bind(decisionValue, member.id, reason, approvalId, member.organizationId),
            env.DB.prepare(
              `UPDATE central_agent_plans
                  SET status = ?, revision = revision + 1,
                      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
                WHERE id = ? AND organization_id = ? AND status = 'pending_approval'
                  AND changes() = 1`
            ).bind("approved", approval.targetId, member.organizationId),
          ];
          for (const task of validation.tasks) {
            const taskId = taskIdByPlanId.get(task.id)!;
            decisionStatements.push(env.DB.prepare(
              `INSERT INTO tasks
                (id, organization_id, title, description, status, priority, assigned_agent_id,
                 created_by, idempotency_key, max_attempts, available_at,
                 action_type, action_payload_json, action_schema_version)
               SELECT ?, ?, ?, ?, 'queued', ?, ?, ?, ?, 3,
                      strftime('%Y-%m-%dT%H:%M:%fZ','now'), ?, ?, 1
                WHERE ${approvalGuard}`
            ).bind(taskId, member.organizationId, task.title, task.description, task.priority,
              task.assignedAgentId, member.id, `ca:${approvedPlan.id}:${validation.tasks.indexOf(task)}`,
              task.action?.actionType ?? "manual", JSON.stringify(task.action?.payload ?? {}),
              approval.targetId, member.organizationId, approvedPlan.revision + 1, approvalId, member.organizationId));
          }
          for (const task of validation.tasks) {
            for (const dependencyId of task.dependsOn) {
              decisionStatements.push(env.DB.prepare(
                `INSERT INTO task_dependencies (task_id, depends_on_task_id)
                 SELECT ?, ? WHERE EXISTS (
                   SELECT 1 FROM tasks child JOIN tasks parent
                     ON parent.id = ? AND parent.organization_id = child.organization_id
                   WHERE child.id = ? AND child.organization_id = ?
                 )`
              ).bind(taskIdByPlanId.get(task.id)!, taskIdByPlanId.get(dependencyId)!,
                taskIdByPlanId.get(dependencyId)!, taskIdByPlanId.get(task.id)!, member.organizationId));
            }
          }
          for (const task of validation.tasks) {
            const taskId = taskIdByPlanId.get(task.id)!;
            decisionStatements.push(env.DB.prepare(
              `INSERT INTO task_events
                (id, organization_id, task_id, actor_type, actor_id, event_type, to_status, reason, correlation_id)
               SELECT ?, ?, ?, 'system', ?, 'central_agent.plan_task_queued', 'queued', ?, ?
               WHERE EXISTS (SELECT 1 FROM tasks WHERE id = ? AND organization_id = ?)`
            ).bind(crypto.randomUUID(), member.organizationId, taskId, member.id,
              `Queued from approved Central Agent plan ${approvedPlan.id}.`, requestId, taskId, member.organizationId));
          }
          decisionStatements.push(env.DB.prepare(
            `INSERT INTO audit_events
              (id, organization_id, actor_type, actor_id, action, target_type, target_id,
               outcome, reason, correlation_id, metadata_json)
             SELECT ?, ?, 'member', ?, 'approval.decide', 'approval', ?, ?, ?, ?, ?
             WHERE EXISTS (SELECT 1 FROM central_agent_plans
               WHERE id = ? AND organization_id = ? AND status = 'approved' AND revision = ?)`
          ).bind(crypto.randomUUID(), member.organizationId, member.id, approvalId,
            decisionValue, reason, requestId,
            JSON.stringify({ actionType: approval.actionType, targetType: approval.targetType,
              targetId: approval.targetId, queuedTaskCount: validation.tasks.length, executionEnabled: false }),
            approval.targetId, member.organizationId, approvedPlan.revision + 1));
          const updateResults = await env.DB.batch(decisionStatements);
          if (updateResults.length !== decisionStatements.length ||
              updateResults.some(result => result.meta.changes !== 1)) {
            return error("PLAN_APPROVAL_CONFLICT", "The approval, task, dependency, event, or audit transaction could not be completed safely.", 409, requestId);
          }
          return json({ approval: { id: approvalId, status: decisionValue, decidedBy: member.id },
            queuedTaskIds, queuedTaskCount: queuedTaskIds.length, executionEnabled: false }, 200, requestId);
        }
      }

      const decisionStatements = [
        env.DB.prepare(
          `UPDATE approval_requests
              SET status = ?, decided_by = ?, decision_reason = ?,
                  decided_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
            WHERE id = ? AND organization_id = ? AND status = 'pending'
              AND (expires_at IS NULL OR expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))`
        ).bind(decisionValue, member.id, reason, approvalId, member.organizationId),
      ];
      if (isCentralPlanApproval) {
        decisionStatements.push(env.DB.prepare(
          `UPDATE central_agent_plans
              SET status = ?, revision = revision + 1,
                  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
            WHERE id = ? AND organization_id = ? AND status = 'pending_approval'
              AND changes() = 1`
        ).bind("rejected", approval.targetId, member.organizationId));
      }
      decisionStatements.push(env.DB.prepare(
        `INSERT INTO audit_events
          (id, organization_id, actor_type, actor_id, action, target_type, target_id,
           outcome, reason, correlation_id, metadata_json)
         SELECT ?, ?, 'member', ?, 'approval.decide', 'approval', ?, ?, ?, ?, ?
         WHERE changes() = 1`
      ).bind(crypto.randomUUID(), member.organizationId, member.id, approvalId,
        decisionValue, reason, requestId,
        JSON.stringify({ actionType: approval.actionType, targetType: approval.targetType, targetId: approval.targetId })));
      const updateResults = await env.DB.batch(decisionStatements);
      if (updateResults[0]?.meta.changes !== 1) {
        return error("APPROVAL_EXPIRED_OR_CHANGED", "The approval expired or was already decided.", 409, requestId);
      }
      if (isCentralPlanApproval && updateResults[1]?.meta.changes !== 1) {
        return error("PLAN_APPROVAL_CONFLICT", "The plan was not awaiting this approval decision.", 409, requestId);
      }
      return json({ approval: { id: approvalId, status: decisionValue, decidedBy: member.id } }, 200, requestId);
    }

    const milestoneMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/milestones$/);
    if (milestoneMatch && request.method === "GET") {
      const projectId = milestoneMatch[1]!;
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "project.read" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const project = await env.DB.prepare(
        "SELECT id FROM projects WHERE id = ? AND organization_id = ?"
      ).bind(projectId, member.organizationId).first<{ id: string }>();
      if (!project) return error("PROJECT_NOT_FOUND", "The project was not found in this organization.", 404, requestId);
      if (!(await projectAccessAllowed(env, member.organizationId, projectId, member))) return error("PROJECT_ACCESS_DENIED", "You do not have access to this project.", 403, requestId);
      const result = await env.DB.prepare(
        `SELECT id, project_id AS projectId, title, description, status, due_at AS dueAt,
                completed_at AS completedAt, created_by AS createdBy, created_at AS createdAt, updated_at AS updatedAt
           FROM project_milestones WHERE organization_id = ? AND project_id = ?
           ORDER BY CASE status WHEN 'in_progress' THEN 0 WHEN 'planned' THEN 1 WHEN 'blocked' THEN 2 ELSE 3 END,
                    due_at IS NULL, due_at ASC, created_at ASC LIMIT 100`
      ).bind(member.organizationId, projectId).all();
      return json({ items: result.results }, 200, requestId);
    }

    if (milestoneMatch && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return error("CONTENT_TYPE_REQUIRED", "Send milestone data as application/json.", 415, requestId);
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 8_192) return error("BODY_TOO_LARGE", "The milestone request exceeds the 8 KB limit.", 413, requestId);
      let input: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(rawBody);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error("INVALID_BODY", "The request body must be a JSON object.", 400, requestId);
        input = parsed as Record<string, unknown>;
      } catch {
        return error("INVALID_JSON", "The request body is not valid JSON.", 400, requestId);
      }
      const projectId = milestoneMatch[1]!;
      const title = typeof input.title === "string" ? input.title.trim() : "";
      const description = typeof input.description === "string" ? input.description.trim() : "";
      const dueAt = input.dueAt === null || input.dueAt === undefined || input.dueAt === "" ? null : (typeof input.dueAt === "string" ? input.dueAt : "");
      if (!title || title.length > 160 || description.length > 4_000 || dueAt === "") return error("INVALID_MILESTONE", "Provide a title (max 160 characters), description (max 4,000), and an ISO date for dueAt.", 400, requestId);
      if (dueAt && (!/^\\d{4}-\\d{2}-\\d{2}(?:T\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d{1,3})?)?(?:Z|[+-]\\d{2}:\\d{2})?)?$/.test(dueAt) || !Number.isFinite(Date.parse(dueAt)))) return error("INVALID_DUE_DATE", "dueAt must be a valid ISO date or timestamp.", 400, requestId);
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "project.update" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const project = await env.DB.prepare("SELECT id FROM projects WHERE id = ? AND organization_id = ?").bind(projectId, member.organizationId).first<{ id: string }>();
      if (!project) return error("PROJECT_NOT_FOUND", "The project was not found in this organization.", 404, requestId);
      if (!(await projectAccessAllowed(env, member.organizationId, projectId, member, "write"))) return error("PROJECT_ACCESS_DENIED", "You do not have access to this project.", 403, requestId);
      const id = crypto.randomUUID();
      await env.DB.batch([
        env.DB.prepare("INSERT INTO project_milestones (id, organization_id, project_id, title, description, due_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(id, member.organizationId, projectId, title, description, dueAt, member.id),
        env.DB.prepare("INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json) VALUES (?, ?, 'member', ?, 'project.milestone.create', 'project_milestone', ?, 'allowed', ?, ?)").bind(crypto.randomUUID(), member.organizationId, member.id, id, requestId, JSON.stringify({ projectId, dueAt })),
      ]);
      return json({ milestone: { id, projectId, title, description, status: "planned", dueAt, createdBy: member.id } }, 201, requestId);
    }

    const milestoneUpdateMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/milestones\/([^/]+)$/);
    if (milestoneUpdateMatch && request.method === "PATCH") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return error("CONTENT_TYPE_REQUIRED", "Send milestone changes as application/json.", 415, requestId);
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 4_096) return error("BODY_TOO_LARGE", "The milestone update exceeds the 4 KB limit.", 413, requestId);
      let input: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(rawBody);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error("INVALID_BODY", "The request body must be a JSON object.", 400, requestId);
        input = parsed as Record<string, unknown>;
      } catch {
        return error("INVALID_JSON", "The request body is not valid JSON.", 400, requestId);
      }
      const status = typeof input.status === "string" ? input.status : "";
      if (!["planned", "in_progress", "completed", "blocked", "cancelled"].includes(status)) return error("INVALID_MILESTONE_STATUS", "Choose a supported milestone status.", 400, requestId);
      const projectId = milestoneUpdateMatch[1]!;
      const milestoneId = milestoneUpdateMatch[2]!;
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "project.update" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      if (!(await projectAccessAllowed(env, member.organizationId, projectId, member, "write"))) return error("PROJECT_ACCESS_DENIED", "You do not have access to this project.", 403, requestId);
      const result = await env.DB.batch([
        env.DB.prepare(`UPDATE project_milestones SET status = ?,
          completed_at = CASE WHEN ? = 'completed' THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE NULL END,
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE id = ? AND project_id = ? AND organization_id = ?`).bind(status, status, milestoneId, projectId, member.organizationId),
        env.DB.prepare(`INSERT INTO audit_events
          (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
          SELECT ?, ?, 'member', ?, 'project.milestone.update', 'project_milestone', ?, 'allowed', ?, ?
          WHERE changes() = 1`).bind(crypto.randomUUID(), member.organizationId, member.id, milestoneId, requestId, JSON.stringify({ projectId, status })),
      ]);
      if (result[0]?.meta.changes !== 1) return error("MILESTONE_NOT_FOUND", "The milestone was not found in this project.", 404, requestId);
      return json({ milestone: { id: milestoneId, projectId, status } }, 200, requestId);
    }

    const projectMembersMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/members$/);
    if (projectMembersMatch && request.method === "GET") {
      const projectId = projectMembersMatch[1]!;
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "project.read" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const project = await env.DB.prepare("SELECT id FROM projects WHERE id = ? AND organization_id = ?").bind(projectId, member.organizationId).first<{ id: string }>();
      if (!project) return error("PROJECT_NOT_FOUND", "The project was not found in this organization.", 404, requestId);
      if (!(await projectAccessAllowed(env, member.organizationId, projectId, member))) return error("PROJECT_ACCESS_DENIED", "You do not have access to this project.", 403, requestId);
      const result = await env.DB.prepare(
        `SELECT pm.member_id AS memberId, m.email, m.display_name AS displayName, pm.role, pm.created_at AS joinedAt
           FROM project_members pm JOIN members m ON m.id = pm.member_id
          WHERE pm.organization_id = ? AND pm.project_id = ? AND m.status = 'active'
          ORDER BY CASE pm.role WHEN 'lead' THEN 0 WHEN 'contributor' THEN 1 ELSE 2 END, m.display_name COLLATE NOCASE`
      ).bind(member.organizationId, projectId).all();
      return json({ items: result.results }, 200, requestId);
    }

    if (projectMembersMatch && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return error("CONTENT_TYPE_REQUIRED", "Send project membership as application/json.", 415, requestId);
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 4_096) return error("BODY_TOO_LARGE", "The membership request exceeds the 4 KB limit.", 413, requestId);
      let input: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(rawBody);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error("INVALID_BODY", "The request body must be a JSON object.", 400, requestId);
        input = parsed as Record<string, unknown>;
      } catch {
        return error("INVALID_JSON", "The request body is not valid JSON.", 400, requestId);
      }
      const projectId = projectMembersMatch[1]!;
      const memberId = typeof input.memberId === "string" ? input.memberId : "";
      const role = typeof input.role === "string" ? input.role : "";
      if (!memberId || !["lead", "contributor", "viewer"].includes(role)) return error("INVALID_PROJECT_MEMBER", "Provide an active organization member ID and a lead, contributor, or viewer role.", 400, requestId);
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "member.manage" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const project = await env.DB.prepare("SELECT id FROM projects WHERE id = ? AND organization_id = ?").bind(projectId, member.organizationId).first<{ id: string }>();
      if (!project) return error("PROJECT_NOT_FOUND", "The project was not found in this organization.", 404, requestId);
      const target = await env.DB.prepare(
        `SELECT m.id FROM members m JOIN organization_members om ON om.member_id = m.id
          WHERE m.id = ? AND om.organization_id = ? AND om.status = 'active' AND m.status = 'active'`
      ).bind(memberId, member.organizationId).first<{ id: string }>();
      if (!target) return error("MEMBER_NOT_FOUND", "The member is not active in this organization.", 404, requestId);
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO project_members (project_id, organization_id, member_id, role)
          VALUES (?, ?, ?, ?) ON CONFLICT(project_id,member_id) DO UPDATE SET role = excluded.role`).bind(projectId, member.organizationId, memberId, role),
        env.DB.prepare(`INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
          VALUES (?, ?, 'member', ?, 'project.member.upsert', 'project', ?, 'allowed', ?, ?)`).bind(crypto.randomUUID(), member.organizationId, member.id, projectId, requestId, JSON.stringify({ memberId, role })),
      ]);
      return json({ projectMember: { projectId, memberId, role } }, 200, requestId);
    }

    const projectMemberMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/members\/([^/]+)$/);
    if (projectMemberMatch && request.method === "DELETE") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      const projectId = projectMemberMatch[1]!;
      const memberId = projectMemberMatch[2]!;
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "member.manage" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const result = await env.DB.batch([
        env.DB.prepare("DELETE FROM project_members WHERE organization_id = ? AND project_id = ? AND member_id = ?").bind(member.organizationId, projectId, memberId),
        env.DB.prepare(`INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
          SELECT ?, ?, 'member', ?, 'project.member.remove', 'project', ?, 'allowed', ?, ?
          WHERE changes() = 1`).bind(crypto.randomUUID(), member.organizationId, member.id, projectId, requestId, JSON.stringify({ memberId })),
      ]);
      if (result[0]?.meta.changes !== 1) return error("PROJECT_MEMBER_NOT_FOUND", "The project membership was not found.", 404, requestId);
      return json({ removed: true, projectId, memberId }, 200, requestId);
    }

    if (url.pathname === "/api/members" && request.method === "GET") {
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "member.read" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const result = await env.DB.prepare(
        `SELECT m.id, m.email, m.display_name AS displayName, om.role, om.status,
          om.created_at AS joinedAt FROM organization_members om JOIN members m ON m.id = om.member_id
          WHERE om.organization_id = ? ORDER BY CASE om.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'manager' THEN 2 WHEN 'member' THEN 3 ELSE 4 END, m.email`
      ).bind(member.organizationId).all();
      return json({ items: result.results }, 200, requestId);
    }

    const memberUpdateMatch = url.pathname.match(/^\/api\/members\/([^/]+)$/);
    if (memberUpdateMatch && request.method === "PATCH") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return error("CONTENT_TYPE_REQUIRED", "Send member changes as application/json.", 415, requestId);
      let input: Record<string, unknown>;
      try { const parsed: unknown = await request.json(); if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error("INVALID_BODY", "The request body must be a JSON object.", 400, requestId); input = parsed as Record<string, unknown>; }
      catch { return error("INVALID_JSON", "The request body is not valid JSON.", 400, requestId); }
      const role = typeof input.role === "string" ? input.role : "";
      const status = typeof input.status === "string" ? input.status : "";
      if ((!role && !status) || (role && !["admin", "manager", "member", "viewer"].includes(role)) || (status && !["active", "suspended"].includes(status))) return error("INVALID_MEMBER_UPDATE", "Provide a supported non-owner role and/or active or suspended status.", 400, requestId);
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "member.manage" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const targetId = memberUpdateMatch[1]!;
      if (targetId === member.id && status === "suspended") return error("SELF_SUSPENSION_DENIED", "You cannot suspend your own active membership.", 403, requestId);
      const target = await env.DB.prepare("SELECT role, status FROM organization_members WHERE organization_id = ? AND member_id = ?")
        .bind(member.organizationId, targetId).first<{ role: string; status: string }>();
      if (!target) return error("MEMBER_NOT_FOUND", "The organization member was not found.", 404, requestId);
      if (target.role === "owner") return error("OWNER_PROTECTED", "The owner role cannot be changed through member administration.", 403, requestId);
      if (member.role !== "owner" && (target.role === "admin" || role === "admin")) return error("OWNER_REQUIRED", "Only the owner may manage administrator memberships.", 403, requestId);
      const nextRole = role || target.role;
      const nextStatus = status || target.status;
      await env.DB.batch([
        env.DB.prepare("UPDATE organization_members SET role = ?, status = ? WHERE organization_id = ? AND member_id = ? AND role <> 'owner'").bind(nextRole, nextStatus, member.organizationId, targetId),
        env.DB.prepare(`INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
          VALUES (?, ?, 'member', ?, 'organization.member.update', 'member', ?, 'allowed', ?, ?)`).bind(crypto.randomUUID(), member.organizationId, member.id, targetId, requestId, JSON.stringify({ role: nextRole, status: nextStatus })),
      ]);
      return json({ member: { id: targetId, role: nextRole, status: nextStatus } }, 200, requestId);
    }

    if (url.pathname === "/api/invitations" && request.method === "GET") {
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "member.read" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const result = await env.DB.prepare(
        `SELECT id, email, role, status, expires_at AS expiresAt, accepted_at AS acceptedAt, created_at AS createdAt
           FROM organization_invitations WHERE organization_id = ? ORDER BY created_at DESC LIMIT 100`
      ).bind(member.organizationId).all();
      return json({ items: result.results }, 200, requestId);
    }

    if (url.pathname === "/api/invitations" && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return error("CONTENT_TYPE_REQUIRED", "Send invitation data as application/json.", 415, requestId);
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 4_096) return error("BODY_TOO_LARGE", "The invitation request exceeds the 4 KB limit.", 413, requestId);
      let input: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(rawBody);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error("INVALID_BODY", "The request body must be a JSON object.", 400, requestId);
        input = parsed as Record<string, unknown>;
      } catch {
        return error("INVALID_JSON", "The request body is not valid JSON.", 400, requestId);
      }
      const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
      const role = typeof input.role === "string" ? input.role : "member";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !["admin", "manager", "member", "viewer"].includes(role)) return error("INVALID_INVITATION", "Provide a valid email address and a permitted organization role.", 400, requestId);
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "member.manage" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      if (member.role !== "owner" && role === "admin") return error("ROLE_ESCALATION_DENIED", "Only the owner may invite an organization administrator.", 403, requestId);
      const existing = await env.DB.prepare(
        `SELECT om.member_id FROM organization_members om JOIN members m ON m.id = om.member_id
          WHERE om.organization_id = ? AND m.email = ? COLLATE NOCASE AND om.status = 'active'`
      ).bind(member.organizationId, email).first<{ member_id: string }>();
      if (existing) return error("ALREADY_A_MEMBER", "This email already belongs to an active organization member.", 409, requestId);
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      const token = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
      const tokenHash = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
      const id = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO organization_invitations (id, organization_id, email, role, token_hash, invited_by, expires_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(organization_id,email) DO UPDATE SET id=excluded.id, role=excluded.role, token_hash=excluded.token_hash,
          invited_by=excluded.invited_by, status='pending', expires_at=excluded.expires_at, accepted_at=NULL`)
          .bind(id, member.organizationId, email, role, tokenHash, member.id, expiresAt),
        env.DB.prepare(`INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
          VALUES (?, ?, 'member', ?, 'organization.invitation.create', 'invitation', ?, 'allowed', ?, ?)`)
          .bind(crypto.randomUUID(), member.organizationId, member.id, id, requestId, JSON.stringify({ email, role, expiresAt })),
      ]);
      return json({ invitation: { id, email, role, expiresAt }, token }, 201, requestId);
    }

    const revokeInvitationMatch = url.pathname.match(/^\/api\/invitations\/([^/]+)$/);
    if (revokeInvitationMatch && request.method === "DELETE") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "member.manage" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const invitationId = revokeInvitationMatch[1]!;
      const result = await env.DB.prepare(
        `UPDATE organization_invitations SET status = 'revoked'
          WHERE id = ? AND organization_id = ? AND status = 'pending'`
      ).bind(invitationId, member.organizationId).run();
      if (result.meta.changes !== 1) return error("INVITATION_NOT_FOUND", "The pending invitation was not found.", 404, requestId);
      await env.DB.prepare(
        `INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
          VALUES (?, ?, 'member', ?, 'organization.invitation.revoke', 'invitation', ?, 'allowed', ?, '{}')`
      ).bind(crypto.randomUUID(), member.organizationId, member.id, invitationId, requestId).run();
      return json({ revoked: true, invitationId }, 200, requestId);
    }

    if (url.pathname === "/api/providers" && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return error("CONTENT_TYPE_REQUIRED", "Send provider metadata as application/json.", 415, requestId);
      let input: Record<string, unknown>;
      try {
        const parsed: unknown = await request.json();
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error("INVALID_BODY", "The request body must be a JSON object.", 400, requestId);
        input = parsed as Record<string, unknown>;
      } catch {
        return error("INVALID_JSON", "The request body is not valid JSON.", 400, requestId);
      }
      const providerKey = typeof input.providerKey === "string" ? input.providerKey.trim().toLowerCase() : "";
      const displayName = typeof input.displayName === "string" ? input.displayName.trim() : "";
      if (!/^[a-z0-9][a-z0-9._-]{1,63}$/.test(providerKey) || !displayName || displayName.length > 120) return error("INVALID_PROVIDER", "Provide a provider key (2–64 lowercase letters, digits, dot, underscore, or hyphen) and display name.", 400, requestId);
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "provider.configure" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const id = crypto.randomUUID();
      try {
        await env.DB.batch([
          env.DB.prepare("INSERT INTO ai_providers (id, organization_id, provider_key, display_name, enabled, free_eligible) VALUES (?, ?, ?, ?, 0, 0)").bind(id, member.organizationId, providerKey, displayName),
          env.DB.prepare(`INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
            VALUES (?, ?, 'member', ?, 'provider.register', 'ai_provider', ?, 'allowed', ?, ?)`).bind(crypto.randomUUID(), member.organizationId, member.id, id, requestId, JSON.stringify({ providerKey, enabled: false, freeEligible: false })),
        ]);
      } catch {
        return error("PROVIDER_EXISTS", "A provider with this key already exists in the organization.", 409, requestId);
      }
      return json({ provider: { id, providerKey, displayName, enabled: false, freeEligible: false } }, 201, requestId);
    }

    const providerModelsMatch = url.pathname.match(/^\/api\/providers\/([^/]+)\/models$/);
    if (providerModelsMatch && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return error("CONTENT_TYPE_REQUIRED", "Send model metadata as application/json.", 415, requestId);
      let input: Record<string, unknown>;
      try {
        const parsed: unknown = await request.json();
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error("INVALID_BODY", "The request body must be a JSON object.", 400, requestId);
        input = parsed as Record<string, unknown>;
      } catch {
        return error("INVALID_JSON", "The request body is not valid JSON.", 400, requestId);
      }
      const modelKey = typeof input.modelKey === "string" ? input.modelKey.trim() : "";
      const displayName = typeof input.displayName === "string" ? input.displayName.trim() : "";
      const maxOutputTokens = input.maxOutputTokens === undefined ? 512 : Number(input.maxOutputTokens);
      if (!modelKey || modelKey.length > 160 || !displayName || displayName.length > 120 || !Number.isInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 8192) return error("INVALID_MODEL", "Provide model key, display name, and maxOutputTokens between 1 and 8192.", 400, requestId);
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "provider.configure" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const providerId = providerModelsMatch[1]!;
      const provider = await env.DB.prepare("SELECT id FROM ai_providers WHERE id = ? AND organization_id = ?").bind(providerId, member.organizationId).first<{ id: string }>();
      if (!provider) return error("PROVIDER_NOT_FOUND", "The provider was not found in this organization.", 404, requestId);
      const id = crypto.randomUUID();
      try {
        await env.DB.batch([
          env.DB.prepare("INSERT INTO ai_models (id, organization_id, provider_id, model_key, display_name, enabled, free_eligible, max_output_tokens) VALUES (?, ?, ?, ?, ?, 0, 0, ?)").bind(id, member.organizationId, providerId, modelKey, displayName, maxOutputTokens),
          env.DB.prepare(`INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
            VALUES (?, ?, 'member', ?, 'provider.model.register', 'ai_model', ?, 'allowed', ?, ?)`).bind(crypto.randomUUID(), member.organizationId, member.id, id, requestId, JSON.stringify({ providerId, modelKey, enabled: false, freeEligible: false })),
        ]);
      } catch {
        return error("MODEL_EXISTS", "A model with this key already exists for the provider.", 409, requestId);
      }
      return json({ model: { id, providerId, modelKey, displayName, enabled: false, freeEligible: false, maxOutputTokens } }, 201, requestId);
    }

    const providerCredentialMatch = url.pathname.match(/^\/api\/providers\/([^/]+)\/credentials$/);
    if (providerCredentialMatch && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      if (member.role !== "owner") return error("OWNER_REQUIRED", "Only the organization owner may configure provider credentials.", 403, requestId);
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return error("CONTENT_TYPE_REQUIRED", "Send provider credentials as application/json.", 415, requestId);
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 20_000) return error("BODY_TOO_LARGE", "The credential request exceeds the 20 KB limit.", 413, requestId);
      let input: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(rawBody);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error("INVALID_BODY", "The request body must be a JSON object.", 400, requestId);
        input = parsed as Record<string, unknown>;
      } catch {
        return error("INVALID_JSON", "The request body is not valid JSON.", 400, requestId);
      }
      const credentialKind = typeof input.credentialKind === "string" ? input.credentialKind : "";
      const secret = typeof input.secret === "string" ? input.secret : "";
      if (!["api_key", "oauth_refresh_token", "installation_reference"].includes(credentialKind) ||
          !secret || secret.length > 16_384) return error("INVALID_PROVIDER_CREDENTIAL", "Provide a supported credential kind and a credential value within the allowed limit.", 400, requestId);
      const providerId = providerCredentialMatch[1]!;
      const provider = await env.DB.prepare("SELECT id FROM ai_providers WHERE id = ? AND organization_id = ?")
        .bind(providerId, member.organizationId).first<{ id: string }>();
      if (!provider) return error("PROVIDER_NOT_FOUND", "The provider was not found in this organization.", 404, requestId);
      let encrypted: Awaited<ReturnType<typeof encryptProviderCredential>>;
      try {
        encrypted = await encryptProviderCredential(env, { organizationId: member.organizationId, providerId, credentialKind }, secret);
      } catch (cause) {
        const code = cause instanceof Error ? cause.message : "PROVIDER_VAULT_UNAVAILABLE";
        return error(code, "Provider credential storage is unavailable or the encryption key is invalid.", 503, requestId);
      }
      const credentialId = crypto.randomUUID();
      const results = await env.DB.batch([
        env.DB.prepare(`INSERT INTO ai_provider_credentials
          (id, organization_id, provider_id, credential_kind, ciphertext, iv, key_version, status, created_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'configured', ?)
          ON CONFLICT (organization_id, provider_id, credential_kind) DO UPDATE SET
            ciphertext = excluded.ciphertext, iv = excluded.iv, key_version = excluded.key_version,
            status = 'configured', created_by = excluded.created_by,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
          .bind(credentialId, member.organizationId, providerId, credentialKind, encrypted.ciphertext, encrypted.iv, encrypted.keyVersion, member.id),
        env.DB.prepare(`INSERT INTO audit_events
          (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
          SELECT ?, ?, 'member', ?, 'provider.credential.configure', 'ai_provider', ?, 'allowed', ?, ?
          WHERE EXISTS (SELECT 1 FROM ai_provider_credentials
            WHERE organization_id = ? AND provider_id = ? AND credential_kind = ? AND status = 'configured')`)
          .bind(crypto.randomUUID(), member.organizationId, member.id, providerId, requestId,
            JSON.stringify({ credentialKind, encrypted: true, providerEnabled: false }),
            member.organizationId, providerId, credentialKind),
      ]);
      if (results[0]?.meta.changes !== 1 || results[1]?.meta.changes !== 1) {
        return error("PROVIDER_CREDENTIAL_WRITE_FAILED", "The credential could not be stored with its audit record.", 500, requestId);
      }
      return json({ credential: { providerId, credentialKind, status: "configured", encrypted: true }, providerEnabled: false }, 200, requestId);
    }

    const providerCredentialRevokeMatch = url.pathname.match(/^\/api\/providers\/([^/]+)\/credentials\/([^/]+)$/);
    if (providerCredentialRevokeMatch && request.method === "DELETE") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      if (member.role !== "owner") return error("OWNER_REQUIRED", "Only the organization owner may revoke provider credentials.", 403, requestId);
      const providerId = providerCredentialRevokeMatch[1]!;
      const credentialKind = providerCredentialRevokeMatch[2]!;
      if (!["api_key", "oauth_refresh_token", "installation_reference"].includes(credentialKind)) return error("INVALID_PROVIDER_CREDENTIAL_KIND", "The credential kind is not supported.", 400, requestId);
      const results = await env.DB.batch([
        env.DB.prepare(`UPDATE ai_provider_credentials SET ciphertext = '', iv = '', status = 'revoked',
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE organization_id = ? AND provider_id = ? AND credential_kind = ? AND status <> 'revoked'`)
          .bind(member.organizationId, providerId, credentialKind),
        env.DB.prepare(`INSERT INTO audit_events
          (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
          SELECT ?, ?, 'member', ?, 'provider.credential.revoke', 'ai_provider', ?, 'allowed', ?, ?
          WHERE changes() = 1`)
          .bind(crypto.randomUUID(), member.organizationId, member.id, providerId, requestId, JSON.stringify({ credentialKind, secretErased: true })),
      ]);
      if (results[0]?.meta.changes !== 1 || results[1]?.meta.changes !== 1) return error("PROVIDER_CREDENTIAL_NOT_FOUND", "An active credential of that kind was not found for this provider.", 404, requestId);
      return json({ credential: { providerId, credentialKind, status: "revoked" }, providerEnabled: false }, 200, requestId);
    }

    if (url.pathname === "/api/providers" && request.method === "GET") {
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "provider.read" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const [providers, models, usage, credentials] = await Promise.all([
        env.DB.prepare("SELECT id, provider_key AS providerKey, display_name AS displayName, enabled, free_eligible AS freeEligible, eligibility_checked_at AS eligibilityCheckedAt, created_at AS createdAt FROM ai_providers WHERE organization_id = ? ORDER BY display_name").bind(member.organizationId).all(),
        env.DB.prepare(`SELECT m.id, m.provider_id AS providerId, p.provider_key AS providerKey, m.model_key AS modelKey,
          m.display_name AS displayName, m.enabled, m.free_eligible AS freeEligible, m.max_output_tokens AS maxOutputTokens
          FROM ai_models m JOIN ai_providers p ON p.id = m.provider_id AND p.organization_id = m.organization_id
          WHERE m.organization_id = ? ORDER BY p.display_name, m.display_name`).bind(member.organizationId).all(),
        env.DB.prepare(`SELECT provider_key AS providerKey, model_key AS modelKey, SUM(request_count) AS requests,
          SUM(input_units) AS inputUnits, SUM(output_units) AS outputUnits
          FROM ai_quota_daily WHERE organization_id = ? AND usage_day >= date('now','-30 days')
          GROUP BY provider_key, model_key ORDER BY provider_key, model_key`).bind(member.organizationId).all(),
        env.DB.prepare(`SELECT provider_id AS providerId, credential_kind AS credentialKind, status, updated_at AS updatedAt
          FROM ai_provider_credentials WHERE organization_id = ? ORDER BY provider_id, credential_kind`).bind(member.organizationId).all(),
      ]);
      return json({ items: providers.results, models: models.results, usage: usage.results, credentials: credentials.results, executionEnabled: false }, 200, requestId);
    }

    if (url.pathname === "/api/mcp/servers" && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return error("CONTENT_TYPE_REQUIRED", "Send MCP server metadata as application/json.", 415, requestId);
      let input: Record<string, unknown>;
      try {
        const parsed: unknown = await request.json();
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error("INVALID_BODY", "The request body must be a JSON object.", 400, requestId);
        input = parsed as Record<string, unknown>;
      } catch {
        return error("INVALID_JSON", "The request body is not valid JSON.", 400, requestId);
      }
      const name = typeof input.name === "string" ? input.name.trim() : "";
      const endpoint = typeof input.endpoint === "string" ? input.endpoint.trim() : "";
      let parsedEndpoint: URL;
      try { parsedEndpoint = new URL(endpoint); } catch { return error("INVALID_MCP_ENDPOINT", "Provide a valid HTTPS endpoint.", 400, requestId); }
      const host = parsedEndpoint.hostname.toLowerCase();
      const privateHost = host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") ||
        /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) ||
        /^172\.(1[6-9]|2[0-9]|3[01])\./.test(host) || host === "::1" || host === "[::1]";
      if (!name || name.length > 120 || parsedEndpoint.protocol !== "https:" || parsedEndpoint.username || parsedEndpoint.password || privateHost) return error("INVALID_MCP_ENDPOINT", "MCP endpoints must use HTTPS, contain no embedded credentials, and not target localhost or common private network hosts.", 400, requestId);
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "organization.manage" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const id = crypto.randomUUID();
      await env.DB.batch([
        env.DB.prepare("INSERT INTO mcp_servers (id, organization_id, name, endpoint, status) VALUES (?, ?, ?, ?, 'disabled')").bind(id, member.organizationId, name, parsedEndpoint.toString()),
        env.DB.prepare(`INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
          VALUES (?, ?, 'member', ?, 'mcp.server.register', 'mcp_server', ?, 'allowed', ?, ?)`).bind(crypto.randomUUID(), member.organizationId, member.id, id, requestId, JSON.stringify({ endpointHost: host, status: "disabled" })),
      ]);
      return json({ server: { id, name, endpoint: parsedEndpoint.toString(), status: "disabled" }, executionEnabled: false }, 201, requestId);
    }

    const mcpToolsMatch = url.pathname.match(/^\/api\/mcp\/servers\/([^/]+)\/tools$/);
    if (mcpToolsMatch && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return error("CONTENT_TYPE_REQUIRED", "Send MCP tool metadata as application/json.", 415, requestId);
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 16_384) return error("BODY_TOO_LARGE", "The MCP tool manifest exceeds the 16 KB limit.", 413, requestId);
      let input: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(rawBody);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error("INVALID_BODY", "The request body must be a JSON object.", 400, requestId);
        input = parsed as Record<string, unknown>;
      } catch {
        return error("INVALID_JSON", "The request body is not valid JSON.", 400, requestId);
      }
      const toolKey = typeof input.toolKey === "string" ? input.toolKey.trim() : "";
      const displayName = typeof input.displayName === "string" ? input.displayName.trim() : "";
      const schema = input.schema === undefined ? {} : input.schema;
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(toolKey) || !displayName || displayName.length > 120 ||
          !schema || typeof schema !== "object" || Array.isArray(schema)) return error("INVALID_MCP_TOOL", "Provide a valid tool key, display name, and JSON object schema.", 400, requestId);
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "organization.manage" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const serverId = mcpToolsMatch[1]!;
      const server = await env.DB.prepare("SELECT id FROM mcp_servers WHERE id = ? AND organization_id = ? AND status = 'disabled'").bind(serverId, member.organizationId).first<{ id: string }>();
      if (!server) return error("MCP_SERVER_NOT_FOUND", "The disabled MCP server was not found in this organization.", 404, requestId);
      const id = crypto.randomUUID();
      try {
        await env.DB.batch([
          env.DB.prepare("INSERT INTO mcp_tools (id, organization_id, server_id, tool_key, display_name, schema_json, enabled, requires_approval) VALUES (?, ?, ?, ?, ?, ?, 0, 1)").bind(id, member.organizationId, serverId, toolKey, displayName, JSON.stringify(schema)),
          env.DB.prepare(`INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
            VALUES (?, ?, 'member', ?, 'mcp.tool.register', 'mcp_tool', ?, 'allowed', ?, ?)`).bind(crypto.randomUUID(), member.organizationId, member.id, id, requestId, JSON.stringify({ serverId, toolKey, enabled: false, requiresApproval: true })),
        ]);
      } catch {
        return error("MCP_TOOL_EXISTS", "A tool with this key already exists for the server.", 409, requestId);
      }
      return json({ tool: { id, serverId, toolKey, displayName, enabled: false, requiresApproval: true }, executionEnabled: false }, 201, requestId);
    }

    if (url.pathname === "/api/mcp" && request.method === "GET") {
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "mcp.read" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const [servers, tools] = await Promise.all([
        env.DB.prepare("SELECT id, name, endpoint, status, owner_approved_at AS ownerApprovedAt, created_at AS createdAt FROM mcp_servers WHERE organization_id = ? ORDER BY created_at DESC").bind(member.organizationId).all(),
        env.DB.prepare(`SELECT t.id, t.server_id AS serverId, s.name AS serverName, t.tool_key AS toolKey,
          t.display_name AS displayName, t.enabled, t.requires_approval AS requiresApproval
          FROM mcp_tools t JOIN mcp_servers s ON s.id = t.server_id AND s.organization_id = t.organization_id
          WHERE t.organization_id = ? ORDER BY s.name, t.display_name`).bind(member.organizationId).all(),
      ]);
      return json({ items: servers.results, tools: tools.results, executionEnabled: false }, 200, requestId);
    }

    if (url.pathname === "/api/incidents" && request.method === "GET") {
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "audit.read" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const result = await env.DB.prepare(
        `SELECT id, severity, status, title, details, source, acknowledged_by AS acknowledgedBy,
                resolved_at AS resolvedAt, created_at AS createdAt
           FROM incidents WHERE organization_id = ? ORDER BY
             CASE severity WHEN 'critical' THEN 0 WHEN 'error' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END,
             created_at DESC LIMIT 100`
      ).bind(member.organizationId).all();
      return json({ items: result.results }, 200, requestId);
    }

    if (url.pathname === "/api/incidents" && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return error("CONTENT_TYPE_REQUIRED", "Send incident data as application/json.", 415, requestId);
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 8_192) return error("BODY_TOO_LARGE", "The incident request exceeds the 8 KB limit.", 413, requestId);
      let input: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(rawBody);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error("INVALID_BODY", "The request body must be a JSON object.", 400, requestId);
        input = parsed as Record<string, unknown>;
      } catch {
        return error("INVALID_JSON", "The request body is not valid JSON.", 400, requestId);
      }
      const title = typeof input.title === "string" ? input.title.trim() : "";
      const details = typeof input.details === "string" ? input.details.trim() : "";
      const severity = typeof input.severity === "string" ? input.severity : "warning";
      const source = typeof input.source === "string" ? input.source.trim() : "manual";
      if (!title || title.length > 160 || details.length > 4_000 || source.length > 120 || !["info", "warning", "error", "critical"].includes(severity)) return error("INVALID_INCIDENT", "Provide a title, supported severity, source, and details within the documented limits.", 400, requestId);
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "agent.manage" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const id = crypto.randomUUID();
      await env.DB.batch([
        env.DB.prepare("INSERT INTO incidents (id, organization_id, severity, title, details, source) VALUES (?, ?, ?, ?, ?, ?)").bind(id, member.organizationId, severity, title, details, source),
        env.DB.prepare(`INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
          VALUES (?, ?, 'member', ?, 'incident.create', 'incident', ?, 'allowed', ?, ?)`).bind(crypto.randomUUID(), member.organizationId, member.id, id, requestId, JSON.stringify({ severity, source })),
      ]);
      return json({ incident: { id, severity, status: "open", title, details, source } }, 201, requestId);
    }

    const incidentMatch = url.pathname.match(/^\/api\/incidents\/([^/]+)$/);
    if (incidentMatch && request.method === "PATCH") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return error("CONTENT_TYPE_REQUIRED", "Send incident changes as application/json.", 415, requestId);
      let input: Record<string, unknown>;
      try {
        const parsed: unknown = await request.json();
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error("INVALID_BODY", "The request body must be a JSON object.", 400, requestId);
        input = parsed as Record<string, unknown>;
      } catch {
        return error("INVALID_JSON", "The request body is not valid JSON.", 400, requestId);
      }
      const status = typeof input.status === "string" ? input.status : "";
      if (!["acknowledged", "resolved", "open"].includes(status)) return error("INVALID_INCIDENT_STATUS", "Choose open, acknowledged, or resolved.", 400, requestId);
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "agent.manage" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const id = incidentMatch[1]!;
      const result = await env.DB.prepare(
        `UPDATE incidents SET status = ?, acknowledged_by = CASE WHEN ? = 'acknowledged' THEN ? ELSE acknowledged_by END,
          resolved_at = CASE WHEN ? = 'resolved' THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') WHEN ? = 'open' THEN NULL ELSE resolved_at END
          WHERE id = ? AND organization_id = ?`
      ).bind(status, status, member.id, status, status, id, member.organizationId).run();
      if (result.meta.changes !== 1) return error("INCIDENT_NOT_FOUND", "The incident was not found.", 404, requestId);
      await env.DB.prepare(`INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
        VALUES (?, ?, 'member', ?, 'incident.status.update', 'incident', ?, 'allowed', ?, ?)`)
        .bind(crypto.randomUUID(), member.organizationId, member.id, id, requestId, JSON.stringify({ status })).run();
      return json({ updated: true, id, status }, 200, requestId);
    }

    if (url.pathname === "/api/audit" && request.method === "GET") {
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "audit.read" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const limitValue = Number(url.searchParams.get("limit") || 50);
      const limit = Number.isFinite(limitValue) ? Math.min(Math.max(Math.floor(limitValue), 1), 100) : 50;
      const action = (url.searchParams.get("action") || "").trim().slice(0, 120);
      const result = action
        ? await env.DB.prepare(`SELECT id, actor_type AS actorType, actor_id AS actorId, action, target_type AS targetType,
            target_id AS targetId, outcome, reason, correlation_id AS correlationId, metadata_json AS metadata,
            created_at AS createdAt FROM audit_events WHERE organization_id = ? AND action LIKE ? ESCAPE '\\'
            ORDER BY created_at DESC LIMIT ?`).bind(member.organizationId, `%${action.replace(/[\\%_]/g, (value) => "\\" + value)}%`, limit).all()
        : await env.DB.prepare(`SELECT id, actor_type AS actorType, actor_id AS actorId, action, target_type AS targetType,
            target_id AS targetId, outcome, reason, correlation_id AS correlationId, metadata_json AS metadata,
            created_at AS createdAt FROM audit_events WHERE organization_id = ? ORDER BY created_at DESC LIMIT ?`)
            .bind(member.organizationId, limit).all();
      return json({ items: result.results }, 200, requestId);
    }

    if (url.pathname === "/api/analytics/overview" && request.method === "GET") {
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "analytics.read" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const [projects, agents, tasks, approvals, automations, knowledge, messages] = await Promise.all([
        env.DB.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active FROM projects WHERE organization_id = ?").bind(member.organizationId).first<{ total: number; active: number }>(),
        env.DB.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active FROM agents WHERE organization_id = ?").bind(member.organizationId).first<{ total: number; active: number }>(),
        env.DB.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN status IN ('draft','pending_approval','queued','leased','running','waiting_input','waiting_approval','retry_wait') THEN 1 ELSE 0 END) AS open, SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed FROM tasks WHERE organization_id = ?").bind(member.organizationId).first<{ total: number; open: number; failed: number }>(),
        env.DB.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending FROM approval_requests WHERE organization_id = ?").bind(member.organizationId).first<{ total: number; pending: number }>(),
        env.DB.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active FROM automations WHERE organization_id = ?").bind(member.organizationId).first<{ total: number; active: number }>(),
        env.DB.prepare("SELECT COUNT(*) AS total FROM knowledge_documents WHERE organization_id = ? AND (visibility = 'organization' OR (visibility = 'private' AND created_by = ?))").bind(member.organizationId, member.id).first<{ total: number }>(),
        env.DB.prepare("SELECT COUNT(*) AS total FROM messages WHERE organization_id = ?").bind(member.organizationId).first<{ total: number }>(),
      ]);
      const items = [
        { metric: "Projects", total: projects?.total ?? 0, active: projects?.active ?? 0 },
        { metric: "AI agents", total: agents?.total ?? 0, active: agents?.active ?? 0 },
        { metric: "Tasks", total: tasks?.total ?? 0, open: tasks?.open ?? 0, failed: tasks?.failed ?? 0 },
        { metric: "Approvals", total: approvals?.total ?? 0, pending: approvals?.pending ?? 0 },
        { metric: "Automations", total: automations?.total ?? 0, active: automations?.active ?? 0 },
        { metric: "Visible knowledge documents", total: knowledge?.total ?? 0 },
        { metric: "Internal messages", total: messages?.total ?? 0 },
      ];
      return json({ items, generatedAt: new Date().toISOString() }, 200, requestId);
    }

    if (url.pathname === "/api/monitoring" && request.method === "GET") {
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "analytics.read" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const [database, staleLeases, failedTasks, openIncidents] = await Promise.all([
        env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>(),
        env.DB.prepare("SELECT COUNT(*) AS count FROM tasks WHERE organization_id = ? AND status IN ('leased','running') AND lease_expires_at IS NOT NULL AND lease_expires_at < strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(member.organizationId).first<{ count: number }>(),
        env.DB.prepare("SELECT COUNT(*) AS count FROM tasks WHERE organization_id = ? AND status = 'failed'").bind(member.organizationId).first<{ count: number }>(),
        env.DB.prepare("SELECT COUNT(*) AS count FROM incidents WHERE organization_id = ? AND status <> 'resolved'").bind(member.organizationId).first<{ count: number }>(),
      ]);
      const checks = [
        { key: "database", status: database?.ok === 1 ? "healthy" : "error" },
        { key: "expired_task_leases", status: (staleLeases?.count ?? 0) === 0 ? "healthy" : "warning", count: staleLeases?.count ?? 0 },
        { key: "failed_tasks", status: (failedTasks?.count ?? 0) === 0 ? "healthy" : "warning", count: failedTasks?.count ?? 0 },
        { key: "open_incidents", status: (openIncidents?.count ?? 0) === 0 ? "healthy" : "warning", count: openIncidents?.count ?? 0 },
      ];
      return json({ status: "reachable", checks, items: checks.map((check) => ({ metric: check.key, status: check.status, count: "count" in check ? check.count : null })), generatedAt: new Date().toISOString() }, 200, requestId);
    }

    if (url.pathname === "/api/notifications" && request.method === "GET") {
      const result = await env.DB.prepare(
        `SELECT id, category, title, body, resource_type AS resourceType, resource_id AS resourceId,
                read_at AS readAt, created_at AS createdAt
           FROM notifications WHERE organization_id = ? AND member_id = ?
           ORDER BY created_at DESC LIMIT 100`
      ).bind(member.organizationId, member.id).all();
      const unread = await env.DB.prepare(
        "SELECT COUNT(*) AS count FROM notifications WHERE organization_id = ? AND member_id = ? AND read_at IS NULL"
      ).bind(member.organizationId, member.id).first<{ count: number }>();
      return json({ items: result.results, unreadCount: unread?.count ?? 0 }, 200, requestId);
    }

    const notificationReadMatch = url.pathname.match(/^\/api\/notifications\/([^/]+)\/read$/);
    if (notificationReadMatch && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      const id = notificationReadMatch[1]!;
      const result = await env.DB.prepare(
        "UPDATE notifications SET read_at = COALESCE(read_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE id = ? AND organization_id = ? AND member_id = ?"
      ).bind(id, member.organizationId, member.id).run();
      if (result.meta.changes !== 1) return error("NOTIFICATION_NOT_FOUND", "The notification was not found for this member.", 404, requestId);
      return json({ read: true, id }, 200, requestId);
    }

    const agentCapabilitiesMatch = url.pathname.match(/^\/api\/agents\/([^/]+)\/capabilities$/);
    if (agentCapabilitiesMatch && request.method === "GET") {
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "agent.read" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const agentId = agentCapabilitiesMatch[1]!;
      const agent = await env.DB.prepare("SELECT id FROM agents WHERE id = ? AND organization_id = ?").bind(agentId, member.organizationId).first<{ id: string }>();
      if (!agent) return error("AGENT_NOT_FOUND", "The agent was not found in this organization.", 404, requestId);
      const result = await env.DB.prepare("SELECT id, capability, granted_by AS grantedBy, created_at AS createdAt FROM agent_capabilities WHERE organization_id = ? AND agent_id = ? ORDER BY capability")
        .bind(member.organizationId, agentId).all();
      return json({ items: result.results }, 200, requestId);
    }

    if (agentCapabilitiesMatch && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return error("CONTENT_TYPE_REQUIRED", "Send capability data as application/json.", 415, requestId);
      let input: Record<string, unknown>;
      try { const parsed: unknown = await request.json(); if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error("INVALID_BODY", "The request body must be a JSON object.", 400, requestId); input = parsed as Record<string, unknown>; }
      catch { return error("INVALID_JSON", "The request body is not valid JSON.", 400, requestId); }
      const capability = typeof input.capability === "string" ? input.capability.trim() : "";
      const safeCapabilities = new Set(["task.read", "task.create", "task.coordinate", "task.artifact.create_text", "project.read", "knowledge.read", "knowledge.create", "knowledge.update", "approval.request", "code.review", "policy.review", "audit.read", "test.review", "quality.verify"]);
      if (!safeCapabilities.has(capability)) return error("CAPABILITY_NOT_ALLOWLISTED", "This capability is not available for agent grants. External execution, MCP, provider, deployment, and secret capabilities are excluded.", 403, requestId);
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "agent.manage" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const agentId = agentCapabilitiesMatch[1]!;
      const agent = await env.DB.prepare("SELECT id FROM agents WHERE id = ? AND organization_id = ?").bind(agentId, member.organizationId).first<{ id: string }>();
      if (!agent) return error("AGENT_NOT_FOUND", "The agent was not found in this organization.", 404, requestId);
      const id = crypto.randomUUID();
      try {
        await env.DB.batch([
          env.DB.prepare("INSERT INTO agent_capabilities (id, organization_id, agent_id, capability, granted_by) VALUES (?, ?, ?, ?, ?)").bind(id, member.organizationId, agentId, capability, member.id),
          env.DB.prepare(`INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
            VALUES (?, ?, 'member', ?, 'agent.capability.grant', 'agent', ?, 'allowed', ?, ?)`).bind(crypto.randomUUID(), member.organizationId, member.id, agentId, requestId, JSON.stringify({ capability })),
        ]);
      } catch { return error("CAPABILITY_ALREADY_GRANTED", "This capability is already granted to the agent.", 409, requestId); }
      return json({ capability: { id, agentId, capability } }, 201, requestId);
    }

    const revokeAgentCapabilityMatch = url.pathname.match(/^\/api\/agents\/([^/]+)\/capabilities\/([^/]+)$/);
    if (revokeAgentCapabilityMatch && request.method === "DELETE") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "agent.manage" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const result = await env.DB.prepare("DELETE FROM agent_capabilities WHERE id = ? AND organization_id = ? AND agent_id = ?")
        .bind(revokeAgentCapabilityMatch[2]!, member.organizationId, revokeAgentCapabilityMatch[1]!).run();
      if (result.meta.changes !== 1) return error("CAPABILITY_NOT_FOUND", "The capability grant was not found.", 404, requestId);
      await env.DB.prepare(`INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
        VALUES (?, ?, 'member', ?, 'agent.capability.revoke', 'agent', ?, 'allowed', ?, '{}')`)
        .bind(crypto.randomUUID(), member.organizationId, member.id, revokeAgentCapabilityMatch[1]!, requestId).run();
      return json({ revoked: true }, 200, requestId);
    }

    const agentInstructionsMatch = url.pathname.match(/^\/api\/agents\/([^/]+)\/instructions$/);
    if (agentInstructionsMatch && request.method === "GET") {
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "agent.read" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const agentId = agentInstructionsMatch[1]!;
      const agent = await env.DB.prepare(
        "SELECT id, name, instructions, updated_at AS updatedAt FROM agents WHERE id = ? AND organization_id = ?"
      ).bind(agentId, member.organizationId).first<{ id: string; name: string; instructions: string; updatedAt: string }>();
      if (!agent) return error("AGENT_NOT_FOUND", "The agent was not found in this organization.", 404, requestId);
      const revisions = await env.DB.prepare(
        "SELECT revision, changed_by AS changedBy, created_at AS createdAt FROM agent_instruction_revisions WHERE organization_id = ? AND agent_id = ? ORDER BY revision DESC LIMIT 20"
      ).bind(member.organizationId, agentId).all();
      return json({ agent, revisions: revisions.results }, 200, requestId);
    }

    const agentInstructionRevisionMatch = url.pathname.match(/^\/api\/agents\/([^/]+)\/instructions\/([0-9]+)$/);
    if (agentInstructionRevisionMatch && request.method === "GET") {
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "agent.read" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const agentId = agentInstructionRevisionMatch[1]!;
      const revision = Number(agentInstructionRevisionMatch[2]);
      if (!Number.isSafeInteger(revision) || revision < 1) return error("INVALID_REVISION", "The instruction revision is invalid.", 400, requestId);
      const agent = await env.DB.prepare("SELECT id FROM agents WHERE id = ? AND organization_id = ?").bind(agentId, member.organizationId).first<{ id: string }>();
      if (!agent) return error("AGENT_NOT_FOUND", "The agent was not found in this organization.", 404, requestId);
      const record = await env.DB.prepare(
        "SELECT revision, instructions, changed_by AS changedBy, created_at AS createdAt FROM agent_instruction_revisions WHERE organization_id = ? AND agent_id = ? AND revision = ?"
      ).bind(member.organizationId, agentId, revision).first<{ revision: number; instructions: string; changedBy: string | null; createdAt: string }>();
      if (!record) return error("INSTRUCTION_REVISION_NOT_FOUND", "The requested instruction revision does not exist.", 404, requestId);
      return json({ agentId, revision: record.revision, instructions: record.instructions, changedBy: record.changedBy, createdAt: record.createdAt }, 200, requestId);
    }

    if (agentInstructionsMatch && request.method === "PATCH") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return error("CONTENT_TYPE_REQUIRED", "Send agent instructions as application/json.", 415, requestId);
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 12_288) return error("BODY_TOO_LARGE", "The instruction update exceeds the 12 KB limit.", 413, requestId);
      let input: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(rawBody);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error("INVALID_BODY", "The request body must be a JSON object.", 400, requestId);
        input = parsed as Record<string, unknown>;
      } catch {
        return error("INVALID_JSON", "The request body is not valid JSON.", 400, requestId);
      }
      const instructions = typeof input.instructions === "string" ? input.instructions.trim() : "";
      const expectedUpdatedAt = typeof input.expectedUpdatedAt === "string" ? input.expectedUpdatedAt : "";
      if (!instructions || instructions.length > 10_000 || !expectedUpdatedAt) return error("INVALID_INSTRUCTIONS", "Provide instructions (1–10,000 characters) and the current expectedUpdatedAt value.", 400, requestId);
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "agent.manage" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const agentId = agentInstructionsMatch[1]!;
      const current = await env.DB.prepare("SELECT id, instructions, updated_at AS updatedAt FROM agents WHERE id = ? AND organization_id = ?")
        .bind(agentId, member.organizationId).first<{ id: string; instructions: string; updatedAt: string }>();
      if (!current) return error("AGENT_NOT_FOUND", "The agent was not found in this organization.", 404, requestId);
      if (current.updatedAt !== expectedUpdatedAt) return error("REVISION_CONFLICT", "The agent changed since it was loaded. Refresh and retry.", 409, requestId);
      if (current.instructions === instructions) return json({ agent: { id: agentId, instructions, updatedAt: current.updatedAt }, unchanged: true }, 200, requestId);
      const revision = await env.DB.prepare("SELECT COALESCE(MAX(revision), 0) + 1 AS nextRevision FROM agent_instruction_revisions WHERE organization_id = ? AND agent_id = ?")
        .bind(member.organizationId, agentId).first<{ nextRevision: number }>();
      const updatedAt = new Date().toISOString();
      const result = await env.DB.batch([
        env.DB.prepare("UPDATE agents SET instructions = ?, updated_at = ? WHERE id = ? AND organization_id = ? AND updated_at = ?")
          .bind(instructions, updatedAt, agentId, member.organizationId, expectedUpdatedAt),
        env.DB.prepare(`INSERT INTO agent_instruction_revisions (id, organization_id, agent_id, revision, instructions, changed_by)
          SELECT ?, ?, ?, ?, ?, ? WHERE changes() = 1`)
          .bind(crypto.randomUUID(), member.organizationId, agentId, revision?.nextRevision ?? 1, instructions, member.id),
        env.DB.prepare(`INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
          SELECT ?, ?, 'member', ?, 'agent.instructions.update', 'agent', ?, 'allowed', ?, ?
          WHERE changes() = 1`)
          .bind(crypto.randomUUID(), member.organizationId, member.id, agentId, requestId, JSON.stringify({ revision: revision?.nextRevision ?? 1 })),
      ]);
      if (result[0]?.meta.changes !== 1) return error("REVISION_CONFLICT", "The agent changed during the update. Refresh and retry.", 409, requestId);
      return json({ agent: { id: agentId, instructions, updatedAt }, revision: revision?.nextRevision ?? 1 }, 200, requestId);
    }

    if (url.pathname === "/api/automations" && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) {
        return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      }
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
        return error("CONTENT_TYPE_REQUIRED", "Send automation data as application/json.", 415, requestId);
      }
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 12_288) {
        return error("BODY_TOO_LARGE", "The automation definition exceeds the 12 KB limit.", 413, requestId);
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
      const name = typeof input.name === "string" ? input.name.trim() : "";
      const description = typeof input.description === "string" ? input.description.trim() : "";
      const triggerType = typeof input.triggerType === "string" ? input.triggerType : "";
      const triggerConfig = input.triggerConfig === undefined ? {} : input.triggerConfig;
      const actionConfig = input.actionConfig === undefined ? {} : input.actionConfig;
      if (!name || name.length > 120 || description.length > 4_000 || !["manual", "schedule", "event"].includes(triggerType)) {
        return error("INVALID_AUTOMATION", "Provide a name, description up to 4,000 characters, and a manual, schedule, or event trigger.", 400, requestId);
      }
      if (!triggerConfig || typeof triggerConfig !== "object" || Array.isArray(triggerConfig) ||
          !actionConfig || typeof actionConfig !== "object" || Array.isArray(actionConfig)) {
        return error("INVALID_AUTOMATION_CONFIG", "Trigger and action configuration must be JSON objects.", 400, requestId);
      }
      const triggerValidation = validateAutomationTrigger(triggerType, triggerConfig);
      if (!triggerValidation.valid) {
        return error("INVALID_AUTOMATION_TRIGGER", triggerValidation.error || "The trigger configuration is invalid.", 400, requestId);
      }
      if (Object.keys(actionConfig).length > 0) {
        return error("AUTOMATION_ACTIONS_NOT_READY", "Action execution is not available. Automations are saved paused and cannot run until the action runtime is implemented.", 400, requestId);
      }
      const decision = evaluatePolicy({ actorId: member.id, role: member.role, action: "automation.manage" });
      if (decision.effect !== "allow") {
        return error("POLICY_DENIED", decision.reason, 403, requestId);
      }
      const automationId = crypto.randomUUID();
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO automations
            (id, organization_id, name, description, trigger_type, trigger_config, action_config, status, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'paused', ?)`
        ).bind(automationId, member.organizationId, name, description, triggerType, JSON.stringify(triggerValidation.normalizedConfig), JSON.stringify(actionConfig), member.id),
        env.DB.prepare(
          `INSERT INTO audit_events
            (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
           VALUES (?, ?, 'member', ?, 'automation.create', 'automation', ?, 'allowed', ?, ?)`
        ).bind(crypto.randomUUID(), member.organizationId, member.id, automationId, requestId, JSON.stringify({ triggerType, triggerConfig: triggerValidation.normalizedConfig, initialStatus: "paused", executionEnabled: false })),
      ]);
      return json({ automation: { id: automationId, name, description, triggerType, triggerConfig: triggerValidation.normalizedConfig, status: "paused", executionEnabled: false } }, 201, requestId);
    }

    const automationMatch = url.pathname.match(/^\/api\/automations\/([^/]+)$/);
    if (automationMatch && request.method === "PATCH") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) {
        return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      }
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
        return error("CONTENT_TYPE_REQUIRED", "Send automation changes as application/json.", 415, requestId);
      }
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 2_048) {
        return error("BODY_TOO_LARGE", "The automation change exceeds the 2 KB limit.", 413, requestId);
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
      const automationId = automationMatch[1];
      const status = input.status === "paused" || input.status === "disabled" ? input.status : "";
      if (!automationId || !status) {
        return error("INVALID_AUTOMATION_STATUS", "Only paused or disabled states are available through this endpoint. Activation is not implemented.", 400, requestId);
      }
      const decision = evaluatePolicy({ actorId: member.id, role: member.role, action: "automation.manage" });
      if (decision.effect !== "allow") {
        return error("POLICY_DENIED", decision.reason, 403, requestId);
      }
      const result = await env.DB.prepare(
        `UPDATE automations SET status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE id = ? AND organization_id = ? AND status <> 'disabled'`
      ).bind(status, automationId, member.organizationId).run();
      if (result.meta.changes !== 1) {
        return error("AUTOMATION_NOT_FOUND_OR_DISABLED", "The automation was not found or is already disabled.", 404, requestId);
      }
      await env.DB.prepare(
        `INSERT INTO audit_events
          (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
         VALUES (?, ?, 'member', ?, 'automation.pause_or_disable', 'automation', ?, 'allowed', ?, ?)`
      ).bind(crypto.randomUUID(), member.organizationId, member.id, automationId, requestId, JSON.stringify({ status })).run();
      return json({ automation: { id: automationId, status } }, 200, requestId);
    }

    if (url.pathname === "/api/conversations" && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) {
        return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      }
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
        return error("CONTENT_TYPE_REQUIRED", "Send conversation data as application/json.", 415, requestId);
      }
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 4_096) {
        return error("BODY_TOO_LARGE", "The conversation request exceeds the 4 KB limit.", 413, requestId);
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
      const projectId = typeof input.projectId === "string" && input.projectId.trim() ? input.projectId.trim() : null;
      const roomId = typeof input.roomId === "string" && input.roomId.trim() ? input.roomId.trim() : null;
      if (!title || title.length > 160) {
        return error("INVALID_CONVERSATION", "Conversation title must be between 1 and 160 characters.", 400, requestId);
      }
      const decision = evaluatePolicy({ actorId: member.id, role: member.role, action: "message.send" });
      if (decision.effect !== "allow") {
        return error("POLICY_DENIED", decision.reason, 403, requestId);
      }
      if (projectId) {
        const project = await env.DB.prepare("SELECT id FROM projects WHERE id = ? AND organization_id = ?")
          .bind(projectId, member.organizationId).first();
        if (!project) return error("PROJECT_NOT_FOUND", "The selected project was not found in this organization.", 404, requestId);
        if (!(await projectAccessAllowed(env, member.organizationId, projectId, member, "write"))) return error("PROJECT_ACCESS_DENIED", "You do not have permission to create conversations in this project.", 403, requestId);
      }
      if (roomId) {
        const room = await env.DB.prepare("SELECT id FROM office_rooms WHERE id = ? AND organization_id = ?")
          .bind(roomId, member.organizationId).first();
        if (!room) return error("ROOM_NOT_FOUND", "The selected office room was not found in this organization.", 404, requestId);
      }
      const conversationId = crypto.randomUUID();
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO conversations (id, organization_id, project_id, room_id, title, created_by) VALUES (?, ?, ?, ?, ?, ?)"
        ).bind(conversationId, member.organizationId, projectId, roomId, title, member.id),
        env.DB.prepare("INSERT INTO conversation_participants (organization_id, conversation_id, member_id) VALUES (?, ?, ?)")
          .bind(member.organizationId, conversationId, member.id),
        env.DB.prepare(
          `INSERT INTO audit_events
            (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
           VALUES (?, ?, 'member', ?, 'conversation.create', 'conversation', ?, 'allowed', ?, ?)`
        ).bind(crypto.randomUUID(), member.organizationId, member.id, conversationId, requestId, JSON.stringify({ projectId, roomId })),
      ]);
      return json({ conversation: { id: conversationId, title, projectId, roomId } }, 201, requestId);
    }

    const conversationParticipantsMatch = url.pathname.match(/^\/api\/conversations\/([^/]+)\/participants$/);
    if (conversationParticipantsMatch && request.method === "GET") {
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "conversation.read" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const conversationId = conversationParticipantsMatch[1]!;
      const conversation = await env.DB.prepare("SELECT id, project_id AS projectId FROM conversations WHERE id = ? AND organization_id = ?").bind(conversationId, member.organizationId).first<{ id: string; projectId: string | null }>();
      if (!conversation) return error("CONVERSATION_NOT_FOUND", "The conversation was not found in this organization.", 404, requestId);
      if (conversation.projectId && !(await projectAccessAllowed(env, member.organizationId, conversation.projectId, member, "read"))) return error("CONVERSATION_NOT_FOUND", "The conversation was not found or is not accessible.", 404, requestId);
      const participantCount = await env.DB.prepare("SELECT COUNT(*) AS count FROM conversation_participants WHERE organization_id = ? AND conversation_id = ?").bind(member.organizationId, conversationId).first<{ count: number }>();
      const isParticipant = await env.DB.prepare("SELECT 1 AS ok FROM conversation_participants WHERE organization_id = ? AND conversation_id = ? AND member_id = ?").bind(member.organizationId, conversationId, member.id).first();
      if ((participantCount?.count ?? 0) > 0 && !isParticipant && !["owner", "admin"].includes(member.role)) return error("CONVERSATION_ACCESS_DENIED", "You are not a participant in this conversation.", 403, requestId);
      const result = await env.DB.prepare(`SELECT cp.member_id AS memberId, m.email, m.display_name AS displayName,
        cp.last_read_at AS lastReadAt, cp.muted, cp.joined_at AS joinedAt
        FROM conversation_participants cp JOIN members m ON m.id = cp.member_id
        WHERE cp.organization_id = ? AND cp.conversation_id = ? ORDER BY m.display_name COLLATE NOCASE`)
        .bind(member.organizationId, conversationId).all();
      return json({ items: result.results }, 200, requestId);
    }

    if (conversationParticipantsMatch && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return error("CONTENT_TYPE_REQUIRED", "Send participant data as application/json.", 415, requestId);
      let input: Record<string, unknown>;
      try { const parsed: unknown = await request.json(); if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error("INVALID_BODY", "The request body must be a JSON object.", 400, requestId); input = parsed as Record<string, unknown>; }
      catch { return error("INVALID_JSON", "The request body is not valid JSON.", 400, requestId); }
      const targetId = typeof input.memberId === "string" ? input.memberId : "";
      if (!targetId) return error("INVALID_PARTICIPANT", "Provide an organization member ID.", 400, requestId);
      const conversationId = conversationParticipantsMatch[1]!;
      const conversation = await env.DB.prepare("SELECT id, created_by AS createdBy, project_id AS projectId FROM conversations WHERE id = ? AND organization_id = ?").bind(conversationId, member.organizationId).first<{ id: string; createdBy: string; projectId: string | null }>();
      if (!conversation) return error("CONVERSATION_NOT_FOUND", "The conversation was not found in this organization.", 404, requestId);
      const canManageParticipants = ["owner", "admin"].includes(member.role) || conversation.createdBy === member.id;
      if (!canManageParticipants) return error("CONVERSATION_MANAGEMENT_DENIED", "Only organization owners, admins, or the conversation creator may change participants.", 403, requestId);
      if (conversation.projectId && !(await projectAccessAllowed(env, member.organizationId, conversation.projectId, member, "write"))) return error("CONVERSATION_NOT_FOUND", "The conversation was not found or is not accessible.", 404, requestId);
      const target = await env.DB.prepare(`SELECT m.id FROM members m JOIN organization_members om ON om.member_id = m.id
        WHERE m.id = ? AND m.status = 'active' AND om.organization_id = ? AND om.status = 'active'`)
        .bind(targetId, member.organizationId).first<{ id: string }>();
      if (!target) return error("MEMBER_NOT_FOUND", "The participant is not active in this organization.", 404, requestId);
      await env.DB.batch([
        env.DB.prepare("INSERT INTO conversation_participants (organization_id, conversation_id, member_id) VALUES (?, ?, ?) ON CONFLICT(conversation_id,member_id) DO NOTHING").bind(member.organizationId, conversationId, targetId),
        env.DB.prepare(`INSERT INTO notifications (id, organization_id, member_id, category, title, body, resource_type, resource_id)
          SELECT ?, ?, ?, 'messenger', 'Added to a conversation', 'You were added to an internal conversation.', 'conversation', ?
          WHERE changes() = 1`).bind(crypto.randomUUID(), member.organizationId, targetId, conversationId),
        env.DB.prepare(`INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
          VALUES (?, ?, 'member', ?, 'conversation.participant.add', 'conversation', ?, 'allowed', ?, ?)`).bind(crypto.randomUUID(), member.organizationId, member.id, conversationId, requestId, JSON.stringify({ memberId: targetId })),
      ]);
      return json({ participant: { conversationId, memberId: targetId } }, 201, requestId);
    }

    const removeParticipantMatch = url.pathname.match(/^\/api\/conversations\/([^/]+)\/participants\/([^/]+)$/);
    if (removeParticipantMatch && request.method === "DELETE") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      const conversationId = removeParticipantMatch[1]!;
      const targetId = removeParticipantMatch[2]!;
      const conversation = await env.DB.prepare("SELECT id, created_by AS createdBy, project_id AS projectId FROM conversations WHERE id = ? AND organization_id = ?").bind(conversationId, member.organizationId).first<{ id: string; createdBy: string; projectId: string | null }>();
      if (!conversation) return error("CONVERSATION_NOT_FOUND", "The conversation was not found in this organization.", 404, requestId);
      const canManageParticipants = ["owner", "admin"].includes(member.role) || conversation.createdBy === member.id;
      if (!canManageParticipants) return error("CONVERSATION_MANAGEMENT_DENIED", "Only organization owners, admins, or the conversation creator may change participants.", 403, requestId);
      if (conversation.projectId && !(await projectAccessAllowed(env, member.organizationId, conversation.projectId, member, "write"))) return error("CONVERSATION_NOT_FOUND", "The conversation was not found or is not accessible.", 404, requestId);
      const result = await env.DB.prepare("DELETE FROM conversation_participants WHERE organization_id = ? AND conversation_id = ? AND member_id = ?")
        .bind(member.organizationId, conversationId, targetId).run();
      if (result.meta.changes !== 1) return error("PARTICIPANT_NOT_FOUND", "The conversation participant was not found.", 404, requestId);
      await env.DB.prepare(`INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
        VALUES (?, ?, 'member', ?, 'conversation.participant.remove', 'conversation', ?, 'allowed', ?, ?)`)
        .bind(crypto.randomUUID(), member.organizationId, member.id, conversationId, requestId, JSON.stringify({ memberId: targetId })).run();
      return json({ removed: true, conversationId, memberId: targetId }, 200, requestId);
    }

    const conversationMessagesMatch = url.pathname.match(/^\/api\/conversations\/([^/]+)\/messages$/);
    if (conversationMessagesMatch && request.method === "GET") {
      const conversationId = conversationMessagesMatch[1];
      if (!conversationId) return error("INVALID_CONVERSATION_ID", "The conversation ID is invalid.", 400, requestId);
      const decision = evaluatePolicy({ actorId: member.id, role: member.role, action: "conversation.read" });
      if (decision.effect !== "allow") {
        return error("POLICY_DENIED", decision.reason, 403, requestId);
      }
      const conversation = await env.DB.prepare(
        "SELECT id, project_id AS projectId FROM conversations WHERE id = ? AND organization_id = ?"
      ).bind(conversationId, member.organizationId).first<{ id: string; projectId: string | null }>();
      if (!conversation) return error("CONVERSATION_NOT_FOUND", "The conversation was not found in this organization.", 404, requestId);
      if (conversation.projectId && !(await projectAccessAllowed(env, member.organizationId, conversation.projectId, member, "read"))) return error("CONVERSATION_NOT_FOUND", "The conversation was not found or is not accessible.", 404, requestId);
      const participantCount = await env.DB.prepare("SELECT COUNT(*) AS count FROM conversation_participants WHERE organization_id = ? AND conversation_id = ?")
        .bind(member.organizationId, conversationId).first<{ count: number }>();
      const isParticipant = await env.DB.prepare("SELECT 1 AS ok FROM conversation_participants WHERE organization_id = ? AND conversation_id = ? AND member_id = ?")
        .bind(member.organizationId, conversationId, member.id).first();
      if ((participantCount?.count ?? 0) > 0 && !isParticipant && !["owner", "admin"].includes(member.role)) return error("CONVERSATION_ACCESS_DENIED", "You are not a participant in this conversation.", 403, requestId);
      await env.DB.prepare("UPDATE conversation_participants SET last_read_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE organization_id = ? AND conversation_id = ? AND member_id = ?")
        .bind(member.organizationId, conversationId, member.id).run();
      const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || "100"), 1), 100);
      const result = await env.DB.prepare(
        `SELECT id, sender_type AS senderType, sender_id AS senderId, body, created_at AS createdAt
           FROM messages WHERE conversation_id = ? AND organization_id = ?
          ORDER BY created_at ASC LIMIT ?`
      ).bind(conversationId, member.organizationId, limit).all();
      return json({ items: result.results }, 200, requestId);
    }

    if (conversationMessagesMatch && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) {
        return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      }
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
        return error("CONTENT_TYPE_REQUIRED", "Send messages as application/json.", 415, requestId);
      }
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 16_384) {
        return error("BODY_TOO_LARGE", "The message request exceeds the 16 KB limit.", 413, requestId);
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
      const body = typeof input.body === "string" ? input.body.trim() : "";
      if (!body || body.length > 10_000) {
        return error("INVALID_MESSAGE", "Message text must be between 1 and 10,000 characters.", 400, requestId);
      }
      const decision = evaluatePolicy({ actorId: member.id, role: member.role, action: "message.send" });
      if (decision.effect !== "allow") {
        return error("POLICY_DENIED", decision.reason, 403, requestId);
      }
      const conversationId = conversationMessagesMatch[1];
      if (!conversationId) return error("INVALID_CONVERSATION_ID", "The conversation ID is invalid.", 400, requestId);
      const conversation = await env.DB.prepare(
        "SELECT id, project_id AS projectId FROM conversations WHERE id = ? AND organization_id = ?"
      ).bind(conversationId, member.organizationId).first<{ id: string; projectId: string | null }>();
      if (!conversation) return error("CONVERSATION_NOT_FOUND", "The conversation was not found in this organization.", 404, requestId);
      if (conversation.projectId && !(await projectAccessAllowed(env, member.organizationId, conversation.projectId, member, "write"))) return error("CONVERSATION_ACCESS_DENIED", "You do not have permission to send messages in this project conversation.", 403, requestId);
      const participantCount = await env.DB.prepare("SELECT COUNT(*) AS count FROM conversation_participants WHERE organization_id = ? AND conversation_id = ?")
        .bind(member.organizationId, conversationId).first<{ count: number }>();
      const isParticipant = await env.DB.prepare("SELECT 1 AS ok FROM conversation_participants WHERE organization_id = ? AND conversation_id = ? AND member_id = ?")
        .bind(member.organizationId, conversationId, member.id).first();
      if ((participantCount?.count ?? 0) > 0 && !isParticipant && !["owner", "admin"].includes(member.role)) return error("CONVERSATION_ACCESS_DENIED", "You are not a participant in this conversation.", 403, requestId);

      const messageId = crypto.randomUUID();
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO messages (id, organization_id, conversation_id, sender_type, sender_id, body) VALUES (?, ?, ?, 'member', ?, ?)"
        ).bind(messageId, member.organizationId, conversationId, member.id, body),
        env.DB.prepare(
          "UPDATE conversations SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND organization_id = ?"
        ).bind(conversationId, member.organizationId),
        env.DB.prepare(
          `INSERT INTO audit_events
            (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
           VALUES (?, ?, 'member', ?, 'message.send', 'message', ?, 'allowed', ?, ?)`
        ).bind(crypto.randomUUID(), member.organizationId, member.id, messageId, requestId, JSON.stringify({ conversationId, bodyLength: body.length })),
        env.DB.prepare(`INSERT INTO notifications (id, organization_id, member_id, category, title, body, resource_type, resource_id)
          SELECT lower(hex(randomblob(16))), organization_id, member_id, 'messenger', 'New conversation message', ?, 'conversation', ?
          FROM conversation_participants WHERE organization_id = ? AND conversation_id = ? AND member_id <> ? AND muted = 0`)
          .bind(`New message in ${conversationId}.`, conversationId, member.organizationId, conversationId, member.id),
      ]);
      return json({ message: { id: messageId, conversationId, senderType: "member", senderId: member.id, body } }, 201, requestId);
    }

    const projectMatch = url.pathname.match(/^\/api\/projects\/([^/]+)$/);
    if (projectMatch && request.method === "PATCH") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) {
        return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      }
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
        return error("CONTENT_TYPE_REQUIRED", "Send project updates as application/json.", 415, requestId);
      }
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 8_192) {
        return error("BODY_TOO_LARGE", "The project update exceeds the 8 KB limit.", 413, requestId);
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

      const projectId = projectMatch[1];
      if (!projectId) return error("INVALID_PROJECT_ID", "The project ID is invalid.", 400, requestId);
      const expectedRevision = Number(input.expectedRevision);
      if (!Number.isInteger(expectedRevision) || expectedRevision < 1) return error("REVISION_REQUIRED", "Provide the project revision number you opened.", 400, requestId);
      const decision = evaluatePolicy({ actorId: member.id, role: member.role, action: "project.update" });
      if (decision.effect !== "allow") {
        return error("POLICY_DENIED", decision.reason, 403, requestId);
      }
      const existing = await env.DB.prepare(
        "SELECT id, name, description, status, revision FROM projects WHERE id = ? AND organization_id = ?"
      ).bind(projectId, member.organizationId).first<{ id: string; name: string; description: string | null; status: string; revision: number }>();
      if (!existing) return error("PROJECT_NOT_FOUND", "The project was not found in this organization.", 404, requestId);
      if (!(await projectAccessAllowed(env, member.organizationId, projectId, member, "write"))) return error("PROJECT_ACCESS_DENIED", "You do not have access to this project.", 403, requestId);
      if (existing.revision !== expectedRevision) {
        return error("PROJECT_VERSION_CONFLICT", "The project changed since you opened it. Reload before editing.", 409, requestId);
      }

      const name = input.name === undefined ? existing.name : typeof input.name === "string" ? input.name.trim() : "";
      const description = input.description === undefined ? existing.description || "" : typeof input.description === "string" ? input.description.trim() : "";
      const status = input.status === undefined ? existing.status : typeof input.status === "string" ? input.status : "";
      if (!name || name.length > 120 || description.length > 4_000 || !["planning", "active", "paused", "completed"].includes(status)) {
        return error("INVALID_PROJECT", "Name must be 1–120 characters, description at most 4,000 characters, and status planning, active, paused, or completed.", 400, requestId);
      }

      const results = await env.DB.batch([
        env.DB.prepare(
          `UPDATE projects SET name = ?, description = ?, status = ?, revision = revision + 1,
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
            WHERE id = ? AND organization_id = ? AND revision = ?`
        ).bind(name, description, status, projectId, member.organizationId, expectedRevision),
        env.DB.prepare(
          `INSERT INTO audit_events
            (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
           SELECT ?, ?, 'member', ?, 'project.update', 'project', ?, 'allowed', ?, ?
             WHERE changes() = 1`
        ).bind(crypto.randomUUID(), member.organizationId, member.id, projectId, requestId, JSON.stringify({ status, fromRevision: expectedRevision, toRevision: expectedRevision + 1 })),
      ]);
      if (results[0]?.meta.changes !== 1) {
        return error("PROJECT_VERSION_CONFLICT", "The project changed before the update could be saved.", 409, requestId);
      }
      return json({ project: { id: projectId, name, description, status, revision: expectedRevision + 1 } }, 200, requestId);
    }

    if (url.pathname === "/api/projects" && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) {
        return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      }
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
        return error("CONTENT_TYPE_REQUIRED", "Send project data as application/json.", 415, requestId);
      }
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 8_192) {
        return error("BODY_TOO_LARGE", "The project request exceeds the 8 KB limit.", 413, requestId);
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

      const name = typeof input.name === "string" ? input.name.trim() : "";
      const description = typeof input.description === "string" ? input.description.trim() : "";
      if (!name || name.length > 120 || description.length > 4_000) {
        return error("INVALID_PROJECT", "Provide a project name of 1–120 characters and a description of at most 4,000 characters.", 400, requestId);
      }
      const decision = evaluatePolicy({ actorId: member.id, role: member.role, action: "project.create" });
      if (decision.effect !== "allow") {
        return error("POLICY_DENIED", decision.reason, 403, requestId);
      }
      const projectId = crypto.randomUUID();
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO projects (id, organization_id, name, description, status, owner_member_id) VALUES (?, ?, ?, ?, 'planning', ?)"
        ).bind(projectId, member.organizationId, name, description, member.id),
        env.DB.prepare(
          `INSERT INTO audit_events
            (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
           VALUES (?, ?, 'member', ?, 'project.create', 'project', ?, 'allowed', ?, ?)`
        ).bind(crypto.randomUUID(), member.organizationId, member.id, projectId, requestId, JSON.stringify({ name })),
      ]);
      return json({ project: { id: projectId, name, description, status: "planning", ownerMemberId: member.id, revision: 1 } }, 201, requestId);
    }

    const taskAssignMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)\/assign$/);
    if (taskAssignMatch && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return error("CONTENT_TYPE_REQUIRED", "Send task assignment as application/json.", 415, requestId);
      let input: Record<string, unknown>;
      try { const parsed: unknown = await request.json(); if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error("INVALID_BODY", "The request body must be a JSON object.", 400, requestId); input = parsed as Record<string, unknown>; }
      catch { return error("INVALID_JSON", "The request body is not valid JSON.", 400, requestId); }
      const agentId = input.agentId === null ? null : (typeof input.agentId === "string" ? input.agentId : "");
      if (agentId === "") return error("INVALID_AGENT_ID", "Provide a valid agent ID or null to unassign.", 400, requestId);
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "task.update" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const taskId = taskAssignMatch[1]!;
      const task = await env.DB.prepare("SELECT status FROM tasks WHERE id = ? AND organization_id = ?").bind(taskId, member.organizationId).first<{ status: string }>();
      if (!task) return error("TASK_NOT_FOUND", "The task was not found in this organization.", 404, requestId);
      if (!(await taskProjectAccessAllowed(env, member.organizationId, taskId, member, "write"))) return error("PROJECT_ACCESS_DENIED", "You do not have access to this task's project.", 403, requestId);
      if (task.status !== "draft") return error("TASK_NOT_EDITABLE", "Tasks can be assigned only while in draft status.", 409, requestId);
      if (agentId) {
        const agent = await env.DB.prepare("SELECT id FROM agents WHERE id = ? AND organization_id = ?").bind(agentId, member.organizationId).first<{ id: string }>();
        if (!agent) return error("AGENT_NOT_FOUND", "The agent was not found in this organization.", 404, requestId);
      }
      const assignmentResult = await env.DB.batch([
        env.DB.prepare("UPDATE tasks SET assigned_agent_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND organization_id = ? AND status = 'draft'").bind(agentId, taskId, member.organizationId),
        env.DB.prepare(`INSERT INTO task_events (id, organization_id, task_id, actor_type, actor_id, event_type, reason, correlation_id)
          SELECT ?, ?, ?, 'member', ?, 'task.assigned', ?, ? WHERE changes() = 1`).bind(crypto.randomUUID(), member.organizationId, taskId, member.id, agentId || "unassigned", requestId),
        env.DB.prepare(`INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
          SELECT ?, ?, 'member', ?, 'task.assign', 'task', ?, 'allowed', ?, ? WHERE changes() = 1`).bind(crypto.randomUUID(), member.organizationId, member.id, taskId, requestId, JSON.stringify({ agentId })),
      ]);
      if (assignmentResult[0]?.meta.changes !== 1) return error("TASK_STATE_CONFLICT", "The task changed before assignment could be saved.", 409, requestId);
      return json({ task: { id: taskId, assignedAgentId: agentId } }, 200, requestId);
    }

    const taskDependenciesMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)\/dependencies$/);
    if (taskDependenciesMatch && request.method === "GET") {
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "task.read" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const taskId = taskDependenciesMatch[1]!;
      const task = await env.DB.prepare("SELECT id FROM tasks WHERE id = ? AND organization_id = ?").bind(taskId, member.organizationId).first<{ id: string }>();
      if (!task) return error("TASK_NOT_FOUND", "The task was not found in this organization.", 404, requestId);
      if (!(await taskProjectAccessAllowed(env, member.organizationId, taskId, member, "read"))) return error("PROJECT_ACCESS_DENIED", "You do not have access to this task's project.", 403, requestId);
      const result = await env.DB.prepare(`SELECT t.id, t.title, t.status, td.depends_on_task_id AS dependsOnTaskId
        FROM task_dependencies td JOIN tasks t ON t.id = td.depends_on_task_id AND t.organization_id = ?
        WHERE td.task_id = ? ORDER BY t.created_at`).bind(member.organizationId, taskId).all();
      return json({ items: result.results }, 200, requestId);
    }

    if (taskDependenciesMatch && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return error("CONTENT_TYPE_REQUIRED", "Send task dependencies as application/json.", 415, requestId);
      let input: Record<string, unknown>;
      try { const parsed: unknown = await request.json(); if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error("INVALID_BODY", "The request body must be a JSON object.", 400, requestId); input = parsed as Record<string, unknown>; }
      catch { return error("INVALID_JSON", "The request body is not valid JSON.", 400, requestId); }
      const dependencyIds = Array.isArray(input.dependencyIds) && input.dependencyIds.every((id) => typeof id === "string") ? [...new Set(input.dependencyIds as string[])] : [];
      if (!dependencyIds.length || dependencyIds.length > 20 || dependencyIds.some((id) => !id || id.length > 64)) return error("INVALID_DEPENDENCIES", "Provide 1–20 unique dependency task IDs.", 400, requestId);
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "task.update" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const taskId = taskDependenciesMatch[1]!;
      const task = await env.DB.prepare("SELECT id, project_id AS projectId, status FROM tasks WHERE id = ? AND organization_id = ?").bind(taskId, member.organizationId).first<{ id: string; projectId: string | null; status: string }>();
      if (!task) return error("TASK_NOT_FOUND", "The task was not found in this organization.", 404, requestId);
      if (!(await taskProjectAccessAllowed(env, member.organizationId, taskId, member, "write"))) return error("PROJECT_ACCESS_DENIED", "You do not have access to this task's project.", 403, requestId);
      if (task.status !== "draft") return error("TASK_NOT_EDITABLE", "Dependencies can be changed only while the task is in draft status.", 409, requestId);
      const placeholders = dependencyIds.map(() => "?").join(",");
      const targets = await env.DB.prepare(`SELECT id, project_id AS projectId FROM tasks WHERE organization_id = ? AND id IN (${placeholders})`)
        .bind(member.organizationId, ...dependencyIds).all<{ id: string; projectId: string | null }>();
      if (targets.results.length !== dependencyIds.length) return error("DEPENDENCY_NOT_FOUND", "Every dependency must be a task in this organization.", 404, requestId);
      if (dependencyIds.includes(taskId) || targets.results.some((item) => item.projectId !== task.projectId)) return error("INVALID_DEPENDENCY_TARGET", "A task cannot depend on itself or on a task from a different project.", 400, requestId);
      for (const dependencyId of dependencyIds) {
        const cycle = await env.DB.prepare(`WITH RECURSIVE dependency_path(id) AS (
          SELECT ? UNION SELECT td.depends_on_task_id FROM task_dependencies td JOIN dependency_path p ON td.task_id = p.id
        ) SELECT 1 AS cycle FROM dependency_path WHERE id = ? LIMIT 1`).bind(dependencyId, taskId).first<{ cycle: number }>();
        if (cycle) return error("TASK_DEPENDENCY_CYCLE", "The proposed dependencies would create a cycle.", 409, requestId);
      }
      const statements = dependencyIds.map((dependencyId) => env.DB.prepare("INSERT INTO task_dependencies (task_id, depends_on_task_id) VALUES (?, ?) ON CONFLICT(task_id,depends_on_task_id) DO NOTHING").bind(taskId, dependencyId));
      statements.push(env.DB.prepare(`INSERT INTO task_events (id, organization_id, task_id, actor_type, actor_id, event_type, reason, correlation_id)
        VALUES (?, ?, ?, 'member', ?, 'dependencies.updated', ?, ?)`).bind(crypto.randomUUID(), member.organizationId, taskId, member.id, JSON.stringify({ dependencyIds }), requestId));
      statements.push(env.DB.prepare(`INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
        VALUES (?, ?, 'member', ?, 'task.dependencies.update', 'task', ?, 'allowed', ?, ?)`).bind(crypto.randomUUID(), member.organizationId, member.id, taskId, requestId, JSON.stringify({ dependencyIds })));
      await env.DB.batch(statements);
      return json({ taskId, dependencyIds }, 200, requestId);
    }

    const removeTaskDependencyMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)\/dependencies\/([^/]+)$/);
    if (removeTaskDependencyMatch && request.method === "DELETE") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "task.update" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const taskId = removeTaskDependencyMatch[1]!;
      const dependencyId = removeTaskDependencyMatch[2]!;
      const task = await env.DB.prepare("SELECT status FROM tasks WHERE id = ? AND organization_id = ?").bind(taskId, member.organizationId).first<{ status: string }>();
      if (!task) return error("TASK_NOT_FOUND", "The task was not found in this organization.", 404, requestId);
      if (!(await taskProjectAccessAllowed(env, member.organizationId, taskId, member, "write"))) return error("PROJECT_ACCESS_DENIED", "You do not have access to this task's project.", 403, requestId);
      if (task.status !== "draft") return error("TASK_NOT_EDITABLE", "Dependencies can be changed only while the task is in draft status.", 409, requestId);
      const result = await env.DB.prepare("DELETE FROM task_dependencies WHERE task_id = ? AND depends_on_task_id = ? AND EXISTS (SELECT 1 FROM tasks WHERE id = ? AND organization_id = ?)")
        .bind(taskId, dependencyId, dependencyId, member.organizationId).run();
      if (result.meta.changes !== 1) return error("DEPENDENCY_NOT_FOUND", "The task dependency was not found.", 404, requestId);
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO task_events (id, organization_id, task_id, actor_type, actor_id, event_type, reason, correlation_id)
          VALUES (?, ?, ?, 'member', ?, 'dependency.removed', ?, ?)`).bind(crypto.randomUUID(), member.organizationId, taskId, member.id, dependencyId, requestId),
        env.DB.prepare(`INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
          VALUES (?, ?, 'member', ?, 'task.dependency.remove', 'task', ?, 'allowed', ?, ?)`).bind(crypto.randomUUID(), member.organizationId, member.id, taskId, requestId, JSON.stringify({ dependencyId })),
      ]);
      return json({ removed: true, taskId, dependencyId }, 200, requestId);
    }

    const taskArtifactsMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)\/artifacts$/);
    if (taskArtifactsMatch && request.method === "GET") {
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "task.read" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const taskId = taskArtifactsMatch[1]!;
      const task = await env.DB.prepare("SELECT id FROM tasks WHERE id = ? AND organization_id = ?").bind(taskId, member.organizationId).first<{ id: string }>();
      if (!task) return error("TASK_NOT_FOUND", "The task was not found in this organization.", 404, requestId);
      if (!(await taskProjectAccessAllowed(env, member.organizationId, taskId, member, "read"))) return error("PROJECT_ACCESS_DENIED", "You do not have access to this task's project.", 403, requestId);
      const result = await env.DB.prepare(`SELECT id, artifact_type AS artifactType, name, text_content AS textContent,
        content_sha256 AS contentSha256, provenance_json AS provenance, created_by_type AS createdByType,
        created_by_id AS createdById, created_at AS createdAt FROM task_artifacts
        WHERE organization_id = ? AND task_id = ? ORDER BY created_at DESC LIMIT 100`).bind(member.organizationId, taskId).all();
      return json({ items: result.results }, 200, requestId);
    }

    if (taskArtifactsMatch && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return error("CONTENT_TYPE_REQUIRED", "Send artifact data as application/json.", 415, requestId);
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 65_536) return error("BODY_TOO_LARGE", "The artifact request exceeds the 64 KB limit.", 413, requestId);
      let input: Record<string, unknown>;
      try { const parsed: unknown = JSON.parse(rawBody); if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error("INVALID_BODY", "The request body must be a JSON object.", 400, requestId); input = parsed as Record<string, unknown>; }
      catch { return error("INVALID_JSON", "The request body is not valid JSON.", 400, requestId); }
      const artifactType = typeof input.artifactType === "string" ? input.artifactType.trim().toLowerCase() : "text";
      const name = typeof input.name === "string" ? input.name.trim() : "";
      const textContent = typeof input.textContent === "string" ? input.textContent : "";
      const provenance = input.provenance === undefined ? {} : input.provenance;
      if (!/^[a-z][a-z0-9._-]{0,39}$/.test(artifactType) || !name || name.length > 160 || !textContent || new TextEncoder().encode(textContent).byteLength > 48_000 ||
          !provenance || typeof provenance !== "object" || Array.isArray(provenance) || JSON.stringify(provenance).length > 4_000) return error("INVALID_ARTIFACT", "Provide a valid artifact type, name, text content (max 48 KB), and small provenance object.", 400, requestId);
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "task.update" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const taskId = taskArtifactsMatch[1]!;
      const task = await env.DB.prepare("SELECT id FROM tasks WHERE id = ? AND organization_id = ?").bind(taskId, member.organizationId).first<{ id: string }>();
      if (!task) return error("TASK_NOT_FOUND", "The task was not found in this organization.", 404, requestId);
      if (!(await taskProjectAccessAllowed(env, member.organizationId, taskId, member, "write"))) return error("PROJECT_ACCESS_DENIED", "You do not have access to this task's project.", 403, requestId);
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(textContent));
      const contentSha256 = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
      const id = crypto.randomUUID();
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO task_artifacts (id, organization_id, task_id, artifact_type, name, text_content, content_sha256, provenance_json, created_by_type, created_by_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'member', ?)`).bind(id, member.organizationId, taskId, artifactType, name, textContent, contentSha256, JSON.stringify(provenance), member.id),
        env.DB.prepare(`INSERT INTO task_events (id, organization_id, task_id, actor_type, actor_id, event_type, reason, correlation_id)
          VALUES (?, ?, ?, 'member', ?, 'artifact.created', ?, ?)`).bind(crypto.randomUUID(), member.organizationId, taskId, member.id, name, requestId),
        env.DB.prepare(`INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
          VALUES (?, ?, 'member', ?, 'task.artifact.create', 'task_artifact', ?, 'allowed', ?, ?)`).bind(crypto.randomUUID(), member.organizationId, member.id, id, requestId, JSON.stringify({ taskId, artifactType, contentSha256 })),
      ]);
      return json({ artifact: { id, taskId, artifactType, name, contentSha256, createdById: member.id } }, 201, requestId);
    }

    const taskAttemptsMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)\/attempts$/);
    if (taskAttemptsMatch && request.method === "GET") {
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "task.read" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const taskId = taskAttemptsMatch[1]!;
      const task = await env.DB.prepare("SELECT id FROM tasks WHERE id = ? AND organization_id = ?").bind(taskId, member.organizationId).first<{ id: string }>();
      if (!task) return error("TASK_NOT_FOUND", "The task was not found in this organization.", 404, requestId);
      if (!(await taskProjectAccessAllowed(env, member.organizationId, taskId, member, "read"))) return error("PROJECT_ACCESS_DENIED", "You do not have access to this project task.", 403, requestId);
      const result = await env.DB.prepare("SELECT id, attempt_number AS attemptNumber, worker_id AS workerId, status, started_at AS startedAt, heartbeat_at AS heartbeatAt, finished_at AS finishedAt, error_code AS errorCode, error_message AS errorMessage FROM task_attempts WHERE organization_id = ? AND task_id = ? ORDER BY attempt_number DESC LIMIT 50").bind(member.organizationId, taskId).all();
      return json({ taskId, attempts: result.results }, 200, requestId);
    }
    const taskEventsMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)\/events$/);
    if (taskEventsMatch && request.method === "GET") {
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "task.read" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const taskId = taskEventsMatch[1]!;
      const task = await env.DB.prepare("SELECT id FROM tasks WHERE id = ? AND organization_id = ?").bind(taskId, member.organizationId).first<{ id: string }>();
      if (!task) return error("TASK_NOT_FOUND", "The task was not found in this organization.", 404, requestId);
      if (!(await taskProjectAccessAllowed(env, member.organizationId, taskId, member, "read"))) return error("PROJECT_ACCESS_DENIED", "You do not have access to this task's project.", 403, requestId);
      const result = await env.DB.prepare(`SELECT id, actor_type AS actorType, actor_id AS actorId, event_type AS eventType,
        from_status AS fromStatus, to_status AS toStatus, reason, correlation_id AS correlationId, created_at AS createdAt
        FROM task_events WHERE organization_id = ? AND task_id = ? ORDER BY created_at ASC LIMIT 200`).bind(member.organizationId, taskId).all();
      return json({ items: result.results }, 200, requestId);
    }

    const cancelTaskMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)\/cancel$/);
    if (cancelTaskMatch && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) {
        return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      }
      const taskId = cancelTaskMatch[1];
      if (!taskId) return error("INVALID_TASK_ID", "The task ID is invalid.", 400, requestId);
      const decision = evaluatePolicy({ actorId: member.id, role: member.role, action: "task.cancel" });
      if (decision.effect !== "allow") {
        return error("POLICY_DENIED", decision.reason, 403, requestId);
      }
      const task = await env.DB.prepare(
        "SELECT id, created_by AS createdBy, status FROM tasks WHERE id = ? AND organization_id = ?"
      ).bind(taskId, member.organizationId).first<{ id: string; createdBy: string | null; status: string }>();
      if (!task) return error("TASK_NOT_FOUND", "The task was not found in this organization.", 404, requestId);
      if (!(await taskProjectAccessAllowed(env, member.organizationId, taskId, member, "write"))) return error("PROJECT_ACCESS_DENIED", "You do not have access to this task's project.", 403, requestId);
      const canCancelAny = ["owner", "admin", "manager"].includes(member.role);
      if (!canCancelAny && task.createdBy !== member.id) {
        return error("TASK_ACCESS_DENIED", "You may cancel only tasks you created.", 403, requestId);
      }
      if (["succeeded", "failed", "cancelled", "expired"].includes(task.status)) {
        return error("TASK_ALREADY_TERMINAL", "A completed or terminal task cannot be cancelled.", 409, requestId);
      }

      const cancellationEventId = crypto.randomUUID();
      const cancellationAuditId = crypto.randomUUID();
      const results = await env.DB.batch([
        env.DB.prepare(
          `UPDATE tasks
              SET status = 'cancelled', lease_owner = NULL, lease_expires_at = NULL,
                  completed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
            WHERE id = ? AND organization_id = ?
              AND status IN ('draft','pending_approval','queued','leased','running','waiting_input','waiting_approval','retry_wait')`
        ).bind(taskId, member.organizationId),
        env.DB.prepare(
          `INSERT INTO task_events
            (id, organization_id, task_id, actor_type, actor_id, event_type, from_status, to_status, reason, correlation_id)
           SELECT ?, ?, ?, 'member', ?, 'cancelled', ?, 'cancelled', 'Cancelled by an authorized workspace member.', ?
             WHERE changes() = 1`
        ).bind(cancellationEventId, member.organizationId, taskId, member.id, task.status, requestId),
        env.DB.prepare(
          `UPDATE task_attempts
              SET status = 'abandoned', finished_at = ?,
                  error_code = 'TASK_CANCELLED',
                  error_message = 'Task was cancelled by an authorized workspace member.'
            WHERE organization_id = ? AND task_id = ?
              AND status IN ('leased','running')
              AND attempt_number = (SELECT attempt_count FROM tasks
                WHERE id = ? AND organization_id = ? AND status = 'cancelled')
              AND EXISTS (SELECT 1 FROM task_events
                WHERE id = ? AND organization_id = ? AND task_id = ? AND event_type = 'cancelled')`
        ).bind(new Date().toISOString(), member.organizationId, taskId,
          taskId, member.organizationId, cancellationEventId, member.organizationId, taskId),
        env.DB.prepare(
          `INSERT INTO audit_events
            (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
           SELECT ?, ?, 'member', ?, 'task.cancel', 'task', ?, 'allowed', ?, ?
             WHERE EXISTS (SELECT 1 FROM task_events
               WHERE id = ? AND organization_id = ? AND task_id = ? AND event_type = 'cancelled')`
        ).bind(cancellationAuditId, member.organizationId, member.id, taskId, requestId,
          JSON.stringify({ fromStatus: task.status, toStatus: "cancelled" }),
          cancellationEventId, member.organizationId, taskId),
      ]);
      if (results[0]?.meta.changes !== 1) {
        return error("TASK_STATE_CONFLICT", "The task changed before cancellation could be saved.", 409, requestId);
      }
      return json({ task: { id: taskId, status: "cancelled" } }, 200, requestId);
    }

    if (url.pathname === "/api/offices" && request.method === "GET") {
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "agent.read" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const [departments, rooms] = await Promise.all([
        env.DB.prepare(`SELECT d.id, d.name, d.description, d.lead_agent_id AS leadAgentId, a.name AS leadAgentName,
          d.created_at AS createdAt, d.updated_at AS updatedAt
          FROM departments d LEFT JOIN agents a ON a.id = d.lead_agent_id AND a.organization_id = d.organization_id
          WHERE d.organization_id = ? ORDER BY d.name`).bind(member.organizationId).all(),
        env.DB.prepare(`SELECT r.id, r.department_id AS departmentId, d.name AS departmentName, r.agent_id AS agentId,
          a.name AS agentName, r.name, r.room_type AS roomType, r.created_at AS createdAt
          FROM office_rooms r LEFT JOIN departments d ON d.id = r.department_id AND d.organization_id = r.organization_id
          LEFT JOIN agents a ON a.id = r.agent_id AND a.organization_id = r.organization_id
          WHERE r.organization_id = ? ORDER BY d.name, r.name`).bind(member.organizationId).all(),
      ]);
      return json({
        items: [
          ...(departments.results || []).map((item) => ({ ...item, recordType: "department" })),
          ...(rooms.results || []).map((item) => ({ ...item, recordType: "room" })),
        ],
        departmentCount: departments.results.length,
        roomCount: rooms.results.length,
      }, 200, requestId);
    }

    if (url.pathname === "/api/research" && request.method === "GET") {
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "knowledge.read" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      const result = await env.DB.prepare(`SELECT r.id, r.project_id AS projectId, r.title, r.summary, r.source_url AS sourceUrl,
        r.source_label AS sourceLabel, r.researched_at AS researchedAt, r.visibility, r.created_by AS createdBy, r.created_at AS createdAt
        FROM research_records r WHERE r.organization_id = ? AND (
          r.visibility = 'organization' OR (r.visibility = 'private' AND r.created_by = ?) OR
          (r.visibility = 'project' AND EXISTS (SELECT 1 FROM projects p WHERE p.id = r.project_id AND p.organization_id = r.organization_id
            AND (? IN ('owner','admin') OR p.owner_member_id = ?
              OR NOT EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.organization_id = p.organization_id)
              OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.organization_id = p.organization_id AND pm.member_id = ?)))
        ) ORDER BY r.researched_at DESC LIMIT 100`).bind(member.organizationId, member.id, member.role, member.id, member.id).all();
      return json({ items: result.results }, 200, requestId);
    }

    if (url.pathname === "/api/research" && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return error("CONTENT_TYPE_REQUIRED", "Send research metadata as application/json.", 415, requestId);
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 16_384) return error("BODY_TOO_LARGE", "The research record exceeds the 16 KB limit.", 413, requestId);
      let input: Record<string, unknown>;
      try { const parsed: unknown = JSON.parse(rawBody); if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error("INVALID_BODY", "The request body must be a JSON object.", 400, requestId); input = parsed as Record<string, unknown>; }
      catch { return error("INVALID_JSON", "The request body is not valid JSON.", 400, requestId); }
      const title = typeof input.title === "string" ? input.title.trim() : "";
      const summary = typeof input.summary === "string" ? input.summary.trim() : "";
      const sourceUrl = input.sourceUrl === null || input.sourceUrl === undefined || input.sourceUrl === "" ? null : (typeof input.sourceUrl === "string" ? input.sourceUrl.trim() : "");
      const sourceLabel = typeof input.sourceLabel === "string" ? input.sourceLabel.trim() : "";
      const visibility = typeof input.visibility === "string" ? input.visibility : "organization";
      const projectId = typeof input.projectId === "string" && input.projectId ? input.projectId : null;
      if (!title || title.length > 200 || !summary || summary.length > 12_000 || sourceLabel.length > 200 || !["private", "project", "organization"].includes(visibility) || sourceUrl === "") return error("INVALID_RESEARCH", "Provide a title, summary, valid visibility, and optional source metadata.", 400, requestId);
      if (sourceUrl) { try { const parsed = new URL(sourceUrl); if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error("invalid"); } catch { return error("INVALID_SOURCE_URL", "sourceUrl must be an HTTP or HTTPS URL without embedded credentials.", 400, requestId); } }
      if ((visibility === "project") !== Boolean(projectId)) return error("PROJECT_VISIBILITY_REQUIRED", "Project visibility requires a projectId; other visibility levels must not include one.", 400, requestId);
      const policy = evaluatePolicy({ actorId: member.id, role: member.role, action: "knowledge.create" });
      if (policy.effect !== "allow") return error("POLICY_DENIED", policy.reason, 403, requestId);
      if (projectId) {
        const project = await env.DB.prepare("SELECT id FROM projects WHERE id = ? AND organization_id = ?")
          .bind(projectId, member.organizationId).first<{ id: string }>();
        if (!project) return error("PROJECT_NOT_FOUND", "The project was not found in this organization.", 404, requestId);
        if (!(await projectAccessAllowed(env, member.organizationId, projectId, member, "write"))) return error("PROJECT_ACCESS_DENIED", "You do not have permission to create research in this project.", 403, requestId);
      }
      const id = crypto.randomUUID();
      await env.DB.batch([
        env.DB.prepare("INSERT INTO research_records (id, organization_id, project_id, title, summary, source_url, source_label, visibility, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(id, member.organizationId, projectId, title, summary, sourceUrl, sourceLabel || null, visibility, member.id),
        env.DB.prepare(`INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
          VALUES (?, ?, 'member', ?, 'knowledge.research.create', 'research_record', ?, 'allowed', ?, ?)`)
          .bind(crypto.randomUUID(), member.organizationId, member.id, id, requestId, JSON.stringify({ projectId, visibility, sourceUrl })),
      ]);
      return json({ research: { id, projectId, title, summary, sourceUrl, sourceLabel: sourceLabel || null, visibility, createdBy: member.id } }, 201, requestId);
    }

    if (url.pathname === "/api/knowledge" && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) {
        return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      }
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
        return error("CONTENT_TYPE_REQUIRED", "Send knowledge data as application/json.", 415, requestId);
      }
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 65_536) {
        return error("BODY_TOO_LARGE", "The knowledge document exceeds the 64 KB limit.", 413, requestId);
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
      const content = typeof input.content === "string" ? input.content.trim() : "";
      const category = typeof input.category === "string" ? input.category.trim() : "general";
      const visibility = input.visibility === "private" ? "private" : input.visibility === "organization" ? "organization" : input.visibility === "project" ? "project" : "";
      const projectId = typeof input.projectId === "string" && input.projectId.trim() ? input.projectId.trim() : null;
      const sourceUrl = typeof input.sourceUrl === "string" && input.sourceUrl.trim() ? input.sourceUrl.trim() : null;
      const sourceLabel = typeof input.sourceLabel === "string" && input.sourceLabel.trim() ? input.sourceLabel.trim() : null;
      if (!title || title.length > 200 || !content || content.length > 50_000 || !category || category.length > 80 || !visibility || ((visibility === "project") !== Boolean(projectId))) {
        return error("INVALID_KNOWLEDGE_DOCUMENT", "Provide a title (1–200 characters), content (1–50,000 characters), category (1–80 characters), and a valid visibility/project combination.", 400, requestId);
      }
      if (sourceLabel && sourceLabel.length > 160) {
        return error("INVALID_SOURCE_LABEL", "The source label must be 160 characters or fewer.", 400, requestId);
      }
      if (sourceUrl) {
        try {
          const parsed = new URL(sourceUrl);
          if (!["http:", "https:"].includes(parsed.protocol) || sourceUrl.length > 2_048) throw new Error("invalid");
        } catch {
          return error("INVALID_SOURCE_URL", "The source URL must be a valid HTTP or HTTPS URL.", 400, requestId);
        }
      }

      const decision = evaluatePolicy({ actorId: member.id, role: member.role, action: "knowledge.create" });
      if (decision.effect !== "allow") {
        return error("POLICY_DENIED", decision.reason, 403, requestId);
      }
      if (projectId) {
        const project = await env.DB.prepare("SELECT id FROM projects WHERE id = ? AND organization_id = ?").bind(projectId, member.organizationId).first<{ id: string }>();
        if (!project) return error("PROJECT_NOT_FOUND", "The selected project does not exist in this organization.", 404, requestId);
        if (!(await projectAccessAllowed(env, member.organizationId, projectId, member, "write"))) return error("PROJECT_ACCESS_DENIED", "You do not have permission to create knowledge in this project.", 403, requestId);
      }
      const documentId = crypto.randomUUID();
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO knowledge_documents
            (id, organization_id, project_id, title, content, category, visibility, source_url, source_label, created_by, updated_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(documentId, member.organizationId, projectId, title, content, category, visibility, sourceUrl, sourceLabel, member.id, member.id),
        env.DB.prepare(
          `INSERT INTO audit_events
            (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
           VALUES (?, ?, 'member', ?, 'knowledge.create', 'knowledge_document', ?, 'allowed', ?, ?)`
        ).bind(crypto.randomUUID(), member.organizationId, member.id, documentId, requestId, JSON.stringify({ visibility, category })),
      ]);
      return json({ document: { id: documentId, projectId, title, content, category, visibility, sourceUrl, sourceLabel, revision: 1 } }, 201, requestId);
    }

    if (url.pathname === "/api/knowledge/search" && request.method === "GET") {
      const query = (url.searchParams.get("q") || "").trim();
      if (query.length < 2 || query.length > 200) {
        return error("INVALID_SEARCH_QUERY", "Search text must be between 2 and 200 characters.", 400, requestId);
      }
      const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || "25"), 1), 50);
      const decision = evaluatePolicy({ actorId: member.id, role: member.role, action: "knowledge.read" });
      if (decision.effect !== "allow") {
        return error("POLICY_DENIED", decision.reason, 403, requestId);
      }
      const result = await env.DB.prepare(
        `SELECT id, project_id AS projectId, title, content, category, visibility,
                source_url AS sourceUrl, source_label AS sourceLabel, revision,
                created_at AS createdAt, updated_at AS updatedAt
           FROM knowledge_documents
          WHERE organization_id = ?
            AND (visibility = 'organization' OR (visibility = 'private' AND created_by = ?)
                 OR (visibility = 'project' AND project_id IS NOT NULL AND (
                   ? IN ('owner','admin')
                   OR EXISTS (SELECT 1 FROM projects p WHERE p.id = knowledge_documents.project_id AND p.organization_id = knowledge_documents.organization_id AND p.owner_member_id = ?)
                   OR NOT EXISTS (SELECT 1 FROM project_members pm WHERE pm.organization_id = knowledge_documents.organization_id AND pm.project_id = knowledge_documents.project_id)
                   OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.organization_id = knowledge_documents.organization_id AND pm.project_id = knowledge_documents.project_id AND pm.member_id = ?)
                 )))
            AND instr(lower(title || ' ' || content), lower(?)) > 0
          ORDER BY updated_at DESC LIMIT ?`
      ).bind(member.organizationId, member.id, member.role, member.id, member.id, query, limit).all();
      return json({ items: result.results, query, limit }, 200, requestId);
    }

    const knowledgeRevisionMatch = url.pathname.match(/^\/api\/knowledge\/([^/]+)\/revisions$/);
    if (knowledgeRevisionMatch && request.method === "GET") {
      const documentId = knowledgeRevisionMatch[1];
      if (!documentId) return error("INVALID_DOCUMENT_ID", "The document ID is invalid.", 400, requestId);
      const decision = evaluatePolicy({ actorId: member.id, role: member.role, action: "knowledge.read" });
      if (decision.effect !== "allow") {
        return error("POLICY_DENIED", decision.reason, 403, requestId);
      }
      const document = await env.DB.prepare(
        "SELECT id, project_id AS projectId, created_by AS createdBy, visibility FROM knowledge_documents WHERE id = ? AND organization_id = ?"
      ).bind(documentId, member.organizationId).first<{ id: string; projectId: string | null; createdBy: string | null; visibility: string }>();
      if (!document || (document.visibility === "private" && document.createdBy !== member.id && member.role !== "owner" && member.role !== "admin")) {
        return error("DOCUMENT_NOT_FOUND", "The knowledge document was not found or is not accessible.", 404, requestId);
      }
      if (document.visibility === "project" && document.projectId && !(await projectAccessAllowed(env, member.organizationId, document.projectId, member))) return error("DOCUMENT_NOT_FOUND", "The knowledge document was not found or is not accessible.", 404, requestId);
      const result = await env.DB.prepare(
        `SELECT id, document_id AS documentId, revision, title, content,
                changed_by AS changedBy, created_at AS createdAt
           FROM knowledge_revisions
          WHERE document_id = ? AND organization_id = ?
          ORDER BY revision DESC LIMIT 100`
      ).bind(documentId, member.organizationId).all();
      return json({ items: result.results }, 200, requestId);
    }

    const knowledgeMatch = url.pathname.match(/^\/api\/knowledge\/([^/]+)$/);
    if (knowledgeMatch && request.method === "PATCH") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) {
        return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      }
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
        return error("CONTENT_TYPE_REQUIRED", "Send knowledge updates as application/json.", 415, requestId);
      }
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 65_536) {
        return error("BODY_TOO_LARGE", "The knowledge update exceeds the 64 KB limit.", 413, requestId);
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

      const documentId = knowledgeMatch[1];
      if (!documentId) return error("INVALID_DOCUMENT_ID", "The document ID is invalid.", 400, requestId);
      const expectedRevision = Number(input.expectedRevision);
      if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
        return error("REVISION_REQUIRED", "Provide the revision number you are editing.", 400, requestId);
      }
      const title = typeof input.title === "string" ? input.title.trim() : "";
      const content = typeof input.content === "string" ? input.content.trim() : "";
      const category = typeof input.category === "string" ? input.category.trim() : "general";
      const visibility = input.visibility === "private" ? "private" : input.visibility === "organization" ? "organization" : input.visibility === "project" ? "project" : "";
      const sourceUrl = typeof input.sourceUrl === "string" && input.sourceUrl.trim() ? input.sourceUrl.trim() : null;
      const sourceLabel = typeof input.sourceLabel === "string" && input.sourceLabel.trim() ? input.sourceLabel.trim() : null;
      if (!title || title.length > 200 || !content || content.length > 50_000 || !category || category.length > 80 || !visibility) {
        return error("INVALID_KNOWLEDGE_DOCUMENT", "Provide a title (1–200 characters), content (1–50,000 characters), category (1–80 characters), and visibility of private or organization.", 400, requestId);
      }
      if (sourceLabel && sourceLabel.length > 160) {
        return error("INVALID_SOURCE_LABEL", "The source label must be 160 characters or fewer.", 400, requestId);
      }
      if (sourceUrl) {
        try {
          const parsed = new URL(sourceUrl);
          if (!["http:", "https:"].includes(parsed.protocol) || sourceUrl.length > 2_048) throw new Error("invalid");
        } catch {
          return error("INVALID_SOURCE_URL", "The source URL must be a valid HTTP or HTTPS URL.", 400, requestId);
        }
      }

      const decision = evaluatePolicy({ actorId: member.id, role: member.role, action: "knowledge.update" });
      if (decision.effect !== "allow") {
        return error("POLICY_DENIED", decision.reason, 403, requestId);
      }
      const existing = await env.DB.prepare(
        `SELECT id, project_id AS projectId, created_by AS createdBy, visibility, revision
           FROM knowledge_documents WHERE id = ? AND organization_id = ?`
      ).bind(documentId, member.organizationId).first<{ id: string; projectId: string | null; createdBy: string | null; visibility: string; revision: number }>();
      if (!existing || (existing.visibility === "private" && existing.createdBy !== member.id && member.role !== "owner" && member.role !== "admin")) {
        return error("DOCUMENT_NOT_FOUND", "The knowledge document was not found or is not accessible.", 404, requestId);
      }
      if (existing.visibility === "project" && existing.projectId && !(await projectAccessAllowed(env, member.organizationId, existing.projectId, member, "write"))) return error("DOCUMENT_NOT_FOUND", "The knowledge document was not found or is not accessible.", 404, requestId);
      const projectId = visibility === "project"
        ? (typeof input.projectId === "string" && input.projectId.trim() ? input.projectId.trim() : existing.projectId)
        : null;
      if ((visibility === "project") !== Boolean(projectId)) return error("INVALID_PROJECT_VISIBILITY", "Project visibility requires an accessible project.", 400, requestId);
      if (projectId) {
        const project = await env.DB.prepare("SELECT id FROM projects WHERE id = ? AND organization_id = ?").bind(projectId, member.organizationId).first<{ id: string }>();
        if (!project || !(await projectAccessAllowed(env, member.organizationId, projectId, member, "write"))) return error("PROJECT_ACCESS_DENIED", "You do not have permission to save knowledge in this project.", 403, requestId);
      }
      if (existing.revision !== expectedRevision) {
        return error("REVISION_CONFLICT", "The document changed since you opened it. Reload before editing.", 409, requestId);
      }

      const newRevision = expectedRevision + 1;
      const results = await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO knowledge_revisions
            (id, organization_id, document_id, revision, title, content, changed_by)
           SELECT ?, organization_id, id, revision, title, content, ?
             FROM knowledge_documents
            WHERE id = ? AND organization_id = ? AND revision = ?`
        ).bind(crypto.randomUUID(), member.id, documentId, member.organizationId, expectedRevision),
        env.DB.prepare(
          `UPDATE knowledge_documents
              SET project_id = ?, title = ?, content = ?, category = ?, visibility = ?, source_url = ?, source_label = ?,
                  updated_by = ?, revision = revision + 1,
                  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
            WHERE id = ? AND organization_id = ? AND revision = ?`
        ).bind(projectId, title, content, category, visibility, sourceUrl, sourceLabel, member.id, documentId, member.organizationId, expectedRevision),
        env.DB.prepare(
          `INSERT INTO audit_events
            (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
           SELECT ?, ?, 'member', ?, 'knowledge.update', 'knowledge_document', ?, 'allowed', ?, ?
             WHERE changes() = 1`
        ).bind(crypto.randomUUID(), member.organizationId, member.id, documentId, requestId, JSON.stringify({ fromRevision: expectedRevision, toRevision: newRevision })),
      ]);
      if (results[1]?.meta.changes !== 1) {
        return error("REVISION_CONFLICT", "The document changed before the update could be saved. Reload and retry.", 409, requestId);
      }
      return json({ document: { id: documentId, projectId, title, content, category, visibility, sourceUrl, sourceLabel, revision: newRevision } }, 200, requestId);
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
        if (!(await projectAccessAllowed(env, member.organizationId, projectId, member, "write"))) return error("PROJECT_ACCESS_DENIED", "You do not have permission to create tasks in this project.", 403, requestId);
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
      try {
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
      } catch {
        const concurrent = await env.DB.prepare(
          "SELECT id, request_hash AS requestHash FROM tasks WHERE organization_id = ? AND idempotency_key = ?"
        ).bind(member.organizationId, idempotencyKey).first<{ id: string; requestHash: string | null }>();
        if (concurrent) {
          if (concurrent.requestHash !== requestHash) {
            return error("IDEMPOTENCY_CONFLICT", "This idempotency key was already used for a different task request.", 409, requestId);
          }
          return json({ task: { id: concurrent.id }, replayed: true }, 200, requestId);
        }
        throw new Error("The task could not be saved.");
      }

      return json({ task: { id: taskId, title, description, status: "draft", priority, projectId } }, 201, requestId);
    }

    if ((url.pathname === "/api/decisions" || url.pathname === "/api/lessons") && request.method === "POST") {
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) {
        return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      }
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
        return error("CONTENT_TYPE_REQUIRED", "Send knowledge data as application/json.", 415, requestId);
      }
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 32_768) {
        return error("BODY_TOO_LARGE", "The knowledge record exceeds the 32 KB limit.", 413, requestId);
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
      const projectId = typeof input.projectId === "string" && input.projectId.trim() ? input.projectId.trim() : null;
      if (!title || title.length > 200) {
        return error("INVALID_TITLE", "Title is required and must be 200 characters or fewer.", 400, requestId);
      }
      if (projectId) {
        const project = await env.DB.prepare(
          "SELECT id FROM projects WHERE id = ? AND organization_id = ?"
        ).bind(projectId, member.organizationId).first<{ id: string }>();
        if (!project) return error("PROJECT_NOT_FOUND", "The selected project does not exist in this organization.", 404, requestId);
        if (!(await projectAccessAllowed(env, member.organizationId, projectId, member, "write"))) return error("PROJECT_ACCESS_DENIED", "You do not have permission to add knowledge records to this project.", 403, requestId);
      }

      const isDecision = url.pathname === "/api/decisions";
      const decision = evaluatePolicy({ actorId: member.id, role: member.role, action: isDecision ? "knowledge.create" : "knowledge.create" });
      if (decision.effect !== "allow") {
        return error("POLICY_DENIED", decision.reason, 403, requestId);
      }
      const id = crypto.randomUUID();
      if (isDecision) {
        const decisionText = typeof input.decision === "string" ? input.decision.trim() : "";
        const rationale = typeof input.rationale === "string" ? input.rationale.trim() : "";
        if (!decisionText || decisionText.length > 12_000 || rationale.length > 12_000) {
          return error("INVALID_DECISION", "Decision text is required (max 12,000 characters); rationale must be 12,000 characters or fewer.", 400, requestId);
        }
        await env.DB.batch([
          env.DB.prepare(
            `INSERT INTO decisions (id, organization_id, project_id, title, decision, rationale, status, decided_by)
             VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`
          ).bind(id, member.organizationId, projectId, title, decisionText, rationale, member.id),
          env.DB.prepare(
            `INSERT INTO audit_events
              (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
             VALUES (?, ?, 'member', ?, 'knowledge.decision.create', 'decision', ?, 'allowed', ?, ?)`
          ).bind(crypto.randomUUID(), member.organizationId, member.id, id, requestId, JSON.stringify({ projectId })),
        ]);
        return json({ decision: { id, projectId, title, decision: decisionText, rationale, status: "active" } }, 201, requestId);
      }

      const lesson = typeof input.lesson === "string" ? input.lesson.trim() : "";
      const sourceTaskId = typeof input.sourceTaskId === "string" && input.sourceTaskId.trim() ? input.sourceTaskId.trim() : null;
      if (!lesson || lesson.length > 12_000) {
        return error("INVALID_LESSON", "Lesson text is required and must be 12,000 characters or fewer.", 400, requestId);
      }
      if (sourceTaskId) {
        const task = await env.DB.prepare(
          "SELECT id FROM tasks WHERE id = ? AND organization_id = ?"
        ).bind(sourceTaskId, member.organizationId).first<{ id: string }>();
        if (!task) return error("SOURCE_TASK_NOT_FOUND", "The source task does not exist in this organization.", 404, requestId);
        if (!(await taskProjectAccessAllowed(env, member.organizationId, sourceTaskId, member, "read"))) return error("PROJECT_ACCESS_DENIED", "You do not have access to the source task's project.", 403, requestId);
      }
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO lessons (id, organization_id, project_id, title, lesson, source_task_id, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).bind(id, member.organizationId, projectId, title, lesson, sourceTaskId, member.id),
        env.DB.prepare(
          `INSERT INTO audit_events
            (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json)
           VALUES (?, ?, 'member', ?, 'knowledge.lesson.create', 'lesson', ?, 'allowed', ?, ?)`
        ).bind(crypto.randomUUID(), member.organizationId, member.id, id, requestId, JSON.stringify({ projectId, sourceTaskId })),
      ]);
      return json({ lesson: { id, projectId, title, lesson, sourceTaskId } }, 201, requestId);
    }

    if (url.pathname === "/api/retention-policies" && request.method === "GET") {
      if (member.role !== "owner") return error("POLICY_DENIED", "Only the workspace owner may view retention settings.", 403, requestId);
      const policies = await env.DB.prepare(
        "SELECT record_type AS recordType, retention_days AS retentionDays, updated_at AS updatedAt FROM retention_policies WHERE organization_id = ? ORDER BY record_type"
      ).bind(member.organizationId).all();
      return json({ items: policies.results }, 200, requestId);
    }

    if (url.pathname === "/api/retention-policies" && request.method === "PUT") {
      if (member.role !== "owner") return error("POLICY_DENIED", "Only the workspace owner may change retention settings.", 403, requestId);
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return error("CONTENT_TYPE_REQUIRED", "Send retention settings as application/json.", 415, requestId);
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 1_024) return error("BODY_TOO_LARGE", "The retention policy request exceeds the 1 KB limit.", 413, requestId);
      let parsed: unknown;
      try { parsed = JSON.parse(rawBody); } catch {
        return error("INVALID_BODY", "The request body must contain valid JSON.", 400, requestId);
      }
      const policy = validateRetentionPolicyInput(parsed);
      if (!policy) return error("INVALID_RETENTION_POLICY", "Choose notifications or metric_snapshots and a retention period from 1 to 3650 days.", 400, requestId);
      const auditId = crypto.randomUUID();
      const results = await env.DB.batch([
        env.DB.prepare(`INSERT INTO retention_policies
          (organization_id, record_type, retention_days, updated_by)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(organization_id, record_type) DO UPDATE SET
            retention_days = excluded.retention_days,
            updated_by = excluded.updated_by,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
          .bind(member.organizationId, policy.recordType, policy.retentionDays, member.id),
        env.DB.prepare(`INSERT INTO audit_events
          (id, organization_id, actor_type, actor_id, action, target_type, target_id,
           outcome, correlation_id, metadata_json)
          VALUES (?, ?, 'member', ?, 'retention.policy.updated', 'retention_policy',
                  ?, 'allowed', ?, ?)`)
          .bind(auditId, member.organizationId, member.id, policy.recordType, requestId,
            JSON.stringify({ retentionDays: policy.retentionDays })),
      ]);
      if (results[0]?.meta?.changes !== 1 || results[1]?.meta?.changes !== 1) {
        return error("RETENTION_POLICY_WRITE_FAILED", "The retention policy and audit record could not both be saved.", 500, requestId);
      }
      return json({ policy, updated: true }, 200, requestId);
    }

    const retentionPolicyDeleteMatch = url.pathname.match(/^\/api\/retention-policies\/([^/]+)$/);
    if (retentionPolicyDeleteMatch && request.method === "DELETE") {
      if (member.role !== "owner") return error("POLICY_DENIED", "Only the workspace owner may remove retention settings.", 403, requestId);
      const expectedOrigin = env.APP_ORIGIN || url.origin;
      if (request.headers.get("origin") !== expectedOrigin) return error("ORIGIN_REJECTED", "Cross-origin state changes are not allowed.", 403, requestId);
      let recordType: string;
      try { recordType = decodeURIComponent(retentionPolicyDeleteMatch[1]!); } catch {
        return error("INVALID_RETENTION_POLICY", "The retention record type is invalid.", 400, requestId);
      }
      if (recordType !== "notifications" && recordType !== "metric_snapshots") return error("INVALID_RETENTION_POLICY", "The retention record type is not allowlisted.", 400, requestId);
      const auditId = crypto.randomUUID();
      const results = await env.DB.batch([
        env.DB.prepare("DELETE FROM retention_policies WHERE organization_id = ? AND record_type = ? RETURNING record_type")
          .bind(member.organizationId, recordType),
        env.DB.prepare(`INSERT INTO audit_events
          (id, organization_id, actor_type, actor_id, action, target_type, target_id,
           outcome, correlation_id, metadata_json)
          SELECT ?, ?, 'member', ?, 'retention.policy.removed', 'retention_policy',
                 ?, 'allowed', ?, '{}'
          WHERE changes() = 1`)
          .bind(auditId, member.organizationId, member.id, recordType, requestId),
      ]);
      if ((results[0]?.results?.length ?? 0) !== 1) return error("RETENTION_POLICY_NOT_FOUND", "The retention policy was not found.", 404, requestId);
      if (results[1]?.meta?.changes !== 1) return error("RETENTION_POLICY_WRITE_FAILED", "The retention policy was removed but its audit record could not be written.", 500, requestId);
      return json({ recordType, removed: true }, 200, requestId);
    }

    // Export requests create approval records only; this route never executes an export.
    if (url.pathname === "/api/data-exports" && request.method === "GET") {
      if (member.role !== "owner" && member.role !== "admin") return error("POLICY_DENIED", "Only workspace owners and administrators may view export requests.", 403, requestId);
      const jobs = await env.DB.prepare(`SELECT id, status, format, include_private AS includePrivate, expires_at AS expiresAt, created_at AS createdAt FROM data_export_jobs WHERE organization_id = ? ORDER BY created_at DESC LIMIT 50`).bind(member.organizationId).all();
      return json({ items: jobs.results }, 200, requestId);
    }

    if (url.pathname === "/api/data-exports" && request.method === "POST") {
      if (member.role !== "owner" && member.role !== "admin") return error("POLICY_DENIED", "Only workspace owners and administrators may request an export.", 403, requestId);
      if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return error("CONTENT_TYPE_REQUIRED", "Send export requests as application/json.", 415, requestId);
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 1_024) return error("BODY_TOO_LARGE", "The export request exceeds the 1 KB limit.", 413, requestId);
      let input: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(rawBody);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return error("INVALID_BODY", "The request body must be a JSON object.", 400, requestId);
        input = parsed as Record<string, unknown>;
      } catch {
        return error("INVALID_BODY", "The request body must contain valid JSON.", 400, requestId);
      }
      const format = input.format === undefined ? "json" : input.format;
      const includePrivate = input.includePrivate === true;
      if ((format !== "json" && format !== "csv") || Object.keys(input).some((key) => !["format", "includePrivate"].includes(key)) || (input.includePrivate !== undefined && typeof input.includePrivate !== "boolean")) {
        return error("INVALID_EXPORT_OPTIONS", "Choose json or csv and an optional boolean includePrivate value.", 400, requestId);
      }
      const jobId = crypto.randomUUID();
      const approvalId = crypto.randomUUID();
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO data_export_jobs (id, organization_id, requested_by, format, include_private) VALUES (?, ?, ?, ?, ?)`).bind(jobId, member.organizationId, member.id, format, includePrivate ? 1 : 0),
        env.DB.prepare(`INSERT INTO approval_requests (id, organization_id, requested_by_type, requested_by_id, action_type, target_type, target_id, summary, risk_level, status, expires_at) VALUES (?, ?, 'member', ?, 'data.export', 'data_export_job', ?, ?, 'high', 'pending', datetime('now', '+7 days'))`).bind(approvalId, member.organizationId, member.id, jobId, `Approve workspace data export (${format}).`),
        env.DB.prepare(`INSERT INTO audit_events (id, organization_id, actor_type, actor_id, action, target_type, target_id, outcome, correlation_id, metadata_json) VALUES (?, ?, 'member', ?, 'data.export.request', 'data_export_job', ?, 'allowed', ?, ?)`).bind(crypto.randomUUID(), member.organizationId, member.id, jobId, requestId, JSON.stringify({ format, includePrivate, approvalId, executionEnabled: false })),
      ]);
      return json({ job: { id: jobId, status: "pending", format, includePrivate, approvalId, executionEnabled: false } }, 201, requestId);
    }

    const automationRunCancelMatch = url.pathname.match(/^\/api\/automations\/([^/]+)\/runs\/([^/]+)\/cancel$/);
    if (automationRunCancelMatch && request.method === "POST") {
      const decision = evaluatePolicy({ actorId: member.id, role: member.role, action: "automation.manage" });
      if (decision.effect !== "allow") {
        return error("POLICY_DENIED", decision.reason, 403, requestId);
      }
      const automationId = decodeURIComponent(automationRunCancelMatch[1]!);
      const runId = decodeURIComponent(automationRunCancelMatch[2]!);
      if (!automationId || automationId.length > 128 || !runId || runId.length > 128) {
        return error("INVALID_AUTOMATION_RUN_ID", "The automation or run identifier is invalid.", 400, requestId);
      }
      const run = await env.DB.prepare(
        "SELECT id FROM automation_runs WHERE id = ? AND automation_id = ? AND organization_id = ? AND status = 'pending'"
      ).bind(runId, automationId, member.organizationId).first<{ id: string }>();
      if (!run) {
        return error("PENDING_AUTOMATION_RUN_NOT_FOUND", "The pending run does not exist in this organization or has already started.", 404, requestId);
      }
      const cancelled = await cancelPendingAutomationRun(
        env.DB as unknown as AutomationRunDatabase, member.organizationId, runId, member.id,
      );
      if (!cancelled) {
        return error("AUTOMATION_RUN_CANCEL_CONFLICT", "The run could not be cancelled because its state changed.", 409, requestId);
      }
      return json({ run: { id: runId, automationId, status: "cancelled" } }, 200, requestId);
    }

    const automationRunsMatch = url.pathname.match(/^\/api\/automations\/([^/]+)\/runs$/);
    if (automationRunsMatch && request.method === "GET") {
      const decision = evaluatePolicy({ actorId: member.id, role: member.role, action: "automation.read" });
      if (decision.effect !== "allow") {
        return error("POLICY_DENIED", decision.reason, 403, requestId);
      }
      const automationId = decodeURIComponent(automationRunsMatch[1]!);
      if (!automationId || automationId.length > 128) {
        return error("INVALID_AUTOMATION_ID", "The automation identifier is invalid.", 400, requestId);
      }
      const automation = await env.DB.prepare(
        "SELECT id FROM automations WHERE id = ? AND organization_id = ?"
      ).bind(automationId, member.organizationId).first<{ id: string }>();
      if (!automation) {
        return error("AUTOMATION_NOT_FOUND", "The automation does not exist in this organization.", 404, requestId);
      }
      const rawLimit = Number(url.searchParams.get("limit") || "25");
      if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100) {
        return error("INVALID_LIMIT", "The limit must be an integer between 1 and 100.", 400, requestId);
      }
      const runs = await env.DB.prepare(
        `SELECT r.id, r.automation_id AS automationId, r.status,
                r.result_summary AS resultSummary, r.error_code AS errorCode,
                r.started_at AS startedAt, r.finished_at AS finishedAt, r.created_at AS createdAt
           FROM automation_runs r
           INNER JOIN automations a
             ON a.id = r.automation_id AND a.organization_id = r.organization_id
          WHERE r.organization_id = ? AND r.automation_id = ?
          ORDER BY r.created_at DESC LIMIT ?`
      ).bind(member.organizationId, automationId, rawLimit).all();
      return json({ items: runs.results }, 200, requestId);
    }

    const listRoutes = [
      ["/api/agents", "agents"],
      ["/api/projects", "projects"],
      ["/api/tasks", "tasks"],
      ["/api/knowledge", "knowledge_documents"],
      ["/api/approvals", "approval_requests"],
      ["/api/conversations", "conversations"],
      ["/api/automations", "automations"],
      ["/api/decisions", "decisions"],
      ["/api/lessons", "lessons"],
    ] as const;

    for (const [path, table] of listRoutes) {
      if (url.pathname === path && request.method === "GET") {
        const limitParam = Number(url.searchParams.get("limit") || "50");
        const action = table === "agents" ? "agent.read"
          : table === "projects" ? "project.read"
          : table === "tasks" ? "task.read"
          : table === "knowledge_documents" ? "knowledge.read"
          : table === "conversations" ? "conversation.read"
          : table === "automations" ? "automation.read"
          : table === "decisions" || table === "lessons" ? "knowledge.read" : "approval.read";
        const decision = evaluatePolicy({ actorId: member.id, role: member.role, action });
        if (decision.effect !== "allow") {
          return error("POLICY_DENIED", decision.reason, 403, requestId);
        }
        const items = await listForOrganization(env, table, member.organizationId, member.id, member.role, limitParam);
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
    try {
      const response = await route(request, env, ctx);
      return cors(request, response, env);
    } catch (cause) {
      const requestId = crypto.randomUUID();
      console.error(JSON.stringify({
        event: "unhandled_request_error",
        requestId,
        errorName: cause instanceof Error ? cause.name : "UnknownError",
      }));
      return cors(request, error("INTERNAL_ERROR", "The request could not be completed.", 500, requestId), env);
    }
  },
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const taskExecutionEnabled = env.TASK_EXECUTION_ENABLED === "true";
    const taskMaintenanceEnabled = env.TASK_MAINTENANCE_ENABLED === "true";
    const automationSchedulerEnabled = env.AUTOMATION_SCHEDULER_ENABLED === "true";
    const automationRunRecoveryEnabled = env.AUTOMATION_RUN_RECOVERY_ENABLED === "true";
    const dataRetentionEnabled = env.DATA_RETENTION_ENABLED === "true";
    if (!taskExecutionEnabled && !taskMaintenanceEnabled && !automationSchedulerEnabled && !automationRunRecoveryEnabled && !dataRetentionEnabled) return;
    ctx.waitUntil((async () => {
      if (taskExecutionEnabled) {
        try {
          const organizations = await env.DB.prepare(
            "SELECT id FROM organizations WHERE status = 'active' ORDER BY id LIMIT 50"
          ).all<{ id: string }>();
          let claimed = 0;
          let completed = 0;
          let failed = 0;
          let leaseLost = 0;
          let organizationFailures = 0;
          for (const organization of organizations.results || []) {
            try {
              const result = await runTaskExecutionTick(
                env.DB, organization.id, "auxqent-ai-office-task-worker", new Date().toISOString(), 5,
              );
              claimed += result.claimed;
              completed += result.completed;
              failed += result.failed;
              leaseLost += result.leaseLost;
            } catch {
              organizationFailures += 1;
            }
          }
          console.log(JSON.stringify({
            event: "typed_task_execution",
            organizationsChecked: organizations.results?.length || 0,
            claimed, completed, failed, leaseLost, organizationFailures,
            allowedAction: "artifact.create_text",
          }));
        } catch (cause) {
          console.error(JSON.stringify({ event: "typed_task_execution_error", errorName: cause instanceof Error ? cause.name : "UnknownError" }));
        }
      }
      if (taskMaintenanceEnabled) {
        try {
          const organizations = await env.DB.prepare(
            "SELECT id FROM organizations WHERE status = 'active' ORDER BY id LIMIT 50"
          ).all<{ id: string }>();
          const db = env.DB as unknown as TaskQueueDatabase;
          let recovered = 0;
          let promoted = 0;
          let failures = 0;
          for (const organization of organizations.results || []) {
            try {
              recovered += await recoverExpiredTaskLeases(db, organization.id);
              promoted += await promoteDueRetries(db, organization.id);
            } catch {
              failures += 1;
            }
          }
          console.log(JSON.stringify({
            event: "task_queue_maintenance",
            organizationsChecked: organizations.results?.length || 0,
            leasesRecovered: recovered,
            retriesPromoted: promoted,
            organizationFailures: failures,
          }));
        } catch (cause) {
          console.error(JSON.stringify({ event: "task_queue_maintenance_error", errorName: cause instanceof Error ? cause.name : "UnknownError" }));
        }
      }
      if (automationSchedulerEnabled) {
        try {
          const result = await scheduleDueAutomations(env.DB as unknown as AutomationSchedulerDatabase);
          console.log(JSON.stringify({ event: "automation_schedule_tick", ...result, executionEnabled: false }));
        } catch (cause) {
          console.error(JSON.stringify({ event: "automation_schedule_error", errorName: cause instanceof Error ? cause.name : "UnknownError" }));
        }
      }
      if (automationRunRecoveryEnabled) {
        try {
          const organizations = await env.DB.prepare(
            "SELECT id FROM organizations WHERE status = 'active' ORDER BY id LIMIT 50"
          ).all<{ id: string }>();
          const db = env.DB as unknown as AutomationRunDatabase;
          let recovered = 0;
          let failures = 0;
          for (const organization of organizations.results || []) {
            try {
              recovered += await recoverExpiredAutomationRuns(db, organization.id);
            } catch {
              failures += 1;
            }
          }
          console.log(JSON.stringify({
            event: "automation_run_recovery",
            organizationsChecked: organizations.results?.length || 0,
            runsRecovered: recovered,
            organizationFailures: failures,
            executionEnabled: false,
          }));
        } catch (cause) {
          console.error(JSON.stringify({ event: "automation_run_recovery_error", errorName: cause instanceof Error ? cause.name : "UnknownError" }));
        }
      }
      if (dataRetentionEnabled) {
        try {
          const organizations = await env.DB.prepare(
            "SELECT id FROM organizations WHERE status = 'active' ORDER BY id LIMIT 50"
          ).all<{ id: string }>();
          const db = env.DB as unknown as RetentionDatabase;
          let deleted = 0;
          let audits = 0;
          let skipped = 0;
          let failures = 0;
          for (const organization of organizations.results || []) {
            try {
              const result = await purgeExpiredRetentionData(db, organization.id);
              deleted += result.recordsDeleted;
              audits += result.auditEventsWritten;
              skipped += result.skippedPolicies;
            } catch {
              failures += 1;
            }
          }
          console.log(JSON.stringify({
            event: "retention_cleanup",
            organizationsChecked: organizations.results?.length || 0,
            recordsDeleted: deleted,
            auditEventsWritten: audits,
            skippedPolicies: skipped,
            organizationFailures: failures,
          }));
        } catch (cause) {
          console.error(JSON.stringify({ event: "retention_cleanup_error", errorName: cause instanceof Error ? cause.name : "UnknownError" }));
        }
      }
    })());
  }
};
