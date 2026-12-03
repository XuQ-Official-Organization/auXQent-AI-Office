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
      role: "agent",
      action: "external.send",
      requesterId: "agent-1",
    });
    expect(result.effect).toBe("require_approval");
  });

  it("prevents self-approval", () => {
    const result = evaluatePolicy({
      actorId: "owner-1",
      role: "agent",
      action: "external.send",
      requesterId: "agent-1",
      approvalVerified: true,
      approvalApproverId: "agent-1",
      approvalApproverRole: "owner",
    });
    expect(result.effect).toBe("deny");
  });

  it("allows a high-impact action only after a verified owner approval", () => {
    const result = evaluatePolicy({
      actorId: "agent-1",
      role: "agent",
      action: "mcp.execute",
      toolEnabled: true,
      approvalVerified: true,
      approvalApproverId: "owner-1",
      approvalApproverRole: "owner",
    });
    expect(result.effect).toBe("allow");
  });

  it("restricts automation management to owner and admin roles", () => {
    expect(evaluatePolicy({
      actorId: "manager-1",
      role: "manager",
      action: "automation.manage",
    }).effect).toBe("deny");
    expect(evaluatePolicy({
      actorId: "owner-1",
      role: "owner",
      action: "automation.manage",
    }).effect).toBe("allow");
  });

  it("requires owner approval before automation activation", () => {
    expect(evaluatePolicy({
      actorId: "admin-1",
      role: "admin",
      action: "automation.enable",
    }).effect).toBe("require_approval");
  });

  it("allows members to read internal conversations", () => {
    expect(evaluatePolicy({
      actorId: "member-1",
      role: "member",
      action: "conversation.read",
    }).effect).toBe("allow");
  });

  it("allows viewers to read but not send internal messages", () => {
    expect(evaluatePolicy({
      actorId: "viewer-1",
      role: "viewer",
      action: "conversation.read",
    }).effect).toBe("allow");
  });

  it("allows members to send internal messages", () => {
    expect(evaluatePolicy({
      actorId: "member-1",
      role: "member",
      action: "message.send",
    }).effect).toBe("allow");
  });

  it("keeps viewers read-only in the messenger", () => {
    expect(evaluatePolicy({
      actorId: "viewer-1",
      role: "viewer",
      action: "message.send",
    }).effect).toBe("deny");
  });

  it("allows members to request cancellation, with ownership checked by the task API", () => {
    expect(evaluatePolicy({
      actorId: "member-1",
      role: "member",
      action: "task.cancel",
    }).effect).toBe("allow");
  });

  it("allows members to request owner approval", () => {
    const result = evaluatePolicy({
      actorId: "member-1",
      role: "member",
      action: "approval.request",
    });
    expect(result.effect).toBe("allow");
  });

  it("always denies paid billing activation", () => {
    const result = evaluatePolicy({
      actorId: "owner-1",
      role: "owner",
      action: "billing.enable",
      approvalVerified: true,
      approvalApproverId: "owner-1",
      approvalApproverRole: "owner",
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

  it("allows members to create Shared Brain records", () => {
    expect(evaluatePolicy({
      actorId: "member-1",
      role: "member",
      action: "knowledge.create",
    }).effect).toBe("allow");
  });

  it("allows managers to create Shared Brain records", () => {
    expect(evaluatePolicy({
      actorId: "manager-1",
      role: "manager",
      action: "knowledge.create",
    }).effect).toBe("allow");
  });

  it("keeps viewers read-only for Shared Brain records", () => {
    expect(evaluatePolicy({
      actorId: "viewer-1",
      role: "viewer",
      action: "knowledge.create",
    }).effect).toBe("deny");
  });

  it("allows viewers to read Shared Brain records", () => {
    expect(evaluatePolicy({
      actorId: "viewer-1",
      role: "viewer",
      action: "knowledge.read",
    }).effect).toBe("allow");
  });

  it("restricts organization invitation and project membership management to owners and admins", () => {
    expect(evaluatePolicy({ actorId: "owner-1", role: "owner", action: "member.manage" }).effect).toBe("allow");
    expect(evaluatePolicy({ actorId: "admin-1", role: "admin", action: "member.manage" }).effect).toBe("allow");
    expect(evaluatePolicy({ actorId: "manager-1", role: "manager", action: "member.manage" }).effect).toBe("deny");
    expect(evaluatePolicy({ actorId: "member-1", role: "member", action: "member.manage" }).effect).toBe("deny");
    expect(evaluatePolicy({ actorId: "viewer-1", role: "viewer", action: "member.manage" }).effect).toBe("deny");
  });

  it("restricts provider configuration and MCP registry changes to the owner", () => {
    expect(evaluatePolicy({ actorId: "owner-1", role: "owner", action: "provider.configure" }).effect).toBe("allow");
    expect(evaluatePolicy({ actorId: "admin-1", role: "admin", action: "provider.configure" }).effect).toBe("deny");
    expect(evaluatePolicy({ actorId: "owner-1", role: "owner", action: "organization.manage" }).effect).toBe("allow");
    expect(evaluatePolicy({ actorId: "admin-1", role: "admin", action: "organization.manage" }).effect).toBe("deny");
  });

  it("does not let owner approval bypass a role that lacks the requested permission", () => {
    const result = evaluatePolicy({
      actorId: "viewer-1",
      role: "viewer",
      action: "mcp.execute",
      toolEnabled: true,
      approvalVerified: true,
      approvalApproverId: "owner-1",
      approvalApproverRole: "owner",
      requesterId: "viewer-1",
    });
    expect(result.effect).toBe("deny");
  });

  it("keeps MCP disabled even when an approval record is supplied", () => {
    const result = evaluatePolicy({
      actorId: "agent-1",
      role: "agent",
      action: "mcp.execute",
      toolEnabled: false,
      approvalVerified: true,
      approvalApproverId: "owner-1",
      approvalApproverRole: "owner",
    });
    expect(result.effect).toBe("deny");
  });

  it("does not allow an unverified approver role to authorize external sending", () => {
    const result = evaluatePolicy({
      actorId: "agent-1",
      role: "agent",
      action: "external.send",
      approvalVerified: true,
      approvalApproverId: "admin-1",
      approvalApproverRole: "admin",
    });
    expect(result.effect).toBe("deny");
  });

  it("does not allow agents to manage organization membership", () => {
    expect(evaluatePolicy({
      actorId: "agent-1",
      role: "agent",
      action: "member.manage",
    }).effect).toBe("deny");
  });
  it("requires a verified owner approval before Central Agent plan execution", () => {
    expect(evaluatePolicy({
      actorId: "owner-1", role: "owner", action: "central_agent.plan.execute",
    }).effect).toBe("require_approval");
    expect(evaluatePolicy({
      actorId: "owner-1", role: "owner", action: "central_agent.plan.execute",
      approvalVerified: true, approvalApproverId: "owner-1", approvalApproverRole: "owner",
    }).effect).toBe("allow");
    expect(evaluatePolicy({
      actorId: "admin-1", role: "admin", action: "central_agent.plan.execute",
      approvalVerified: true, approvalApproverId: "owner-1", approvalApproverRole: "owner",
    }).effect).toBe("deny");
  });

});
