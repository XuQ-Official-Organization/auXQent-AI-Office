export type ProviderModelCapability = "text_generation" | "tool_calling" | "vision" | "embeddings";

export interface ProviderModelDescriptor {
  modelKey: string;
  displayName: string;
  capabilities: ProviderModelCapability[];
  maxOutputTokens: number;
  freeEligibility: "verified_free" | "unverified" | "paid";
}

export interface ProviderHealthResult {
  healthy: boolean;
  checkedAt: string;
  category: "healthy" | "unauthorized" | "rate_limited" | "unavailable" | "configuration_error";
}

export interface ProviderInferenceRequest {
  modelKey: string;
  input: string;
  maxOutputTokens: number;
  signal?: AbortSignal;
}

export interface ProviderInferenceResult {
  output: string;
  inputTokens?: number;
  outputTokens?: number;
  providerRequestId?: string;
}

export interface ProviderAdapterContext {
  organizationId: string;
  providerId: string;
  credential: string;
  fetcher?: typeof fetch;
}

export interface AIProviderAdapter {
  readonly providerKey: string;
  checkHealth(context: ProviderAdapterContext): Promise<ProviderHealthResult>;
  discoverModels(context: ProviderAdapterContext): Promise<ProviderModelDescriptor[]>;
  infer(context: ProviderAdapterContext, request: ProviderInferenceRequest): Promise<ProviderInferenceResult>;
}

/**
 * Server-only registry for provider adapters. The registry starts empty.
 * Registering an adapter does not connect it, enable a provider, or invoke inference.
 */
export class AIProviderAdapterRegistry {
  private readonly adapters = new Map<string, AIProviderAdapter>();

  register(adapter: AIProviderAdapter): void {
    const key = adapter.providerKey.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{1,63}$/.test(key)) throw new Error("PROVIDER_ADAPTER_KEY_INVALID");
    if (this.adapters.has(key)) throw new Error("PROVIDER_ADAPTER_ALREADY_REGISTERED");
    this.adapters.set(key, adapter);
  }

  get(providerKey: string): AIProviderAdapter | undefined {
    return this.adapters.get(providerKey.trim().toLowerCase());
  }

  listProviderKeys(): string[] {
    return [...this.adapters.keys()].sort();
  }
}
