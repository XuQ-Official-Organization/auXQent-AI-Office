import { describe, expect, it } from "vitest";
import { evaluateProviderExecutionGate, type ProviderExecutionGateInput } from "../src/provider-execution-gate";

const model = {
  modelKey: "example-model",
  displayName: "Example Model",
  capabilities: ["text_generation" as const],
  maxOutputTokens: 512,
  freeEligibility: "verified_free" as const,
};

const ready: ProviderExecutionGateInput = {
  providerEnabled: true,
  modelEnabled: true,
  credentialStatus: "configured",
  adapterRegistered: true,
  model,
  requestedOutputTokens: 128,
  dailyQuotaAvailable: true,
  budgetAvailable: true,
};

describe("AI provider execution preflight gate", () => {
  it("fails closed when execution is not explicitly enabled", () => {
    expect(evaluateProviderExecutionGate({}, ready)).toEqual({
      allowed: false,
      code: "PROVIDER_EXECUTION_DISABLED",
    });
  });

  it("allows only a fully eligible request after explicit execution enablement", () => {
    expect(evaluateProviderExecutionGate({ AI_PROVIDER_EXECUTION_ENABLED: "true" }, ready)).toEqual({
      allowed: true,
      maxOutputTokens: 128,
    });
  });

  it("gives the global kill switch priority over every other setting", () => {
    expect(evaluateProviderExecutionGate({
      AI_PROVIDER_EXECUTION_ENABLED: "true",
      AI_PROVIDER_KILL_SWITCH: "true",
    }, ready)).toEqual({ allowed: false, code: "PROVIDER_KILL_SWITCH_ACTIVE" });
  });

  it("rejects disabled provider, model, missing credentials, or adapter", () => {
    const env = { AI_PROVIDER_EXECUTION_ENABLED: "true" };
    expect(evaluateProviderExecutionGate(env, { ...ready, providerEnabled: false })).toMatchObject({ code: "PROVIDER_DISABLED" });
    expect(evaluateProviderExecutionGate(env, { ...ready, modelEnabled: false })).toMatchObject({ code: "MODEL_DISABLED" });
    expect(evaluateProviderExecutionGate(env, { ...ready, credentialStatus: "revoked" })).toMatchObject({ code: "CREDENTIAL_UNAVAILABLE" });
    expect(evaluateProviderExecutionGate(env, { ...ready, adapterRegistered: false })).toMatchObject({ code: "ADAPTER_UNAVAILABLE" });
  });

  it("rejects unverified or paid models unless a separate paid-provider flag is enabled", () => {
    const env = { AI_PROVIDER_EXECUTION_ENABLED: "true" };
    const paidModel = { ...model, freeEligibility: "unverified" as const };
    expect(evaluateProviderExecutionGate(env, { ...ready, model: paidModel })).toMatchObject({ code: "PAID_PROVIDER_NOT_ALLOWED" });
    expect(evaluateProviderExecutionGate({
      ...env,
      AI_PROVIDER_ALLOW_PAID: "true",
    }, { ...ready, model: paidModel })).toMatchObject({ allowed: true });
  });

  it("enforces output bounds and both quota and budget availability", () => {
    const env = { AI_PROVIDER_EXECUTION_ENABLED: "true" };
    expect(evaluateProviderExecutionGate(env, { ...ready, requestedOutputTokens: 0 })).toMatchObject({ code: "OUTPUT_LIMIT_INVALID" });
    expect(evaluateProviderExecutionGate(env, { ...ready, requestedOutputTokens: 513 })).toMatchObject({ code: "OUTPUT_LIMIT_INVALID" });
    expect(evaluateProviderExecutionGate(env, { ...ready, dailyQuotaAvailable: false })).toMatchObject({ code: "DAILY_QUOTA_EXHAUSTED" });
    expect(evaluateProviderExecutionGate(env, { ...ready, budgetAvailable: false })).toMatchObject({ code: "BUDGET_EXHAUSTED" });
  });
});
