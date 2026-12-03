import { describe, expect, it, vi } from "vitest";
import { claimNextTask, completeClaimedTask, heartbeatTaskLease, startClaimedTask, type TaskQueueDatabase } from "../src/task-queue";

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
          priority: 4,
          attemptCount: 1,
          maxAttempts: 3,
          leaseExpiresAt: "2026-12-03T10:01:00.000Z",
          leaseToken: "lease-token-1",
        }],
      }, { meta: { changes: 1 } }, { meta: { changes: 1 } }]),
    };
    const result = await claimNextTask(
      db, "org-1", "worker-1", "2026-12-03T10:00:00.000Z", 60,
    );
    expect(result?.id).toBe("task-1");
    expect(db.batch).toHaveBeenCalledTimes(1);
    expect(statements).toHaveLength(3);
    expect(statements[0]!.sql).toContain("dependency.status <> 'succeeded'");
    expect(statements[0]!.sql).toContain("t.status = 'queued'");
    expect(statements[0]!.sql).toContain("RETURNING");
    expect(statements[1]!.sql).toContain("INSERT INTO task_attempts");
    expect(statements[2]!.sql).toContain("INSERT INTO task_events");
  });

  it("returns null when no eligible task was claimed", async () => {
    const db: TaskQueueDatabase = {
      prepare: () => ({ bind() { return this; } }),
      batch: vi.fn(async () => [{ results: [] }, { meta: { changes: 0 } }, { meta: { changes: 0 } }]),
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
    expect(statements[3]).toContain("task.started");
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

});
