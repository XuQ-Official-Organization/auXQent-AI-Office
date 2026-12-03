import { describe, expect, it, vi } from "vitest";
import { scheduleDueAutomations, type AutomationSchedulerDatabase } from "../src/automation-scheduler";

describe("idempotent automation schedule ticks", () => {
  it("creates one pending run and audit event for the current UTC interval bucket", async () => {
    const statements: string[] = [];
    const queries: string[] = [];
    const db: AutomationSchedulerDatabase = {
      prepare(sql) {
        queries.push(sql);
        return {
          bind() { statements.push(sql); return this; },
          async all<T>() {
            return { results: [{
              id: "automation-1",
              organizationId: "org-1",
              triggerConfig: JSON.stringify({ intervalMinutes: 15 }),
              createdAt: "2026-12-03T10:00:00.000Z",
            }] as T[] };
          },
        };
      },
      batch: vi.fn(async items => items.map(() => ({ meta: { changes: 1 } }))),
    };
    const result = await scheduleDueAutomations(db, "2026-12-03T10:37:00.000Z");
    expect(result).toEqual({ scanned: 1, created: 1, skipped: 0, invalid: 0 });
    expect(db.batch).toHaveBeenCalledTimes(1);
    expect(statements[0]).toContain("ON CONFLICT(automation_id, scheduled_for) DO NOTHING");
    expect(statements[1]).toContain("INSERT INTO automation_runs");
    expect(statements[1]).toContain("WHERE changes() = 1");
    expect(statements[2]).toContain("automation.schedule.tick");
    expect(queries[0]).toContain("JOIN organizations o");
    expect(queries[0]).toContain("o.status = 'active'");
  });

  it("does not create a duplicate run when the interval bucket already exists", async () => {
    const db: AutomationSchedulerDatabase = {
      prepare() {
        return {
          bind() { return this; },
          async all<T>() {
            return { results: [{
              id: "automation-1",
              organizationId: "org-1",
              triggerConfig: JSON.stringify({ intervalMinutes: 15 }),
              createdAt: "2026-12-03T10:00:00.000Z",
            }] as T[] };
          },
        };
      },
      batch: vi.fn(async () => [
        { meta: { changes: 0 } }, { meta: { changes: 0 } }, { meta: { changes: 0 } },
      ]),
    };
    const result = await scheduleDueAutomations(db, "2026-12-03T10:37:00.000Z");
    expect(result.created).toBe(0);
    expect(result.skipped).toBe(1);
  });

  it("skips invalid trigger configuration and automations not yet due", async () => {
    const db: AutomationSchedulerDatabase = {
      prepare() {
        return {
          bind() { return this; },
          async all<T>() {
            return { results: [
              { id: "bad", organizationId: "org-1", triggerConfig: "{", createdAt: "2026-12-03T10:00:00.000Z" },
              { id: "future", organizationId: "org-1", triggerConfig: JSON.stringify({ intervalMinutes: 15 }), createdAt: "2026-12-03T11:00:00.000Z" },
            ] as T[] };
          },
        };
      },
      batch: vi.fn(async () => []),
    };
    const result = await scheduleDueAutomations(db, "2026-12-03T10:37:00.000Z");
    expect(result).toEqual({ scanned: 2, created: 0, skipped: 1, invalid: 1 });
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("rejects an invalid scheduler timestamp before querying the database", async () => {
    const prepare = vi.fn();
    const db = {
      prepare,
      batch: vi.fn(),
    } as unknown as AutomationSchedulerDatabase;
    await expect(scheduleDueAutomations(db, "invalid")).rejects.toThrow("timestamp");
    expect(prepare).not.toHaveBeenCalled();
  });
});
