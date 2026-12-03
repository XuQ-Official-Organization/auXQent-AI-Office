import { describe, expect, it } from "vitest";
import { canSpendQuota, isLeaseExpired, retryDelayMs, validateAutomationTrigger, validateTaskPlan } from "../src/orchestration";

describe("task orchestration primitives", () => {
  it("orders tasks after all dependencies", () => {
    const result = validateTaskPlan([
      { id: "publish", dependsOn: ["render"], priority: 5 },
      { id: "render", dependsOn: ["draft"], priority: 2 },
      { id: "draft", dependsOn: [], priority: 1 },
    ]);
    expect(result.valid).toBe(true);
    expect(result.dispatchOrder).toEqual(["draft", "render", "publish"]);
  });

  it("rejects missing dependencies, duplicate IDs, and cycles", () => {
    expect(validateTaskPlan([{ id: "a", dependsOn: ["missing"], priority: 1 }]).valid).toBe(false);
    expect(validateTaskPlan([
      { id: "a", dependsOn: ["b"], priority: 1 },
      { id: "b", dependsOn: ["a"], priority: 1 },
    ]).errors).toContain("Task dependency cycle detected");
    expect(validateTaskPlan([
      { id: "a", dependsOn: [], priority: 1 },
      { id: "a", dependsOn: [], priority: 1 },
    ]).valid).toBe(false);
  });

  it("rejects malformed plans, oversized plans, and duplicate dependency edges", () => {
    expect(validateTaskPlan(null as never).valid).toBe(false);
    expect(validateTaskPlan([{ id: "a", dependsOn: ["b", "b"], priority: 1 }]).errors)
      .toContain("Task a has duplicate dependency b");
    expect(validateTaskPlan([{ id: "a", dependsOn: "b" as never, priority: 1 }]).valid).toBe(false);
    expect(validateTaskPlan([{ id: " ".repeat(1), dependsOn: [], priority: 1 }]).valid).toBe(false);
    const oversized = Array.from({ length: 101 }, (_, index) => ({
      id: `task-${index}`, dependsOn: [], priority: 1,
    }));
    expect(validateTaskPlan(oversized).errors).toContain("A task plan cannot contain more than 100 tasks");
  });

  it("applies bounded exponential retry backoff", () => {
    expect(retryDelayMs(1)).toBe(5_000);
    expect(retryDelayMs(2)).toBe(10_000);
    expect(retryDelayMs(99)).toBe(900_000);
    expect(() => retryDelayMs(0)).toThrow();
  });

  it("treats missing or invalid leases as expired", () => {
    expect(isLeaseExpired(null, Date.now())).toBe(true);
    expect(isLeaseExpired("not-a-date", Date.now())).toBe(true);
    expect(isLeaseExpired("2020-01-01T00:00:00Z", Date.now())).toBe(true);
    expect(isLeaseExpired("2099-01-01T00:00:00Z", Date.now())).toBe(false);
  });

  it("never allows quota overspend", () => {
    expect(canSpendQuota(8, 2, 10)).toBe(true);
    expect(canSpendQuota(9, 2, 10)).toBe(false);
    expect(canSpendQuota(0, 1, 0)).toBe(false);
    expect(canSpendQuota(-1, 1, 10)).toBe(false);
  });
});

describe("automation trigger validation", () => {
  it("accepts bounded interval schedules and normalizes their configuration", () => {
    expect(validateAutomationTrigger("schedule", { intervalMinutes: 15 })).toEqual({
      valid: true, normalizedConfig: { intervalMinutes: 15 },
    });
    expect(validateAutomationTrigger("schedule", { intervalMinutes: 10_080 }).valid).toBe(true);
  });

  it("rejects intervals outside safe bounds and unknown schedule fields", () => {
    expect(validateAutomationTrigger("schedule", { intervalMinutes: 1 }).valid).toBe(false);
    expect(validateAutomationTrigger("schedule", { intervalMinutes: 10_081 }).valid).toBe(false);
    expect(validateAutomationTrigger("schedule", { intervalMinutes: 30, timezone: "local" }).valid).toBe(false);
    expect(validateAutomationTrigger("schedule", {}).valid).toBe(false);
  });

  it("keeps manual and event triggers configuration-free", () => {
    expect(validateAutomationTrigger("manual", {}).valid).toBe(true);
    expect(validateAutomationTrigger("event", {}).valid).toBe(true);
    expect(validateAutomationTrigger("event", { event: "task.created" }).valid).toBe(false);
    expect(validateAutomationTrigger("unknown", {}).valid).toBe(false);
  });
});
