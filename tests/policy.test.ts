import { describe, expect, it } from "vitest";
import { evaluatePolicy } from "../src/policy";

describe("evaluatePolicy", () => {
  it("denies actions not explicitly granted to the role", () => {
    expect(evaluatePolicy({
      actorId: "member-1",
      role: "member",
      action: "organization.manage",
    }).effect).toBe("deny");
  });

  it("denies MCP execution unless the tool is enabled", () => {
    const result = evaluatePolicy({
      actorId: "owner-1",
      role: "owner",
      action: "mcp.execute",
      toolEnabled: false,
    });
    expect(result.effect).toBe("deny");
  });

  it("requires owner approval for external side effects", () => {
    const result = evaluatePolicy({
      actorId: "agent-1",
      role: "owner",
      action: "external.send",
      requesterId: "agent-1",
    });
    expect(result.effect).toBe("require_approval");
  });

  it("prevents self-approval", () => {
    const result = evaluatePolicy({
      actorId: "owner-1",
      role: "owner",
      action: "external.send",
      requesterId: "agent-1",
      approvalVerified: true,
      approvalApproverId: "agent-1",
    });
    expect(result.effect).toBe("deny");
  });

  it("blocks paid or unverified AI models", () => {
    const result = evaluatePolicy({
      actorId: "owner-1",
      role: "owner",
      action: "provider.invoke",
      providerFreeEligible: false,
      quotaAvailable: true,
    });
    expect(result.effect).toBe("deny");
  });

  it("blocks AI when quota is exhausted", () => {
    const result = evaluatePolicy({
      actorId: "owner-1",
      role: "owner",
      action: "provider.invoke",
      providerFreeEligible: true,
      quotaAvailable: false,
    });
    expect(result.effect).toBe("deny");
  });
});
