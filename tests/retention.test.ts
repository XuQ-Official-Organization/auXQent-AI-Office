import { describe, expect, it, vi } from "vitest";
import { purgeExpiredRetentionData, type RetentionDatabase } from "../src/retention";

describe("bounded retention cleanup", () => {

  it("validates only exact allowlisted retention policy input", async () => {
    const { validateRetentionPolicyInput } = await import("../src/retention");
    expect(validateRetentionPolicyInput({ recordType: "notifications", retentionDays: 30 }))
      .toEqual({ recordType: "notifications", retentionDays: 30 });
    expect(validateRetentionPolicyInput({ recordType: "metric_snapshots", retentionDays: 3650 }))
      .toEqual({ recordType: "metric_snapshots", retentionDays: 3650 });
    expect(validateRetentionPolicyInput({ recordType: "audit_events", retentionDays: 1 })).toBeNull();
    expect(validateRetentionPolicyInput({ recordType: "notifications", retentionDays: 0 })).toBeNull();
    expect(validateRetentionPolicyInput({ recordType: "notifications", retentionDays: 3651 })).toBeNull();
    expect(validateRetentionPolicyInput({ recordType: "notifications", retentionDays: 30, extra: true })).toBeNull();
  });

  it("purges only allowlisted ephemeral records and audits before deletion", async () => {
    const statements: string[] = [];
    let queryIndex = 0;
    const db: RetentionDatabase = {
      prepare(sql) {
        statements.push(sql);
        return {
          bind() { return this; },
          all: async <T>() => {
            const rows = queryIndex++ === 0
              ? [
                  { recordType: "notifications", retentionDays: 30 },
                  { recordType: "metric_snapshots", retentionDays: 90 },
                ]
              : [{ count: 12 }];
            return { results: rows as T[] };
          },
        };
      },
      batch: vi.fn(async () => [
        { meta: { changes: 1 } },
        { meta: { changes: 12 } },
        { meta: { changes: 1 } },
      ]),
    };
    const result = await purgeExpiredRetentionData(db, "org-1", "2026-12-03T10:00:00.000Z");
    expect(result).toEqual({
      policiesChecked: 2, recordsDeleted: 24, auditEventsWritten: 2, skippedPolicies: 0,
    });
    expect(statements).toHaveLength(9);
    expect(statements[0]).toContain("FROM retention_policies");
    expect(statements[0]).toContain("IN ('notifications','metric_snapshots')");
    expect(statements[1]).toContain("COUNT(*) AS count FROM notifications");
    expect(statements[2]).toContain("retention.cleanup.started");
    expect(statements[3]).toContain("DELETE FROM notifications");
    expect(statements[3]).toContain("LIMIT ?");
    expect(statements[3]).toContain("EXISTS (SELECT 1 FROM audit_events");
    expect(statements[4]).toContain("retention.records.purged");
    expect(statements[5]).toContain("COUNT(*) AS count FROM metric_snapshots");
    expect(statements[7]).toContain("DELETE FROM metric_snapshots");
    expect(statements[7]).toContain("LIMIT ?");
    expect(statements[7]).toContain("EXISTS (SELECT 1 FROM audit_events");
  });

  it("does not query or delete records for inactive organizations", async () => {
    const all = vi.fn();
    const batch = vi.fn();
    const db: RetentionDatabase = {
      prepare(sql) {
        return {
          bind() { return this; },
          all: async <T>() => { all(); return { results: [] as T[] }; },
        };
      },
      batch,
    };
    await expect(purgeExpiredRetentionData(db, "org-inactive")).resolves.toEqual({
      policiesChecked: 0, recordsDeleted: 0, auditEventsWritten: 0, skippedPolicies: 0,
    });
    expect(all).toHaveBeenCalledTimes(1);
    expect(batch).not.toHaveBeenCalled();
  });

  it("skips malformed, excessive, and non-allowlisted retention policies", async () => {
    const batch = vi.fn();
    const db: RetentionDatabase = {
      prepare() {
        return {
          bind() { return this; },
          all: async <T>() => ({ results: [
            { recordType: "notifications", retentionDays: 0 },
            { recordType: "metric_snapshots", retentionDays: 3651 },
            { recordType: "audit_events", retentionDays: 1 },
          ] as T[] }),
        };
      },
      batch,
    };
    await expect(purgeExpiredRetentionData(db, "org-1")).resolves.toMatchObject({
      policiesChecked: 3, skippedPolicies: 3, recordsDeleted: 0,
    });
    expect(batch).not.toHaveBeenCalled();
  });

  it("rejects invalid identity and timestamp before database access", async () => {
    const prepare = vi.fn();
    const db: RetentionDatabase = {
      prepare: () => { prepare(); return { bind() { return this; }, all: async <T>() => ({ results: [] as T[] }) }; },
      batch: vi.fn(),
    };
    await expect(purgeExpiredRetentionData(db, "", "2026-12-03T10:00:00.000Z")).rejects.toThrow("invalid");
    await expect(purgeExpiredRetentionData(db, "org-1", "invalid")).rejects.toThrow("invalid");
    expect(prepare).not.toHaveBeenCalled();
  });

  it("does not delete when the audit record cannot be created", async () => {
    let queryIndex = 0;
    const db: RetentionDatabase = {
      prepare() {
        return {
          bind() { return this; },
          all: async <T>() => {
            const rows = queryIndex++ === 0
              ? [{ recordType: "notifications", retentionDays: 30 }]
              : [{ count: 3 }];
            return { results: rows as T[] };
          },
        };
      },
      batch: vi.fn(async () => [
        { meta: { changes: 0 } },
        { meta: { changes: 0 } },
        { meta: { changes: 0 } },
      ]),
    };
    await expect(purgeExpiredRetentionData(db, "org-1", "2026-12-03T10:00:00.000Z"))
      .resolves.toMatchObject({ recordsDeleted: 0, auditEventsWritten: 0, skippedPolicies: 1 });
  });
});
