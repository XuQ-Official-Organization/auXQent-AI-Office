import type { ProviderModelDescriptor } from "./provider-adapters";

export interface ProviderExecutionGateEnv {
  AI_PROVIDER_EXECUTION_ENABLED?: string;
  AI_PROVIDER_KILL_SWITCH?: string;
  AI_PROVIDER_ALLOW_PAID?: string;
}

export interface ProviderExecutionGateInput {
  providerEnabled: boolean;
  modelEnabled: boolean;
  credentialStatus: "configured" | "revoked" | "disabled" | "missing";
  adapterRegistered: boolean;
  model: ProviderModelDescriptor;
  requestedOutputTokens: number;
  dailyQuotaAvailable: boolean;
  budgetAvailable: boolean;
}

export type ProviderExecutionGateResult =
  | { allowed: true; maxOutputTokens: number }
  | {
      allowed: false;
      code:
        | "PROVIDER_EXECUTION_DISABLED"
        | "PROVIDER_KILL_SWITCH_ACTIVE"
        | "PROVIDER_DISABLED"
        | "MODEL_DISABLED"
        | "CREDENTIAL_UNAVAILABLE"
        | "ADAPTER_UNAVAILABLE"
        | "PAID_PROVIDER_NOT_ALLOWED"
        | "MODEL_ELIGIBILITY_UNVERIFIED"
        | "OUTPUT_LIMIT_INVALID"
        | "DAILY_QUOTA_EXHAUSTED"
        | "BUDGET_EXHAUSTED";
    };

function enabled(value: string | undefined): boolean {
  return value === "true";
}

/**
 * Pure, fail-closed preflight policy. It does not reserve quota, access credentials,
 * call an adapter, or make a network request. Runtime wiring must call this gate
 * before any future provider invocation and separately perform atomic quota/budget
 * reservation immediately before execution.
 */
export function evaluateProviderExecutionGate(
  env: ProviderExecutionGateEnv,
  input: ProviderExecutionGateInput,
): ProviderExecutionGateResult {
  if (enabled(env.AI_PROVIDER_KILL_SWITCH)) {
    return { allowed: false, code: "PROVIDER_KILL_SWITCH_ACTIVE" };
  }
  if (!enabled(env.AI_PROVIDER_EXECUTION_ENABLED)) {
    return { allowed: false, code: "PROVIDER_EXECUTION_DISABLED" };
  }
  if (!input.providerEnabled) return { allowed: false, code: "PROVIDER_DISABLED" };
  if (!input.modelEnabled) return { allowed: false, code: "MODEL_DISABLED" };
  if (input.credentialStatus !== "configured") {
    return { allowed: false, code: "CREDENTIAL_UNAVAILABLE" };
  }
  if (!input.adapterRegistered) return { allowed: false, code: "ADAPTER_UNAVAILABLE" };
  if (input.model.freeEligibility === "unverified") {
    return { allowed: false, code: "MODEL_ELIGIBILITY_UNVERIFIED" };
  }
  if (input.model.freeEligibility === "paid" && !enabled(env.AI_PROVIDER_ALLOW_PAID)) {
    return { allowed: false, code: "PAID_PROVIDER_NOT_ALLOWED" };
  }
  if (
    !Number.isSafeInteger(input.requestedOutputTokens) ||
    input.requestedOutputTokens < 1 ||
    input.requestedOutputTokens > input.model.maxOutputTokens
  ) {
    return { allowed: false, code: "OUTPUT_LIMIT_INVALID" };
  }
  if (!input.dailyQuotaAvailable) return { allowed: false, code: "DAILY_QUOTA_EXHAUSTED" };
  if (!input.budgetAvailable) return { allowed: false, code: "BUDGET_EXHAUSTED" };
  return { allowed: true, maxOutputTokens: input.requestedOutputTokens };
}
