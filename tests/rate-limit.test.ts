import { describe, expect, it, vi } from "vitest";
import { consumeMemberWriteLimit } from "../src/rate-limit";

describe("durable member write rate limit", () => {
  it("uses an atomic tenant/member-scoped upsert with a bounded fixed window", async () => {
    const first = vi.fn(async () => ({ requestCount: 1 }));
    const bind = vi.fn(() => ({ first }));
    const prepare = vi.fn((_sql: string) => ({ bind }));
    const result = await consumeMemberWriteLimit(
      { prepare } as never, "org-1", "member-1", 120_000, 30, 60_000,
    );
    expect(result).toEqual({ allowed: true, count: 1, retryAfterSeconds: 60 });
    expect(bind).toHaveBeenCalledWith("org-1", "member-1", 120_000, 120_000, 120_000, 120_000, 30);
    const sql = prepare.mock.calls[0]![0];
    expect(sql).toContain("ON CONFLICT(organization_id, member_id, bucket)");
    expect(sql).toContain("request_count < ?");
    expect(sql).toContain("RETURNING request_count AS requestCount");
  });

  it("denies the request when the atomic database reservation reaches the limit", async () => {
    const result = await consumeMemberWriteLimit(
      { prepare: () => ({ bind: () => ({ first: async () => null }) }) } as never,
      "org-1", "member-1", 125_000, 30, 60_000,
    );
    expect(result.allowed).toBe(false);
    expect(result.retryAfterSeconds).toBe(55);
  });

  it("rejects invalid identities and limits before database access", async () => {
    const prepare = vi.fn();
    const db = { prepare } as never;
    await expect(consumeMemberWriteLimit(db, "", "member-1")).rejects.toThrow("identity");
    await expect(consumeMemberWriteLimit(db, "org-1", "member-1", 0, 0)).rejects.toThrow("limit");
    await expect(consumeMemberWriteLimit(db, "org-1", "member-1", -1)).rejects.toThrow("limit");
    expect(prepare).not.toHaveBeenCalled();
  });
});
