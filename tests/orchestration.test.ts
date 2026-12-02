import { describe, expect, it } from "vitest";
import { canSpendQuota, isLeaseExpired, retryDelayMs, validateTaskPlan } from "../src/orchestration";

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
