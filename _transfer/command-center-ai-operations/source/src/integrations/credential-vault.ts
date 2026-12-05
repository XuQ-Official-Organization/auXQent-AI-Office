import type { Env } from "../types";

const KEY_VERSION = 1;
const ALGORITHM = "AES-256-GCM";
const MAX_CREDENTIAL_BYTES = 16_384;

export interface EncryptedCredentialRecord {
  id: string;
  owner_id: string;
  connection_id: string;
  ciphertext_b64: string;
  iv_b64: string;
  algorithm: string;
  key_version: number;
}

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
};

const decodeBase64Url = (value: string): Uint8Array => {
  if (!value || !/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) {
    throw new Error("Credential encoding is invalid.");
  }
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
};

const encodeBase64Url = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
};

const loadVaultKey = async (env: Env, usage: KeyUsage[]): Promise<CryptoKey> => {
  const encoded = env.PROVIDER_CREDENTIAL_ENCRYPTION_KEY?.trim();
  if (!encoded) throw new Error("Provider credential vault is not configured.");
  const raw = decodeBase64Url(encoded);
  if (raw.byteLength !== 32) throw new Error("Credential vault key is invalid.");
  return crypto.subtle.importKey("raw", toArrayBuffer(raw), { name: "AES-GCM" }, false, usage);
};

const associatedData = (ownerId: string, connectionId: string, scope = "provider-credential"): ArrayBuffer =>
  toArrayBuffer(new TextEncoder().encode(JSON.stringify([
    "xuq-central-command-center",
    scope,
    KEY_VERSION,
    ownerId,
    connectionId
  ])));

export async function encryptProviderCredential(
  env: Env,
  ownerId: string,
  connectionId: string,
  credentialPayload: string,
  scope = "provider-credential"
): Promise<Omit<EncryptedCredentialRecord, "id" | "owner_id" | "connection_id">> {
  if (!ownerId || !connectionId) throw new Error("Credential owner and connection are required.");
  if (!credentialPayload || new TextEncoder().encode(credentialPayload).byteLength > MAX_CREDENTIAL_BYTES) {
    throw new Error("Provider credential payload is invalid or too large.");
  }
  const key = await loadVaultKey(env, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({
    name: "AES-GCM",
    iv: toArrayBuffer(iv),
    additionalData: associatedData(ownerId, connectionId, scope),
    tagLength: 128
  }, key, toArrayBuffer(new TextEncoder().encode(credentialPayload)));
  return {
    ciphertext_b64: encodeBase64Url(new Uint8Array(ciphertext)),
    iv_b64: encodeBase64Url(iv),
    algorithm: ALGORITHM,
    key_version: KEY_VERSION
  };
}

export async function decryptProviderCredential(
  env: Env,
  record: EncryptedCredentialRecord,
  scope = "provider-credential"
): Promise<string> {
  if (record.algorithm !== ALGORITHM || record.key_version !== KEY_VERSION) {
    throw new Error("Provider credential uses an unsupported encryption version.");
  }
  const iv = decodeBase64Url(record.iv_b64);
  if (iv.byteLength !== 12) throw new Error("Provider credential record is invalid.");
  const ciphertext = decodeBase64Url(record.ciphertext_b64);
  if (ciphertext.byteLength < 17 || ciphertext.byteLength > MAX_CREDENTIAL_BYTES + 16) {
    throw new Error("Provider credential record is invalid.");
  }
  const key = await loadVaultKey(env, ["decrypt"]);
  try {
    const plaintext = await crypto.subtle.decrypt({
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: associatedData(record.owner_id, record.connection_id, scope),
      tagLength: 128
    }, key, toArrayBuffer(ciphertext));
    return new TextDecoder().decode(plaintext);
  } catch {
    // Do not disclose whether the key, ciphertext, or ownership context differed.
    throw new Error("Provider credential could not be decrypted.");
  }
}

/**
 * Persist a credential payload only after server-side encryption.
 * The caller must never log credentialPayload or return it to browser code.
 */
export async function storeProviderCredential(
  env: Env,
  ownerId: string,
  connectionId: string,
  credentialPayload: string
): Promise<string> {
  const connection = await env.DB.prepare(
    "SELECT id, provider_key FROM provider_connections WHERE id = ? AND owner_id = ?"
  ).bind(connectionId, ownerId).first<{ id: string; provider_key: string }>();
  if (!connection) throw new Error("Provider connection not found.");

  const encrypted = await encryptProviderCredential(env, ownerId, connectionId, credentialPayload);
  const id = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO provider_credentials (id, owner_id, connection_id, ciphertext_b64, iv_b64, algorithm, key_version) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(owner_id, connection_id) DO UPDATE SET ciphertext_b64 = excluded.ciphertext_b64, iv_b64 = excluded.iv_b64, algorithm = excluded.algorithm, key_version = excluded.key_version, updated_at = CURRENT_TIMESTAMP"
    ).bind(id, ownerId, connectionId, encrypted.ciphertext_b64, encrypted.iv_b64, encrypted.algorithm, encrypted.key_version),
    env.DB.prepare(
      "UPDATE provider_connections SET credential_ref = (SELECT id FROM provider_credentials WHERE owner_id = ? AND connection_id = ?), updated_at = CURRENT_TIMESTAMP WHERE id = ? AND owner_id = ?"
    ).bind(ownerId, connectionId, connectionId, ownerId),
    env.DB.prepare(
      "INSERT INTO audit_events (id, owner_id, actor_id, action, target_type, target_id, provider_key, result, details_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(crypto.randomUUID(), ownerId, ownerId, "provider.credential.store", "provider_connection", connectionId, connection.provider_key, "succeeded", JSON.stringify({ algorithm: ALGORITHM, key_version: KEY_VERSION }))
  ]);
  const stored = await env.DB.prepare(
    "SELECT id FROM provider_credentials WHERE owner_id = ? AND connection_id = ?"
  ).bind(ownerId, connectionId).first<{ id: string }>();
  if (!stored) throw new Error("Provider credential could not be stored.");
  return stored.id;
}

