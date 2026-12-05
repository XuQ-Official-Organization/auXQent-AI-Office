import type { Env } from "../../types";
import { decryptProviderCredential, encryptProviderCredential } from "../../integrations/credential-vault";
import { getAIProviderDefinition, listAIProviderDefinitions, type AIModelCapability, type AIProviderKey } from "./registry";

const ALLOWED_CAPABILITIES = new Set<AIModelCapability>([
  "text", "structured_output", "tool_use", "vision", "embeddings", "audio", "image_generation"
]);

export async function listAIProviderControlPlane(env: Env, ownerId: string): Promise<Record<string, unknown>> {
  await env.DB.prepare("INSERT OR IGNORE INTO ai_provider_policy (owner_id) VALUES (?)").bind(ownerId).run();
  const [connections, models, routes, policy, events] = await Promise.all([
    env.DB.prepare(
      "SELECT id, provider_key, display_name, account_label, base_url, credential_ref, status, execution_enabled, created_at, updated_at FROM ai_provider_connections WHERE owner_id = ? ORDER BY provider_key, display_name"
    ).bind(ownerId).all<Record<string, unknown>>(),
    env.DB.prepare(
      "SELECT m.id, m.connection_id, c.provider_key, c.display_name AS provider_name, m.model_key, m.display_name, m.capabilities_json, m.context_window, m.status, m.execution_enabled, m.created_at, m.updated_at FROM ai_model_profiles m JOIN ai_provider_connections c ON c.id = m.connection_id AND c.owner_id = m.owner_id WHERE m.owner_id = ? ORDER BY m.display_name"
    ).bind(ownerId).all<Record<string, unknown>>(),
    env.DB.prepare(
      "SELECT id, name, purpose, primary_model_profile_id, fallback_profile_ids_json, version_number, status, execution_enabled, created_at FROM ai_routing_profiles WHERE owner_id = ? ORDER BY purpose, name, version_number DESC"
    ).bind(ownerId).all<Record<string, unknown>>(),
    env.DB.prepare("SELECT * FROM ai_provider_policy WHERE owner_id = ?").bind(ownerId).first<Record<string, unknown>>(),
    env.DB.prepare(
      "SELECT id, connection_id, actor_id, event_type, details_json, created_at FROM ai_provider_events WHERE owner_id = ? ORDER BY created_at DESC LIMIT 100"
    ).bind(ownerId).all<Record<string, unknown>>()
  ]);
  return {
    catalog: listAIProviderDefinitions(),
    connections: connections.results,
    models: models.results.map((model) => {
      let capabilities: unknown = [];
      try { capabilities = JSON.parse(String(model.capabilities_json ?? "[]")); } catch { capabilities = []; }
      return { ...model, capabilities };
    }),
    routingProfiles: routes.results.map((route) => {
      let fallbacks: unknown = [];
      try { fallbacks = JSON.parse(String(route.fallback_profile_ids_json ?? "[]")); } catch { fallbacks = []; }
      return { ...route, fallback_profile_ids: fallbacks };
    }),
    policy,
    events: events.results.map((event) => {
      let details: unknown = {};
      try { details = JSON.parse(String(event.details_json ?? "{}")); } catch { details = {}; }
      return { ...event, details };
    })
  };
}

const appendAIProviderEvent = async (
  env: Env, ownerId: string, actorId: string, eventType: string,
  connectionId: string | null, details: Record<string, unknown>
): Promise<void> => {
  await env.DB.prepare(
    "INSERT INTO ai_provider_events (id, owner_id, connection_id, actor_id, event_type, details_json) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), ownerId, connectionId, actorId, eventType, JSON.stringify(details)).run();
};

export async function createAIProviderConnection(
  env: Env, ownerId: string, actorId: string,
  input: { providerKey: string; displayName: string; accountLabel?: string; baseUrl?: string | null }
): Promise<Record<string, unknown>> {
  const provider = getAIProviderDefinition(input.providerKey);
  if (!provider) throw new Error("ai_provider_unsupported");
  const displayName = input.displayName.trim();
  const accountLabel = (input.accountLabel ?? "").trim();
  if (displayName.length < 1 || displayName.length > 120) throw new Error("ai_provider_name_invalid");
  if (accountLabel.length > 160) throw new Error("ai_provider_account_invalid");
  let baseUrl: string | null = null;
  if (input.baseUrl?.trim()) {
    let parsed: URL;
    try { parsed = new URL(input.baseUrl.trim()); } catch { throw new Error("ai_provider_url_invalid"); }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) throw new Error("ai_provider_url_invalid");
    baseUrl = parsed.toString();
  }
  if (provider.key === "cloudflare_workers_ai" && baseUrl) throw new Error("ai_provider_url_invalid");
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO ai_provider_connections (id, owner_id, provider_key, display_name, account_label, base_url, status, execution_enabled, created_by) VALUES (?, ?, ?, ?, ?, ?, 'unverified', 0, ?)"
  ).bind(id, ownerId, provider.key, displayName, accountLabel, baseUrl, actorId).run();
  await appendAIProviderEvent(env, ownerId, actorId, "ai_provider.connection.created", id, {
    provider_key: provider.key, status: "unverified", execution_enabled: false
  });
  return await env.DB.prepare(
    "SELECT id, provider_key, display_name, account_label, base_url, status, execution_enabled, created_at FROM ai_provider_connections WHERE id = ? AND owner_id = ?"
  ).bind(id, ownerId).first<Record<string, unknown>>() ?? {};
}

