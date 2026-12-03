import { describe, expect, it, vi } from "vitest";
import { runTaskExecutionTick } from "../src/task-executor";

function taskRow(actionPayloadJson = JSON.stringify({
  name: "Approved report", content: "Internal report content.", artifactType: "text",
})) {
  return {
    id: "task-1",
    organizationId: "org-1",
    title: "Create approved report",
    description: "Produce a text artifact.",
    actionType: "artifact.create_text",
    actionPayloadJson,
    actionSchemaVersion: 1,
    assignedAgentId: "agent-1",
    priority: 3,
    attemptCount: 1,
    maxAttempts: 3,
    leaseExpiresAt: "2026-12-03T10:01:00.000Z",
    leaseToken: "lease-token-1",
  };
}

describe("typed task execution worker", () => {
  it("creates an idempotent text artifact and completes the task", async () => {
    const batches: string[][] = [];
    let claimCount = 0;
    const database = {
      prepare(sql: string) {
        return {
          sql,
          bind() { return this; },
          async run() { return { meta: { changes: 1 } }; },
          async first() { return null; },
        };
      },
      async batch(statements: Array<{ sql?: string }>) {
        const sql = statements.map(statement => statement.sql || "");
        batches.push(sql);
        if (claimCount++ === 0) {
          return [
            { results: [taskRow()] },
            { meta: { changes: 1 } },
            { meta: { changes: 1 } },
            { meta: { changes: 0 } },
            { meta: { changes: 0 } },
          ];
        }
        if (batches.length === 2) {
          return [{ results: [{ id: "task-1" }] }, { meta: { changes: 1 } }, { meta: { changes: 1 } }];
        }
        if (batches.length === 3) {
          return [{ meta: { changes: 1 } }, { meta: { changes: 1 } }, { results: [{ id: "task-1" }] }];
        }
        return [{ results: [] }, { meta: { changes: 0 } }, { meta: { changes: 0 } },
          { meta: { changes: 0 } }, { meta: { changes: 0 } }];
      },
    };
    const result = await runTaskExecutionTick(
      database as never, "org-1", "worker-1", "2026-12-03T10:00:00.000Z", 2, () => "2026-12-03T10:00:00.000Z",
    );
    expect(result).toEqual({ claimed: 1, completed: 1, failed: 0, leaseLost: 0 });
    expect(batches[0]?.[0]).toContain("task.artifact.create_text");
    expect(batches[1]?.[2]).toContain("task.started");
    expect(batches[2]?.[0]).toContain("task.succeeded");
  });

  it("fails an invalid action payload without interpreting arbitrary instructions", async () => {
    const batches: string[][] = [];
    let batchIndex = 0;
    const database = {
      prepare(sql: string) {
        return {
          sql,
          bind() { return this; },
          async run() { throw new Error("artifact insert must not run"); },
          async first() { return null; },
        };
      },
      async batch(statements: Array<{ sql?: string }>) {
        batches.push(statements.map(statement => statement.sql || ""));
        const index = batchIndex++;
        if (index === 0) return [
          { results: [taskRow(JSON.stringify({ command: "run arbitrary code" }))] },
          { meta: { changes: 1 } }, { meta: { changes: 1 } },
          { meta: { changes: 0 } }, { meta: { changes: 0 } },
        ];
        if (index === 1) return [
          { results: [{ id: "task-1" }] }, { meta: { changes: 1 } }, { meta: { changes: 1 } },
        ];
        if (index === 2) return [
          { meta: { changes: 1 } }, { meta: { changes: 1 } }, { results: [{ status: "retry_wait" }] },
        ];
        return [{ results: [] }, { meta: { changes: 0 } }, { meta: { changes: 0 } },
          { meta: { changes: 0 } }, { meta: { changes: 0 } }];
      },
    };
    const result = await runTaskExecutionTick(
      database as never, "org-1", "worker-1", "2026-12-03T10:00:00.000Z", 1, () => "2026-12-03T10:00:00.000Z",
    );
    expect(result).toEqual({ claimed: 1, completed: 0, failed: 1, leaseLost: 0 });
    expect(batches[2]?.[0]).toContain("task.failed_attempt");
  });

  it("rejects unbounded execution batches before touching the database", async () => {
    const batch = vi.fn();
    const database = { prepare: vi.fn(), batch };
    await expect(runTaskExecutionTick(database as never, "org-1", "worker-1",
      "2026-12-03T10:00:00.000Z", 11)).rejects.toThrow("invalid");
    expect(batch).not.toHaveBeenCalled();
  });
});