/** Resolve credentials only in trusted Worker code; never from browser routes. */
export async function loadProviderCredential(
  env: Env,
  ownerId: string,
  connectionId: string
): Promise<string | null> {
  const record = await env.DB.prepare(
    "SELECT id, owner_id, connection_id, ciphertext_b64, iv_b64, algorithm, key_version FROM provider_credentials WHERE owner_id = ? AND connection_id = ?"
  ).bind(ownerId, connectionId).first<EncryptedCredentialRecord>();
  return record ? decryptProviderCredential(env, record) : null;
}

export async function deleteProviderCredential(
  env: Env,
  ownerId: string,
  connectionId: string
): Promise<void> {
  const connection = await env.DB.prepare(
    "SELECT provider_key FROM provider_connections WHERE id = ? AND owner_id = ?"
  ).bind(connectionId, ownerId).first<{ provider_key: string }>();
  if (!connection) return;
  await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM provider_credentials WHERE owner_id = ? AND connection_id = ?"
    ).bind(ownerId, connectionId),
    env.DB.prepare(
      "INSERT INTO audit_events (id, owner_id, actor_id, action, target_type, target_id, provider_key, result, details_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(crypto.randomUUID(), ownerId, ownerId, "provider.credential.delete", "provider_connection", connectionId, connection.provider_key, "succeeded", JSON.stringify({ storage: "encrypted_credential_removed" }))
  ]);
}


/** MCP credentials use a distinct authenticated-encryption context from provider credentials. */
export async function encryptMCPServerCredential(
  env: Env, ownerId: string, serverId: string, credentialPayload: string
): Promise<Omit<EncryptedCredentialRecord, "id" | "owner_id" | "connection_id">> {
  return encryptProviderCredential(env, ownerId, serverId, credentialPayload, "mcp-server-credential");
}

export async function decryptMCPServerCredential(
  env: Env, record: Omit<EncryptedCredentialRecord, "connection_id"> & { server_id: string }
): Promise<string> {
  return decryptProviderCredential(env, {
    id: record.id, owner_id: record.owner_id, connection_id: record.server_id,
    ciphertext_b64: record.ciphertext_b64, iv_b64: record.iv_b64,
    algorithm: record.algorithm, key_version: record.key_version
  }, "mcp-server-credential");
}