export async function storeAIProviderCredential(
  env: Env, ownerId: string, actorId: string, connectionId: string, credentialPayload: string
): Promise<void> {
  const connection = await env.DB.prepare(
    "SELECT id, provider_key FROM ai_provider_connections WHERE id = ? AND owner_id = ?"
  ).bind(connectionId, ownerId).first<{ id: string; provider_key: AIProviderKey }>();
  if (!connection) throw new Error("ai_provider_connection_not_found");
  if (connection.provider_key === "cloudflare_workers_ai") throw new Error("ai_provider_credential_not_required");
  const payloadBytes = new TextEncoder().encode(credentialPayload).byteLength;
  if (payloadBytes < 1 || payloadBytes > 16_384) throw new Error("ai_provider_credential_invalid");
  const encrypted = await encryptProviderCredential(env, ownerId, connectionId, credentialPayload);
  const existing = await env.DB.prepare(
    "SELECT id FROM ai_provider_credentials WHERE owner_id = ? AND connection_id = ?"
  ).bind(ownerId, connectionId).first<{ id: string }>();
  const credentialId = existing?.id ?? crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO ai_provider_credentials (id, owner_id, connection_id, ciphertext_b64, iv_b64, algorithm, key_version) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(owner_id, connection_id) DO UPDATE SET ciphertext_b64 = excluded.ciphertext_b64, iv_b64 = excluded.iv_b64, algorithm = excluded.algorithm, key_version = excluded.key_version, updated_at = CURRENT_TIMESTAMP"
    ).bind(credentialId, ownerId, connectionId, encrypted.ciphertext_b64, encrypted.iv_b64, encrypted.algorithm, encrypted.key_version),
    env.DB.prepare(
      "UPDATE ai_provider_connections SET credential_ref = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND owner_id = ?"
    ).bind(credentialId, connectionId, ownerId)
  ]);
  await appendAIProviderEvent(env, ownerId, actorId, existing ? "ai_provider.credential.rotated" : "ai_provider.credential.stored", connectionId, {
    algorithm: encrypted.algorithm, key_version: encrypted.key_version
  });
}

export async function loadAIProviderCredential(
  env: Env, ownerId: string, connectionId: string
): Promise<string | null> {
  const record = await env.DB.prepare(
    "SELECT id, owner_id, connection_id, ciphertext_b64, iv_b64, algorithm, key_version FROM ai_provider_credentials WHERE owner_id = ? AND connection_id = ?"
  ).bind(ownerId, connectionId).first<{
    id: string; owner_id: string; connection_id: string; ciphertext_b64: string;
    iv_b64: string; algorithm: string; key_version: number;
  }>();
  if (!record) return null;
  return decryptProviderCredential(env, record);
}

export async function revokeAIProviderCredential(
  env: Env, ownerId: string, actorId: string, connectionId: string
): Promise<void> {
  const connection = await env.DB.prepare(
    "SELECT id FROM ai_provider_connections WHERE id = ? AND owner_id = ?"
  ).bind(connectionId, ownerId).first<{ id: string }>();
  if (!connection) throw new Error("ai_provider_connection_not_found");
  await env.DB.prepare(
    "DELETE FROM ai_provider_credentials WHERE owner_id = ? AND connection_id = ?"
  ).bind(ownerId, connectionId).run();
  await appendAIProviderEvent(env, ownerId, actorId, "ai_provider.credential.revoked", connectionId, {
    credential_removed: true, execution_enabled: false
  });
}

