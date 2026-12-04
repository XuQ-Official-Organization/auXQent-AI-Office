import { beforeEach, describe, expect, it, vi } from "vitest";

const authState = vi.hoisted(() => ({
  member: {
    id: "member-1",
    email: "owner@example.test",
    displayName: "Workspace Owner",
    organizationId: "org-1",
    organizationName: "aûXQént AI Office",
    role: "owner" as const,
  },
}));

vi.mock("../src/auth", () => ({
  requireMember: vi.fn(async () => authState.member),
  verifyAccessIdentity: vi.fn(),
  AuthError: class AuthError extends Error {
    code = "AUTH_INVALID";
  },
}));

import worker from "../src/index";

const env = {
  APP_ORIGIN: "https://office.example.test",
} as never;

const context = {
  waitUntil() {},
  passThroughOnException() {},
} as never;

describe("HTTP API boundary", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns the authenticated member and active tenant", async () => {
    const response = await worker.fetch(
      new Request("https://office.example.test/api/me"),
      env,
      context,
    );
    expect(response.status).toBe(200);
    const body = await response.json() as { member: typeof authState.member };
    expect(body.member.id).toBe("member-1");
    expect(body.member.organizationId).toBe("org-1");
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("lists retention policies only for the authenticated owner organization", async () => {
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const database = {
      prepare(sql: string) {
        const query = {
          sql,
          bind(...values: unknown[]) { statements.push({ sql, values }); return query; },
          async all() { return { results: [{ recordType: "notifications", retentionDays: 30 }] }; },
          async first() { return null; },
          async run() { return { meta: { changes: 0 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/retention-policies"),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(200);
    expect(statements[0]?.sql).toContain("FROM retention_policies");
    expect(statements[0]?.sql).toContain("organization_id = ?");
    expect(statements[0]?.values).toContain("org-1");
    const body = await response.json() as { items: Array<{ recordType: string; retentionDays: number }> };
    expect(body.items[0]).toEqual({ recordType: "notifications", retentionDays: 30 });
  });

  it("denies administrators access to owner-only retention settings", async () => {
    const { requireMember } = await import("../src/auth");
    vi.mocked(requireMember).mockResolvedValueOnce({ ...authState.member, role: "admin" });
    const response = await worker.fetch(
      new Request("https://office.example.test/api/retention-policies"),
      env,
      context,
    );
    expect(response.status).toBe(403);
    const body = await response.json() as { error: { code: string } };
    expect(body.error.code).toBe("POLICY_DENIED");
  });

  it("allows the owner to upsert an allowlisted retention policy with an audit record", async () => {
    const statements: string[] = [];
    const batches: string[][] = [];
    const database = {
      prepare(sql: string) {
        const query = {
          sql,
          bind() { return query; },
          async first() { return sql.includes("INSERT INTO api_rate_limits") ? { requestCount: 1 } : null; },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 1 } }; },
        };
        statements.push(sql);
        return query;
      },
      async batch(queries: Array<{ sql?: string }>) {
        batches.push(queries.map(query => query.sql || ""));
        return [{ meta: { changes: 1 } }, { meta: { changes: 1 } }];
      },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/retention-policies", {
        method: "PUT",
        headers: { origin: "https://office.example.test", "content-type": "application/json" },
        body: JSON.stringify({ recordType: "notifications", retentionDays: 45 }),
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(200);
    expect(batches[0]?.[0]).toContain("INSERT INTO retention_policies");
    expect(batches[0]?.[1]).toContain("retention.policy.updated");
    const body = await response.json() as { policy: { recordType: string; retentionDays: number } };
    expect(body.policy).toEqual({ recordType: "notifications", retentionDays: 45 });
  });

  it("rejects unknown retention record types before writing policy data", async () => {
    const batch = vi.fn();
    const database = {
      prepare(sql: string) {
        return {
          sql,
          bind() { return this; },
          async first() { return sql.includes("INSERT INTO api_rate_limits") ? { requestCount: 1 } : null; },
        };
      },
      batch,
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/retention-policies", {
        method: "PUT",
        headers: { origin: "https://office.example.test", "content-type": "application/json" },
        body: JSON.stringify({ recordType: "audit_events", retentionDays: 1 }),
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(400);
    expect(batch).not.toHaveBeenCalled();
  });

  it("allows the owner to remove an existing retention policy with a conditional audit record", async () => {
    const batches: string[][] = [];
    const database = {
      prepare(sql: string) {
        return {
          sql,
          bind() { return this; },
          async first() { return sql.includes("INSERT INTO api_rate_limits") ? { requestCount: 1 } : null; },
        };
      },
      async batch(queries: Array<{ sql?: string }>) {
        batches.push(queries.map(query => query.sql || ""));
        return [
          { results: [{ record_type: "notifications" }], meta: { changes: 1 } },
          { meta: { changes: 1 } },
        ];
      },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/retention-policies/notifications", {
        method: "DELETE",
        headers: { origin: "https://office.example.test" },
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(200);
    expect(batches[0]?.[0]).toContain("DELETE FROM retention_policies");
    expect(batches[0]?.[1]).toContain("retention.policy.removed");
  });

  it("rejects cross-origin organization mutations before database access", async () => {
    const response = await worker.fetch(
      new Request("https://office.example.test/api/organization", {
        method: "PATCH",
        headers: {
          origin: "https://attacker.example",
          "content-type": "application/json",
        },
        body: JSON.stringify({ name: "Changed Workspace", expectedRevision: 1 }),
      }),
      env,
      context,
    );
    expect(response.status).toBe(403);
    const body = await response.json() as { error: { code: string } };
    expect(body.error.code).toBe("ORIGIN_REJECTED");
  });

  it("rejects every cross-origin state-changing method before authentication or database access", async () => {
    const { requireMember } = await import("../src/auth");
    const memberLookup = vi.mocked(requireMember);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
      const response = await worker.fetch(
        new Request("https://office.example.test/api/future-route", {
          method,
          headers: {
            origin: "https://attacker.example",
            ...(method === "POST" || method === "PUT" || method === "PATCH"
              ? { "content-type": "application/json" }
              : {}),
          },
          ...(method === "POST" || method === "PUT" || method === "PATCH"
            ? { body: JSON.stringify({ unexpected: true }) }
            : {}),
        }),
        env,
        context,
      );
      expect(response.status).toBe(403);
      const body = await response.json() as { error: { code: string } };
      expect(body.error.code).toBe("ORIGIN_REJECTED");
    }
    expect(memberLookup).not.toHaveBeenCalled();
  });

  it("scopes analytics queries to the authenticated organization", async () => {
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const database = {
      prepare(sql: string) {
        const query = {
          bind(...values: unknown[]) {
            statements.push({ sql, values });
            return query;
          },
          async first() { if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 }; return { total: 0, active: 0, open: 0, failed: 0, pending: 0 }; },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 1 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/analytics/overview"),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(200);
    expect(statements.length).toBe(7);
    for (const statement of statements) {
      expect(statement.sql).toContain("organization_id = ?");
      expect(statement.values).toContain("org-1");
    }
  });

  it("scopes monitoring checks and incident counts to the authenticated organization", async () => {
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const database = {
      prepare(sql: string) {
        const query = {
          bind(...values: unknown[]) {
            statements.push({ sql, values });
            return query;
          },
          async first() { if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 }; return sql.includes("SELECT 1 AS ok") ? { ok: 1 } : { count: 0 }; },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 1 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/monitoring"),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(200);
    expect(statements).toHaveLength(3);
    for (const statement of statements) {
      expect(statement.sql).toContain("organization_id = ?");
      expect(statement.values).toContain("org-1");
    }
  });

  it("applies project-membership visibility filters to project-linked list endpoints", async () => {
    for (const endpoint of ["/api/projects", "/api/tasks", "/api/knowledge", "/api/decisions", "/api/lessons"]) {
      let captured: { sql: string; values: unknown[] } | undefined;
      const database = {
        prepare(sql: string) {
          const query = {
            bind(...values: unknown[]) { captured = { sql, values }; return query; },
            async all() { return { results: [] }; },
            async first() { if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 }; return null; },
            async run() { return { meta: { changes: 0 } }; },
          };
          return query;
        },
        async batch() { return []; },
      };
      const response = await worker.fetch(
        new Request(`https://office.example.test${endpoint}`),
        { APP_ORIGIN: "https://office.example.test", DB: database } as never,
        context,
      );
      expect(response.status).toBe(200);
      expect(captured).toBeDefined();
      expect(captured!.sql).toContain("project_members");
      expect(captured!.sql).toContain("organization_id = ?");
      expect(captured!.values).toContain("org-1");
      expect(captured!.values).toContain("member-1");
    }
  });

  it("denies direct task artifact access when the member is not in the project", async () => {
    const { requireMember } = await import("../src/auth");
    vi.mocked(requireMember).mockResolvedValueOnce({ ...authState.member, role: "member" });
    const statements: string[] = [];
    const database = {
      prepare(sql: string) {
        const query = {
          bind() { statements.push(sql); return query; },
          async first() { if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 };
            if (sql.includes("SELECT CASE")) return { allowed: 0 };
            return { id: "task-1" };
          },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 0 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/tasks/task-1/artifacts"),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(403);
    const body = await response.json() as { error: { code: string } };
    expect(body.error.code).toBe("PROJECT_ACCESS_DENIED");
    expect(statements.some((sql) => sql.includes("project_members"))).toBe(true);
  });

  it("denies milestone reads when the member is not assigned to the project", async () => {
    const { requireMember } = await import("../src/auth");
    vi.mocked(requireMember).mockResolvedValueOnce({ ...authState.member, role: "member" });
    const statements: string[] = [];
    const database = {
      prepare(sql: string) {
        const query = {
          bind() { statements.push(sql); return query; },
          async first() { if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 };
            if (sql.includes("SELECT CASE")) return { allowed: 0 };
            return { id: "project-1" };
          },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 0 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/projects/project-1/milestones"),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(403);
    const body = await response.json() as { error: { code: string } };
    expect(body.error.code).toBe("PROJECT_ACCESS_DENIED");
    expect(statements.some((sql) => sql.includes("project_members"))).toBe(true);
  });

  it("denies task artifact writes to project viewers", async () => {
    const { requireMember } = await import("../src/auth");
    vi.mocked(requireMember).mockResolvedValueOnce({ ...authState.member, role: "member" });
    const statements: string[] = [];
    const database = {
      prepare(sql: string) {
        const query = {
          bind() { statements.push(sql); return query; },
          async first() { if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 };
            if (sql.includes("SELECT CASE")) return { allowed: 0 };
            return { id: "task-1" };
          },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 0 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/tasks/task-1/artifacts", {
        method: "POST",
        headers: { origin: "https://office.example.test", "content-type": "application/json" },
        body: JSON.stringify({ artifactType: "text", name: "Draft", textContent: "safe draft" }),
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(403);
    const body = await response.json() as { error: { code: string } };
    expect(body.error.code).toBe("PROJECT_ACCESS_DENIED");
    expect(statements.some((sql) => sql.includes("pm.role IN ('lead','contributor')"))).toBe(true);
  });

  it("denies project task creation for members without contributor access", async () => {
    const { requireMember } = await import("../src/auth");
    vi.mocked(requireMember).mockResolvedValueOnce({ ...authState.member, role: "member" });
    const statements: string[] = [];
    const database = {
      prepare(sql: string) {
        const query = {
          bind() { statements.push(sql); return query; },
          async first() { if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 };
            if (sql.includes("SELECT CASE")) return { allowed: 0 };
            return { id: "project-1" };
          },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 0 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/tasks", {
        method: "POST",
        headers: { origin: "https://office.example.test", "content-type": "application/json" },
        body: JSON.stringify({ title: "Restricted task", projectId: "project-1" }),
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(403);
    const body = await response.json() as { error: { code: string } };
    expect(body.error.code).toBe("PROJECT_ACCESS_DENIED");
    expect(statements.some((sql) => sql.includes("project_members"))).toBe(true);
  });

  it("hides project knowledge revisions from non-members", async () => {
    const { requireMember } = await import("../src/auth");
    vi.mocked(requireMember).mockResolvedValueOnce({ ...authState.member, role: "member" });
    const database = {
      prepare(sql: string) {
        const query = {
          bind() { return query; },
          async first() { if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 };
            if (sql.includes("SELECT CASE")) return { allowed: 0 };
            return { id: "doc-1", projectId: "project-1", createdBy: "other-member", visibility: "project" };
          },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 0 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/knowledge/doc-1/revisions"),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(404);
    const body = await response.json() as { error: { code: string } };
    expect(body.error.code).toBe("DOCUMENT_NOT_FOUND");
  });

  it("denies project research creation without contributor access", async () => {
    const { requireMember } = await import("../src/auth");
    vi.mocked(requireMember).mockResolvedValueOnce({ ...authState.member, role: "member" });
    const database = {
      prepare(sql: string) {
        const query = {
          bind() { return query; },
          async first() { if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 };
            if (sql.includes("SELECT CASE")) return { allowed: 0 };
            return { id: "project-1" };
          },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 0 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/research", {
        method: "POST",
        headers: { origin: "https://office.example.test", "content-type": "application/json" },
        body: JSON.stringify({ title: "Project research", summary: "Evidence summary", visibility: "project", projectId: "project-1" }),
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(403);
    const body = await response.json() as { error: { code: string } };
    expect(body.error.code).toBe("PROJECT_ACCESS_DENIED");
  });

  it("denies project decision creation without contributor access", async () => {
    const { requireMember } = await import("../src/auth");
    vi.mocked(requireMember).mockResolvedValueOnce({ ...authState.member, role: "member" });
    const database = {
      prepare(sql: string) {
        const query = {
          bind() { return query; },
          async first() { if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 };
            if (sql.includes("SELECT CASE")) return { allowed: 0 };
            return { id: "project-1" };
          },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 0 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/decisions", {
        method: "POST",
        headers: { origin: "https://office.example.test", "content-type": "application/json" },
        body: JSON.stringify({ title: "Restricted decision", decision: "Use a controlled rollout", rationale: "Risk management", projectId: "project-1" }),
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(403);
    const body = await response.json() as { error: { code: string } };
    expect(body.error.code).toBe("PROJECT_ACCESS_DENIED");
  });

  it("denies project knowledge creation without contributor access", async () => {
    const { requireMember } = await import("../src/auth");
    vi.mocked(requireMember).mockResolvedValueOnce({ ...authState.member, role: "member" });
    const database = {
      prepare(sql: string) {
        const query = {
          bind() { return query; },
          async first() { if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 };
            if (sql.includes("SELECT CASE")) return { allowed: 0 };
            return { id: "project-1" };
          },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 0 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/knowledge", {
        method: "POST",
        headers: { origin: "https://office.example.test", "content-type": "application/json" },
        body: JSON.stringify({ title: "Project note", content: "Restricted project note", category: "notes", visibility: "project", projectId: "project-1" }),
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(403);
    const body = await response.json() as { error: { code: string } };
    expect(body.error.code).toBe("PROJECT_ACCESS_DENIED");
  });

  it("filters project knowledge search by membership and organization role", async () => {
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const database = {
      prepare(sql: string) {
        const query = {
          sql,
          bind(...values: unknown[]) { statements.push({ sql, values }); return query; },
          async first() { if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 }; return null; },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 0 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/knowledge/search?q=project"),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(200);
    expect(statements).toHaveLength(1);
    expect(statements[0]!.sql).toContain("project_members");
    expect(statements[0]!.sql).toContain("knowledge_documents.project_id");
    expect(statements[0]!.values).toContain("org-1");
    expect(statements[0]!.values).toContain("member-1");
    expect(statements[0]!.values).toContain("owner");
  });

  it("filters project conversations from non-members in the conversation list", async () => {
    const { requireMember } = await import("../src/auth");
    vi.mocked(requireMember).mockResolvedValueOnce({ ...authState.member, role: "member" });
    let captured: { sql: string; values: unknown[] } | undefined;
    const database = {
      prepare(sql: string) {
        const query = {
          bind(...values: unknown[]) { captured = { sql, values }; return query; },
          async first() { if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 }; return null; },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 0 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/conversations"),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(200);
    expect(captured?.sql).toContain("project_members");
    expect(captured?.sql).toContain("conversation_participants");
    expect(captured?.values).toContain("member");
    expect(captured?.values).toContain("member-1");
  });

  it("does not expose an authenticated tenant endpoint without a member session", async () => {
    const { requireMember } = await import("../src/auth");
    vi.mocked(requireMember).mockRejectedValueOnce(new Error("no session"));
    const response = await worker.fetch(
      new Request("https://office.example.test/api/me"),
      env,
      context,
    );
    expect(response.status).toBe(503);
  });

  it("returns tenant-scoped task attempt history to authorized project readers", async () => {
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const attempts = [{ id: "attempt-1", attemptNumber: 1, status: "failed", errorCode: "TEST_FAILURE" }];
    const database = {
      prepare(sql: string) {
        const query = {
          sql,
          bind(...values: unknown[]) { statements.push({ sql, values }); return query; },
          async first() { if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 }; return { id: "task-1" }; },
          async all() { return { results: attempts }; },
          async run() { return { meta: { changes: 0 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/tasks/task-1/attempts"),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(200);
    const body = await response.json() as { taskId: string; attempts: typeof attempts };
    expect(body.taskId).toBe("task-1");
    expect(body.attempts).toEqual(attempts);
    expect(statements).toHaveLength(2);
    expect(statements[0]!.sql).toContain("organization_id = ?");
    expect(statements[0]!.values).toEqual(["task-1", "org-1"]);
    expect(statements[1]!.sql).toContain("organization_id = ? AND task_id = ?");
    expect(statements[1]!.values).toEqual(["org-1", "task-1"]);
  });

  it("denies task attempt history for members outside the linked project", async () => {
    const { requireMember } = await import("../src/auth");
    vi.mocked(requireMember).mockResolvedValueOnce({ ...authState.member, role: "member" });
    const statements: string[] = [];
    const database = {
      prepare(sql: string) {
        const query = {
          bind() { statements.push(sql); return query; },
          async first() { if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 };
            if (sql.includes("SELECT CASE")) return { allowed: 0 };
            return { id: "task-1" };
          },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 0 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/tasks/task-1/attempts"),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(403);
    const body = await response.json() as { error: { code: string } };
    expect(body.error.code).toBe("PROJECT_ACCESS_DENIED");
    expect(statements.some((sql) => sql.includes("project_members"))).toBe(true);
  });


  it("returns only the authenticated member's tenant-scoped notifications and unread count", async () => {
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const notifications = [{ id: "notice-1", title: "Task updated", readAt: null }];
    const database = {
      prepare(sql: string) {
        const query = {
          bind(...values: unknown[]) { statements.push({ sql, values }); return query; },
          async all() { return { results: notifications }; },
          async first() { if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 }; return { count: 1 }; },
          async run() { return { meta: { changes: 1 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/notifications"),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(200);
    const body = await response.json() as { items: typeof notifications; unreadCount: number };
    expect(body.items).toEqual(notifications);
    expect(body.unreadCount).toBe(1);
    expect(statements).toHaveLength(2);
    for (const statement of statements) {
      expect(statement.sql).toContain("organization_id = ? AND member_id = ?");
      expect(statement.values).toEqual(["org-1", "member-1"]);
    }
  });

  it("marks a notification read only for its authenticated member and tenant", async () => {
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const database = {
      prepare(sql: string) {
        const query = {
          bind(...values: unknown[]) { statements.push({ sql, values }); return query; },
          async first() { if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 }; return null; },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 1 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/notifications/notice-1/read", {
        method: "POST",
        headers: { origin: "https://office.example.test" },
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(200);
    expect(statements).toHaveLength(2);
    expect(statements[0]!.sql).toContain("api_rate_limits");
    expect(statements[1]!.sql).toContain("organization_id = ? AND member_id = ?");
    expect(statements[1]!.values).toEqual(["notice-1", "org-1", "member-1"]);
  });

  it("denies participant changes by non-creator members and validates conversation scope before deletion", async () => {
    const { requireMember } = await import("../src/auth");
    for (const operation of ["add", "remove"] as const) {
      vi.mocked(requireMember).mockResolvedValueOnce({ ...authState.member, role: "member" });
      const statements: string[] = [];
      const database = {
        prepare(sql: string) {
          const query = {
            bind() { statements.push(sql); return query; },
            async first() { if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 };
              if (sql.includes("SELECT id, created_by AS createdBy")) {
                return { id: "conversation-1", createdBy: "another-member", projectId: null };
              }
              return null;
            },
            async all() { return { results: [] }; },
            async run() { return { meta: { changes: 1 } }; },
          };
          return query;
        },
        async batch() { return []; },
      };
      const request = operation === "add"
        ? new Request("https://office.example.test/api/conversations/conversation-1/participants", {
            method: "POST",
            headers: { origin: "https://office.example.test", "content-type": "application/json" },
            body: JSON.stringify({ memberId: "member-2" }),
          })
        : new Request("https://office.example.test/api/conversations/conversation-1/participants/member-2", {
            method: "DELETE",
            headers: { origin: "https://office.example.test" },
          });
      const response = await worker.fetch(
        request,
        { APP_ORIGIN: "https://office.example.test", DB: database } as never,
        context,
      );
      expect(response.status).toBe(403);
      const body = await response.json() as { error: { code: string } };
      expect(body.error.code).toBe("CONVERSATION_MANAGEMENT_DENIED");
      expect(statements.some((sql) => sql.startsWith("INSERT INTO conversation_participants") || sql.startsWith("DELETE FROM conversation_participants"))).toBe(false);
    }
  });

  it("applies the global CSRF origin gate to every state-changing API route", async () => {
    const response = await worker.fetch(
      new Request("https://office.example.test/api/future-mutation", {
        method: "POST",
        headers: {
          origin: "https://attacker.example",
          "content-type": "application/json",
        },
        body: JSON.stringify({ action: "mutate" }),
      }),
      env,
      context,
    );
    expect(response.status).toBe(403);
    const body = await response.json() as { error: { code: string } };
    expect(body.error.code).toBe("ORIGIN_REJECTED");
  });

  it("returns 429 and Retry-After when the durable mutation limiter denies a request", async () => {
    const statements: string[] = [];
    const database = {
      prepare(sql: string) {
        const query = {
          bind() { statements.push(sql); return query; },
          async first() { return null; },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 0 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/organization", {
        method: "PATCH",
        headers: { origin: "https://office.example.test", "content-type": "application/json" },
        body: JSON.stringify({ name: "Blocked update", expectedRevision: 1 }),
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
    const body = await response.json() as { error: { code: string } };
    expect(body.error.code).toBe("RATE_LIMITED");
    expect(statements).toHaveLength(1);
    expect(statements[0]).toContain("api_rate_limits");
  });

  it("returns automation run history only for an automation in the authenticated tenant", async () => {
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const database = {
      prepare(sql: string) {
        const query = {
          bind(...values: unknown[]) { statements.push({ sql, values }); return query; },
          async first() {
            if (sql.includes("SELECT id FROM automations")) return { id: "automation-1" };
            return null;
          },
          async all() {
            return { results: [{ id: "run-1", automationId: "automation-1", status: "failed" }] };
          },
          async run() { return { meta: { changes: 0 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/automations/automation-1/runs?limit=10"),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(200);
    const body = await response.json() as { items: Array<{ id: string }> };
    expect(body.items[0]!.id).toBe("run-1");
    expect(statements).toHaveLength(2);
    expect(statements[0]!.sql).toContain("organization_id = ?");
    expect(statements[0]!.values).toEqual(["automation-1", "org-1"]);
    expect(statements[1]!.sql).toContain("r.organization_id = ?");
    expect(statements[1]!.values).toEqual(["org-1", "automation-1", 10]);
  });

  it("does not disclose automation runs when the automation is outside the tenant", async () => {
    const database = {
      prepare() {
        const query = {
          bind() { return query; },
          async first() { return null; },
          async all() { throw new Error("runs query must not execute"); },
          async run() { return { meta: { changes: 0 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/automations/foreign-automation/runs"),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(404);
    const body = await response.json() as { error: { code: string } };
    expect(body.error.code).toBe("AUTOMATION_NOT_FOUND");
  });



  it("allows an authorized tenant member to cancel only a pending automation run", async () => {
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const batches: string[][] = [];
    const database = {
      prepare(sql: string) {
        const query = {
          sql,
          bind(...values: unknown[]) { statements.push({ sql, values }); return query; },
          async first() {
            if (sql.includes("api_rate_limits")) return { requestCount: 1 };
            if (sql.includes("SELECT id FROM automation_runs")) return { id: "run-1" };
            return null;
          },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 1 } }; },
        };
        return query;
      },
      async batch(items: Array<{ sql?: string }>) {
        batches.push(items.map(item => item.sql || ""));
        return [{ results: [{ id: "run-1" }] }, { meta: { changes: 1 } }];
      },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/automations/automation-1/runs/run-1/cancel", {
        method: "POST",
        headers: { origin: "https://office.example.test" },
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(200);
    const body = await response.json() as { run: { id: string; status: string } };
    expect(body.run).toEqual({ id: "run-1", automationId: "automation-1", status: "cancelled" });
    expect(statements.some(item => item.sql.includes("automation_runs") && item.values.includes("org-1"))).toBe(true);
    expect(batches[0]![0]).toContain("status = 'pending'");
    expect(batches[0]![1]).toContain("automation.run.cancelled");
  });

  it("does not disclose or cancel a run outside the tenant or already started", async () => {
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const database = {
      prepare(sql: string) {
        const query = {
          bind(...values: unknown[]) { statements.push({ sql, values }); return query; },
          async first() {
            if (sql.includes("api_rate_limits")) return { requestCount: 1 };
            return null;
          },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 0 } }; },
        };
        return query;
      },
      async batch() { throw new Error("A run that failed the tenant/pending lookup must not be mutated."); },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/automations/foreign-automation/runs/foreign-run/cancel", {
        method: "POST",
        headers: { origin: "https://office.example.test" },
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(404);
    const body = await response.json() as { error: { code: string } };
    expect(body.error.code).toBe("PENDING_AUTOMATION_RUN_NOT_FOUND");
    const lookup = statements.find(item => item.sql.includes("SELECT id FROM automation_runs"));
    expect(lookup).toBeDefined();
    expect(lookup!.sql).toContain("automation_id = ?");
    expect(lookup!.sql).toContain("organization_id = ?");
    expect(lookup!.sql).toContain("status = 'pending'");
    expect(lookup!.values).toContain("org-1");
  });

  it("creates a tenant-scoped export request and a pending owner approval without executing it", async () => {
    const batches: string[][] = [];
    const database = {
      prepare(sql: string) {
        const query = {
          bind() { return query; },
          async first() { return { requestCount: 1 }; },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 1 } }; },
          sql,
        };
        return query;
      },
      async batch(statements: Array<{ sql?: string }>) { batches.push(statements.map((statement) => statement.sql || "")); return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/data-exports", {
        method: "POST",
        headers: { origin: "https://office.example.test", "content-type": "application/json" },
        body: JSON.stringify({ format: "json", includePrivate: false }),
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(201);
    const body = await response.json() as { job: { status: string; executionEnabled: boolean; approvalId: string } };
    expect(body.job.status).toBe("pending");
    expect(body.job.executionEnabled).toBe(false);
    expect(body.job.approvalId).toBeTruthy();
    expect(batches).toHaveLength(1);
    expect(batches[0]!.some((sql) => sql.includes("INSERT INTO data_export_jobs"))).toBe(true);
    expect(batches[0]!.some((sql) => sql.includes("INSERT INTO approval_requests") && sql.includes("'data.export'"))).toBe(true);
    expect(batches[0]!.some((sql) => sql.includes("INSERT INTO audit_events"))).toBe(true);
  });

  it("lists export requests only for the authenticated organization", async () => {
    let capturedSql = "";
    let capturedValues: unknown[] = [];
    const database = {
      prepare(sql: string) {
        const query = {
          bind(...values: unknown[]) { capturedSql = sql; capturedValues = values; return query; },
          async first() { return null; },
          async all() { return { results: [{ id: "export-1", status: "pending" }] }; },
          async run() { return { meta: { changes: 0 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/data-exports"),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(200);
    expect(capturedSql).toContain("WHERE organization_id = ?");
    expect(capturedValues).toEqual(["org-1"]);
    const body = await response.json() as { items: Array<{ id: string }> };
    expect(body.items[0]!.id).toBe("export-1");
  });


  it("returns a selected historical agent instruction revision within the authenticated tenant", async () => {
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const database = {
      prepare(sql: string) {
        const query = {
          bind(...values: unknown[]) { statements.push({ sql, values }); return query; },
          async first() {
            if (sql.includes("FROM agents")) return { id: "agent-1" };
            if (sql.includes("FROM agent_instruction_revisions")) return { revision: 2, instructions: "Historical instructions", changedBy: "member-2", createdAt: "2026-12-01T00:00:00Z" };
            return null;
          },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 0 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/agents/agent-1/instructions/2"),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(200);
    const body = await response.json() as { revision: number; instructions: string };
    expect(body.revision).toBe(2);
    expect(body.instructions).toBe("Historical instructions");
    expect(statements).toHaveLength(2);
    expect(statements[0]!.values).toEqual(["agent-1", "org-1"]);
    expect(statements[1]!.values).toEqual(["org-1", "agent-1", 2]);
  });

  it("does not query historical instructions for an agent outside the tenant", async () => {
    const statements: string[] = [];
    const database = {
      prepare(sql: string) {
        const query = {
          bind() { statements.push(sql); return query; },
          async first() { return null; },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 0 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/agents/foreign-agent/instructions/1"),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(404);
    expect(statements).toHaveLength(1);
    expect(statements[0]).toContain("organization_id = ?");
  });

  it("validates a Central Agent plan against active agents without enabling execution", async () => {
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const database = {
      prepare(sql: string) {
        const query = {
          bind(...values: unknown[]) { statements.push({ sql, values }); return query; },
          async first() { if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 }; return null; },
          async all() {
            if (sql.includes("FROM agents")) return { results: [{ id: "agent-analytics" }] };
            return { results: [] };
          },
          async run() { return { meta: { changes: 1 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/central-agent/plans/validate", {
        method: "POST",
        headers: { origin: "https://office.example.test", "content-type": "application/json" },
        body: JSON.stringify({
          goal: "Prepare the quarterly report",
          tasks: [
            { id: "collect", title: "Collect metrics", description: "Gather approved metrics.", dependsOn: [], priority: 3, assignedAgentId: "agent-analytics",
              action: { actionType: "artifact.create_text", payload: { name: "Metrics", content: "Approved internal summary.", artifactType: "text" } } },
            { id: "write", title: "Write report", description: "Summarize metrics.", dependsOn: ["collect"], priority: 4 },
          ],
        }),
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(200);
    const body = await response.json() as { valid: boolean; dispatchOrder: string[]; executionEnabled: boolean };
    expect(body.valid).toBe(true);
    expect(body.dispatchOrder).toEqual(["collect", "write"]);
    expect(body.executionEnabled).toBe(false);
    expect(statements.some(item => item.sql.includes("organization_id = ?") && item.values.includes("org-1"))).toBe(true);
  });

  it("rejects Central Agent plans containing unapproved action fields", async () => {
    const database = {
      prepare(sql: string) {
        const query = {
          bind() { return query; },
          async first() { if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 }; return null; },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 1 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/central-agent/plans/validate", {
        method: "POST",
        headers: { origin: "https://office.example.test", "content-type": "application/json" },
        body: JSON.stringify({
          goal: "Prepare the quarterly report",
          tasks: [{ id: "task-1", title: "Run tool", description: "", dependsOn: [], priority: 3, toolPayload: { command: "execute" } }],
        }),
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(422);
    const body = await response.json() as { valid: boolean; executionEnabled: boolean };
    expect(body.valid).toBe(false);
    expect(body.executionEnabled).toBe(false);
  });

  it("persists a validated Central Agent plan as a non-executable draft", async () => {
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const database = {
      prepare(sql: string) {
        const query = {
          bind(...values: unknown[]) { statements.push({ sql, values }); return query; },
          async first() { if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 }; return null; },
          async all() {
            if (sql.includes("FROM agents")) return { results: [{ id: "agent-analytics" }] };
            return { results: [] };
          },
          async run() { return { meta: { changes: 1 } }; },
        };
        return query;
      },
      async batch(items: unknown[]) { return items.map(() => ({ meta: { changes: 1 } })); },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/central-agent/plans", {
        method: "POST",
        headers: { origin: "https://office.example.test", "content-type": "application/json" },
        body: JSON.stringify({
          goal: "Prepare the quarterly report",
          tasks: [{ id: "collect", title: "Collect metrics", description: "Gather approved metrics.", dependsOn: [], priority: 3, assignedAgentId: "agent-analytics" }],
        }),
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(201);
    const body = await response.json() as { plan: { id: string; status: string; executionEnabled: boolean } };
    expect(body.plan.id).toBeTruthy();
    expect(body.plan.status).toBe("draft");
    expect(body.plan.executionEnabled).toBe(false);
    expect(statements.some(item => item.sql.includes("INSERT INTO central_agent_plans") && item.values.includes("org-1"))).toBe(true);
    expect(statements.some(item => item.sql.includes("central_agent.plan.draft"))).toBe(true);
  });

  it("lists only tenant-scoped Central Agent plans through the authenticated API", async () => {
    let captured: { sql: string; values: unknown[] } | undefined;
    const database = {
      prepare(sql: string) {
        const query = {
          bind(...values: unknown[]) { captured = { sql, values }; return query; },
          async first() { if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 }; return null; },
          async all() { return { results: [{ id: "plan-1", status: "draft" }] }; },
          async run() { return { meta: { changes: 1 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/central-agent/plans"),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(200);
    expect(captured?.sql).toContain("organization_id = ?");
    expect(captured?.values).toContain("org-1");
  });

  it("reads a Central Agent draft with creator and revision metadata", async () => {
    const database = {
      prepare(sql: string) {
        const query = {
          bind() { return query; },
          async first() {
            if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 };
            if (sql.includes("FROM central_agent_plans")) return {
              id: "plan-1", goal: "Prepare report",
              planJson: JSON.stringify({ goal: "Prepare report", tasks: [] }),
              dispatchOrderJson: JSON.stringify([]), status: "draft", revision: 2,
              createdBy: "member-1", createdAt: "2026-12-03T00:00:00.000Z",
              updatedAt: "2026-12-03T00:01:00.000Z",
            };
            return null;
          },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 1 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/central-agent/plans/plan-1"),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(200);
    const body = await response.json() as { plan: { id: string; revision: number; status: string }; executionEnabled: boolean };
    expect(body.plan.id).toBe("plan-1");
    expect(body.plan.revision).toBe(2);
    expect(body.plan.status).toBe("draft");
    expect(body.executionEnabled).toBe(false);
  });

  it("updates only a draft Central Agent plan with its expected revision", async () => {
    const statements: string[] = [];
    const database = {
      prepare(sql: string) {
        const query = {
          bind() { statements.push(sql); return query; },
          async first() {
            if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 };
            if (sql.includes("FROM central_agent_plans")) return { createdBy: "member-1", status: "draft", revision: 1 };
            return null;
          },
          async all() {
            if (sql.includes("FROM agents")) return { results: [{ id: "agent-analytics" }] };
            return { results: [] };
          },
          async run() { return { meta: { changes: 1 } }; },
        };
        return query;
      },
      async batch(items: unknown[]) {
        return [{ results: [{ revision: 2 }] }, { meta: { changes: 1 } }];
      },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/central-agent/plans/plan-1", {
        method: "PATCH",
        headers: { origin: "https://office.example.test", "content-type": "application/json" },
        body: JSON.stringify({
          expectedRevision: 1,
          plan: { goal: "Prepare updated report", tasks: [
            { id: "collect", title: "Collect metrics", description: "Gather approved metrics.", dependsOn: [], priority: 3, assignedAgentId: "agent-analytics",
          action: { actionType: "artifact.create_text", payload: { name: "Weekly metrics", content: "Verified internal report.", artifactType: "text" } } },
          ] },
        }),
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(200);
    const body = await response.json() as { updated: boolean; revision: number; executionEnabled: boolean };
    expect(body.updated).toBe(true);
    expect(body.revision).toBe(2);
    expect(body.executionEnabled).toBe(false);
    expect(statements.some(sql => sql.includes("revision = revision + 1") && sql.includes("status = 'draft'"))).toBe(true);
  });

  it("cancels a draft Central Agent plan with an audit event and revision guard", async () => {
    const statements: string[] = [];
    const database = {
      prepare(sql: string) {
        const query = {
          bind() { statements.push(sql); return query; },
          async first() {
            if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 };
            if (sql.includes("FROM central_agent_plans")) return { createdBy: "member-1", status: "draft", revision: 3 };
            return null;
          },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 1 } }; },
        };
        return query;
      },
      async batch() { return [{ results: [{ revision: 4 }] }, { meta: { changes: 1 } }]; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/central-agent/plans/plan-1", {
        method: "DELETE",
        headers: { origin: "https://office.example.test" },
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(200);
    const body = await response.json() as { cancelled: boolean; revision: number; executionEnabled: boolean };
    expect(body.cancelled).toBe(true);
    expect(body.revision).toBe(4);
    expect(body.executionEnabled).toBe(false);
    expect(statements.some(sql => sql.includes("status = 'cancelled'") && sql.includes("revision = ?"))).toBe(true);
    expect(statements.some(sql => sql.includes("central_agent.plan.cancel"))).toBe(true);
  });

  it("submits a Central Agent draft for owner approval without executing it", async () => {
    const statements: string[] = [];
    const database = {
      prepare(sql: string) {
        const query = {
          bind() { statements.push(sql); return query; },
          async first() {
            if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 };
            if (sql.includes("FROM central_agent_plans")) return { id: "plan-1", createdBy: "member-1", status: "draft", revision: 2 };
            return null;
          },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 1 } }; },
        };
        return query;
      },
      async batch(items: unknown[]) {
        return [{ meta: { changes: 1 } }, { meta: { changes: 1 } }, { meta: { changes: 1 } }];
      },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/approvals", {
        method: "POST",
        headers: { origin: "https://office.example.test", "content-type": "application/json" },
        body: JSON.stringify({
          actionType: "central_agent.plan.execute",
          targetType: "central_agent_plan",
          targetId: "plan-1",
          summary: "Approve this plan for future execution",
        }),
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(201);
    expect(statements.some(sql => sql.includes("SET status = 'pending_approval'"))).toBe(true);
    expect(statements.some(sql => sql.includes("INSERT INTO approval_requests") && sql.includes("WHERE changes() = 1"))).toBe(true);
  });

  it("queues validated Central Agent tasks atomically after owner approval without executing them", async () => {
    const statements: string[] = [];
    const bindings: unknown[][] = [];
    const storedPlan = {
      goal: "Prepare the weekly report",
      tasks: [
        { id: "collect", title: "Collect metrics", description: "Gather approved metrics.", dependsOn: [], priority: 3, assignedAgentId: "agent-analytics",
          action: { actionType: "artifact.create_text", payload: {
            name: "Weekly metrics", content: "Verified internal report.", artifactType: "text",
          } } },
        { id: "summarize", title: "Summarize findings", description: "Prepare a concise summary.", dependsOn: ["collect"], priority: 2, assignedAgentId: "agent-analytics" },
      ],
    };
    const database = {
      prepare(sql: string) {
        const query = {
          bind(...values: unknown[]) { statements.push(sql); bindings.push(values); return query; },
          async first() {
            if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 };
            if (sql.includes("FROM approval_requests")) return {
              id: "approval-1", actionType: "central_agent.plan.execute",
              targetType: "central_agent_plan", targetId: "plan-1", status: "pending",
            };
            if (sql.includes("FROM central_agent_plans")) return {
              id: "plan-1", planJson: JSON.stringify(storedPlan), revision: 2,
            };
            return null;
          },
          async all() {
            if (sql.includes("FROM agents")) return { results: [{ id: "agent-analytics" }] };
            return { results: [] };
          },
          async run() { return { meta: { changes: 1 } }; },
        };
        return query;
      },
      async batch(items: unknown[]) {
        return items.map(() => ({ meta: { changes: 1 } }));
      },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/approvals/approval-1/decision", {
        method: "POST",
        headers: { origin: "https://office.example.test", "content-type": "application/json" },
        body: JSON.stringify({ decision: "approved", reason: "Plan reviewed and accepted." }),
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(200);
    const body = await response.json() as { queuedTaskCount: number; queuedTaskIds: string[]; executionEnabled: boolean };
    expect(body.queuedTaskCount).toBe(2);
    expect(body.queuedTaskIds).toHaveLength(2);
    expect(body.executionEnabled).toBe(false);
    expect(statements.some(sql => sql.includes("SET status = ?, revision = revision + 1") && sql.includes("pending_approval"))).toBe(true);
    expect(statements.filter(sql => sql.includes("INSERT INTO tasks"))).toHaveLength(2);
    expect(statements.some(sql => sql.includes("INSERT INTO task_dependencies"))).toBe(true);
    expect(statements.filter(sql => sql.includes("central_agent.plan_task_queued"))).toHaveLength(2);
    expect(bindings.some(values => values.includes("ca:plan-1:0"))).toBe(true);
    expect(bindings.some(values => values.includes("artifact.create_text"))).toBe(true);
    expect(bindings.some(values => values.includes(JSON.stringify({
      name: "Weekly metrics", content: "Verified internal report.", artifactType: "text",
    })))).toBe(true);
  });

  it("abandons the active task attempt when an authorized member cancels a running task", async () => {
    const statements: string[] = [];
    const database = {
      prepare(sql: string) {
        const query = {
          bind() { statements.push(sql); return query; },
          async first() {
            if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 };
            if (sql.includes("SELECT id, created_by AS createdBy, status FROM tasks")) {
              return { id: "task-running", createdBy: "member-1", status: "running" };
            }
            return null;
          },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 1 } }; },
        };
        return query;
      },
      async batch(items: unknown[]) {
        return items.map(() => ({ meta: { changes: 1 } }));
      },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/tasks/task-running/cancel", {
        method: "POST",
        headers: { origin: "https://office.example.test" },
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(200);
    const body = await response.json() as { task: { id: string; status: string } };
    expect(body.task.status).toBe("cancelled");
    expect(statements.some(sql => sql.includes("UPDATE task_attempts") && sql.includes("status = 'abandoned'"))).toBe(true);
    expect(statements.some(sql => sql.includes("TASK_CANCELLED"))).toBe(true);
  });

  it("rejects a Central Agent plan without queueing tasks when the owner rejects approval", async () => {
    const statements: string[] = [];
    const database = {
      prepare(sql: string) {
        const query = {
          bind() { statements.push(sql); return query; },
          async first() {
            if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 };
            if (sql.includes("FROM approval_requests")) return {
              id: "approval-1", actionType: "central_agent.plan.execute",
              targetType: "central_agent_plan", targetId: "plan-1", status: "pending",
            };
            if (sql.includes("FROM central_agent_plans")) return { id: "plan-1" };
            return null;
          },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 1 } }; },
        };
        return query;
      },
      async batch(items: unknown[]) { return items.map(() => ({ meta: { changes: 1 } })); },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/approvals/approval-1/decision", {
        method: "POST",
        headers: { origin: "https://office.example.test", "content-type": "application/json" },
        body: JSON.stringify({ decision: "rejected", reason: "The plan needs revision." }),
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(200);
    expect(statements.some(sql => sql.includes("SET status = ?, revision = revision + 1") && sql.includes("pending_approval"))).toBe(true);
    expect(statements.some(sql => sql.includes("INSERT INTO tasks"))).toBe(false);
  });

  it("rejects Central Agent execution approvals with a non-plan target type", async () => {
    const database = {
      prepare(sql: string) {
        const query = {
          bind() { return query; },
          async first() { if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 }; return null; },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 1 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/approvals", {
        method: "POST",
        headers: { origin: "https://office.example.test", "content-type": "application/json" },
        body: JSON.stringify({
          actionType: "central_agent.plan.execute",
          targetType: "task",
          targetId: "task-1",
          summary: "Invalid target type",
        }),
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(400);
  });

  it("does not disclose a Central Agent plan from another organization", async () => {
    const queries: string[] = [];
    const database = {
      prepare(sql: string) {
        const query = {
          bind() { queries.push(sql); return query; },
          async first() {
            if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 };
            if (sql.includes("FROM central_agent_plans")) return null;
            return null;
          },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 0 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/central-agent/plans/foreign-plan"),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(404);
    expect(queries.some(sql => sql.includes("id = ? AND organization_id = ?"))).toBe(true);
  });

  it("prevents a member from editing another creator's Central Agent draft", async () => {
    const { requireMember } = await import("../src/auth");
    vi.mocked(requireMember).mockResolvedValueOnce({ ...authState.member, role: "member" });
    const statements: string[] = [];
    const database = {
      prepare(sql: string) {
        const query = {
          bind() { statements.push(sql); return query; },
          async first() {
            if (sql.includes("INSERT INTO api_rate_limits")) return { requestCount: 1 };
            if (sql.includes("FROM central_agent_plans")) return {
              createdBy: "other-member", status: "draft", revision: 1,
            };
            return null;
          },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 0 } }; },
        };
        return query;
      },
      async batch() { return []; },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/central-agent/plans/plan-1", {
        method: "PATCH",
        headers: { origin: "https://office.example.test", "content-type": "application/json" },
        body: JSON.stringify({
          expectedRevision: 1,
          plan: { goal: "Updated report", tasks: [{ id: "task-1", title: "Write report", description: "", dependsOn: [], priority: 3 }] },
        }),
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(403);
    expect(statements.some(sql => sql.includes("UPDATE central_agent_plans"))).toBe(false);
  });


  it("stores provider credentials encrypted for the owner without enabling the provider or returning plaintext", async () => {
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const database = {
      prepare(sql: string) {
        const query = {
          sql,
          bind(...values: unknown[]) { statements.push({ sql, values }); return query; },
          async first<T>() {
            if (sql.includes("api_rate_limits")) return { requestCount: 1 } as T;
            if (sql.includes("FROM ai_providers")) return { id: "provider-1" } as T;
            return null;
          },
        };
        return query;
      },
      async batch(queries: Array<{ sql?: string }>) {
        expect(queries[0]?.sql).toContain("INSERT INTO ai_provider_credentials");
        expect(queries[1]?.sql).toContain("provider.credential.configure");
        return [{ meta: { changes: 1 } }, { meta: { changes: 1 } }];
      },
    };
    const secret = "test-provider-secret-never-return-this";
    const errorLogs: string[] = [];
    const errorSpy = vi.spyOn(console, "error").mockImplementation((...args) => { errorLogs.push(args.join(" ")); });
    const response = await worker.fetch(
      new Request("https://office.example.test/api/providers/provider-1/credentials", {
        method: "POST",
        headers: { origin: "https://office.example.test", "content-type": "application/json" },
        body: JSON.stringify({ credentialKind: "api_key", secret }),
      }),
      {
        APP_ORIGIN: "https://office.example.test",
        PROVIDER_CREDENTIAL_ENCRYPTION_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
        DB: database,
      } as never,
      context,
    );
    const responseText = await response.text();
    errorSpy.mockRestore();
    expect(response.status, errorLogs.join("\n") + "\n" + responseText).toBe(200);
    expect(responseText).not.toContain(secret);
    expect(responseText).toContain('"providerEnabled":false');
    expect(statements.some(statement => statement.sql.includes("FROM ai_providers") && statement.values.includes("org-1"))).toBe(true);
  });

  it("rejects non-owner provider credential configuration before database access", async () => {
    const { requireMember } = await import("../src/auth");
    vi.mocked(requireMember).mockResolvedValueOnce({ ...authState.member, role: "admin" });
    const prepare = vi.fn((sql: string) => ({ sql, bind() { return this; }, async first() { return { requestCount: 1 }; } }));
    const response = await worker.fetch(
      new Request("https://office.example.test/api/providers/provider-1/credentials", {
        method: "POST",
        headers: { origin: "https://office.example.test", "content-type": "application/json" },
        body: JSON.stringify({ credentialKind: "api_key", secret: "not-a-real-key" }),
      }),
      { APP_ORIGIN: "https://office.example.test", DB: { prepare } } as never,
      context,
    );
    expect(response.status).toBe(403);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(prepare.mock.calls[0]?.[0]).toContain("api_rate_limits");
  });


  it("fails closed when provider credential encryption is unavailable and performs no credential write", async () => {
    const batch = vi.fn(async () => [{ meta: { changes: 1 } }, { meta: { changes: 1 } }]);
    const database = {
      prepare(sql: string) {
        const query = {
          bind() { return query; },
          async first<T>() {
            if (sql.includes("api_rate_limits")) return { requestCount: 1 } as T;
            if (sql.includes("FROM ai_providers")) return { id: "provider-1" } as T;
            return null;
          },
        };
        return query;
      },
      batch,
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/providers/provider-1/credentials", {
        method: "POST",
        headers: { origin: "https://office.example.test", "content-type": "application/json" },
        body: JSON.stringify({ credentialKind: "api_key", secret: "test-secret" }),
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(503);
    const body = await response.json() as { error: { code: string } };
    expect(body.error.code).toBe("PROVIDER_VAULT_UNAVAILABLE");
    expect(batch).not.toHaveBeenCalled();
  });

  it("rejects cross-origin provider credential writes before provider lookup", async () => {
    const statements: string[] = [];
    const database = {
      prepare(sql: string) {
        statements.push(sql);
        const query = {
          bind() { return query; },
          async first<T>() {
            if (sql.includes("api_rate_limits")) return { requestCount: 1 } as T;
            return null;
          },
        };
        return query;
      },
      async batch() { throw new Error("Credential writes must not run for a rejected origin."); },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/providers/provider-1/credentials", {
        method: "POST",
        headers: { origin: "https://attacker.example", "content-type": "application/json" },
        body: JSON.stringify({ credentialKind: "api_key", secret: "test-secret" }),
      }),
      { APP_ORIGIN: "https://office.example.test", PROVIDER_CREDENTIAL_ENCRYPTION_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", DB: database } as never,
      context,
    );
    expect(response.status).toBe(403);
    expect(statements.some(sql => sql.includes("FROM ai_providers"))).toBe(false);
  });

  it("revokes an owner-configured provider credential by erasing ciphertext and recording an audit event", async () => {
    const batchSql: string[] = [];
    const bound: Array<{ sql: string; values: unknown[] }> = [];
    const database = {
      prepare(sql: string) {
        const query = {
          sql,
          bind(...values: unknown[]) { bound.push({ sql, values }); return query; },
          async first<T>() {
            if (sql.includes("api_rate_limits")) return { requestCount: 1 } as T;
            return null;
          },
        };
        return query;
      },
      async batch(queries: Array<{ sql?: string }>) {
        batchSql.push(...queries.map(query => query.sql || ""));
        expect(batchSql[0]).toContain("UPDATE ai_provider_credentials");
        expect(batchSql[0]).toContain("ciphertext = ''");
        expect(batchSql[0]).toContain("iv = ''");
        expect(batchSql[0]).toContain("status = 'revoked'");
        expect(batchSql[0]).toContain("organization_id = ?");
        expect(bound.find(entry => entry.sql.includes("UPDATE ai_provider_credentials"))?.values).toEqual(["org-1", "provider-1", "api_key"]);
        expect(batchSql[1]).toContain("provider.credential.revoke");
        expect(bound.find(entry => entry.sql.includes("provider.credential.revoke"))?.values).toContain("org-1");
        expect(bound.find(entry => entry.sql.includes("provider.credential.revoke"))?.values).toContain("provider-1");
        expect(batchSql[1]).toContain("WHERE changes() = 1");
        return [{ meta: { changes: 1 } }, { meta: { changes: 1 } }];
      },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/providers/provider-1/credentials/api_key", {
        method: "DELETE",
        headers: { origin: "https://office.example.test" },
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(200);
    const body = await response.json() as { credential: { status: string }; providerEnabled: boolean };
    expect(body.credential.status).toBe("revoked");
    expect(body.providerEnabled).toBe(false);
  });

  it("does not create a revocation audit event when no active credential exists in the current tenant", async () => {
    const database = {
      prepare(sql: string) {
        const query = {
          sql,
          bind() { return query; },
          async first<T>() {
            if (sql.includes("api_rate_limits")) return { requestCount: 1 } as T;
            return null;
          },
        };
        return query;
      },
      async batch(queries: Array<{ sql?: string }>) {
        expect(queries[0]?.sql).toContain("organization_id = ?");
        expect(queries[1]?.sql).toContain("WHERE changes() = 1");
        return [{ meta: { changes: 0 } }, { meta: { changes: 0 } }];
      },
    };
    const response = await worker.fetch(
      new Request("https://office.example.test/api/providers/provider-foreign/credentials/api_key", {
        method: "DELETE",
        headers: { origin: "https://office.example.test" },
      }),
      { APP_ORIGIN: "https://office.example.test", DB: database } as never,
      context,
    );
    expect(response.status).toBe(404);
    const body = await response.json() as { error: { code: string } };
    expect(body.error.code).toBe("PROVIDER_CREDENTIAL_NOT_FOUND");
  });


});
