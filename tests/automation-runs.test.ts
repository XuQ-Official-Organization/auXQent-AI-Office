import { describe, expect, it, vi } from "vitest";
import {
  cancelPendingAutomationRun, claimNextAutomationRun, completeAutomationRun, failAutomationRun,
  heartbeatAutomationRun, recoverExpiredAutomationRuns, type AutomationRunDatabase,
} from "../src/automation-runs";

describe("automation run lease lifecycle", () => {
  it("claims only pending work for active automations and organizations", async () => {
    const statements: string[] = [];
    const db: AutomationRunDatabase = {
      prepare(sql) {
        return { bind() { statements.push(sql); return this; } };
      },
      batch: vi.fn(async () => [
        { results: [{
          id: "run-1", organizationId: "org-1", automationId: "auto-1",
          triggerPayload: "{}", attemptCount: 1, maxAttempts: 3,
          leaseExpiresAt: "2026-12-03T10:01:30.000Z", leaseToken: "lease-1",
        }] },
        { meta: { changes: 1 } },
        { meta: { changes: 1 } },
        { meta: { changes: 0 } },
        { meta: { changes: 0 } },
      ]),
    };
    const result = await claimNextAutomationRun(db, "org-1", "worker-1", "2026-12-03T10:00:00.000Z");
    expect(result?.id).toBe("run-1");
    expect(statements).toHaveLength(5);
    expect(statements[0]).toContain("a.status = 'active'");
    expect(statements[0]).toContain("o.status = 'active'");
    expect(statements[0]).toContain("r.attempt_count < r.max_attempts");
    expect(statements[1]).toContain("INSERT INTO automation_run_attempts");
    expect(statements[2]).toContain("automation.run.claimed");
    expect(statements[2]).toContain("changes() = 1");
    expect(statements[3]).toContain("DELETE FROM automation_run_attempts");
    expect(statements[4]).toContain("SET status = 'pending'");
    expect(statements[4]).toContain("started_at = CASE WHEN attempt_count = 1 THEN NULL");
  });

  it("rolls back a claim when its attempt or audit record is incomplete", async () => {
    const claimed = { results: [{
      id: "run-1", organizationId: "org-1", automationId: "auto-1",
      triggerPayload: "{}", attemptCount: 1, maxAttempts: 3,
      leaseExpiresAt: "2026-12-03T10:01:30.000Z", leaseToken: "lease-1",
    }] };
    for (const batchResults of [
      [claimed, { meta: { changes: 0 } }, { meta: { changes: 0 } }, { meta: { changes: 0 } }, { meta: { changes: 1 } }],
      [claimed, { meta: { changes: 1 } }, { meta: { changes: 0 } }, { meta: { changes: 1 } }, { meta: { changes: 1 } }],
    ]) {
      const statements: string[] = [];
      const db: AutomationRunDatabase = {
        prepare(sql) { return { bind() { statements.push(sql); return this; } }; },
        batch: vi.fn(async () => batchResults),
      };
      await expect(claimNextAutomationRun(
        db, "org-1", "worker-1", "2026-12-03T10:00:00.000Z",
      )).rejects.toThrow("rolled back");
      expect(statements).toHaveLength(5);
      expect(statements[4]).toContain("SET status = 'pending'");
      expect(statements[4]).toContain("NOT EXISTS");
    }
  });

  it("returns null when there is no pending run", async () => {
    const db: AutomationRunDatabase = {
      prepare: () => ({ bind() { return this; } }),
      batch: vi.fn(async () => [{ results: [] }, { meta: { changes: 0 } }, { meta: { changes: 0 } }, { meta: { changes: 0 } }, { meta: { changes: 0 } }]),
    };
    await expect(claimNextAutomationRun(db, "org-1", "worker-1", "2026-12-03T10:00:00.000Z")).resolves.toBeNull();
  });

  it("rejects invalid claim identity and lease bounds before touching D1", async () => {
    const batch = vi.fn();
    const db: AutomationRunDatabase = { prepare: () => ({ bind() { return this; } }), batch };
    await expect(claimNextAutomationRun(db, "", "worker")).rejects.toThrow("identity");
    await expect(claimNextAutomationRun(db, "org", "worker", "invalid")).rejects.toThrow("lease time");
    await expect(claimNextAutomationRun(db, "org", "worker", "2026-12-03T10:00:00.000Z", 5)).rejects.toThrow("lease time");
    expect(batch).not.toHaveBeenCalled();
  });

  it("heartbeats only a live lease and updates the matching attempt", async () => {
    const statements: string[] = [];
    const db: AutomationRunDatabase = {
      prepare(sql) { return { bind() { statements.push(sql); return this; } }; },
      batch: vi.fn(async () => [{ results: [{ id: "run-1" }] }, { meta: { changes: 1 } }]),
    };
    await expect(heartbeatAutomationRun(db, "org-1", "lease-1", "2026-12-03T10:00:00.000Z")).resolves.toBe(true);
    expect(statements[0]).toContain("lease_expires_at > ?");
    expect(statements[1]).toContain("automation_run_attempts");
    expect(statements[1]).toContain("changes() = 1");
  });

  it("completes only the current live lease", async () => {
    const statements: string[] = [];
    const db: AutomationRunDatabase = {
      prepare(sql) { return { bind() { statements.push(sql); return this; } }; },
      batch: vi.fn(async () => [{ meta: { changes: 1 } }, { results: [{ id: "run-1" }], meta: { changes: 1 } }]),
    };
    await expect(completeAutomationRun(db, "org-1", "lease-1", "Finished", "2026-12-03T10:00:10.000Z")).resolves.toBe(true);
    expect(statements[0]).toContain("status = 'succeeded'");
    expect(statements[1]).toContain("lease_token = NULL");
    expect(statements[1]).toContain("changes() = 1");
    expect(statements[1]).toContain("lease_expires_at > ?");
    expect(statements[1]).toContain("changes() = 1");
  });

  it("fails closed when the attempt transition does not match the live run", async () => {
    const completeDb: AutomationRunDatabase = {
      prepare: () => ({ bind() { return this; } }),
      batch: vi.fn(async () => [
        { meta: { changes: 1 } },
        { results: [{ id: "run-1" }], meta: { changes: 0 } },
      ]),
    };
    await expect(completeAutomationRun(
      completeDb, "org-1", "lease-1", "Finished", "2026-12-03T10:00:10.000Z",
    )).resolves.toBe(false);

    const failDb: AutomationRunDatabase = {
      prepare: () => ({ bind() { return this; } }),
      batch: vi.fn(async () => [
        { meta: { changes: 1 } },
        { results: [{ status: "pending" }], meta: { changes: 0 } },
      ]),
    };
    await expect(failAutomationRun(
      failDb, "org-1", "lease-1", "ACTION_TIMEOUT", "Timed out",
      "2026-12-03T10:00:00.000Z", 30,
    )).resolves.toBeNull();
  });

  it("cancels only pending runs and writes an audit event", async () => {
    const statements: string[] = [];
    const db: AutomationRunDatabase = {
      prepare(sql) { return { bind() { statements.push(sql); return this; } }; },
      batch: vi.fn(async () => [
        { results: [{ id: "run-1" }] },
        { meta: { changes: 1 } },
      ]),
    };
    await expect(cancelPendingAutomationRun(
      db, "org-1", "run-1", "owner-1", "2026-12-03T10:00:00.000Z",
    )).resolves.toBe(true);
    expect(statements[0]).toContain("status = 'pending'");
    expect(statements[0]).toContain("status = 'cancelled'");
    expect(statements[1]).toContain("automation.run.cancelled");
    expect(statements[1]).toContain("changes() = 1");
  });

  it("rejects invalid cancellation input before touching D1", async () => {
    const batch = vi.fn();
    const db: AutomationRunDatabase = { prepare: () => ({ bind() { return this; } }), batch };
    await expect(cancelPendingAutomationRun(db, "org-1", "run-1", "")).rejects.toThrow("cancellation input");
    expect(batch).not.toHaveBeenCalled();
  });

  it("abandons expired attempts and recovers runs with bounded retry", async () => {
    const statements: string[] = [];
    const db: AutomationRunDatabase = {
      prepare(sql) { return { bind() { statements.push(sql); return this; } }; },
      batch: vi.fn(async () => [
        { meta: { changes: 1 } },
        { results: [{ id: "run-1", status: "pending" }] },
        { meta: { changes: 1 } },
      ]),
    };
    await expect(recoverExpiredAutomationRuns(
      db, "org-1", "2026-12-03T10:00:00.000Z", 30, 25,
    )).resolves.toBe(1);
    expect(statements[0]).toContain("status = 'abandoned'");
    expect(statements[0]).toContain("lease_expires_at <= ?");
    expect(statements[1]).toContain("attempt_count < max_attempts");
    expect(statements[1]).toContain("lease_token = NULL");
    expect(statements[2]).toContain("automation.run.lease_expired");
  });

  it("rejects invalid recovery bounds before touching D1", async () => {
    const batch = vi.fn();
    const db: AutomationRunDatabase = { prepare: () => ({ bind() { return this; } }), batch };
    await expect(recoverExpiredAutomationRuns(db, "org-1", "invalid")).rejects.toThrow("recovery input");
    await expect(recoverExpiredAutomationRuns(db, "org-1", "2026-12-03T10:00:00.000Z", 60, 101)).rejects.toThrow("recovery input");
    expect(batch).not.toHaveBeenCalled();
  });

  it("schedules bounded retry or terminal failure under the live lease", async () => {
    const statements: string[] = [];
    const db: AutomationRunDatabase = {
      prepare(sql) { return { bind() { statements.push(sql); return this; } }; },
      batch: vi.fn(async () => [{ meta: { changes: 1 } }, { results: [{ status: "pending" }], meta: { changes: 1 } }]),
    };
    await expect(failAutomationRun(
      db, "org-1", "lease-1", "ACTION_TIMEOUT", "Action timed out",
      "2026-12-03T10:00:00.000Z", 30,
    )).resolves.toBe("pending");
    expect(statements[0]).toContain("status = 'failed'");
    expect(statements[1]).toContain("attempt_count < max_attempts");
    expect(statements[1]).toContain("lease_token = NULL");
  });
});
