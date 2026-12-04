import { describe, expect, it, vi } from "vitest";
import { AIProviderAdapterRegistry, type AIProviderAdapter } from "../src/provider-adapters";

function adapter(providerKey: string): AIProviderAdapter {
  return {
    providerKey,
    checkHealth: vi.fn(async () => ({ healthy: true, checkedAt: new Date(0).toISOString(), category: "healthy" as const })),
    discoverModels: vi.fn(async () => []),
    infer: vi.fn(async () => ({ output: "test" })),
  };
}

describe("AI provider adapter registry", () => {
  it("starts empty and does not activate or call providers", () => {
    const registry = new AIProviderAdapterRegistry();
    expect(registry.listProviderKeys()).toEqual([]);
  });

  it("registers provider-neutral adapters without making network requests", () => {
    const registry = new AIProviderAdapterRegistry();
    const mock = adapter("example-provider");
    registry.register(mock);
    expect(registry.get("EXAMPLE-PROVIDER")).toBe(mock);
    expect(registry.listProviderKeys()).toEqual(["example-provider"]);
    expect(mock.checkHealth).not.toHaveBeenCalled();
    expect(mock.discoverModels).not.toHaveBeenCalled();
    expect(mock.infer).not.toHaveBeenCalled();
  });

  it("rejects duplicate and malformed provider keys", () => {
    const registry = new AIProviderAdapterRegistry();
    registry.register(adapter("example-provider"));
    expect(() => registry.register(adapter("example-provider"))).toThrow("PROVIDER_ADAPTER_ALREADY_REGISTERED");
    expect(() => registry.register(adapter("invalid key"))).toThrow("PROVIDER_ADAPTER_KEY_INVALID");
  });

  it("returns no adapter for an unselected provider", () => {
    const registry = new AIProviderAdapterRegistry();
    expect(registry.get("not-selected")).toBeUndefined();
  });
});
