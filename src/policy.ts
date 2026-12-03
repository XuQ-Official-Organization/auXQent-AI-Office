export type Role = "owner" | "admin" | "manager" | "member" | "viewer" | "agent";
export type PolicyEffect = "allow" | "deny" | "require_approval";

export interface PolicyContext {
  actorId: string;
  role: Role;
  action: string;
  targetType?: string;
  targetId?: string;
  requesterId?: string;
  approvalVerified?: boolean;
  approvalApproverId?: string;
  approvalApproverRole?: Role;
  toolEnabled?: boolean;
  providerFreeEligible?: boolean;
  quotaAvailable?: boolean;
}

export interface PolicyDecision {
  effect: PolicyEffect;
  reason: string;
}

const permissions: Record<Role, ReadonlySet<string>> = {
  owner: new Set([
    "organization.read", "organization.manage", "member.read", "member.manage",
    "conversation.read", "message.send",
    "project.read", "project.create", "project.update",
    "agent.read", "agent.manage", "task.read", "task.create", "task.update", "task.cancel",
    "knowledge.read", "knowledge.create", "knowledge.update",
    "approval.read", "approval.decide", "approval.request", "automation.read", "automation.manage",
    "analytics.read", "audit.read", "provider.read", "provider.configure", "provider.invoke", "mcp.read",
    "mcp.execute", "automation.enable", "external.send", "production.deploy",
    "secrets.write", "data.export", "data.delete", "central_agent.plan.execute",
  ]),
  admin: new Set([
    "organization.read", "member.read", "member.manage",
    "conversation.read", "message.send",
    "project.read", "project.create", "project.update", "project.archive",
    "agent.read", "agent.manage", "task.read", "task.create", "task.update", "task.cancel",
    "knowledge.read", "knowledge.create", "knowledge.update", "knowledge.delete",
    "approval.read", "approval.decide", "approval.request", "automation.read", "automation.manage",
    "analytics.read", "audit.read", "provider.read", "provider.invoke", "mcp.read",
  ]),
  manager: new Set([
    "organization.read", "member.read", "conversation.read", "message.send", "project.read", "project.create", "project.update",
    "agent.read", "task.read", "task.create", "task.update", "task.cancel",
    "knowledge.read", "knowledge.create", "knowledge.update",
    "approval.request", "automation.read", "analytics.read",
  ]),
  member: new Set([
    "organization.read", "conversation.read", "message.send", "project.read", "agent.read", "task.read", "task.create", "task.update", "task.cancel",
    "knowledge.read", "knowledge.create", "knowledge.update", "approval.request",
  ]),
  viewer: new Set([
    "organization.read", "conversation.read", "project.read", "agent.read", "task.read", "knowledge.read",
    "analytics.read",
  ]),
  agent: new Set([
    "organization.read", "project.read", "agent.read", "task.read", "task.create", "task.update",
    "knowledge.read", "knowledge.create", "knowledge.update", "provider.invoke",
    "mcp.execute", "external.send", "approval.request",
  ]),
};

export const approvalGatedActions = new Set([
  "project.archive",
  "knowledge.delete",
  "automation.enable",
  "external.send",
  "mcp.execute",
  "production.deploy",
  "secrets.write",
  "billing.enable",
  "data.export",
  "data.delete",
  "central_agent.plan.execute",
]);

export function evaluatePolicy(context: PolicyContext): PolicyDecision {
  if (!context.actorId || !context.action) {
    return { effect: "deny", reason: "Missing actor or action." };
  }

  if (context.action === "billing.enable") {
    return { effect: "deny", reason: "The zero-cost policy prohibits enabling paid billing." };
  }

  if (context.action === "mcp.execute" && context.toolEnabled !== true) {
    return { effect: "deny", reason: "MCP tool execution is disabled by default." };
  }

  if (context.action === "provider.invoke") {
    if (context.providerFreeEligible !== true) {
      return { effect: "deny", reason: "Provider/model is not verified as free eligible." };
    }
    if (context.quotaAvailable !== true) {
      return { effect: "deny", reason: "The free-tier quota is exhausted or cannot be verified." };
    }
  }

  if (approvalGatedActions.has(context.action)) {
    if (context.approvalVerified !== true || !context.approvalApproverId) {
      return { effect: "require_approval", reason: "This action requires a verified owner approval." };
    }
    if (context.approvalApproverRole !== "owner") {
      return { effect: "deny", reason: "Only the organization owner may authorize this action." };
    }
    const requesterId = context.requesterId ?? context.actorId;
    if (context.approvalApproverId === requesterId && context.role !== "owner") {
      return { effect: "deny", reason: "A non-owner requester cannot approve its own request." };
    }
  }

  const allowed = permissions[context.role]?.has(context.action) ?? false;
  if (!allowed) {
    return { effect: "deny", reason: "The role does not grant this action." };
  }

  return { effect: "allow", reason: "The action is allowed by the role policy." };
}
