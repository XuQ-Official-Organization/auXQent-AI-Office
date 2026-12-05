import type { ActionApproval, ActionPolicyDecision, ActionPolicyInput } from "./action-policy";

export interface ActionApprovalLookup {
  ownerId: string;
  actorId: string;
  approverId: string;
  approvalId: string;
  action: string;
  targetId: string;
}
export interface ActionApprovalConsumption extends ActionApprovalLookup {}

export interface ActionExecutionGateDependencies {
  evaluate(input: ActionPolicyInput): ActionPolicyDecision;
  getApproval(input: ActionApprovalLookup): Promise<ActionApproval | null>;
  consumeApproval(input: ActionApprovalConsumption): Promise<boolean>;
}

/**
 * Shared execution boundary for future mutations and external operations.
 * A successful non-read decision consumes its exact approval immediately
 * before the caller performs the side effect. Callers MUST stop unless allowed.
 */
export async function authorizeActionExecution(
  input: Omit<ActionPolicyInput, "approval"> & {
    approvalId?: string | null;
    approverId: string;
  },
  dependencies: ActionExecutionGateDependencies
): Promise<ActionPolicyDecision> {
  const { approvalId, approverId, ...policyInput } = input;
  if (policyInput.risk === "read") {
    return dependencies.evaluate({ ...policyInput, approval: null });
  }

  if (!approvalId) {
    return dependencies.evaluate({ ...policyInput, approval: null });
  }

  const approvalInput: ActionApprovalLookup = {
    ownerId: policyInput.ownerId,
    actorId: policyInput.actorId,
    approverId,
    approvalId,
    action: policyInput.action,
    targetId: policyInput.targetId
  };
  const approval = await dependencies.getApproval(approvalInput);
  const decision = dependencies.evaluate({ ...policyInput, approval });
  if (!decision.allowed) return decision;

  const consumed = await dependencies.consumeApproval(approvalInput);
  if (!consumed) {
    return dependencies.evaluate({
      ...policyInput,
      approval: { ...approval!, consumedAt: policyInput.now ?? Date.now() }
    });
  }
  return decision;
}