export async function createAIModelProfile(
  env: Env, ownerId: string, actorId: string,
  input: { connectionId: string; modelKey: string; displayName: string; capabilities?: string[]; contextWindow?: number | null }
): Promise<Record<string, unknown>> {
  const connection = await env.DB.prepare(
    "SELECT id, provider_key FROM ai_provider_connections WHERE id = ? AND owner_id = ?"
  ).bind(input.connectionId, ownerId).first<{ id: string; provider_key: AIProviderKey }>();
  if (!connection) throw new Error("ai_provider_connection_not_found");
  const modelKey = input.modelKey.trim();
  const displayName = input.displayName.trim();
  if (!/^[a-z0-9][a-z0-9._:/-]{0,119}$/i.test(modelKey)) throw new Error("ai_model_key_invalid");
  if (displayName.length < 1 || displayName.length > 120) throw new Error("ai_model_name_invalid");
  const requestedCapabilities = input.capabilities ?? [];
  if (requestedCapabilities.some((item) => !ALLOWED_CAPABILITIES.has(item as AIModelCapability))) {
    throw new Error("ai_model_capabilities_invalid");
  }
  const capabilities = [...new Set(requestedCapabilities as AIModelCapability[])];
  if (capabilities.length > 7) throw new Error("ai_model_capabilities_invalid");
  const contextWindow = input.contextWindow ?? null;
  if (contextWindow !== null && (!Number.isInteger(contextWindow) || contextWindow < 1 || contextWindow > 2_000_000)) {
    throw new Error("ai_model_context_window_invalid");
  }
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO ai_model_profiles (id, owner_id, connection_id, model_key, display_name, capabilities_json, context_window, status, execution_enabled, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', 0, ?)"
  ).bind(id, ownerId, input.connectionId, modelKey, displayName, JSON.stringify(capabilities), contextWindow, actorId).run();
  await appendAIProviderEvent(env, ownerId, actorId, "ai_provider.model.profile.created", input.connectionId, {
    model_profile_id: id, model_key: modelKey, capabilities
  });
  return await env.DB.prepare("SELECT * FROM ai_model_profiles WHERE id = ? AND owner_id = ?")
    .bind(id, ownerId).first<Record<string, unknown>>() ?? {};
}

export async function createAIRoutingProfile(
  env: Env, ownerId: string, actorId: string,
  input: { name: string; purpose: string; primaryModelProfileId: string; fallbackProfileIds?: string[] }
): Promise<Record<string, unknown>> {
  const name = input.name.trim();
  const purpose = input.purpose.trim();
  const fallbackIds = [...new Set((input.fallbackProfileIds ?? []).map((id) => id.trim()).filter(Boolean))];
  if (name.length < 1 || name.length > 120 || purpose.length < 1 || purpose.length > 80) throw new Error("ai_route_name_invalid");
  if (fallbackIds.length > 5 || fallbackIds.includes(input.primaryModelProfileId)) throw new Error("ai_route_fallback_invalid");
  const ids = [input.primaryModelProfileId, ...fallbackIds];
  const placeholders = ids.map(() => "?").join(",");
  const models = await env.DB.prepare(
    "SELECT id FROM ai_model_profiles WHERE owner_id = ? AND id IN (" + placeholders + ") AND status <> 'disabled'"
  ).bind(ownerId, ...ids).all<{ id: string }>();
  if (models.results.length !== ids.length) throw new Error("ai_route_model_not_found");
  const latest = await env.DB.prepare(
    "SELECT MAX(version_number) AS version_number FROM ai_routing_profiles WHERE owner_id = ? AND name = ?"
  ).bind(ownerId, name).first<{ version_number: number | null }>();
  const versionNumber = (latest?.version_number ?? 0) + 1;
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO ai_routing_profiles (id, owner_id, name, purpose, primary_model_profile_id, fallback_profile_ids_json, version_number, status, execution_enabled, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', 0, ?)"
  ).bind(id, ownerId, name, purpose, input.primaryModelProfileId, JSON.stringify(fallbackIds), versionNumber, actorId).run();
  await appendAIProviderEvent(env, ownerId, actorId, "ai_provider.routing.profile.version.created", null, {
    routing_profile_id: id, purpose, version_number: versionNumber,
    primary_model_profile_id: input.primaryModelProfileId, fallback_count: fallbackIds.length
  });
  return await env.DB.prepare("SELECT * FROM ai_routing_profiles WHERE id = ? AND owner_id = ?")
    .bind(id, ownerId).first<Record<string, unknown>>() ?? {};
}

export async function previewAIRoutingProfile(
  env: Env, ownerId: string, routingProfileId: string
): Promise<Record<string, unknown> | null> {
  const profile = await env.DB.prepare(
    "SELECT * FROM ai_routing_profiles WHERE id = ? AND owner_id = ?"
  ).bind(routingProfileId, ownerId).first<Record<string, unknown>>();
  if (!profile) return null;
  let fallbackIds: string[] = [];
  try { fallbackIds = JSON.parse(String(profile.fallback_profile_ids_json ?? "[]")); } catch { fallbackIds = []; }
  const ids = [String(profile.primary_model_profile_id), ...fallbackIds];
  const placeholders = ids.map(() => "?").join(",");
  const models = await env.DB.prepare(
    "SELECT m.id, m.model_key, m.display_name, m.capabilities_json, m.context_window, m.status, c.provider_key, c.display_name AS provider_name, c.status AS provider_status FROM ai_model_profiles m JOIN ai_provider_connections c ON c.id = m.connection_id AND c.owner_id = m.owner_id WHERE m.owner_id = ? AND m.id IN (" + placeholders + ")"
  ).bind(ownerId, ...ids).all<Record<string, unknown>>();
  const byId = new Map(models.results.map((model) => [String(model.id), model]));
  return {
    profile,
    candidates: ids.map((id) => byId.get(id)).filter((model): model is Record<string, unknown> => Boolean(model)),
    execution_allowed: false,
    reason: "ai_model_execution_disabled"
  };
}
