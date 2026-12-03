import { describe, expect, it, vi } from "vitest";
import { purgeExpiredRetentionData, type RetentionDatabase } from "../src/retention";

describe("bounded retention cleanup", () => {
  it("purges only allowlisted ephemeral records and writes an audit event", async () => {
    const statements: string[] = [];
    const db: RetentionDatabase = {
      prepare(sql) {
        return {
          bind() { statements.push(sql); return this; },
          all: async <T>() => ({ results: [
            { recordType: "notifications", retentionDays: 30 },
            { recordType: "metric_snapshots", retentionDays: 90 },
          ] as T[] }),
        };
      },
      batch: vi.fn(async () => [
        { meta: { changes: 12 } },
        { meta: { changes: 1 } },
      ]),
    };
    const result = await purgeExpiredRetentionData(db, "org-1", "2026-12-03T10:00:00.000Z");
    expect(result).toEqual({
      policiesChecked: 2, recordsDeleted: 24, auditEventsWritten: 2, skippedPolicies: 0,
    });
    expect(statements).toHaveLength(5);
    expect(statements[0]).toContain("FROM retention_policies");
    expect(statements[0]).toContain("IN ('notifications','metric_snapshots')");
    expect(statements[1]).toContain("DELETE FROM notifications");
    expect(statements[1]).toContain("LIMIT ?");
    expect(statements[2]).toContain("retention.records.purged");
    expect(statements[3]).toContain("DELETE FROM metric_snapshots");
    expect(statements[3]).toContain("LIMIT ?");
    expect(statements[1]).not.toContain("audit_events");
  });

  it("does not query or delete records for inactive organizations", async () => {
    const all = vi.fn();
    const batch = vi.fn();
    const db: RetentionDatabase = {
      prepare(sql) { return { bind() { return this; }, all: async <T>() => { all(); return { results: [] as T[] }; } }; },
      batch,
    };
    await expect(purgeExpiredRetentionData(db, "org-inactive")).resolves.toEqual({
      policiesChecked: 0, recordsDeleted: 0, auditEventsWritten: 0, skippedPolicies: 0,
    });
    expect(all).toHaveBeenCalledTimes(1);
    expect(batch).not.toHaveBeenCalled();
  });

  it("skips malformed or excessive retention periods", async () => {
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

  it("fails closed when deletion succeeds but the audit write does not", async () => {
    const db: RetentionDatabase = {
      prepare() { return { bind() { return this; }, all: async <T>() => ({ results: [
        { recordType: "notifications", retentionDays: 30 },
      ] as T[] }) }; },
      batch: vi.fn(async () => [{ meta: { changes: 3 } }, { meta: { changes: 0 } }]),
    };
    await expect(purgeExpiredRetentionData(db, "org-1", "2026-12-03T10:00:00.000Z"))
      .rejects.toThrow("without its required audit event");
  });
});
