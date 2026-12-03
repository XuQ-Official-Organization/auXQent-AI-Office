import { describe, expect, it, vi } from "vitest";
import { recordDailyUsageUnits, reserveDailyRequest } from "../src/quota";

describe("atomic daily AI quota reservation", () => {
  it("uses a tenant/provider/model/day-scoped atomic upsert", async () => {
    const first = vi.fn(async () => ({
      organizationId: "org-a",
      providerKey: "free-provider",
      modelKey: "free-model",
      usageDay: "2026-12-03",
      requestCount: 1,
      inputUnits: 0,
      outputUnits: 0,
      hardLimit: 20,
    }));
    const bind = vi.fn(() => ({ first }));
    const prepare = vi.fn((_sql: string) => ({ bind }));
    const db = { prepare } as never;

    const result = await reserveDailyRequest(
      db, "org-a", "free-provider", "free-model", 20,
      new Date("2026-12-03T12:00:00.000Z"),
    );

    expect(result?.requestCount).toBe(1);
    expect(bind).toHaveBeenCalledWith("org-a", "free-provider", "free-model", "2026-12-03", 20);
    const sql = prepare.mock.calls[0]![0];
    expect(sql).toContain("ON CONFLICT(organization_id, provider_key, model_key, usage_day)");
    expect(sql).toContain("request_count < ai_quota_daily.hard_limit");
    expect(sql).toContain("RETURNING");
  });

  it("returns null when the atomic reservation is rejected at the hard limit", async () => {
    const db = {
      prepare: () => ({ bind: () => ({ first: async () => null }) }),
    } as never;
    await expect(reserveDailyRequest(
      db, "org-a", "provider", "model", 10,
      new Date("2026-12-03T00:00:00.000Z"),
    )).resolves.toBeNull();
  });

  it("rejects invalid identities and unsafe limits before database access", async () => {
    const prepare = vi.fn();
    const db = { prepare } as never;
    await expect(reserveDailyRequest(db, "", "provider", "model", 10)).rejects.toThrow("identity");
    await expect(reserveDailyRequest(db, "org-a", "provider", "model", -1)).rejects.toThrow("hard limit");
    await expect(reserveDailyRequest(db, "org-a", "provider", "model", 1.5)).rejects.toThrow("hard limit");
    expect(prepare).not.toHaveBeenCalled();
  });

  it("records input and output units only against an existing tenant daily reservation", async () => {
    const first = vi.fn(async () => ({ organizationId: "org-a" }));
    const bind = vi.fn(() => ({ first }));
    const prepare = vi.fn((sql: string) => ({ bind }));
    const db = { prepare } as never;
    const recorded = await recordDailyUsageUnits(
      db, "org-a", "free-provider", "free-model", 120, 80,
      new Date("2026-12-03T12:00:00.000Z"),
    );
    expect(recorded).toBe(true);
    expect(bind).toHaveBeenCalledWith(120, 80, "org-a", "free-provider", "free-model", "2026-12-03");
    expect(prepare.mock.calls[0]![0]).toContain("request_count > 0");
  });

  it("returns false when no daily reservation exists and rejects invalid usage units", async () => {
    const db = {
      prepare: () => ({ bind: () => ({ first: async () => null }) }),
    } as never;
    await expect(recordDailyUsageUnits(
      db, "org-a", "provider", "model", 10, 5,
      new Date("2026-12-03T00:00:00.000Z"),
    )).resolves.toBe(false);
    await expect(recordDailyUsageUnits(db, "org-a", "provider", "model", -1, 1)).rejects.toThrow("Usage units");
    await expect(recordDailyUsageUnits(db, "org-a", "provider", "model", 0, 0)).rejects.toThrow("Usage units");
  });

});
