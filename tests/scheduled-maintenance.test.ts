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
});
