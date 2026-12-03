import { describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/types";

describe("scheduled task maintenance safety gate", () => {
  it("does not query or mutate D1 unless explicitly enabled", async () => {
    const prepare = vi.fn();
    const waitUntil = vi.fn();
    const env = {
      TASK_MAINTENANCE_ENABLED: "false",
      DB: { prepare },
    } as unknown as Env;
    await worker.scheduled?.({} as ScheduledController, env, { waitUntil } as unknown as ExecutionContext);
    expect(prepare).not.toHaveBeenCalled();
    expect(waitUntil).not.toHaveBeenCalled();
  });

  it("remains disabled when the environment flag is absent", async () => {
    const prepare = vi.fn();
    const waitUntil = vi.fn();
    const env = { DB: { prepare } } as unknown as Env;
    await worker.scheduled?.({} as ScheduledController, env, { waitUntil } as unknown as ExecutionContext);
    expect(prepare).not.toHaveBeenCalled();
    expect(waitUntil).not.toHaveBeenCalled();
  });
  it("runs the typed task executor only behind its independent feature gate", async () => {
    const queries: string[] = [];
    let scheduledWork: Promise<unknown> | undefined;
    const db = {
      prepare(sql: string) {
        return {
          bind() { return this; },
          async all() {
            queries.push(sql);
            return { results: [] };
          },
        };
      },
      batch: vi.fn(),
    };
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const env = { TASK_EXECUTION_ENABLED: "true", DB: db } as unknown as Env;
    await worker.scheduled?.({} as ScheduledController, env, {
      waitUntil(promise: Promise<unknown>) { scheduledWork = promise; },
    } as unknown as ExecutionContext);
    await scheduledWork;
    expect(queries).toContain("SELECT id FROM organizations WHERE status = 'active' ORDER BY id LIMIT 50");
    expect(db.batch).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it("runs retention cleanup only when its independent feature gate is enabled", async () => {
    const queries: string[] = [];
    let scheduledWork: Promise<unknown> | undefined;
    const batch = vi.fn();
    const db = {
      prepare(sql: string) {
        return {
          bind() { return this; },
          async all() {
            queries.push(sql);
            return sql.startsWith("SELECT id FROM organizations")
              ? { results: [{ id: "org-1" }] }
              : { results: [] };
          },
        };
      },
      batch,
    };
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const env = { DATA_RETENTION_ENABLED: "true", DB: db } as unknown as Env;
    await worker.scheduled?.({} as ScheduledController, env, {
      waitUntil(promise: Promise<unknown>) { scheduledWork = promise; },
    } as unknown as ExecutionContext);
    await scheduledWork;
    expect(queries.some(sql => sql.includes("FROM retention_policies") && sql.includes("notifications"))).toBe(true);
    expect(batch).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it("runs only the automation scheduler when its separate feature gate is enabled", async () => {
    const queries: string[] = [];
    let scheduledWork: Promise<unknown> | undefined;
    const batch = vi.fn();
    const db = {
      prepare(sql: string) {
        return {
          bind() { return this; },
          async all() { queries.push(sql); return { results: [] }; },
        };
      },
      batch,
    };
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const env = { AUTOMATION_SCHEDULER_ENABLED: "true", DB: db } as unknown as Env;
    await worker.scheduled?.({} as ScheduledController, env, {
      waitUntil(promise: Promise<unknown>) { scheduledWork = promise; },
    } as unknown as ExecutionContext);
    await scheduledWork;
    expect(queries.some(sql => sql.includes("FROM automations") && sql.includes("status = 'active'"))).toBe(true);
    expect(batch).not.toHaveBeenCalled();
    log.mockRestore();
  });

});
