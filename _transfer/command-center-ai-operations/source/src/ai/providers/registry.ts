export type AIProviderKey = "openai" | "anthropic" | "google" | "cloudflare_workers_ai";
export type AIModelCapability = "text" | "structured_output" | "tool_use" | "vision" | "embeddings" | "audio" | "image_generation";

export interface AIProviderDefinition {
  key: AIProviderKey;
  name: string;
  protocol: "openai_compatible" | "anthropic_messages" | "google_generative" | "cloudflare_workers_ai";
  description: string;
  capabilities: readonly AIModelCapability[];
  credentialType: "api_key" | "worker_binding";
  executionEnabled: false;
  catalogStatus: "configuration_only";
}

const PROVIDERS: readonly AIProviderDefinition[] = [
  {
    key: "openai", name: "OpenAI", protocol: "openai_compatible",
    description: "Configure an OpenAI account and select model identifiers supported by that account.",
    capabilities: ["text","structured_output","tool_use","vision","embeddings","audio","image_generation"],
    credentialType: "api_key", executionEnabled: false, catalogStatus: "configuration_only"
  },
  {
    key: "anthropic", name: "Anthropic", protocol: "anthropic_messages",
    description: "Configure an Anthropic account and select model identifiers supported by that account.",
    capabilities: ["text","structured_output","tool_use","vision"],
    credentialType: "api_key", executionEnabled: false, catalogStatus: "configuration_only"
  },
  {
    key: "google", name: "Google AI", protocol: "google_generative",
    description: "Configure a Google AI account and select model identifiers supported by that account.",
    capabilities: ["text","structured_output","tool_use","vision","embeddings","audio","image_generation"],
    credentialType: "api_key", executionEnabled: false, catalogStatus: "configuration_only"
  },
  {
    key: "cloudflare_workers_ai", name: "Cloudflare Workers AI", protocol: "cloudflare_workers_ai",
    description: "Configure model identifiers for an owner-authorized Workers AI binding.",
    capabilities: ["text","embeddings","image_generation","audio"],
    credentialType: "worker_binding", executionEnabled: false, catalogStatus: "configuration_only"
  }
];

export const listAIProviderDefinitions = (): readonly AIProviderDefinition[] => PROVIDERS;
export const getAIProviderDefinition = (key: string): AIProviderDefinition | undefined =>
  PROVIDERS.find((provider) => provider.key === key);
