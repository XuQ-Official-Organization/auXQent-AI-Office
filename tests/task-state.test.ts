import { describe, expect, it } from "vitest";
import { canTransitionTask, isTerminalTaskStatus } from "../src/task-state";

describe("task lifecycle", () => {
  it("allows queued tasks to be leased and run", () => {
    expect(canTransitionTask("queued", "leased")).toBe(true);
    expect(canTransitionTask("leased", "running")).toBe(true);
  });

  it("does not allow a task to move from succeeded back to queued", () => {
    expect(canTransitionTask("succeeded", "queued")).toBe(false);
  });

  it("requires approval before a pending task is queued", () => {
    expect(canTransitionTask("pending_approval", "queued")).toBe(true);
    expect(canTransitionTask("pending_approval", "running")).toBe(false);
  });

  it("identifies terminal states", () => {
    expect(isTerminalTaskStatus("succeeded")).toBe(true);
    expect(isTerminalTaskStatus("failed")).toBe(true);
    expect(isTerminalTaskStatus("cancelled")).toBe(true);
    expect(isTerminalTaskStatus("running")).toBe(false);
  });
});
