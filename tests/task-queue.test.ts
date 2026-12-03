import { describe, expect, it, vi } from "vitest";
import { claimNextTask, completeClaimedTask, failClaimedTask, heartbeatTaskLease, promoteDueRetries, recoverExpiredTaskLeases, startClaimedTask, type TaskQueueDatabase } from "../src/task-queue";

describe("atomic D1 task claiming", () => {
  it("leases only dependency-ready queued work and records attempt plus event in one batch", async () => {
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const db: TaskQueueDatabase = {
      prepare(sql) {
        return {
          bind(...values: unknown[]) {
            statements.push({ sql, values });
            return this;
          },
        };
      },
      batch: vi.fn(async () => [{
        results: [{
          id: "task-1",
          organizationId: "org-1",
          title: "Build report",
          description: "",
          actionType: "artifact.create_text",
          actionPayloadJson: JSON.stringify({ name: "Metrics", content: "Validated.", artifactType: "text" }),
          actionSchemaVersion: 1,
          assignedAgentId: "agent-1",
          priority: 4,
          attemptCount: 1,
          maxAttempts: 3,
          leaseExpiresAt: "2026-12-03T10:01:00.000Z",
          leaseToken: "lease-token-1",
        }],
      }, { meta: { changes: 1 } }, { meta: { changes: 1 } }, { meta: { changes: 0 } }, { meta: { changes: 0 } }]),
    };
    const result = await claimNextTask(
      db, "org-1", "worker-1", "2026-12-03T10:00:00.000Z", 60,
    );
    expect(result?.id).toBe("task-1");
    expect(db.batch).toHaveBeenCalledTimes(1);
    expect(statements).toHaveLength(5);
    expect(statements[0]!.sql).toContain("dependency.status <> 'succeeded'");
    expect(statements[0]!.sql).toContain("t.status = 'queued'");
    expect(statements[0]!.sql).toContain("o.status = 'active'");
    expect(statements[0]!.sql).toContain("assigned_agent.status = 'active'");
    expect(statements[0]!.sql).toContain("t.action_type = 'artifact.create_text'");
    expect(statements[0]!.sql).toContain("task.artifact.create_text");
    expect(statements[0]!.sql).toContain("action_payload_json AS actionPayloadJson");
    expect(statements[0]!.sql).toContain("RETURNING");
    expect(statements[1]!.sql).toContain("INSERT INTO task_attempts");
    expect(statements[2]!.sql).toContain("INSERT INTO task_events");
    expect(statements[2]!.sql).toContain("changes() = 1");
    expect(statements[3]!.sql).toContain("DELETE FROM task_attempts");
    expect(statements[4]!.sql).toContain("SET status = 'queued'");
    expect(statements[4]!.sql).toContain("started_at = CASE WHEN attempt_count = 1 THEN NULL");
  });

  it("fails closed when a claimed task lacks its attempt or event record", async () => {
    const db: TaskQueueDatabase = {
      prepare: () => ({ bind() { return this; } }),
      batch: vi.fn(async () => [{
        results: [{
          id: "task-1", organizationId: "org-1", title: "Build report", description: "",
          actionType: "artifact.create_text", actionPayloadJson: "{}", actionSchemaVersion: 1,
          assignedAgentId: "agent-1", priority: 4, attemptCount: 1, maxAttempts: 3,
          leaseExpiresAt: "2026-12-03T10:01:00.000Z", leaseToken: "lease-token-1",
        }],
      }, { meta: { changes: 0 } }, { meta: { changes: 0 } }, { meta: { changes: 0 } }, { meta: { changes: 1 } }]),
    };
    const statements: string[] = [];
    const wrappedDb: TaskQueueDatabase = {
      prepare(sql) { return { bind() { statements.push(sql); return this; } }; },
      batch: db.batch,
    };
    await expect(claimNextTask(
      wrappedDb, "org-1", "worker-1", "2026-12-03T10:00:00.000Z", 60,
    )).rejects.toThrow("rolled back");
    expect(statements).toHaveLength(5);
    expect(statements[4]).toContain("SET status = 'queued'");
  });

  it("returns null when no eligible task was claimed", async () => {
    const db: TaskQueueDatabase = {
      prepare: () => ({ bind() { return this; } }),
      batch: vi.fn(async () => [{ results: [] }, { meta: { changes: 0 } }, { meta: { changes: 0 } }, { meta: { changes: 0 } }, { meta: { changes: 0 } }]),
    };
    await expect(claimNextTask(db, "org-1", "worker-1", "2026-12-03T10:00:00.000Z")).resolves.toBeNull();
  });

  it("rejects invalid identity, timestamp, and lease bounds before touching D1", async () => {
    const batch = vi.fn();
    const db: TaskQueueDatabase = {
      prepare: () => ({ bind() { return this; } }),
      batch,
    };
    await expect(claimNextTask(db, "", "worker-1")).rejects.toThrow("identity");
    await expect(claimNextTask(db, "org-1", "worker-1", "invalid")).rejects.toThrow("lease time");
    await expect(claimNextTask(db, "org-1", "worker-1", "2026-12-03T10:00:00.000Z", 5)).rejects.toThrow("lease time");
    expect(batch).not.toHaveBeenCalled();
  });
  it("heartbeats and starts only a live lease token", async () => {
    const statements: string[] = [];
    const db: TaskQueueDatabase = {
      prepare(sql) {
        return { bind() { statements.push(sql); return this; } };
      },
      batch: vi.fn(async () => [{ results: [{ id: "task-1" }] }, { meta: { changes: 1 } }, { meta: { changes: 1 } }]),
    };
    await expect(heartbeatTaskLease(db, "org-1", "lease-token-1", "2026-12-03T10:00:00.000Z")).resolves.toBe(true);
    await expect(startClaimedTask(db, "org-1", "lease-token-1", "2026-12-03T10:00:01.000Z")).resolves.toBe(true);
    expect(statements[0]).toContain("lease_expires_at > ?");
    expect(statements[1]).toContain("status IN ('leased','running')");
    expect(statements[2]).toContain("status = 'leased'");
    expect(statements[4]).toContain("task.started");
  });

  it("fails closed when a task transition cannot update every lifecycle record", async () => {
    const startSql: string[] = [];
    const startDb: TaskQueueDatabase = {
      prepare: (sql) => ({ bind() { startSql.push(sql); return this; } }),
      batch: vi.fn(async () => [
        { results: [{ id: "task-1" }] },
        { meta: { changes: 0 } },
        { meta: { changes: 0 } },
      ]),
    };
    await expect(startClaimedTask(
      startDb, "org-1", "lease-token-1", "2026-12-03T10:00:01.000Z",
    )).resolves.toBe(false);
    expect(startSql[1]).toContain("changes() = 1");
    expect(startSql[2]).toContain("changes() = 1");

    const completeSql: string[] = [];
    const completeDb: TaskQueueDatabase = {
      prepare: (sql) => ({ bind() { completeSql.push(sql); return this; } }),
      batch: vi.fn(async () => [
        { meta: { changes: 1 } },
        { meta: { changes: 0 } },
        { results: [{ id: "task-1" }] },
      ]),
    };
    await expect(completeClaimedTask(
      completeDb, "org-1", "lease-token-1", "Completed", "2026-12-03T10:02:00.000Z",
    )).resolves.toBe(false);
    expect(completeSql[1]).toContain("changes() = 1");
    expect(completeSql[2]).toContain("changes() = 1");

    const failSql: string[] = [];
    const failDb: TaskQueueDatabase = {
      prepare: (sql) => ({ bind() { failSql.push(sql); return this; } }),
      batch: vi.fn(async () => [
        { meta: { changes: 1 } },
        { meta: { changes: 0 } },
        { results: [{ status: "retry_wait" }] },
      ]),
    };
    await expect(failClaimedTask(
      failDb, "org-1", "lease-token-1", "ACTION_FAILED", "Action failed",
      "2026-12-03T10:00:00.000Z", 30,
    )).resolves.toBeNull();
    expect(failSql[1]).toContain("changes() = 1");
    expect(failSql[2]).toContain("changes() = 1");
  });

  it("completes the attempt and task only under the same unexpired lease", async () => {
    const statements: string[] = [];
    const db: TaskQueueDatabase = {
      prepare(sql) {
        return { bind() { statements.push(sql); return this; } };
      },
      batch: vi.fn(async () => [{ meta: { changes: 1 } }, { meta: { changes: 1 } }, { results: [{ id: "task-1" }] }]),
    };
    await expect(completeClaimedTask(db, "org-1", "lease-token-1", "Completed", "2026-12-03T10:02:00.000Z")).resolves.toBe(true);
    expect(statements).toHaveLength(3);
    expect(statements[0]).toContain("task.succeeded");
    expect(statements[1]).toContain("UPDATE task_attempts");
    expect(statements[2]).toContain("lease_expires_at > ?");
    expect(statements[2]).toContain("lease_owner = NULL");
  });

  it("records task failure and chooses retry_wait or terminal failed from attempt budget", async () => {
    const statements: string[] = [];
    const db: TaskQueueDatabase = {
      prepare(sql) { return { bind() { statements.push(sql); return this; } }; },
      batch: vi.fn(async () => [{ meta: { changes: 1 } }, { meta: { changes: 1 } }, { results: [{ status: "retry_wait" }] }]),
    };
    await expect(failClaimedTask(
      db, "org-1", "lease-token-1", "PROVIDER_TIMEOUT", "Provider timed out",
      "2026-12-03T10:00:00.000Z", 30,
    )).resolves.toBe("retry_wait");
    expect(statements[0]).toContain("task.failed_attempt");
    expect(statements[1]).toContain("error_code = ?");
    expect(statements[2]).toContain("attempt_count < max_attempts");
    expect(statements[2]).toContain("lease_owner = NULL");
  });

  it("promotes only due retries with bounded batch size", async () => {
    const statements: string[] = [];
    const db: TaskQueueDatabase = {
      prepare(sql) { return { bind() { statements.push(sql); return this; } }; },
      batch: vi.fn(async () => [{ meta: { changes: 2 } }, { meta: { changes: 2 } }]),
    };
    await expect(promoteDueRetries(db, "org-1", "2026-12-03T10:00:00.000Z", 10)).resolves.toBe(2);
    expect(statements[0]).toContain("task.retry_ready");
    expect(statements[1]).toContain("status = 'retry_wait'");
    await expect(promoteDueRetries(db, "org-1", "2026-12-03T10:00:00.000Z", 101)).rejects.toThrow("Retry promotion");
  });

  it("abandons expired attempts and moves tasks into retry_wait or failed", async () => {
    const statements: string[] = [];
    const db: TaskQueueDatabase = {
      prepare(sql) { return { bind() { statements.push(sql); return this; } }; },
      batch: vi.fn(async () => [{ meta: { changes: 1 } }, { meta: { changes: 1 } }, { results: [{ id: "task-1" }] }]),
    };
    await expect(recoverExpiredTaskLeases(
      db, "org-1", "2026-12-03T10:00:00.000Z", 45, 20,
    )).resolves.toBe(1);
    expect(statements[0]).toContain("task.lease_expired");
    expect(statements[1]).toContain("status = 'abandoned'");
    expect(statements[2]).toContain("lease_expires_at <= ?");
    expect(statements[2]).toContain("attempt_count < max_attempts");
  });

});
