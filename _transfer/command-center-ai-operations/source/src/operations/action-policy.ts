export type ActionRisk =
  | "read"
  | "reversible"
  | "sensitive"
  | "production"
  | "destructive"
  | "external_execution"
  | "paid_ai";

export type ActionEnvironment = "production" | "staging" | "development" | "other";

export interface ActionApproval {
  id: string;
  ownerId: string;
  actorId: string;
  action: string;
  targetId: string;
  approvedAt: number;
  expiresAt: number;
  consumedAt: number | null;
}

export interface ActionPolicyInput {
  ownerId: string;
  actorId: string;
  connectionOwnerId: string;
  connectionStatus: "connected" | "pending" | "needs_reauthorization" | "degraded" | "disconnected";
  grantedCapabilities: readonly string[];
  requiredCapability: string;
  action: string;
  targetId: string;
  risk: ActionRisk;
  environment: ActionEnvironment;
  approval?: ActionApproval | null;
  flags: {
    stagingWritesEnabled: boolean;
    productionWritesEnabled: boolean;
    externalExecutionEnabled: boolean;
    paidAiEnabled: boolean;
  };
  now?: number;
}

export interface ActionPolicyDecision {
  allowed: boolean;
  reasonCode:
    | "allowed_read"
    | "allowed_approved_action"
    | "owner_mismatch"
    | "connection_unavailable"
    | "capability_not_granted"
    | "staging_writes_disabled"
    | "production_writes_disabled"
    | "external_execution_disabled"
    | "paid_ai_disabled"
    | "explicit_approval_required"
    | "approval_mismatch"
    | "approval_expired"
    | "approval_already_consumed";
}

const deny = (reasonCode: ActionPolicyDecision["reasonCode"]): ActionPolicyDecision => ({
  allowed: false,
  reasonCode
});

/**
 * Central policy gate for provider and internal operations.
 * All non-read actions require a target-bound, actor-bound, time-limited,
 * unused explicit approval. Feature flags are additional hard gates, not
 * substitutes for approval.
 */
export function evaluateActionPolicy(input: ActionPolicyInput): ActionPolicyDecision {
  if (!input.ownerId || input.ownerId !== input.connectionOwnerId) return deny("owner_mismatch");
  if (input.connectionStatus !== "connected") return deny("connection_unavailable");
  if (!input.requiredCapability || !input.grantedCapabilities.includes(input.requiredCapability)) {
    return deny("capability_not_granted");
  }
  if (input.risk === "read") return { allowed: true, reasonCode: "allowed_read" };

  if (input.environment === "staging" && !input.flags.stagingWritesEnabled) {
    return deny("staging_writes_disabled");
  }
  if ((input.environment === "production" || input.risk === "production") && !input.flags.productionWritesEnabled) {
    return deny("production_writes_disabled");
  }
  if (input.risk === "external_execution" && !input.flags.externalExecutionEnabled) {
    return deny("external_execution_disabled");
  }
  if (input.risk === "paid_ai" && !input.flags.paidAiEnabled) {
    return deny("paid_ai_disabled");
  }

  const approval = input.approval;
  if (!approval) return deny("explicit_approval_required");
  if (
    !approval.id ||
    approval.ownerId !== input.ownerId ||
    approval.actorId !== input.actorId ||
    approval.action !== input.action ||
    approval.targetId !== input.targetId
  ) return deny("approval_mismatch");
  if (approval.consumedAt !== null) return deny("approval_already_consumed");

  const now = input.now ?? Date.now();
  if (!Number.isFinite(approval.approvedAt) || approval.approvedAt > now ||
      !Number.isFinite(approval.expiresAt) || approval.expiresAt <= now) {
    return deny("approval_expired");
  }
  return { allowed: true, reasonCode: "allowed_approved_action" };
}
